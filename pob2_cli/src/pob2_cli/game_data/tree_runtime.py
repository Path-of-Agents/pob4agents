# SPDX-License-Identifier: GPL-3.0-only
"""Dynamic local PoB2 TreeData / QuestRewards / Misc.lua runtime loaders (L1, zero network)."""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from ..game_profile import (
    _extract_lua_table_body,
    _find_tree_lua,
    _split_top_level_lua_entries,
    resolve_game_dir_if_present,
)

_LOG = logging.getLogger(__name__)

_KEYED_INT_RE = re.compile(r"\[\s*(\d+)\s*\]\s*=\s*(\d+)")
_BARE_INT_RE = re.compile(r"\b(\d+)\b")
_LUA_FIELD_STR_RE = {
    "name": re.compile(r'(?:\[\s*"name"\s*\]|\bname\b)\s*=\s*"([^"]*)"'),
    "id": re.compile(r'(?:\[\s*"id"\s*\]|\bid\b)\s*=\s*"([^"]*)"'),
    "internalId": re.compile(r'(?:\[\s*"internalId"\s*\]|\binternalId\b)\s*=\s*"([^"]*)"'),
    "ascendancyName": re.compile(r'(?:\[\s*"ascendancyName"\s*\]|\bascendancyName\b)\s*=\s*"([^"]*)"'),
    "Type": re.compile(r'(?:\[\s*"Type"\s*\]|\bType\b)\s*=\s*"([^"]*)"'),
    "Area": re.compile(r'(?:\[\s*"Area"\s*\]|\bArea\b)\s*=\s*"([^"]*)"'),
}
_LUA_QUEST_ACT_RE = re.compile(r'(?:\[\s*"Act"\s*\]|\bAct\b)\s*=\s*(?:"([^"]*)"|(\d+))')
_LUA_INT_ID_RE = re.compile(r'(?:\[\s*"integerId"\s*\]|\bintegerId\b)\s*=\s*(\d+)')
_LUA_CLASS_START_RE = re.compile(r'(?:\[\s*"classStartIndex"\s*\]|\bclassStartIndex\b)\s*=\s*(\d+)')
_LUA_ASC_START_RE = re.compile(r'(?:\[\s*"isAscendancyStart"\s*\]|\bisAscendancyStart\b)\s*=\s*true\b')
_LUA_NODE_ENTRY_RE = re.compile(r"\[\s*(\d+)\s*\]\s*=\s*\{")
_LUA_USE_CONFIG_RE = re.compile(r'(?:\[\s*"useConfig"\s*\]|\buseConfig\b)\s*=\s*true\b')
_LUA_OPTIONS_RE = re.compile(r'(?:\[\s*"Options"\s*\]|\bOptions\b)\s*=\s*\{')
_LUA_RESPEC_TABLE_RE = re.compile(r"\bgoldRespecPrices\s*=\s*\{")


@dataclass(frozen=True)
class RuntimeClassEntry:
    """Class or ascendancy entry parsed from local PoB2 ``TreeData/*/tree.lua``."""

    class_name: str
    ascendancy_name: str
    class_id: int
    ascend_id: int
    ascendancy_internal_id: str


@dataclass(frozen=True)
class TreeNodeMeta:
    """Minimal passive tree node metadata for local diff and respec cost estimation."""

    node_id: int
    name: str
    is_ascendancy: bool
    is_class_start: bool
    is_ascendancy_start: bool = False


def _read_text_safe(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        _LOG.debug("Could not read local PoB2 Lua file %s: %s", path, exc)
        return None


def _file_mtime_ns(path: Path) -> int:
    try:
        return path.stat().st_mtime_ns
    except OSError as exc:
        _LOG.debug("Could not stat local PoB2 Lua file %s: %s", path, exc)
        return 0


def _parse_int_table(body: str) -> dict[int, int]:
    keyed = _KEYED_INT_RE.findall(body)
    if keyed:
        return {int(k): int(v) for k, v in keyed}
    return {idx + 1: int(v) for idx, v in enumerate(_BARE_INT_RE.findall(body))}


@lru_cache(maxsize=8)
def _parse_jewel_slots_cached(lua_path_str: str, mtime_ns: int) -> tuple[tuple[int, int], ...]:
    _ = mtime_ns
    text = _read_text_safe(Path(lua_path_str))
    if not text:
        return ()
    body = _extract_lua_table_body(text, "jewelSlots", top_level_return=True)
    if not body:
        return ()
    raw = _parse_int_table(body)
    # Lua jewelSlots is 1-based; WeGame PassiveJewel_<row> is 0-based (row = lua_idx - 1).
    return tuple((lua_idx - 1, node_id) for lua_idx, node_id in sorted(raw.items()) if lua_idx >= 1)


def load_jewel_slots_from_tree(
    engine_dir: Path | None = None,
    *,
    tree_version: str | None = None,
) -> dict[int, int] | None:
    """Dynamically load 0-based ``PassiveJewel_<row> -> nodeId`` map from local ``tree.lua``."""
    game_dir = resolve_game_dir_if_present(engine_dir)
    if game_dir is None:
        return None
    found = _find_tree_lua(game_dir, tree_version=tree_version)
    if found is None:
        return None
    pairs = _parse_jewel_slots_cached(str(found[1]), _file_mtime_ns(found[1]))
    return dict(pairs) if pairs else None


@lru_cache(maxsize=8)
def _parse_class_specs_cached(lua_path_str: str, mtime_ns: int) -> tuple[RuntimeClassEntry, ...]:
    _ = mtime_ns
    text = _read_text_safe(Path(lua_path_str))
    if not text:
        return ()
    body = _extract_lua_table_body(text, "classes", top_level_return=True)
    if not body:
        return ()
    entries: list[RuntimeClassEntry] = []
    for cls_block in _split_top_level_lua_entries(body):
        asc_body = _extract_lua_table_body(cls_block, "ascendancies")
        head = cls_block.replace(asc_body, "") if asc_body else cls_block
        name_m = _LUA_FIELD_STR_RE["name"].search(head)
        id_m = _LUA_INT_ID_RE.search(head)
        if not name_m or not id_m:
            continue
        cls_name = name_m.group(1).strip()
        cls_id = int(id_m.group(1))
        entries.append(RuntimeClassEntry(cls_name, "", cls_id, 0, ""))
        if not asc_body:
            continue
        for asc_idx, asc_block in enumerate(_split_top_level_lua_entries(asc_body), 1):
            a_name_m = _LUA_FIELD_STR_RE["name"].search(asc_block)
            if not a_name_m:
                continue
            a_name = a_name_m.group(1).strip()
            int_m = _LUA_FIELD_STR_RE["internalId"].search(asc_block) or _LUA_FIELD_STR_RE["id"].search(asc_block)
            a_internal = int_m.group(1).strip() if int_m else f"{cls_name}{asc_idx}"
            entries.append(RuntimeClassEntry(cls_name, a_name, cls_id, asc_idx, a_internal))
    return tuple(entries)


def load_class_specs_from_tree(
    engine_dir: Path | None = None,
    *,
    tree_version: str | None = None,
) -> tuple[RuntimeClassEntry, ...] | None:
    """Dynamically load PoE2 classes & ascendancies from local ``TreeData/*/tree.lua``."""
    game_dir = resolve_game_dir_if_present(engine_dir)
    if game_dir is None:
        return None
    found = _find_tree_lua(game_dir, tree_version=tree_version)
    if found is None:
        return None
    specs = _parse_class_specs_cached(str(found[1]), _file_mtime_ns(found[1]))
    return specs if specs else None


@lru_cache(maxsize=8)
def _parse_quest_keys_cached(lua_path_str: str, mtime_ns: int) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """Parse ``Data/QuestRewards.lua`` using PoB2's ``questAct{Act}{Type}{Area}`` ConfigOptions formula."""
    _ = mtime_ns
    text = _read_text_safe(Path(lua_path_str))
    if not text:
        return (), ()
    ret_idx = text.find("return")
    brace_idx = text.find("{", ret_idx if ret_idx >= 0 else 0)
    if brace_idx < 0:
        return (), ()
    bool_keys: list[str] = []
    opt_keys: list[str] = []
    for entry in _split_top_level_lua_entries(text[brace_idx + 1 :]):
        if not _LUA_USE_CONFIG_RE.search(entry):
            continue
        act_m = _LUA_QUEST_ACT_RE.search(entry)
        type_m = _LUA_FIELD_STR_RE["Type"].search(entry)
        area_m = _LUA_FIELD_STR_RE["Area"].search(entry)
        if not (act_m and type_m and area_m):
            continue
        act_val = (act_m.group(1) if act_m.group(1) is not None else act_m.group(2) or "").strip()
        if not act_val:
            continue
        q_key = f"questAct{act_val}{type_m.group(1)}{area_m.group(1)}"
        if _LUA_OPTIONS_RE.search(entry):
            opt_keys.append(q_key)
        else:
            bool_keys.append(q_key)
    return tuple(bool_keys), tuple(opt_keys)


def load_quest_keys_from_lua(engine_dir: Path | None = None) -> tuple[tuple[str, ...], tuple[str, ...]] | None:
    """Dynamically load ``(boolean_keys, option_keys)`` from local ``Data/QuestRewards.lua``."""
    game_dir = resolve_game_dir_if_present(engine_dir)
    if game_dir is None:
        return None
    qr_path = game_dir / "Data" / "QuestRewards.lua"
    if not qr_path.is_file():
        return None
    b_keys, o_keys = _parse_quest_keys_cached(str(qr_path), _file_mtime_ns(qr_path))
    if not b_keys and not o_keys:
        return None
    return b_keys, o_keys


@lru_cache(maxsize=8)
def _parse_gold_respec_cached(lua_path_str: str, mtime_ns: int) -> tuple[tuple[int, int], ...]:
    _ = mtime_ns
    text = _read_text_safe(Path(lua_path_str))
    if not text:
        return ()
    m = _LUA_RESPEC_TABLE_RE.search(text)
    if m is None:
        return ()
    start = m.end() - 1
    depth = 0
    end_idx = -1
    for idx in range(start, len(text)):
        ch = text[idx]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                end_idx = idx
                break
    if end_idx <= start:
        return ()
    parsed = _parse_int_table(text[start + 1 : end_idx])
    return tuple(sorted(parsed.items()))


def load_gold_respec_prices(engine_dir: Path | None = None) -> dict[int, int] | None:
    """Dynamically load ``level -> gold_cost`` from local ``Data/Misc.lua`` ``goldRespecPrices``."""
    game_dir = resolve_game_dir_if_present(engine_dir)
    if game_dir is None:
        return None
    misc_path = game_dir / "Data" / "Misc.lua"
    if not misc_path.is_file():
        return None
    pairs = _parse_gold_respec_cached(str(misc_path), _file_mtime_ns(misc_path))
    return dict(pairs) if pairs else None


def _scan_lua_node_entries(nodes_body: str) -> dict[int, TreeNodeMeta]:
    out: dict[int, TreeNodeMeta] = {}
    pos = 0
    length = len(nodes_body)
    while pos < length:
        m = _LUA_NODE_ENTRY_RE.search(nodes_body, pos)
        if m is None:
            break
        nid = int(m.group(1))
        brace_start = m.end() - 1
        depth = 0
        in_str = False
        escaped = False
        end_idx = -1
        for idx in range(brace_start, length):
            ch = nodes_body[idx]
            if in_str:
                if escaped:
                    escaped = False
                elif ch == "\\":
                    escaped = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    end_idx = idx
                    break
        if end_idx < 0:
            break
        block = nodes_body[brace_start + 1 : end_idx]
        name_m = _LUA_FIELD_STR_RE["name"].search(block)
        asc_m = _LUA_FIELD_STR_RE["ascendancyName"].search(block)
        start_m = _LUA_CLASS_START_RE.search(block)
        classes_start_body = _extract_lua_table_body(block, "classesStart")
        has_classes_start = bool(classes_start_body and classes_start_body.strip())
        is_asc_start = _LUA_ASC_START_RE.search(block) is not None
        out[nid] = TreeNodeMeta(
            node_id=nid,
            name=name_m.group(1).strip() if name_m else "",
            is_ascendancy=bool(asc_m and asc_m.group(1).strip()),
            is_class_start=has_classes_start or (start_m is not None),
            is_ascendancy_start=is_asc_start,
        )
        pos = end_idx + 1
    return out


@lru_cache(maxsize=8)
def _parse_node_catalog_cached(lua_path_str: str, mtime_ns: int) -> tuple[tuple[int, TreeNodeMeta], ...]:
    _ = mtime_ns
    text = _read_text_safe(Path(lua_path_str))
    if not text:
        return ()
    body = _extract_lua_table_body(text, "nodes", top_level_return=True)
    if not body:
        return ()
    return tuple(_scan_lua_node_entries(body).items())


def load_tree_node_catalog(
    engine_dir: Path | None = None,
    *,
    tree_version: str | None = None,
) -> dict[int, TreeNodeMeta] | None:
    """Dynamically load ``nodeId -> TreeNodeMeta`` from local ``TreeData/<ver>/tree.lua``."""
    game_dir = resolve_game_dir_if_present(engine_dir)
    if game_dir is None:
        return None
    found = _find_tree_lua(game_dir, tree_version=tree_version)
    if found is None:
        return None
    pairs = _parse_node_catalog_cached(str(found[1]), _file_mtime_ns(found[1]))
    return dict(pairs) if pairs else None


__all__ = [
    "RuntimeClassEntry",
    "TreeNodeMeta",
    "load_class_specs_from_tree",
    "load_gold_respec_prices",
    "load_jewel_slots_from_tree",
    "load_quest_keys_from_lua",
    "load_tree_node_catalog",
]
