# SPDX-License-Identifier: GPL-3.0-only
"""CLI command for querying bundled bilingual PoE2 release notes and managing seen watermark (L4)."""

from __future__ import annotations

import click

from . import __version__
from .cli_common import emit_output, output_options, pob2_command
from .updater.changelog import (
    build_changelog_payload,
    format_changelog_text,
    mark_changelog_seen,
)


@pob2_command("changelog")
@click.option(
    "--since",
    type=str,
    default=None,
    metavar="VER",
    help="Only show versions newer than VER (e.g. 0.1.0 or poe2-v0.1.0).",
)
@click.option(
    "--lang",
    type=str,
    default=None,
    metavar="LANG",
    help="Display language (`zh-CN`, `zh-TW`, `en`). Defaults to active POB2_LANG/config.",
)
@click.option(
    "--limit",
    type=int,
    default=None,
    metavar="N",
    help="Maximum number of versions to show (default: 1, or all matching when --since is set).",
)
@click.option(
    "--announced-only",
    "announced_only",
    is_flag=True,
    default=False,
    help="Only include user-facing releases marked with `<!-- announce -->`.",
)
@click.option(
    "--mark-seen",
    "mark_seen",
    is_flag=True,
    default=False,
    help="Record the currently installed pob2 version in runtime changelog_seen.txt.",
)
@output_options
@click.pass_context
def cmd_changelog(
    ctx: click.Context,
    since: str | None,
    lang: str | None,
    limit: int | None,
    announced_only: bool,
    mark_seen: bool,
    as_json: bool,
) -> None:
    """Show bundled bilingual PoE2 release notes and optionally update the seen watermark."""
    if limit is not None and limit < 1:
        raise click.UsageError("--limit must be a positive integer (>= 1).")

    eff_limit = 1 if (limit is None and since is None) else limit
    try:
        payload = build_changelog_payload(
            since=since,
            lang=lang,
            limit=eff_limit,
            announced_only=announced_only,
        )
    except ValueError as exc:
        raise click.UsageError(str(exc)) from exc

    if mark_seen:
        mark_changelog_seen(__version__)

    emit_output(
        ctx,
        dict(payload),
        as_json=as_json,
        markdown_text=format_changelog_text(payload),
    )


__all__ = ["cmd_changelog"]
