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
    fetch_current_league,
    weighted_body,
    weighted_search_url,
)

_KERNEL_TIMEOUT_S = 300.0


def _render_link_md(res: JsonObj) -> str:
    lines = [
        f"### PoE2 市集加权搜索：{res['slot']}（{res['league']}）",
        f"- 当前装备：{res.get('equippedItem') or '-'}",
        f"- 权重来源：PoB2 `{res['stat']}` + TotalEHP×{res['ehpWeight']}；最低加权分 {res['minWeight']}",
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
@click.option("--league", default=None, help="trade2 league (default: current softcore league).")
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
    target: str,
    as_json: bool,
) -> None:
    """Build a trade2 link that runs PoB2's weighted-sum search for upgrades to the equipped `--slot`.

    Same as PoB2's trade tab without an OAuth token: open the link in a browser logged in to pathofexile.com
    and trade2 sorts listings by PoB2's weights. Nothing is sent to trade2 except one public league lookup.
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
    body = weighted_body(as_obj(json.loads(str(gen["queryJson"]))), max_filters=max_filters)
    apply_trade_filters(body, status=status, budget=budget, currency=currency)
    payload = stamp_game(
        {
            "slot": canon_slot,
            "league": eff_league,
            "stat": gen.get("stat"),
            "ehpWeight": gen.get("ehpWeight", ehp_weight),
            "equippedItem": gen.get("equippedItem") or None,
            "minWeight": gen.get("minWeight"),
            "weights": as_list(gen.get("filters"))[: _weighted_filter_count(body)],
            "url": weighted_search_url(eff_league, body),
            "body": body,
            "warnings": [league_warning] if league_warning else [],
        }
    )
    emit_output(ctx, payload, as_json=as_json, markdown_text=_render_link_md(payload))


__all__ = ["cmd_trade_link", "trade_group"]
