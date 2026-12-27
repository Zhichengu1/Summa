#!/usr/bin/env python3
"""One-off: re-read filings already stored so older rows match what SEC has on file.

Before 2026-12-27 insider trades carried the filing date, planned sales and large stakes
named the company itself as the seller or holder, some stakes sat under the wrong company,
and results figures were guessed from press-release wording. The pipeline only revisits
recent filings, so this corrects the rest. Safe to stop and run again.

Run from backend/ as a module:
    python -m tools.repair_source_details                    # every company
    python -m tools.repair_source_details --ticker AAPL
    python -m tools.repair_source_details --only insider      # insider | ownership | earnings
"""

import argparse
import logging
import os
import sys

from dotenv import load_dotenv

load_dotenv()          # before edgar is imported: it reads its rate limit at import time
# SEC's 10/s ceiling covers all machines together, and the pipeline may be running at 5.
os.environ["EDGAR_RATE_LIMIT_PER_SEC"] = "4"

from edgar import set_identity  # noqa: E402

import db  # noqa: E402
from extractors import event_extractor, insider_extractor, ownership_extractor  # noqa: E402
from ingest import data_ingest  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s | %(message)s", stream=sys.stdout)
logger = logging.getLogger("summa.repair")
set_identity(os.environ.get("EDGAR_IDENTITY", "Summa/1.0 (contact@example.com)"))


def main() -> int:
    """Re-read stored filings company by company."""
    ap = argparse.ArgumentParser(description="Correct stored filing details from SEC.")
    ap.add_argument("--ticker")
    ap.add_argument("--only", choices=["insider", "ownership", "earnings"])
    args = ap.parse_args()

    companies = [
        c for c in db._select_all("companies", "cik, ticker", order="ticker")
        if not args.ticker or c["ticker"] == args.ticker.upper()
    ]
    failed = 0
    for c in companies:
        cik, ticker = c["cik"], c["ticker"]
        try:
            if args.only in (None, "insider"):
                stored = db.fetch_accessions("insider_transactions", cik)
                if stored:
                    insider_extractor.ingest_insider(cik, ticker, accessions=stored)
            if args.only in (None, "ownership"):
                ownership_extractor.ingest_ownership(cik, ticker, accessions={
                    t: db.fetch_accessions(t, cik) for t in ("beneficial_ownership", "proposed_sales")
                })
                ownership_extractor.ingest_ownership(cik, ticker)   # stakes missed since the 2024 renaming
            if args.only in (None, "earnings"):
                data_ingest.ingest_reported_quarters(cik, ticker)
                event_extractor.refresh_earnings_figures(cik, ticker)
        except Exception:
            failed += 1
            logger.exception("repair failed for %s", ticker)
    logger.info("Repair finished: %d companies, %d failed", len(companies), failed)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
