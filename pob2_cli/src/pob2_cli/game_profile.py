"""PoE2 game profile, environment isolation contract, and L0 path resolution.

Strict isolation invariants:
  - Reads ONLY ``POB2_*`` environment variables (never ``POB_*``).
  - Uses dedicated app data dirs (``%LOCALAPPDATA%/pob24agents`` on Windows,
    ``$XDG_DATA_HOME/pob24agents`` or ``~/.local/share/pob24agents`` on POSIX,
    and ``pob2_cli/.runtime`` in source checkouts) so ``pob`` and ``pob2`` never
    share state, ports, locks, or caches.
  - Stamps every daemon/CLI JSON envelope with ``"game": "poe2"`` and uses
    ``X-PoB2-Token`` for daemon authentication.
"""

from __future__ import annotations

import logging
import os
import re
import sys
from functools import lru_cache
from pathlib import Path
from typing import Any

_LOG = logging.getLogger(__name__)

GAME_ID: str = "poe2"
GAME_NAME: str = "Path of Exile 2"
CLI_NAME: str = "pob2"
PACKAGE_NAME: str = "pob24agents"
LICENSE_SPDX: str = "GPL-3.0-only"
XML_ROOT_TAG: str = "PathOfBuilding2"
ENGINE_SUBDIR: str = "PoE2"
DATA_SUBDIR: str = "poe2"
APP_DIR_NAME: str = "pob24agents"

# Daemon HTTP & lock isolation (distinct from PoE1 X-PoB-Token / daemon.json)
TOKEN_HEADER: str = "X-PoB2-Token"
DAEMON_STATE_FILENAME: str = "daemon_poe2.json"
DAEMON_LOCK_FILENAME: str = "daemon_poe2.lock"
DAEMON_LOG_FILENAME: str = "daemon_poe2.log"
DAEMON_BOOT_ERROR_FILENAME: str = "daemon_poe2_boot_error.json"
DEFAULT_DAEMON_HOST: str = "127.0.0.1"
DEFAULT_DAEMON_IDLE_SEC: int = 1800

# Environment variable registry (POB2_* ONLY — never POB_*)
ENV_RUNTIME_DIR: str = "POB2_RUNTIME_DIR"
ENV_HOME: str = "POB2_HOME"
ENV_CACHE_DIR: str = "POB2_CACHE_DIR"
ENV_ENGINE_DIR: str = "POB2_ENGINE_DIR"
ENV_ROOT: str = "POB2_ROOT"
ENV_DATA_DIR: str = "POB2_DATA_DIR"
ENV_LEGACY_DIR: str = "POB2_LEGACY_DIR"
ENV_LANG: str = "POB2_LANG"
ENV_SLOT: str = "POB2_SLOT"
ENV_OFFLINE: str = "POB2_OFFLINE"
ENV_PROXY: str = "POB2_PROXY"
ENV_GITHUB_MIRROR: str = "POB2_GITHUB_MIRROR"
ENV_SOURCE: str = "POB2_SOURCE"
ENV_LUAJIT: str = "POB2_LUAJIT"
ENV_ENGINE_CMD: str = "POB2_ENGINE_CMD"
ENV_DAEMON_HOST: str = "POB2_DAEMON_HOST"
ENV_DAEMON_PORT: str = "POB2_DAEMON_PORT"
ENV_DAEMON_IDLE_SEC: str = "POB2_DAEMON_IDLE_SEC"
ENV_OAUTH_CLIENT_ID: str = "POB2_OAUTH_CLIENT_ID"
ENV_TEST_PERF_SLACK: str = "POB2_TEST_PERF_SLACK"
ENV_NO_CHANGELOG_NOTICE: str = "POB2_NO_CHANGELOG_NOTICE"

# PoE2 0.5.5 non-contiguous class integer IDs (TreeData/0_5/tree.lua -> PassiveTree.lua)
POE2_CLASS_IDS: tuple[int, ...] = (1, 2, 6, 7, 8, 9, 10, 11)
POE2_CLASS_NAMES: dict[int, str] = {
    1: "Witch",
    2: "Ranger",
    6: "Warrior",
    7: "Sorceress",
    8: "Huntress",
    9: "Mercenary",
    10: "Monk",
    11: "Druid",
}
POE2_CLASS_NAME_TO_ID: dict[str, int] = {name.lower(): cid for cid, name in POE2_CLASS_NAMES.items()}

# Attribution notice mandated by GPLv3 §7(b)
POE2BRAIN_ATTRIBUTION: str = (
    "Based on poe2brain by lifan-builds (https://github.com/lifan-builds/poe2brain)"
)

__all__ = [
    "APP_DIR_NAME",
    "CLI_NAME",
    "DAEMON_BOOT_ERROR_FILENAME",
    "DAEMON_LOCK_FILENAME",
    "DAEMON_LOG_FILENAME",
    "DAEMON_STATE_FILENAME",
    "DATA_SUBDIR",
    "DEFAULT_DAEMON_HOST",
    "DEFAULT_DAEMON_IDLE_SEC",
    "ENGINE_SUBDIR",
    "ENV_CACHE_DIR",
    "ENV_DAEMON_HOST",
    "ENV_DAEMON_IDLE_SEC",
    "ENV_DAEMON_PORT",
    "ENV_DATA_DIR",
    "ENV_ENGINE_CMD",
    "ENV_ENGINE_DIR",
    "ENV_GITHUB_MIRROR",
    "ENV_HOME",
    "ENV_LANG",
    "ENV_LEGACY_DIR",
    "ENV_LUAJIT",
    "ENV_NO_CHANGELOG_NOTICE",
    "ENV_OAUTH_CLIENT_ID",
    "ENV_OFFLINE",
    "ENV_PROXY",
    "ENV_ROOT",
    "ENV_RUNTIME_DIR",
    "ENV_SLOT",
    "ENV_SOURCE",
    "ENV_TEST_PERF_SLACK",
    "GAME_ID",
    "GAME_NAME",
    "LICENSE_SPDX",
    "PACKAGE_NAME",
    "POE2BRAIN_ATTRIBUTION",
    "POE2_CLASS_IDS",
    "POE2_CLASS_NAMES",
    "POE2_CLASS_NAME_TO_ID",
    "TOKEN_HEADER",
    "XML_ROOT_TAG",
    "default_slot",
    "detect_checkout_pkg_root",
    "discover_latest_tree_version",
    "env_str",
    "get_valid_poe2_class_ids",
    "get_valid_poe2_class_names",
    "has_runtime_data",
    "is_offline",
    "load_poe2_classes_from_tree",
    "resolve_cache_dir",
    "resolve_data_dir_override",
    "resolve_engine_dir_override",
    "resolve_game_dir_if_present",
    "resolve_runtime_dir",
    "stamp_game",
]


def env_str(name: str, default: str = "") -> str:
    """Read a trimmed string value from ``os.environ``."""
    return os.environ.get(name, default).strip()


def is_offline() -> bool:
    """Return True when ``POB2_OFFLINE`` enables offline-only execution."""
    return env_str(ENV_OFFLINE).lower() in ("1", "true", "yes", "on")


def default_slot() -> str:
    """Return normalized default build slot slug from ``POB2_SLOT`` (fallback ``'main'``)."""
    val = env_str(ENV_SLOT)
    return (val or "main").lower()


def stamp_game(payload: dict[str, Any]) -> dict[str, Any]:
    """Return a shallow copy of ``payload`` stamped with ``"game": "poe2"``."""
    out = dict(payload)
    out["game"] = GAME_ID
    return out


def detect_checkout_pkg_root() -> Path | None:
    """Return ``<repo>/pob2_cli`` when running from a source checkout, else None."""
    if getattr(sys, "frozen", False):
        return None
    try:
        parents = Path(__file__).resolve().parents
        if len(parents) > 2:
            pkg_root = parents[2]
            if (pkg_root / "pyproject.toml").is_file() and (pkg_root / "src" / "pob2_cli").is_dir():
                return pkg_root
    except OSError:
        return None
    return None


def has_runtime_data(path: Path) -> bool:
    """Return True when ``path`` contains initialized PoE2 runtime state."""
    try:
        if not path.is_dir():
            return False
        for marker in ("engine", DAEMON_STATE_FILENAME, "update_state.json", "cache", "config.json"):
            if (path / marker).exists():
                return True
        return any(path.glob("slot_*.json"))
    except OSError:
        return False


def resolve_runtime_dir(runtime_dir: Path | None = None) -> Path:
    """Resolve the persistent PoE2 runtime directory with zero overlap with PoE1.

    Priority:
      1. Explicit ``runtime_dir`` argument.
      2. ``POB2_RUNTIME_DIR`` environment variable.
      3. ``POB2_HOME`` environment variable (``<POB2_HOME>/.runtime``).
      4. Source checkout ``<repo>/pob2_cli/.runtime`` (gitignored by ``.runtime/``;
         physically separate from PoE1 ``<repo>/.runtime``).
      5. OS user app data dir:
         - Windows: ``%LOCALAPPDATA%/pob24agents`` (fallback ``~/.pob24agents``)
         - POSIX: ``$XDG_DATA_HOME/pob24agents`` (fallback ``~/.local/share/pob24agents``)
    """
    if runtime_dir is not None:
        return Path(runtime_dir)

    env_rt = env_str(ENV_RUNTIME_DIR)
    if env_rt:
        return Path(env_rt)

    env_home = env_str(ENV_HOME)
    if env_home:
        return Path(env_home) / ".runtime"

    pkg_root = detect_checkout_pkg_root()
    if pkg_root is not None:
        return pkg_root / ".runtime"

    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA", "").strip()
        if local_app_data:
            return Path(local_app_data) / APP_DIR_NAME
        return Path.home() / f".{APP_DIR_NAME}"

    xdg_data = os.environ.get("XDG_DATA_HOME", "").strip()
    if xdg_data:
        return Path(xdg_data) / APP_DIR_NAME
    return Path.home() / ".local" / "share" / APP_DIR_NAME


def resolve_cache_dir(runtime_dir: Path | None = None) -> Path:
    """Resolve the PoE2 cache directory (``POB2_CACHE_DIR`` or ``<runtime_dir>/cache``)."""
    env_cache = env_str(ENV_CACHE_DIR)
    if env_cache:
        return Path(env_cache)
    return resolve_runtime_dir(runtime_dir) / "cache"


def resolve_engine_dir_override() -> Path | None:
    """Return explicit external engine dir from ``POB2_ENGINE_DIR`` or ``POB2_ROOT``."""
    raw = env_str(ENV_ENGINE_DIR) or env_str(ENV_ROOT)
    return Path(raw) if raw else None


def resolve_data_dir_override() -> Path | None:
    """Return explicit external translation/data dir from ``POB2_DATA_DIR``."""
    raw = env_str(ENV_DATA_DIR)
    return Path(raw) if raw else None


_TREE_DIR_VER_RE = re.compile(r"^(\d+)_(\d+)$")
_LUA_SCAN_RE = re.compile(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|--[^\n]*|[{}]')
_LUA_RETURN_RE = re.compile(r"\breturn\s*\{")
_LUA_CLASS_HEADER_RE = re.compile(r'(?:\[\s*"name"\s*\]|name)\s*=\s*"([^"]+)"')
_LUA_INT_ID_RE = re.compile(r'(?:\[\s*"integerId"\s*\]|integerId)\s*=\s*(\d+)')


def _to_game_dir(candidate: Path) -> Path | None:
    if (candidate / ENGINE_SUBDIR / "TreeData").is_dir() or (candidate / ENGINE_SUBDIR / "Data").is_dir():
        return candidate / ENGINE_SUBDIR
    if (candidate / "TreeData").is_dir() or (candidate / "Data").is_dir():
        return candidate
    return None


def resolve_game_dir_if_present(engine_dir: Path | None = None) -> Path | None:
    """Locate an existing local PoB2 ``PoE2/`` game directory (for dynamic TreeData/Data reads)."""
    candidates: list[Path] = []
    if engine_dir is not None:
        candidates.append(Path(engine_dir))
    env_override = resolve_engine_dir_override()
    if env_override is not None:
        candidates.append(env_override)
    candidates.append(resolve_runtime_dir() / "engine")
    env_legacy = env_str(ENV_LEGACY_DIR)
    if env_legacy:
        candidates.append(Path(env_legacy))
    for cand in candidates:
        hit = _to_game_dir(cand)
        if hit is not None:
            return hit
    return None


def _tree_version_sort_key(ver: str) -> tuple[int, int]:
    m = _TREE_DIR_VER_RE.match(ver.strip())
    if m is None:
        return (-1, -1)
    return (int(m.group(1)), int(m.group(2)))


def _find_tree_lua(game_dir: Path, tree_version: str | None = None) -> tuple[str, Path] | None:
    td_root = game_dir / "TreeData"
    if not td_root.is_dir():
        return None
    if tree_version:
        direct = td_root / tree_version.strip() / "tree.lua"
        if direct.is_file():
            return (tree_version.strip(), direct)
    best: tuple[tuple[int, int], str, Path] | None = None
    try:
        entries = list(td_root.iterdir())
    except OSError as exc:
        _LOG.debug("Could not list TreeData dir %s: %s", td_root, exc)
        return None
    for sub in entries:
        if not sub.is_dir():
            continue
        key = _tree_version_sort_key(sub.name)
        if key[0] < 0:
            continue
        lua_path = sub / "tree.lua"
        if lua_path.is_file() and (best is None or key > best[0]):
            best = (key, sub.name, lua_path)
    return (best[1], best[2]) if best is not None else None


def discover_latest_tree_version(engine_dir: Path | None = None, *, default: str = "0_5") -> str:
    """Return latest local ``TreeData/<ver>/tree.lua`` version (e.g. ``1_0``), falling back to ``default``."""
    game_dir = resolve_game_dir_if_present(engine_dir)
    if game_dir is None:
        return default
    found = _find_tree_lua(game_dir)
    return found[0] if found is not None else default


def _extract_lua_table_body(text: str, key: str, *, top_level_return: bool = False) -> str | None:
    """Extract direct child Lua table ``key = { ... }`` without descending into nested tables.

    When ``top_level_return=True``, first enters the file's outer ``return { ... }`` table so
    only depth-1 top-level keys (e.g. ``nodes``, ``classes``, ``jewelSlots``) match, never
    nested subtables like ``groups[N].nodes``.
    """
    scope = text
    if top_level_return:
        ret_m = _LUA_RETURN_RE.search(text)
        if ret_m is None:
            return None
        scope = text[ret_m.end() :]

    key_pat = re.compile(rf'(?:\[\s*"{re.escape(key)}"\s*\]|\b{re.escape(key)}\b)\s*=\s*$')
    depth = 0
    match_start: int | None = None
    prev_brace_end = 0
    window = len(key) + 24

    for m in _LUA_SCAN_RE.finditer(scope):
        tok = m.group(0)
        if tok == "{":
            if depth == 0 and match_start is None:
                prefix = scope[max(prev_brace_end, m.start() - window) : m.start()]
                if key_pat.search(prefix):
                    match_start = m.end()
            depth += 1
        elif tok == "}":
            if depth == 0:
                if top_level_return:
                    return None
                continue
            depth -= 1
            if depth == 0:
                if match_start is not None:
                    return scope[match_start : m.start()]
                prev_brace_end = m.end()
    return None


def _split_top_level_lua_entries(table_body: str) -> list[str]:
    entries: list[str] = []
    depth = 0
    entry_start: int | None = None
    for m in _LUA_SCAN_RE.finditer(table_body):
        tok = m.group(0)
        if tok == "{":
            if depth == 0:
                entry_start = m.end()
            depth += 1
        elif tok == "}":
            if depth == 0:
                break
            depth -= 1
            if depth == 0 and entry_start is not None:
                entries.append(table_body[entry_start : m.start()])
                entry_start = None
    return entries


@lru_cache(maxsize=8)
def _parse_classes_from_tree_lua(lua_path_str: str, mtime_ns: int) -> dict[int, str]:
    _ = mtime_ns
    try:
        text = Path(lua_path_str).read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        _LOG.debug("Could not read tree.lua %s: %s", lua_path_str, exc)
        return {}
    body = _extract_lua_table_body(text, "classes", top_level_return=True)
    if not body:
        return {}
    out: dict[int, str] = {}
    for entry in _split_top_level_lua_entries(body):
        # Strip nested ascendancies block before matching top-level class name/integerId
        asc_body = _extract_lua_table_body(entry, "ascendancies")
        head = entry.replace(asc_body, "") if asc_body else entry
        name_m = _LUA_CLASS_HEADER_RE.search(head)
        id_m = _LUA_INT_ID_RE.search(head)
        if name_m and id_m:
            out[int(id_m.group(1))] = name_m.group(1).strip()
    return out


def load_poe2_classes_from_tree(
    engine_dir: Path | None = None,
    *,
    tree_version: str | None = None,
) -> dict[int, str]:
    """Load ``integerId -> className`` dynamically from local ``TreeData/*/tree.lua`` with safe fallback."""
    game_dir = resolve_game_dir_if_present(engine_dir)
    if game_dir is not None:
        found = _find_tree_lua(game_dir, tree_version=tree_version)
        if found is not None:
            try:
                st_mtime = found[1].stat().st_mtime_ns
            except OSError as exc:
                _LOG.debug("Could not stat tree.lua %s: %s", found[1], exc)
                st_mtime = 0
            parsed = _parse_classes_from_tree_lua(str(found[1]), st_mtime)
            if parsed:
                return dict(parsed)
    return dict(POE2_CLASS_NAMES)


def get_valid_poe2_class_ids(engine_dir: Path | None = None) -> tuple[int, ...]:
    """Return valid PoE2 class integer IDs (union of dynamic ``TreeData`` and fallback profile)."""
    merged = set(POE2_CLASS_IDS) | set(load_poe2_classes_from_tree(engine_dir).keys())
    return tuple(sorted(merged))


def get_valid_poe2_class_names(engine_dir: Path | None = None) -> frozenset[str]:
    """Return lowercase valid PoE2 class names from dynamic ``TreeData`` (falling back to bundled 0.5.5)."""
    names = {nm.lower() for nm in load_poe2_classes_from_tree(engine_dir).values() if nm}
    return frozenset(names)
