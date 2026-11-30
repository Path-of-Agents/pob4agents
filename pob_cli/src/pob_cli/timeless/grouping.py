"""PRNG and flat-LUT seed grouping helpers for `TimelessSearchEngine`."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from .lut import (
    FLAT_TABLES,
    JEWEL_TYPE_IDS,
    LUT_STEMS,
    group_seeds,
    load_node_index,
    load_table,
)
from .worker import (
    Engine,
    _seed_nodes,
    _used_tree_nodes,
    ensure_lut_files,
)

_MIN_PRNG_SHORTLIST = 200


def _group_via_prng(
    first: Engine,
    name: str,
    socket: int,
    seeds: Sequence[int],
    xml: str,
    code: str,
    game_dir: Path,
    state: dict[str, Any] | None = None,
) -> tuple[dict[bytes, list[int]], list[int], bool, bytes] | None:
    jtype = JEWEL_TYPE_IDS.get(name)
    if jtype is None:
        return None
    if state is None:
        state = first.worker.call("get_tree_state", {}, timeout=60)
    used_nodes = _used_tree_nodes(first.worker, state, xml, code=code or getattr(first, "code", ""))
    conquered = {int(k) for k, v in (state.get("overrides") or {}).items() if v.get("why") == "conquered"}
    used_set = set(used_nodes)
    if 2 <= jtype <= 6:
        try:
            idx = load_node_index(game_dir)
            q_nodes = sorted(n for n in (conquered & used_set) if n in idx)
        except Exception:
            q_nodes = sorted(conquered & used_set)
    else:
        q_nodes = sorted(conquered & used_set) if jtype == 1 else []
    resp = first.worker.call(
        "timeless_prng_group_hashes",
        {
            "jewel": name, "jewelType": jtype, "socketId": socket, "nodes": q_nodes, "usedNodes": used_nodes,
            "seedMin": seeds[0], "seedMax": seeds[-1], "seedStep": (seeds[1] - seeds[0]) if len(seeds) > 1 else 1,
        },
        timeout=60.0,
    )
    if not isinstance(resp, dict) or not resp.get("supported"):
        return None
    additive = bool(resp.get("additive"))
    nodes = [int(x) for x in (resp.get("nodes") or [])]
    groups: dict[bytes, list[int]] = {}
    seed0_sig = b""
    for item in resp.get("groups") or []:
        raw_sig = str(item.get("sig") or "")
        sig = bytes.fromhex(raw_sig) if additive else raw_sig.encode("utf-8")
        members = [int(s) for s in (item.get("seeds") or [])]
        if members:
            groups[sig] = members
            if members[0] == seeds[0]:
                seed0_sig = sig
    return (groups, nodes, additive, seed0_sig) if groups else None


def _fetch_lut(game_dir: Path, stem: str, runtime_dir: Path | str | None) -> tuple[Path | None, str]:
    try:
        return ensure_lut_files(game_dir, stem, runtime_dir=runtime_dir), ""
    except Exception as exc:
        return None, str(exc).strip() or type(exc).__name__


def _resolve_seed_groups(
    first: Engine,
    name: str,
    socket: int,
    seeds: Sequence[int],
    xml: str,
    code: str,
    game_dir: Path,
    runtime_dir: Path | str | None,
    state: dict[str, Any] | None = None,
) -> tuple[dict[bytes, list[int]], list[int], bool, bytes, bool]:
    prng_active = bool((getattr(first.worker, "caps", None) or {}).get("timelessPrng"))
    unsupported = False
    if prng_active:
        try:
            grouped = _group_via_prng(first, name, socket, seeds, xml, code, game_dir, state=state)
        except Exception:
            grouped, state = None, None
            first.reset()
            if seeds:
                first.stats(seeds[0])
        else:
            unsupported = grouped is None
        if grouped is not None:
            return (*grouped, True)
    if name in FLAT_TABLES:
        lut_dir, why = _fetch_lut(game_dir, FLAT_TABLES[name], runtime_dir)
        idx = load_node_index(game_dir)
        tbl = load_table(game_dir, FLAT_TABLES[name], runtime_dir=runtime_dir, cache_dir=lut_dir, missing_reason=why)
        if len(tbl) != len(idx) * len(seeds):
            raise ValueError(f"{name} lookup table has an unexpected size for its seed range.")
        nodes = _seed_nodes(first, xml, idx, code=code, state=state)
        return group_seeds(seeds, tbl, idx, nodes), nodes, True, bytes(tbl[idx[n] * len(seeds)] for n in nodes), False
    if prng_active:
        stem = LUT_STEMS.get(name, name.replace(" ", ""))
        lut_dir, why = _fetch_lut(game_dir, stem, runtime_dir)
        if lut_dir is None and unsupported:
            raise RuntimeError(f"{name} needs PoB's {stem} lookup table on this build, and it is unavailable: {why}")
    return {str(s).encode(): [s] for s in seeds}, [], False, str(seeds[0]).encode(), False


def _shortlist_non_additive_groups(
    first: Engine, name: str, socket: int, stat: str, top: int,
    groups: dict[bytes, list[int]], seed0_sig: bytes, say: Callable[[str], None],
) -> list[bytes] | None:
    jtype = JEWEL_TYPE_IDS.get(name)
    tk = max(top * 4, _MIN_PRNG_SHORTLIST)
    if jtype is None or len(groups) <= tk:
        return None
    try:
        resp = first.worker.call(
            "timeless_prng_search",
            {"jewel": name, "jewelType": jtype, "socketId": socket, "stat": stat, "top": min(sum(len(v) for v in groups.values()), tk * 4)},
            timeout=60.0,
        )
    except Exception:
        return None
    top_seeds = (resp or {}).get("topSeeds") if isinstance(resp, dict) else None
    if not top_seeds:
        return None
    by_seed = {s: sig for sig, members in groups.items() for s in members}
    selected: list[bytes] = []
    seen: set[bytes] = set()
    for entry in top_seeds:
        if isinstance(entry, dict) and entry.get("seed") is not None:
            sig = by_seed.get(int(entry["seed"]))
            if sig is not None and sig not in seen:
                seen.add(sig)
                selected.append(sig)
                if len(selected) >= tk:
                    break
    if not selected:
        return None
    if seed0_sig in groups and seed0_sig not in seen and len(selected) < tk:
        selected.append(seed0_sig)
    say(f"shortlisted {len(selected)} of {len(groups)} groups with PoB's timeless weight finder; calculating them")
    return selected
