# SPDX-License-Identifier: GPL-3.0-only
"""Click CLI entry points for `pob2 trade link|recommend`: PoB2-weighted trade2 links and upgrades (L4)."""

from __future__ import annotations

import json

import click

from .cli_common import (
    daemon_call_cli,
    emit_output,
    output_options,
    pob2_group,
    resolve_target_slot,
    target_option,
)
from .errors import DaemonRequestError
from .game_profile import stamp_game
from .guardrails import normalize_poe2_equipment_slot
from .trade import (
    PRICE_CURRENCIES,
    SESSION_HINT,
    STATUS_OPTIONS,
    JsonObj,
    ListingRow,
    QueryTooComplexError,
    SessionError,
    Trade2Client,
    apply_trade_filters,
    as_list,
    as_obj,
    candidate_count_body,
    compact_listing,
    count_candidates,
    drop_session_env,
    fetch_current_league,
    md_cell,
    pct_label,
    price_label,
    trade_item_text,
    trade_web_url,
    weighted_body,
    weighted_search_url,
)

_KERNEL_TIMEOUT_S = 300.0


def _render_link_md(res: JsonObj) -> str:
    lines = [
        f"### PoE2 市集加权搜索：{res['slot']}（{res['league']}）",
        f"- 当前装备：{res.get('equippedItem') or '-'}",
        f"- 权重来源：PoB2 `{res['stat']}` + TotalEHP×{res['ehpWeight']}",
        f"- 最低加权分：{res['minWeight'] if res.get('minWeight') is not None else '不设（只按权重排序）'}",
        f"- 候选校验：{_candidates_label(res.get('candidates'))}",
        *(
            [f"- 构筑没有勾选「计入 Full DPS」，已按全部启用技能合计：{'、'.join(map(str, skills))}"]
            if (skills := as_list(res.get("fullDpsSkills")))
            else []
        ),
        f"- [在浏览器打开（需登录官网）]({res['url']})：trade2 按 PoB2 权重从高到低排序",
        "",
        "| 词缀 | 权重 |",
        "|---|---|",
    ]
    for w in [as_obj(x) for x in as_list(res.get("weights"))]:
        weight = w.get("weight")
        shown = f"{weight:.2f}" if isinstance(weight, (int, float)) else "-"
        lines.append(f"| {w.get('label')} | {shown} |")
    lines += [f"\n> [WARN] {w}" for w in as_list(res.get("warnings"))]
    return "\n".join(lines)


def _candidates_label(total: object) -> str:
    if total is None:
        return "未校验"
    if total:
        return f"当前约 {total} 件同类别、带至少一条前 6 高权重词缀的挂单"
    return "**0 件**带前 6 高权重词缀的挂单，链接打开可能是空的（加权搜索还会计入其余词缀）"


def _weighted_filter_count(body: JsonObj) -> int:
    groups = as_list(as_obj(body.get("query")).get("stats"))
    return len(as_list(as_obj(groups[0]).get("filters"))) if groups else 0


@pob2_group("trade")
def trade_group() -> None:
    """PoE2 trade2 links weighted by PoB2 (never logs in, buys, or touches the game client)."""


@trade_group.command("link")
@click.option(
    "--slot", required=True, help="Equipped PoE2 slot to find upgrades for (e.g. Helmet, Ring 1, Amulet)."
)
@click.option(
    "--league", default=None, help="trade2 league (default: current softcore league, looked up online)."
)
@click.option("--stat", default=None, help="PoB2 power stat to weight by (default: FullDPS/CombinedDPS).")
@click.option(
    "--ehp-weight",
    type=click.FloatRange(min=0),
    default=0.5,
    show_default=True,
    help="Extra TotalEHP weight (0 = DPS only).",
)
@click.option(
    "--status",
    type=click.Choice(STATUS_OPTIONS),
    default="securable",
    show_default=True,
    help="Listing status (securable = instant buyout).",
)
@click.option(
    "--budget", type=click.FloatRange(min=0, min_open=True), default=None, help="Maximum listing price."
)
@click.option(
    "--currency",
    type=click.Choice(PRICE_CURRENCIES),
    default="exalted",
    show_default=True,
    help="Currency for --budget.",
)
@click.option(
    "--max-filters",
    type=click.IntRange(1, 35),
    default=20,
    show_default=True,
    help="Weighted mods kept in the link.",
)
@click.option(
    "--min-weight",
    type=click.FloatRange(min=0),
    default=None,
    help="Minimum weighted sum (default: none, results are only sorted by weight).",
)
@click.option(
    "--no-check",
    is_flag=True,
    default=False,
    help="Skip the anonymous listing-count check (with --league, no network at all).",
)
@target_option(allow_slot_alias=False)
@output_options
@click.pass_context
def cmd_trade_link(
    ctx: click.Context,
    slot: str,
    league: str | None,
    stat: str | None,
    ehp_weight: float,
    status: str,
    budget: float | None,
    currency: str,
    max_filters: int,
    min_weight: float | None,
    no_check: bool,
    target: str,
    as_json: bool,
) -> None:
    """Build a trade2 link that runs PoB2's weighted-sum search for upgrades to the equipped `--slot`.

    Same as PoB2's trade tab without an OAuth token: open the link in a browser logged in to pathofexile.com
    and trade2 sorts listings by PoB2's weights. Before printing it, one anonymous count search checks that
    listings with PoB2's top mods exist (no credentials are ever sent).
    """
    canon_slot = normalize_poe2_equipment_slot(slot, command="trade link")
    eff_league, league_warning = (league, None) if league else fetch_current_league()
    gen: JsonObj = daemon_call_cli(
        "rpc",
        {
            "target": resolve_target_slot(target),
            "method": "trade_generate_query",
            "params": {"slotName": canon_slot, "league": eff_league, "stat": stat, "ehpWeight": ehp_weight},
            "timeout": _KERNEL_TIMEOUT_S,
        },
        timeout=_KERNEL_TIMEOUT_S + 30,
    )
    if gen.get("error") or not gen.get("queryJson"):
        reason = gen.get("error") or "empty query"
        raise DaemonRequestError(f"PoB2 could not generate a trade query for {canon_slot}: {reason}")
    try:
        body = weighted_body(
            as_obj(json.loads(str(gen["queryJson"]))), max_filters=max_filters, min_weight=min_weight
        )
    except ValueError as exc:
        raise DaemonRequestError(f"PoB2 could not generate a trade query for {canon_slot}: {exc}") from exc
    apply_trade_filters(body, status=status, budget=budget, currency=currency)
    warnings = [league_warning] if league_warning else []
    candidates: int | None = None
    if not no_check:
        candidates, check_warning = count_candidates(eff_league, candidate_count_body(body))
        warnings += [check_warning] if check_warning else []
        if candidates == 0:
            warnings.append(
                "匿名校验没找到带前 6 高权重词缀的挂单，链接可能为空：检查赛季（--league）、预算（--budget）或状态（--status）。"
            )
    payload = stamp_game(
        {
            "slot": canon_slot,
            "league": eff_league,
            "stat": gen.get("stat"),
            "ehpWeight": gen.get("ehpWeight", ehp_weight),
            "equippedItem": gen.get("equippedItem") or None,
            "minWeight": min_weight,
            "pobMinWeight": gen.get("minWeight"),
            "candidates": candidates,
            "fullDpsSkills": as_list(gen.get("fullDpsSkills")),
            "weights": as_list(gen.get("filters"))[: _weighted_filter_count(body)],
            "url": weighted_search_url(eff_league, body),
            "body": body,
            "warnings": warnings,
        }
    )
    emit_output(ctx, payload, as_json=as_json, markdown_text=_render_link_md(payload))


def _kernel_rpc(target: str, method: str, params: JsonObj) -> JsonObj:
    res: JsonObj = daemon_call_cli(
        "rpc",
        {"target": target, "method": method, "params": params, "timeout": _KERNEL_TIMEOUT_S},
        timeout=_KERNEL_TIMEOUT_S + 30,
    )
    return res


_EVAL_BATCH = 10
_INFINITE_EHP_WARNING = (
    "当前构筑的 EHP 在 PoB2 里是无限大：PoB2 的加权把无限 EHP 记为 0，所以 --ehp-weight 实际不起作用，排序只看 DPS；"
    "EHP 一列显示为「未知」而不是 0%。"
)


def _evaluate(
    target: str, slot: str, stat: str | None, ehp_weight: float, entries: list[JsonObj]
) -> tuple[list[ListingRow], bool]:
    """PoB2 TradeQuery:GetResultEvaluation: swap each listing into the slot; usable ones, best first.

    Runs in batches of ``_EVAL_BATCH`` so one RPC never holds the daemon slot for the whole --fetch.
    Returns the rows and whether the build's base EHP is infinite.
    """
    rows = [compact_listing(e) for e in entries]
    base_ehp_infinite = False
    for start in range(0, len(rows), _EVAL_BATCH):
        batch = list(zip(rows, entries, strict=True))[start : start + _EVAL_BATCH]
        items: list[object] = [{"id": r.id, "itemText": trade_item_text(e)} for r, e in batch]
        res = _kernel_rpc(
            target,
            "trade_eval_items",
            {"slotName": slot, "stat": stat, "ehpWeight": ehp_weight, "items": items},
        )
        base_ehp_infinite = base_ehp_infinite or bool(res.get("baseEhpInfinite"))
        for (row, _entry), ev in zip(batch, as_list(res.get("results")), strict=False):
            row.apply_eval(as_obj(ev))
    usable = [r for r in rows if r.valid]
    usable.sort(key=lambda r: r.score_delta, reverse=True)
    return usable, base_ehp_infinite


def _best_per_base(rows: list[ListingRow]) -> list[ListingRow]:
    """Best-scoring listing of each base type, best base first (base implicits are part of the evaluation)."""
    best: dict[str, ListingRow] = {}
    for row in rows:
        if row.base_type and (
            row.base_type not in best or row.score_delta > best[row.base_type].score_delta
        ):
            best[row.base_type] = row
    return sorted(best.values(), key=lambda r: r.score_delta, reverse=True)


_RETRY_FILTERS: tuple[int, ...] = (12, 6)


def _weighted_search(client: Trade2Client, league: str, body: JsonObj) -> JsonObj:
    """Server-side weighted search; retry with fewer weighted mods when trade2 says it is too complex."""
    groups = [as_obj(g) for g in as_list(as_obj(body.get("query")).get("stats"))]
    filters = as_list(groups[0].get("filters")) if groups else []
    sizes = [n for n in _RETRY_FILTERS if n < len(filters)]
    for attempt in range(len(sizes) + 1):
        if attempt:
            groups[0]["filters"] = filters[: sizes[attempt - 1]]
            as_obj(body["query"])["stats"] = groups
        try:
            return client.search(league, body)
        except QueryTooComplexError:
            if attempt == len(sizes):
                raise
    raise QueryTooComplexError("trade2 query too complex")


def _render_recommend_md(res: JsonObj, rows: list[ListingRow], by_base: list[ListingRow]) -> str:
    lines = [
        f"### PoE2 装备推荐：{res['slot']}（{res['league']}）",
        f"- 当前装备：{res.get('equippedItem') or '-'}（底子 {res.get('equippedBase') or '-'}）",
        f"- 流程同 PoB2 登录后：trade2 按 PoB2 权重排序 → 取前 {res.get('evaluated') or 0} 件 → "
        f"每件换上用 PoB2 实算 `{res['stat']}` + TotalEHP×{res['ehpWeight']}",
        f"- 命中 {res.get('total') or 0} 件；只在权重前 {res.get('evaluated') or 0} 件里挑，不是全站最优，"
        f"其中 {res.get('upgrades') or 0} 件比现在更好；[打开这次搜索]({res['searchUrl']})",
    ]
    skills = as_list(res.get("fullDpsSkills"))
    if skills:
        lines.append(f"- 构筑没有勾选「计入 Full DPS」，按全部启用技能合计：{'、'.join(map(str, skills))}")
    if rows:
        lines += [
            "",
            "**比现在更好的**",
            "",
            "| 权重排名 | 价格 | 物品 | DPS | EHP | 词缀 |",
            "|---|---|---|---|---|---|",
        ]
        for row in rows:
            corrupt = "（已腐化）" if row.corrupted else ""
            mods = "<br>".join(md_cell(m) for m in row.mods[:7])
            lines.append(
                f"| {row.rank} | {price_label(row)} | {md_cell(row.name)}{corrupt} "
                f"| {pct_label(row.dps_pct)} | {pct_label(row.ehp_pct, row.ehp_unknown)} | {mods} |"
            )
    else:
        lines.append(
            "\n> 权重排名靠前的挂单里没有比现在更好的：可以加 `--fetch` 多取，或用 `--budget` 换个价位。"
        )
    if by_base:
        lines += [
            "",
            "**各底子最好的一件**",
            "",
            "| 底子 | DPS | EHP | 价格 | 物品 |",
            "|---|---|---|---|---|",
        ]
        lines += [
            f"| {md_cell(r.base_type)} | {pct_label(r.dps_pct)} | {pct_label(r.ehp_pct, r.ehp_unknown)} "
            f"| {price_label(r)} | {md_cell(r.name)} |"
            for r in by_base
        ]
    lines += [f"\n> [WARN] {w}" for w in as_list(res.get("warnings"))]
    return "\n".join(lines)


@trade_group.command("recommend")
@click.option(
    "--slot", required=True, help="Equipped PoE2 slot to find upgrades for (e.g. Helmet, Ring 1, Amulet)."
)
@click.option("--league", default=None, help="trade2 league (default: current softcore league).")
@click.option("--stat", default=None, help="PoB2 power stat to weight by (default: FullDPS/CombinedDPS).")
@click.option(
    "--ehp-weight",
    type=click.FloatRange(min=0),
    default=0.5,
    show_default=True,
    help="Extra TotalEHP weight.",
)
@click.option(
    "--status",
    type=click.Choice(STATUS_OPTIONS),
    default="securable",
    show_default=True,
    help="Listing status.",
)
@click.option(
    "--budget", type=click.FloatRange(min=0, min_open=True), default=None, help="Maximum listing price."
)
@click.option(
    "--currency",
    type=click.Choice(PRICE_CURRENCIES),
    default="exalted",
    show_default=True,
    help="Currency for --budget.",
)
@click.option(
    "--fetch",
    type=click.IntRange(1, 50),
    default=20,
    show_default=True,
    help="Top weighted listings evaluated.",
)
@click.option("--limit", type=click.IntRange(1, 20), default=5, show_default=True, help="Upgrades shown.")
@target_option(allow_slot_alias=False)
@output_options
@click.pass_context
def cmd_trade_recommend(
    ctx: click.Context,
    slot: str,
    league: str | None,
    stat: str | None,
    ehp_weight: float,
    status: str,
    budget: float | None,
    currency: str,
    fetch: int,
    limit: int,
    target: str,
    as_json: bool,
) -> None:
    """Recommend trade2 upgrades for the equipped `--slot`, the way PoB2's trade tab does when logged in.

    trade2 runs PoB2's weighted-sum query and sorts by it; only the top `--fetch` listings are swapped into the
    slot and evaluated in PoB2 (best of those, not of the whole market). Needs POB2_POESESSID (or a full
    POB2_POE_COOKIE) in the environment, never on the command line; it is sent only to pathofexile.com, so do
    not route POB2_PROXY through a proxy you do not trust.
    """
    canon_slot = normalize_poe2_equipment_slot(slot, command="trade recommend")
    with Trade2Client() as client:
        # The client now holds the session; the daemon (possibly cold-started below) must not inherit it.
        drop_session_env()
        if not client.logged_in:
            raise SessionError(SESSION_HINT)
        eff_target = resolve_target_slot(target)
        eff_league, league_warning = (league, None) if league else fetch_current_league()
        gen = _kernel_rpc(
            eff_target,
            "trade_generate_query",
            {"slotName": canon_slot, "league": eff_league, "stat": stat, "ehpWeight": ehp_weight},
        )
        if gen.get("error") or not gen.get("queryJson"):
            reason = gen.get("error") or "empty query"
            raise DaemonRequestError(f"PoB2 could not generate a trade query for {canon_slot}: {reason}")
        try:
            body = weighted_body(as_obj(json.loads(str(gen["queryJson"]))), max_filters=35)
        except ValueError as exc:
            raise DaemonRequestError(f"PoB2 could not generate a trade query for {canon_slot}: {exc}") from exc
        apply_trade_filters(body, status=status, budget=budget, currency=currency)
        found = _weighted_search(client, eff_league, body)
        ids = [str(i) for i in as_list(found.get("result"))]
        entries = client.fetch(ids[:fetch], str(found.get("id") or ""))
    rank = {e.get("id"): n for n, e in enumerate(entries, 1)}
    evaluated, base_ehp_infinite = _evaluate(eff_target, canon_slot, stat, ehp_weight, entries)
    warnings = [league_warning] if league_warning else []
    if base_ehp_infinite:
        warnings.append(_INFINITE_EHP_WARNING)
    for row in evaluated:
        row.rank = rank.get(row.id, 0)
    upgrades = [r for r in evaluated if r.score_delta > 0]
    by_base = _best_per_base(evaluated)
    payload = stamp_game(
        {
            "slot": canon_slot,
            "league": eff_league,
            "stat": gen.get("stat"),
            "ehpWeight": gen.get("ehpWeight", ehp_weight),
            "equippedItem": gen.get("equippedItem") or None,
            "equippedBase": gen.get("equippedBase"),
            "fullDpsSkills": as_list(gen.get("fullDpsSkills")),
            "total": found.get("total") or 0,
            "evaluated": len(entries),
            "upgrades": len(upgrades),
            "searchUrl": trade_web_url(eff_league, str(found.get("id") or "")),
            "byBase": [r.to_dict() for r in by_base],
            "results": [r.to_dict() for r in upgrades[:limit]],
            "warnings": warnings,
        }
    )
    emit_output(
        ctx,
        payload,
        as_json=as_json,
        markdown_text=_render_recommend_md(payload, upgrades[:limit], by_base),
    )


__all__ = ["cmd_trade_link", "cmd_trade_recommend", "trade_group"]
