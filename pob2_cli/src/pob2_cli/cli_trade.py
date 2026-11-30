# SPDX-License-Identifier: GPL-3.0-only
"""Click CLI entry point for `pob2 trade link`: PoB2-weighted trade2 search links (L4)."""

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
    STATUS_OPTIONS,
    JsonObj,
    apply_trade_filters,
    as_list,
    as_obj,
    candidate_count_body,
    count_candidates,
    fetch_current_league,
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
    return f"当前约 {total} 件同类别、带至少一条高权重词缀的挂单" if total else "**0 件，链接打开会是空的**"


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
@click.option("--league", default=None, help="trade2 league (default: current softcore league, looked up online).")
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
@click.option("--no-check", is_flag=True, default=False, help="Skip the anonymous listing-count check (with --league, no network at all).")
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
                "trade2 上没有符合条件的挂单：检查赛季（--league）、预算（--budget）或状态（--status）。"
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


__all__ = ["cmd_trade_link", "trade_group"]
