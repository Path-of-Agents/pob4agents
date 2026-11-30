# SPDX-License-Identifier: GPL-3.0-only
"""Real-engine tests for the `trade_generate_query` RPC behind `pob2 trade link`."""

from __future__ import annotations

import json
import os
import sys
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
    assert auto.get("fullDpsSkills")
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


@pytest.mark.skipif(sys.platform != "win32", reason="Windows live PoB2 trade query generation")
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
