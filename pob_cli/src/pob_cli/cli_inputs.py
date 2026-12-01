"""CLI file, JSON, and build-source input resolution with `NO_SECRET_ENV_DUMP` enforcement (L4)."""

from __future__ import annotations

import json
import sys
import urllib.parse
from pathlib import Path
from typing import Any

import click

MAX_INLINE_SOURCE_CHARS = 4096
_CLIPBOARD_URL_HOSTS: tuple[str, ...] = (
    "pobb.in",
    "pathofexile.com",
    "poe.ninja",
    "poedb.tw",
    "poe.game.qq.com",
)


def enforce_safe_input_path(path_str: str) -> None:
    """Block credential/cookie file reads via CLI file-input flags (`NO_SECRET_ENV_DUMP`)."""
    from .guardrails import check_secret_file_path

    res = check_secret_file_path(path_str)
    if not res.allowed:
        raise click.ClickException(res.reason or f"Blocked by {res.rule_id or 'NO_SECRET_ENV_DUMP'}")


def _read_json_input(file_path: str | None, inline_json: str | None, *, label: str) -> Any:
    if file_path:
        if file_path == "-":
            raw = sys.stdin.read().lstrip("\ufeff")
        else:
            enforce_safe_input_path(file_path)
            p = Path(file_path)
            if not p.is_file():
                raise click.UsageError(f"{label} file not found: {file_path}")
            raw = p.read_text(encoding="utf-8-sig", errors="replace").lstrip("\ufeff")
    elif inline_json:
        raw = inline_json.lstrip("\ufeff")
        if raw.startswith("@"):
            target = raw[1:].strip()
            enforce_safe_input_path(target)
            p = Path(target)
            if not p.is_file():
                raise click.UsageError(f"{label} file not found: {p}")
            raw = p.read_text(encoding="utf-8-sig", errors="replace").lstrip("\ufeff")
    else:
        raise click.UsageError(f"Provide {label} via --file <path|-> or inline JSON.")

    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise click.UsageError(f"Invalid JSON for {label}: {exc}") from exc


def _is_valid_clipboard_build_url(text: str) -> bool:
    """Return True when `text` is a single-line PoE build/profile URL on an allowed host."""
    if not text or any(ch.isspace() for ch in text):
        return False
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme.lower() not in ("http", "https"):
        return False
    host = (parsed.hostname or "").lower()
    if not host or not any(host == allowed or host.endswith(f".{allowed}") for allowed in _CLIPBOARD_URL_HOSTS):
        return False
    return bool(parsed.path.strip("/"))


def _validate_stream_build_source(raw_text: str, *, channel: str) -> str:
    """Validate clipboard or stdin content in memory as PoB code, XML, or build URL without echoing raw text."""
    cleaned = (raw_text or "").lstrip("\ufeff").strip()
    if not cleaned:
        if channel == "Clipboard":
            raise click.ClickException(
                "Clipboard is empty. Copy the build code from Path of Building, "
                "or save it to a `.txt`/`.xml` file and pass `@build.txt`."
            )
        raise click.ClickException(
            "Stdin is empty. Pipe a Path of Building export code, XML, or build URL to stdin, "
            "or pass `@build.txt` or a `pobb.in` URL."
        )
    if cleaned.lstrip().startswith("<") and "<PathOfBuilding" in cleaned:
        return cleaned
    if _is_valid_clipboard_build_url(cleaned):
        return cleaned
    from .importers_codec import share_code_to_xml

    try:
        decoded_xml = share_code_to_xml(cleaned)
    except ValueError:
        decoded_xml = ""
    if "<PathOfBuilding" in decoded_xml:
        return cleaned
    if channel == "Clipboard":
        raise click.ClickException(
            f"Clipboard does not contain a valid PoB export code, XML, or build URL (read {len(cleaned)} chars). "
            "Copy the build code from Path of Building or save it to a file and pass @build.txt."
        )
    raise click.ClickException(
        f"Stdin does not contain a valid PoB export code, XML, or build URL (read {len(cleaned)} chars). "
        "Save the build code to a file and pass @build.txt or a pobb.in URL."
    )


def _validate_clipboard_build_source(raw_text: str) -> str:
    """Validate clipboard content in memory as PoB code, XML, or build URL without echoing raw text on error."""
    return _validate_stream_build_source(raw_text, channel="Clipboard")


def _read_clipboard_build_source() -> str:
    """Read and validate a PoB build source from the OS clipboard (`exit 1` on error, zero raw-text echo)."""
    from . import os_util

    try:
        raw_text = os_util.read_clipboard_text()
    except os_util.ClipboardError as exc:
        raise click.ClickException(str(exc)) from exc
    return _validate_stream_build_source(raw_text, channel="Clipboard")


def _read_stdin_build_source() -> str:
    """Read and validate a PoB build source from `sys.stdin` (`exit 1` on error, zero raw-text echo)."""
    stream = sys.stdin
    isatty = getattr(stream, "isatty", None) if stream is not None else None
    if stream is None or (callable(isatty) and isatty()):
        raise click.ClickException(
            "No stdin data: pipe a build in (`pbpaste | pob load -`) or pass --clipboard, @build.txt, or a URL."
        )
    raw_text = stream.read()
    return _validate_stream_build_source(raw_text, channel="Stdin")


def _prepare_load_source_with_stage(
    source: str,
    *,
    from_clipboard: bool = False,
    from_stdin: bool = False,
) -> tuple[str | None, str | None, dict[str, str | None]]:
    """Resolve a user build source string plus any `#stage=` / `#spec=` / `#item-set=` / `#skill-set=` fragment."""
    from .guardrails import validate_build_xml, validate_url
    from .importers_stages import split_source_stage_fragment

    from_stream = from_clipboard or from_stdin
    raw_full = source.lstrip("\ufeff").strip()
    raw, stage_hints = split_source_stage_fragment(raw_full)
    candidate_path = raw[1:].lstrip("\ufeff").strip() if raw.startswith("@") else raw
    if not from_stream and raw.startswith("@"):
        enforce_safe_input_path(candidate_path)
    is_local_file = False
    if (
        not from_stream
        and len(candidate_path) <= 260
        and not candidate_path.lower().startswith(("http://", "https://"))
        and not candidate_path.lstrip().startswith("<")
    ):
        enforce_safe_input_path(candidate_path)
        try:
            p = Path(candidate_path)
            is_local_file = p.exists() and p.is_file()
        except (OSError, ValueError):
            is_local_file = False

    if is_local_file:
        text = Path(candidate_path).read_text(encoding="utf-8-sig", errors="replace").lstrip("\ufeff").strip()
        if text.lstrip().startswith("<"):
            validate_build_xml(text, expected_game="poe1", source_hint=candidate_path)
            from .importers import xml_to_share_code

            return None, xml_to_share_code(text), stage_hints
        validate_url(text, expected_game="poe1", cli_subcommand="load")
        from .bridge_protocol import _decode_share_code_xml

        decoded_file_xml = _decode_share_code_xml(text)
        if decoded_file_xml:
            validate_build_xml(decoded_file_xml, expected_game="poe1", source_hint=candidate_path)
        return text, None, stage_hints

    if not from_stream and raw.startswith("@"):
        raise click.ClickException(f"Build file not found: {candidate_path or raw}")

    if (
        not from_stream
        and not raw.lower().startswith(("http://", "https://"))
        and len(raw_full) > MAX_INLINE_SOURCE_CHARS
    ):
        raise click.ClickException(
            f"Inline build source is too long ({len(raw_full)} chars; limit is {MAX_INLINE_SOURCE_CHARS} chars). "
            "Avoid passing raw PoB export codes or XML directly on the command line "
            "(to prevent Windows command-line truncation and context bloat). "
            "Use `pob load --clipboard`, `pob load -` (stdin), save to a file and pass `pob load @build.txt` / "
            "`pob load @build.xml`, or pass a `pobb.in` / character profile URL instead."
        )

    if raw.lstrip().startswith("<"):
        validate_build_xml(raw, expected_game="poe1")
        from .importers import xml_to_share_code

        return None, xml_to_share_code(raw), stage_hints

    validate_url(raw, expected_game="poe1", cli_subcommand="load")
    if not raw.lower().startswith(("http://", "https://")):
        from .bridge_protocol import _decode_share_code_xml

        decoded_xml = _decode_share_code_xml(raw)
        if decoded_xml:
            validate_build_xml(decoded_xml, expected_game="poe1")

    return raw, None, stage_hints


def _prepare_load_source(
    source: str,
    *,
    from_clipboard: bool = False,
    from_stdin: bool = False,
) -> tuple[str | None, str | None]:
    """Resolve a user build source string (`@path`, `.xml` file, share-code `.txt` file, URL, or Base64 code)."""
    resolved_src, resolved_xml, _ = _prepare_load_source_with_stage(
        source, from_clipboard=from_clipboard, from_stdin=from_stdin
    )
    return resolved_src, resolved_xml
