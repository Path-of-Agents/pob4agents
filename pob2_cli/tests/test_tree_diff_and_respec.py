# SPDX-License-Identifier: GPL-3.0-only
"""Offline tests for pure-local passive tree diff, WS1/WS2 allocMode diff, and goldRespecPrices estimation."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from pob2_cli.comparator import compare_builds, compute_tree_diff
from pob2_cli.formatters import format_compare_md, format_what_if_md
from pob2_cli.mutators import diff_against_source

_BEFORE_XML = """<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="Invoker" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="10" ascendClassId="2" nodes="100,101,102,200,201,301,401">
      <WeaponSet1 nodes="301"/>
      <WeaponSet2 nodes="401"/>
    </Spec>
  </Tree>
  <Items activeItemSet="1"><ItemSet id="1" useSecondWeaponSet="false"/></Items>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Ice Strike" level="20" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>
"""

_AFTER_XML = """<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="Invoker" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="10" ascendClassId="2" nodes="101,103,301,302,402">
      <WeaponSet1 nodes="101,302"/>
      <WeaponSet2 nodes="301,402"/>
    </Spec>
  </Tree>
  <Items activeItemSet="1"><ItemSet id="1" useSecondWeaponSet="false"/></Items>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true"><Gem nameSpec="Ice Strike" level="20" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>
"""


def _write_synthetic_tree_and_misc(
    root: Path,
    *,
    include_misc: bool = True,
    positional_misc: bool = False,
) -> Path:
    td = root / "PoE2" / "TreeData" / "0_5"
    td.mkdir(parents=True, exist_ok=True)
    # Place ["groups"] with nested ["nodes"] BEFORE top-level ["nodes"] to mirror real PoB2 tree.lua alphabetical order!
    (td / "tree.lua").write_text(
        """return {
    ["groups"] = {
        [2] = {
            ["nodes"] = {
                [1] = 49380,
            },
        },
    },
    ["nodes"] = {
        [100] = { ["name"] = "Monk Start", ["classesStart"] = { [1] = 10 } },
        [101] = { ["name"] = "Flow Like Water" },
        [102] = { ["name"] = "Old Travel Node" },
        [103] = { ["name"] = "New Notable" },
        [200] = { ["name"] = "Invoker Start", ["ascendancyName"] = "Invoker", ["isAscendancyStart"] = true },
        [201] = { ["name"] = "Lead Me Through Grace", ["ascendancyName"] = "Invoker" },
        [301] = { ["name"] = "WS1 Blade Node" },
        [302] = { ["name"] = "WS1 New Node" },
        [401] = { ["name"] = "WS2 Staff Node" },
        [402] = { ["name"] = "WS2 New Node" },
    },
}
""",
        encoding="utf-8",
    )
    if include_misc:
        data_dir = root / "PoE2" / "Data"
        data_dir.mkdir(parents=True, exist_ok=True)
        if positional_misc:
            (data_dir / "Misc.lua").write_text(
                "data.goldRespecPrices = { 15, 19, 24, 30, 40 }\n",
                encoding="utf-8",
            )
        else:
            (data_dir / "Misc.lua").write_text(
                """data.goldRespecPrices = {
    [80] = 5000,
    [90] = 8411,
}
""",
                encoding="utf-8",
            )
    return root


def test_compute_tree_diff_nodes_weapon_sets_and_gold_respec_cost(tmp_path: Path) -> None:
    eng = _write_synthetic_tree_and_misc(tmp_path / "eng_full", include_misc=True)
    td = compute_tree_diff(_BEFORE_XML, _AFTER_XML, engine_dir=eng)

    assert td["nodeCatalogAvailable"] is True
    assert [n["id"] for n in td["removedNodes"]] == [102, 201, 401]
    assert [n["displayName"] for n in td["removedNodes"]] == [
        "Old Travel Node",
        "Lead Me Through Grace",
        "WS2 Staff Node",
    ]
    assert [n["id"] for n in td["addedNodes"]] == [103, 302, 402]
    assert [n["displayName"] for n in td["addedNodes"]] == ["New Notable", "WS1 New Node", "WS2 New Node"]

    ws = td["weaponSets"]
    assert [n["id"] for n in ws["set1"]["removed"]] == [301]
    assert [n["id"] for n in ws["set1"]["added"]] == [101, 302]
    assert [n["id"] for n in ws["set2"]["removed"]] == [401]
    assert [n["id"] for n in ws["set2"]["added"]] == [301, 402]
    # Node 101 moved shared(0) -> WS1(1); Node 301 moved WS1(1) -> WS2(2)
    assert {(c["id"], c["beforeMode"], c["afterMode"]) for c in ws["allocModeChanges"]} == {
        (101, 0, 1),
        (301, 1, 2),
    }

    # Gold respec: 2 normal nodes (102, 401) x 1 + 1 ascendancy node (201) x 5 @ 8411 Gold/pt = 7 * 8411 = 58877
    rc = td["respecCost"]
    assert rc["available"] is True
    assert rc["level"] == 90
    assert rc["unitPrice"] == 8411
    assert rc["normalNodesRemoved"] == 2
    assert rc["ascendancyNodesRemoved"] == 1
    assert rc["normalGold"] == 2 * 8411
    assert rc["ascendancyGold"] == 5 * 8411
    assert rc["totalGold"] == 7 * 8411


def test_compute_tree_diff_reports_missing_gold_table_honestly(tmp_path: Path) -> None:
    eng_no_misc = _write_synthetic_tree_and_misc(tmp_path / "eng_no_misc", include_misc=False)
    td = compute_tree_diff(_BEFORE_XML, _AFTER_XML, engine_dir=eng_no_misc)

    assert td["nodeCatalogAvailable"] is True
    assert td["removedCount"] == 3
    rc = td["respecCost"]
    assert rc["available"] is False
    assert rc["totalGold"] is None
    assert rc["unitPrice"] is None
    assert rc["reason"] and "goldRespecPrices" in rc["reason"]

    md = format_what_if_md({"before": {}, "after": {}, "diff": {}, "treeDiff": td})
    assert "Passive Tree Diff" in md
    assert "Lead Me Through Grace (201) [Asc]" in md
    assert "unavailable" in md


def test_compare_and_diff_attach_tree_diff_and_render_markdown(tmp_path: Path) -> None:
    import threading

    eng = _write_synthetic_tree_and_misc(tmp_path / "eng_cmp", include_misc=True)

    class _FakeWorker:
        def __init__(self, pob_root: Path) -> None:
            self.pob_root = pob_root
            self.data_dir = None
            self.pob_version = "0.23.1"
            self.slot_name = "main"
            self.lock = threading.RLock()
            self.caps: dict[str, Any] = {}
            self._xml = _BEFORE_XML
            self._is_after = False

        def call(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
            if method == "save_xml":
                return {"xml": self._xml}
            if method == "export_code":
                return {"code": "FAKE_CODE"}
            if method == "import_code":
                code = str(params.get("code") or "")
                self._is_after = code != "FAKE_CODE"
                return {"ok": True}
            if method == "get_build_info":
                return {"className": "Monk", "ascendClassName": "Invoker", "level": 90, "treeVersion": "0_5"}
            if method == "get_stats":
                dps = 120000.0 if self._is_after else 100000.0
                return {"stats": {"CombinedDPS": dps, "TotalEHP": 50000.0, "Life": 2500.0, "Spirit": 100.0}}
            return {}

    worker = _FakeWorker(eng)
    cmp_res = compare_builds(worker, ref_xml_code=_AFTER_XML)
    assert cmp_res["treeDiff"]["respecCost"]["totalGold"] == 58877
    cmp_md = format_compare_md(cmp_res)
    assert "### Passive Tree Diff (main -> ref)" in cmp_md
    assert "58,877 Gold" in cmp_md
    assert "WS1 (set1):" in cmp_md

    diff_res = diff_against_source(worker, xml_code=_AFTER_XML)
    assert diff_res["treeDiff"]["respecCost"]["totalGold"] == 58877
    diff_md = format_what_if_md(diff_res)
    assert "### Passive Tree Diff (Before -> After)" in diff_md
    assert "58,877 Gold" in diff_md


def test_compute_tree_diff_supports_positional_gold_respec_array(tmp_path: Path) -> None:
    eng = _write_synthetic_tree_and_misc(tmp_path / "eng_pos", include_misc=True, positional_misc=True)
    td = compute_tree_diff(_BEFORE_XML, _AFTER_XML, engine_dir=eng, char_level=5)
    rc = td["respecCost"]
    assert rc["available"] is True
    assert rc["level"] == 5
    assert rc["unitPrice"] == 40
    # 2 normal x 1 + 1 ascendancy x 5 @ 40 = 280 Gold (classesStart=100 and isAscendancyStart=200 excluded)
    assert rc["totalGold"] == 280
