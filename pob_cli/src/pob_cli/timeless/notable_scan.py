"""Pure-LUT instant notable scanner (Stage 1) and headless PoB verification bridge (Stage 2)."""

from __future__ import annotations

import time
from collections import defaultdict
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from ..locale_cfg import current_lang
from .lut import FLAT_TABLES, JEWEL_TYPE_IDS, LUT_STEMS, _stat_rank_key
from .notable_catalog import (
    TOTAL_STAT_SPECS,
    LegionPassiveCatalog,
    NotableTargetSpec,
    parse_notable_specs,
)
from .notable_lut_io import (
    collect_socket_radius_nodes,
    enrich_hit,
    load_full_node_mapping,
    load_local_lut_bytes,
    scan_gv_lut,
)
from .worker import _extract_allocated_notable_names


def _scan_flat_lut(
    jtype: int,
    seeds: Sequence[int],
    table: bytes,
    mapping: dict[str, Any],
    specs: Sequence[NotableTargetSpec],
    catalog: LegionPassiveCatalog,
    scope_info: dict[str, Any],
    top_k: int,
    lang: str,
) -> dict[str, Any]:
    """Instant C-accelerated (`bytes.find`) flat-LUT scan across all seeds for jewel types 2..6."""
    n_seeds = len(seeds)
    node_info: dict[int, tuple[int, int]] = mapping["nodeInfo"]
    size_notable: int = mapping["sizeNotable"]
    l2g: dict[int, int] = mapping["localToGlobal"].get(jtype) or {}
    gid_to_local: dict[int, list[int]] = defaultdict(list)
    for lid, gid in l2g.items():
        gid_to_local[gid].append(lid)

    target_bytes: dict[int, list[tuple[NotableTargetSpec, float]]] = defaultdict(list)
    total_spec: NotableTargetSpec | None = None
    total_base = 0.0
    for sp in specs:
        if sp.entry.kind == "total":
            total_spec = sp
            ts = TOTAL_STAT_SPECS[jtype]
            total_base = sp.primary_weight * (
                ts["small_attr"] * scope_info["smallAttrCount"] + ts["small_other"] * scope_info["smallOtherCount"]
            )
            notable_w = sp.primary_weight * ts["notable_bonus"]
            for mem_id in ts["member_ids"]:
                mem = catalog.by_id.get(mem_id)
                if mem is not None:
                    for b in gid_to_local.get(mem.global_id, ()):
                        target_bytes[b].append((sp, notable_w))
        else:
            for b in gid_to_local.get(sp.entry.global_id, ()):
                target_bytes[b].append((sp, sp.primary_weight))

    reqs = [sp for sp in specs if sp.min_weight > 0 or sp.min_count > 0]
    track_reqs = bool(reqs)
    scores = [total_base if (total_spec is not None and total_base > 0) else 0.0] * n_seeds
    hit_counts = [0] * n_seeds
    alloc_counts = [0] * n_seeds
    raw_hits: list[list[tuple[int, NotableTargetSpec, float]] | None] = [None] * n_seeds
    by_id_w: list[dict[str, float] | None] | None = (
        [{total_spec.id: total_base} for _ in range(n_seeds)]
        if (track_reqs and total_spec is not None and total_base > 0)
        else ([None] * n_seeds if track_reqs else None)
    )
    by_id_c: list[dict[str, int] | None] | None = ([None] * n_seeds if track_reqs else None)

    node_meta = scope_info["nodeMeta"]
    for rec in scope_info["scanNodes"]:
        nid = rec["id"]
        info = node_info.get(nid)
        if info is None or info[0] >= size_notable:
            continue
        is_alloc = 1 if (node_meta.get(nid) or {}).get("allocated") else 0
        row_start = info[0] * n_seeds
        row_bytes = table[row_start : row_start + n_seeds]
        for bval, entries in target_bytes.items():
            pos = row_bytes.find(bval)
            while pos != -1:
                h_list = raw_hits[pos]
                if h_list is None:
                    h_list = []
                    raw_hits[pos] = h_list
                for sp, w in entries:
                    scores[pos] += w
                    hit_counts[pos] += 1
                    alloc_counts[pos] += is_alloc
                    h_list.append((nid, sp, w))
                    if track_reqs and by_id_w is not None and by_id_c is not None:
                        wm = by_id_w[pos]
                        if wm is None:
                            wm = {}
                            by_id_w[pos] = wm
                        cm = by_id_c[pos]
                        if cm is None:
                            cm = {}
                            by_id_c[pos] = cm
                        wm[sp.id] = wm.get(sp.id, 0.0) + w
                        cm[sp.id] = cm.get(sp.id, 0) + 1
                pos = row_bytes.find(bval, pos + 1)

    matched: list[tuple[float, int, int, int, int]] = []
    for off, sc in enumerate(scores):
        if sc <= 0 and not (track_reqs and hit_counts[off] > 0):
            continue
        if track_reqs and by_id_w is not None and by_id_c is not None:
            w_map = by_id_w[off] or {}
            c_map = by_id_c[off] or {}
            if any(w_map.get(rq.id, 0.0) + 1e-9 < rq.min_weight or c_map.get(rq.id, 0) < rq.min_count for rq in reqs):
                continue
        matched.append((sc, hit_counts[off], alloc_counts[off], -seeds[off], off))

    matched.sort(reverse=True)
    candidates: list[dict[str, Any]] = []
    for sc, hcnt, alloc_hcnt, _neg_s, off in matched[:top_k]:
        hits = [enrich_hit(nid, sp, w, node_meta, lang) for nid, sp, w in (raw_hits[off] or ())]
        candidates.append(
            {
                "seed": seeds[off],
                "lutScore": round(sc, 4),
                "hitCount": hcnt,
                "allocatedHitCount": alloc_hcnt,
                "notableHits": hits,
            }
        )
    return {"method": "python_flat_lut", "seedCount": n_seeds, "matchedSeeds": len(matched), "candidates": candidates}


def _scan_via_prng_rpc(
    worker: Any,
    jewel_name: str,
    jtype: int,
    seeds: Sequence[int],
    specs: Sequence[NotableTargetSpec],
    catalog: LegionPassiveCatalog,
    scope_info: dict[str, Any],
    top_k: int,
    lang: str,
) -> dict[str, Any] | None:
    """Slim-install fallback: execute `timeless_prng_notable_scan` inside LuaJIT (< 0.05s)."""
    desired_payload: list[dict[str, Any]] = []
    total_payload: dict[str, Any] | None = None
    spec_by_id = {sp.id: sp for sp in specs}
    for sp in specs:
        if sp.entry.kind == "total":
            ts = TOTAL_STAT_SPECS[jtype]
            total_payload = {
                "id": sp.id,
                "memberGids": [catalog.by_id[m].global_id for m in ts["member_ids"] if m in catalog.by_id],
                "baseScore": sp.primary_weight * (
                    ts["small_attr"] * scope_info["smallAttrCount"] + ts["small_other"] * scope_info["smallOtherCount"]
                ),
                "notableWeight": sp.primary_weight * ts["notable_bonus"],
                "minWeight": sp.min_weight,
                "minCount": sp.min_count,
            }
        else:
            idx1 = sp.entry.stat_indices[0] if sp.entry.stat_indices else 1
            idx2 = sp.entry.stat_indices[1] if len(sp.entry.stat_indices) >= 2 else 0
            desired_payload.append(
                {
                    "id": sp.id,
                    "globalId": sp.entry.global_id,
                    "w1": sp.primary_weight,
                    "w2": sp.secondary_weight,
                    "idx1": idx1,
                    "idx2": idx2,
                    "minWeight": sp.min_weight,
                    "minCount": sp.min_count,
                }
            )
    resp = worker.call(
        "timeless_prng_notable_scan",
        {
            "jewel": jewel_name,
            "jewelType": jtype,
            "seedMin": seeds[0],
            "seedMax": seeds[-1],
            "seedStep": (seeds[1] - seeds[0]) if len(seeds) > 1 else 1,
            "nodes": [r["id"] for r in scope_info["scanNodes"]],
            "allocatedNodes": [r["id"] for r in scope_info["scanNodes"] if r.get("allocated")],
            "desired": desired_payload,
            "totalSpec": total_payload,
            "topK": top_k,
        },
        timeout=60.0,
    )
    if not isinstance(resp, dict) or not resp.get("supported"):
        return None
    node_meta = scope_info["nodeMeta"]
    candidates: list[dict[str, Any]] = []
    for item in resp.get("candidates") or []:
        hits = []
        alloc_hcnt = 0
        for h in item.get("hits") or []:
            nid = int(h["nodeId"])
            sp = spec_by_id.get(str(h["id"]))
            if sp is None:
                continue
            if (node_meta.get(nid) or {}).get("allocated"):
                alloc_hcnt += 1
            rolls = [int(x) for x in (h.get("rolls") or [])] or None
            hits.append(enrich_hit(nid, sp, float(h.get("weight") or 0.0), node_meta, lang, rolls))
        candidates.append(
            {
                "seed": int(item["seed"]),
                "lutScore": round(float(item.get("score") or 0.0), 4),
                "hitCount": int(item.get("hitCount") or len(hits)),
                "allocatedHitCount": alloc_hcnt,
                "notableHits": hits,
            }
        )
    return {
        "method": "lua_prng_scan",
        "seedCount": int(resp.get("seedCount") or len(seeds)),
        "matchedSeeds": int(resp.get("matchedSeeds") or len(candidates)),
        "candidates": candidates,
    }


def scan_notables_for_socket(
    *,
    jewel_name: str,
    seeds: Sequence[int],
    socket: int,
    raw_notables: Sequence[str],
    game_dir: Path,
    tree_nodes: dict[Any, Any],
    allocated_set: set[int],
    xml: str = "",
    code: str = "",
    conquered_ids: set[int] | None = None,
    tree_version: str = "",
    notable_scope: str = "auto",
    top_k: int = 30,
    runtime_dir: Path | str | None = None,
    worker: Any = None,
) -> dict[str, Any]:
    """Run Stage 1 instant pure-LUT notable screening for one socket, returning ranked candidates."""
    t0 = time.perf_counter()
    jtype = JEWEL_TYPE_IDS.get(jewel_name)
    if jtype is None or jtype > 6:
        raise ValueError(
            f"Notable LUT screening supports Legion/Heroic jewels (types 1-6); got {jewel_name!r}."
        )
    specs, catalog = parse_notable_specs(raw_notables, jewel_name, game_dir)
    lang = current_lang(Path(runtime_dir) if runtime_dir else None)
    granted = _extract_allocated_notable_names(xml, code)
    scope_info = collect_socket_radius_nodes(
        socket,
        jtype,
        tree_nodes=tree_nodes,
        allocated_set=allocated_set,
        granted_names=granted,
        conquered_ids=conquered_ids or set(),
        tree_version=tree_version,
        notable_scope=notable_scope,
    )

    stem = LUT_STEMS.get(jewel_name, FLAT_TABLES.get(jewel_name, jewel_name.replace(" ", "")))
    scan_res: dict[str, Any] | None = None
    table = load_local_lut_bytes(game_dir, stem, runtime_dir=runtime_dir)
    if table is not None:
        mapping = load_full_node_mapping(game_dir)
        if 2 <= jtype <= 6 and len(table) == mapping["sizeNotable"] * len(seeds):
            scan_res = _scan_flat_lut(jtype, seeds, table, mapping, specs, catalog, scope_info, top_k, lang)
        elif jtype == 1:
            scan_res = scan_gv_lut(seeds, table, mapping, specs, scope_info, top_k, lang)

    if scan_res is None and worker is not None:
        scan_res = _scan_via_prng_rpc(worker, jewel_name, jtype, seeds, specs, catalog, scope_info, top_k, lang)

    if scan_res is None:
        raise RuntimeError(
            f"No local LUT ({stem}.bin/.zip) or PRNG scanner available for {jewel_name}; "
            "ensure PoB's TimelessJewelData or PRNG runtime is present."
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "method": scan_res["method"],
        "lutSeconds": round(elapsed_ms / 1000.0, 4),
        "lutMilliseconds": elapsed_ms,
        "scopeRequested": scope_info["scopeRequested"],
        "scopeUsed": scope_info["scopeUsed"],
        "scannedNodeCount": len(scope_info["scanNodes"]),
        "allocatedNotableCount": scope_info["allocatedNotableCount"],
        "radiusNotableCount": scope_info["radiusNotableCount"],
        "targets": [sp.to_dict(lang) for sp in specs],
        "seedCount": scan_res["seedCount"],
        "matchedSeeds": scan_res["matchedSeeds"],
        "candidates": scan_res["candidates"],
    }


def build_notable_outcomes(
    candidates: Sequence[dict[str, Any]],
    pob_stats_by_seed: dict[int, dict[str, Any]] | None,
    *,
    stat: str,
    top: int,
) -> list[dict[str, Any]]:
    """Combine Stage 1 LUT hit metadata with optional Stage 2 headless PoB stats and rank."""
    outcomes: list[dict[str, Any]] = []
    for cand in candidates:
        seed = int(cand["seed"])
        hits = list(cand.get("notableHits") or [])
        transformed = [
            f"{h.get('nameZh') or h.get('name')}@{h.get('treeNodeNameZh') or h.get('treeNodeName')}"
            + ("" if h.get("allocated") else " [unalloc]")
            for h in hits
        ]
        stats = (pob_stats_by_seed or {}).get(seed) or {}
        outcomes.append(
            {
                "stats": stats,
                "seeds": [seed],
                "lutScore": cand["lutScore"],
                "hitCount": cand["hitCount"],
                "allocatedHitCount": cand["allocatedHitCount"],
                "notableHits": hits,
                "transformedNotables": transformed,
            }
        )
    if pob_stats_by_seed:
        outcomes.sort(
            key=lambda o: (
                float(o["lutScore"]),
                _stat_rank_key((o.get("stats") or {}).get(stat)),
                _stat_rank_key((o.get("stats") or {}).get("CombinedDPS")),
                int(o["allocatedHitCount"]),
                -int(o["seeds"][0]),
            ),
            reverse=True,
        )
    return outcomes[:top]


def run_notable_stage2(
    *,
    candidates: Sequence[dict[str, Any]],
    lut_only: bool,
    run_seeds: Callable[[Sequence[int]], dict[int, dict[str, Any]]],
    stat: str,
    top: int,
) -> tuple[list[dict[str, Any]], int]:
    """Run Stage 2 PoB evaluation on LUT candidates (unless `lut_only`), returning `(outcomes, calculated)`."""
    if lut_only or not candidates:
        return build_notable_outcomes(candidates, None, stat=stat, top=top), 0
    cand_seeds = [int(c["seed"]) for c in candidates]
    stats_map = run_seeds(cand_seeds)
    return build_notable_outcomes(candidates, stats_map, stat=stat, top=top), len(stats_map)


def execute_notable_socket_search(
    engine: Any,
    socket: int,
    ctx: dict[str, Any],
    removed: list[dict[str, Any]],
    slot: str,
    clear: list[str],
    started: float,
    *,
    clean_stats_fn: Callable[[dict[str, Any]], dict[str, Any]],
    build_radius_fn: Callable[..., dict[str, Any]],
    resolve_budget_fn: Callable[[int], dict[str, Any]],
    default_workers_fn: Callable[[], int],
) -> dict[str, Any]:
    """Execute Stage 1 LUT screening + Stage 2 headless PoB verification for one socket."""
    import threading

    from .resources import resolve_worker_budget

    name, jewel, gd, tpl = ctx["name"], ctx["jewel"], ctx["gd"], ctx["tpl"]
    seeds = list(jewel["seeds"])
    tree_state = ctx.get("treeState") or engine.first.worker.call("get_tree_state", {}, timeout=60)
    baseline = {} if engine.lut_only else clean_stats_fn(engine.first.read())
    get_tree = getattr(engine.first.worker, "get_cached_tree_data", None)
    tree_nodes = (get_tree(tree_state.get("treeVersion")) or {}).get("nodes") or {} if callable(get_tree) else {}
    radius_summary = build_radius_fn(engine.first, socket, jewel, tree_state, engine.xml, engine.code, gd)

    cand_limit = engine.lut_candidates if engine.lut_candidates is not None else max(engine.top * 3, 30)
    scan = scan_notables_for_socket(
        jewel_name=name, seeds=seeds, socket=socket, raw_notables=engine.notables,
        game_dir=gd, tree_nodes=tree_nodes, allocated_set=ctx["alloc"],
        xml=engine.xml, code=engine.code, tree_version=str(tree_state.get("treeVersion") or ""),
        notable_scope=engine.notable_scope, top_k=max(engine.top, cand_limit),
        runtime_dir=engine.runtime_dir, worker=engine.first.worker,
    )
    candidates = scan["candidates"]
    engine.say(
        f"LUT screened {scan['seedCount']:,} seeds in {scan['lutMilliseconds']:.1f}ms "
        f"({scan['matchedSeeds']:,} matched; top {len(candidates)} selected)"
    )

    if engine.lut_only or not candidates:
        budget = resolve_worker_budget(engine.workers, 1, auto_fn=default_workers_fn, probe_memory=False)
        budget["workers"] = 0 if engine.lut_only else 1
        if engine.lut_only:
            budget["limitReason"] = "lut_only"
        outcomes, calculated = run_notable_stage2(
            candidates=candidates, lut_only=True, run_seeds=lambda _s: {}, stat=engine.stat, top=engine.top
        )
        nw = budget["workers"]
    else:
        budget = resolve_budget_fn(len(candidates))
        nw = budget["workers"]
        engine.say(f"evaluating {len(candidates)} LUT candidates in headless PoB on {nw} engines")

        def _eval_seeds(seed_list: Sequence[int]) -> dict[int, dict[str, Any]]:
            s_groups = {str(s).encode(): [int(s)] for s in seed_list}
            res_map: dict[bytes, dict[str, Any]] = {}
            engine._run_batch(list(s_groups), s_groups, {}, res_map, nw, tpl, slot, clear, threading.Lock())
            return {int(k.decode()): v for k, v in res_map.items()}

        outcomes, calculated = run_notable_stage2(
            candidates=candidates, lut_only=False, run_seeds=_eval_seeds, stat=engine.stat, top=engine.top
        )

    estimate = {
        "method": "notableLut",
        "lutOnly": engine.lut_only,
        "lutMethod": scan["method"],
        "lutSeconds": scan["lutSeconds"],
        "lutMilliseconds": scan["lutMilliseconds"],
        "matchedSeeds": scan["matchedSeeds"],
        "candidatesEvaluated": calculated,
        "maxError": None,
    }
    return {
        "cutoff": None, "jewel": name, "conqueror": engine.conqueror, "socket": socket, "mods": list(engine.mods),
        "removed": removed, "stat": engine.stat, "seedCount": len(seeds), "groupCount": scan["matchedSeeds"],
        "calculated": calculated, "estimate": estimate, "seedNodes": [], "radiusSummary": radius_summary,
        "notableScan": {k: v for k, v in scan.items() if k != "candidates"},
        "workers": nw, "workerBudget": budget, "baseline": baseline, "outcomes": outcomes,
        "selfCheck": {"checked": 0, "mismatches": []}, "seconds": round(time.time() - started, 2),
    }
