"""Offline tests for Layer 1: `--securable`, buyout/gold-fee tagging, price-floor divergence, and seller dedupe."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from click.testing import CliRunner

from pob_cli import cli_trade
from pob_cli.cli import main
from pob_cli.cli_trade.cluster_cmd import build_cluster_trade_query
from pob_cli.cli_trade.fresh_bargain import _market_chaos
from pob_cli.timeless.trade_sharder import build_timeless_trade_plan
from pob_cli.trade_client import NoResults, TradeClient, seller_url
from pob_cli.trade_client.league_meta import extract_listing_trade_meta
from pob_cli.trade_eval import (
    Candidate,
    dedupe_candidates_by_seller,
    format_report,
    report_json,
)
from pob_cli.trade_eval.appraise import appraise_build
from pob_cli.trade_eval.shopping_list import build_shopping_list
from pob_cli.trade_item import parse_item_text
from pob_cli.trade_query import VALID_STATUSES, StatPlan, build_query, solve_front2_back1
from pob_cli.trade_query import ZH_STAT_ALIASES as TQ_ZH
from pob_cli.trade_query import translate_stat_query as tq_translate
from pob_cli.trade_query.aliases import ZH_STAT_ALIASES as ALIAS_ZH
from pob_cli.trade_query.aliases import translate_stat_query as alias_translate
from pob_cli.trade_query.auto_query import apply_cli_filters_to_auto_query, wrap_auto_query
from pob_cli.trade_query.zh_aliases import ZH_STAT_ALIASES as DIRECT_ZH
from pob_cli.trade_query.zh_aliases import translate_stat_query as direct_translate

MOCK_STATS: list[dict[str, Any]] = [
    {"id": "explicit.stat_3299347043", "text": "+# to maximum Life", "type": "explicit"},
    {"id": "explicit.stat_4220027924", "text": "+#% to Cold Resistance", "type": "explicit"},
]


def _mock_trade_stats(*_a: Any, **_kw: Any) -> tuple[list[dict[str, Any]], str]:
    return MOCK_STATS, "mock"


def _row(
    row_id: str,
    *,
    amount: float,
    currency: str = "chaos",
    seller: str = "Seller#1",
    fee: Any = None,
    hideout_token: str | None = None,
    whisper: str | None = None,
    price_type: str = "~b/o",
    life: int = 80,
    cold_res: int = 40,
) -> dict[str, Any]:
    indexed = (datetime.now(UTC) - timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
    listing: dict[str, Any] = {
        "indexed": indexed,
        "account": {"name": seller} if seller else {},
        "price": {"type": price_type, "amount": amount, "currency": currency},
    }
    if fee is not None:
        listing["fee"] = fee
    if hideout_token is not None:
        listing["hideout_token"] = hideout_token
    if whisper is not None:
        listing["whisper"] = whisper
    return {
        "id": row_id,
        "item": {
            "name": row_id,
            "typeLine": "Slink Gloves",
            "baseType": "Slink Gloves",
            "frameType": 2,
            "ilvl": 85,
            "identified": True,
            "explicitMods": [f"+{life} to maximum Life", f"+{cold_res}% to Cold Resistance"],
        },
        "listing": listing,
    }


def test_zh_aliases_split_reexports_are_identical() -> None:
    assert TQ_ZH is ALIAS_ZH is DIRECT_ZH
    assert tq_translate is alias_translate is direct_translate
    assert direct_translate("法压") == "+#% chance to Suppress Spell Damage"


def test_securable_locked_cli_no_status_and_hidden_noop(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cli_trade, "load_trade_stats", _mock_trade_stats)
    runner = CliRunner()

    # Default search locks status=securable without any flag
    default_res = runner.invoke(
        main,
        ["trade", "search", "--slot", "gloves", "--stat", "maximum Life=70", "--dump-query"],
    )
    assert default_res.exit_code == 0, default_res.output
    assert json.loads(default_res.output)["query"]["query"]["status"] == {"option": "securable"}

    # Hidden compatibility no-op: passing --securable succeeds silently across commands
    res = runner.invoke(
        main,
        ["trade", "search", "--slot", "gloves", "--stat", "maximum Life=70", "--securable", "--dump-query"],
    )
    assert res.exit_code == 0, res.output
    assert json.loads(res.output)["query"]["query"]["status"] == {"option": "securable"}

    monkeypatch.setattr(cli_trade, "resolve_trade_league", lambda league, **kw: (league or "Mirage", None))
    cluster_res = runner.invoke(
        main,
        ["trade", "cluster", "--enchant", "Lightning Damage", "--notables", "Sadist,Snowstorm", "--securable", "--json"],
    )
    assert cluster_res.exit_code == 0, cluster_res.output
    assert json.loads(cluster_res.output)["query"]["query"]["status"] == {"option": "securable"}

    # --status is completely removed across all PoE1 trade/timeless commands
    for argv in (
        ["trade", "search", "--slot", "gloves", "--stat", "maximum Life=70", "--status", "available", "--dump-query"],
        ["trade", "search", "--slot", "gloves", "--stat", "maximum Life=70", "--status", "securable", "--dump-query"],
        ["trade", "shopping-list", "--status", "available"],
        ["trade", "appraise", "--status", "online"],
        ["trade", "cluster", "--enchant", "Lightning Damage", "--notables", "Sadist,Snowstorm", "--status", "available"],
        ["timeless", "search", "--jewel", "Lethal Pride", "--socket", "61419", "--trade", "--status", "available"],
    ):
        bad = runner.invoke(main, argv)
        assert bad.exit_code != 0, f"expected failure for {argv}: {bad.output}"

    # Neither --status nor --securable appears in --help output
    for help_argv in (
        ["trade", "search", "--help"],
        ["trade", "shopping-list", "--help"],
        ["trade", "appraise", "--help"],
        ["trade", "cluster", "--help"],
        ["timeless", "search", "--help"],
    ):
        h = runner.invoke(main, help_argv)
        assert h.exit_code == 0, h.output
        assert "--status" not in h.output
        assert "--securable" not in h.output

    # --no-securable must NOT exist (one-way hidden flag)
    no_sec = runner.invoke(
        main,
        ["trade", "search", "--slot", "gloves", "--stat", "maximum Life=70", "--no-securable", "--dump-query"],
    )
    assert no_sec.exit_code != 0

    neg_cap = runner.invoke(
        main,
        ["trade", "search", "--slot", "gloves", "--stat", "maximum Life=70", "--max-per-seller", "-1", "--dump-query"],
    )
    assert neg_cap.exit_code == 1
    assert "--max-per-seller" in neg_cap.output


def test_no_results_and_client_enforce_securable() -> None:
    assert VALID_STATUSES == ("securable",)
    assert "No matching securable listings" in str(NoResults("securable"))
    assert "No matching listings" in str(NoResults())

    seen_bodies: list[dict[str, Any]] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        if req.method == "POST":
            seen_bodies.append(json.loads(req.content.decode("utf-8")))
            return httpx.Response(200, json={"id": "q0", "total": 0, "result": []})
        return httpx.Response(
            200,
            json={
                "result": [
                    _row("sec1", amount=10, fee=1500, seller="Mer#1"),
                    _row("inp1", amount=1, whisper="@fixer hi", seller="Fixer#1"),
                ]
            },
        )

    with TradeClient(transport=httpx.MockTransport(_handler)) as client:
        with pytest.raises(NoResults, match="No matching securable listings"):
            client.search("Covens", {"query": {"status": {"option": "available"}}})
        assert seen_bodies[-1]["query"]["status"] == {"option": "securable"}
        fetched = client.fetch(["sec1", "inp1"], "q1")
        assert [r["id"] for r in fetched] == ["sec1"]

    # Query builders reject non-securable statuses; wrappers/URL encoders force securable
    for bad_status in ("available", "online", "onlineleague", "any"):
        with pytest.raises(ValueError, match="Invalid trade status"):
            build_query(plan=StatPlan(), category=None, rarity="rare", status=bad_status)
        with pytest.raises(ValueError, match="Invalid trade status"):
            apply_cli_filters_to_auto_query({"query": {}}, status=bad_status)
        with pytest.raises(ValueError, match="Invalid trade status"):
            build_shopping_list({"equippedSlots": []}, None, MOCK_STATS, league="Mirage", status=bad_status)
        with pytest.raises(ValueError, match="Invalid trade status"):
            appraise_build({"equippedSlots": []}, None, MOCK_STATS, league="Mirage", status=bad_status, max_live_queries=0)
        sol = solve_front2_back1("Lightning Damage", "Sadist", "Snowstorm")
        with pytest.raises(ValueError, match="Invalid trade status"):
            build_cluster_trade_query(sol, MOCK_STATS, status=bad_status)
        with pytest.raises(ValueError, match="Invalid trade status"):
            build_timeless_trade_plan(
                {"jewel": "Lethal Pride", "conqueror": "Kaom", "socket": 61419, "outcomes": [{"seeds": [10000], "stats": {}}]},
                league="Covens",
                status=bad_status,
            )

    wrapped = wrap_auto_query({"status": {"option": "available"}, "stats": []})
    assert wrapped["query"]["status"] == {"option": "securable"}
    import base64
    import gzip

    su = seller_url("Covens", {"status": {"option": "available"}}, "Shop#1")
    blob = su.rsplit("/", 1)[1]
    decoded = json.loads(gzip.decompress(base64.urlsafe_b64decode(blob + "=" * (-len(blob) % 4))))
    assert decoded["status"] == {"option": "securable"}


def _meta_tuple(row: dict[str, Any]) -> tuple[str, int | None, str | None]:
    meta = extract_listing_trade_meta(row)
    return meta["tradeMode"], meta["goldFee"], meta["priceType"]


def test_cookie_invariant_buyout_detection() -> None:
    # Anonymous Merchant's Tab listing: fee present, no hideout_token
    assert _meta_tuple(_row("a", amount=2, fee=2280)) == ("securable", 2280, "~b/o")
    # Online Merchant's Tab listing with both fee and whisper
    assert _meta_tuple(_row("b", amount=2, fee=2280, whisper="@s hi")) == ("securable", 2280, "~b/o")
    # Guard: fee == 0 alongside whisper is treated as in_person (not instant buyout)
    assert _meta_tuple(_row("b0", amount=2, fee=0, whisper="@seller hi")) == ("in_person", None, "~b/o")
    # Guard: fee == 0 with hideout_token still counts as securable
    assert _meta_tuple(_row("b1", amount=2, fee=0, hideout_token="tok")) == ("securable", 0, "~b/o")
    # Cookie listing with hideout_token only
    assert _meta_tuple(_row("c", amount=5, hideout_token="tok_123", price_type="~price")) == (
        "securable",
        None,
        "~price",
    )
    # Traditional whisper listing (never carries fee)
    assert _meta_tuple(_row("d", amount=1, whisper="@s hi")) == ("in_person", None, "~b/o")
    # Malformed boolean fee is ignored
    assert _meta_tuple(_row("e", amount=1, fee=True)) == ("in_person", None, "~b/o")


@pytest.mark.parametrize(
    ("lang", "instant_fee", "instant_nofee"),
    [
        ("zh-CN", "2c [一口价 · 2,280G]", "3c [一口价]"),
        ("zh-TW", "2c [一口價 · 2,280G]", "3c [一口價]"),
        ("en", "2c [Instant · 2,280G]", "3c [Instant]"),
    ],
)
def test_markdown_buyout_tags_and_json_fields_by_locale(
    monkeypatch: pytest.MonkeyPatch,
    lang: str,
    instant_fee: str,
    instant_nofee: str,
) -> None:
    monkeypatch.setenv("POB_LANG", lang)
    item = parse_item_text("Rarity: RARE\nDoom Hand\nSlink Gloves\nImplicits: 0\n+80 to maximum Life")
    c_fee = Candidate(
        raw=_row("a", amount=2, fee=2280, seller="Mer#1"),
        item=item, item_text="", price_amount=2, price_currency="chaos", price_chaos=2.0,
        trade_mode="securable", gold_fee=2280, price_type="~b/o", seller_duplicates_collapsed=2,
    )
    c_nofee = Candidate(
        raw=_row("b", amount=3, hideout_token="tok", seller="Mer#2"),
        item=item, item_text="", price_amount=3, price_currency="chaos", price_chaos=3.0,
        trade_mode="securable", gold_fee=None, price_type="~price",
    )
    md = format_report(
        build_label="test", slot="gloves", current=None,
        candidates=[c_fee, c_nofee], league="Covens", status="securable",
    )
    assert instant_fee in md
    assert instant_nofee in md
    assert "Mer#1 (+2 dup)" in md
    assert "Whisper" not in md
    assert "私聊" not in md
    assert "Price floor:" not in md

    js = report_json([c_fee, c_nofee])
    assert js[0]["tradeMode"] == "securable"
    assert js[0]["goldFee"] == 2280
    assert js[0]["priceType"] == "~b/o"
    assert js[0]["sellerDuplicatesCollapsed"] == 2
    assert js[1]["tradeMode"] == "securable"
    assert js[1]["goldFee"] is None


def test_market_chaos_one_seller_one_vote_and_securable_only() -> None:
    rates = {"chaos": 1.0}
    # 1 spammer posts 8 x 1c securable items; 5 legitimate distinct sellers post at 100c
    spammer_rows = [_row(f"spam{i}", amount=1, seller="PriceFixer#1", fee=500) for i in range(8)]
    legit_rows = [_row(f"legit{i}", amount=100, seller=f"Legit#{i}", fee=2000) for i in range(5)]
    # 1-account-1-vote -> [1, 100, 100, 100, 100, 100] -> median 100.0
    assert _market_chaos(spammer_rows + legit_rows, rates) == 100.0

    # 5 distinct whisper price-fixers at 1c + 5 distinct securable listings at 50c -> strictly 50c
    whisper_fixers = [_row(f"w{i}", amount=1, seller=f"Fixer#{i}", whisper="@fix hi") for i in range(5)]
    securable_real = [_row(f"s{i}", amount=50, seller=f"Shop#{i}", fee=2000) for i in range(5)]
    assert _market_chaos(whisper_fixers + securable_real, rates) == 50.0
    # Fewer than 5 distinct securable sellers NEVER falls back to whisper fixers -> returns None
    assert _market_chaos(whisper_fixers + securable_real[:4], rates) is None
    # Zero securable sellers with only whisper fixers -> returns None
    assert _market_chaos(whisper_fixers, rates) is None


def test_candidate_dedupe_clones_and_max_per_seller_before_pob(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cli_trade, "load_trade_stats", _mock_trade_stats)
    monkeypatch.setattr(cli_trade, "resolve_trade_league", lambda *_a, **_kw: ("Covens", None))
    monkeypatch.setattr(cli_trade, "_chaos_rates", lambda *_a, **_kw: {"chaos": 1.0})

    # Spammer has 3 identical clones + 3 more distinct items; Legit has 2 distinct items
    rows = [
        _row("clone1", amount=10, seller="Spam#1", fee=1000, life=95, cold_res=45),
        _row("clone2", amount=10, seller="Spam#1", fee=1000, life=95, cold_res=45),
        _row("clone3", amount=10, seller="Spam#1", fee=1000, life=95, cold_res=45),
        _row("spam_d2", amount=11, seller="Spam#1", fee=1000, life=94, cold_res=45),
        _row("spam_d3", amount=12, seller="Spam#1", fee=1000, life=93, cold_res=45),
        _row("spam_d4", amount=13, seller="Spam#1", fee=1000, life=92, cold_res=45),
        _row("legit1", amount=15, seller="Legit#1", fee=1200, life=90, cold_res=45),
        _row("whisper_low", amount=1, seller="Whisp#1", life=70, cold_res=35),
    ]

    class _FakeClient(TradeClient):
        def search(self, league: str, query: dict[str, Any]) -> dict[str, Any]:
            return {"id": "q1", "total": len(rows), "result": [r["id"] for r in rows]}

        def fetch_many(self, ids: list[str], query_id: str, limit: int = 10) -> list[dict[str, Any]]:
            return rows[:limit]

    monkeypatch.setattr(cli_trade, "TradeClient", _FakeClient)

    seen_pob_count: list[int] = []

    def _fake_daemon(action: str, params: dict[str, Any] | None = None, **_kw: Any) -> dict[str, Any]:
        if action == "trade_eval_items":
            items = (params or {}).get("items") or []
            seen_pob_count.append(len(items))
            return {
                "before": {"primaryDpsKey": "CombinedDPS", "primaryDps": 1000.0, "totalEhp": 5000.0, "life": 4000.0},
                "results": [
                    {
                        "id": entry["id"],
                        "ok": True,
                        "after": {"primaryDpsKey": "CombinedDPS", "primaryDps": 1050.0, "totalEhp": 5100.0, "life": 4050.0},
                        "diff": {},
                    }
                    for entry in items
                ],
            }
        raise AssertionError(f"unexpected daemon action: {action}")

    monkeypatch.setattr(cli_trade, "_daemon_call_safe", _fake_daemon)

    res = CliRunner().invoke(
        main,
        [
            "trade", "search", "--slot", "gloves", "--stat", "maximum Life=70",
            "--no-compare", "--pob", "on", "--pob-limit", "3", "--json",
        ],
    )
    assert res.exit_code == 0, res.output
    data = json.loads(res.output)
    # Default --max-per-seller 2: Spam#1 gets 2 slots (clone1 with +2 dup, spam_d2); Legit#1 gets the 3rd PoB slot!
    assert seen_pob_count == [3]
    names = [c["name"] for c in data["candidates"]]
    assert "clone1 (Slink Gloves)" in names
    assert "spam_d2 (Slink Gloves)" in names
    assert "spam_d3 (Slink Gloves)" not in names
    assert "legit1 (Slink Gloves)" in names
    clone_cand = next(c for c in data["candidates"] if c["name"] == "clone1 (Slink Gloves)")
    assert clone_cand["sellerDuplicatesCollapsed"] == 2
    assert data["sellerCappedDropped"] == 2  # spam_d3 and spam_d4 dropped by default --max-per-seller 2
    assert "whisper_low (Slink Gloves)" not in names
    assert all(c["tradeMode"] == "securable" for c in data["candidates"])
    assert "priceFloorNote" not in data

    # Markdown report surfaces the seller-capped count explicitly (never silent) and never shows in-person rows
    res_md = CliRunner().invoke(
        main,
        ["trade", "search", "--slot", "gloves", "--stat", "maximum Life=70", "--no-compare", "--pob", "off"],
    )
    assert res_md.exit_code == 0, res_md.output
    assert "- Seller cap: 2 additional listing(s) hidden (cap: 2/seller; pass --max-per-seller 0 for unlimited)" in res_md.output
    assert "whisper_low" not in res_md.output
    assert "Whisper-only" not in res_md.output
    assert "Price floor:" not in res_md.output

    # --max-per-seller 0 disables the per-seller cap (still collapses exact clones)
    res0 = CliRunner().invoke(
        main,
        [
            "trade", "search", "--slot", "gloves", "--stat", "maximum Life=70",
            "--no-compare", "--pob", "off", "--max-per-seller", "0", "--json",
        ],
    )
    assert res0.exit_code == 0, res0.output
    data0 = json.loads(res0.output)
    assert data0["sellerCappedDropped"] == 0
    names0 = [c["name"] for c in data0["candidates"]]
    assert "spam_d3 (Slink Gloves)" in names0 and "spam_d4 (Slink Gloves)" in names0
    assert "clone2 (Slink Gloves)" not in names0

    # Direct helper check: anonymous sellers are never capped
    item = parse_item_text("Rarity: RARE\nAnon\nSlink Gloves\nImplicits: 0\n+70 to maximum Life")
    anons = [Candidate(raw={}, item=item, item_text="", price_amount=i, price_currency="chaos") for i in range(4)]
    assert len(dedupe_candidates_by_seller(anons, max_per_seller=1)) == 4
