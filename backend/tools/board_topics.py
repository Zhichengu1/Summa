#!/usr/bin/env python3
"""Economy topics on 4chan's /biz/ → `board_threads` + a daily Discord digest.

Thin entry point around ingest.board_topics_ingest, run by summa-boards.yml. Edgar-free.

Run from backend/:
    python -m tools.board_topics              # refresh
    python -m tools.board_topics --digest     # refresh and post the digest
    python -m tools.board_topics --dry-run    # print what would be stored; no database
"""

import logging
import sys

from dotenv import load_dotenv

load_dotenv()

from ingest import board_topics_ingest as boards  # noqa: E402  (needs env loaded first)

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except (AttributeError, ValueError):
        pass

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s | %(message)s", stream=sys.stdout)
logger = logging.getLogger("summa.boards")


def main() -> int:
    """Run the pass once."""
    if "--dry-run" in sys.argv[1:]:
        catalog = boards.fetch_catalog()
        rows = boards.build_rows(catalog)
        for r in sorted(rows, key=lambda r: -r["replies"]):
            print(f"{r['replies']:>4}  {','.join(r['topics']):<28} {r['title'] or '(title hidden)'}")
        print(f"{len(rows)} of {sum(len(p['threads']) for p in catalog)} threads are about the economy")
        return 0
    written = boards.ingest_board_topics_global(digest="--digest" in sys.argv[1:])
    logger.info("board topics: %d threads stored", written)
    return 0 if written else 1


if __name__ == "__main__":
    raise SystemExit(main())
