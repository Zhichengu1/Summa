"""Pure parsers for SEC ownership filings: Form 4, Form 144 and Schedules 13D/13G.

They read the filing's own XML and header, so every stored figure is one the filer
reported. No network and no database here. Each result carries `issuer_cik`, the company
the filing is ABOUT: a company's EDGAR index also lists filings it made about others.
"""

import re
from typing import Any
from xml.etree import ElementTree as ET

_XML_BLOCK = re.compile(r"<XML>\s*(.*?)\s*</XML>", re.S)
_HEADER_CIK = re.compile(r"CENTRAL INDEX KEY:\s*(\d+)")
_HEADER_NAME = re.compile(r"COMPANY CONFORMED NAME:\s*(.+)")


def _root(xml: str) -> ET.Element:
    """Parse XML with namespaces dropped, so tags match by local name."""
    root = ET.fromstring(xml.strip().encode("utf-8"))
    for el in root.iter():
        el.tag = str(el.tag).rsplit("}", 1)[-1]
    return root


def _text(el: ET.Element, path: str) -> str | None:
    """Text at `path`, unwrapping Form 4's <value> children."""
    found = el.find(path)
    if found is None:
        return None
    inner = found.find("value")
    return ((inner if inner is not None else found).text or "").strip() or None


def _num(value: str | None) -> float | None:
    try:
        return float(value.replace(",", "").replace("%", "").replace("$", "")) if value else None
    except ValueError:
        return None


def _cik(value: str | None) -> int | None:
    return int(value) if value and value.strip().isdigit() else None


def _us_date(value: str | None) -> str | None:
    m = re.fullmatch(r"(\d{2})/(\d{2})/(\d{4})", value or "")
    return f"{m[3]}-{m[1]}-{m[2]}" if m else None


# ─── Form 4 ───────────────────────────────────────────────────────────────────

def parse_form4(xml: str) -> dict[str, Any]:
    """{issuer_cik, trades}: each trade as filed, common stock before derivatives.

    The warehouse key is (date, code, shares), so lots that share it are merged into one
    trade at their average price, and a derivative line that mirrors a stock line (an
    option exercise is reported in both tables) is dropped.
    """
    root = _root(xml)
    plan = (_text(root, "aff10b5One") or "").lower() in ("1", "true")
    trades: list[dict[str, Any]] = []
    for tag in ("nonDerivativeTransaction", "derivativeTransaction"):
        for el in root.iter(tag):
            trades.append({
                "derivative": tag == "derivativeTransaction",
                "transaction_date": (_text(el, "transactionDate") or "")[:10] or None,
                "transaction_code": _text(el, "transactionCoding/transactionCode"),
                "acquired_disposed": _text(el, "transactionAmounts/transactionAcquiredDisposedCode"),
                "shares": _num(_text(el, "transactionAmounts/transactionShares")),
                "price": _num(_text(el, "transactionAmounts/transactionPricePerShare")),
                "shares_after": _num(_text(el, "postTransactionAmounts/sharesOwnedFollowingTransaction")),
                "is_10b5_1": plan,
            })
    out: dict[tuple, dict[str, Any]] = {}
    pending = trades
    while pending:
        again: list[dict[str, Any]] = []
        for t in pending:
            key = (t["transaction_date"], t["transaction_code"], t["shares"])
            have = out.get(key)
            if have is None:
                out[key] = t
            elif have["derivative"] == t["derivative"] and have["acquired_disposed"] == t["acquired_disposed"] and t["shares"]:
                del out[key]
                total = have["shares"] + t["shares"]
                price = None if have["price"] is None or t["price"] is None else (
                    (have["price"] * have["shares"] + t["price"] * t["shares"]) / total)
                again.append({**t, "shares": total, "price": price})
        pending = again
    rows = []
    for t in out.values():
        t.pop("derivative")
        t["value"] = t["shares"] * t["price"] if t["shares"] is not None and t["price"] is not None else None
        rows.append(t)
    return {"issuer_cik": _cik(_text(root, "issuer/issuerCik")), "trades": rows}


# ─── Form 144 ─────────────────────────────────────────────────────────────────

def parse_form144(xml: str) -> dict[str, Any]:
    """Planned sale as filed: seller, relationship, total shares and value, first date."""
    root = _root(xml)
    blocks = list(root.iter("securitiesInformation"))
    shares = [v for v in (_num(_text(b, "noOfUnitsSold")) for b in blocks) if v is not None]
    values = [v for v in (_num(_text(b, "aggregateMarketValue")) for b in blocks) if v is not None]
    dates = [d for d in (_us_date(_text(b, "approxSaleDate")) for b in blocks) if d]
    relations = [(e.text or "").strip() for e in root.iter("relationshipToIssuer")]
    return {
        "issuer_cik": _cik(_text(root, ".//issuerInfo/issuerCik")),
        "seller_name": _text(root, ".//nameOfPersonForWhoseAccountTheSecuritiesAreToBeSold"),
        "relationship": ", ".join(r for r in relations if r) or None,
        "shares": sum(shares) if shares else None,
        "approx_value": sum(values) if values else None,
        "approx_date": min(dates) if dates else None,
    }


# ─── Schedules 13D / 13G ──────────────────────────────────────────────────────

def _header_party(header: str, label: str) -> tuple[int | None, str | None]:
    """(cik, name) of the first `label` block ("SUBJECT COMPANY" / "FILED BY")."""
    at = header.find(f"{label}:")
    if at < 0:
        return None, None
    block = header[at:]
    cik, name = _HEADER_CIK.search(block), _HEADER_NAME.search(block)
    return _cik(cik[1]) if cik else None, name[1].strip() if name else None


def parse_schedule13(submission: str) -> dict[str, Any]:
    """Holder, stake and subject company from a full 13D/13G submission text.

    The size comes only from the structured filings the SEC has required since December
    2024; older ones are free text, so theirs stays empty. In a group filing the largest
    holder is used, since the others report the same shares.
    """
    header = submission.split("</SEC-HEADER>", 1)[0]
    subject, _ = _header_party(header, "SUBJECT COMPANY")
    _, filer = _header_party(header, "FILED BY")
    people: list[tuple[float, float | None, str | None]] = []
    block = _XML_BLOCK.search(submission)
    if block:
        root = _root(block[1])
        for tag, pct, amount in (
            ("reportingPersonInfo", "percentOfClass", "aggregateAmountOwned"),
            ("coverPageHeaderReportingPersonDetails", "classPercent",
             "reportingPersonBeneficiallyOwnedAggregateNumberOfShares"),
        ):
            for el in root.iter(tag):
                percent = _num(_text(el, pct))
                if percent is not None:
                    people.append((percent, _num(_text(el, amount)), _text(el, "reportingPersonName")))
    top = max(people, key=lambda p: p[0]) if people else (None, None, None)
    return {
        "issuer_cik": subject, "filer_name": top[2] or filer,
        "pct_of_class": top[0], "shares": top[1],
    }
