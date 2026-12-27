"""Economy talk on 4chan's Business & Finance board (/biz/) → `board_threads`.

A GLOBAL pass run every two hours by summa-boards.yml. One request reads the board's
public catalog (https://github.com/4chan/4chan-API: keyless, read-only, one request per
second at most). Threads whose opening post is about the economy are stored with their
topics, reply count and link; everything else, including most crypto and joke threads, is
dropped. Counting new threads per topic per day shows what the board has started talking
about.

The API terms shape this module: the source must be named and linked, its name may not
title a feature, and the board may not be re-hosted. So only a short title is kept, never
the post, the author or any image.

This is anonymous, unverified talk, often promotional or a joke. It says what people are
discussing, never what is true. Titles containing slurs or attacks on groups are not
stored (the thread still counts). Fail-soft like every other non-SEC source.
"""

import datetime as _dt
import html
import json
import logging
import re
import urllib.error
import urllib.request
from typing import Any

import db

logger = logging.getLogger(__name__)

BOARD = "biz"
_CATALOG_URL = f"https://a.4cdn.org/{BOARD}/catalog.json"
_THREAD_URL = f"https://boards.4chan.org/{BOARD}/thread/{{no}}"
_HEADERS = {"User-Agent": "Summa/1.0 (research dashboard)"}
_TIMEOUT = 20
_RUN_EVERY_H = 2                                 # summa-boards.yml schedule
_TITLE_MAX = 140

# topic key → (label, pattern). Keys are stored, so never rename one. Patterns ask for the
# economic sense of a word: "rates" alone, "jobs" alone or "gold" as a colour don't count.
TOPICS: dict[str, tuple[str, re.Pattern[str]]] = {k: (label, re.compile(p, re.I)) for k, (label, p) in {
    "inflation": ("Inflation and prices", r"\binflation|\bdeflation|\bstagflation|\bcpi\b|\bppi\b|cost of living|\bprice (?:hike|increase|control)s?\b|purchasing power|grocery (?:price|bill)s?"),
    "rates": ("Interest rates and the Fed", r"federal reserve|\bthe fed\b|\bfomc\b|\bpowell\b|interest rates?|\brate (?:cut|hike)s?\b|\bmoney print|\bquantitative (?:easing|tightening)|\bcentral banks?\b|\btreasury yields?|\bbond (?:market|yield)s?|\btreasuries\b"),
    "jobs": ("Jobs and layoffs", r"\blay-?offs?\b|\blaid off\b|\bunemploy|\bjob(?:s)? (?:market|report|loss|losses|numbers|cuts)\b|\bhiring freeze|(?:can'?t|cannot) (?:find|get) (?:a |any )?(?:job|work)\b|\bdisplaced\b.{0,30}\bworkers?|\bnon-?farm|\bminimum wage|\bwage (?:growth|stagnation)"),
    "recession": ("Recession and crashes", r"\brecession|\b(?:great |economic )depression\b|\bmarket crash|\bcrash(?:es|ing)? (?:the )?(?:market|economy)|\b(?:stock|housing|economic|financial|ai|everything) (?:market )?(?:crash|bubble|collapse|crisis)|\beconom(?:y|ic) (?:is )?(?:collaps|crash|slow)|\bblack (?:monday|swan)|\bbear market"),
    "economy": ("The economy in general", r"\beconom(?:y|ies|ics|ic)\b|\bgdp\b|\bmiddle class\b|\bconsumer (?:spending|confidence|debt)"),
    "housing": ("Housing", r"\bhousing\b|\bmortgage|\breal estate|\bhome ?(?:prices?|owners?|buyers?)\b|\bhouse prices?|\brent(?:s|ers?)? (?:is|are|increase|prices?|control)"),
    "trade": ("Tariffs and trade", r"\btariffs?\b|\btrade (?:war|deal|deficit)|\bsanctions?\b|\bsupply chains?|\bexport (?:ban|control)s?"),
    "government": ("Government debt and taxes", r"\bnational debt|\bdebt ceiling|\bgovernment (?:shutdown|spending|debt)|\b(?:income|wealth|property|capital gains|corporate) tax|\btax(?:es)? (?:cut|hike|increase|season|the rich)s?|\bsocial security\b|\bstimulus\b|\bubi\b|\buniversal basic income|\bbudget deficit"),
    "currency": ("Dollar and currencies", r"\bus dollar\b(?! ?s)|\b(?:the|strong|weak) dollar\b|\bdollar (?:collapse|index|is)|\bdedollari[sz]|\breserve currency|\bdxy\b|\bforex\b|\b(?:yen|yuan|euro|ruble|rupee) (?:carry|is|collapse|crash|falls?|drops?)|\bfiat (?:money|currency|collapse)"),
    "energy": ("Oil and energy", r"\bcrude\b|\boil (?:price|stock|market|field|is)s?|\bopec\b|\bgas(?:oline)? prices?|\bnatural gas|\buranium|\benergy (?:crisis|price|stock)s?"),
    "metals": ("Gold and metals", r"\bprecious metals?|\bgold (?:price|standard|is|and silver|bars?|stock)|\bsilver (?:price|squeeze|is|bars?|stock)|\bbullion\b|\bbuy(?:ing)? (?:gold|silver)\b|\bcopper price"),
    "banks": ("Banks and credit", r"\bbank (?:run|failure|collapse|crisis)|\bbanking (?:crisis|system)|\bcredit (?:crunch|crisis|card debt)|\bprivate credit|\bdefaults? on\b|\bdelinquen|\bbailouts?\b|\bstudent loans?"),
    "ai_economy": ("AI and work", r"\bai\b.{0,60}\b(?:jobs?|workers?|unemploy\w*|bubble|econom\w*|replac\w+)|\b(?:jobs?|workers?|econom\w*|replac\w+)\b.{0,60}\bai\b"),
    "stocks": ("Stock market", r"\bstock market\b|\bs&p ?500|\bs&p\b|\bnasdaq\b|\bdow jones|\bspy\b|\bbull market|\bsanta rally|\bindex funds?|\bshort squeeze"),
}.items()}

# Not stored as a title: slurs, and any mention of the groups this board targets.
_HIDE_TITLE = re.compile(
    r"n[i1]gg|f[a4]gg?|\bfags?\b|k[i1]ke|\bjew|\bjoo+s?\b|\bgoy|shalom|\boy vey|zionis|hitler|nazi|holocaust|"
    r"tr[a4]nn|\bretard|\bpaje+t|\bjeet|\bsp[i1]c\b|\bch[i1]nk|\bmuslim|\bblacks\b|\bwhites\b|\brape|\bcunt|\bwhores?\b", re.I)
# Crypto price talk borrows market words ("bear market", "$70M US dollars"). A thread that
# mentions a coin counts only when its subject line itself is about the economy.
_CRYPTO = re.compile(
    r"\b(?:crypto\w*|bitcoin|btc|eth|ethereum|solana|xrp|ripple|chainlink|link marines?|monero|xmr|"
    r"doge\w*|shib\w*|altcoins?|alts|memecoins?|stablecoins?|tokens?|coinbase|binance|web3|defi)\b", re.I)
_LEAD_CHARS = 300                                # a passing mention deep in a long post isn't the topic
_GENERAL = re.compile(r"^\s*/[\w&]+/")           # recurring "/smg/ - ..." threads: their body is a fixed link list


def _plain(markup: str | None) -> str:
    """Post HTML → text without quotes of other posts, links or code."""
    text = re.sub(r"<br\s*/?>", "\n", markup or "").replace("<wbr>", "")
    text = html.unescape(re.sub(r"<[^>]+>", "", text))
    return re.sub(r"https?://\S+|>>\d+", " ", text)


def detect_topics(subject: str, body: str) -> list[str]:
    """Economic topics of an opening post; [] when it is about something else."""
    lead = f"{subject}\n{body.strip()[:_LEAD_CHARS]}"
    text = subject if _GENERAL.match(subject) or _CRYPTO.search(lead) else lead
    found = [key for key, (_label, pattern) in TOPICS.items() if pattern.search(text)]
    # "economy" is the catch-all: drop it when something more specific matched.
    return [k for k in found if k != "economy"] if len(found) > 1 else found


def _title(subject: str, body: str) -> str | None:
    """A short label for the thread, or None when it should not be repeated."""
    first = subject or next((ln.lstrip("> ").strip() for ln in body.split("\n") if ln.lstrip("> ").strip()), "")
    if _HIDE_TITLE.search(f"{subject}\n{first}"):
        return None
    first = re.sub(r"\s+", " ", first).lstrip("> ").strip()
    return (first if len(first) <= _TITLE_MAX else first[:_TITLE_MAX].rsplit(" ", 1)[0] + "…") or None


def _iso(epoch: int) -> str:
    return _dt.datetime.fromtimestamp(epoch, _dt.timezone.utc).isoformat()


def build_rows(catalog: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """`board_threads` rows for the on-topic threads of a catalog. Pure."""
    rows: list[dict[str, Any]] = []
    for thread in (t for page in catalog for t in page.get("threads", [])):
        if thread.get("sticky"):
            continue
        subject, body = _plain(thread.get("sub")).strip(), _plain(thread.get("com"))
        topics = detect_topics(subject, body)
        if topics:
            rows.append({
                "board": BOARD, "thread_no": thread["no"],
                "created_at": _iso(thread["time"]),
                "last_reply_at": _iso(thread.get("last_modified") or thread["time"]),
                "title": _title(subject, body), "topics": topics,
                "replies": int(thread.get("replies") or 0),
                "url": _THREAD_URL.format(no=thread["no"]),
            })
    return rows


def fetch_catalog() -> list[dict[str, Any]]:
    """The board's current threads (one request), [] if unchanged. Raises on failure.

    The API rules ask for If-Modified-Since; runs keep no state, so the interval between
    them stands in for the last read.
    """
    since = _dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(hours=_RUN_EVERY_H)
    req = urllib.request.Request(
        _CATALOG_URL, headers={**_HEADERS, "If-Modified-Since": since.strftime("%a, %d %b %Y %H:%M:%S GMT")})
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 304:
            return []
        raise
    if not isinstance(data, list):
        raise ValueError("unexpected catalog shape")
    return data


# ─── What is picking up ───────────────────────────────────────────────────────
# Mirrored in frontend/lib/domain/boards.ts.
_BASE_DAYS = 7
_MIN_BASE_DAYS = 3
_RISING_MIN = 3
_RISING_X = 2.0


def topic_activity(rows: list[dict[str, Any]], now: _dt.datetime) -> list[dict[str, Any]]:
    """Per topic: new threads in the last 24h against the daily average of the week before.

    `average` is None until three full days have been collected. Threads older than the
    first collection are left out: only the survivors of those days were ever seen.
    """
    if not rows:
        return []
    day = _dt.timedelta(days=1)
    parse = _dt.datetime.fromisoformat
    start = min(parse(r["first_seen_at"]) for r in rows)
    span = min(_BASE_DAYS, (now - day - start) / day)
    out = []
    for key, (label, _pattern) in TOPICS.items():
        mine = [r for r in rows if key in r["topics"]]
        recent = [r for r in mine if parse(r["created_at"]) > now - day]
        before = [r for r in mine if max(start, now - day * (_BASE_DAYS + 1)) <= parse(r["created_at"]) <= now - day]
        average = len(before) / span if span >= _MIN_BASE_DAYS else None
        if recent:
            out.append({
                "key": key, "label": label, "threads": len(recent), "average": average,
                "rising": average is not None and len(recent) >= _RISING_MIN and len(recent) >= _RISING_X * average,
                "top": sorted((r for r in recent if r["title"]), key=lambda r: -r["replies"])[:2],
            })
    return sorted(out, key=lambda t: (not t["rising"], -t["threads"]))


def ingest_board_topics_global(*, digest: bool = False) -> int:
    """Refresh `board_threads` and optionally post the daily digest. Returns rows written."""
    try:
        rows = build_rows(fetch_catalog())
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        logger.exception("board catalog fetch failed")
        return 0
    written = db.upsert_board_threads(rows)
    if digest:
        now = _dt.datetime.now(_dt.timezone.utc)
        since = (now - _dt.timedelta(days=_BASE_DAYS + 1)).isoformat()
        from enrichment import discord_notify  # noqa: PLC0415 — only the digest run needs it
        discord_notify.notify_board_topics(topic_activity(db.fetch_board_threads(since), now))
    return written
