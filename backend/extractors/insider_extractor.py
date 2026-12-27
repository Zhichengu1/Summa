"""Insider transactions (Form 4) → `insider_transactions`.

Dates, sides, sizes, prices and the 10b5-1 plan flag come from the filing's own XML
(`filing_xml.parse_form4`). edgartools supplies only the insider's name and position: its
summary has no trade date, and falling back to the filing date dated trades days late.
"""

import logging
from typing import Any

import db
from edgar_cache import get_company
from extractors.filing_xml import parse_form4

logger = logging.getLogger(__name__)

_KEY = ["accession_number", "filer_name", "transaction_date", "transaction_code", "shares"]


def _safe_str(v: Any) -> str | None:
    if v is None:
        return None
    s = str(v).strip()
    return s or None


def ingest_insider(
    cik: str, ticker: str, *, lookback: int = 50, accessions: set[str] | None = None,
) -> int:
    """Ingest Form 4 trades for one company: the newest `lookback`, or just `accessions`."""
    try:
        filings = get_company(cik).get_filings(form="4")
        filings = [f for f in filings if f.accession_no in accessions] if accessions else filings.head(lookback)
    except Exception:
        logger.exception("  get_filings(4) failed for %s", ticker)
        return 0

    rows: list[dict[str, Any]] = []
    read: list[str] = []
    for f in filings:
        try:
            parsed = parse_form4(f.xml())
            if parsed["issuer_cik"] == int(cik):     # else: this company trading in another
                summary = f.obj().get_ownership_summary()
                rows.extend({
                    "cik": cik, "ticker": ticker,
                    "accession_number": f.accession_no,
                    "filer_name": _safe_str(getattr(summary, "insider_name", None)),
                    "filer_title": _safe_str(getattr(summary, "position", None)),
                    "filing_url": getattr(f, "filing_url", None) or getattr(f, "url", None),
                    "filed_at": f"{f.filing_date}T16:00:00+00:00",
                    **trade,
                } for trade in parsed["trades"])
            read.append(f.accession_no)
        except Exception:
            logger.exception("  Form 4 parse error for %s accession %s",
                             ticker, getattr(f, "accession_no", "?"))

    written = db.replace_filing_rows("insider_transactions", cik, read, rows, _KEY)
    logger.info("  %s insider: %d transactions", ticker, written)
    return written
