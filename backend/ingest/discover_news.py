"""Discovery headlines: which US-listed stocks are in the news, watchlist or not.

Everything else reads news per watchlist company, so a stock nobody follows could never
appear. This makes ONE Google News request per news run (never one per stock), works out
which listed company each headline is about, and stores the matches in `market_news`
under category "Discover". The guid carries the ticker: "discover:<TICKER>:<title hash>".

Fail-soft: any problem logs and returns 0. No Discord alerts and no price lookups.
"""

import datetime as _dt
import hashlib
import json
import logging
import os
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import db
import news_score
from ingest.news_ingest import _HEADERS, _RSS_URL, _TIMEOUT, _pub_iso
from ingest.polite_fetch import SourceRefused, polite_open

logger = logging.getLogger(__name__)

CATEGORY = "Discover"
_ENABLED = os.environ.get("DISCOVER_NEWS_ENABLED", "1") == "1"
_MAX_ROWS = 40   # most rows one run can add
# Kept short on purpose: longer lists of phrases return more items but far fewer usable ones.
_QUERY = ('("stock is up" OR "stock surged" OR "stock jumped" OR "shares jumped" OR "stock plunged" OR "stock fell" OR '
          '"why shares" OR "stock slid" OR "stock dropped" OR "stock popped") when:2d')
_MAX_AGE_DAYS = 3   # Google sometimes ignores the date limit
_INDEX = Path(__file__).resolve().parents[2] / "frontend" / "public" / "sec-companies.json"

_SUFFIX = re.compile(r"\b(inc|incorporated|corp|corporation|co|company|companies|ltd|limited|plc|lp|llc|"
                     r"holdings?|group|trust|the|sa|nv|ag|se|new)\b")
_FUND = re.compile(r"\b(etf|etn|fund|funds|bitcoin|ethereum)\b", re.I)
_TICKER = re.compile(r"\((?:(?:NYSE|NASDAQ|NYSE American|AMEX)\s*:\s*)?([A-Z]{1,5}(?:[.-][A-Z])?)\)"
                     r"|\b(?:NYSE|NASDAQ|Nasdaq)\s*:\s*([A-Z]{1,5})\b")
_EVENT = re.compile(r"\b(surg|soar|jump|plung|tumbl|slid|slump|spik|pop|ralli|rally|drop|fell|fall|sink|sank|crash|"
                    r"acqui|merg|buyout|takeover|fda|approv|upgrad|downgrad|contract|guidance|earnings|bankrupt)", re.I)
_FILLER = re.compile(r'should know|stocks? to (buy|watch|sell)|\bvs\.? |undervalued|better buy|should you|price target|(dropped|raised|cut) to "?(strong|buy|hold|sell)', re.I)
# One-word company names that are also ordinary words before "stock" or "shares".
_ORDINARY = frozenset("tech growth energy value penny dividend bank chip gold oil top best global this "
                      "retail software meme space solar uranium crypto airline drug health".split())


def _norm(name: str) -> str:
    text = re.sub(r"['’]s\b", "", name.lower())
    return " ".join(_SUFFIX.sub(" ", re.sub(r"[^a-z0-9& ]", " ", text)).split())


def load_index(path: Path = _INDEX) -> tuple[set[str], dict[str, str]]:
    """(tickers, normalised company name -> ticker) from the bundled SEC list, without funds."""
    rows = [r for r in json.loads(path.read_text(encoding="utf-8")) if r.get("ticker") and not _FUND.search(r["name"])]
    names: dict[str, str] = {}
    for r in rows:
        names.setdefault(_norm(r["name"]), r["ticker"].upper())
    names.pop("", None)
    return {r["ticker"].upper() for r in rows}, names


def find_ticker(title: str, tickers: set[str], names: dict[str, str]) -> str | None:
    """The listed company a headline is about, or None when unsure."""
    for a, b in _TICKER.findall(title):
        hit = (a or b).replace(".", "-")
        if hit in tickers:
            return hit
    words = re.findall(r"[A-Za-z0-9&.'’-]+", title)
    for size in (4, 3, 2, 1):
        for i in range(len(words) - size + 1):
            part = words[i:i + size]
            if not all(w[0].isupper() or w[0].isdigit() for w in part):
                continue
            key = _norm(" ".join(part))
            if key not in names:
                continue
            if " " not in key:
                following = words[i + size].lower() if i + size < len(words) else ""
                if key in _ORDINARY or following not in ("stock", "shares"):
                    continue
            return names[key]
    return None


def parse(xml_bytes: bytes, tickers: set[str], names: dict[str, str]) -> list[dict[str, Any]]:
    """Headlines about a listed company and a real event, newest first."""
    oldest = (_dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(days=_MAX_AGE_DAYS)).isoformat()
    rows: dict[str, dict[str, Any]] = {}
    for item in ET.fromstring(xml_bytes).findall(".//item"):
        source = (item.findtext("source") or "").strip()
        title = (item.findtext("title") or "").strip()
        if source and title.endswith(f" - {source}"):
            title = title[: -len(source) - 3].strip()
        published = _pub_iso(item.findtext("pubDate"))
        link = (item.findtext("link") or "").strip()
        if not title or not published or published < oldest or not link.startswith("https://"):
            continue
        if _FILLER.search(title) or _FUND.search(title) or not _EVENT.search(title):
            continue
        ticker = find_ticker(title, tickers, names)
        if not ticker:
            continue
        guid = f"discover:{ticker}:{hashlib.sha256(f'{source}|{title}'.lower().encode()).hexdigest()[:16]}"
        rows[guid] = {
            "guid": guid, "source": source or None, "category": CATEGORY,
            "importance": news_score.assess(title, "", source=source, base=0)["impact"],
            "title": title[:500], "link": link, "summary": None, "published_at": published,
        }
    return sorted(rows.values(), key=lambda r: r["published_at"], reverse=True)[:_MAX_ROWS]


def ingest_discover_news_global() -> int:
    """One request, then store headlines not seen before. Returns how many were new."""
    if not _ENABLED:
        return 0
    try:
        tickers, names = load_index()
        req = urllib.request.Request(_RSS_URL.format(q=urllib.parse.quote_plus(_QUERY)), headers=_HEADERS)
        with polite_open(req, _TIMEOUT) as resp:
            rows = parse(resp.read(), tickers, names)
    except (SourceRefused, urllib.error.URLError, TimeoutError, OSError, ValueError, ET.ParseError) as exc:
        logger.warning("  discover_news: skipped this run (%s)", type(exc).__name__)
        return 0
    seen = db.get_seen_market_guids([r["guid"] for r in rows])
    new = [r for r in rows if r["guid"] not in seen]
    if new:
        db.upsert_market_news(new)
    logger.info("  discover_news: %d matched, %d new", len(rows), len(new))
    return len(new)
