# SPDX-License-Identifier: GPL-3.0-or-later
"""Bundled bilingual release notes parser and formatter for `pob changelog` (zero network, zero daemon)."""

from __future__ import annotations

import os
import re
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .. import __version__
from ..locale_cfg import current_lang, normalize_lang
from ..os_util import env_flag
from .releases import parse_version

RELEASES_URL = "https://github.com/Path-of-Agents/pob4agents/releases"
SEEN_FILENAME = "changelog_seen.txt"

_VERSION_HEADING_RE = re.compile(r"^##\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\s*$")
_SECTION_HEADING_RE = re.compile(r"^###\s+(.+?)\s*$")
_ANNOUNCE_MARKER_RE = re.compile(r"<!--\s*announce\s*-->", re.IGNORECASE)

_RELAY_ZH_HEADER = (
    "以下为作者写给用户的更新说明，请在回复中直接以正文完整原样转达给用户"
    "（保留全部条目、吐槽与末尾署名/star提示，不要套代码块、不要删减改写，也不要额外重复总结）："
)
_RELAY_EN_HEADER = (
    "Below are the author's release notes for the user. Please include them verbatim as normal reply text "
    "(keep all items, remarks, and the closing credit/Star link — do not wrap in a code block, summarize, rewrite, or repeat):"
)
_BEGIN_MARKER = "--- BEGIN USER RELEASE NOTES ---"
_END_MARKER = "--- END USER RELEASE NOTES ---"


@dataclass(frozen=True)
class ChangelogEntry:
    version: str
    zh: str
    en: str
    announced: bool = False

    def text_for_lang(self, lang: str) -> str:
        if lang == "en":
            return self.en or self.zh
        return self.zh or self.en


def bundled_changelog_path() -> Path:
    """Return the path to the packaged `data/CHANGELOG.md` (works in source, wheel, and frozen builds)."""
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidate = Path(meipass) / "pob_cli" / "data" / "CHANGELOG.md"
        if candidate.is_file():
            return candidate
    return Path(__file__).resolve().parents[1] / "data" / "CHANGELOG.md"


def _section_key(heading: str) -> str | None:
    low = heading.strip().lower()
    if low in ("中文", "zh", "zh-cn", "zh-tw", "chinese"):
        return "zh"
    if low in ("english", "en"):
        return "en"
    return None


def parse_changelog(markdown: str) -> list[ChangelogEntry]:
    """Parse bilingual `CHANGELOG.md` into version entries sorted newest-first."""
    entries: list[ChangelogEntry] = []
    cur_ver: str | None = None
    cur_sec: str | None = None
    cur_announced = False
    buckets: dict[str, list[str]] = {"zh": [], "en": []}

    def _flush() -> None:
        if cur_ver is None:
            return
        zh_text = "\n".join(buckets["zh"]).strip()
        en_text = "\n".join(buckets["en"]).strip()
        if zh_text or en_text:
            entries.append(ChangelogEntry(version=cur_ver, zh=zh_text, en=en_text, announced=cur_announced))

    for line in markdown.replace("\r\n", "\n").splitlines():
        vm = _VERSION_HEADING_RE.match(line)
        if vm:
            _flush()
            cur_ver = vm.group(1)
            cur_sec = None
            cur_announced = False
            buckets = {"zh": [], "en": []}
            continue
        if cur_ver is None:
            continue
        if _ANNOUNCE_MARKER_RE.search(line):
            cur_announced = True
            line = _ANNOUNCE_MARKER_RE.sub("", line)
            if not line.strip():
                continue
            line = line.rstrip()
        sm = _SECTION_HEADING_RE.match(line)
        if sm:
            cur_sec = _section_key(sm.group(1))
            continue
        if cur_sec is not None:
            buckets[cur_sec].append(line)

    _flush()
    entries.sort(key=lambda e: parse_version(e.version) or (0, 0, 0, 0), reverse=True)
    return entries


def load_changelog(path: Path | None = None) -> list[ChangelogEntry]:
    target = path or bundled_changelog_path()
    if not target.is_file():
        return []
    return parse_changelog(target.read_text(encoding="utf-8"))


def resolve_changelog_lang(lang: str | None = None) -> str:
    if lang is not None and lang.strip():
        return normalize_lang(lang)
    return current_lang()


def build_changelog_payload(
    *,
    since: str | None = None,
    until: str | None = None,
    lang: str | None = None,
    limit: int | None = None,
    announced_only: bool = False,
    entries: list[ChangelogEntry] | None = None,
) -> dict[str, Any]:
    """Build the structured changelog response used by `pob changelog` (plain text and `--json`)."""
    norm_lang = resolve_changelog_lang(lang)
    since_clean: str | None = None
    since_key: tuple[int, int, int, int] | None = None
    if since is not None:
        since_key = parse_version(since)
        if since_key is None:
            raise ValueError(f"{since!r} is not a release version like 0.10.0")
        since_clean = since.strip().lstrip("v")

    until_key: tuple[int, int, int, int] | None = None
    if until is not None:
        until_key = parse_version(until)
        if until_key is None:
            raise ValueError(f"{until!r} is not a release version like 0.10.0")

    effective_limit = limit if limit is not None else (3 if since_clean is not None else 1)
    if effective_limit < 1:
        raise ValueError("--limit must be at least 1")

    all_entries = list(entries) if entries is not None else load_changelog()
    matched: list[ChangelogEntry] = []
    for entry in all_entries:
        ver_key = parse_version(entry.version)
        if since_key is not None and (ver_key is None or ver_key <= since_key):
            continue
        if until_key is not None and (ver_key is None or ver_key > until_key):
            continue
        if announced_only and not entry.announced:
            continue
        matched.append(entry)

    truncated = len(matched) > effective_limit
    selected = matched[:effective_limit]
    notes_list = [
        {"version": e.version, "announced": e.announced, "text": e.text_for_lang(norm_lang)}
        for e in selected
    ]
    combined = "\n\n".join(item["text"] for item in notes_list if item["text"])
    if truncated and combined:
        more_line = (
            f"Full release history: {RELEASES_URL}"
            if norm_lang == "en"
            else f"更多历史更新说明请见：{RELEASES_URL}"
        )
        combined = f"{combined}\n\n{more_line}"

    return {
        "installed": __version__,
        "since": since_clean,
        "lang": norm_lang,
        "announcedOnly": announced_only,
        "versions": [item["version"] for item in notes_list],
        "notes": notes_list,
        "text": combined,
        "truncated": truncated,
        "releasesUrl": RELEASES_URL,
    }


def format_changelog_text(payload: dict[str, Any]) -> str:
    """Format a changelog payload with calm user-relay framing."""
    is_en = payload.get("lang") == "en"
    text = str(payload.get("text") or "").strip()
    if not text:
        if payload.get("announcedOnly"):
            return ""
        since = payload.get("since")
        installed = payload.get("installed") or __version__
        if since:
            if is_en:
                return f"No release notes newer than v{since} (installed: {installed})."
            return f"当前版本（{installed}）暂无晚于 v{since} 的更新说明。"
        if is_en:
            return f"No release notes available (installed: {installed})."
        return f"当前版本（{installed}）暂无可用的更新说明。"

    header = _RELAY_EN_HEADER if is_en else _RELAY_ZH_HEADER
    return f"{header}\n{_BEGIN_MARKER}\n{text}\n{_END_MARKER}"


def changelog_notice_enabled() -> bool:
    """True unless the user disabled startup changelog notices via `POB_NO_CHANGELOG_NOTICE=1`."""
    return not env_flag("POB_NO_CHANGELOG_NOTICE")


def seen_version_path(runtime_dir: Path) -> Path:
    return Path(runtime_dir) / SEEN_FILENAME


def read_seen_version(runtime_dir: Path) -> str | None:
    """Read the last-seen release version from `changelog_seen.txt`; None if missing/empty/unparseable."""
    try:
        raw = seen_version_path(runtime_dir).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    first_line = next((line.strip() for line in raw.splitlines() if line.strip()), "")
    if not first_line or parse_version(first_line) is None:
        return None
    return first_line.lstrip("v")


def write_seen_version(runtime_dir: Path, version: str | None = None) -> bool:
    """Atomically write the single-line version watermark to `changelog_seen.txt`; never raises."""
    ver = (version if version is not None else __version__).strip().lstrip("v")
    if parse_version(ver) is None:
        return False
    path = seen_version_path(runtime_dir)
    tmp = path.with_name(f".{SEEN_FILENAME}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(f"{ver}\n", encoding="utf-8", newline="\n")
        os.replace(tmp, path)
        return True
    except OSError:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        return False


def consume_startup_changelog_notice(
    runtime_dir: Path,
    *,
    current_version: str | None = None,
    lang: str | None = None,
    entries: list[ChangelogEntry] | None = None,
) -> str | None:
    """Check and advance the local startup changelog watermark; return formatted notice once on upgrade.

    State machine:
      1. First install (missing/empty/unparseable): seed `changelog_seen.txt` with current version, silent.
      2. Normal startup (`current <= last_seen`): skip immediately, silent.
      3. Upgrade (`current > last_seen`): collect announced entries in `(last_seen, current]`, advance
         watermark to `current` even when 0 match, and return the framed notice only when >= 1 match.
    """
    cur = (current_version if current_version is not None else __version__).strip().lstrip("v")
    cur_key = parse_version(cur)
    if cur_key is None:
        return None

    last_seen = read_seen_version(runtime_dir)
    if last_seen is None:
        write_seen_version(runtime_dir, cur)
        return None

    last_key = parse_version(last_seen)
    if last_key is None:
        write_seen_version(runtime_dir, cur)
        return None

    if cur_key <= last_key:
        return None

    try:
        payload = build_changelog_payload(
            since=last_seen,
            until=cur,
            lang=lang,
            announced_only=True,
            entries=entries,
        )
    except Exception:
        return None

    write_seen_version(runtime_dir, cur)
    if not payload.get("notes"):
        return None
    text = format_changelog_text(payload)
    return text or None
