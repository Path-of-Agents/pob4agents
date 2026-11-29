"""Offline unit tests for PoB map-mod rule classifier and 0-FP regex compiler."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from pob_cli.map_regex import (
    build_map_regex_result,
    classify_map_mods,
    compile_map_regex,
    load_corpus,
    min_value_regex,
)


def _base_probe(**overrides: Any) -> dict[str, Any]:
    probe: dict[str, Any] = {
        "mainSkill": {
            "name": "Ice Nova",
            "avgPhys": 0.0,
            "avgFire": 12000.0,
            "avgCold": 36200.0,
            "avgLight": 0.0,
            "avgChaos": 0.0,
            "speed": 4.2,
            "manaCost": 28.0,
            "cooldown": 0.0,
            "critChance": 65.0,
            "combinedDps": 1_500_000.0,
            "totalDps": 1_500_000.0,
            "igniteDps": 0.0,
            "poisonDps": 0.0,
            "bleedDps": 0.0,
            "cannotBeReflected": False,
            "isMinion": False,
            "isTotem": False,
            "isTrap": False,
            "isMine": False,
            "isAttack": False,
            "isSpell": True,
            "hitChance": 100.0,
            "hitsCannotBeEvaded": False,
        },
        "triggeredSkills": [],
        "movementSkills": [],
        "defence": {
            "life": 4500.0,
            "lifeUnreserved": 4500.0,
            "lifeUnreservedPct": 100.0,
            "es": 1200.0,
            "mana": 2000.0,
            "manaUnreserved": 600.0,
            "netLifeRegen": 220.0,
            "lifeRegen": 220.0,
            "lifeDegen": 0.0,
            "netEsRegen": 0.0,
            "esRegen": 0.0,
            "netManaRegen": 180.0,
            "lifeLeechRate": 0.0,
            "manaLeechRate": 0.0,
            "esLeechRate": 300.0,
            "manaGainOnHit": 0.0,
            "armour": 12000.0,
            "evasion": 10000.0,
            "blockChance": 25.0,
            "spellBlockChance": 20.0,
            "spellSuppressionChance": 100.0,
            "spellSuppressionOvercap": 8.0,
            "fireMaxRes": 75.0,
            "coldMaxRes": 75.0,
            "lightMaxRes": 75.0,
            "fireOvercap": 42.0,
            "coldOvercap": 40.0,
            "lightOvercap": 38.0,
            "physTakenReflect": 100.0,
            "fireTakenReflect": 100.0,
            "coldTakenReflect": 100.0,
            "lightTakenReflect": 100.0,
            "curseEffectOnSelf": 100.0,
            "critExtraDamageReduction": 0.0,
            "shockAvoid": 100.0,
            "unaffectedByShock": False,
            "unaffectedByBurningGround": False,
            "actionSpeedMin": 0.0,
            "physMaxHit": 22000.0,
        },
        "keystones": [],
        "ascendancyNodes": [],
        "uniques": [],
        "pantheon": {"major": "", "minor": ""},
        "charges": {
            "usePower": False,
            "useFrenzy": False,
            "useEndurance": False,
            "maxPower": 3,
            "maxFrenzy": 3,
            "maxEndurance": 3,
            "minPower": 0,
            "minFrenzy": 0,
            "minEndurance": 0,
        },
        "auras": {"count": 2, "names": ["Determination", "Zealotry"]},
        "flasks": {"hasEnduringMana": False},
        "curses": {"count": 1, "names": ["Frostbite"]},
        "triggerCliffs": [],
        "activeSkillNames": ["Ice Nova", "Frostblink"],
    }
    for key, val in overrides.items():
        if isinstance(val, dict) and isinstance(probe.get(key), dict):
            probe[key] = {**probe[key], **val}
        else:
            probe[key] = val
    return probe


@pytest.mark.parametrize("lang", ["en", "zh-CN", "zh-TW"])
def test_zero_false_positives_every_preset_all_langs(lang: str) -> None:
    corpus = load_corpus(lang, use_cn_overlay=False)
    for mod in corpus["mods"]:
        res = compile_map_regex(
            [{"id": mod["id"], "severity": "brick", "reason": "test"}],
            corpus=corpus,
            client_lang=lang,
            max_len=250,
        )
        assert res["falsePositiveCollisions"] == 0, f"FP on {lang}/{mod['id']}: {res['regex']}"
        assert res["length"] <= 250
        assert res["regex"].startswith('"!'), res["regex"]
        # Positive recall: inner negation branch must match every instantiated target line
        inner = res["regex"][2:-1]
        rx = re.compile(inner, re.IGNORECASE)
        for line in mod["lines"]:
            sample = line.replace("#", "18")
            assert rx.search(sample) is not None, f"{lang}/{mod['id']} token {inner!r} missed {sample!r}"


def test_notorious_collision_traps_zero_false_positives() -> None:
    corpus = load_corpus("en", use_cn_overlay=False)
    # Excluding reflect_ele must NEVER match reflect_phys or Extra Maximum Energy Shield
    res_ele = compile_map_regex([{"id": "reflect_ele", "severity": "brick", "reason": "ele"}], corpus=corpus)
    rx_ele = re.compile(res_ele["regex"][2:-1], re.IGNORECASE)
    assert rx_ele.search("Monsters reflect 18% of Elemental Damage") is not None
    assert rx_ele.search("Rare Monsters have Elemental Thorns reflecting 2500 Elemental Damage") is not None
    assert rx_ele.search("Monsters reflect 18% of Physical Damage") is None
    assert rx_ele.search("Monsters gain 45% of Maximum Life as Extra Maximum Energy Shield") is None

    # Excluding crit_res must NEVER match monster_crit
    res_crit = compile_map_regex([{"id": "crit_res", "severity": "danger", "reason": "crit"}], corpus=corpus)
    rx_crit = re.compile(res_crit["regex"][2:-1], re.IGNORECASE)
    assert rx_crit.search("Monsters take 40% reduced Extra Damage from Critical Strikes") is not None
    assert rx_crit.search("Monsters have 380% increased Critical Strike Chance") is None


def test_max_len_50_overflow_packs_bricks_first_with_zero_fp() -> None:
    corpus = load_corpus("en", use_cn_overlay=False)
    excluded = [
        {"id": "drowning_orbs", "severity": "danger", "reason": "d1"},
        {"id": "volatile_cores", "severity": "danger", "reason": "d2"},
        {"id": "reflect_ele", "severity": "brick", "reason": "b1"},
        {"id": "no_regen", "severity": "brick", "reason": "b2"},
        {"id": "no_leech", "severity": "brick", "reason": "b3"},
        {"id": "less_cdr", "severity": "brick", "reason": "b4"},
        {"id": "max_res", "severity": "brick", "reason": "b5"},
        {"id": "less_recovery", "severity": "brick", "reason": "b6"},
        {"id": "sawblades", "severity": "avoid", "reason": "a1"},
        {"id": "meteor_on_flask", "severity": "avoid", "reason": "a2"},
    ]
    res = compile_map_regex(excluded, corpus=corpus, max_len=50)
    assert res["length"] <= 50
    assert res["falsePositiveCollisions"] == 0
    assert len(res["overflowRegex"]) >= 1
    assert all(len(chunk) <= 50 for chunk in res["overflowRegex"])
    # All bricks fit before dangers/avoids overflow
    assert all(m["inPrimary"] for m in res["excludedMods"] if m["severity"] == "brick")
    assert any(not m["inPrimary"] for m in res["excludedMods"] if m["severity"] != "brick")

    tight = compile_map_regex(excluded, corpus=corpus, max_len=25)
    assert tight["length"] <= 25
    assert tight["falsePositiveCollisions"] == 0
    assert len(tight["overflowRegex"]) >= 2
    assert all(m["severity"] == "brick" for m in tight["excludedMods"] if m["inPrimary"])


def test_min_value_regex_exact_bounds() -> None:
    for thresh in (8, 35, 80, 95, 100, 125):
        rx = re.compile(f"^{min_value_regex(thresh)}$")
        for val in range(1, 205):
            assert (rx.match(str(val)) is not None) == (val >= thresh), f"thresh={thresh} val={val} pat={rx.pattern}"


def test_rules_reflect_and_immunities() -> None:
    # Default Ice Nova hit build: reflect_ele=brick, reflect_phys=safe
    cls = classify_map_mods(_base_probe())
    by_id = {r["id"]: r for r in cls["classifications"]}
    assert by_id["reflect_ele"]["severity"] == "brick"
    assert by_id["reflect_phys"]["severity"] == "safe"

    # Reflect-immune elementalist/slayer
    imm = classify_map_mods(
        _base_probe(defence={"fireTakenReflect": 0.0, "coldTakenReflect": 0.0, "lightTakenReflect": 0.0})
    )
    assert {r["id"]: r for r in imm["classifications"]}["reflect_ele"]["severity"] == "safe"

    # Minion build immune to reflect, unless heavy movement skill triggers danger
    minion = classify_map_mods(
        _base_probe(
            mainSkill={"isMinion": True},
            movementSkills=[{"name": "Shield Charge", "avgPhys": 0.0, "avgFire": 2000.0, "avgCold": 0.0, "avgLight": 0.0}],
        )
    )
    assert {r["id"]: r for r in minion["classifications"]}["reflect_ele"]["severity"] == "danger"

    # Pure Elemental Bow (90,000 Ele + 400 residual unconverted Phys): reflect_ele=brick, reflect_phys=safe
    ele_bow = classify_map_mods(
        _base_probe(
            mainSkill={
                "name": "Lightning Arrow",
                "avgPhys": 400.0,
                "avgFire": 20000.0,
                "avgCold": 25000.0,
                "avgLight": 45000.0,
                "speed": 4.5,
                "isAttack": True,
                "isSpell": False,
            },
            defence={"life": 3800.0, "lifeUnreserved": 3800.0, "es": 0.0, "lifeLeechRate": 745.0},
        )
    )
    eb_map = {r["id"]: r for r in ele_bow["classifications"]}
    assert eb_map["reflect_ele"]["severity"] == "brick"
    assert eb_map["reflect_phys"]["severity"] == "safe"
    assert "negligible residual" in eb_map["reflect_phys"]["reason"]

    # Genuine Physical hit build (15,000 Phys) still classifies reflect_phys=brick
    phys_build = classify_map_mods(
        _base_probe(
            mainSkill={
                "name": "Cyclone",
                "avgPhys": 15000.0,
                "avgFire": 0.0,
                "avgCold": 0.0,
                "avgLight": 0.0,
                "speed": 8.0,
                "isAttack": True,
                "isSpell": False,
            },
            defence={"life": 4000.0, "lifeUnreserved": 4000.0, "es": 0.0},
        )
    )
    pb_map = {r["id"]: r for r in phys_build["classifications"]}
    assert pb_map["reflect_phys"]["severity"] == "brick"
    assert pb_map["reflect_ele"]["severity"] == "safe"


def test_rules_archetype_matrix() -> None:
    # 1. RF + Melding (88% max res)
    rf = classify_map_mods(
        _base_probe(
            activeSkillNames=["Righteous Fire"],
            uniques=["Melding of the Flesh"],
            defence={"fireMaxRes": 88.0, "lifeRegen": 1800.0, "netLifeRegen": 400.0, "lifeDegen": 1400.0},
        )
    )
    rf_map = {r["id"]: r for r in rf["classifications"]}
    assert rf_map["no_regen"]["severity"] == "brick"
    assert rf_map["less_recovery"]["severity"] == "brick"
    assert rf_map["max_res"]["severity"] == "brick"

    # 2. Trickster One Step Ahead + CI + Vaal Pact + CoC triggerCliffs
    trick = classify_map_mods(
        _base_probe(
            keystones=["Chaos Inoculation", "Vaal Pact"],
            ascendancyNodes=["One Step Ahead"],
            defence={"life": 1.0, "es": 9500.0, "curseEffectOnSelf": 0.0, "critExtraDamageReduction": 100.0},
            auras={"count": 3, "names": ["Discipline", "Grace", "Wrath"]},
            triggerCliffs=[{"skillName": "Ice Spear", "triggerName": "Cast on Critical Strike"}],
        )
    )
    t_map = {r["id"]: r for r in trick["classifications"]}
    assert t_map["action_speed"]["severity"] == "safe"
    assert "One Step Ahead" in t_map["action_speed"]["reason"]
    assert t_map["no_leech"]["severity"] == "brick"
    assert t_map["less_cdr"]["severity"] == "brick"
    assert t_map["remove_life_es_on_hit"]["severity"] == "brick"
    assert t_map["less_defences"]["severity"] == "danger"
    assert t_map["less_aura"]["severity"] == "brick"
    assert t_map["monster_crit"]["severity"] == "safe"
    assert t_map["ele_weakness"]["severity"] == "safe"
    assert t_map["temp_chains"]["severity"] == "safe"

    # 3. Flicker Strike without vs with Ralakesh + Dissolution of the Flesh + Aegis Aurora
    flk = classify_map_mods(
        _base_probe(
            activeSkillNames=["Flicker Strike"],
            uniques=["Dissolution of the Flesh", "Aegis Aurora"],
            auras={"count": 0, "names": []},
        )
    )
    f_map = {r["id"]: r for r in flk["classifications"]}
    assert f_map["steal_charges"]["severity"] == "brick"
    assert f_map["no_charges"]["severity"] == "brick"
    assert f_map["desolation"]["severity"] == "brick"
    assert f_map["burning_ground"]["severity"] == "brick"
    assert f_map["less_armour_block"]["severity"] == "brick"
    assert f_map["less_aura"]["severity"] == "safe"

    flk_ral = classify_map_mods(
        _base_probe(activeSkillNames=["Flicker Strike"], uniques=["Ralakesh's Impatience"])
    )
    assert {r["id"]: r for r in flk_ral["classifications"]}["steal_charges"]["severity"] == "safe"

    # 4. Ignite + Poison/Bleed + Hexblast
    ign = classify_map_mods(
        _base_probe(
            mainSkill={"igniteDps": 900_000.0, "combinedDps": 1_000_000.0},
            activeSkillNames=["Hexblast"],
        )
    )
    i_map = {r["id"]: r for r in ign["classifications"]}
    assert i_map["avoid_ailments"]["severity"] == "brick"
    assert i_map["monsters_hexproof"]["severity"] == "brick"

    psn = classify_map_mods(
        _base_probe(
            mainSkill={"poisonDps": 600_000.0, "bleedDps": 100_000.0, "totalDps": 300_000.0, "combinedDps": 1_000_000.0}
        )
    )
    assert {r["id"]: r for r in psn["classifications"]}["avoid_poison_bleed"]["severity"] == "brick"


def test_build_map_regex_result_preset_only_and_overrides() -> None:
    res = build_map_regex_result(
        None,
        preset_only=True,
        avoid_ids=["reflect_ele", "no_regen", "drowning_orbs"],
        client_lang="en",
        min_quant=80,
        min_pack=35,
    )
    assert res["falsePositiveCollisions"] == 0
    assert res["length"] <= 250
    assert '"m q.*\\+([89]\\d|\\d{3})%"' in res["regex"]
    assert '"pack.*\\+(3[5-9]|[4-9]\\d|\\d{3})%"' in res["regex"]

    # --allow overrides --mode brick auto-excluded mod
    res2 = build_map_regex_result(
        _base_probe(),
        mode="brick",
        allow_ids=["reflect_ele"],
        avoid_ids=["drowning_orbs"],
        client_lang="en",
    )
    excl_ids = {m["id"] for m in res2["excludedMods"]}
    assert "reflect_ele" not in excl_ids
    assert "drowning_orbs" in excl_ids


def test_duplicate_tokens_deduplicated_in_zh_cn_and_zero_cost_packing() -> None:
    corpus = load_corpus("zh-CN", use_cn_overlay=False)
    excluded = [
        {"id": "no_leech", "severity": "brick", "reason": "no leech"},
        {"id": "steal_charges", "severity": "danger", "reason": "steal charges"},
    ]
    res = compile_map_regex(excluded, corpus=corpus, client_lang="zh-CN", max_len=250)
    assert res["falsePositiveCollisions"] == 0
    assert res["regex"].count("偷取") <= 1
    inner_branches = res["regex"][2:-1].split("|")
    assert len(inner_branches) == len(set(inner_branches))

    # Shared token costs 0 extra chars even when primary is already full
    tight = compile_map_regex(excluded, corpus=corpus, client_lang="zh-CN", max_len=len(res["regex"]))
    assert tight["falsePositiveCollisions"] == 0
    assert tight["overflowRegex"] == []
    assert all(m["inPrimary"] for m in tight["excludedMods"])


def test_reflect_negligible_residual_exact_boundaries_and_provenance() -> None:
    # Pool cutoff: 3.0% of 4,000 unreserved pool = 120 reflect/hit (at 20% reflect -> 600 avgPhys).
    # 2.9% of pool (avgPhys=580 -> 116 reflect/hit) with <5% share -> safe + reflectExempt metadata
    below_pool = build_map_regex_result(
        _base_probe(
            mainSkill={
                "name": "Lightning Arrow",
                "avgPhys": 580.0,
                "avgFire": 0.0,
                "avgCold": 0.0,
                "avgLight": 99420.0,
                "speed": 4.0,
                "isAttack": True,
                "isSpell": False,
            },
            defence={"life": 4000.0, "lifeUnreserved": 4000.0, "es": 0.0, "lifeRegen": 0.0, "lifeLeechRate": 0.0},
        ),
        tier="t16",
        mode="safe",
        client_lang="en",
    )
    assert "reflect_phys" not in {m["id"] for m in below_pool["excludedMods"]}
    assert "reflect_phys" in below_pool["reflectExempt"]
    ex_meta = below_pool["reflectExempt"]["reflect_phys"]
    assert ex_meta["poolPct"] == pytest.approx(2.9, abs=0.05)
    assert ex_meta["sharePct"] < 5.0
    phys_safe = next(m for m in below_pool["exemptedMods"] if m["id"] == "reflect_phys")
    assert "% of hit < 5%" in phys_safe["reason"]
    assert "2.9% of 4,000 pool < 3%" in phys_safe["reason"]

    # 3.1% of pool (avgPhys=620 -> 124 reflect/hit >= 3.0%) -> danger (excluded in safe mode)
    above_pool = classify_map_mods(
        _base_probe(
            mainSkill={
                "name": "Lightning Arrow",
                "avgPhys": 620.0,
                "avgFire": 0.0,
                "avgCold": 0.0,
                "avgLight": 99380.0,
                "speed": 4.0,
                "isAttack": True,
                "isSpell": False,
            },
            defence={"life": 4000.0, "lifeUnreserved": 4000.0, "es": 0.0, "lifeRegen": 0.0, "lifeLeechRate": 0.0},
        )
    )
    assert {r["id"]: r for r in above_pool["classifications"]}["reflect_phys"]["severity"] == "danger"

    # Share cutoff: 5.0% of 10,000 total hit when recovery_rate == 0 (pool=4,000 -> ~2.5% pool < 3%).
    # 4.9% share (avgPhys=490, avgLight=9510) -> safe; 5.1% share (avgPhys=510, avgLight=9490) -> danger
    below_share = classify_map_mods(
        _base_probe(
            mainSkill={
                "name": "Lightning Arrow",
                "avgPhys": 490.0,
                "avgFire": 0.0,
                "avgCold": 0.0,
                "avgLight": 9510.0,
                "speed": 3.0,
                "isAttack": True,
                "isSpell": False,
            },
            defence={"life": 4000.0, "lifeUnreserved": 4000.0, "es": 0.0, "lifeRegen": 0.0, "lifeLeechRate": 0.0, "esLeechRate": 0.0},
        )
    )
    assert {r["id"]: r for r in below_share["classifications"]}["reflect_phys"]["severity"] == "safe"

    above_share = classify_map_mods(
        _base_probe(
            mainSkill={
                "name": "Lightning Arrow",
                "avgPhys": 510.0,
                "avgFire": 0.0,
                "avgCold": 0.0,
                "avgLight": 9490.0,
                "speed": 3.0,
                "isAttack": True,
                "isSpell": False,
            },
            defence={"life": 4000.0, "lifeUnreserved": 4000.0, "es": 0.0, "lifeRegen": 0.0, "lifeLeechRate": 0.0, "esLeechRate": 0.0},
        )
    )
    assert {r["id"]: r for r in above_share["classifications"]}["reflect_phys"]["severity"] == "danger"


def test_zero_false_positives_all_presets_with_zh_rcn_overlay_active(tmp_path: Path) -> None:
    stats_dir = tmp_path / "Data" / "poe1" / "zh-rCN"
    stats_dir.mkdir(parents=True)
    (stats_dir / "stats.json").write_text(
        json.dumps(
            {
                "entries": {
                    "Area contains Drowning Orbs": "区域内有淹没法球",
                    "Monsters cannot be Leeched from": "怪物无法被偷取",
                    "Players cannot Regenerate Life, Mana or Energy Shield": "玩家不能再生生命、魔力和能量护盾",
                    "Rare Monsters have Volatile Cores": "稀有怪物有无常之核",
                    "Players are assaulted by Bloodstained Sawblades": "玩家会受到血痕锯刃魔的袭击",
                    "Monsters gain {0}% of Maximum Life as Extra Maximum Energy Shield": "怪物获得等同于最大生命 {0}% 的额外最大能量护盾",
                    "Monsters reflect {0}% of Elemental Damage": "怪物会反射 {0}% 元素伤害",
                    "Monsters reflect {0}% of Physical Damage": "怪物会反射 {0}% 物理伤害",
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    corpus = load_corpus("zh-CN", engine_root=tmp_path, use_cn_overlay=True)
    assert corpus["langOverlay"] == "zh-rCN"
    assert corpus["corpusVersion"] == "3.30"
    for mod in corpus["mods"]:
        res = compile_map_regex(
            [{"id": mod["id"], "severity": "brick", "reason": "overlay-test"}],
            corpus=corpus,
            client_lang="zh-CN",
            max_len=250,
        )
        assert res["falsePositiveCollisions"] == 0, f"FP under zh-rCN overlay on {mod['id']}: {res['regex']}"
        assert res["length"] <= 250




def _dmg_row(name: str, dps: float, **kw: Any) -> dict[str, Any]:
    row = {
        "name": name, "isMain": False, "combinedDps": dps, "hitDps": dps, "igniteDps": 0.0,
        "poisonDps": 0.0, "bleedDps": 0.0, "dotDps": 0.0, "critChance": 5.0, "speed": 1.0,
        "isTriggered": False, "isProxy": False, "isAttack": False, "selfCast": True,
    }
    row.update(kw)
    return row


def _sim_metrics(**kw: float) -> dict[str, float]:
    base = {
        "netLifeRegen": 2250.0, "lifeRegen": 2720.0, "lifeDegen": 0.0, "netEsRegen": 0.0,
        "lifeLeechRate": 1500.0, "esLeechRate": 0.0, "totalEhp": 600_000.0, "physMaxHit": 24_000.0,
        "eleMinMaxHit": 68_000.0, "combinedDps": 1_500_000.0, "fullDps": 3_000_000.0,
    }
    base.update(kw)
    return base


def test_whole_build_profile_sees_non_main_ignite_and_ignores_triggered_speed() -> None:
    # CwS-style: selected main skill is a triggered Detonate Dead; the ignite comes from another triggered skill.
    probe = _base_probe(
        mainSkill={"name": "Detonate Dead", "speed": 10.1, "igniteDps": 0.0},
        damageSkills=[
            _dmg_row("Detonate Dead", 400_000.0, isMain=True, isTriggered=True, selfCast=False, speed=10.1),
            _dmg_row("Fireball", 600_000.0, hitDps=50_000.0, igniteDps=550_000.0, isTriggered=True, selfCast=False),
            _dmg_row("Flame Dash", 1_000.0, speed=1.1),
        ],
    )
    by_id = {r["id"]: r for r in classify_map_mods(probe)["classifications"]}
    # 55% of build DPS is ignite -> 70% avoid loses ~38% -> danger (not the old main-skill-only SAFE)
    assert by_id["avoid_ailments"]["severity"] == "danger"
    assert "Fireball" in by_id["avoid_ailments"]["reason"]
    # Only the self-cast rate (1.1/s) counts for the T17 action-speed mod
    assert by_id["action_speed"]["severity"] == "safe"
    # Legacy probe (no damageSkills) keeps the old main-skill behaviour
    legacy = {r["id"]: r for r in classify_map_mods(_base_probe(mainSkill={"speed": 10.1}))["classifications"]}
    assert legacy["action_speed"]["severity"] == "brick"


def test_pob_sims_drive_sustain_and_ehp_with_degen_derived_from_net_regen() -> None:
    # RF-style degen: PoB reports LifeDegen=0 but NetLifeRegen (2250) < LifeRegen (2720).
    sims = {
        "baseline": _sim_metrics(),
        "mods": {
            "no_regen": _sim_metrics(netLifeRegen=-470.0, lifeRegen=0.0),
            "less_recovery": _sim_metrics(netLifeRegen=620.0, lifeRegen=1090.0, lifeLeechRate=600.0),
            "no_leech": _sim_metrics(lifeLeechRate=0.0),
            "max_res": _sim_metrics(totalEhp=280_000.0, eleMinMaxHit=24_000.0),
            "less_armour_block": _sim_metrics(totalEhp=560_000.0),
            "monster_crit": _sim_metrics(totalEhp=510_000.0),
            "less_aura": _sim_metrics(totalEhp=590_000.0),
        },
    }
    by_id = {r["id"]: r for r in classify_map_mods(_base_probe(mapSims=sims))["classifications"]}
    assert by_id["no_regen"]["severity"] == "brick"
    assert by_id["less_recovery"]["severity"] == "brick"  # keeps only 28% of net regen against a degen
    assert by_id["no_leech"]["severity"] == "danger"  # 40% of sustain lost
    assert by_id["max_res"]["severity"] == "brick"
    assert by_id["less_armour_block"]["severity"] == "safe"  # -7% EHP
    assert by_id["monster_crit"]["severity"] == "danger"  # -15% EHP
    assert by_id["less_aura"]["severity"] == "safe"
    assert by_id["less_recovery"]["reason"].startswith("PoB sim:")

    # Item-specific brick floors survive a mild sim result
    aegis = {r["id"]: r for r in classify_map_mods(_base_probe(mapSims=sims, uniques=["Aegis Aurora"]))["classifications"]}
    assert aegis["less_armour_block"]["severity"] == "brick"


def test_reflect_reason_never_contradicts_severity() -> None:
    probe = _base_probe(
        mainSkill={"avgPhys": 0.0},
        triggeredSkills=[
            {"name": "Chip", "avgPhys": 900.0, "avgFire": 19_000.0, "avgCold": 0.0, "avgLight": 0.0, "avgChaos": 0.0,
             "cannotBeReflected": False, "isProxy": False},
            {"name": "Tiny", "avgPhys": 50.0, "avgFire": 20_000.0, "avgCold": 0.0, "avgLight": 0.0, "avgChaos": 0.0,
             "cannotBeReflected": False, "isProxy": False},
        ],
    )
    row = {r["id"]: r for r in classify_map_mods(probe)["classifications"]}["reflect_phys"]
    assert row["severity"] == "danger"
    assert not row["reason"].startswith("SAFE")


def test_allowed_risky_mods_reported_in_brick_mode_and_for_allow() -> None:
    res = build_map_regex_result(
        _base_probe(defence={"critExtraDamageReduction": 0.0}),
        mode="brick",
        allow_ids=["reflect_ele"],
        client_lang="en",
    )
    risky = {m["id"]: m for m in res["allowedRiskyMods"]}
    assert risky["monster_crit"]["via"] == "mode" and risky["monster_crit"]["severity"] == "danger"
    assert risky["reflect_ele"]["via"] == "allow" and risky["reflect_ele"]["severity"] == "brick"
    assert all(m["id"] not in risky for m in res["excludedMods"])


def test_sim_sustain_counts_es_recovery() -> None:
    # CI-style: no life recovery, ES regen only. Removing regen must not read as 0 -> 0 (SAFE).
    zero_life = {"netLifeRegen": 0.0, "lifeRegen": 0.0, "lifeLeechRate": 0.0}
    sims = {
        "baseline": _sim_metrics(**zero_life, netEsRegen=600.0),
        "mods": {"no_regen": _sim_metrics(**zero_life, netEsRegen=0.0)},
    }
    probe = _base_probe(mainSkill={"manaCost": 0.0}, mapSims=sims)  # no mana-upkeep brick floor
    row = {r["id"]: r for r in classify_map_mods(probe)["classifications"]}["no_regen"]
    assert row["severity"] == "danger"
    assert "ES 600->0/s" in row["reason"]


def test_heuristic_sustain_brick_survives_unchanged_life_sim() -> None:
    # Mana-hungry skill relying on mana leech: heuristic says BRICK for no_leech; the life/ES sim sees no change.
    sims = {"baseline": _sim_metrics(lifeLeechRate=0.0), "mods": {"no_leech": _sim_metrics(lifeLeechRate=0.0)}}
    probe = _base_probe(
        mainSkill={"manaCost": 120.0, "speed": 5.0},
        defence={"netManaRegen": 100.0, "manaLeechRate": 400.0},
        mapSims=sims,
    )
    row = {r["id"]: r for r in classify_map_mods(probe)["classifications"]}["no_leech"]
    assert row["severity"] == "brick"
    assert "Mana spend" in row["reason"]


def test_sim_dps_loss_uses_whole_build_full_dps() -> None:
    # Main skill 100k + secondary 900k. PoB Full DPS (all groups included during sims) is the yardstick.
    rows = [
        _dmg_row("Fireball", 100_000.0, isMain=True, hitDps=60_000.0, igniteDps=40_000.0),
        _dmg_row("Righteous Fire", 900_000.0, hitDps=0.0, dotDps=900_000.0),
    ]
    sims = {
        "baseline": _sim_metrics(combinedDps=100_000.0, fullDps=1_000_000.0),
        "mods": {
            # Confined to the main skill: main -28%, whole build -2.8% -> SAFE
            "avoid_ailments": _sim_metrics(combinedDps=72_000.0, fullDps=972_000.0),
            # Shared aura loss on every skill: whole build -50% -> BRICK (not scaled down to 5%)
            "less_aura": _sim_metrics(combinedDps=50_000.0, fullDps=500_000.0),
        },
    }
    by_id = {r["id"]: r for r in classify_map_mods(_base_probe(damageSkills=rows, mapSims=sims))["classifications"]}
    assert by_id["avoid_ailments"]["severity"] == "safe"
    assert by_id["less_aura"]["severity"] == "brick"
    assert "whole-build DPS -50%" in by_id["less_aura"]["reason"]

    # Probe without fullDps: the main skill loses nothing, but a secondary skill could. Whole-build loss is
    # unknown, so the sim may not clear the mod: the heuristic DANGER (2 auras) stays as a floor.
    unknown = {
        "baseline": _sim_metrics(combinedDps=100_000.0, fullDps=0.0),
        "mods": {"less_aura": _sim_metrics(combinedDps=100_000.0, fullDps=0.0)},
    }
    row = {r["id"]: r for r in classify_map_mods(_base_probe(damageSkills=rows, mapSims=unknown))["classifications"]}
    assert row["less_aura"]["severity"] == "danger"


def test_sim_ehp_infinite_baseline_is_a_hard_loss_not_zero() -> None:
    # PoB returns inf TotalEHP for unkillable builds; the probe flags it instead of sending 0.
    inf_base = _sim_metrics(totalEhp=0.0, infinite={"totalEhp": True})
    sims = {
        "baseline": inf_base,
        "mods": {
            "monster_crit": _sim_metrics(totalEhp=154_488.0),  # inf -> finite
            "less_aura": _sim_metrics(totalEhp=0.0, infinite={"totalEhp": True}),  # stays inf
        },
    }
    by_id = {r["id"]: r for r in classify_map_mods(_base_probe(mapSims=sims))["classifications"]}
    assert by_id["monster_crit"]["severity"] == "brick"
    assert "EHP inf->154,488" in by_id["monster_crit"]["reason"]
    assert "EHP -0%" not in by_id["monster_crit"]["reason"]
    assert by_id["less_aura"]["severity"] == "safe"
    assert "EHP inf" in by_id["less_aura"]["reason"]


def test_sim_sustain_negative_baseline_unchanged_is_not_brick() -> None:
    # RF build already at -1,632/s net regen (carried by leech); no_leech sim changes nothing about regen.
    base = _sim_metrics(netLifeRegen=-1632.0, lifeRegen=8.0, lifeLeechRate=0.0)
    sims = {"baseline": base, "mods": {"no_leech": dict(base), "no_regen": _sim_metrics(netLifeRegen=-1640.0, lifeRegen=0.0, lifeLeechRate=0.0)}}
    probe = _base_probe(mainSkill={"manaCost": 0.0}, defence={"esLeechRate": 0.0}, mapSims=sims)
    by_id = {r["id"]: r for r in classify_map_mods(probe)["classifications"]}
    assert by_id["no_leech"]["severity"] != "brick"
    # Regen removal still makes the deficit worse -> BRICK
    assert by_id["no_regen"]["severity"] == "brick"


# --- PoB stats the engine never measured are UNKNOWN, never 0 (CodeRabbit advisory on #170) ---


def _unknown_defence_sim(**kw: float) -> dict[str, Any]:
    """A sim metrics dict like the probe emits when PoB omitted the EHP/max-hit stats it could not compute."""
    m: dict[str, Any] = _sim_metrics(**kw)
    for key in ("totalEhp", "physMaxHit", "eleMinMaxHit"):
        m.pop(key, None)
    m["missing"] = {key: True for key in ("totalEhp", "physMaxHit", "eleMinMaxHit")}
    return m


def test_sim_missing_defence_stats_are_unknown_not_zero() -> None:
    # monster_crit is heuristic DANGER here (critExtraDamageReduction=0): an unknown sim must not clear it to
    # SAFE (would hide the loss as "0%") nor invent a 100% loss that would read as BRICK.
    def rows(sims: dict[str, Any]) -> dict[str, Any]:
        return {r["id"]: r for r in classify_map_mods(_base_probe(mapSims=sims))["classifications"]}

    measured = _sim_metrics(totalEhp=510_000.0)
    for label, sims in (
        ("baseline missing", {"baseline": _unknown_defence_sim(), "mods": {"monster_crit": measured}}),
        ("post missing", {"baseline": _sim_metrics(), "mods": {"monster_crit": _unknown_defence_sim()}}),
        (
            "both missing",
            {"baseline": _unknown_defence_sim(), "mods": {"monster_crit": _unknown_defence_sim()}},
        ),
    ):
        row = rows(sims)["monster_crit"]
        assert row["severity"] == "danger", f"{label}: sim cleared an unknown verdict -> {row}"
        assert "-0%" not in row["reason"] and "-100%" not in row["reason"], f"{label}: {row['reason']}"

    # The sim text itself says unknown instead of printing a fake number.
    from pob_cli.map_regex.profile_rules import _classify_sim_ehp

    sim_text = _classify_sim_ehp("monster_crit", _unknown_defence_sim(), _sim_metrics())[1]
    assert "EHP unknown" in sim_text and "max hit unknown" in sim_text, sim_text
    assert "-0%" not in sim_text and "-100%" not in sim_text

    # A measured zero stays a real 100% loss (the mod killed the build) -> BRICK.
    dead = {"baseline": _sim_metrics(), "mods": {"monster_crit": _sim_metrics(totalEhp=0.0, physMaxHit=0.0)}}
    assert rows(dead)["monster_crit"]["severity"] == "brick"


def test_sim_post_full_dps_missing_is_unknown_not_a_100pct_loss() -> None:
    from pob_cli.map_regex.profile_rules import _sim_dps_loss

    base = _sim_metrics(fullDps=1_000_000.0)
    # PoB omitted FullDPS after the recalculation: not a 100% DPS loss, just unknown.
    assert _sim_dps_loss(base, _sim_metrics(fullDps=None)) == (None, "whole-build DPS unknown")
    assert _sim_dps_loss(base, _unknown_full_dps_sim()) == (None, "whole-build DPS unknown")
    # A measured 0 is still a real 100% loss.
    assert _sim_dps_loss(base, _sim_metrics(fullDps=0.0))[0] == 1.0

    # Heuristic floor survives: EHP did not move, but the DPS loss is unknown -> the 2-aura DANGER stays.
    rows = [_dmg_row("Fireball", 900_000.0, isMain=True)]
    sims = {"baseline": base, "mods": {"less_aura": _sim_metrics(fullDps=None)}}
    row = {r["id"]: r for r in classify_map_mods(_base_probe(damageSkills=rows, mapSims=sims))["classifications"]}
    assert row["less_aura"]["severity"] == "danger", row["less_aura"]


def _unknown_full_dps_sim() -> dict[str, Any]:
    m: dict[str, Any] = _sim_metrics(fullDps=None)
    m.pop("fullDps", None)
    m["missing"] = {"fullDps": True}
    return m


def test_action_speed_counts_zero_dps_self_cast_hex() -> None:
    # Impending Doom: the hex deals no measurable DPS, so it was dropped from the profile and the T17
    # action-speed rule read 0.0/s -> SAFE. Its cast rate must count; damage shares must stay untouched.
    probe = _base_probe(
        mainSkill={"name": "Despair", "speed": 0.0, "combinedDps": 0.0, "totalDps": 0.0},
        damageSkills=[
            _dmg_row("Despair", 0.0, speed=4.5, isMain=True, noDps=True),
            _dmg_row("Impending Doom", 0.0, speed=4.5, isTriggered=True, selfCast=False, noDps=True),
        ],
    )
    by_id = {r["id"]: r for r in classify_map_mods(probe)["classifications"]}
    assert by_id["action_speed"]["severity"] == "danger", by_id["action_speed"]
    # Zero-DPS rows never enter the damage shares (no profile at all when nothing deals damage).
    assert classify_map_mods(probe)["profile"] is None

    fast = _base_probe(damageSkills=[_dmg_row("Despair", 0.0, speed=6.5, isMain=True, noDps=True)])
    assert {r["id"]: r for r in classify_map_mods(fast)["classifications"]}["action_speed"]["severity"] == "brick"

    # Damaging self-cast skill alongside a faster zero-DPS hex: shares come from the damaging row only.
    mixed = _base_probe(
        damageSkills=[
            _dmg_row("Ice Nova", 1_000_000.0, isMain=True, speed=1.4),
            _dmg_row("Despair", 0.0, speed=3.5, noDps=True),
        ]
    )
    prof = classify_map_mods(mixed)["profile"]
    assert prof["selfCastSpeed"] == 3.5 and prof["totalDps"] == 1_000_000.0
