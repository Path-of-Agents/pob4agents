# SPDX-License-Identifier: GPL-3.0-only
"""Opt-in ``<!-- announce -->`` bilingual changelog parser and startup watermark helpers (L1).

Uses only Python stdlib + L0 helpers (zero ``httpx`` import) so startup watermark checks stay
well under the L0 cold-start budget.
"""

from __future__ import annotations

import logging
import os
import re
import sys
import threading
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TypedDict

from .. import __version__
from ..game_profile import ENV_NO_CHANGELOG_NOTICE, resolve_runtime_dir
from ..locale_cfg import current_lang, normalize_lang

_LOG = logging.getLogger(__name__)

RELEASES_URL = "https://github.com/exilemoulei/pob4agents/releases"
CHANGELOG_SEEN_FILENAME = "changelog_seen.txt"
BEGIN_RELEASE_NOTES_MARKER = "--- BEGIN USER RELEASE NOTES ---"
END_RELEASE_NOTES_MARKER = "--- END USER RELEASE NOTES ---"
ANNOUNCE_MARKER = "<!-- announce -->"
_ANNOUNCE_MARKER_RE = re.compile(r"^<!--\s*announce\s*-->$", re.IGNORECASE)

_VERSION_RE = re.compile(r"^(?:poe2-)?v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$")
_HEADING_VERSION_RE = re.compile(
    r"^##\s+(?:poe2-)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\s+.*)?$"
)
_SECTION_HEADING_RE = re.compile(r"^###\s+(.+?)\s*$")
_ZH_SECTION_LABELS = frozenset({"中文", "zh", "zh-cn", "zh-tw", "chinese"})
_EN_SECTION_LABELS = frozenset({"english", "en"})
_TRUTHY_ENV = frozenset({"1", "true", "yes", "on"})

VersionKey = tuple[int, int, int, int, tuple[tuple[int, int, str], ...]]


@dataclass(frozen=True)
class ChangelogEntry:
    """One parsed release block from the bundled bilingual ``CHANGELOG.md``."""

    version: str
    announced: bool
    zh: str
    en: str


class ChangelogNoteDict(TypedDict):
    """Serialized note item inside ``build_changelog_payload``."""

    version: str
    announced: bool
    text: str


class ChangelogPayload(TypedDict):
    """Structured changelog query result returned by ``build_changelog_payload``."""

    installed: str
    since: str | None
    lang: str
    announcedOnly: bool
    versions: list[str]
    notes: list[ChangelogNoteDict]
    text: str
    truncated: bool
    releasesUrl: str


def parse_version_key(raw: str) -> VersionKey | None:
    """Parse ``X.Y.Z[-pre]`` (with optional ``v`` or ``poe2-v`` prefix) into a sortable key."""
    m = _VERSION_RE.match(raw.strip())
    if m is None:
        return None
    major, minor, patch = int(m.group(1)), int(m.group(2)), int(m.group(3))
    pre = m.group(4)
    if not pre:
        return (major, minor, patch, 1, ())
    pre_parts: list[tuple[int, int, str]] = []
    for tok in pre.split("."):
        if tok.isdigit():
            pre_parts.append((0, int(tok), ""))
        else:
            pre_parts.append((1, 0, tok.lower()))
    return (major, minor, patch, 0, tuple(pre_parts))


def normalize_version(raw: str) -> str:
    """Strip optional ``poe2-v`` / ``v`` prefix and validate semver syntax."""
    cleaned = raw.strip()
    m = _VERSION_RE.match(cleaned)
    if m is None:
        raise ValueError(
            f"Invalid version {raw!r}; expected X.Y.Z (with optional v or poe2-v prefix)."
        )
    base = f"{int(m.group(1))}.{int(m.group(2))}.{int(m.group(3))}"
    return f"{base}-{m.group(4)}" if m.group(4) else base


def _join_block(lines: list[str]) -> str:
    return "\n".join(lines).strip()


def _finalize_entry(
    version: str,
    announced: bool,
    zh_lines: list[str],
    en_lines: list[str],
    fallback_lines: list[str],
) -> ChangelogEntry:
    zh = _join_block(zh_lines)
    en = _join_block(en_lines)
    if not zh and not en:
        fb = _join_block(fallback_lines)
        zh = fb
        en = fb
    return ChangelogEntry(version=version, announced=announced, zh=zh, en=en)


def parse_changelog(markdown: str) -> list[ChangelogEntry]:
    """Parse bilingual changelog markdown into newest-first ``ChangelogEntry`` objects.

    Entries are silent by default (``announced=False``) and become ``announced=True`` ONLY
    when the trimmed line ``<!-- announce -->`` (case-insensitive) appears inside that version
    block before the next ``## `` heading.
    """
    entries: list[ChangelogEntry] = []
    cur_ver: str | None = None
    cur_announced = False
    cur_section: str | None = None
    zh_lines: list[str] = []
    en_lines: list[str] = []
    fallback_lines: list[str] = []

    def _flush() -> None:
        nonlocal cur_ver, cur_announced, cur_section, zh_lines, en_lines, fallback_lines
        if cur_ver is not None:
            entries.append(
                _finalize_entry(cur_ver, cur_announced, zh_lines, en_lines, fallback_lines)
            )
        cur_ver = None
        cur_announced = False
        cur_section = None
        zh_lines = []
        en_lines = []
        fallback_lines = []

    for raw_line in markdown.replace("\r\n", "\n").splitlines():
        h_match = _HEADING_VERSION_RE.match(raw_line.strip())
        if h_match is not None:
            _flush()
            cur_ver = h_match.group(1)
            continue

        if raw_line.startswith("## "):
            _flush()
            continue

        if cur_ver is None:
            continue

        stripped = raw_line.strip()
        if _ANNOUNCE_MARKER_RE.match(stripped) is not None:
            cur_announced = True
            continue

        sec_match = _SECTION_HEADING_RE.match(stripped)
        if sec_match is not None:
            label = sec_match.group(1).strip().lower()
            if label in _ZH_SECTION_LABELS:
                cur_section = "zh"
            elif label in _EN_SECTION_LABELS:
                cur_section = "en"
            else:
                cur_section = "other"
            continue

        if cur_section == "zh":
            zh_lines.append(raw_line.rstrip())
        elif cur_section == "en":
            en_lines.append(raw_line.rstrip())
        elif cur_section is None and not (stripped.startswith("<!--") and stripped.endswith("-->")):
            fallback_lines.append(raw_line.rstrip())

    _flush()

    def _sort_key(entry: ChangelogEntry) -> VersionKey:
        parsed = parse_version_key(entry.version)
        return parsed if parsed is not None else (-1, -1, -1, 0, ())

    entries.sort(key=_sort_key, reverse=True)
    return entries


def bundled_changelog_path() -> Path:
    """Locate bundled ``CHANGELOG.md`` across PyInstaller ``_MEIPASS``, wheel, and source tree."""
    meipass: object = getattr(sys, "_MEIPASS", None)
    if isinstance(meipass, str) and meipass:
        cand = Path(meipass) / "pob2_cli" / "data" / "CHANGELOG.md"
        if cand.is_file():
            return cand
    return Path(__file__).resolve().parents[1] / "data" / "CHANGELOG.md"


def load_changelog(path: Path | None = None) -> list[ChangelogEntry]:
    """Read and parse the bundled (or explicit) bilingual ``CHANGELOG.md``."""
    target = Path(path) if path is not None else bundled_changelog_path()
    if not target.is_file():
        return []
    try:
        content = target.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        _LOG.debug("Could not read changelog %s: %s", target, exc)
        return []
    return parse_changelog(content)


def _select_entry_text(entry: ChangelogEntry, lang: str) -> str:
    if lang == "en":
        return entry.en or entry.zh
    return entry.zh or entry.en


def build_changelog_payload(
    *,
    since: str | None = None,
    lang: str | None = None,
    limit: int | None = None,
    announced_only: bool = False,
    entries: Sequence[ChangelogEntry] | None = None,
    until: str | None = None,
    current_version: str | None = None,
) -> ChangelogPayload:
    """Filter changelog entries and construct a structured payload for CLI / installer output."""
    if limit is not None and limit < 1:
        raise ValueError(f"limit must be >= 1, got {limit}.")

    eff_lang = normalize_lang(lang) if lang is not None else current_lang()
    installed = normalize_version(current_version) if current_version is not None else __version__

    since_norm: str | None = None
    since_key: VersionKey | None = None
    if since is not None and since.strip():
        since_norm = normalize_version(since)
        since_key = parse_version_key(since_norm)

    until_key: VersionKey | None = None
    if until is not None and until.strip():
        until_norm = normalize_version(until)
        until_key = parse_version_key(until_norm)

    if entries is None:
        source_entries = load_changelog()
    else:
        source_entries = sorted(
            entries,
            key=lambda e: parse_version_key(e.version) or (-1, -1, -1, 0, ()),
            reverse=True,
        )

    matched: list[ChangelogEntry] = []
    for entry in source_entries:
        if announced_only and not entry.announced:
            continue
        key = parse_version_key(entry.version)
        if key is None:
            continue
        if since_key is not None and key <= since_key:
            continue
        if until_key is not None and key > until_key:
            continue
        matched.append(entry)

    truncated = False
    if limit is not None and len(matched) > limit:
        truncated = True
        matched = matched[:limit]

    notes: list[ChangelogNoteDict] = []
    blocks: list[str] = []
    for entry in matched:
        body = _select_entry_text(entry, eff_lang).strip()
        notes.append({"version": entry.version, "announced": entry.announced, "text": body})
        blocks.append(f"## v{entry.version}\n{body}" if body else f"## v{entry.version}")

    return {
        "installed": installed,
        "since": since_norm,
        "lang": eff_lang,
        "announcedOnly": bool(announced_only),
        "versions": [n["version"] for n in notes],
        "notes": notes,
        "text": "\n\n".join(blocks),
        "truncated": truncated,
        "releasesUrl": RELEASES_URL,
    }


def format_changelog_text(payload: ChangelogPayload | Mapping[str, object]) -> str:
    """Format a changelog payload for human/agent output.

    Wraps non-empty release notes in ``--- BEGIN USER RELEASE NOTES ---`` /
    ``--- END USER RELEASE NOTES ---``. When empty, returns a calm plain status line
    WITHOUT those markers.
    """
    raw_text = payload.get("text")
    text = raw_text.strip() if isinstance(raw_text, str) else ""
    raw_lang = payload.get("lang")
    lang = raw_lang if isinstance(raw_lang, str) and raw_lang else "zh-CN"
    raw_installed = payload.get("installed")
    installed = raw_installed if isinstance(raw_installed, str) and raw_installed else __version__
    raw_since = payload.get("since")
    since = raw_since if isinstance(raw_since, str) and raw_since else None
    raw_url = payload.get("releasesUrl")
    releases_url = raw_url if isinstance(raw_url, str) and raw_url else RELEASES_URL
    truncated = bool(payload.get("truncated"))
    announced_only = bool(payload.get("announcedOnly"))
    is_en = lang == "en"

    if not text:
        if is_en:
            if since:
                kind = "announced release notes" if announced_only else "release notes"
                return f"No {kind} for pob2 since v{since} (installed: v{installed})."
            return f"No release notes available for pob2 v{installed}."
        if since:
            kind_zh = "可播报的更新说明" if announced_only else "更新说明"
            return f"自 v{since} 以来暂无{kind_zh}（当前版本 v{installed}）。"
        return f"暂无 pob2 v{installed} 的更新说明。"

    if is_en:
        header = f"pob2 release notes (installed v{installed}; share with the user if relevant):"
        lines = [BEGIN_RELEASE_NOTES_MARKER, header, "", text]
        if truncated:
            lines.extend(["", "(More versions available; run `pob2 changelog --limit 10`.)"])
        lines.extend(["", f"Full releases: {releases_url}", END_RELEASE_NOTES_MARKER])
        return "\n".join(lines)

    header_zh = f"pob2 更新说明（当前版本 v{installed}，如有需要可简述给用户）："
    lines_zh = [BEGIN_RELEASE_NOTES_MARKER, header_zh, "", text]
    if truncated:
        lines_zh.extend(["", "（还有更多历史版本，可运行 `pob2 changelog --limit 10` 查看。）"])
    lines_zh.extend(["", f"完整发布记录：{releases_url}", END_RELEASE_NOTES_MARKER])
    return "\n".join(lines_zh)


def changelog_seen_path(runtime_dir: Path | None = None) -> Path:
    """Return ``<runtime_dir>/changelog_seen.txt``."""
    return resolve_runtime_dir(runtime_dir) / CHANGELOG_SEEN_FILENAME


def mark_changelog_seen(version: str | None = None, runtime_dir: Path | None = None) -> None:
    """Atomically write the seen CLI version watermark to ``changelog_seen.txt``."""
    ver = normalize_version(version) if version is not None else __version__
    path = changelog_seen_path(runtime_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f".{CHANGELOG_SEEN_FILENAME}.{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        tmp_path.write_text(f"{ver}\n", encoding="utf-8", newline="\n")
        os.replace(tmp_path, path)
    except OSError:
        tmp_path.unlink(missing_ok=True)
        raise


def _mark_seen_best_effort(version: str, runtime_dir: Path | None = None) -> bool:
    try:
        mark_changelog_seen(version=version, runtime_dir=runtime_dir)
        return True
    except (OSError, ValueError) as exc:
        _LOG.debug("Could not write changelog watermark %s: %s", version, exc)
        return False


def consume_startup_changelog_notice(
    *,
    current_version: str,
    runtime_dir: Path | None = None,
    lang: str | None = None,
    entries: Sequence[ChangelogEntry] | None = None,
) -> str | None:
    """Consume the once-only post-upgrade startup release note notice if applicable.

    - Returns ``None`` when ``POB2_NO_CHANGELOG_NOTICE`` is truthy.
    - On fresh install (no ``changelog_seen.txt``): seeds watermark and returns ``None``.
    - On normal run or downgrade (``current <= seen``): returns ``None`` without reading changelog.
    - On upgrade (``current > seen``): advances watermark best-effort, queries ``(seen, current]``
      with ``announced_only=True``, and returns formatted text ONLY if >=1 announced entry matches.
    """
    if os.environ.get(ENV_NO_CHANGELOG_NOTICE, "").strip().lower() in _TRUTHY_ENV:
        return None

    cur_key = parse_version_key(current_version)
    if cur_key is None:
        return None
    norm_cur = normalize_version(current_version)

    seen_file = changelog_seen_path(runtime_dir)
    if not seen_file.is_file():
        _mark_seen_best_effort(norm_cur, runtime_dir=runtime_dir)
        return None

    try:
        seen_raw = seen_file.read_text(encoding="utf-8", errors="replace").strip()
    except OSError as exc:
        _LOG.debug("Could not read changelog watermark %s: %s", seen_file, exc)
        return None

    seen_key = parse_version_key(seen_raw)
    if seen_key is None:
        _mark_seen_best_effort(norm_cur, runtime_dir=runtime_dir)
        return None

    if cur_key <= seen_key:
        return None

    if entries is None and not bundled_changelog_path().is_file():
        return None

    payload = build_changelog_payload(
        since=seen_raw,
        until=norm_cur,
        lang=lang,
        announced_only=True,
        entries=entries,
        current_version=norm_cur,
    )
    rendered = format_changelog_text(payload) if payload["notes"] else None
    _mark_seen_best_effort(norm_cur, runtime_dir=runtime_dir)
    return rendered


__all__ = [
    "ANNOUNCE_MARKER",
    "BEGIN_RELEASE_NOTES_MARKER",
    "CHANGELOG_SEEN_FILENAME",
    "END_RELEASE_NOTES_MARKER",
    "RELEASES_URL",
    "ChangelogEntry",
    "ChangelogNoteDict",
    "ChangelogPayload",
    "build_changelog_payload",
    "bundled_changelog_path",
    "changelog_seen_path",
    "consume_startup_changelog_notice",
    "format_changelog_text",
    "load_changelog",
    "mark_changelog_seen",
    "normalize_version",
    "parse_changelog",
    "parse_version_key",
]
