# SPDX-License-Identifier: GPL-3.0-only
"""trade2 search/fetch client honouring GGG rate-limit headers; the session cookie comes only from the environment."""

from __future__ import annotations

import os
import time
from collections.abc import Callable, Iterable
from urllib.parse import quote

import httpx

from ..errors import DaemonRequestError
from ..updater import USER_AGENT, resolve_proxy
from .query import TRADE2_BASE_URL, TRADE2_REALM, JsonObj, as_list, as_obj

MAX_FETCH_IDS = 10
DEFAULT_MAX_WAIT_SEC = 30.0


class TradeError(DaemonRequestError):
    """Request-level trade failure (exit 1)."""


class QueryTooComplexError(TradeError):
    """trade2 rejected the query as too complex."""


SESSION_HINT = (
    "trade2 did not accept the session: set or update POB2_POESESSID in the environment with the POESESSID "
    "of a browser currently logged in to pathofexile.com (never pass it on the command line)."
)


class SessionError(TradeError):
    """Missing, expired or invalid trade2 session (weighted searches need a logged-in session)."""


class RateLimitedError(TradeError):
    """GGG rate limit would need a longer wait than allowed."""


def env_cookie() -> str | None:
    """trade2 session from ``POB2_POE_COOKIE`` (full Cookie header) or ``POB2_POESESSID``; never from argv.

    Same idea as ``pob``'s POESESSID: a logged-in session lets trade2 run weighted-sum searches.
    """
    full = (os.environ.get("POB2_POE_COOKIE") or "").strip()
    if full:
        return full
    sess = (os.environ.get("POB2_POESESSID") or "").strip()
    if not sess:
        return None
    return sess if sess.startswith("POESESSID=") else f"POESESSID={sess}"


SESSION_ENV_VARS: tuple[str, ...] = ("POB2_POE_COOKIE", "POB2_POESESSID")


def drop_session_env() -> None:
    """Remove the trade2 session from this process's environment once a client has read it.

    The PoB2 daemon and its headless workers may be spawned (and outlive the command) after this point; they
    never need the session, so they must not inherit it.
    """
    for key in SESSION_ENV_VARS:
        os.environ.pop(key, None)


def _parse_windows(spec: str | None) -> list[tuple[int, int]]:
    """Parse ``"5:10:60,15:60:300"`` into ``[(hits_or_max, period_sec), ...]``."""
    out: list[tuple[int, int]] = []
    for part in (spec or "").split(","):
        bits = part.strip().split(":")
        if len(bits) >= 2 and bits[0].isdigit() and bits[1].isdigit():
            out.append((int(bits[0]), int(bits[1])))
    return out


class RateLimiter:
    """In-process limiter fed by ``X-Rate-Limit-<Rule>`` / ``-State`` headers, keyed by policy."""

    def __init__(
        self, *, max_wait_sec: float, sleep: Callable[[float], None], now: Callable[[], float]
    ) -> None:
        self.max_wait_sec = max_wait_sec
        self._sleep = sleep
        self._now = now
        self._blocked_until: dict[str, float] = {}

    def wait(self, policy: str) -> None:
        delay = self._blocked_until.get(policy, 0.0) - self._now()
        if delay <= 0:
            return
        if delay > self.max_wait_sec:
            raise RateLimitedError(f"trade2 rate limit: retry in {int(delay) + 1}s.")
        self._sleep(delay)

    def record(self, policy: str, headers: httpx.Headers) -> None:
        wait_s = 0.0
        for rule in (headers.get("x-rate-limit-rules") or "").split(","):
            rule = rule.strip().lower()
            if not rule:
                continue
            limits = _parse_windows(headers.get(f"x-rate-limit-{rule}"))
            states = _parse_windows(headers.get(f"x-rate-limit-{rule}-state"))
            for (max_hits, period), (hits, _) in zip(limits, states, strict=False):
                if hits >= max_hits - 1:
                    wait_s = max(wait_s, float(period))
        if wait_s > 0:
            self._blocked_until[policy] = self._now() + wait_s


class Trade2Client:
    """Official PoE2 trade2 client for search + fetch (logged in when a session cookie is set)."""

    def __init__(
        self,
        *,
        cookie: str | None = None,
        proxy: str | None = None,
        timeout: float = 20.0,
        max_wait_sec: float = DEFAULT_MAX_WAIT_SEC,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
        now: Callable[[], float] = time.time,
    ) -> None:
        self.cookie = cookie if cookie is not None else env_cookie()
        headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
        if self.cookie:
            headers["Cookie"] = self.cookie
        eff_proxy = None if transport is not None else resolve_proxy(proxy)
        self._http = httpx.Client(
            timeout=timeout, headers=headers, transport=transport, proxy=eff_proxy or None
        )
        self.limiter = RateLimiter(max_wait_sec=max_wait_sec, sleep=sleep, now=now)

    def __enter__(self) -> Trade2Client:
        return self

    def __exit__(self, *_exc: object) -> None:
        self._http.close()

    @property
    def logged_in(self) -> bool:
        return bool(self.cookie)

    def _request(
        self,
        method: str,
        path: str,
        policy: str,
        *,
        body: JsonObj | None = None,
        params: dict[str, str] | None = None,
    ) -> JsonObj:
        self.limiter.wait(policy)
        try:
            resp = self._http.request(method, f"{TRADE2_BASE_URL}{path}", json=body, params=params)
        except httpx.HTTPError as exc:
            raise TradeError(f"trade2 request failed: {type(exc).__name__}") from exc
        self.limiter.record(policy, resp.headers)
        if resp.status_code == 429:
            raise RateLimitedError(
                f"trade2 rate limit hit (429); retry in {resp.headers.get('retry-after') or '?'}s."
            )
        if resp.status_code in (401, 403):
            raise SessionError(SESSION_HINT)
        try:
            raw: object = resp.json()
        except ValueError as exc:
            raise TradeError(f"trade2 returned non-JSON (HTTP {resp.status_code}).") from exc
        payload = as_obj(raw)
        err = as_obj(payload.get("error"))
        if err:
            msg = str(err.get("message") or "").split("\n", 1)[0]
            if err.get("code") == 2 and "complex" in msg.lower():
                # PoB2 maps this to "Authorization is invalid. Please Re-Log": a sent session that trade2
                # treats as anonymous gets the anonymous complexity limit and a hint to log in.
                if self.logged_in and "logging in" in str(err.get("message") or "").lower():
                    raise SessionError(SESSION_HINT)
                raise QueryTooComplexError(msg)
            raise TradeError(f"trade2 error {err.get('code')}: {msg}")
        if resp.status_code >= 400 or not isinstance(raw, dict):
            raise TradeError(f"trade2 HTTP {resp.status_code}.")
        return payload

    def search(self, league: str, body: JsonObj) -> JsonObj:
        return self._request(
            "POST", f"/api/trade2/search/{TRADE2_REALM}/{quote(league, safe='')}", "search", body=body
        )

    def fetch(self, ids: Iterable[str], query_id: str) -> list[JsonObj]:
        id_list = [str(i) for i in ids]
        out: list[JsonObj] = []
        for start in range(0, len(id_list), MAX_FETCH_IDS):
            chunk = ",".join(id_list[start : start + MAX_FETCH_IDS])
            data = self._request(
                "GET",
                f"/api/trade2/fetch/{chunk}",
                "fetch",
                params={"query": query_id, "realm": TRADE2_REALM},
            )
            out.extend(o for o in (as_obj(r) for r in as_list(data.get("result"))) if o)
        return out


def trade_web_url(league: str, query_id: str) -> str:
    """Browser link for a stored trade2 search."""
    return f"{TRADE2_BASE_URL}/trade2/search/{TRADE2_REALM}/{quote(league, safe='')}/{quote(query_id, safe='')}"


__all__ = [
    "SESSION_HINT",
    "QueryTooComplexError",
    "RateLimitedError",
    "RateLimiter",
    "SessionError",
    "Trade2Client",
    "TradeError",
    "drop_session_env",
    "env_cookie",
    "trade_web_url",
]
