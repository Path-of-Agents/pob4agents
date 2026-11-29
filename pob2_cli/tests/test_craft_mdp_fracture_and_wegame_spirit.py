# SPDX-License-Identifier: GPL-3.0-only
"""Regression tests for crafting MDP fractured-target Perfect Essence guard and WeGame Spirit warnings."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from click.testing import CliRunner

from pob2_cli.cli import main as pob2_main
from pob2_cli.craft import ModPoolEngine
from pob2_cli.craft.mdp_cache import MdpState, PoolStatsCache
from pob2_cli.craft.mdp_transitions import actions_for_state
from pob2_cli.craft.models import ItemRarity
from pob2_cli.craft.price_book import DEFAULT_CRAFTING_PRICES_EX, PriceBook
from pob2_cli.craft.weights_loader import norm_key
from pob2_cli.importers.post_load_fixups import apply_post_load_fixups
from pob2_cli.importers.wegame_convert import convert_wegame_bundle_to_pob2_xml


def test_perfect_essence_protects_fractured_target_and_deducts_rem_tot() -> None:
    eng = ModPoolEngine()
    base = eng.resolve_base("Vile Robe")
    t_frac_prefix = eng.resolve_target(base.poe2db_slug, "T1 Life")
    t_ess_suffix = eng.resolve_target(base.poe2db_slug, "T1 Fire Resistance")
    targets = (t_frac_prefix, t_ess_suffix)
    pb = PriceBook(prices_by_key={norm_key(k): v for k, v in DEFAULT_CRAFTING_PRICES_EX.items()})
    cache = PoolStatsCache(eng, base, 82, targets, pb)
    perf_levers = [
        lv
        for lv in eng.list_levers(active_only=True)
        if lv.category == "perfect_or_corrupted_essence" and pb.price_of(lv) is not None
    ]
    assert perf_levers, "Expected at least one bundled Perfect Essence lever"
    perf_lv = perf_levers[0]
    cache.matching_perf_essences[1] = [perf_lv]
    perf_name = perf_lv.name

    # Case 1: 1 fractured target prefix + 1 junk prefix + 1 junk suffix (total=3, removable=2)
    st = MdpState(
        rarity=ItemRarity.RARE,
        hit_mask=0b01,
        n_pref=2,
        n_suff=1,
        has_crafted=False,
        has_desecrated=False,
        has_fractured_target=True,
        has_abyss_mark=False,
    )
    acts = actions_for_state(st, st, base, 82, targets, cache, pb, base_cost_ex=50.0)
    pe_bare = [a for a in acts if a.lever_name == perf_name and a.omens == ()]
    assert len(pe_bare) == 1
    # Fractured bit 0 MUST remain set in every transition outcome, and probabilities MUST split 0.5 / 0.5!
    assert all((ns.hit_mask & 0b01) == 0b01 for ns, _p in pe_bare[0].transitions)
    assert all((ns.hit_mask & 0b10) == 0b10 for ns, _p in pe_bare[0].transitions)
    assert sum(p for _ns, p in pe_bare[0].transitions) == pytest.approx(1.0)
    assert len(pe_bare[0].transitions) == 2
    assert all(p == pytest.approx(0.5) for _ns, p in pe_bare[0].transitions)

    # Sinistral Crystallisation removes only the 1 non-fractured junk prefix -> p == 1.0
    pe_sin = [
        a
        for a in acts
        if a.lever_name == perf_name and a.omens == ("Omen of Sinistral Crystallisation",)
    ]
    assert len(pe_sin) == 1
    assert sum(p for _ns, p in pe_sin[0].transitions) == pytest.approx(1.0)
    assert pe_sin[0].transitions[0][0].n_pref == 1 and pe_sin[0].transitions[0][0].n_suff == 2

    # Case 2: Only fractured prefix on prefix side (n_pref=1, junk_p=0, n_suff=1)
    st_only_frac_p = MdpState(
        rarity=ItemRarity.RARE,
        hit_mask=0b01,
        n_pref=1,
        n_suff=1,
        has_crafted=False,
        has_desecrated=False,
        has_fractured_target=True,
        has_abyss_mark=False,
    )
    acts2 = actions_for_state(st_only_frac_p, st_only_frac_p, base, 82, targets, cache, pb, base_cost_ex=50.0)
    pe_sin2 = [
        a
        for a in acts2
        if a.lever_name == perf_name and a.omens == ("Omen of Sinistral Crystallisation",)
    ]
    assert pe_sin2 == []
    pe_bare2 = [a for a in acts2 if a.lever_name == perf_name and a.omens == ()]
    assert len(pe_bare2) == 1
    assert sum(p for _ns, p in pe_bare2[0].transitions) == pytest.approx(1.0)
    assert all((ns.hit_mask & 0b01) == 0b01 for ns, _p in pe_bare2[0].transitions)


def test_wegame_import_emits_persistent_spirit_toggle_warning_in_cli_text_and_json(tmp_path: Path) -> None:
    expected_phrase = "WeGame API 不导出常驻精魂开关态，请核对已启用光环"
    bundle = {
        "format": "wegame",
        "version": 1,
        "role": {"level": 90, "class_name": "Invoker"},
        "talent_tree": {"hashes": [50986], "specialisations": {}, "skill_overrides": {}, "quest_stats": []},
        "equipments": [],
        "jewel_data": "[]",
        "skills": [
            {
                "baseType": "冰霜新星",
                "support": False,
                "properties": [{"type": 5, "values": [["20"]]}],
                "socketedItems": [],
            }
        ],
    }
    res = convert_wegame_bundle_to_pob2_xml(bundle)
    assert any(expected_phrase in w for w in res.warnings)
    assert expected_phrase in res.xml

    bundle_path = tmp_path / "wegame_spirit.json"
    bundle_path.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")
    out_xml = tmp_path / "out.xml"

    runner = CliRunner()
    r_json = runner.invoke(pob2_main, ["import", str(bundle_path), "--out", str(out_xml), "--json"])
    assert r_json.exit_code == 0, r_json.output
    data = json.loads(r_json.output)
    assert any(expected_phrase in w for w in data.get("warnings") or [])

    r_text = runner.invoke(pob2_main, ["import", str(bundle_path), "--out", str(out_xml)])
    assert r_text.exit_code == 0, r_text.output
    assert expected_phrase in r_text.output


def test_post_load_fixups_warns_on_main_set_negative_spirit_for_wegame() -> None:
    expected_phrase = "WeGame API 不导出常驻精魂开关态，请核对已启用光环"

    class _FakeWorker:
        def __init__(self) -> None:
            self.caps: dict[str, Any] = {}

        def call(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
            _ = params
            if method == "get_stats":
                return {"stats": {"Spirit": 100, "SpiritUnreserved": -30}}
            if method == "get_weapon_set_state":
                return {
                    "useSecondWeaponSet": False,
                    "skillWeaponSets": [
                        {"enabled": True, "label": "Herald of Ice", "set1": True, "set2": True},
                    ],
                }
            if method == "list_skills":
                return {"groups": [{"label": "Herald of Ice", "slot": ""}]}
            if method == "get_notes":
                return {"text": "WeGame PoE2 CN Import\n"}
            if method == "get_build_info":
                return {"ascendClassName": "Invoker"}
            if method == "save_xml":
                return {"xml": "<PathOfBuilding2><Items/></PathOfBuilding2>"}
            return {}

    out = apply_post_load_fixups(_FakeWorker(), auto_fix=True)
    assert any(expected_phrase in w for w in out["warnings"])
    assert any(f.get("issue") == "spirit_negative_active_set" for f in out["fixups"])

    # Non-WeGame negative active-set Spirit MUST NOT falsely mention WeGame API
    class _NonWeGameWorker(_FakeWorker):
        def call(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
            if method == "get_notes":
                return {"text": "Standard pobb.in build notes\n"}
            return super().call(method, params)

    out_non_wg = apply_post_load_fixups(_NonWeGameWorker(), auto_fix=True)
    assert any("主武器套常驻精魂为负，请核对已启用光环" in w for w in out_non_wg["warnings"])
    assert not any("WeGame" in w for w in out_non_wg["warnings"])
