# SPDX-License-Identifier: GPL-3.0-only
"""Pure-local PoE2 passive tree diff, WS1/WS2 allocMode diff, and goldRespecPrices cost estimator (L2)."""

from __future__ import annotations

import logging
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from typing import TypedDict

from ..game_data.tree_runtime import TreeNodeMeta, load_gold_respec_prices, load_tree_node_catalog

_LOG = logging.getLogger(__name__)
_INT_TOKEN_RE = re.compile(r"\d+")


class TreeNodeDiffEntry(TypedDict):
    id: int
    name: str | None
    displayName: str
    isAscendancy: bool | None
    allocMode: int


class AllocModeChangeEntry(TypedDict):
    id: int
    name: str | None
    displayName: str
    beforeMode: int
    afterMode: int


class WeaponSetDiffSection(TypedDict):
    removed: list[TreeNodeDiffEntry]
    added: list[TreeNodeDiffEntry]
    beforeCount: int
    afterCount: int


class WeaponSetsDiff(TypedDict):
    set1: WeaponSetDiffSection
    set2: WeaponSetDiffSection
    allocModeChanges: list[AllocModeChangeEntry]


class RespecCostEstimate(TypedDict):
    available: bool
    currency: str
    level: int | None
    unitPrice: int | None
    normalMultiplier: int
    ascendancyMultiplier: int
    normalNodesRemoved: int
    ascendancyNodesRemoved: int
    normalGold: int | None
    ascendancyGold: int | None
    totalGold: int | None
    source: str | None
    reason: str | None


class TreeDiffReport(TypedDict):
    treeVersionBefore: str | None
    treeVersionAfter: str | None
    nodeCatalogAvailable: bool
    beforeNodeCount: int
    afterNodeCount: int
    removedCount: int
    addedCount: int
    removedNodes: list[TreeNodeDiffEntry]
    addedNodes: list[TreeNodeDiffEntry]
    weaponSets: WeaponSetsDiff
    respecCost: RespecCostEstimate


@dataclass(frozen=True)
class _ParsedTreeSpec:
    level: int | None
    tree_version: str | None
    nodes: frozenset[int]
    ws1: frozenset[int]
    ws2: frozenset[int]

    def alloc_mode(self, node_id: int) -> int:
        if node_id in self.ws1:
            return 1
        if node_id in self.ws2:
            return 2
        return 0


def _parse_int_csv(raw: str | None) -> frozenset[int]:
    if not raw:
        return frozenset()
    return frozenset(int(tok) for tok in _INT_TOKEN_RE.findall(raw))


def _parse_active_tree_spec(xml_text: str) -> _ParsedTreeSpec:
    if not xml_text or not xml_text.lstrip().startswith("<"):
        return _ParsedTreeSpec(None, None, frozenset(), frozenset(), frozenset())
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as exc:
        _LOG.debug("Failed parsing XML for passive tree diff: %s", exc)
        return _ParsedTreeSpec(None, None, frozenset(), frozenset(), frozenset())

    level: int | None = None
    build_el = root.find("Build")
    if build_el is not None:
        raw_lv = (build_el.attrib.get("level") or "").strip()
        if raw_lv.isdigit():
            level = int(raw_lv)

    tree_el = root.find("Tree")
    if tree_el is None:
        return _ParsedTreeSpec(level, None, frozenset(), frozenset(), frozenset())
    specs = tree_el.findall("Spec")
    if not specs:
        return _ParsedTreeSpec(level, None, frozenset(), frozenset(), frozenset())

    raw_active = (tree_el.attrib.get("activeSpec") or "1").strip()
    active_idx = int(raw_active) if raw_active.isdigit() else 1
    chosen = specs[active_idx - 1] if 1 <= active_idx <= len(specs) else specs[0]

    tree_ver = (chosen.attrib.get("treeVersion") or "").strip() or None
    ws1_el = chosen.find("WeaponSet1")
    ws2_el = chosen.find("WeaponSet2")
    ws1 = _parse_int_csv(ws1_el.attrib.get("nodes") if ws1_el is not None else None)
    ws2 = _parse_int_csv(ws2_el.attrib.get("nodes") if ws2_el is not None else None)
    base_nodes = _parse_int_csv(chosen.attrib.get("nodes"))
    all_nodes = base_nodes | ws1 | ws2
    return _ParsedTreeSpec(level=level, tree_version=tree_ver, nodes=all_nodes, ws1=ws1, ws2=ws2)


def _node_entry(
    node_id: int,
    *,
    alloc_mode: int,
    catalog: dict[int, TreeNodeMeta] | None,
) -> TreeNodeDiffEntry:
    meta = catalog.get(node_id) if catalog is not None else None
    name = meta.name if (meta is not None and meta.name) else None
    is_asc: bool | None = meta.is_ascendancy if meta is not None else None
    return TreeNodeDiffEntry(
        id=node_id,
        name=name,
        displayName=name or f"Node {node_id}",
        isAscendancy=is_asc,
        allocMode=alloc_mode,
    )


def _is_start_node(node_id: int, catalog: dict[int, TreeNodeMeta] | None) -> bool:
    if catalog is None:
        return False
    meta = catalog.get(node_id)
    return bool(meta is not None and (meta.is_class_start or meta.is_ascendancy_start))


def _estimate_respec_cost(
    removed_nodes: list[TreeNodeDiffEntry],
    *,
    level: int | None,
    node_catalog_available: bool,
    gold_prices: dict[int, int] | None,
) -> RespecCostEstimate:
    asc_removed = sum(1 for n in removed_nodes if n["isAscendancy"] is True)
    normal_removed = len(removed_nodes) - asc_removed if node_catalog_available else 0

    if gold_prices is None:
        return RespecCostEstimate(
            available=False,
            currency="Gold",
            level=level,
            unitPrice=None,
            normalMultiplier=1,
            ascendancyMultiplier=5,
            normalNodesRemoved=normal_removed if node_catalog_available else len(removed_nodes),
            ascendancyNodesRemoved=asc_removed,
            normalGold=None,
            ascendancyGold=None,
            totalGold=None,
            source=None,
            reason="Local PoB2 Data/Misc.lua goldRespecPrices table not found; respec cost unavailable.",
        )

    if level is None or level not in gold_prices:
        return RespecCostEstimate(
            available=False,
            currency="Gold",
            level=level,
            unitPrice=None,
            normalMultiplier=1,
            ascendancyMultiplier=5,
            normalNodesRemoved=normal_removed if node_catalog_available else len(removed_nodes),
            ascendancyNodesRemoved=asc_removed,
            normalGold=None,
            ascendancyGold=None,
            totalGold=None,
            source="Data/Misc.lua:goldRespecPrices",
            reason=f"Character level {level!r} not found in local goldRespecPrices table.",
        )

    unit_price = gold_prices[level]
    if removed_nodes and not node_catalog_available:
        return RespecCostEstimate(
            available=False,
            currency="Gold",
            level=level,
            unitPrice=unit_price,
            normalMultiplier=1,
            ascendancyMultiplier=5,
            normalNodesRemoved=len(removed_nodes),
            ascendancyNodesRemoved=0,
            normalGold=None,
            ascendancyGold=None,
            totalGold=None,
            source="Data/Misc.lua:goldRespecPrices",
            reason="Local TreeData node metadata unavailable to distinguish normal (1x) vs ascendancy (5x) nodes.",
        )

    normal_gold = normal_removed * unit_price
    asc_gold = asc_removed * unit_price * 5
    return RespecCostEstimate(
        available=True,
        currency="Gold",
        level=level,
        unitPrice=unit_price,
        normalMultiplier=1,
        ascendancyMultiplier=5,
        normalNodesRemoved=normal_removed,
        ascendancyNodesRemoved=asc_removed,
        normalGold=normal_gold,
        ascendancyGold=asc_gold,
        totalGold=normal_gold + asc_gold,
        source="Data/Misc.lua:goldRespecPrices",
        reason=None,
    )


def compute_tree_diff(
    before_xml: str,
    after_xml: str,
    *,
    engine_dir: Path | None = None,
    char_level: int | None = None,
) -> TreeDiffReport:
    """Compute pure-local passive node diff, WS1/WS2 diff, and Gold respec cost between two PoB2 XMLs."""
    before = _parse_active_tree_spec(before_xml)
    after = _parse_active_tree_spec(after_xml)

    tree_ver = before.tree_version or after.tree_version
    catalog = load_tree_node_catalog(engine_dir=engine_dir, tree_version=tree_ver)
    catalog_ok = catalog is not None and len(catalog) > 0
    gold_prices = load_gold_respec_prices(engine_dir=engine_dir)

    removed_ids = sorted(n for n in (before.nodes - after.nodes) if not _is_start_node(n, catalog))
    added_ids = sorted(n for n in (after.nodes - before.nodes) if not _is_start_node(n, catalog))

    removed_entries = [
        _node_entry(nid, alloc_mode=before.alloc_mode(nid), catalog=catalog) for nid in removed_ids
    ]
    added_entries = [
        _node_entry(nid, alloc_mode=after.alloc_mode(nid), catalog=catalog) for nid in added_ids
    ]

    ws1_removed = [
        _node_entry(nid, alloc_mode=1, catalog=catalog) for nid in sorted(before.ws1 - after.ws1)
    ]
    ws1_added = [
        _node_entry(nid, alloc_mode=1, catalog=catalog) for nid in sorted(after.ws1 - before.ws1)
    ]
    ws2_removed = [
        _node_entry(nid, alloc_mode=2, catalog=catalog) for nid in sorted(before.ws2 - after.ws2)
    ]
    ws2_added = [
        _node_entry(nid, alloc_mode=2, catalog=catalog) for nid in sorted(after.ws2 - before.ws2)
    ]

    mode_changes: list[AllocModeChangeEntry] = []
    for nid in sorted(before.nodes & after.nodes):
        m_before = before.alloc_mode(nid)
        m_after = after.alloc_mode(nid)
        if m_before != m_after:
            meta = catalog.get(nid) if catalog is not None else None
            nm = meta.name if (meta is not None and meta.name) else None
            mode_changes.append(
                AllocModeChangeEntry(
                    id=nid,
                    name=nm,
                    displayName=nm or f"Node {nid}",
                    beforeMode=m_before,
                    afterMode=m_after,
                )
            )

    eff_level = char_level if char_level is not None else (before.level or after.level)
    respec = _estimate_respec_cost(
        removed_entries,
        level=eff_level,
        node_catalog_available=catalog_ok,
        gold_prices=gold_prices,
    )

    return TreeDiffReport(
        treeVersionBefore=before.tree_version,
        treeVersionAfter=after.tree_version,
        nodeCatalogAvailable=catalog_ok,
        beforeNodeCount=len(before.nodes),
        afterNodeCount=len(after.nodes),
        removedCount=len(removed_entries),
        addedCount=len(added_entries),
        removedNodes=removed_entries,
        addedNodes=added_entries,
        weaponSets=WeaponSetsDiff(
            set1=WeaponSetDiffSection(
                removed=ws1_removed,
                added=ws1_added,
                beforeCount=len(before.ws1),
                afterCount=len(after.ws1),
            ),
            set2=WeaponSetDiffSection(
                removed=ws2_removed,
                added=ws2_added,
                beforeCount=len(before.ws2),
                afterCount=len(after.ws2),
            ),
            allocModeChanges=mode_changes,
        ),
        respecCost=respec,
    )


__all__ = [
    "AllocModeChangeEntry",
    "RespecCostEstimate",
    "TreeDiffReport",
    "TreeNodeDiffEntry",
    "WeaponSetDiffSection",
    "WeaponSetsDiff",
    "compute_tree_diff",
]
