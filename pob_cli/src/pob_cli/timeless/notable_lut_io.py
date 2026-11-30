"""NodeIndexMapping loader, radius node collector, and Glorious Vanity LUT scanner."""

from __future__ import annotations

import math
import re
import zlib
from collections import defaultdict
from collections.abc import Sequence
from functools import lru_cache
from pathlib import Path
from typing import Any

from .lut import _read_lut_zip_or_parts
from .notable_catalog import NotableTargetSpec
from .worker import lut_cache_dir

_SMALL_ATTR_NAMES = frozenset({"Strength", "Dexterity", "Intelligence"})
_NODE_INFO_RE = re.compile(r"nodeIDList\[(\d+)\]\s*=\s*\{\s*index\s*=\s*(\d+),\s*size\s*=\s*(\d+)\s*\}")
_LOCAL_GID_RE = re.compile(r'nodeIDList\["localIdToGlobalId"\]\[(\d+)\]\[(\d+)\]\s*=\s*(\d+)')
_SIZE_RE = re.compile(r'nodeIDList\["size"\]\s*=\s*(\d+)')
_SIZE_NOTABLE_RE = re.compile(r'nodeIDList\["sizeNotable"\]\s*=\s*(\d+)')


@lru_cache(maxsize=4)
def _load_node_mapping_cached(path_str: str, mtime_ns: int) -> dict[str, Any]:
    text = Path(path_str).read_text(encoding="utf-8")
    sm = _SIZE_RE.search(text)
    snm = _SIZE_NOTABLE_RE.search(text)
    if sm is None or snm is None:
        raise RuntimeError(f"Malformed NodeIndexMapping.lua at {path_str}")
    node_info = {int(a): (int(b), int(c)) for a, b, c in _NODE_INFO_RE.findall(text)}
    l2g: dict[int, dict[int, int]] = defaultdict(dict)
    for jt_s, lid_s, gid_s in _LOCAL_GID_RE.findall(text):
        l2g[int(jt_s)][int(lid_s)] = int(gid_s)
    return {
        "size": int(sm.group(1)),
        "sizeNotable": int(snm.group(1)),
        "nodeInfo": node_info,
        "localToGlobal": dict(l2g),
    }


def load_full_node_mapping(game_dir: Path) -> dict[str, Any]:
    """Load `NodeIndexMapping.lua` including `size`, `sizeNotable`, `nodeInfo`, and `localIdToGlobalId`."""
    p = Path(game_dir) / "Data" / "TimelessJewelData" / "NodeIndexMapping.lua"
    if not p.is_file():
        raise RuntimeError(f"Missing PoB NodeIndexMapping.lua at {p}")
    return _load_node_mapping_cached(str(p), p.stat().st_mtime_ns)


def load_local_lut_bytes(
    game_dir: Path,
    stem: str,
    runtime_dir: Path | str | None = None,
) -> bytes | None:
    """Read local `<stem>.bin` (instant) or `<stem>.zip[.part*]` without network I/O."""
    dirs = [Path(game_dir) / "Data" / "TimelessJewelData"]
    try:
        dirs.append(lut_cache_dir(game_dir, runtime_dir))
    except Exception:
        pass
    for base in dirs:
        bin_p = base / f"{stem}.bin"
        if bin_p.is_file():
            return bin_p.read_bytes()
    for base in dirs:
        raw, _ = _read_lut_zip_or_parts(base, stem)
        if raw is not None:
            try:
                return zlib.decompress(raw)
            except zlib.error:
                continue
    return None


def collect_socket_radius_nodes(
    socket: int,
    jtype: int,
    *,
    tree_nodes: dict[Any, Any],
    allocated_set: set[int],
    granted_names: set[str],
    conquered_ids: set[int],
    tree_version: str = "",
    notable_scope: str = "auto",
) -> dict[str, Any]:
    """Select target tree nodes in Large radius for LUT scoring (matching PoB `TreeTab.lua`)."""
    sock_info = tree_nodes.get(str(socket)) or tree_nodes.get(socket)
    sx = sock_info.get("x") if isinstance(sock_info, dict) else None
    sy = sock_info.get("y") if isinstance(sock_info, dict) else None
    large_r = 1500.0 if str(tree_version).startswith(("3_15", "3_14", "3_13", "3_12", "3_11", "3_10", "3_9", "3_8")) else 1800.0
    radius_ids: set[int] = set(conquered_ids)
    if isinstance(sx, (int, float)) and isinstance(sy, (int, float)):
        for raw_nid, info in tree_nodes.items():
            if not isinstance(info, dict) or info.get("asc") or info.get("proxy") or info.get("expansion"):
                continue
            if info.get("type") in ("ClassStart", "AscendClassStart", "Mastery", "Socket"):
                continue
            if info.get("isMastery") or info.get("isJewelSocket") or info.get("isBlighted"):
                continue
            nx, ny = info.get("x"), info.get("y")
            if isinstance(nx, (int, float)) and isinstance(ny, (int, float)):
                if math.hypot(float(nx) - float(sx), float(ny) - float(sy)) <= large_r:
                    radius_ids.add(int(info.get("id", raw_nid)))

    radius_ids.discard(socket)
    all_notables: list[dict[str, Any]] = []
    alloc_notables: list[dict[str, Any]] = []
    all_smalls: list[dict[str, Any]] = []
    alloc_smalls: list[dict[str, Any]] = []

    for nid in sorted(radius_ids):
        info = tree_nodes.get(str(nid)) or tree_nodes.get(nid)
        if not isinstance(info, dict):
            continue
        ntype = str(info.get("type") or "")
        if ntype in ("ClassStart", "AscendClassStart", "Mastery", "Keystone", "Socket"):
            continue
        if info.get("isKeystone") or info.get("isJewelSocket") or info.get("isMastery"):
            continue
        is_notable = ntype == "Notable" or bool(info.get("isNotable"))
        nm = str(info.get("name") or f"Node {nid}")
        zh = info.get("nameZh")
        is_alloc = (nid in allocated_set) or (nm in granted_names)
        rec: dict[str, Any] = {"id": nid, "name": nm, "allocated": is_alloc, "isNotable": is_notable}
        if isinstance(zh, str) and zh and zh != nm:
            rec["nameZh"] = zh
        if is_notable:
            all_notables.append(rec)
            if is_alloc:
                alloc_notables.append(rec)
        else:
            all_smalls.append(rec)
            if is_alloc:
                alloc_smalls.append(rec)

    scope_req = str(notable_scope or "auto").strip().lower()
    if scope_req == "radius":
        scope_used = "radius"
    elif scope_req == "allocated":
        scope_used = "allocated"
    else:
        has_alloc = bool(alloc_notables) or (jtype == 1 and bool(alloc_smalls))
        scope_used = "allocated" if has_alloc else "radius"

    chosen_notables = alloc_notables if scope_used == "allocated" else all_notables
    chosen_smalls = alloc_smalls if scope_used == "allocated" else all_smalls
    scan_records = [*chosen_notables, *chosen_smalls] if jtype == 1 else list(chosen_notables)

    small_attr = sum(1 for s in chosen_smalls if s["name"] in _SMALL_ATTR_NAMES)
    small_other = len(chosen_smalls) - small_attr
    return {
        "scopeRequested": scope_req,
        "scopeUsed": scope_used,
        "scanNodes": scan_records,
        "nodeMeta": {r["id"]: r for r in (*all_notables, *all_smalls)},
        "smallAttrCount": small_attr,
        "smallOtherCount": small_other,
        "allocatedNotableCount": len(alloc_notables),
        "radiusNotableCount": len(all_notables),
    }


def enrich_hit(
    nid: int,
    spec: NotableTargetSpec,
    weight: float,
    node_meta: dict[int, dict[str, Any]],
    lang: str,
    rolls: list[int] | None = None,
) -> dict[str, Any]:
    nmeta = node_meta.get(nid) or {}
    hit: dict[str, Any] = {
        "nodeId": nid,
        "treeNodeName": nmeta.get("name") or f"Node {nid}",
        "allocated": bool(nmeta.get("allocated")),
        "id": spec.id,
        "name": spec.entry.dn,
        "stats": list(spec.entry.sd),
        "weight": round(weight, 4),
    }
    if nmeta.get("nameZh"):
        hit["treeNodeNameZh"] = nmeta["nameZh"]
    zh = spec.entry.display_zh(lang)
    if zh:
        hit["nameZh"] = zh
    if rolls:
        hit["rolls"] = rolls
    return hit


def scan_gv_lut(
    seeds: Sequence[int],
    table: bytes,
    mapping: dict[str, Any],
    specs: Sequence[NotableTargetSpec],
    scope_info: dict[str, Any],
    top_k: int,
    lang: str,
) -> dict[str, Any]:
    """Pure-Python Glorious Vanity variable-length LUT scan across all 7,901 seeds."""
    n_seeds = len(seeds)
    n_nodes: int = mapping["size"]
    node_info: dict[int, tuple[int, int]] = mapping["nodeInfo"]
    l2g: dict[int, int] = mapping["localToGlobal"].get(1) or {}

    by_idx_size = {idx: sz for idx, sz in node_info.values()}
    gv_offsets: list[int] = [0] * n_nodes
    cur = n_nodes * n_seeds
    for i in range(n_nodes):
        gv_offsets[i] = cur
        cur += by_idx_size.get(i, 0)

    desired_by_gid: dict[int, NotableTargetSpec] = {sp.entry.global_id: sp for sp in specs if sp.entry.global_id >= 0}
    scores: dict[int, float] = {}
    by_id_w: dict[int, dict[str, float]] = {}
    by_id_c: dict[int, dict[str, int]] = {}
    raw_hits: dict[int, list[tuple[int, NotableTargetSpec, float, list[int]]]] = {}

    for rec in scope_info["scanNodes"]:
        nid = rec["id"]
        info = node_info.get(nid)
        if info is None or info[0] >= n_nodes:
            continue
        nidx = info[0]
        sz_base = nidx * n_seeds
        pos = gv_offsets[nidx]
        for off in range(n_seeds):
            dlen = table[sz_base + off]
            end = pos + dlen
            if dlen == 2 or dlen == 3:
                gid = l2g.get(table[pos], table[pos])
                sp = desired_by_gid.get(gid)
                if sp is not None:
                    i1 = sp.entry.stat_indices[0] if sp.entry.stat_indices else 1
                    r1 = table[pos + i1] if i1 < dlen else table[pos + 1]
                    w = sp.primary_weight * r1
                    rolls = [r1]
                    if len(sp.entry.stat_indices) >= 2 and dlen == 3:
                        i2 = sp.entry.stat_indices[1]
                        if i2 < dlen:
                            r2 = table[pos + i2]
                            w += sp.secondary_weight * r2
                            rolls.append(r2)
                    scores[off] = scores.get(off, 0.0) + w
                    wm = by_id_w.setdefault(off, {})
                    cm = by_id_c.setdefault(off, {})
                    wm[sp.id] = wm.get(sp.id, 0.0) + w
                    cm[sp.id] = cm.get(sp.id, 0) + 1
                    raw_hits.setdefault(off, []).append((nid, sp, w, rolls))
            elif dlen == 6 or dlen == 8:
                half = dlen // 2
                for j in range(half):
                    gid = l2g.get(table[pos + j], table[pos + j])
                    sp = desired_by_gid.get(gid)
                    if sp is not None:
                        r1 = table[pos + j + half]
                        w = sp.primary_weight * r1
                        scores[off] = scores.get(off, 0.0) + w
                        wm = by_id_w.setdefault(off, {})
                        cm = by_id_c.setdefault(off, {})
                        wm[sp.id] = wm.get(sp.id, 0.0) + w
                        cm[sp.id] = cm.get(sp.id, 0) + 1
                        raw_hits.setdefault(off, []).append((nid, sp, w, [r1]))
            pos = end

    reqs = [sp for sp in specs if sp.min_weight > 0 or sp.min_count > 0]
    node_meta = scope_info["nodeMeta"]
    matched: list[tuple[float, int, int, int, int]] = []
    for off, sc in scores.items():
        h_list = raw_hits.get(off) or []
        if sc <= 0 and not (reqs and h_list):
            continue
        w_map = by_id_w[off]
        c_map = by_id_c[off]
        if any(w_map.get(rq.id, 0.0) + 1e-9 < rq.min_weight or c_map.get(rq.id, 0) < rq.min_count for rq in reqs):
            continue
        alloc_hits = sum(1 for nid, _, _, _ in h_list if (node_meta.get(nid) or {}).get("allocated"))
        matched.append((sc, len(h_list), alloc_hits, -seeds[off], off))

    matched.sort(reverse=True)
    candidates: list[dict[str, Any]] = []
    for sc, hcnt, alloc_hcnt, _neg_s, off in matched[:top_k]:
        hits = [enrich_hit(nid, sp, w, node_meta, lang, rolls) for nid, sp, w, rolls in raw_hits[off]]
        candidates.append(
            {
                "seed": seeds[off],
                "lutScore": round(sc, 4),
                "hitCount": hcnt,
                "allocatedHitCount": alloc_hcnt,
                "notableHits": hits,
            }
        )
    return {"method": "python_gv_lut", "seedCount": n_seeds, "matchedSeeds": len(matched), "candidates": candidates}
