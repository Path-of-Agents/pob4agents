# SPDX-License-Identifier: GPL-3.0-only
"""Offline tests for `pob2 trade recommend`: trade2 client, search body, item text, listing rows."""

from __future__ import annotations

import json

import httpx
import pytest
from click.testing import CliRunner

from pob2_cli.cli_trade import _best_per_base, _weighted_search, trade_group
from pob2_cli.trade import (
    JsonObj,
    QueryTooComplexError,
    RateLimitedError,
    Trade2Client,
    TradeError,
    compact_listing,
    count_search_body,
    env_cookie,
    pct_label,
    strip_markup,
    top_mod_ids,
    trade_item_text,
    trade_web_url,
    weighted_body,
)

_POB_QUERY: JsonObj = {
    "query": {
        "filters": {
            "type_filters": {
                "filters": {"category": {"option": "weapon.staff"}, "rarity": {"option": "nonunique"}}
            }
        },
        "status": {"option": "securable"},
        "stats": [
            {
                "type": "weight",
                "value": {"min": 300},
                "filters": [
                    {"id": "explicit.stat_block", "value": {"weight": 4.5}},
                    {"id": "explicit.stat_levels", "value": {"weight": 15.0}},
                    {"id": "explicit.stat_lightning", "value": {"weight": 10.7}},
                    {"id": "explicit.stat_bad", "value": {"weight": -1.0}},
                ],
            }
        ],
    }
}

_ENTRY: JsonObj = {
    "id": "abc123",
    "listing": {
        "indexed": "2026-09-06T23:49:03Z",
        "price": {"type": "~b/o", "amount": 49, "currency": "divine"},
        "account": {"name": "someone", "online": None},
    },
    "item": {
        "rarity": "Rare",
        "name": "Phoenix Pile",
        "typeLine": "Chiming Staff",
        "baseType": "Chiming Staff",
        "ilvl": 80,
        "corrupted": True,
        "properties": [{"name": "[Staff]", "values": []}, {"name": "[Quality]", "values": [["+20%", 1]]}],
        "requirements": [{"name": "Level", "values": [["64", 0]]}],
        "grantedSkills": [{"name": "Grants Skill", "values": [["Level 14 Sigil of Power", 25]]}],
        "runeMods": [{"description": "+1 to Level of all [Spell] Skills"}],
        "explicitMods": [
            {"description": "+7 to Level of all [Spell] Skills", "hash": "stat.explicit.stat_levels"},
            {"description": "Gain 55% of Damage as Extra [Cold|Cold] Damage"},
        ],
        "fracturedMods": ["35% increased Cast Speed"],
    },
}


def _client(handler: httpx.MockTransport, **kwargs: float) -> Trade2Client:
    return Trade2Client(cookie="", transport=handler, sleep=lambda _s: None, **kwargs)


@pytest.mark.parametrize(
    ("status", "payload", "exc"),
    [
        (
            400,
            {
                "error": {
                    "code": 2,
                    "message": "Query is too complex.\nLogging in will increase this limit.",
                }
            },
            QueryTooComplexError,
        ),
        (401, {"error": {"code": 8, "message": "Unauthorized"}}, TradeError),
        (429, {"error": {"code": 3, "message": "Rate limit exceeded"}}, RateLimitedError),
    ],
)
def test_search_maps_trade2_errors(status: int, payload: JsonObj, exc: type[Exception]) -> None:
    transport = httpx.MockTransport(
        lambda req: httpx.Response(status, json=payload, headers={"retry-after": "5"})
    )
    with _client(transport) as client, pytest.raises(exc):
        client.search("Standard", {"query": {}})


def test_env_cookie_reads_only_pob2_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in ("POB2_POE_COOKIE", "POB2_POESESSID"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("POESESSID", "ignored")
    assert env_cookie() is None
    monkeypatch.setenv("POB2_POESESSID", "abc")
    assert env_cookie() == "POESESSID=abc"
    monkeypatch.setenv("POB2_POE_COOKIE", "POESESSID=x; other=y")
    assert env_cookie() == "POESESSID=x; other=y"


def test_session_cookie_is_sent_only_when_set(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in ("POB2_POE_COOKIE", "POB2_POESESSID"):
        monkeypatch.delenv(key, raising=False)
    seen: list[httpx.Headers] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req.headers)
        return httpx.Response(200, json={"id": "q", "result": [], "total": 0})

    with Trade2Client(transport=httpx.MockTransport(handler)) as anon:
        assert not anon.logged_in
        anon.search("Standard", {"query": {}})
    monkeypatch.setenv("POB2_POESESSID", "abc")
    with Trade2Client(transport=httpx.MockTransport(handler)) as client:
        assert client.logged_in
        client.search("Standard", {"query": {}})
    assert "cookie" not in seen[0] and "authorization" not in seen[0]
    assert seen[1]["cookie"] == "POESESSID=abc"


def test_recommend_requires_a_session(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in ("POB2_POE_COOKIE", "POB2_POESESSID"):
        monkeypatch.delenv(key, raising=False)
    result = CliRunner().invoke(trade_group, ["recommend", "--slot", "Helmet", "--json"])
    assert result.exit_code == 1
    assert "POB2_POESESSID" in result.output


def test_weighted_search_retries_with_fewer_mods() -> None:
    sizes: list[int] = []

    class FakeClient:
        def search(self, league: str, body: JsonObj) -> JsonObj:
            n = len(body["query"]["stats"][0]["filters"])  # type: ignore[index]
            sizes.append(n)
            if n > 12:
                raise QueryTooComplexError("too complex")
            return {"id": "ok", "result": [], "total": 0}

    many = json.loads(json.dumps(_POB_QUERY))
    many["query"]["stats"][0]["filters"] = [
        {"id": f"explicit.stat_{i}", "value": {"weight": 1}} for i in range(20)
    ]
    res = _weighted_search(FakeClient(), "Standard", weighted_body(many, max_filters=35))  # type: ignore[arg-type]
    assert res["id"] == "ok" and sizes == [20, 12]


def test_rate_limit_state_blocks_next_request_beyond_max_wait() -> None:
    headers = {"x-rate-limit-rules": "Ip", "x-rate-limit-ip": "5:10:60", "x-rate-limit-ip-state": "4:10:0"}
    ok = {"id": "q", "result": [], "total": 0}
    transport = httpx.MockTransport(lambda req: httpx.Response(200, json=ok, headers=headers))
    clock = [1000.0]
    with Trade2Client(
        transport=transport, sleep=lambda _s: None, now=lambda: clock[0], max_wait_sec=5
    ) as client:
        client.search("Standard", {"query": {}})
        with pytest.raises(RateLimitedError):
            client.search("Standard", {"query": {}})
        clock[0] += 11
        client.search("Standard", {"query": {}})


def test_fetch_chunks_ten_ids_and_sends_query_id() -> None:
    seen: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(str(req.url))
        ids = req.url.path.rsplit("/", 1)[-1].split(",")
        return httpx.Response(200, json={"result": [{"id": i} for i in ids]})

    with _client(httpx.MockTransport(handler)) as client:
        rows = client.fetch([str(i) for i in range(23)], "QID")
    assert len(rows) == 23 and len(seen) == 3
    assert all("query=QID" in u and "realm=poe2" in u for u in seen)


def test_count_search_body_uses_top_positive_mods_and_strongest_first() -> None:
    weighted = weighted_body(_POB_QUERY, max_filters=20)
    assert top_mod_ids(weighted, 2) == ["explicit.stat_levels", "explicit.stat_lightning"]
    body = count_search_body(weighted, top_mods=5, min_count=2, sort_by_price=False)
    (group,) = body["query"]["stats"]  # type: ignore[index]
    assert group["type"] == "count" and group["value"] == {"min": 2}
    assert [f["id"] for f in group["filters"]] == [
        "explicit.stat_levels",
        "explicit.stat_lightning",
        "explicit.stat_block",
    ]
    assert body["sort"] == {"stat.explicit.stat_levels": "desc"}
    assert count_search_body(weighted, top_mods=5, min_count=9, sort_by_price=True)["sort"] == {
        "price": "asc"
    }
    assert weighted["query"]["stats"][0]["type"] == "weight"  # type: ignore[index]  # input untouched


def test_strip_markup_matches_pob2_escape() -> None:
    assert strip_markup("+33% to [Resistances|Cold Resistance]") == "+33% to Cold Resistance"
    assert strip_markup("+20 to [Strength]") == "+20 to Strength"


def test_trade_item_text_keeps_granted_skill_runes_and_fractured() -> None:
    lines = trade_item_text(_ENTRY).split("\n")
    assert lines[:3] == ["Rarity: Rare", "Phoenix Pile", "Chiming Staff"]
    assert "Quality: 20" in lines and "LevelReq: 64" in lines
    assert "Implicits: 2" in lines
    assert "{enchant}{rune}+1 to Level of all Spell Skills" in lines
    assert "Grants Skill: Level 14 Sigil of Power" in lines
    assert lines.index("Grants Skill: Level 14 Sigil of Power") < lines.index(
        "+7 to Level of all Spell Skills"
    )
    assert "35% increased Cast Speed" in lines
    assert lines[-1] == "Corrupted"


def test_compact_listing_has_no_seller_and_applies_eval() -> None:
    row = compact_listing(_ENTRY)
    assert row.price_amount == 49 and row.price_currency == "divine" and row.base_type == "Chiming Staff"
    assert "someone" not in json.dumps(row.to_dict())
    assert "35% increased Cast Speed (fractured)" in row.mods
    row.apply_eval({"valid": True, "scoreDelta": 0.00012, "dpsPct": 12.3456, "ehpPct": -1})
    # Unrounded: a tiny positive delta must still count as an upgrade (rounding is display-only).
    assert (row.valid, row.score_delta, row.dps_pct, row.ehp_pct) == (True, 0.00012, 12.3456, -1.0)
    assert pct_label(row.dps_pct) == "+12.3%"


def test_best_per_base_keeps_top_listing_of_each_base() -> None:
    rows = []
    for rid, base, delta in (
        ("a", "Chiming Staff", -0.4),
        ("b", "Voltaic Staff", -0.3),
        ("c", "Chiming Staff", -0.1),
    ):
        row = compact_listing({"id": rid, "item": {"baseType": base}, "listing": {}})
        row.apply_eval({"valid": True, "scoreDelta": delta})
        rows.append(row)
    assert [(r.base_type, r.id) for r in _best_per_base(rows)] == [
        ("Chiming Staff", "c"),
        ("Voltaic Staff", "b"),
    ]


def test_trade_web_url_quotes_league() -> None:
    assert (
        trade_web_url("Runes of Aldur", "Q1")
        == "https://www.pathofexile.com/trade2/search/poe2/Runes%20of%20Aldur/Q1"
    )


def test_session_treated_as_anonymous_asks_to_update_poesessid() -> None:
    from pob2_cli.trade import SessionError

    payload = {
        "error": {
            "code": 2,
            "message": "Query is too complex. Please reduce the amount of filters used.\nLogging in will increase this limit.",
        }
    }
    transport = httpx.MockTransport(lambda req: httpx.Response(400, json=payload))
    with (
        Trade2Client(cookie="POESESSID=stale", transport=transport) as client,
        pytest.raises(SessionError, match="POB2_POESESSID"),
    ):
        client.search("Standard", {"query": {}})
    with Trade2Client(cookie="", transport=transport) as anon, pytest.raises(QueryTooComplexError):
        anon.search("Standard", {"query": {}})


def test_infinite_ehp_is_reported_unknown_not_zero() -> None:
    row = compact_listing(_ENTRY)
    row.apply_eval(
        {"valid": True, "scoreDelta": 0.01, "dpsPct": 1.5, "ehpPct": None, "ehpUnknown": "base_infinite"}
    )
    assert row.ehp_pct is None
    assert pct_label(row.ehp_pct, row.ehp_unknown) == "原本无限→未知"
    assert pct_label(None, "new_infinite") == "→无限"
    assert pct_label(None) == "未知"


def test_recommend_drops_session_env_before_any_daemon_call(monkeypatch: pytest.MonkeyPatch) -> None:
    import os

    import pob2_cli.cli_trade as cli_trade

    monkeypatch.delenv("POB2_POE_COOKIE", raising=False)
    monkeypatch.setenv("POB2_POESESSID", "abc")
    seen_env: list[dict[str, str | None]] = []

    def fake_rpc(target: str, method: str, params: JsonObj) -> JsonObj:
        seen_env.append({k: os.environ.get(k) for k in ("POB2_POESESSID", "POB2_POE_COOKIE")})
        raise TradeError("stop after the first daemon call")

    monkeypatch.setattr(cli_trade, "_kernel_rpc", fake_rpc)
    result = CliRunner().invoke(trade_group, ["recommend", "--slot", "Helmet", "--league", "Standard", "--json"])
    assert result.exit_code == 1
    assert seen_env == [{"POB2_POESESSID": None, "POB2_POE_COOKIE": None}]


def test_recommend_maps_unusable_pob2_query_to_request_error(monkeypatch: pytest.MonkeyPatch) -> None:
    import pob2_cli.cli_trade as cli_trade

    monkeypatch.delenv("POB2_POE_COOKIE", raising=False)
    monkeypatch.setenv("POB2_POESESSID", "abc")
    not_weighted = json.dumps({"query": {"stats": [{"type": "and", "filters": [{"id": "explicit.stat_1"}]}]}})

    def fake_rpc(target: str, method: str, params: JsonObj) -> JsonObj:
        return {"queryJson": not_weighted, "stat": "FullDPS"}

    monkeypatch.setattr(cli_trade, "_kernel_rpc", fake_rpc)
    result = CliRunner().invoke(trade_group, ["recommend", "--slot", "Helmet", "--league", "Standard", "--json"])
    assert result.exit_code == 1  # request error, same as `trade link`, not a daemon fault (5)
    assert "could not generate a trade query" in result.output


def test_md_cell_keeps_marketplace_text_inside_one_table_cell() -> None:
    from pob2_cli.trade import md_cell

    assert md_cell("Foo | Bar\n<b>x</b>") == "Foo \\| Bar &lt;b&gt;x&lt;/b&gt;"
