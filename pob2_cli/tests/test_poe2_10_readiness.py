# SPDX-License-Identifier: GPL-3.0-only
"""Regression tests for PoE2 1.0 readiness: dynamic TreeData classes, 32+ jewel slots, and 1_0+ tree versions."""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from pob2_cli.bridge_boot import validate_poe2_spec_class_ids
from pob2_cli.errors import CrossGameHallucinationError
from pob2_cli.game_profile import (
    discover_latest_tree_version,
    get_valid_poe2_class_ids,
    load_poe2_classes_from_tree,
)
from pob2_cli.guardrails import validate_build_xml
from pob2_cli.importers.wegame_convert import convert_wegame_bundle_to_pob2_xml
from pob2_cli.importers.wegame_tables import (
    get_passive_jewel_slots,
    get_quest_config_keys,
    resolve_class_spec,
)


def _write_synthetic_poe2_10_engine(root: Path) -> Path:
    tree_dir = root / "PoE2" / "TreeData" / "1_0"
    tree_dir.mkdir(parents=True, exist_ok=True)
    jewel_entries = ",\n".join(f"        [{i}] = {20000 + i}" for i in range(1, 33))
    tree_lua = f"""return {{
    ["classes"] = {{
        [1] = {{
            ["name"] = "Witch",
            ["integerId"] = 1,
            ["ascendancies"] = {{
                [1] = {{ ["id"] = "Witch1", ["name"] = "Infernalist", ["internalId"] = "Witch1" }},
            }},
        }},
        [2] = {{
            ["name"] = "Shadow",
            ["integerId"] = 4,
            ["ascendancies"] = {{
                [1] = {{ ["id"] = "Shadow1", ["name"] = "Assassin", ["internalId"] = "Shadow1" }},
            }},
        }},
        [3] = {{
            ["name"] = "Duelist",
            ["integerId"] = 5,
            ["ascendancies"] = {{
                [1] = {{ ["id"] = "Duelist1", ["name"] = "Gladiator", ["internalId"] = "Duelist1" }},
            }},
        }},
    }},
    ["groups"] = {{
        [2] = {{
            ["nodes"] = {{
                [1] = 49380,
            }},
        }},
    }},
    ["jewelSlots"] = {{
{jewel_entries}
    }},
    ["nodes"] = {{
        [20032] = {{ ["name"] = "Jewel Socket" }},
    }},
}}
"""
    (tree_dir / "tree.lua").write_text(tree_lua, encoding="utf-8")

    data_dir = root / "PoE2" / "Data"
    data_dir.mkdir(parents=True, exist_ok=True)
    quest_lua = """return {
    { ["Act"] = 1, ["Type"] = "Normal", ["Area"] = "Clearfell", ["useConfig"] = true, ["Stat"] = "+10% Cold Resistance" },
    { ["Act"] = 5, ["Type"] = "Normal", ["Area"] = "Oriath", ["useConfig"] = true, ["Stat"] = "+20 to Spirit" },
    { ["Act"] = 5, ["Type"] = "Cruel", ["Area"] = "Chamber", ["useConfig"] = true, ["Options"] = { "A", "B" } },
}
"""
    (data_dir / "QuestRewards.lua").write_text(quest_lua, encoding="utf-8")
    return root


def test_gates_allow_poe2_10_shadow_duelist_and_1_0_tree_while_blocking_poe1(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("POB2_ENGINE_DIR", raising=False)
    monkeypatch.delenv("POB2_ROOT", raising=False)
    monkeypatch.setenv("POB2_RUNTIME_DIR", str(tmp_path / "empty_rt"))

    for cls in ("Shadow", "Duelist"):
        # 1_0+ treeVersion under <PathOfBuilding2> MUST be allowed
        ok_xml = (
            f'<PathOfBuilding2><Build level="90" className="{cls}"/>'
            f'<Tree activeSpec="1"><Spec treeVersion="1_0" classId="4" nodes="100"/></Tree>'
            f"</PathOfBuilding2>"
        )
        validate_build_xml(ok_xml, expected_game="poe2")

        # 0_5 treeVersion without Shadow/Duelist in local TreeData MUST be blocked
        pre_10_xml = (
            f'<PathOfBuilding2><Build level="90" className="{cls}"/>'
            f'<Tree activeSpec="1"><Spec treeVersion="0_5" classId="4" nodes="100"/></Tree>'
            f"</PathOfBuilding2>"
        )
        with pytest.raises(CrossGameHallucinationError) as exc_pre10:
            validate_build_xml(pre_10_xml, expected_game="poe2")
        assert exc_pre10.value.rule_id == "XML_POE1_CLASS_IN_POB2"

        # PoE1 root tag MUST still be blocked in pob2
        poe1_root_xml = f'<PathOfBuilding><Build className="{cls}"/></PathOfBuilding>'
        with pytest.raises(CrossGameHallucinationError) as exc_root:
            validate_build_xml(poe1_root_xml, expected_game="poe2")
        assert exc_root.value.rule_id == "XML_POE1_ROOT_IN_POB2"

        # Expected PoE1 MUST block PoE2 1_0+ treeVersion
        poe1_with_1_0 = '<PathOfBuilding><Tree><Spec treeVersion="1_0"/></Tree></PathOfBuilding>'
        with pytest.raises(CrossGameHallucinationError) as exc_tv:
            validate_build_xml(poe1_with_1_0, expected_game="poe1")
        assert exc_tv.value.rule_id == "XML_POE2_TREE_IN_POB1"

    # PoE1 2_x and 3_x tree versions MUST still be blocked in pob2
    for bad_tv in ("2_6", "3_26"):
        bad_xml = f'<PathOfBuilding2><Tree><Spec treeVersion="{bad_tv}"/></Tree></PathOfBuilding2>'
        with pytest.raises(CrossGameHallucinationError) as exc_poe1_tv:
            validate_build_xml(bad_xml, expected_game="poe2")
        assert exc_poe1_tv.value.rule_id == "XML_POE1_TREE_IN_POB2"

    # When local TreeData includes Shadow, even 0_5 treeVersion allows Shadow dynamically
    eng = _write_synthetic_poe2_10_engine(tmp_path / "dyn_eng")
    monkeypatch.setenv("POB2_ENGINE_DIR", str(eng))
    validate_build_xml(
        '<PathOfBuilding2><Build level="90" className="Shadow"/><Tree activeSpec="1"><Spec treeVersion="0_5" classId="4" nodes="100"/></Tree></PathOfBuilding2>',
        expected_game="poe2",
    )


def test_dynamic_tree_data_loads_1_0_classes_32nd_jewel_slot_quests_and_version(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    eng = _write_synthetic_poe2_10_engine(tmp_path / "engine_10")
    monkeypatch.setenv("POB2_ENGINE_DIR", str(eng))

    assert discover_latest_tree_version(eng) == "1_0"
    cls_map = load_poe2_classes_from_tree(eng)
    assert cls_map[4] == "Shadow"
    assert cls_map[5] == "Duelist"
    assert 4 in get_valid_poe2_class_ids(eng)
    assert 5 in get_valid_poe2_class_ids(eng)

    # Spec classId validation dynamically accepts 1.0 Shadow (4) & Duelist (5)
    for cid in (4, 5):
        xml = f'<PathOfBuilding2><Tree activeSpec="1"><Spec treeVersion="1_0" classId="{cid}" nodes="20032"/></Tree></PathOfBuilding2>'
        validate_poe2_spec_class_ids(xml, engine_dir=eng)

    # 32nd passive jewel slot (0-based row 31 -> Lua index 32 -> nodeId 20032)
    jewel_slots = get_passive_jewel_slots(eng, tree_version="1_0")
    assert len(jewel_slots) == 32
    assert jewel_slots[31] == 20032

    # Dynamic class & ascendancy resolution (EN and CN)
    shadow_zh = resolve_class_spec("暗影刺客", engine_dir=eng)
    assert shadow_zh is not None and shadow_zh.class_name == "Shadow" and shadow_zh.class_id == 4
    assassin = resolve_class_spec("Assassin", engine_dir=eng)
    assert assassin is not None and assassin.class_name == "Shadow" and assassin.ascendancy_name == "Assassin"

    # Dynamic quest keys from QuestRewards.lua (PoB2 formula: questAct{Act}{Type}{Area})
    bool_keys, opt_keys = get_quest_config_keys(eng)
    assert "questAct1NormalClearfell" in bool_keys
    assert "questAct5NormalOriath" in bool_keys
    assert "questAct5CruelChamber" in opt_keys

    # End-to-end WeGame bundle conversion using 1_0 treeVersion, Shadow, and 32nd jewel socket
    bundle = {
        "format": "wegame",
        "version": 1,
        "role": {"level": 92, "class_name": "Assassin"},
        "talent_tree": {"hashes": [20032], "specialisations": {}, "skill_overrides": {}, "quest_stats": []},
        "equipments": [],
        "jewel_data": json.dumps(
            [
                {
                    "socket_id": "PassiveJewel_31",
                    "jewel": {
                        "id": "Metadata/Items/Jewels/JewelDex",
                        "display_name": "Shadow Gem",
                        "rarity": 2,
                        "mod_descriptions": [{"values": ["+10% to Fire Resistance"]}],
                    },
                }
            ]
        ),
        "skills": [],
    }
    res = convert_wegame_bundle_to_pob2_xml(bundle, engine_dir=eng)
    root = ET.fromstring(res.xml)
    spec = root.find("./Tree/Spec")
    assert spec is not None
    assert spec.attrib["treeVersion"] == "1_0"
    assert spec.attrib["classId"] == "4"
    assert spec.attrib["ascendancyInternalId"] == "Shadow1"
    sockets = [int(s.attrib["nodeId"]) for s in spec.findall("./Sockets/Socket")]
    assert sockets == [20032]
    cfg_names = {el.attrib["name"] for el in root.findall("./Config/ConfigSet/Input")}
    assert "questAct1NormalClearfell" in cfg_names
    assert "questAct5NormalOriath" in cfg_names
    assert "questAct5CruelChamber" in cfg_names
