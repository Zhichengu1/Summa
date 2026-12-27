"""Catalyst extractors → earnings_events / corporate_events / late_filings /
securities_offerings.

8-K events:   eightk.items → classify by item code → corporate_events
              Item 2.02 presence → earnings_events marker row
NT filings:   NT 10-K / NT 10-Q → late_filings
Offerings:    S-3 / 424B* → securities_offerings (deal object from edgartools)
"""

import logging
import re
from datetime import date
from typing import Any

import db
from edgar_cache import get_company

logger = logging.getLogger(__name__)

# Results figures come from SEC's structured data, never from press-release wording: a
# release quotes segment revenue, full-year guidance and adjusted EPS beside the totals,
# and picking among them by phrase was wrong about one time in six.
_RESULT_FIELDS = {
    "revenue": "summa_ReportedQuarterRevenue",
    "net_income": "summa_ReportedQuarterNetIncome",
    "diluted_eps": "summa_ReportedQuarterEPSDiluted",
}
# Results are announced this many days after the quarter they cover.
_RESULT_LAG_DAYS = (5, 62)


def figures_for(reported_date: str | None, quarters: list[dict[str, Any]]) -> dict[str, float | None]:
    """The quarter's reported figures for a results announcement, None where not on file.

    None until the 10-Q is filed, and always for a fourth quarter, which companies only
    report inside the full year.
    """
    out: dict[str, float | None] = dict.fromkeys(_RESULT_FIELDS)
    if not reported_date:
        return out
    day = date.fromisoformat(reported_date[:10])
    lo, hi = _RESULT_LAG_DAYS
    ends = {q["period_end"] for q in quarters if lo <= (day - date.fromisoformat(q["period_end"])).days <= hi}
    if ends:
        end = max(ends)
        by_concept = {q["concept"]: q["value"] for q in quarters if q["period_end"] == end}
        out = {field: by_concept.get(concept) for field, concept in _RESULT_FIELDS.items()}
    return out


def refresh_earnings_figures(cik: str, ticker: str) -> int:
    """Set revenue, net income and EPS on this company's results rows. Returns rows changed."""
    events, quarters = db.fetch_earnings_inputs(cik)
    changed = []
    for e in events:
        figures = figures_for(e["reported_date"], quarters)
        if any(e[k] != v for k, v in figures.items()):
            changed.append({"cik": cik, "ticker": ticker, "accession_number": e["accession_number"], **figures})
    return db.upsert_many("earnings_events", changed, on_conflict="accession_number")


# 8-K item code → event class (README catalyst taxonomy)
_ITEM_CLASS: dict[str, str] = {
    "1.01": "M&A",         "1.02": "M&A",         "1.03": "other",
    "2.01": "M&A",         "2.02": "earnings",     "2.03": "other",
    "2.04": "other",       "2.05": "other",        "2.06": "other",
    "3.01": "other",       "3.02": "dilution",     "3.03": "dilution",
    "4.01": "other",       "4.02": "restatement",
    "5.01": "other",       "5.02": "exec_change",  "5.03": "other",
    "5.04": "other",       "5.07": "other",        "5.08": "other",
    "6.01": "other",       "6.02": "other",        "6.03": "other",
    "7.01": "other",       "8.01": "other",        "9.01": "other",
}
_EARNINGS_CODE = "2.02"

# Exhibit lists, and the "furnished, not filed" boilerplate around a results release
# (its figures are parsed separately), say nothing worth storing.
_NO_EXCERPT_ITEMS = {"2.02", "9.01"}
_EXCERPT_MAX = 500
# The item's own heading: "Item 5.02 Departure of Directors ...;" up to the first
# line break, or just the number when the text has no line breaks.
_RE_ITEM_HEADING = re.compile(r"^\s*item\s+\d+\.\s*\d+\.?[^\n]{0,200}\n", re.I)
_RE_ITEM_NUMBER = re.compile(r"^\s*item\s+\d+\.\s*\d+\.?\s*", re.I)

_NT_FORMS = ["NT 10-K", "NT 10-Q"]
_OFFERING_FORMS = ["S-3", "424B5", "424B4", "424B3", "424B2"]


def _iso(f: Any) -> str | None:
    d = getattr(f, "filing_date", None)
    return f"{d}T16:00:00+00:00" if d else None


def _safe_str(v: Any) -> str | None:
    if v is None:
        return None
    s = str(v).strip()
    return s or None


def _safe_float(v: Any) -> float | None:
    if v is None:
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _item_excerpt(text: Any) -> str | None:
    """The opening of one 8-K item in the filing's own words, without its heading.

    edgartools returns the item as a plain string. The excerpt ends on a sentence when
    one ends in the second half of the limit, otherwise on a word with an ellipsis.
    """
    raw = str(text or "").strip()
    body, had_heading = _RE_ITEM_HEADING.subn("", raw, count=1)
    if not had_heading:
        body = _RE_ITEM_NUMBER.sub("", raw, count=1)
    body = re.sub(r"\s+", " ", body).strip()
    if len(body) <= _EXCERPT_MAX:
        return body or None
    cut = body[:_EXCERPT_MAX]
    end = max(cut.rfind(". "), cut.rfind("; "))
    if end >= _EXCERPT_MAX // 2:
        return cut[: end + 1]
    return cut.rsplit(" ", 1)[0] + "…"


def ingest_events(cik: str, ticker: str) -> int:
    """Ingest 8-K / NT / offering catalysts for one company."""
    company = get_company(cik)
    total = 0
    total += _ingest_8k(company, cik, ticker)
    total += _ingest_nt(company, cik, ticker)
    total += _ingest_offerings(company, cik, ticker)
    return total


# ─── 8-K ─────────────────────────────────────────────────────────────────────

def _ingest_8k(company: Any, cik: str, ticker: str) -> int:
    try:
        filings = company.get_filings(form="8-K").head(30)
    except Exception:
        logger.exception("  get_filings(8-K) failed for %s", ticker)
        return 0

    corp_rows: list[dict[str, Any]] = []
    earn_rows: list[dict[str, Any]] = []

    for f in filings:
        try:
            eightk = f.obj()
            items: list[str] = getattr(eightk, "items", None) or []
            if not items:
                continue

            accession_no = str(getattr(f, "accession_no", "") or "")
            filed_at = _iso(f)
            event_date = _safe_str(
                getattr(f, "period_of_report", None) or getattr(f, "filing_date", None)
            )

            has_earnings = any(
                item.replace("Item ", "").strip() == _EARNINGS_CODE for item in items
            )

            for item in items:
                code = item.replace("Item ", "").strip()
                event_class = _ITEM_CLASS.get(code, "other")

                summary_text = None
                if code not in _NO_EXCERPT_ITEMS:
                    try:
                        summary_text = _item_excerpt(eightk[item])
                    except Exception:
                        logger.debug("  8-K item text failed for %s %s", accession_no, code)

                corp_rows.append({
                    "cik": cik, "ticker": ticker,
                    "accession_number": accession_no,
                    "event_date": event_date,
                    "item_code": code,
                    "event_class": event_class,
                    "summary": summary_text,
                    "filed_at": filed_at,
                })

            if has_earnings:
                earn_rows.append({
                    "cik": cik, "ticker": ticker,
                    "accession_number": accession_no,
                    "period": _safe_str(getattr(f, "period_of_report", None)),
                    "reported_date": event_date,
                    "guidance_action": None,
                    "guidance_low": None, "guidance_high": None,
                    "filed_at": filed_at,
                })
        except Exception:
            logger.exception("  8-K parse error for %s accession %s",
                             ticker, getattr(f, "accession_no", "?"))

    written = 0
    if corp_rows:
        written += db.upsert_many(
            "corporate_events", corp_rows, on_conflict="accession_number,item_code"
        )
    if earn_rows:
        written += db.upsert_many(
            "earnings_events", earn_rows, on_conflict="accession_number"
        )
        refresh_earnings_figures(cik, ticker)
    logger.info("  %s 8-K: %d events, %d earnings markers", ticker, len(corp_rows), len(earn_rows))
    return written


# ─── Late filings (NT) ───────────────────────────────────────────────────────

def _ingest_nt(company: Any, cik: str, ticker: str) -> int:
    rows: list[dict[str, Any]] = []
    for nt_form in _NT_FORMS:
        subject = nt_form.replace("NT ", "")
        try:
            filings = company.get_filings(form=nt_form).head(10)
        except Exception:
            continue
        for f in filings:
            accession_no = str(getattr(f, "accession_no", "") or "")
            if not accession_no:
                continue
            rows.append({
                "cik": cik, "ticker": ticker,
                "accession_number": accession_no,
                "nt_form": nt_form,
                "subject_form": subject,
                "period": _safe_str(getattr(f, "period_of_report", None)),
                "reason_excerpt": None,
                "filed_at": _iso(f),
            })

    if not rows:
        return 0
    written = db.upsert_many("late_filings", rows, on_conflict="accession_number")
    logger.info("  %s NT: %d late filings", ticker, written)
    return written


# ─── Securities offerings ─────────────────────────────────────────────────────

def _ingest_offerings(company: Any, cik: str, ticker: str) -> int:
    rows: list[dict[str, Any]] = []
    for form in _OFFERING_FORMS:
        try:
            filings = company.get_filings(form=form).head(10)
        except Exception:
            continue
        for f in filings:
            accession_no = str(getattr(f, "accession_no", "") or "")
            if not accession_no:
                continue

            offering_type = None
            amount = None
            shares = None
            try:
                obj = f.obj()
                deal = getattr(obj, "deal", None)
                if deal:
                    offering_type = _safe_str(getattr(deal, "offering_type", None))
                    amount = _safe_float(getattr(deal, "gross_proceeds", None))
                    shares = _safe_float(getattr(deal, "shares", None))
            except Exception:
                pass

            rows.append({
                "cik": cik, "ticker": ticker,
                "accession_number": accession_no,
                "form": form,
                "offering_type": offering_type,
                "amount": amount,
                "shares": shares,
                "filed_at": _iso(f),
            })

    if not rows:
        return 0
    written = db.upsert_many("securities_offerings", rows, on_conflict="accession_number")
    logger.info("  %s offerings: %d", ticker, written)
    return written
