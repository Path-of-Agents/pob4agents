"""Unit and real-engine tests for P0 timeless parallelism/memory guardrail and P1 pure-LUT notable screening."""

from __future__ import annotations

import json
import random
import time
import zlib
from pathlib import Path
from typing import Any

import pytest
from click.testing import CliRunner
from engine_paths import CHECKOUT_ROOT, find_runnable_engine

from pob_cli import timeless
from pob_cli.cli import main
from pob_cli.formatters.timeless_md import _format_search_markdown
from pob_cli.formatters.timeless_trade_md import format_timeless_trade_markdown
from pob_cli.timeless import notable_catalog, notable_scan, resources
from pob_cli.timeless.trade_live import execute_timeless_trade_plan
from pob_cli.timeless.trade_sharder import build_timeless_trade_plan

_GB = 1024 ** 3


def _build_synthetic_game_dir(tmp_path: Path) -> Path:
    """Create a self-contained fake PoE1 data tree with LegionPassives, NodeIndexMapping, ZH dicts, and LUTs."""
    root = tmp_path / "engine"
    gd = root / "PoE1"
    (gd / "Data" / "Uniques").mkdir(parents=True)
    (gd / "Data" / "TimelessJewelData").mkdir(parents=True)
    (root / "Data" / "poe1" / "zh-rCN").mkdir(parents=True)
    (root / "Data" / "poe1" / "zh-rTW").mkdir(parents=True)

    (gd / "Data" / "Uniques" / "jewel.lua").write_text(
        """return {
[[
Glorious Vanity
Timeless Jewel
Limited to: 1 Historic
Radius: Large
Implicits: 0
{variant:1}Bathed in the blood of (100-104) sacrificed in the name of Doryani
Passives in radius are Conquered by the Vaal
Historic
]],[[
Lethal Pride
Timeless Jewel
Limited to: 1 Historic
Radius: Large
Implicits: 0
{variant:1}Commanded leadership over (10000-10004) warriors under Kaom
Passives in radius are Conquered by the Karui
Historic
]],[[
Elegant Hubris
Timeless Jewel
Limited to: 1 Historic
Radius: Large
Implicits: 0
{variant:1}Commissioned (2000-2080) coins to commemorate Caspiro
Passives in radius are Conquered by the Eternal Empire
Historic
]],
}
""",
        encoding="utf-8",
    )

    # 3 additions (global_id 0..2), 6 nodes (global_id 3..8)
    def _lp_entry(i: int, dn: str, lid: str, sd: list[str], stats: list[str], *, notable: bool = False) -> str:
        sd_s = ", ".join(f'[{k + 1}] = "{v}"' for k, v in enumerate(sd))
        ss_s = ", ".join(f'[{k + 1}] = "{v}"' for k, v in enumerate(stats))
        st_s = "\n".join(f'\t\t\t\t["{v}"] = {{\n\t\t\t\t\t["index"] = {k + 1},\n\t\t\t\t}},' for k, v in enumerate(stats))
        nt = '\t\t\t["not"] = true,\n\t\t\t["ks"] = false,\n' if notable else ""
        return (
            f'\t\t[{i}] = {{\n\t\t\t["dn"] = "{dn}",\n\t\t\t["id"] = "{lid}",\n{nt}'
            f'\t\t\t["sd"] = {{\n\t\t\t\t{sd_s},\n\t\t\t}},\n'
            f'\t\t\t["sortedStats"] = {{\n\t\t\t\t{ss_s},\n\t\t\t}},\n'
            f'\t\t\t["stats"] = {{\n{st_s}\n\t\t\t}},\n\t\t}},'
        )

    adds_s = "\n".join([
        _lp_entry(1, "Fire Damage", "vaal_small_fire_damage", ["(7-12)% increased Fire Damage"], ["fire_damage_+%"]),
        _lp_entry(2, "Add Double Damage", "karui_notable_add_double_damage", ["5% chance to deal Double Damage"], ["double_damage_chance_%"]),
        _lp_entry(3, "Add Strength", "karui_notable_add_strength", ["+20 to Strength"], ["base_strength"]),
    ])
    nodes_s = "\n".join([
        _lp_entry(1, "Ritual of Immolation", "vaal_notable_fire_damage_1", ["(25-35)% increased Fire Damage", "Damage Penetrates (2-4)% Fire Resistance"], ["fire_damage_+%", "base_reduce_enemy_fire_resistance_%"], notable=True),
        _lp_entry(2, "Brutal Execution", "eternal_notable_crit_2", ["+40% to Critical Strike Multiplier"], ["base_critical_strike_multiplier_+"], notable=True),
        _lp_entry(3, "Flawless Execution", "eternal_notable_crit_1", ["80% increased Critical Strike Chance"], ["critical_strike_chance_+%"], notable=True),
        _lp_entry(4, "Discerning Taste", "eternal_notable_rarity_1", ["12% increased Mana Reservation Efficiency of Skills"], ["base_mana_reservation_efficiency_+%"], notable=True),
        _lp_entry(5, "Rural Life", "eternal_notable_shock_2", ["80% chance to Avoid being Shocked"], ["base_avoid_shock_%"], notable=True),
        _lp_entry(6, "Secret Tunnels", "eternal_notable_dodge_1", ["20% chance to Avoid Elemental Ailments"], ["avoid_all_elemental_status_%"], notable=True),
    ])
    (gd / "Data" / "TimelessJewelData" / "LegionPassives.lua").write_text(
        f'return {{\n\t["additions"] = {{\n{adds_s}\n\t}},\n\t["nodes"] = {{\n{nodes_s}\n\t}},\n}}\n',
        encoding="utf-8",
    )

    nim_lines = [
        'nodeIDList = { }', 'nodeIDList["size"] = 4', 'nodeIDList["sizeNotable"] = 3',
        *[f"nodeIDList[{n}] = {{ index = {i}, size = {sz} }}" for i, (n, sz) in enumerate(((101, 12), (102, 0), (103, 0), (201, 10)))],
        'nodeIDList["localIdToGlobalId"] = { }',
        *[f'nodeIDList["localIdToGlobalId"][{jt}][{k}] = {g}' for jt, mp in ((1, (0, 3)), (2, (1, 2)), (5, (4, 5, 6, 7, 8))) for k, g in enumerate(mp)],
        "return nodeIDList",
    ]
    (gd / "Data" / "TimelessJewelData" / "NodeIndexMapping.lua").write_text("\n".join(nim_lines) + "\n", encoding="utf-8")

    eh_bytes = bytes([0, 2, 1, 0, 1, 0, 3, 1, 4, 1, 2, 4, 0, 0, 1])
    (gd / "Data" / "TimelessJewelData" / "ElegantHubris.bin").write_bytes(eh_bytes)
    (gd / "Data" / "TimelessJewelData" / "ElegantHubris.zip").write_bytes(zlib.compress(eh_bytes))

    # LethalPride.bin (3 notables x 5 seeds; local 0=double_damage, 1=add_strength)
    lp_bytes = bytes([
        0, 1, 0, 1, 1,  # node 101
        0, 1, 1, 1, 1,  # node 102
        1, 1, 0, 0, 1,  # node 103
    ])
    (gd / "Data" / "TimelessJewelData" / "LethalPride.bin").write_bytes(lp_bytes)

    # GloriousVanity.bin: size header = 4 nodes x 5 seeds = 20 bytes, then data
    # Node 101: seed 100 -> len 3 [local=1 (ritual), r1=35, r2=4]; seed 101 -> len 3 [1, 25, 2];
    #           seed 102 -> len 6 [0, 0, 0, 10, 12, 8] (3 additions of fire_damage); seeds 103..104 -> len 0
    # Node 201 (small): all 5 seeds -> len 2 [local=0 (fire_damage), r1=10]
    gv_header = bytes([
        3, 3, 6, 0, 0,  # node 101
        0, 0, 0, 0, 0,  # node 102
        0, 0, 0, 0, 0,  # node 103
        2, 2, 2, 2, 2,  # node 201
    ])
    gv_data = bytes([
        1, 35, 4,
        1, 25, 2,
        0, 0, 0, 10, 12, 8,
        0, 10, 0, 10, 0, 10, 0, 10, 0, 10,
    ])
    (gd / "Data" / "TimelessJewelData" / "GloriousVanity.bin").write_bytes(gv_header + gv_data)

    # ZH dictionaries
    (root / "Data" / "poe1" / "zh-rCN" / "Z-Timeless_Jewel.json").write_text(
        json.dumps({"entries": {
            "Brutal Execution": "残暴处决",
            "Flawless Execution": "完美处决",
            "Discerning Taste": "多滋多味",
            "Rural Life": "田园牧歌",
            "Secret Tunnels": "秘密隧道",
            "Add Double Damage": "增加双倍伤害",
        }}, ensure_ascii=False),
        encoding="utf-8",
    )
    (root / "Data" / "poe1" / "zh-rCN" / "tree_sd.json").write_text(
        json.dumps({"entries": {
            "+40% to Critical Strike Multiplier": "+40% 暴击伤害加成",
            "12% increased Mana Reservation Efficiency of Skills": "技能的魔力保留效能提高 12%",
            "80% chance to Avoid being Shocked": "80% 几率避免被感电",
            "20% chance to Avoid Elemental Ailments": "20% 几率避免元素异常状态",
            "5% chance to deal Double Damage": "有 5% 的几率造成双倍伤害",
        }}, ensure_ascii=False),
        encoding="utf-8",
    )
    (root / "Data" / "poe1" / "zh-rTW" / "legion.json").write_text(
        json.dumps({"entries": {
            "Brutal Execution": "殘暴行動",
            "Discerning Taste": "鑑賞之味",
            "Rural Life": "鄉村生活",
            "Secret Tunnels": "秘密通道",
            "Add Double Damage": "附加兩倍傷害",
        }}, ensure_ascii=False),
        encoding="utf-8",
    )
    return gd


def _synthetic_tree_nodes() -> dict[str, dict[str, Any]]:
    return {
        "61834": {"id": 61834, "name": "Jewel Socket", "type": "Socket", "x": 0.0, "y": 0.0},
        "101": {"id": 101, "name": "Alpha Notable", "nameZh": "阿尔法大点", "type": "Notable", "x": 400.0, "y": 0.0},
        "102": {"id": 102, "name": "Beta Notable", "nameZh": "贝塔大点", "type": "Notable", "x": -400.0, "y": 0.0},
        "103": {"id": 103, "name": "Gamma Notable", "nameZh": "伽马大点", "type": "Notable", "x": 0.0, "y": 900.0},
        "201": {"id": 201, "name": "Strength", "type": "Normal", "x": 200.0, "y": 200.0},
        "999": {"id": 999, "name": "Far Notable", "type": "Notable", "x": 5000.0, "y": 5000.0},
    }


# ---------------------------------------------------------------------------
# P0 Tests: memory guardrail, 8-worker cap, workload scaling, determinism
# ---------------------------------------------------------------------------


def test_memory_worker_limit_buckets_and_fallback() -> None:
    assert resources.memory_worker_limit(int(1.5 * _GB)) == (1, 1.5)
    assert resources.memory_worker_limit(int(3.5 * _GB)) == (1, 3.5)
    assert resources.memory_worker_limit(int(4.0 * _GB)) == (2, 4.0)
    assert resources.memory_worker_limit(int(6.0 * _GB)) == (3, 6.0)
    assert resources.memory_worker_limit(int(8.0 * _GB)) == (4, 8.0)
    assert resources.memory_worker_limit(int(12.0 * _GB)) == (6, 12.0)
    assert resources.memory_worker_limit(int(16.0 * _GB)) == (8, 16.0)
    assert resources.memory_worker_limit(int(48.0 * _GB)) == (8, 48.0)
    assert resources.memory_worker_limit(None) == (resources.FALLBACK_MEM_WORKERS, None)


def test_linux_and_darwin_memory_parsers() -> None:
    linux_txt = "MemTotal:       16384000 kB\nMemFree:         1024000 kB\nMemAvailable:    6291456 kB\n"
    assert resources._parse_linux_meminfo(linux_txt) == 6291456 * 1024
    linux_old = "MemFree:         2097152 kB\nBuffers:         1048576 kB\nCached:          1048576 kB\n"
    assert resources._parse_linux_meminfo(linux_old) == 4194304 * 1024

    mac_txt = (
        "Mach Virtual Memory Statistics: (page size of 16384 bytes)\n"
        "Pages free:                              100000.\n"
        "Pages active:                            200000.\n"
        "Pages inactive:                          150000.\n"
        "Pages speculative:                        10000.\n"
        "Pages purgeable:                          40000.\n"
    )
    assert resources._parse_darwin_vm_stat(mac_txt) == 300000 * 16384


def test_resolve_worker_budget_caps_and_warnings() -> None:
    # 16GB machine playing PoE: 6 GB avail, 16 cores, 590 samples -> capped by memory at 3
    b_mem = resources.resolve_worker_budget(None, 590, avail_bytes=int(6.0 * _GB), cpu_count=16)
    assert b_mem["workers"] == 3 and b_mem["limitReason"] == "memory" and b_mem["availableMemoryGb"] == 6.0
    assert b_mem["warnings"] == []

    # 32GB+ machine: 24 GB avail, 24 cores, 590 samples -> hard cap 8
    b_cap = resources.resolve_worker_budget(None, 590, avail_bytes=int(24.0 * _GB), cpu_count=24)
    assert b_cap["workers"] == 8 and b_cap["limitReason"] == "cap" and b_cap["maxWorkers"] == 8

    # Tiny workload (12 groups) does not spawn extra workers even with 32 GB RAM
    b_work = resources.resolve_worker_budget(None, 12, avail_bytes=int(24.0 * _GB), cpu_count=24)
    assert b_work["workers"] == 1 and b_work["limitReason"] == "workload"

    # Explicit --workers 16 clamped to 8 with high-memory warning
    b_clamp = resources.resolve_worker_budget(16, 590, avail_bytes=int(24.0 * _GB), cpu_count=24)
    assert b_clamp["workers"] == 8 and b_clamp["limitReason"] == "explicit_clamped"
    assert any("clamped to 8" in w for w in b_clamp["warnings"])

    # Explicit --workers 6 on 6 GB avail RAM warns about exceeding memory budget (3)
    b_warn = resources.resolve_worker_budget(6, 590, avail_bytes=int(6.0 * _GB), cpu_count=24)
    assert b_warn["workers"] == 6 and b_warn["limitReason"] == "explicit"
    assert any("memory budget" in w for w in b_warn["warnings"])


def test_additive_parallel_determinism_under_thread_jitter(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    gd = _build_synthetic_game_dir(tmp_path)
    rng = random.Random(7)
    seeds = list(range(2000, 16000, 20))  # 700 seeds
    sigs = {s: bytes([rng.randrange(12), rng.randrange(12), rng.randrange(8)]) for s in seeds}
    by_sig: dict[str, list[int]] = {}
    for s, b in sigs.items():
        by_sig.setdefault(b.hex(), []).append(s)

    def val(seed: int) -> float:
        a, b, c = sigs[seed]
        return 10000.0 * (1.0 + a * 0.03) * (1.0 + b * 0.025) * (1.0 + c * 0.015)

    class _JitterEngine:
        game_dir = gd

        def __init__(self, code: str, tpl: str, slot: str, clear: Any = (), **_kw: Any) -> None:
            self.code, self.template, self.slot, self.clear = code, tpl, slot, list(clear)
            self.worker = self
            self.caps = {"timelessPrng": True}

        def ensure_loaded(self) -> None:
            pass

        def reset(self) -> None:
            pass

        def stop(self) -> None:
            pass

        def read(self) -> dict[str, Any]:
            return {"CombinedDPS": 10000.0, "TotalEHP": 50000.0, "Life": 4000.0}

        def stats(self, seed: int) -> dict[str, Any]:
            time.sleep(((seed // 20) % 5) * 0.0005)
            return {"CombinedDPS": val(seed), "TotalEHP": 50000.0, "Life": 4000.0}

        def call(self, method: str, params: dict[str, Any], timeout: float = 60.0) -> dict[str, Any]:
            if method == "get_tree_state":
                return {
                    "allocatedNodes": [61834, 101, 102, 103],
                    "sockets": [{"nodeId": 61834}],
                    "overrides": {str(n): {"why": "conquered"} for n in (101, 102, 103)},
                }
            if method == "timeless_prng_group_hashes":
                return {
                    "supported": True, "jewelType": 5, "additive": True, "nodes": [101, 102, 103],
                    "seedCount": len(seeds), "groups": [{"sig": k, "seeds": v} for k, v in by_sig.items()],
                }
            if method == "tj_open":
                return {"socketIds": [61834], "socket": {"options": [{"label": "Scion"}]}, "jewel": {"options": []}}
            return {}

        def get_cached_tree_data(self, _tv: Any = None) -> dict[str, Any]:
            return {"nodes": _synthetic_tree_nodes()}

    # Override jewel.lua seed range to match 700 seeds
    jl = gd / "Data" / "Uniques" / "jewel.lua"
    jl.write_text(jl.read_text(encoding="utf-8").replace("(2000-2080)", "(2000-15980)"), encoding="utf-8")
    monkeypatch.setattr(timeless, "Engine", _JitterEngine)

    r1 = timeless.search("CODE", "", 61834, "Elegant Hubris", conqueror="Caspiro", top=10, workers=1, pob_dir=gd)
    r4 = timeless.search("CODE", "", 61834, "Elegant Hubris", conqueror="Caspiro", top=10, workers=4, pob_dir=gd)
    assert r1["workers"] == 1 and r4["workers"] == 4
    assert r1["calculated"] == r4["calculated"]
    assert r1["outcomes"] == r4["outcomes"]
    assert r1["estimate"] == r4["estimate"]


# ---------------------------------------------------------------------------
# P1 Tests: notable parser, pure-LUT scanning, PRNG fallback, Stage 2 & Trade
# ---------------------------------------------------------------------------


def test_parse_notable_specs_all_formats_and_errors(tmp_path: Path) -> None:
    gd = _build_synthetic_game_dir(tmp_path)

    # 1. PoB searchList 4-tuple (multiline + semicolon + required)
    specs, _ = notable_catalog.parse_notable_specs(
        [
            "eternal_notable_crit_2, 10, 0, 0\neternal_notable_rarity_1, 5, 0, required",
            "eternal_notable_shock_2, 3, 0, 0; eternal_notable_dodge_1, 1, 0, 0",
        ],
        "Elegant Hubris",
        gd,
    )
    by_id = {s.id: s for s in specs}
    assert by_id["eternal_notable_crit_2"].primary_weight == 10.0 and not by_id["eternal_notable_crit_2"].required
    assert by_id["eternal_notable_rarity_1"].required and by_id["eternal_notable_rarity_1"].min_count == 1
    assert by_id["eternal_notable_rarity_1"].min_weight == 0.0
    zero_req, _ = notable_catalog.parse_notable_specs(["eternal_notable_crit_2, 0, 0, required"], "Elegant Hubris", gd)
    assert zero_req[0].primary_weight == 0.0 and zero_req[0].min_weight == 0.0 and zero_req[0].min_count == 1
    assert by_id["eternal_notable_shock_2"].primary_weight == 3.0
    assert by_id["eternal_notable_dodge_1"].primary_weight == 1.0

    # 2. Shorthand, @file, English name/stat, Simplified & Traditional Chinese
    spec_file = tmp_path / "list.txt"
    spec_file.write_text("残暴处决:10:min=2\n鑑賞之味=5\n避免被感电:3\nAvoid Elemental Ailments>=1\n", encoding="utf-8")
    specs_zh, _ = notable_catalog.parse_notable_specs([f"@{spec_file}"], "Elegant Hubris", gd)
    by_id_zh = {s.id: s for s in specs_zh}
    assert set(by_id_zh) == {
        "eternal_notable_crit_2",
        "eternal_notable_rarity_1",
        "eternal_notable_shock_2",
        "eternal_notable_dodge_1",
    }
    assert by_id_zh["eternal_notable_crit_2"].min_count == 2 and by_id_zh["eternal_notable_crit_2"].primary_weight == 10.0
    assert by_id_zh["eternal_notable_dodge_1"].min_count == 1

    # 3. Ambiguous substring raises ValueError listing candidate IDs
    with pytest.raises(ValueError, match="Ambiguous notable"):
        notable_catalog.parse_notable_specs(["Execution"], "Elegant Hubris", gd)

    # 4. 0-hit query raises ValueError with examples
    with pytest.raises(ValueError, match="No Elegant Hubris notable matched"):
        notable_catalog.parse_notable_specs(["nonexistent_xyz_mod"], "Elegant Hubris", gd)


def test_flat_and_gv_lut_scan_scoring_scope_and_constraints(tmp_path: Path) -> None:
    gd = _build_synthetic_game_dir(tmp_path)
    tree = _synthetic_tree_nodes()
    eh_seeds = list(range(2000, 2081, 20))

    # Scope = radius: seed 2000 gets 10+10+5=25, seed 2060 gets 10+1+10=21, seed 2040 gets 10, seed 2020 gets 5+3+1=9
    res_rad = notable_scan.scan_notables_for_socket(
        jewel_name="Elegant Hubris",
        seeds=eh_seeds,
        socket=61834,
        raw_notables=[
            "eternal_notable_crit_2, 10, 0, 0",
            "eternal_notable_rarity_1, 5, 0, 0",
            "eternal_notable_shock_2, 3, 0, 0",
            "eternal_notable_dodge_1, 1, 0, 0",
        ],
        game_dir=gd,
        tree_nodes=tree,
        allocated_set={61834, 101, 102},
        notable_scope="radius",
        top_k=10,
    )
    assert res_rad["method"] == "python_flat_lut"
    assert res_rad["scopeUsed"] == "radius"
    assert [(c["seed"], c["lutScore"]) for c in res_rad["candidates"]] == [
        (2000, 25.0), (2060, 21.0), (2040, 10.0), (2020, 9.0),
    ]
    assert res_rad["candidates"][0]["allocatedHitCount"] == 2  # 101 & 102 allocated, 103 unallocated

    # Scope = allocated (auto when 101,102 allocated): seed 2000 gets 20, seed 2060 gets 11, seed 2020 gets 8
    res_alloc = notable_scan.scan_notables_for_socket(
        jewel_name="Elegant Hubris",
        seeds=eh_seeds,
        socket=61834,
        raw_notables=["残暴处决:10", "多滋多味:5", "田园牧歌:3", "秘密隧道:1"],
        game_dir=gd,
        tree_nodes=tree,
        allocated_set={61834, 101, 102},
        notable_scope="auto",
        top_k=10,
    )
    assert res_alloc["scopeUsed"] == "allocated"
    assert [(c["seed"], c["lutScore"]) for c in res_alloc["candidates"]] == [
        (2000, 20.0), (2060, 11.0), (2020, 8.0),
    ]

    # minCount constraint: require >= 2 Brutal Execution in radius -> only seeds 2000 & 2060 survive
    res_min = notable_scan.scan_notables_for_socket(
        jewel_name="Elegant Hubris",
        seeds=eh_seeds,
        socket=61834,
        raw_notables=["eternal_notable_crit_2:10:min=2"],
        game_dir=gd,
        tree_nodes=tree,
        allocated_set={61834, 101, 102},
        notable_scope="radius",
        top_k=10,
    )
    assert [c["seed"] for c in res_min["candidates"]] == [2000, 2060]

    # Lethal Pride total_strength (small attr +2 Str, notable +20 Str)
    res_lp = notable_scan.scan_notables_for_socket(
        jewel_name="Lethal Pride",
        seeds=list(range(10000, 10005)),
        socket=61834,
        raw_notables=["total_strength, 1, 0, 0", "5% chance to deal Double Damage:100"],
        game_dir=gd,
        tree_nodes=tree,
        allocated_set={61834, 101, 102, 201},
        notable_scope="allocated",
        top_k=5,
    )
    # Seed 10000: 101=DD(100), 102=DD(100), 201=small_attr(2) -> 202
    assert res_lp["candidates"][0]["seed"] == 10000 and res_lp["candidates"][0]["lutScore"] == 202.0

    # Glorious Vanity variable-length LUT: 2-stat replacement + 3-addition node + small passive
    res_gv = notable_scan.scan_notables_for_socket(
        jewel_name="Glorious Vanity",
        seeds=list(range(100, 105)),
        socket=61834,
        raw_notables=["vaal_notable_fire_damage_1, 1, 10, 0", "vaal_small_fire_damage, 1, 0, 0"],
        game_dir=gd,
        tree_nodes=tree,
        allocated_set={61834, 101, 201},
        notable_scope="allocated",
        top_k=5,
    )
    assert res_gv["method"] == "python_gv_lut"
    # Seed 100: Ritual(35*1 + 4*10 = 75) + small 201(10) = 85; Seed 101: 25+20+10=55; Seed 102: (10+12+8)+10=40
    assert [(c["seed"], c["lutScore"]) for c in res_gv["candidates"][:3]] == [
        (100, 85.0), (101, 55.0), (102, 40.0),
    ]
    assert res_gv["candidates"][0]["notableHits"][0]["rolls"] == [35, 4]

    # Zero-weight required filter (`id, 0, 0, required`) must match in both flat LUT and GV LUT
    res_eh_zr = notable_scan.scan_notables_for_socket(
        jewel_name="Elegant Hubris", seeds=eh_seeds, socket=61834,
        raw_notables=["eternal_notable_crit_2, 0, 0, required"],
        game_dir=gd, tree_nodes=tree, allocated_set={61834, 101, 102}, notable_scope="radius", top_k=10,
    )
    assert [c["seed"] for c in res_eh_zr["candidates"]] == [2000, 2060, 2040]
    assert all(c["lutScore"] == 0.0 and c["hitCount"] >= 1 for c in res_eh_zr["candidates"])

    res_gv_zr = notable_scan.scan_notables_for_socket(
        jewel_name="Glorious Vanity", seeds=list(range(100, 105)), socket=61834,
        raw_notables=["vaal_notable_fire_damage_1, 0, 0, required"],
        game_dir=gd, tree_nodes=tree, allocated_set={61834, 101, 201}, notable_scope="allocated", top_k=5,
    )
    assert [c["seed"] for c in res_gv_zr["candidates"]] == [100, 101]
    assert all(c["lutScore"] == 0.0 and c["hitCount"] == 1 for c in res_gv_zr["candidates"])


def test_slim_prng_fallback_and_trade_integration(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    gd = _build_synthetic_game_dir(tmp_path)
    # Delete .bin/.zip to simulate slim bootstrap install
    for f in (gd / "Data" / "TimelessJewelData").glob("ElegantHubris.*"):
        f.unlink()

    rpc_calls: list[str] = []

    class _SlimNotableEngine:
        game_dir = gd

        def __init__(self, code: str, tpl: str, slot: str, clear: Any = (), **_kw: Any) -> None:
            self.code, self.template, self.slot, self.clear = code, tpl, slot, list(clear)
            self.worker = self
            self.caps = {"timelessPrng": True}

        def ensure_loaded(self) -> None:
            pass

        def reset(self) -> None:
            pass

        def stop(self) -> None:
            pass

        def read(self) -> dict[str, Any]:
            return {"CombinedDPS": 100000.0, "TotalEHP": 50000.0, "Life": 4500.0}

        def stats(self, seed: int) -> dict[str, Any]:
            return {"CombinedDPS": 100000.0 + (seed - 2000) * 100.0, "TotalEHP": 55000.0, "Life": 4500.0}

        def call(self, method: str, params: dict[str, Any], timeout: float = 60.0) -> dict[str, Any]:
            rpc_calls.append(method)
            if method == "get_tree_state":
                return {"allocatedNodes": [61834, 101, 102], "sockets": [{"nodeId": 61834}], "overrides": {}}
            if method == "tj_open":
                return {"socketIds": [61834], "socket": {"options": [{"label": "Scion"}]}, "jewel": {"options": []}}
            if method == "timeless_prng_notable_scan":
                return {
                    "supported": True,
                    "seedCount": 5,
                    "matchedSeeds": 2,
                    "candidates": [
                        {
                            "seed": 2060, "score": 20.0, "hitCount": 2,
                            "hits": [
                                {"nodeId": 101, "id": "eternal_notable_crit_2", "weight": 10.0},
                                {"nodeId": 103, "id": "eternal_notable_crit_2", "weight": 10.0},
                            ],
                        },
                        {
                            "seed": 2000, "score": 20.0, "hitCount": 2,
                            "hits": [
                                {"nodeId": 101, "id": "eternal_notable_crit_2", "weight": 10.0},
                                {"nodeId": 102, "id": "eternal_notable_crit_2", "weight": 10.0},
                            ],
                        },
                    ],
                }
            return {}

        def get_cached_tree_data(self, _tv: Any = None) -> dict[str, Any]:
            return {"nodes": _synthetic_tree_nodes()}

    monkeypatch.setattr(timeless, "Engine", _SlimNotableEngine)

    # Stage 1 (PRNG RPC fallback) + Stage 2 (PoB exact DPS breaks tie on lutScore=20 -> seed 2060 wins!)
    res = timeless.search(
        "CODE", "", 61834, "Elegant Hubris", conqueror="Caspiro",
        notables=["eternal_notable_crit_2, 10, 0, 0"], notable_scope="radius", top=5, pob_dir=gd,
    )
    assert "timeless_prng_notable_scan" in rpc_calls
    assert res["notableScan"]["method"] == "lua_prng_scan"
    assert res["calculated"] == 2
    assert res["outcomes"][0]["seeds"] == [2060]
    assert res["outcomes"][0]["lutScore"] == 20.0
    md = _format_search_markdown(res, "CombinedDPS", 5)
    assert "LUT Score" in md and "Matched Notables" in md

    # Stage 3: seamless --trade sharding & live execution with fake TradeClient
    plan = build_timeless_trade_plan(res, league="Mirage", realm="global", status="securable")

    class _FakeTrade:
        def static(self) -> list[dict[str, Any]]:
            return []

        def search(self, _league: str, _payload: dict[str, Any]) -> dict[str, Any]:
            return {"id": "Q1", "total": 1, "result": ["L1"]}

        def search_url(self, league: str, qid: str) -> str:
            return f"https://www.pathofexile.com/trade/search/{league}/{qid}"

        def fetch_many(self, _ids: list[str], _qid: str, limit: int = 10) -> list[dict[str, Any]]:
            return [{
                "id": "L1",
                "listing": {
                    "price": {"amount": 2, "currency": "divine", "type": "~price"},
                    "account": {"name": "SellerA"},
                    "indexed": "2026-11-30T00:00:00Z",
                },
                "item": {
                    "explicitMods": ["Commissioned 2060 coins to commemorate Caspiro"],
                },
            }]

        def close(self) -> None:
            pass

    trade_res = execute_timeless_trade_plan(plan, client=_FakeTrade(), rates={"divine": 150.0, "chaos": 1.0})
    assert trade_res["matchedCount"] == 1
    m0 = trade_res["matches"][0]
    assert m0["seed"] == 2060 and m0["lutScore"] == 20.0 and m0["deltaDps"] == 6000.0
    assert m0["keyNotables"]
    trade_md = format_timeless_trade_markdown(trade_res, stat="CombinedDPS")
    assert "LUT Score" in trade_md and "2060" in trade_md

    # --lut-only skips PoB calc completely (R5: no fabricated DPS/EHP)
    res_lut_only = timeless.search(
        "CODE", "", 61834, "Elegant Hubris", conqueror="Caspiro",
        notables=["eternal_notable_crit_2, 10, 0, 0"], notable_scope="radius", lut_only=True, pob_dir=gd,
    )
    assert res_lut_only["calculated"] == 0 and res_lut_only["outcomes"][0]["stats"] == {}
    assert "LUT-only mode" in _format_search_markdown(res_lut_only, "CombinedDPS", 5)


def test_cli_notable_option_guards_and_docs_fix(monkeypatch: pytest.MonkeyPatch) -> None:
    from pob_cli import cli_timeless

    runner = CliRunner()
    for opt in (["--lut-only"], ["--lut-candidates", "20"], ["--notable-scope", "radius"]):
        assert runner.invoke(main, ["timeless", "search", "--jewel", "Elegant Hubris", "--socket", "61834", *opt]).exit_code == 2

    errs: list[str] = []
    monkeypatch.setattr(cli_timeless, "_daemon_call", lambda *_a, **_k: {"code": "C", "xml": "", "pobDir": None})
    monkeypatch.setattr(cli_timeless, "_echo_stderr_utf8", errs.append)

    def _fake_w16(*_a: Any, **kw: Any) -> dict[str, Any]:
        b = resources.resolve_worker_budget(kw.get("workers"), 100, avail_bytes=24 * _GB, cpu_count=24)
        for w in b["warnings"]:
            if kw.get("progress"):
                kw["progress"](f"Warning: {w}")
        return {"jewel": "Lethal Pride", "conqueror": "Kaom", "socket": 61834, "stat": "CombinedDPS", "seedCount": 100, "groupCount": 100, "calculated": 100, "workers": b["workers"], "workerBudget": b, "baseline": {"CombinedDPS": 100, "TotalEHP": 100, "Life": 100}, "outcomes": [], "selfCheck": {"checked": 0, "mismatches": []}, "seconds": 0.1, "removed": []}

    monkeypatch.setattr(cli_timeless, "search", _fake_w16)
    assert runner.invoke(main, ["timeless", "search", "--jewel", "Lethal Pride", "--socket", "61834", "--workers", "16"]).exit_code == 0
    assert sum("--workers 16 exceeds safe ceiling" in s for s in errs) == 1
    errs.clear()
    assert runner.invoke(main, ["timeless", "search", "--jewel", "Lethal Pride", "--socket", "61834", "--workers", "16", "--json"]).exit_code == 0
    assert sum("--workers 16 exceeds safe ceiling" in s for s in errs) == 1

    mres = {"jewel": "Elegant Hubris", "conqueror": "Caspiro", "sockets": [61834, 26725], "stat": "CombinedDPS", "workers": 2, "seconds": 0.5, "calculatedTotal": 2, "baseline": {"CombinedDPS": 1000, "TotalEHP": 5000}, "notableScan": {"targets": [], "lutOnly": False}, "topSeeds": [{"socket": 61834, "seeds": [18140], "lutScore": 50.0, "stats": {"CombinedDPS": 1300, "TotalEHP": 5100, "Armour": 9000}, "notableHits": [{"nodeId": 101, "treeNodeName": "Alpha", "allocated": True, "id": "eternal_notable_crit_2", "name": "Brutal Execution"}]}], "socketResults": []}
    for st, hdr in (("CombinedDPS", "| # | Socket | Seed | LUT Score |"), ("Armour", "| # | Socket | Seed | LUT Score | Armour |")):
        norm = " ".join(_format_search_markdown(mres, st, 5).split())
        assert hdr in norm and "Matched Notables" in norm and "Brutal Execution @ Alpha" in norm

    ref_doc = (CHECKOUT_ROOT / "skills" / "pob" / "references" / "timeless.md").read_text(encoding="utf-8")
    assert "filter specific notable mod lines" not in ref_doc and "--notable" in ref_doc and "--mod" in ref_doc


# ---------------------------------------------------------------------------
# Real-Engine Regression Tests (skip automatically when no local engine exists)
# ---------------------------------------------------------------------------


def _make_socket_61834_build_code(engine_root: Path) -> tuple[str, str]:
    """Build a minimal real PoE1 Witch tree with Arc skill, socket 61834, and surrounding notables allocated."""
    from pob_cli.bridge_client import BridgeWorker
    from pob_cli.mutators import add_skill_group

    w = BridgeWorker("timeless_real_test", pob_dir=engine_root)
    w.start()
    try:
        w.call("new_build", {"className": "Witch", "ascendClassName": "Elementalist", "level": 90}, timeout=60)
        add_skill_group(w, label="Main", gems=["Arc:20:20", "Spell Echo:20:0", "Increased Critical Strikes:20:0"], make_main=True)
        tree_data = w.get_cached_tree_data()
        nodes = tree_data.get("nodes") or {}
        sock = nodes.get("61834") or nodes.get(61834)
        assert isinstance(sock, dict)
        w.call("tree_click", {"id": 61834}, timeout=60)
        sx, sy = float(sock["x"]), float(sock["y"])
        in_rad = sorted(
            int(n["id"])
            for n in nodes.values()
            if isinstance(n, dict)
            and n.get("type") == "Notable"
            and not n.get("asc")
            and not n.get("proxy")
            and isinstance(n.get("x"), (int, float))
            and ((float(n["x"]) - sx) ** 2 + (float(n["y"]) - sy) ** 2) ** 0.5 <= 1800.0
        )
        for nid in in_rad[:5]:
            try:
                w.call("tree_click", {"id": nid}, timeout=30)
            except Exception:
                pass
        exp = w.call("export_code", {"include_xml": True}, timeout=60)
        return str(exp["code"]), str(exp.get("xml") or "")
    finally:
        w.stop()


@pytest.mark.skipif(find_runnable_engine() is None, reason="No runnable PoE1 engine available")
def test_real_engine_p1_notable_lut_speed_and_prng_parity() -> None:
    engine_root = find_runnable_engine()
    assert engine_root is not None
    code, xml = _make_socket_61834_build_code(engine_root)
    game_dir = engine_root / "PoE1"

    notables_pob = [
        "eternal_notable_crit_2, 10, 0, 0",
        "eternal_notable_rarity_1, 5, 0, 0",
        "eternal_notable_shock_2, 3, 0, 0",
        "eternal_notable_dodge_1, 1, 0, 0",
    ]
    notables_zh = ["残暴处决:10", "魔力保留效能:5", "避免感电:3", "避免元素异常:1"]

    # Stage 1 + Stage 2 on Elegant Hubris socket 61834 Caspiro
    res_pob = timeless.search(
        code, xml, 61834, "Elegant Hubris", conqueror="Caspiro",
        notables=notables_pob, notable_scope="radius", lut_candidates=10, top=5, pob_dir=engine_root,
    )
    assert res_pob["notableScan"]["lutSeconds"] < 0.2
    assert res_pob["calculated"] == 10
    assert len(res_pob["outcomes"]) == 5
    assert res_pob["outcomes"][0]["lutScore"] > 0
    assert res_pob["outcomes"][0]["notableHits"]

    # Chinese query produces identical top seeds and LUT scores
    res_zh = timeless.search(
        code, xml, 61834, "优雅的狂妄", conqueror="Caspiro",
        notables=notables_zh, notable_scope="radius", lut_only=True, top=5, pob_dir=engine_root,
    )
    assert [o["seeds"] for o in res_zh["outcomes"]] == [o["seeds"] for o in res_pob["outcomes"][:5]] or (
        res_zh["outcomes"][0]["lutScore"] == res_pob["outcomes"][0]["lutScore"]
    )
    assert res_zh["notableScan"]["lutSeconds"] < 0.2

    # Verify pure-Python flat LUT matches LuaJIT PRNG scanner seed-for-seed on real engine!
    from pob_cli.bridge_client import BridgeWorker

    w = BridgeWorker("timeless_prng_parity", pob_dir=engine_root)
    w.start(restore_code=code)
    try:
        st = w.call("get_tree_state", {}, timeout=60)
        tree_nodes = (w.get_cached_tree_data(st.get("treeVersion")) or {}).get("nodes") or {}
        alloc = {int(x) for x in (st.get("allocatedNodes") or [])}
        eh_seeds = list(timeless.load_jewels(game_dir)["Elegant Hubris"]["seeds"])
        specs, catalog = notable_catalog.parse_notable_specs(notables_pob, "Elegant Hubris", game_dir)
        scope = notable_scan.collect_socket_radius_nodes(
            61834, 5, tree_nodes=tree_nodes, allocated_set=alloc, granted_names=set(),
            conquered_ids=set(), tree_version=str(st.get("treeVersion") or ""), notable_scope="radius",
        )
        py_scan = notable_scan.scan_notables_for_socket(
            jewel_name="Elegant Hubris", seeds=eh_seeds, socket=61834, raw_notables=notables_pob,
            game_dir=game_dir, tree_nodes=tree_nodes, allocated_set=alloc, notable_scope="radius", top_k=10,
        )
        lua_scan = notable_scan._scan_via_prng_rpc(
            w, "Elegant Hubris", 5, eh_seeds, specs, catalog, scope, 10, "zh-CN"
        )
        assert lua_scan is not None
        assert lua_scan["matchedSeeds"] == py_scan["matchedSeeds"]
        assert [(c["seed"], c["lutScore"]) for c in lua_scan["candidates"]] == [
            (c["seed"], c["lutScore"]) for c in py_scan["candidates"]
        ]
        # Zero-weight required filter parity between Python flat LUT and LuaJIT PRNG
        zr_specs, _ = notable_catalog.parse_notable_specs(["eternal_notable_crit_2, 0, 0, required"], "Elegant Hubris", game_dir)
        py_zr = notable_scan.scan_notables_for_socket(
            jewel_name="Elegant Hubris", seeds=eh_seeds, socket=61834, raw_notables=["eternal_notable_crit_2, 0, 0, required"],
            game_dir=game_dir, tree_nodes=tree_nodes, allocated_set=alloc, notable_scope="radius", top_k=5,
        )
        lua_zr = notable_scan._scan_via_prng_rpc(w, "Elegant Hubris", 5, eh_seeds, zr_specs, catalog, scope, 5, "zh-CN")
        assert lua_zr is not None and py_zr["matchedSeeds"] > 0 and lua_zr["matchedSeeds"] == py_zr["matchedSeeds"]
        assert [c["seed"] for c in lua_zr["candidates"]] == [c["seed"] for c in py_zr["candidates"]]
    finally:
        w.stop()
