# SPDX-License-Identifier: GPL-3.0-only
"""Turn PoB2's TradeQueryGenerator output into a trade2 weighted-search browser link."""

from __future__ import annotations

import copy
import json
from typing import cast
from urllib.parse import quote

import httpx

from ..updater import USER_AGENT, resolve_proxy

TRADE2_BASE_URL = "https://www.pathofexile.com"
TRADE2_REALM = "poe2"
STATUS_OPTIONS: tuple[str, ...] = ("securable", "available", "onlineleague", "online", "any")
PRICE_CURRENCIES: tuple[str, ...] = ("exalted", "divine", "chaos")
_PERMANENT_LEAGUES = frozenset({"standard", "hardcore"})

JsonObj = dict[str, object]


def as_obj(value: object) -> JsonObj:
    """Narrow a decoded JSON value to an object (``{}`` otherwise)."""
    return cast(JsonObj, value) if isinstance(value, dict) else {}


def as_list(value: object) -> list[object]:
    """Narrow a decoded JSON value to an array (``[]`` otherwise)."""
    return cast(list[object], value) if isinstance(value, list) else []


def _stat_groups(body: JsonObj) -> list[JsonObj]:
    return [as_obj(g) for g in as_list(as_obj(body.get("query")).get("stats"))]


def weighted_body(pob_query: JsonObj, *, max_filters: int, min_weight: float | None = None) -> JsonObj:
    """PoB2's weighted-sum query trimmed to ``max_filters``, sorted by weight.

    PoB2's own minimum (half the equipped item's weighted gain) can exceed anything on sale when one
    slot carries the build, and a browser link cannot lower it like PoB2's API search does, so the
    minimum is dropped unless ``min_weight`` is given. Raises ``ValueError`` when the first stat group
    is not a ``weight`` group, since the link would then not sort by PoB2's weights.
    """
    body = copy.deepcopy(pob_query)
    body.pop("engine", None)
    query = as_obj(body.get("query"))
    body["query"] = query
    groups = [g for g in _stat_groups(body) if as_list(g.get("filters"))]
    if not groups or groups[0].get("type") != "weight":
        found = groups[0].get("type") if groups else "no stat group"
        raise ValueError(f"PoB2 query has no weighted stat group first (found: {found})")
    groups[0]["filters"] = as_list(groups[0].get("filters"))[: max(1, max_filters)]
    groups[0]["value"] = {"min": min_weight} if min_weight is not None else {}
    query["stats"] = groups
    body["sort"] = {"statgroup.0": "desc"}
    return body


def top_mod_ids(weighted: JsonObj, count: int) -> list[str]:
    """Trade stat ids of the ``count`` highest positive weights in the first (weighted) group."""
    groups = _stat_groups(weighted)
    ranked = sorted(
        (as_obj(f) for f in as_list(groups[0].get("filters"))) if groups else [],
        key=lambda f: -float(str(as_obj(f.get("value")).get("weight") or 0)),
    )
    return [
        str(f["id"])
        for f in ranked
        if f.get("id") and float(str(as_obj(f.get("value")).get("weight") or 0)) > 0
    ][:count]


def count_search_body(weighted: JsonObj, *, top_mods: int, min_count: int, sort_by_price: bool) -> JsonObj:
    """Anonymous-safe search: same filters/status, listings with ``min_count`` of the top weighted mods.

    Sorted by price, or by the single highest-weighted mod so strong items come first.
    """
    body = copy.deepcopy(weighted)
    query = as_obj(body.get("query"))
    ids = top_mod_ids(weighted, top_mods)
    picked: list[object] = [{"id": i} for i in ids]
    need = max(1, min(min_count, len(ids)))
    query["stats"] = [{"type": "count", "value": {"min": need}, "filters": picked}] if picked else []
    body["query"] = query
    body["sort"] = {"price": "asc"} if sort_by_price or not ids else {f"stat.{ids[0]}": "desc"}
    return body


def candidate_count_body(weighted: JsonObj, *, top_mods: int = 6) -> JsonObj:
    """Anonymous-safe check: same filters/status, listings with at least one of the top weighted mods."""
    return count_search_body(weighted, top_mods=top_mods, min_count=1, sort_by_price=True)


def count_candidates(
    league: str, body: JsonObj, *, transport: httpx.BaseTransport | None = None, timeout: float = 15.0
) -> tuple[int | None, str | None]:
    """``(total, warning)`` from one anonymous trade2 search; ``total`` is None when the check could not run."""
    proxy = None if transport is not None else resolve_proxy(None)
    url = f"{TRADE2_BASE_URL}/api/trade2/search/{TRADE2_REALM}/{quote(league, safe='')}"
    problem = ""
    payload: JsonObj = {}
    try:
        with httpx.Client(timeout=timeout, transport=transport, proxy=proxy or None) as client:
            resp = client.post(
                url, json=body, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}
            )
            payload = as_obj(resp.json())
            if resp.status_code != 200:
                problem = f"HTTP {resp.status_code}"
    except (httpx.HTTPError, ValueError) as exc:
        problem = type(exc).__name__
    total = payload.get("total")
    if problem or not isinstance(total, int):
        err = as_obj(payload.get("error")).get("message")
        return None, f"Could not check listings on trade2 ({err or problem or 'no total'})."
    return total, None


def apply_trade_filters(body: JsonObj, *, status: str, budget: float | None, currency: str) -> JsonObj:
    """Set listing status and optional max price on a trade2 body (in place)."""
    query = as_obj(body.get("query"))
    body["query"] = query
    query["status"] = {"option": status}
    if budget is not None and budget > 0:
        filters = as_obj(query.get("filters"))
        trade = as_obj(filters.get("trade_filters"))
        inner = as_obj(trade.get("filters"))
        inner["price"] = {"option": currency, "max": budget}
        trade["filters"] = inner
        filters["trade_filters"] = trade
        query["filters"] = filters
    return body


def weighted_search_url(league: str, body: JsonObj) -> str:
    """Browser link that runs ``body`` on trade2, like PoB2's ``?q=`` link when it has no OAuth token.

    Opened in a logged-in browser, trade2 runs the weighted sum and sorts by it server-side.
    """
    query = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    return (
        f"{TRADE2_BASE_URL}/trade2/search/{TRADE2_REALM}/{quote(league, safe='')}?q={quote(query, safe='')}"
    )


def pick_current_league(leagues: list[str]) -> str:
    """First softcore trade league that is not permanent, HC or SSF; Standard otherwise."""
    for name in leagues:
        low = name.lower()
        if low not in _PERMANENT_LEAGUES and not low.startswith("hc ") and "ssf" not in low:
            return name
    return "Standard"


def fetch_current_league(
    *, transport: httpx.BaseTransport | None = None, timeout: float = 10.0
) -> tuple[str, str | None]:
    """``(league, warning)``: current softcore league from trade2's public list (one anonymous GET).

    Falls back to Standard with a warning when the lookup fails, so the caller can tell the user.
    """
    proxy = None if transport is not None else resolve_proxy(None)
    payload: JsonObj = {}
    problem = "returned no PoE2 leagues"
    try:
        with httpx.Client(timeout=timeout, transport=transport, proxy=proxy or None) as client:
            resp = client.get(
                f"{TRADE2_BASE_URL}/api/trade2/data/leagues", headers={"User-Agent": USER_AGENT}
            )
            payload = as_obj(resp.json()) if resp.status_code == 200 else {}
    except (httpx.HTTPError, ValueError) as exc:
        problem = f"failed ({type(exc).__name__})"
    rows = [as_obj(r) for r in as_list(payload.get("result"))]
    names = [str(r["id"]) for r in rows if r.get("id") and r.get("realm", TRADE2_REALM) == TRADE2_REALM]
    if not names:
        return "Standard", f"League lookup {problem}; using Standard. Pass --league to override."
    return pick_current_league(names), None


__all__ = [
    "PRICE_CURRENCIES",
    "STATUS_OPTIONS",
    "JsonObj",
    "apply_trade_filters",
    "as_list",
    "as_obj",
    "candidate_count_body",
    "count_candidates",
    "count_search_body",
    "fetch_current_league",
    "pick_current_league",
    "top_mod_ids",
    "weighted_body",
    "weighted_search_url",
]
