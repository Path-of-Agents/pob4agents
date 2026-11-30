# SPDX-License-Identifier: GPL-3.0-only
"""Offline tests for `pob2 trade link`: PoB2 weighted query -> trade2 `?q=` browser link."""

from __future__ import annotations

import json
from urllib.parse import unquote

import httpx
import pytest

from pob2_cli.trade import (
    JsonObj,
    apply_trade_filters,
    candidate_count_body,
    count_candidates,
    fetch_current_league,
    pick_current_league,
    weighted_body,
    weighted_search_url,
)

_POB_QUERY: JsonObj = {
    "engine": "new",
    "query": {
        "filters": {
            "type_filters": {
                "filters": {"category": {"option": "armour.helmet"}, "rarity": {"option": "nonunique"}}
            }
        },
        "status": {"option": "securable"},
        "stats": [
            {
                "type": "weight",
                "value": {"min": 12.5},
                "filters": [
                    {"id": "explicit.stat_3299347043", "value": {"weight": 2.5}},
                    {"id": "explicit.stat_3372524247", "value": {"weight": 1.0}},
                    {"id": "explicit.stat_4220027924", "value": {"weight": 0.8}},
                ],
            },
            {"type": "and", "filters": []},
        ],
    },
    "sort": {"statgroup.0": "desc"},
}


def _decode(url: str, prefix: str) -> JsonObj:
    assert url.startswith(prefix)
    decoded: JsonObj = json.loads(unquote(url[len(prefix) :]))
    return decoded


def test_weighted_body_trims_and_drops_empty_groups_and_engine() -> None:
    body = weighted_body(_POB_QUERY, max_filters=2)
    stats = body["query"]["stats"]  # type: ignore[index]
    assert "engine" not in body
    assert len(stats) == 1 and stats[0]["type"] == "weight"  # type: ignore[index]
    assert len(stats[0]["filters"]) == 2  # type: ignore[index]
    assert stats[0]["value"] == {}  # type: ignore[index]  # PoB2 minimum dropped by default
    assert body["sort"] == {"statgroup.0": "desc"}
    assert len(_POB_QUERY["query"]["stats"][0]["filters"]) == 3  # type: ignore[index]  # input untouched


def test_apply_trade_filters_sets_status_and_budget() -> None:
    body = apply_trade_filters(
        weighted_body(_POB_QUERY, max_filters=3), status="online", budget=5, currency="divine"
    )
    query = body["query"]
    assert query["status"] == {"option": "online"}  # type: ignore[index]
    assert query["filters"]["trade_filters"]["filters"]["price"] == {"option": "divine", "max": 5}  # type: ignore[index]
    assert query["filters"]["type_filters"]["filters"]["category"] == {"option": "armour.helmet"}  # type: ignore[index]


def test_apply_trade_filters_without_budget_adds_no_price() -> None:
    body = apply_trade_filters(
        weighted_body(_POB_QUERY, max_filters=3), status="securable", budget=None, currency="exalted"
    )
    assert "trade_filters" not in body["query"]["filters"]  # type: ignore[index,operator]


def test_weighted_search_url_matches_pob2_q_link() -> None:
    body = weighted_body(_POB_QUERY, max_filters=3)
    url = weighted_search_url("Runes of Aldur", body)
    decoded = _decode(url, "https://www.pathofexile.com/trade2/search/poe2/Runes%20of%20Aldur?q=")
    assert decoded == body


def test_pick_current_league_skips_permanent_hc_and_ssf() -> None:
    assert pick_current_league(["Standard", "HC Runes", "SSF Runes", "Runes", "Hardcore"]) == "Runes"
    assert pick_current_league(["Standard", "Hardcore"]) == "Standard"


def test_fetch_current_league_uses_public_list_without_credentials() -> None:
    seen: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        return httpx.Response(
            200,
            json={
                "result": [
                    {"id": "Standard", "realm": "poe2"},
                    {"id": "Runes", "realm": "poe2"},
                    {"id": "Old", "realm": "pc"},
                ]
            },
        )

    assert fetch_current_league(transport=httpx.MockTransport(handler)) == ("Runes", None)
    assert seen[0].url.path == "/api/trade2/data/leagues"
    assert "cookie" not in seen[0].headers and "authorization" not in seen[0].headers


def test_fetch_current_league_falls_back_to_standard() -> None:
    assert (
        fetch_current_league(transport=httpx.MockTransport(lambda req: httpx.Response(503)))[0]
        == "Standard"
    )

    def boom(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=req)

    league, warning = fetch_current_league(transport=httpx.MockTransport(boom))
    assert league == "Standard"
    assert warning and "--league" in warning


def test_weighted_body_rejects_query_without_weight_group() -> None:
    query: JsonObj = json.loads(json.dumps(_POB_QUERY))
    query["query"]["stats"][0]["type"] = "and"  # type: ignore[index]
    with pytest.raises(ValueError, match="weighted stat group"):
        weighted_body(query, max_filters=3)
    query["query"]["stats"] = []  # type: ignore[index]
    with pytest.raises(ValueError, match="no stat group"):
        weighted_body(query, max_filters=3)


def test_weighted_body_keeps_explicit_min_weight() -> None:
    body = weighted_body(_POB_QUERY, max_filters=3, min_weight=40)
    assert body["query"]["stats"][0]["value"] == {"min": 40}  # type: ignore[index]


def test_candidate_count_body_requires_one_of_top_mods_and_keeps_filters() -> None:
    weighted = apply_trade_filters(
        weighted_body(_POB_QUERY, max_filters=3), status="online", budget=2, currency="divine"
    )
    body = candidate_count_body(weighted, top_mods=2)
    (group,) = body["query"]["stats"]  # type: ignore[index]
    assert group["type"] == "count" and group["value"] == {"min": 1}
    assert [f["id"] for f in group["filters"]] == ["explicit.stat_3299347043", "explicit.stat_3372524247"]
    assert body["query"]["status"] == {"option": "online"}  # type: ignore[index]
    assert body["query"]["filters"]["trade_filters"]["filters"]["price"]["max"] == 2  # type: ignore[index]
    assert weighted["query"]["stats"][0]["type"] == "weight"  # type: ignore[index]  # input untouched


def test_count_candidates_reports_total_and_errors() -> None:
    seen: list[httpx.Request] = []

    def ok(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        return httpx.Response(200, json={"id": "q", "total": 37, "result": []})

    assert count_candidates("Runes", {"query": {}}, transport=httpx.MockTransport(ok)) == (37, None)
    assert seen[0].url.path == "/api/trade2/search/poe2/Runes"
    assert "cookie" not in seen[0].headers and "authorization" not in seen[0].headers

    def too_complex(req: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": {"code": 2, "message": "Query is too complex."}})

    total, warning = count_candidates("Runes", {"query": {}}, transport=httpx.MockTransport(too_complex))
    assert total is None and warning and "too complex" in warning
