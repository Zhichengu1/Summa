"""urlopen that stops asking a host once it says "slow down" or "no".

A 429 or 403 from a free source means its limit was reached. Retrying makes that worse,
so the host is left alone for the rest of the run; the next scheduled run tries once more.
"""

import logging
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import urlsplit

logger = logging.getLogger(__name__)

_refused: set[str] = set()


class SourceRefused(Exception):
    """The host has refused a request in this run. Not a URLError, so retry loops don't catch it."""


def polite_open(req: urllib.request.Request, timeout: float) -> Any:
    """Open `req`, or raise SourceRefused if its host has refused this run."""
    host = urlsplit(req.full_url).hostname or ""
    if host in _refused:
        raise SourceRefused(host)
    try:
        return urllib.request.urlopen(req, timeout=timeout)  # noqa: S310 (callers pass fixed https hosts)
    except urllib.error.HTTPError as exc:
        if exc.code in (403, 429):
            _refused.add(host)
            logger.warning("%s answered %d: no more requests to it this run", host, exc.code)
            raise SourceRefused(host) from exc
        raise
