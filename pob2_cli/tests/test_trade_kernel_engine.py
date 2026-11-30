# SPDX-License-Identifier: GPL-3.0-only
"""Real-engine tests for the trade kernel RPCs behind `pob2 trade link` and `pob2 trade recommend`."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest

from pob2_cli import updater
from pob2_cli.bridge_client import BridgeWorker
from pob2_cli.importers.share_urls import load_build_into_worker
from pob2_cli.snapshot import stat_drift

_MONK_XML = """<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="Invoker" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="10" ascendClassId="1" nodes="50986"/>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Starter Staff
Wrapped Quarterstaff
Item Level: 70
Adds 25 to 45 Physical Damage
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1"/>
  </Skills>
  <Config activeConfigSet="1">
    <ConfigSet id="1"/>
  </Config>
</PathOfBuilding2>
"""


def _engine_env() -> tuple[Path | None, Path | None]:
    eng_raw = os.environ.get("POB2_ENGINE_DIR", "").strip() or os.environ.get("POB2_ROOT", "").strip()
    data_raw = os.environ.get("POB2_DATA_DIR", "").strip()
    eng = Path(eng_raw) if eng_raw else None
    data = Path(data_raw) if data_raw else None
    if eng is None or not updater.is_valid_engine_dir(eng, data_dir=data):
        return None, None
    return eng, data


def _weights(res: dict[str, Any]) -> list[float]:
    query = json.loads(res["queryJson"])
    group = query["query"]["stats"][0]
    assert group["type"] == "weight"
    return [float(f["value"]["weight"]) for f in group["filters"]]


def run_trade_kernel_checks(worker: Any) -> None:
    """Shared body so the checks can also be run by hand against a local engine."""
    load_build_into_worker(worker, xml_code=_MONK_XML, auto_fix=True)
    worker.call("add_group", {"label": "Strike", "gems": [{"nameSpec": "Ice Strike", "level": 18, "quality": 0}]})
    worker.call("add_group", {"label": "Second", "gems": [{"nameSpec": "Falling Thunder", "level": 18, "quality": 0}]})
    before = worker.call("get_stats", {})["stats"]

    # No group ticked "Include in Full DPS": every enabled group is counted, then the flags are restored.
    auto = worker.call("trade_generate_query", {"slotName": "Weapon 1"})
    assert not auto.get("error"), auto.get("error")
    assert len(_weights(auto)) >= 2
    assert auto.get("autoFullDps") is True
    assert auto["stat"] == "FullDPS"
    assert sorted(auto["fullDpsSkills"]) == ["Second", "Strike"]
    assert stat_drift(before, worker.call("get_stats", {})["stats"]) == []
    groups = worker.call("list_skills", {})["groups"]
    assert not any(g.get("includeInFullDPS") for g in groups)

    # A ticked group is the user's choice: no automatic Full DPS.
    worker.call("set_group", {"index": 1, "includeInFullDPS": True})
    ticked = worker.call("trade_generate_query", {"slotName": "Weapon 1"})
    assert not ticked.get("error"), ticked.get("error")
    assert len(_weights(ticked)) >= 2
    assert "autoFullDps" not in ticked

    with pytest.raises(Exception, match="no equipped item"):
        worker.call("trade_generate_query", {"slotName": "Ring 1"})


_SAME_STAFF = """Rarity: RARE
Starter Staff
Wrapped Quarterstaff
Item Level: 70
Implicits: 0
Adds 25 to 45 Physical Damage"""

_BETTER_STAFF = """Rarity: RARE
Better Staff
Wrapped Quarterstaff
Item Level: 80
Implicits: 0
Adds 60 to 95 Physical Damage
+30% to Fire Resistance"""

_HELMET = """Rarity: RARE
Not A Weapon
Rusted Greathelm
Item Level: 80
Implicits: 0
+50 to maximum Life"""


def run_trade_eval_checks(worker: Any) -> None:
    """`trade_eval_items`: PoB2 GetResultEvaluation swap, auto Full DPS restored, readable rejects."""
    load_build_into_worker(worker, xml_code=_MONK_XML, auto_fix=True)
    worker.call("add_group", {"label": "Strike", "gems": [{"nameSpec": "Ice Strike", "level": 18, "quality": 0}]})
    worker.call("add_group", {"label": "Second", "gems": [{"nameSpec": "Falling Thunder", "level": 18, "quality": 0}]})
    before = worker.call("get_stats", {})["stats"]
    res = worker.call(
        "trade_eval_items",
        {
            "slotName": "Weapon 1",
            "items": [
                {"id": "same", "itemText": _SAME_STAFF},
                {"id": "better", "itemText": _BETTER_STAFF},
                {"id": "helmet", "itemText": _HELMET},
            ],
        },
    )
    rows = {r["id"]: r for r in res["results"]}
    assert res.get("autoFullDps") is True
    assert rows["same"]["valid"] is True
    assert abs(rows["same"]["scoreDelta"]) < 1e-9
    assert rows["better"]["valid"] is True
    assert rows["better"]["scoreDelta"] > 0
    assert isinstance(rows["better"]["dpsPct"], (int, float)) and rows["better"]["dpsPct"] > 0
    assert rows["helmet"] == {"id": "helmet", "valid": False, "reason": "invalid_for_slot"}
    # The swap is a misc-calculator override and the Full DPS flags are put back: nothing leaks into the build.
    assert stat_drift(before, worker.call("get_stats", {})["stats"]) == []
    assert not any(g.get("includeInFullDPS") for g in worker.call("list_skills", {})["groups"])

    too_many = [{"id": str(i), "itemText": _SAME_STAFF} for i in range(51)]
    with pytest.raises(Exception, match="at most 50 items"):
        worker.call("trade_eval_items", {"slotName": "Weapon 1", "items": too_many})


def test_live_trade_eval_items_swaps_without_residue(tmp_path: Path) -> None:
    eng, data_dir = _engine_env()
    if eng is None:
        pytest.skip("Set POB2_ENGINE_DIR to run live PoB2 trade kernel tests.")
    worker = BridgeWorker(slot_name="test", pob_dir=eng, data_dir=data_dir, runtime_dir=tmp_path / "rt")
    try:
        worker.start()
        run_trade_eval_checks(worker)
    finally:
        worker.stop()


def test_live_trade_generate_query_weights_full_dps_and_restores(tmp_path: Path) -> None:
    eng, data_dir = _engine_env()
    if eng is None:
        pytest.skip("Set POB2_ENGINE_DIR to run live PoB2 trade kernel tests.")
    worker = BridgeWorker(slot_name="test", pob_dir=eng, data_dir=data_dir, runtime_dir=tmp_path / "rt")
    try:
        worker.start()
        run_trade_kernel_checks(worker)
    finally:
        worker.stop()
