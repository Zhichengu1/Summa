"""Institutional holdings (13F-HR) → `institutional_holdings`.

Approach: for each curated manager (by SEC filer number), read the 13F filings that
report the quarter wanted, apply amendments, follow notices to whoever reports on the
manager's behalf, and keep positions in watchlist companies. This is the legitimate
direction (specific managers, not "who holds stock X"), so it avoids the reverse-lookup
trap in the edgartools sharp-edges guide. A manager with no report is logged as a warning.

NOTE on units: edgartools' `holdings.Value` is already in ACTUAL DOLLARS in
current versions (verified: Vanguard's NVDA position reads ~$422B). Do NOT
multiply by 1000.

Module-level cache is populated on the first call and reused across all
per-company calls in one pipeline run.
"""

import logging
import os
from datetime import datetime, timezone
from typing import Any, TypedDict
from xml.etree import ElementTree

import pandas as pd
from edgar import Company
from edgar.thirteenf import ThirteenF

import db
from watchlist import WATCHLIST, get_active_watchlist

logger = logging.getLogger(__name__)

_FORMS = ["13F-HR", "13F-HR/A", "13F-NT", "13F-NT/A"]

# Curated large institutional managers: stored label → SEC filer number (CIK). Filers are
# found by CIK, never by name, because names change (Franklin Resources became Franklin
# Templeton in 2026). When a manager stops reporting its own holdings and files a notice
# (13F-NT) instead, _collect follows the notice to whoever now reports for it, so a
# reorganisation (Vanguard, Pershing Square) needs no change here.
_TOP_MANAGERS: dict[str, str] = {
    # ── Index / mega asset managers + bank trust desks ──────────────────────────
    "VANGUARD GROUP": "102909",
    "BLACKROCK": "2012383",
    "STATE STREET CORP": "93751",
    "FMR LLC": "315066",                         # Fidelity
    "JPMORGAN CHASE": "19617",
    "PRICE T ROWE": "80255",
    "WELLINGTON MANAGEMENT GROUP": "902219",
    "GEODE CAPITAL MANAGEMENT": "1214717",
    "NORTHERN TRUST CORP": "73124",
    "MORGAN STANLEY": "895421",
    "GOLDMAN SACHS GROUP": "886982",
    "INVESCO LTD": "914208",
    "DIMENSIONAL FUND ADVISORS": "354204",
    "BANK OF AMERICA CORP": "70858",
    "CITADEL ADVISORS": "1423053",
    "FRANKLIN RESOURCES": "38777",              # Franklin Templeton
    "CHARLES SCHWAB INVESTMENT": "884546",
    "ALLIANCEBERNSTEIN": "1109448",
    "JANUS HENDERSON": "1274173",
    "BANK OF NEW YORK MELLON": "1390777",
    "WELLS FARGO": "72971",
    "UBS GROUP": "1610520",
    "AMUNDI": "1330387",
    "CAPITAL RESEARCH GLOBAL": "1422848",         # Capital Group divisions (file separately)
    "CAPITAL WORLD INVESTORS": "1422849",
    "BLACKSTONE": "1393818",
    # ── Notable hedge funds ─────────────────────────────────────────────────────
    "BERKSHIRE HATHAWAY": "1067983",
    "BRIDGEWATER ASSOCIATES": "1350694",
    "RENAISSANCE TECHNOLOGIES": "1037389",
    "TWO SIGMA INVESTMENTS": "1179392",
    "MILLENNIUM MANAGEMENT": "1273087",
    "POINT72 ASSET MANAGEMENT": "1603466",
    "D. E. SHAW": "1009207",
    "AQR CAPITAL": "1167557",
    "ELLIOTT INVESTMENT": "1791786",
    "PERSHING SQUARE CAPITAL": "1336528",
    "TIGER GLOBAL": "1167483",
    "COATUE": "1135730",
    "VIKING GLOBAL": "1103804",
    "THIRD POINT": "1040273",
    "ICAHN": "921669",                           # Carl Icahn
    "SOROS FUND": "1029160",
    # ── Long-term / value investors ─────────────────────────────────────────────
    "MARKEL": "1096343",
    "DODGE & COX": "200217",
    "HARRIS ASSOCIATES": "813917",               # Oakmark
    "BAILLIE GIFFORD": "1088875",
    "FISHER ASSET": "850529",                    # Fisher Investments
    # ── Pensions / sovereign / foundations ──────────────────────────────────────
    "NORGES BANK": "1374170",                     # Norway sovereign wealth fund
    "CANADA PENSION": "1283718",
    "GATES FOUNDATION": "1166559",
}

# Seeded defaults; refreshed to the FULL active watchlist (SEED ∪ queued) before
# each fetch by _refresh_watchlist(), so 13F holders are captured for every tracked
# company, not just the seed.
_WATCHLIST_TICKERS: set[str] = {c["ticker"] for c in WATCHLIST}
_CIK_BY_TICKER: dict[str, str] = {c["ticker"]: c["cik"] for c in WATCHLIST}


def _refresh_watchlist() -> None:
    """Point the ticker→cik maps at the current active watchlist (SEED ∪ queued)."""
    global _WATCHLIST_TICKERS, _CIK_BY_TICKER
    try:
        active = get_active_watchlist()
    except Exception:
        logger.exception("  13F: active watchlist fetch failed; using SEED only")
        active = WATCHLIST
    _WATCHLIST_TICKERS = {c["ticker"] for c in active}
    _CIK_BY_TICKER = {c["ticker"]: c["cik"] for c in active}

# How many of each manager's largest positions to persist for the Managers view
# (their real top holdings across ALL stocks, not just the watchlist). Bounded so
# `manager_portfolios` stays small: ~TOP_N x managers x quarter. Env-tunable.
_TOP_N = int(os.environ.get("MANAGER_TOP_N", "50"))


class _CacheEntry(TypedDict):
    wl: pd.DataFrame          # watchlist positions only
    top: list[dict[str, Any]]  # top-N positions across all stocks (Managers view)
    period: str | None
    manager_cik: str | None
    accession: str | None
    filed_at: str | None
    total_value: float        # full-portfolio value (all holdings), for pct


_cache: dict[str, _CacheEntry] = {}
_cache_populated = False


def _top_holdings(holdings: pd.DataFrame, total_value: float, n: int) -> list[dict[str, Any]]:
    """Return a manager's `n` largest equity positions across all stocks.

    Aggregates multiple lots of the same security (by CUSIP) and drops option
    positions (puts/calls) so the list reflects real long stock holdings. Ranked
    by position value, largest first.
    """
    h = holdings
    if "PutCall" in h.columns:                      # keep only common-stock longs
        h = h[h["PutCall"].astype(str).str.strip() == ""]
    if h.empty or "Cusip" not in h.columns or "Value" not in h.columns:
        return []

    agg = (
        h.groupby("Cusip", as_index=False)
        .agg(Issuer=("Issuer", "first"), Ticker=("Ticker", "first"),
             Value=("Value", "sum"), SharesPrnAmount=("SharesPrnAmount", "sum"))
        .sort_values("Value", ascending=False)
        .head(n)
    )

    rows: list[dict[str, Any]] = []
    for rank, (_, r) in enumerate(agg.iterrows(), start=1):
        value = float(r["Value"]) if pd.notna(r["Value"]) else None
        ticker = str(r["Ticker"]).strip() if pd.notna(r["Ticker"]) else ""
        rows.append({
            "rank": rank,
            "cusip": str(r["Cusip"]).strip(),
            "ticker": ticker or None,
            "issuer": str(r["Issuer"]).strip() if pd.notna(r["Issuer"]) else None,
            "shares": float(r["SharesPrnAmount"]) if pd.notna(r["SharesPrnAmount"]) else None,
            "value": value,
            "pct_of_portfolio": (value / total_value * 100) if (value and total_value) else None,
        })
    return rows


def _held_shares(holdings: pd.DataFrame) -> dict[str, float]:
    """{cusip: shares} for every common-stock position, not just the top N."""
    h = holdings
    if "PutCall" in h.columns:
        h = h[h["PutCall"].astype(str).str.strip() == ""]
    if "Cusip" not in h.columns or "SharesPrnAmount" not in h.columns:
        return {}
    return {str(c).strip(): float(v) for c, v in h.groupby("Cusip")["SharesPrnAmount"].sum().items()}


def _latest_available_filing_quarter() -> tuple[int, int]:
    """Return (year, quarter) of the EDGAR filing window holding the freshest 13F period.

    A 13F-HR for a calendar quarter-end is filed up to 45 days LATER, so the filings
    that REPORT quarter Q land in the *following* calendar quarter — the "filing
    quarter" — with a deadline on the 15th of that quarter's second month (Feb/May/
    Aug/Nov 15). We must therefore query the filing quarter, not the period quarter:
    e.g. Q1 (Mar-31) holdings appear in the Q2 (Apr-Jun) filing window.

    We return the most recent filing quarter whose deadline has passed (so its period
    is actually on file), and fall back one filing quarter before that deadline — so
    we never query a window that hasn't been filed yet and come back empty.
    """
    now = datetime.now(timezone.utc)
    cq = (now.month - 1) // 3 + 1                 # current calendar quarter, 1-based
    deadline_month = (cq - 1) * 3 + 2             # 2nd month of the quarter (Feb/May/Aug/Nov)
    if (now.month, now.day) >= (deadline_month, 15):
        return now.year, cq                       # this quarter's filings are in
    if cq == 1:
        return now.year - 1, 4                    # before mid-Feb → last year's Q4 window
    return now.year, cq - 1                       # before the deadline → prior filing quarter


def _expected_period(year: int, quarter: int) -> str:
    """The quarter-end (period_of_report, 'YYYY-MM-DD') a 13F filed in (year, quarter)
    reports — filings land one calendar quarter after the period they cover."""
    pq, py = quarter - 1, year
    if pq == 0:
        pq, py = 4, year - 1
    end = {1: "03-31", 2: "06-30", 3: "09-30", 4: "12-31"}[pq]
    return f"{py}-{end}"


def _managers_done(period: str) -> set[str]:
    """Manager names already stored in manager_portfolios for `period`.

    One small query (filtered to rank=1 → at most one row per manager, ~50 rows),
    so the incremental short-circuit costs O(managers), never O(table). Used to skip
    managers already on file for the current quarter so EDGAR is hit once per quarter.
    """
    try:
        res = (
            db.get_client().table("manager_portfolios")
            .select("manager_name").eq("period_of_report", period).eq("rank", 1)
            .execute()
        )
        return {r["manager_name"] for r in (res.data or []) if r.get("manager_name")}
    except Exception:
        logger.exception("  manager_portfolios done-check failed")
        return set()


def _period_filings(cik: str, period: str) -> list[Any]:
    """A filer's 13F filings that report `period`, oldest first (amendments included)."""
    filings = Company(int(cik)).get_filings(form=_FORMS, trigger_full_load=False)
    return sorted(
        (f for f in (filings or []) if str(f.report_date or "")[:10] == period),
        key=lambda f: (str(f.filing_date), f.accession_no),
    )


def _reported(filings: list[Any]) -> tuple[pd.DataFrame, Any] | None:
    """One filer's holdings after its amendments, with the filing they rest on.

    A RESTATEMENT replaces what came before; NEW HOLDINGS only adds positions that had
    been kept confidential, so it is combined with the report it amends.
    """
    parts: list[pd.DataFrame] = []
    source: Any = None
    for filing in filings:
        if not filing.form.startswith("13F-HR"):
            continue
        # The default constructor may swap in another filing made the same day.
        report = ThirteenF(filing, use_latest_period_of_report=False)
        holdings = report.holdings
        if holdings is None or holdings.empty or "Ticker" not in holdings.columns:
            continue
        adds = filing.form.endswith("/A") and "NEW" in (report.amendment_type or "").upper()
        if adds and parts:
            parts.append(holdings)
        else:
            parts, source = [holdings], filing
    return (pd.concat(parts, ignore_index=True), source) if parts else None


def _reporting_managers(notice: Any) -> set[str]:
    """Filer numbers a 13F-NT cover page says report this manager's holdings.

    Read from the XML because edgartools (5.62) does not expose this list.
    """
    root = ElementTree.fromstring(notice.xml().encode("utf-8"))
    return {
        str(int(el.text)) for info in root.iter() if info.tag.endswith("}otherManagersInfo")
        for el in info.iter() if el.tag.endswith("}cik") and (el.text or "").strip().isdigit()
    }


def _collect(cik: str, period: str) -> tuple[pd.DataFrame, Any] | None:
    """A manager's full holdings for `period` and the filing to cite.

    If it filed only a notice, the holdings are the sum of the reports of the managers
    the notice names, and the notice (which lists them) is the filing cited. Raises when
    one of those reports is missing, rather than storing part of a portfolio as the whole.
    """
    filings = _period_filings(cik, period)
    own = _reported(filings)
    if own is not None:
        return own
    notices = [f for f in filings if f.form.startswith("13F-NT")]
    if not notices:
        return None
    others = _reporting_managers(notices[-1]) - {str(int(cik))}
    if not others:
        raise ValueError(f"notice {notices[-1].accession_no} names no filer number to follow")
    parts = []
    for other in sorted(others):
        report = _reported(_period_filings(other, period))
        if report is None:
            raise ValueError(f"notice {notices[-1].accession_no} names filer {other}, which has no report yet")
        parts.append(report[0])
    return pd.concat(parts, ignore_index=True), notices[-1]


def _populate_cache(
    year: int | None = None, quarter: int | None = None, *, only_missing: bool = False,
) -> None:
    """Populate the module 13F cache for one filing quarter (default: most recent).

    `year`/`quarter` are a FILING-date quarter; the holdings they contain report
    the prior calendar quarter-end (so the period_of_report stamped on each entry
    comes from the filing itself). Passing an explicit quarter lets the bootstrap
    load an earlier quarter for the buy/sell diff.

    `only_missing=True` fetches incrementally: managers already stored in
    manager_portfolios for the target period are skipped, and if every manager is
    already on file the EDGAR index + holdings fetch is skipped entirely. Manager
    13Fs are global, quarterly data, so this keeps the live cost O(1) per QUARTER
    (one small warehouse query, no EDGAR) no matter how often the pipeline runs or
    how large the watchlist grows.
    """
    global _cache_populated
    _cache_populated = True

    if year is None or quarter is None:
        year, quarter = _latest_available_filing_quarter()

    skip: set[str] = set()
    if only_missing:
        skip = _managers_done(_expected_period(year, quarter))
        if len(skip) >= len(_TOP_MANAGERS):
            logger.info(
                "  13F: %dQ%d already complete (%d/%d managers on file) — no EDGAR fetch",
                year, quarter, len(skip), len(_TOP_MANAGERS),
            )
            return

    _refresh_watchlist()
    period = _expected_period(year, quarter)
    logger.info("  13F: fetching holdings for %s", period)
    for mgr, cik in _TOP_MANAGERS.items():
        if mgr in skip:                          # already on file for this quarter
            continue
        try:
            found = _collect(cik, period)
            if found is None:
                logger.warning("  13F: %s has no holdings report for %s", mgr, period)
                continue
            holdings, source = found
            total_value = float(holdings["Value"].sum()) if "Value" in holdings.columns else 0.0
            top = _top_holdings(holdings, total_value, _TOP_N)
            _cache[mgr] = {
                "wl": holdings[holdings["Ticker"].isin(_WATCHLIST_TICKERS)].copy(),
                "top": top,
                "held": _held_shares(holdings),
                "period": period,
                "manager_cik": cik,
                "accession": source.accession_no,
                "filed_at": f"{source.filing_date}T16:00:00+00:00",
                "total_value": total_value,
            }
            logger.info("  13F cached: %s -> %d top positions", mgr, len(top))
        except Exception:
            logger.exception("  13F cache error for '%s'", mgr)

    logger.info("  13F: cached %d managers", len(_cache))


def _write_all_holders() -> int:
    """Write institutional_holdings for EVERY active-watchlist company in one pass.

    Reads the populated 13F cache (all managers on a full/new-quarter fetch, or just
    the late filer on an incremental one) and writes each manager's common-stock long
    positions in watchlist names. Multiple lots of the same ticker are aggregated;
    options (puts/calls) are excluded. Bounded by managers x watchlist-positions and
    sent as one batched upsert — O(watchlist), no N per-company round trips, so it
    scales with the watchlist. Idempotent.
    """
    rows: list[dict[str, Any]] = []
    for mgr, entry in _cache.items():
        wl = entry["wl"]
        if wl is None or wl.empty or "Ticker" not in wl.columns:
            continue
        if "PutCall" in wl.columns:                  # common-stock longs only
            wl = wl[wl["PutCall"].astype(str).str.strip() == ""]
        if wl.empty:
            continue
        total = entry["total_value"]
        agg = wl.groupby("Ticker", as_index=False).agg(
            Value=("Value", "sum"), SharesPrnAmount=("SharesPrnAmount", "sum"),
        )
        for _, hr in agg.iterrows():
            ticker = str(hr["Ticker"]).strip()
            cik = _CIK_BY_TICKER.get(ticker)
            if not cik:
                continue
            value = float(hr["Value"]) if pd.notna(hr["Value"]) else None  # already USD
            shares = float(hr["SharesPrnAmount"]) if pd.notna(hr["SharesPrnAmount"]) else None
            rows.append({
                "cik": cik,
                "ticker": ticker,
                "period_of_report": entry["period"],
                "manager_name": mgr,
                "manager_cik": entry["manager_cik"],
                "accession_number": entry["accession"],
                "shares": shares,
                "value": value,
                "pct_of_portfolio": (value / total * 100) if (value is not None and total) else None,
                "filed_at": entry["filed_at"],
            })
    if not rows:
        return 0
    written = db.upsert_many(
        "institutional_holdings", rows,
        on_conflict="cik,period_of_report,manager_name",
    )
    if written:
        db.delete_stale_13f("institutional_holdings", "cik", rows)
    return written


def _company_covered(cik: str, period: str) -> bool:
    """True if institutional_holdings already has a row for (cik, current period).

    Lets a first-time company skip the expensive full fetch when a global pass this
    quarter already wrote its holders (e.g. when many companies are queued at once and
    the first one's fetch covered the whole watchlist). One bounded query (limit 1).
    """
    try:
        res = (
            db.get_client().table("institutional_holdings")
            .select("cik").eq("cik", cik).eq("period_of_report", period).limit(1)
            .execute()
        )
        return bool(res.data)
    except Exception:
        return False


def ingest_institutional(cik: str, ticker: str) -> int:
    """First-time / forced per-company institutional coverage.

    A brand-new (or force-ingested) company needs the full set of manager 13Fs to
    discover who holds its stock, so this ensures a FULL fetch happens this run
    (every manager, with the active watchlist refreshed so this company's ticker is
    matched). The single write — holders for the whole active watchlist, this company
    included — is done once at end-of-run by `ingest_institutional_global`, which
    reuses this populated cache. The per-company scheduler invokes this only once per
    company (first ingest / --force); ongoing refresh is the global pass's job. The
    cik/ticker args identify the triggering company for logging.
    """
    if _company_covered(cik, _expected_period(*_latest_available_filing_quarter())):
        logger.info("  %s institutional: already covered this quarter — no fetch", ticker)
        return 0
    if not _cache_populated:
        _populate_cache()                 # full fetch: a new company needs all managers
        logger.info("  %s institutional: full 13F cache loaded (first-time coverage)", ticker)
    return 0


def _build_current_rows() -> list[dict[str, Any]]:
    """Flatten the cached top-N holdings into manager_portfolios rows (no deltas)."""
    rows: list[dict[str, Any]] = []
    for mgr, entry in _cache.items():
        if not entry["manager_cik"] or not entry["period"]:
            continue  # can't key a portfolio without a manager CIK + quarter
        for h in entry["top"]:
            rows.append({
                "manager_cik": entry["manager_cik"],
                "manager_name": mgr,
                "period_of_report": entry["period"],
                "accession_number": entry["accession"],
                "filed_at": entry["filed_at"],
                **h,
            })
    return rows


def _all_held() -> dict[str, dict[str, float]]:
    """{manager_cik: {cusip: shares}} for every manager in the cache."""
    return {e["manager_cik"]: e["held"] for e in _cache.values()}


def _classify(cur_shares: float | None, prior_shares: float | None) -> tuple[str, float]:
    """Classify a position's quarter-over-quarter move. Returns (action, share_change).

    A ±2% band absorbs rounding/share-count noise so tiny wiggles read 'unchanged'.
    """
    c, p = (cur_shares or 0.0), (prior_shares or 0.0)
    if p == 0 and c > 0:
        return "new", c
    if c == 0 and p > 0:
        return "exited", -p
    delta = c - p
    if p and delta > 0.02 * p:
        return "added", delta
    if p and delta < -0.02 * p:
        return "trimmed", delta
    return "unchanged", delta


def _prior_lookup() -> dict[str, tuple[str, dict[str, dict[str, Any]]]]:
    """Per manager_cik, the prior quarter already stored in manager_portfolios.

    Returns {manager_cik: (prior_period, {cusip: stored_row})}, where prior_period
    is the latest period strictly before that manager's current cached quarter. The
    diff source is the warehouse itself, so computing buy/sell adds no EDGAR load.
    """
    cur_period = {e["manager_cik"]: e["period"] for e in _cache.values() if e["manager_cik"] and e["period"]}
    try:
        stored = db.fetch_manager_rows(list(cur_period))
    except Exception:
        logger.exception("  manager_portfolios prior read failed")
        return {}

    by_mgr: dict[str, dict[str, dict[str, dict[str, Any]]]] = {}
    for r in stored:
        mc, period = r.get("manager_cik"), r.get("period_of_report")
        if not mc or not period:
            continue
        by_mgr.setdefault(mc, {}).setdefault(period, {})[str(r.get("cusip"))] = r

    out: dict[str, tuple[str, dict[str, dict[str, Any]]]] = {}
    for mc, periods in by_mgr.items():
        cp = cur_period.get(mc)
        candidates = [p for p in periods if cp is None or p < cp]
        if candidates:
            pp = max(candidates)
            out[mc] = (pp, periods[pp])
    return out


def _annotate_moves(
    current: list[dict[str, Any]],
    priors: dict[str, tuple[str, dict[str, dict[str, Any]]]],
    held: dict[str, dict[str, float]],
    prior_held: dict[str, dict[str, float]] | None = None,
) -> list[dict[str, Any]]:
    """Tag each current top-N position with its move vs the prior quarter + add exits.

    `priors` is {manager_cik: (prior_period, {cusip: prior_row})}. Mutates `current`
    in place (sets action / share_change / prior_shares / prior_value) and returns
    `current` plus synthesized 'exited' rows — prior top holdings no longer in the
    current filing. `held` / `prior_held` are {manager_cik: {cusip: shares}} over the
    WHOLE filing: only the top N is stored, and leaving or entering that list is not a
    sale or a new purchase. This is the single source of truth for buy/sell classification,
    shared by the live pass (`ingest_manager_portfolios`) and the backfill
    (`backfill_quarters`), so both label moves identically.
    """
    cur_cusips: dict[str, set[str]] = {}
    for r in current:
        cur_cusips.setdefault(r["manager_cik"], set()).add(r["cusip"])

    # Annotate held positions with their move vs the prior quarter.
    for r in current:
        prior_entry = priors.get(r["manager_cik"])
        if prior_entry is None:
            # No prior quarter on file yet → leave the move undetermined rather
            # than mislabelling the whole book 'new'.
            r["prior_shares"] = r["prior_value"] = r["share_change"] = r["action"] = None
            continue
        prow = prior_entry[1].get(r["cusip"])
        prior_shares = prow.get("shares") if prow else None
        if prow is None:
            full = (prior_held or {}).get(r["manager_cik"])
            if full is not None:
                prior_shares = full.get(r["cusip"])
            elif sum(1 for p in prior_entry[1].values() if p.get("shares")) >= _TOP_N:
                # Only the prior top N is on file, so it may have been held below it.
                r["prior_shares"] = r["prior_value"] = r["share_change"] = r["action"] = None
                continue
        action, change = _classify(r.get("shares"), prior_shares)
        r["action"] = action
        r["share_change"] = change
        r["prior_shares"] = prior_shares
        r["prior_value"] = prow.get("value") if prow else None

    # Surface exits/sells: prior top holdings absent from the current top set.
    exits: list[dict[str, Any]] = []
    for mc, (_pp, pmap) in priors.items():
        top, all_held = cur_cusips.get(mc, set()), held.get(mc, {})
        sample = next((r for r in current if r["manager_cik"] == mc), None)
        if sample is None:
            continue
        for cusip, prow in pmap.items():
            ps = prow.get("shares")
            if cusip in top or not ps or all_held.get(cusip):
                continue
            exits.append({
                "manager_cik": mc,
                "manager_name": sample["manager_name"],
                "period_of_report": sample["period_of_report"],
                "accession_number": sample["accession_number"],
                "filed_at": sample["filed_at"],
                "rank": None,
                "cusip": cusip,
                "ticker": prow.get("ticker"),
                "issuer": prow.get("issuer"),
                "shares": 0.0,
                "value": 0.0,
                "pct_of_portfolio": 0.0,
                "prior_shares": ps,
                "prior_value": prow.get("value"),
                "share_change": -float(ps),
                "action": "exited",
            })
    return current + exits


def ingest_manager_portfolios() -> int:
    """Global pass: persist each manager's top-N holdings + their quarter move.

    Powers the Institutional Investors view ("what does Vanguard / BlackRock invest
    in, and what are they buying/selling"). Reuses the 13F cache the per-company
    `ingest_institutional` already populated this run (no extra EDGAR load) and
    diffs it against the prior quarter already stored here. As each new quarter is
    filed (after its Feb/May/Aug/Nov 15 deadline), `_populate_cache` picks it up and
    `_prior_lookup` rolls the comparison forward automatically — the new quarter
    becomes 'current', the previous one becomes 'prior'. No-ops cleanly when the
    cache is empty. Runs once per run, like entity_ingest.
    """
    if not _cache_populated or not _cache:
        return 0

    current = _build_current_rows()
    if not current:
        return 0

    rows = _annotate_moves(current, _prior_lookup(), _all_held())
    written = db.upsert_many(
        "manager_portfolios", rows,
        on_conflict="manager_cik,period_of_report,cusip",
    )
    if written:
        db.delete_stale_13f("manager_portfolios", "cusip", rows)
    logger.info(
        "  manager_portfolios: %d positions (%d exits) across %d managers",
        written, len(rows) - len(current), len(_cache),
    )
    return written


def ingest_institutional_global() -> int:
    """Once-per-run global pass: roll institutional data forward for the whole
    watchlist at O(1) EDGAR cost per quarter.

    Incrementally loads any manager 13Fs missing for the current filing quarter
    (none, once the quarter is captured → a single small warehouse query, no EDGAR),
    then refreshes per-company `institutional_holdings` for every watchlist name plus
    the `manager_portfolios` snapshot/diff. As each new quarter is filed it pulls the
    managers once and refreshes everyone; between quarters it no-ops. This replaces
    the old per-company 13F fetch, whose cost grew with the watchlist size and run
    frequency. Runs after the per-company loop, like entity_ingest.
    """
    if not _cache_populated:
        _populate_cache(only_missing=True)
    if not _cache:
        return 0
    holders = _write_all_holders()
    portfolios = ingest_manager_portfolios()
    logger.info(
        "  institutional global: %d holders + %d portfolio rows across %d managers",
        holders, portfolios, len(_cache),
    )
    return holders + portfolios


def _priors_from_rows(
    rows: list[dict[str, Any]],
) -> dict[str, tuple[str, dict[str, dict[str, Any]]]]:
    """Build the `_annotate_moves` priors shape from an in-memory quarter's rows."""
    out: dict[str, tuple[str, dict[str, dict[str, Any]]]] = {}
    for r in rows:
        mc, period = r.get("manager_cik"), r.get("period_of_report")
        if not mc or not period:
            continue
        out.setdefault(mc, (period, {}))[1][str(r.get("cusip"))] = r
    return out


def _recent_filing_quarters(n: int) -> list[tuple[int, int]]:
    """The last `n` 13F filing quarters, oldest first, ending at the latest available."""
    y, q = _latest_available_filing_quarter()
    out: list[tuple[int, int]] = []
    for _ in range(max(1, n)):
        out.append((y, q))
        q -= 1
        if q == 0:
            q, y = 4, y - 1
    out.reverse()
    return out


def _quarter_top_rows(year: int, quarter: int) -> list[dict[str, Any]]:
    """Fetch one filing quarter's top-N manager holdings (resets the module cache)."""
    global _cache, _cache_populated
    _cache = {}
    _cache_populated = False
    _populate_cache(year, quarter)
    return _build_current_rows()


def backfill_quarters(n: int = 2) -> int:
    """Backfill the last `n` 13F filing quarters: manager_portfolios (with diffs)
    AND per-company institutional_holdings.

    The live pipeline rolls the latest-vs-prior comparison forward automatically
    once two quarters are on file. This seeds that history so the Institutional
    Investors comparison works immediately on a fresh warehouse (or after new
    managers are added), instead of waiting a full quarter for a second data point
    to accumulate. Each quarter is fetched once from EDGAR (a one-shot cost, not the
    live path), diffed against the quarter before it, and upserted — so it is
    idempotent and safe to re-run or overlap with the main pipeline.

    It writes institutional_holdings too (not just manager_portfolios): the live
    pipeline treats a quarter present in manager_portfolios as "captured" and stops
    fetching it, so a portfolios-only backfill would otherwise leave per-company
    holders unwritten for that quarter.
    """
    total = 0
    prev: list[dict[str, Any]] | None = None
    prev_held: dict[str, dict[str, float]] = {}
    for year, quarter in _recent_filing_quarters(n):
        holdings = _quarter_top_rows(year, quarter)   # populates _cache for this quarter
        if not holdings:
            logger.warning("  backfill: no manager holdings for %dQ%d", year, quarter)
            continue
        if prev is None:
            # Oldest loaded quarter: no earlier quarter to diff against.
            for r in holdings:
                r["prior_shares"] = r["prior_value"] = r["share_change"] = r["action"] = None
            rows = holdings
        else:
            rows = _annotate_moves(holdings, _priors_from_rows(prev), _all_held(), prev_held)
        written = db.upsert_many(
            "manager_portfolios", rows,
            on_conflict="manager_cik,period_of_report,cusip",
        )
        if written:
            db.delete_stale_13f("manager_portfolios", "cusip", rows)
        holders = _write_all_holders()                # _cache still holds this quarter
        logger.info(
            "  backfill: %dQ%d (period %s) -> %d portfolio rows, %d holders",
            year, quarter, holdings[0].get("period_of_report"), written, holders,
        )
        total += written + holders
        prev = holdings  # top-N holdings only; exits are not a prior baseline
        prev_held = _all_held()
    return total
