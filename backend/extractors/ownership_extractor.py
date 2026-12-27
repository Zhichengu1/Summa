"""Large stakes (Schedules 13D/13G) and planned insider sales (Form 144).

→ `beneficial_ownership` and `proposed_sales` tables.

13D/13G:  filed by holders of 5% or more. 13D = may seek influence; 13G = passive.
Form 144: an insider's notice of a planned sale, filed before the trade.

Both are read from the filing itself (`filing_xml`). A company's EDGAR index also lists
stakes IT holds in others, so filings about another company are skipped.
"""

import logging
from collections.abc import Callable
from typing import Any

import db
from edgar_cache import get_company
from extractors.filing_xml import parse_form144, parse_schedule13

logger = logging.getLogger(__name__)

# Amendments come back with the base form. The SEC renamed "SC 13x" to "SCHEDULE 13x" in
# December 2024; both are needed for a full history.
_BENEFICIAL_FORMS = ["SCHEDULE 13D", "SCHEDULE 13G", "SC 13D", "SC 13G"]
_LOOKBACK = 20


def ingest_ownership(cik: str, ticker: str, *, accessions: dict[str, set[str]] | None = None) -> int:
    """Ingest 13D/13G and Form 144 filings for one company.

    Filings already stored are not read again, unless `accessions` ({table: set}) names
    exactly which ones to (re)read, as the repair tool does.
    """
    stakes = _ingest(
        cik, ticker, "beneficial_ownership", _BENEFICIAL_FORMS, _stake_row,
        only=(accessions or {}).get("beneficial_ownership"), repair=accessions is not None,
    )
    sales = _ingest(
        cik, ticker, "proposed_sales", ["144"], _sale_row,
        only=(accessions or {}).get("proposed_sales"), repair=accessions is not None,
    )
    return stakes + sales


def _stake_row(f: Any) -> dict[str, Any]:
    parsed = parse_schedule13(f.full_text_submission())
    activist = "13D" in f.form.upper()
    return {
        **parsed, "schedule": "SC 13D" if activist else "SC 13G",
        "is_activist": activist, "purpose_excerpt": None,
    }


def _sale_row(f: Any) -> dict[str, Any]:
    return parse_form144(f.xml())


def _ingest(
    cik: str, ticker: str, table: str, forms: list[str],
    read: Callable[[Any], dict[str, Any]], *, only: set[str] | None, repair: bool,
) -> int:
    if repair and not only:
        return 0
    known = set() if repair else db.fetch_accessions(table, cik)
    company = get_company(cik)
    rows: list[dict[str, Any]] = []
    other_company: list[str] = []
    for form in forms:
        try:
            filings = company.get_filings(form=form)
            filings = [f for f in filings if f.accession_no in only] if only else filings.head(_LOOKBACK)
        except Exception:
            logger.exception("  get_filings(%s) failed for %s", form, ticker)
            continue
        for f in filings:
            if f.accession_no in known:
                continue
            try:
                parsed = read(f)
            except Exception:
                logger.exception("  %s parse error for %s accession %s", form, ticker, f.accession_no)
                continue
            if parsed.pop("issuer_cik") != int(cik):
                other_company.append(f.accession_no)
                continue
            rows.append({
                "cik": cik, "ticker": ticker, "accession_number": f.accession_no,
                "filed_at": f"{f.filing_date}T16:00:00+00:00", **parsed,
            })
    written = db.upsert_many(table, rows, on_conflict="accession_number")
    if repair:
        db.delete_filing_rows(table, cik, other_company)
    logger.info("  %s %s: %d new, %d about other companies skipped", ticker, table, written, len(other_company))
    return written
