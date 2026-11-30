"""Markdown formatters for `pob timeless list` and `pob timeless search` (P0 budget + P1 LUT notables)."""

from __future__ import annotations

import math
from typing import Any

from .primitives import fmt_num, render_table


def _pct(new: Any, old: Any) -> str:
    """Format finite percentage delta between two PoB stats, or '-' when non-finite/unavailable."""
    if isinstance(new, bool) or isinstance(old, bool):
        return "-"
    if not isinstance(new, (int, float)) or not isinstance(old, (int, float)):
        return "-"
    if not (math.isfinite(new) and math.isfinite(old)) or old == 0:
        return "-"
    return f"{((new - old) / abs(old)) * 100.0:+.1f}%"


def _seed_preview(seeds: list[int], limit: int = 6, conqueror: str | None = None) -> str:
    if not seeds:
        return "-"
    head = ", ".join(str(s) for s in seeds[:limit])
    preview = f"{head} ..." if len(seeds) > limit else head
    return f"[{conqueror}] {preview}" if conqueror else preview


def _notable_preview(entries: list[dict[str, Any]], limit: int = 6) -> str:
    if not entries:
        return "none"
    parts = [f"{n.get('nameZh') or n.get('name')} ({n.get('id')})" for n in entries[:limit]]
    return f"{', '.join(parts)} ..." if len(entries) > limit else ", ".join(parts)


def _format_radius_summary_line(res: dict[str, Any]) -> str | None:
    radius = res.get("radiusSummary")
    if not isinstance(radius, dict):
        return None
    alloc = list(radius.get("allocatedNotables") or [])
    unalloc = list(radius.get("unallocatedNotables") or [])
    if not alloc and not unalloc:
        return None
    return (
        f"> Radius notables — allocated (0 extra points, {len(alloc)}): {_notable_preview(alloc)} | "
        f"unallocated in radius ({len(unalloc)}): {_notable_preview(unalloc)}"
    )


def _format_worker_clause(res: dict[str, Any]) -> str:
    workers = res.get("workers")
    if workers is None:
        workers = 1
    budget = res.get("workerBudget")
    if not isinstance(budget, dict):
        return f"{workers} engines"
    reason = str(budget.get("limitReason") or "")
    avail_gb = budget.get("availableMemoryGb")
    parts: list[str] = []
    if reason:
        parts.append(f"limit: {reason}")
    if isinstance(avail_gb, (int, float)):
        parts.append(f"{avail_gb:.1f} GB RAM avail")
    suffix = f" ({', '.join(parts)})" if parts else ""
    return f"{workers} engines{suffix}"


def _format_hits_cell(outcome: dict[str, Any], limit: int = 4) -> str:
    hits = outcome.get("notableHits") or []
    if not hits:
        return "-"
    parts: list[str] = []
    for h in hits[:limit]:
        nm = h.get("nameZh") or h.get("name") or h.get("id")
        tn = h.get("treeNodeNameZh") or h.get("treeNodeName") or str(h.get("nodeId"))
        tag = "" if h.get("allocated") else " [unalloc]"
        rolls = h.get("rolls")
        rtxt = f" ({'/'.join(str(r) for r in rolls)})" if rolls else ""
        parts.append(f"{nm}{rtxt} @ {tn}{tag}")
    if len(hits) > limit:
        parts.append(f"+{len(hits) - limit} more")
    return "; ".join(parts)


def _format_list_markdown(info: dict[str, Any], target: str) -> str:
    jewels = info.get("jewels") or []
    sockets = info.get("sockets") or []
    lines = [
        "### Timeless Jewels",
        render_table(
            ["Jewel", "Local Name", "Seeds", "Conquerors", "Search"],
            [
                [
                    j.get("name"),
                    j.get("nameLocal"),
                    fmt_num(j.get("seeds")),
                    ", ".join(j.get("conquerors") or []),
                    "grouped" if j.get("grouped") else "every seed",
                ]
                for j in jewels
            ],
        ),
        f"\n### Allocated Jewel Sockets (`{target}`)",
        render_table(
            ["--socket", "Near", "Local Name"],
            [[s.get("nodeId"), s.get("label"), s.get("labelLocal")] for s in sockets],
        ),
    ]
    return "\n".join(lines)


def _format_notable_search_markdown(res: dict[str, Any], stat: str, top: int) -> str:
    scan = res.get("notableScan") or {}
    est = res.get("estimate") or {}
    lut_only = bool(est.get("lutOnly"))
    base = res.get("baseline") or {}
    outcomes = (res.get("outcomes") or [])[:top]
    extra_stat = stat not in ("CombinedDPS", "TotalEHP", "Life")

    target_parts = [
        f"`{t.get('id')}` ({t.get('nameZh') or t.get('name')}, w={t.get('primaryWeight'):g})"
        for t in (scan.get("targets") or [])
    ]
    lut_ms = scan.get("lutMilliseconds")
    lut_time = f"{lut_ms:.1f}ms" if isinstance(lut_ms, (int, float)) else f"{scan.get('lutSeconds', 0)}s"
    mode_tag = "LUT-only" if lut_only else f"LUT {lut_time} + PoB {int(res.get('calculated') or 0)} seeds on {_format_worker_clause(res)}"

    lines = [
        f"### Timeless Notable Search: `{res.get('jewel')}` ({res.get('conqueror')}) at socket `{res.get('socket')}` - "
        f"{int(res.get('seedCount') or 0):,} seeds screened ({int(scan.get('matchedSeeds') or 0):,} matched), "
        f"{mode_tag} in {res.get('seconds')}s",
        f"> Scope: `{scan.get('scopeUsed')}` ({int(scan.get('scannedNodeCount') or 0)} nodes scanned; "
        f"allocated={int(scan.get('allocatedNotableCount') or 0)}, radius={int(scan.get('radiusNotableCount') or 0)}) | "
        f"Targets: {', '.join(target_parts)}",
    ]
    radius_line = _format_radius_summary_line(res)
    if radius_line:
        lines.append(radius_line)
    for warn in (res.get("workerBudget") or {}).get("warnings") or []:
        lines.append(f"> [WARN] {warn}")

    if lut_only:
        headers = ["#", "Seed", "LUT Score", "Hits", "Matched Notables"]
        rows = [
            [
                idx,
                _seed_preview(o.get("seeds") or [], limit=1, conqueror=o.get("conqueror")),
                f"{float(o.get('lutScore') or 0):g}",
                f"{int(o.get('hitCount') or 0)} ({int(o.get('allocatedHitCount') or 0)} alloc)",
                _format_hits_cell(o),
            ]
            for idx, o in enumerate(outcomes, 1)
        ]
    elif extra_stat:
        headers = ["#", "Seed", "LUT Score", stat, "vs now", "Combined DPS", "vs now", "Total EHP", "vs now", "Matched Notables"]
        rows = [[
            "now", "-", "-", fmt_num(base.get(stat)), "", fmt_num(base.get("CombinedDPS")), "",
            fmt_num(base.get("TotalEHP")), "", "socket as loaded",
        ]]
        for idx, o in enumerate(outcomes, 1):
            s = o.get("stats") or {}
            rows.append([
                idx, _seed_preview(o.get("seeds") or [], limit=1, conqueror=o.get("conqueror")),
                f"{float(o.get('lutScore') or 0):g}",
                fmt_num(s.get(stat)), _pct(s.get(stat), base.get(stat)),
                fmt_num(s.get("CombinedDPS")), _pct(s.get("CombinedDPS"), base.get("CombinedDPS")),
                fmt_num(s.get("TotalEHP")), _pct(s.get("TotalEHP"), base.get("TotalEHP")),
                _format_hits_cell(o),
            ])
    else:
        headers = ["#", "Seed", "LUT Score", "Combined DPS", "vs now", "Total EHP", "vs now", "Matched Notables"]
        rows = [[
            "now", "-", "-", fmt_num(base.get("CombinedDPS")), "",
            fmt_num(base.get("TotalEHP")), "", "socket as loaded",
        ]]
        for idx, o in enumerate(outcomes, 1):
            s = o.get("stats") or {}
            rows.append([
                idx, _seed_preview(o.get("seeds") or [], limit=1, conqueror=o.get("conqueror")),
                f"{float(o.get('lutScore') or 0):g}",
                fmt_num(s.get("CombinedDPS")), _pct(s.get("CombinedDPS"), base.get("CombinedDPS")),
                fmt_num(s.get("TotalEHP")), _pct(s.get("TotalEHP"), base.get("TotalEHP")),
                _format_hits_cell(o),
            ])

    if not outcomes:
        lines.append("\n> No seeds matched all target notable weights / minimum constraints in this scope (try `--notable-scope radius` or relax minimums).")
    else:
        lines.append(render_table(headers, rows))

    for other in res.get("removed") or []:
        lines.append(
            f"\n> `{other.get('jewel')}` at socket `{other.get('socket')}` was taken out for this search: "
            "the game allows one Historic jewel."
        )
    if lut_only:
        lines.append("\n> LUT-only mode (`--lut-only`): headless PoB DPS/EHP calculation was skipped; omit `--lut-only` to verify exact ΔDPS/ΔEHP.")
    return "\n".join(lines)


def _format_multi_search_markdown(res: dict[str, Any], stat: str, top: int) -> str:
    base = res.get("baseline") or {}
    top_seeds = (res.get("topSeeds") or [])[:top]
    has_lut = "notableScan" in res
    lut_only = bool((res.get("notableScan") or {}).get("lutOnly"))
    extra_stat = stat not in ("CombinedDPS", "TotalEHP", "Life")

    if has_lut and lut_only:
        headers = ["#", "Socket", "Seed", "LUT Score", "Hits", "Matched Notables"]
        rows: list[list[Any]] = []
        for idx, item in enumerate(top_seeds, 1):
            sock_txt = f"{item.get('socket')} ({item['socketLabel']})" if item.get("socketLabel") else str(item.get("socket"))
            rows.append([
                idx, sock_txt, _seed_preview(item.get("seeds") or [], limit=1, conqueror=item.get("conqueror")),
                f"{float(item.get('lutScore') or 0):g}", int(item.get("hitCount") or 0), _format_hits_cell(item),
            ])
    elif has_lut and extra_stat:
        headers = ["#", "Socket", "Seed", "LUT Score", stat, "vs now", "Combined DPS", "vs now", "Total EHP", "vs now", "Matched Notables"]
        rows = [
            ["now", "-", "-", "-", fmt_num(base.get(stat)), "", fmt_num(base.get("CombinedDPS")), "", fmt_num(base.get("TotalEHP")), "", "build as loaded"]
        ]
        for idx, item in enumerate(top_seeds, 1):
            s = item.get("stats") or {}
            sock_txt = f"{item.get('socket')} ({item['socketLabel']})" if item.get("socketLabel") else str(item.get("socket"))
            rows.append([
                idx, sock_txt, _seed_preview(item.get("seeds") or [], limit=1, conqueror=item.get("conqueror")),
                f"{float(item.get('lutScore') or 0):g}",
                fmt_num(s.get(stat)), _pct(s.get(stat), base.get(stat)),
                fmt_num(s.get("CombinedDPS")), _pct(s.get("CombinedDPS"), base.get("CombinedDPS")),
                fmt_num(s.get("TotalEHP")), _pct(s.get("TotalEHP"), base.get("TotalEHP")),
                _format_hits_cell(item),
            ])
    elif has_lut:
        headers = ["#", "Socket", "Seed", "LUT Score", "Combined DPS", "vs now", "Total EHP", "vs now", "Matched Notables"]
        rows = [
            ["now", "-", "-", "-", fmt_num(base.get("CombinedDPS")), "", fmt_num(base.get("TotalEHP")), "", "build as loaded"]
        ]
        for idx, item in enumerate(top_seeds, 1):
            s = item.get("stats") or {}
            sock_txt = f"{item.get('socket')} ({item['socketLabel']})" if item.get("socketLabel") else str(item.get("socket"))
            rows.append([
                idx, sock_txt, _seed_preview(item.get("seeds") or [], limit=1, conqueror=item.get("conqueror")),
                f"{float(item.get('lutScore') or 0):g}",
                fmt_num(s.get("CombinedDPS")), _pct(s.get("CombinedDPS"), base.get("CombinedDPS")),
                fmt_num(s.get("TotalEHP")), _pct(s.get("TotalEHP"), base.get("TotalEHP")),
                _format_hits_cell(item),
            ])
    elif extra_stat:
        headers = ["#", "Socket", stat, "vs now", "Combined DPS", "vs now", "Total EHP", "vs now", "Life", "Seeds", "Seed numbers"]
        rows = [
            ["now", "-", fmt_num(base.get(stat)), "", fmt_num(base.get("CombinedDPS")), "", fmt_num(base.get("TotalEHP")), "", fmt_num(base.get("Life")), "-", "build as loaded"]
        ]
        for idx, item in enumerate(top_seeds, 1):
            s = item.get("stats") or {}
            seeds = item.get("seeds") or []
            sock_txt = f"{item.get('socket')} ({item['socketLabel']})" if item.get("socketLabel") else str(item.get("socket"))
            rows.append([
                idx, sock_txt, fmt_num(s.get(stat)), _pct(s.get(stat), base.get(stat)),
                fmt_num(s.get("CombinedDPS")), _pct(s.get("CombinedDPS"), base.get("CombinedDPS")),
                fmt_num(s.get("TotalEHP")), _pct(s.get("TotalEHP"), base.get("TotalEHP")),
                fmt_num(s.get("Life")), len(seeds), _seed_preview(seeds, conqueror=item.get("conqueror")),
            ])
    else:
        headers = ["#", "Socket", "Combined DPS", "vs now", "Total EHP", "vs now", "Life", "Seeds", "Seed numbers"]
        rows = [
            ["now", "-", fmt_num(base.get("CombinedDPS")), "", fmt_num(base.get("TotalEHP")), "", fmt_num(base.get("Life")), "-", "build as loaded"]
        ]
        for idx, item in enumerate(top_seeds, 1):
            s = item.get("stats") or {}
            seeds = item.get("seeds") or []
            sock_txt = f"{item.get('socket')} ({item['socketLabel']})" if item.get("socketLabel") else str(item.get("socket"))
            rows.append([
                idx, sock_txt, fmt_num(s.get("CombinedDPS")), _pct(s.get("CombinedDPS"), base.get("CombinedDPS")),
                fmt_num(s.get("TotalEHP")), _pct(s.get("TotalEHP"), base.get("TotalEHP")),
                fmt_num(s.get("Life")), len(seeds), _seed_preview(seeds, conqueror=item.get("conqueror")),
            ])

    sockets = res.get("sockets") or []
    sock_str = ", ".join(str(s) for s in sockets)
    lines = [
        f"### Timeless Multi-Socket Search: `{res.get('jewel')}` ({res.get('conqueror')}) across sockets "
        f"`[{sock_str}]` - {int(res.get('calculatedTotal') or 0):,} groups calculated on "
        f"{_format_worker_clause(res)} in {res.get('seconds')}s, ranked by `{stat}`",
        render_table(headers, rows),
    ]
    for sock_res in res.get("socketResults") or []:
        lines.append("\n" + _format_search_markdown(sock_res, stat, min(top, 5)))
    return "\n".join(lines)


def _format_search_markdown(res: dict[str, Any], stat: str, top: int) -> str:
    if "socketResults" in res:
        return _format_multi_search_markdown(res, stat, top)
    if "notableScan" in res:
        return _format_notable_search_markdown(res, stat, top)

    base = res.get("baseline") or {}
    outcomes = res.get("outcomes") or []
    est = res.get("estimate")
    shown = outcomes if est else outcomes[:top]
    extra_stat = stat not in ("CombinedDPS", "TotalEHP", "Life")

    if extra_stat:
        headers = ["#", stat, "vs now", "Combined DPS", "vs now", "Total EHP", "vs now", "Life", "Seeds", "Seed numbers"]
        rows: list[list[Any]] = [[
            "now", fmt_num(base.get(stat)), "", fmt_num(base.get("CombinedDPS")), "",
            fmt_num(base.get("TotalEHP")), "", fmt_num(base.get("Life")), "-", "socket as loaded",
        ]]
        for idx, outcome in enumerate(shown, 1):
            s = outcome.get("stats") or {}
            seeds = outcome.get("seeds") or []
            rows.append([
                idx, fmt_num(s.get(stat)), _pct(s.get(stat), base.get(stat)),
                fmt_num(s.get("CombinedDPS")), _pct(s.get("CombinedDPS"), base.get("CombinedDPS")),
                fmt_num(s.get("TotalEHP")), _pct(s.get("TotalEHP"), base.get("TotalEHP")),
                fmt_num(s.get("Life")), len(seeds), _seed_preview(seeds, conqueror=outcome.get("conqueror")),
            ])
    else:
        headers = ["#", "Combined DPS", "vs now", "Total EHP", "vs now", "Life", "Seeds", "Seed numbers"]
        rows = [[
            "now", fmt_num(base.get("CombinedDPS")), "", fmt_num(base.get("TotalEHP")), "",
            fmt_num(base.get("Life")), "-", "socket as loaded",
        ]]
        for idx, outcome in enumerate(shown, 1):
            s = outcome.get("stats") or {}
            seeds = outcome.get("seeds") or []
            rows.append([
                idx, fmt_num(s.get("CombinedDPS")), _pct(s.get("CombinedDPS"), base.get("CombinedDPS")),
                fmt_num(s.get("TotalEHP")), _pct(s.get("TotalEHP"), base.get("TotalEHP")),
                fmt_num(s.get("Life")), len(seeds), _seed_preview(seeds, conqueror=outcome.get("conqueror")),
            ])

    seed_count = int(res.get("seedCount") or 0)
    group_count = int(res.get("groupCount") or 0)
    calculated = int(res.get("calculated") or 0)
    seconds = res.get("seconds")

    lines = [
        f"### Timeless Search: `{res.get('jewel')}` ({res.get('conqueror')}) at socket `{res.get('socket')}` - "
        f"{seed_count:,} seeds in {group_count:,} groups, {calculated:,} calculated on "
        f"{_format_worker_clause(res)} in {seconds}s, ranked by `{stat}`",
    ]
    radius_line = _format_radius_summary_line(res)
    if radius_line:
        lines.append(radius_line)
    for warn in (res.get("workerBudget") or {}).get("warnings") or []:
        lines.append(f"> [WARN] {warn}")
    lines.append(render_table(headers, rows))

    for other in res.get("removed") or []:
        lines.append(
            f"\n> `{other.get('jewel')}` at socket `{other.get('socket')}` was taken out for this search: "
            "the game allows one Historic jewel."
        )

    if est and est.get("method") == "weightShortlist":
        unique_groups = int(est.get("groupsTotal") or group_count)
        lines.append(
            f"\n> Ranked top {calculated} of {unique_groups} PRNG groups via weight shortlist "
            "(pass --exact only for exhaustive scan)."
        )
    elif est:
        max_err = est.get("maxError")
        if isinstance(max_err, (int, float)) and not isinstance(max_err, bool) and math.isfinite(max_err):
            err_text = f"{max_err * 100:.2f}%" if est.get("relative") else f"{max_err:.3g}"
        else:
            err_text = fmt_num(max_err)
        lines.append(
            f"\n> Rows are real PoB results. The other {max(0, group_count - calculated):,} groups were not "
            f"calculated: an estimate fitted on the calculated ones (error allowed for: {err_text}) puts none of them "
            f"in the top {top}. That is an estimate, not a proof; `--exact` calculates everything."
        )
    else:
        lines.append(
            f"\n> Exact search: all {calculated:,} of {group_count:,} seed groups were calculated by headless PoB."
        )

    check = res.get("selfCheck") or {}
    mismatches = check.get("mismatches") or []
    if mismatches:
        lines.append(
            f"\n> [WARN] Seeds {mismatches} differ from their group; please report this build and jewel."
        )

    return "\n".join(lines)
