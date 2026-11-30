"""`pob timeless` — timeless jewel seed search CLI (every reported number verified by headless PoB)."""

from __future__ import annotations

import zlib
from typing import Any

import click

from . import cli_common as _cli_mod
from .bridge_client import BridgeError
from .cli_common import (
    _daemon_call,
    _echo_stderr_utf8,
    _emit_json,
    _emit_text,
    _output_options,
    _resolve_output_flags,
    _target_option,
)
from .errors import CrossGameHallucinationError, DaemonRequestError
from .formatters.timeless_md import (
    _format_list_markdown as _format_list_markdown,
)
from .formatters.timeless_md import (
    _format_multi_search_markdown as _format_multi_search_markdown,
)
from .formatters.timeless_md import (
    _format_search_markdown as _format_search_markdown,
)
from .formatters.timeless_md import (
    _pct as _pct,
)
from .game_data import fold_han
from .guardrails import GuardrailScope, check_input, check_poe2_timeless_jewel
from .timeless import _JEWEL_ZH_ALIASES, MAX_WORKERS, STAT_KEYS, search, set_idle_priority
from .timeless.multi_conqueror import search_multi_conqueror
from .timeless.worker import _check_putrid_seed


def parse_socket_spec(raw: str | int) -> int | list[int] | str:
    """Parse `--socket` into a single `int`, a `list[int]` (`'61419,6230'`), or `'all'`."""
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw
    text = str(raw if raw is not None else "").strip()
    if not text:
        raise ValueError("--socket cannot be empty; pass a socket node ID, comma-separated IDs, or 'all'.")
    if text.lower() == "all":
        return "all"
    if "," not in text:
        try:
            return int(text)
        except ValueError as exc:
            raise ValueError(
                f"Invalid --socket value {raw!r}; expected an integer socket ID, comma-separated IDs, or 'all'."
            ) from exc
    parts = [p.strip() for p in text.split(",")]
    if any(not p for p in parts):
        raise ValueError(f"Invalid --socket list {raw!r}; empty entry in comma-separated socket IDs.")
    parsed: list[int] = []
    for p in parts:
        try:
            val = int(p)
        except ValueError as exc:
            raise ValueError(
                f"Invalid socket ID {p!r} in {raw!r}; expected integer socket IDs or 'all'."
            ) from exc
        if val not in parsed:
            parsed.append(val)
    return parsed


class _SocketOptionType(click.ParamType):
    name = "socket"

    def convert(self, value: Any, param: Any, ctx: Any) -> int | list[int] | str:
        if isinstance(value, list):
            return value
        try:
            return parse_socket_spec(value)
        except ValueError as exc:
            self.fail(str(exc), param, ctx)


_SOCKET_OPTION_TYPE = _SocketOptionType()

_ABYSS_TIMELESS_JEWELS: frozenset[str] = frozenset(
    {
        "festering vengeance", "extinguishing grasp", "baleful dominion",
        "destructive aspiration", "reclaimed malevolence",
    }
)


def _is_abyss_timeless_jewel(jewel: str) -> bool:
    cleaned = str(jewel or "").strip()
    mapped = _JEWEL_ZH_ALIASES.get(cleaned) or _JEWEL_ZH_ALIASES.get(fold_han(cleaned)) or cleaned
    return mapped.strip().lower() in _ABYSS_TIMELESS_JEWELS


def _daemon_exit_code() -> int:
    return int(getattr(_cli_mod, "DAEMON_FAILURE_EXIT_CODE", 5))


def _err_text(exc: BaseException) -> str:
    return str(exc).strip() or type(exc).__name__


def _raise_engine_failure(exc: BaseException) -> None:
    err = click.ClickException(f"PoB timeless engine failure: {_err_text(exc)}")
    err.exit_code = _daemon_exit_code()
    raise err from exc


@click.group("timeless")
def timeless_group() -> None:
    """Find optimal timeless jewel seeds verified by headless PoB."""


@timeless_group.command("list")
@_target_option(allow_slot_alias=True)
@_output_options
@click.option("--json", "as_json", is_flag=True, help="Output structured JSON.")
def cmd_timeless_list(
    target: str,
    compact: bool,
    out_path: str | None,
    as_json: bool,
) -> None:
    """List timeless jewel types and the build's allocated jewel sockets."""
    try:
        info = _daemon_call("timeless_list", {"target": target})
    except CrossGameHallucinationError:
        raise
    except (DaemonRequestError, ValueError) as exc:
        raise click.ClickException(_err_text(exc)) from exc
    except (BridgeError, RuntimeError, OSError, zlib.error) as exc:
        _raise_engine_failure(exc)

    if as_json:
        _emit_json(info, compact=compact, out_path=out_path)
        return
    _emit_text(_format_list_markdown(info, target), out_path=out_path)


@timeless_group.command("search")
@click.option("--jewel", required=True, help="Timeless jewel name (English or Chinese).")
@click.option(
    "--socket",
    required=True,
    type=_SOCKET_OPTION_TYPE,
    help="Allocated jewel socket node ID, comma-separated IDs (e.g. 61419,6230), or 'all'.",
)
@click.option("--conqueror", default=None, help="Conqueror / devotion variant (defaults to first; or 'any').")
@click.option(
    "--stat",
    default="CombinedDPS",
    show_default=True,
    type=click.Choice(STAT_KEYS, case_sensitive=True),
    help="Stat to rank seeds by.",
)
@click.option(
    "--mod",
    "mods",
    multiple=True,
    help="Extra explicit mod line on the jewel item itself (e.g. Militant Faith devotion; NOT notable filter — use --notable).",
)
@click.option(
    "--notable",
    "notables",
    multiple=True,
    help="Target notable/mod weight spec for instant LUT screening (repeatable, multiline/semicolon, @file, PoB 'id, w1, w2, min', 'id:w', or EN/ZH name/stat).",
)
@click.option(
    "--lut-only",
    is_flag=True,
    help="Only run instant LUT notable screening without Stage 2 headless PoB calculation (requires --notable).",
)
@click.option(
    "--lut-candidates",
    type=int,
    default=None,
    help="Top LUT-screened candidate seeds forwarded to headless PoB Stage 2 (default: max(top*3, 30); requires --notable).",
)
@click.option(
    "--notable-scope",
    type=click.Choice(["auto", "allocated", "radius"], case_sensitive=False),
    default="auto",
    show_default=True,
    help="Radius scope for --notable LUT screening: auto (allocated if any, else radius), allocated, or radius (all in Large radius).",
)
@click.option("--top", default=15, show_default=True, type=int, help="Number of top seed groups to return.")
@click.option(
    "--workers",
    default=None,
    type=int,
    help=f"Parallel headless PoB engines (default: auto by CPU/2 & avail RAM, max {MAX_WORKERS}; >{MAX_WORKERS} clamped).",
)
@click.option("--exact", is_flag=True, help="Evaluate every seed group without estimation.")
@click.option("--idle", is_flag=True, help="Lower CPU priority for worker processes.")
@click.option("--trade", is_flag=True, help="Lookup live in-stock Trade buyout listings for top ranked seeds.")
@click.option("--budget", type=float, default=None, help="Maximum Trade listing price (used with --trade).")
@click.option(
    "--currency",
    type=click.Choice(["divine", "chaos"], case_sensitive=False),
    default="divine",
    show_default=True,
    help="Currency for --budget (used with --trade).",
)
@click.option(
    "--status",
    type=click.Choice(["securable", "available", "online", "any"], case_sensitive=False),
    default="securable",
    show_default=True,
    help="Trade listing status filter (used with --trade).",
)
@click.option("--securable", is_flag=True, help="Shortcut for --status securable (used with --trade).")
@click.option(
    "--max-per-seller",
    type=int,
    default=2,
    show_default=True,
    help="Max Trade listings retained per seller account (0 = unlimited; used with --trade).",
)
@click.option(
    "--max-trade-batches",
    type=int,
    default=3,
    show_default=True,
    help="Max Trade API shard batches to execute (0 = offline pre-sharded URLs only).",
)
@click.option(
    "--trade-limit",
    type=int,
    default=5,
    show_default=True,
    help="Max in-stock matches to return and early-stop target across batches.",
)
@click.option("--league", default=None, help="PoE1 trade league (defaults to active challenge league).")
@click.option(
    "--realm",
    type=click.Choice(["global", "tw"], case_sensitive=False),
    default=None,
    help="Trade realm (`global` pathofexile.com or `tw` pathofexile.tw).",
)
@click.option("--proxy", default=None, help="HTTP/SOCKS5 proxy URL for Trade API requests.")
@_target_option(allow_slot_alias=False)
@_output_options
@click.option("--json", "as_json", is_flag=True, help="Output structured JSON.")
def cmd_timeless_search(
    jewel: str,
    socket: int | list[int] | str,
    conqueror: str | None,
    stat: str,
    mods: tuple[str, ...],
    notables: tuple[str, ...],
    lut_only: bool,
    lut_candidates: int | None,
    notable_scope: str,
    top: int,
    workers: int | None,
    exact: bool,
    idle: bool,
    trade: bool,
    budget: float | None,
    currency: str,
    status: str,
    securable: bool,
    max_per_seller: int,
    max_trade_batches: int,
    trade_limit: int,
    league: str | None,
    realm: str | None,
    proxy: str | None,
    target: str,
    compact: bool,
    out_path: str | None,
    as_json: bool,
) -> None:
    """Find the best seeds of a timeless jewel at one or more allocated jewel sockets."""
    if top < 1:
        raise click.ClickException("--top must be >= 1.")
    if workers is not None and workers < 1:
        raise click.ClickException("--workers must be >= 1.")
    if lut_candidates is not None and lut_candidates < 1:
        raise click.ClickException("--lut-candidates must be >= 1.")

    ctx = click.get_current_context()
    if not notables:
        if lut_only:
            raise click.UsageError("--lut-only requires at least one --notable specification.")
        if lut_candidates is not None:
            raise click.UsageError("--lut-candidates requires at least one --notable specification.")
        scope_src = ctx.get_parameter_source("notable_scope")
        if scope_src not in (None, click.core.ParameterSource.DEFAULT):
            raise click.UsageError("--notable-scope requires at least one --notable specification.")

    from .cli_timeless_trade import validate_timeless_trade_options

    eff_status = validate_timeless_trade_options(
        ctx,
        trade=trade,
        budget=budget,
        status=status,
        securable=securable,
        max_per_seller=max_per_seller,
        max_trade_batches=max_trade_batches,
        trade_limit=trade_limit,
    )

    try:
        _check_putrid_seed(jewel)
    except ValueError as exc:
        raise click.ClickException(_err_text(exc)) from exc
    check_poe2_timeless_jewel(jewel, expected_game="poe1")
    check_input(jewel, scope=GuardrailScope.DATA_QUERY, expected_game="poe1")
    for mod in mods:
        check_input(mod, scope=GuardrailScope.ITEM_RAW, expected_game="poe1")
    for nspec in notables:
        check_input(nspec, scope=GuardrailScope.DATA_QUERY, expected_game="poe1")

    try:
        exported = _daemon_call("export", {"target": target, "include_xml": True})
    except CrossGameHallucinationError:
        raise
    except (DaemonRequestError, ValueError) as exc:
        raise click.ClickException(_err_text(exc)) from exc
    except (BridgeError, RuntimeError, OSError, zlib.error) as exc:
        _raise_engine_failure(exc)

    code = str(exported.get("code") or "")
    if not code:
        raise click.ClickException(f"No build loaded in target slot '{target}'. Load a build first (`pob load ...`).")

    if idle:
        try:
            set_idle_priority()
        except OSError as exc:
            _echo_stderr_utf8(f"[timeless] Warning: could not lower CPU priority: {exc}")

    _, eff_out = _resolve_output_flags(compact=compact, out_path=out_path)
    log = None if (as_json or eff_out is not None) else (lambda msg: _echo_stderr_utf8(f"[timeless] {msg}"))

    if workers is not None and workers > MAX_WORKERS and log is None:
        _echo_stderr_utf8(
            f"[timeless] Warning: --workers {workers} exceeds safe ceiling {MAX_WORKERS} "
            f"(~1.3 GB RAM/engine); clamping to {MAX_WORKERS}."
        )

    if _is_abyss_timeless_jewel(jewel):
        click.echo(
            "[timeless] Note: Abyss timeless jewels evaluate ~7,900 ungrouped seeds and may take ~1-3 minutes "
            "(recommend specifying a single --socket <id>).",
            err=True,
        )

    is_any_conq = bool(conqueror and conqueror.strip().lower() in ("any", "*"))
    eval_top = max(top, 30) if (trade and is_any_conq) else top

    try:
        res = search_multi_conqueror(
            code,
            exported.get("xml") or "",
            socket,
            jewel,
            conqueror=conqueror,
            mods=mods,
            stat=stat,
            top=eval_top,
            workers=workers,
            exact=exact,
            progress=log,
            pob_dir=exported.get("pobDir"),
            notables=notables,
            lut_only=lut_only,
            lut_candidates=lut_candidates,
            notable_scope=notable_scope,
            search_fn=search,
        )
    except CrossGameHallucinationError:
        raise
    except (DaemonRequestError, ValueError) as exc:
        raise click.ClickException(_err_text(exc)) from exc
    except (BridgeError, RuntimeError, OSError, zlib.error) as exc:
        _raise_engine_failure(exc)

    trade_md: str | None = None
    trade_exit = 0
    trade_err: str | None = None
    if trade:
        from .cli_timeless_trade import run_timeless_trade_overlay

        trade_res, trade_md, trade_exit, trade_err = run_timeless_trade_overlay(
            res,
            conqueror_override=conqueror if is_any_conq else None,
            budget=budget,
            currency=currency,
            status=eff_status,
            max_per_seller=max_per_seller,
            max_trade_batches=max_trade_batches,
            trade_limit=trade_limit,
            league=league,
            realm=realm,
            proxy=proxy,
            pob_dir=exported.get("pobDir"),
            progress=log,
        )
        res = {**res, "trade": trade_res}

    if as_json:
        _emit_json(res, compact=compact, out_path=out_path)
    else:
        body = _format_search_markdown(res, stat, top)
        if trade_md:
            body = f"{body}\n\n{trade_md}"
        _emit_text(body, out_path=out_path)

    if trade_exit != 0:
        if trade_err:
            _echo_stderr_utf8(trade_err)
        ctx.exit(trade_exit)
