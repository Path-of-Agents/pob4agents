# SPDX-License-Identifier: GPL-3.0-or-later
"""Errors shared by the CLI, guardrails, and daemon request handlers."""

from __future__ import annotations

import errno
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

_ERROR_ACCESS_DENIED = 5
RUNTIME_DIR_PERMISSION_MARKER = "POB_RUNTIME_DIR"


class RuntimeDirPermissionError(PermissionError):
    """PermissionError carrying actionable `POB_RUNTIME_DIR` escape guidance while preserving OSError fields."""

    def __init__(
        self,
        message: str,
        *,
        original: OSError | None = None,
        target_path: Path | str | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.target_path = str(target_path) if target_path is not None else None
        if original is not None:
            self.errno = original.errno
            self.strerror = original.strerror
            self.filename = original.filename
            self.filename2 = original.filename2
            if hasattr(original, "winerror"):
                self.winerror = original.winerror

    def __str__(self) -> str:
        return self.message


def is_permission_error(exc: BaseException) -> bool:
    """True when `exc` is PermissionError or an OSError with EACCES / WinError 5."""
    if isinstance(exc, PermissionError):
        return True
    if isinstance(exc, OSError):
        if exc.errno == errno.EACCES:
            return True
        if getattr(exc, "winerror", None) == _ERROR_ACCESS_DENIED:
            return True
    return False


def has_runtime_dir_permission_hint(text: str) -> bool:
    """True when `text` already includes the `POB_RUNTIME_DIR` escape guidance."""
    return RUNTIME_DIR_PERMISSION_MARKER in text and (
        "$env:POB_RUNTIME_DIR" in text or "POB_RUNTIME_DIR=" in text
    )


def format_runtime_dir_permission_hint(
    target_path: Path | str | None = None,
    *,
    env_runtime_dir: str | None = None,
) -> str:
    """Format concise, actionable guidance to redirect `POB_RUNTIME_DIR` when writes are blocked."""
    cur_env = os.environ.get("POB_RUNTIME_DIR", "").strip() if env_runtime_dir is None else env_runtime_dir.strip()
    path_note = f"（目标路径: {target_path}）" if target_path else ""
    if cur_env:
        lead = (
            f"提示：当前环境变量 `POB_RUNTIME_DIR`（{cur_env}）指向的路径不可写{path_note}，"
            "可能是安全软件（杀软/受控文件夹访问）、客户端沙箱或目录权限拦截了写入。"
            "请将 `POB_RUNTIME_DIR` 改指到其他用户可写目录后重试："
        )
    else:
        lead = (
            f"提示：默认运行时目录写入被拒绝{path_note}，"
            "可能是安全软件（杀软/受控文件夹访问）或客户端沙箱拦截了默认目录写入。"
            "可将 `POB_RUNTIME_DIR` 指向用户可写的工作区子目录后重试："
        )
    return (
        f"{lead}\n"
        '  PowerShell: $env:POB_RUNTIME_DIR = "./.pob-runtime"; pob bootstrap\n'
        '  POSIX:      POB_RUNTIME_DIR="./.pob-runtime" pob bootstrap'
    )


def append_runtime_dir_permission_hint(
    message: str,
    exc: BaseException | None = None,
    *,
    target_path: Path | str | None = None,
    env_runtime_dir: str | None = None,
) -> str:
    """Idempotently append `POB_RUNTIME_DIR` escape guidance onto `message` for permission errors."""
    if exc is not None and not is_permission_error(exc):
        return message
    if has_runtime_dir_permission_hint(message):
        return message
    eff_target = target_path
    if eff_target is None and exc is not None:
        eff_target = (
            getattr(exc, "target_path", None)
            or getattr(exc, "filename", None)
            or getattr(exc, "filename2", None)
        )
    hint = format_runtime_dir_permission_hint(eff_target, env_runtime_dir=env_runtime_dir)
    base = message.rstrip()
    return f"{base}\n{hint}" if base else hint


def enrich_permission_error(
    exc: OSError,
    *,
    target_path: Path | str | None = None,
    env_runtime_dir: str | None = None,
) -> OSError:
    """Wrap a permission OSError in `RuntimeDirPermissionError` with idempotent `POB_RUNTIME_DIR` guidance."""
    if not is_permission_error(exc):
        return exc
    if isinstance(exc, RuntimeDirPermissionError):
        return exc
    raw = str(exc).strip() or type(exc).__name__
    eff_target = target_path or getattr(exc, "filename", None) or getattr(exc, "filename2", None)
    msg = append_runtime_dir_permission_hint(
        raw,
        exc,
        target_path=eff_target,
        env_runtime_dir=env_runtime_dir,
    )
    return RuntimeDirPermissionError(msg, original=exc, target_path=eff_target)


class DaemonRequestError(RuntimeError):
    """Raised when the PoB daemon rejects a request due to invalid arguments or build state."""


class BootstrapMissingError(RuntimeError):
    """Raised when no local PoB engine exists and GitHub bootstrap failed or is offline."""

    def __init__(self, message: str, update_status: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.update_status = update_status or {}


# The one place pob names the PoE2 product: a refusal points at its install page, never at its commands.
POE2_PRODUCT = "pob4agents2"
POE2_INSTALL_URL = "https://github.com/Path-of-Agents/pob4agents/tree/main/poe2"
_POE2_REDIRECT = {
    "en": "This is Path of Exile 2 input. pob supports Path of Exile 1 only. "
    "For Path of Exile 2, install {product} (pob2): {url}",
    "zh-CN": "这是《流放之路2》(Path of Exile 2) 的内容。pob 只支持《流放之路》1。"
    "如需 PoE2，请安装 {product}（pob2）：{url}",
    "zh-TW": "這是《流亡黯道2》(Path of Exile 2) 的內容。pob 只支援《流亡黯道》1。"
    "如需 PoE2，請安裝 {product}（pob2）：{url}",
}


def poe2_redirect(lang: str = "en") -> str:
    """The refusal line for PoE2 input, in `lang` (`en`, `zh-CN`, `zh-TW`; anything else is English)."""
    return _POE2_REDIRECT.get(lang, _POE2_REDIRECT["en"]).format(product=POE2_PRODUCT, url=POE2_INSTALL_URL)


class CrossGameHallucinationError(DaemonRequestError):
    """Raised when a PoE2-only input or mechanic is sent to `pob`.

    Contract:
      - Always exits CLI with code `1` (request/caller error, never `5` daemon crash).
      - Carries `errorKind = "cross_game_hallucination"` across daemon HTTP `/rpc` and `--json` output.
    """

    error_kind: str = "cross_game_hallucination"

    def __init__(
        self,
        *,
        game: str = "poe1",
        detected_game: str = "poe2",
        trigger: str,
        error: str,
        remediation: str,
        equivalent_command: str | None = None,
        rule_id: str | None = None,
    ) -> None:
        self.game = game
        self.detected_game = detected_game
        self.trigger = trigger
        self.error_message = error
        self.remediation = remediation
        self.equivalent_command = equivalent_command
        self.rule_id = rule_id
        super().__init__(self.format_human())

    def _cli_name(self) -> str:
        return "pob2" if self.game == "poe2" else "pob"

    def format_human(self, lang: str = "en") -> str:
        prefix = f"[{self.game.upper()}-CROSS-GAME-BLOCK]"
        parts = [
            f"{prefix} Detected {self.detected_game.upper()} input in `{self._cli_name()}` "
            f"(trigger: {self.trigger!r}): {self.error_message}",
            f"Remediation: {self.remediation}",
        ]
        if self.equivalent_command:
            parts.append(f"Equivalent command: `{self.equivalent_command}`")
        if self.detected_game == "poe2":
            parts.append(poe2_redirect(lang))
        return "\n".join(parts)

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "game": self.game,
            "ok": False,
            "errorKind": self.error_kind,
            "detectedGame": self.detected_game,
            "trigger": self.trigger,
            "error": self.error_message,
            "remediation": self.remediation,
            "equivalentCommand": self.equivalent_command,
        }
        if self.detected_game == "poe2":
            payload["otherProduct"] = {"name": POE2_PRODUCT, "installUrl": POE2_INSTALL_URL}
        if self.rule_id:
            payload["ruleId"] = self.rule_id
        return payload

    @classmethod
    def from_dict(cls, data: dict[str, Any], *, default_game: str = "poe1") -> CrossGameHallucinationError:
        game = str(data.get("game") or default_game)
        detected = str(data.get("detectedGame") or ("poe1" if game == "poe2" else "poe2"))
        return cls(
            game=game,
            detected_game=detected,
            trigger=str(data.get("trigger") or ""),
            error=str(data.get("error") or "Cross-game input blocked."),
            remediation=str(data.get("remediation") or ""),
            equivalent_command=data.get("equivalentCommand"),
            rule_id=data.get("ruleId"),
        )


class LegacyPatchTrapError(DaemonRequestError):
    """Raised when a removed PoE1 legacy gem/mechanic (e.g. 3.23-3.25) is passed to a mutator (`skill add/set`).

    Contract:
      - Exits CLI with code `1` (request/caller error, never `5` daemon crash).
      - Carries `errorKind = "legacy_patch_trap"` across daemon HTTP `/rpc` and `--json` output.
    """

    error_kind: str = "legacy_patch_trap"

    def __init__(
        self,
        *,
        trigger: str,
        patch_version: str,
        error: str,
        remediation: str,
        equivalent_command: str | None = None,
        rule_id: str | None = None,
    ) -> None:
        self.game = "poe1"
        self.trigger = trigger
        self.patch_version = patch_version
        self.error_message = error
        self.remediation = remediation
        self.equivalent_command = equivalent_command
        self.rule_id = rule_id
        super().__init__(self.format_human())

    def format_human(self) -> str:
        parts = [
            f"[POE1-PATCH-BLOCK] Removed in PoE1 {self.patch_version} (trigger: {self.trigger!r}): {self.error_message}",
            f"Remediation: {self.remediation}",
        ]
        if self.equivalent_command:
            parts.append(f"Suggested command: `{self.equivalent_command}`")
        return "\n".join(parts)

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "game": self.game,
            "ok": False,
            "errorKind": self.error_kind,
            "patchVersion": self.patch_version,
            "trigger": self.trigger,
            "error": self.error_message,
            "remediation": self.remediation,
            "equivalentCommand": self.equivalent_command,
        }
        if self.rule_id:
            payload["ruleId"] = self.rule_id
        return payload

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> LegacyPatchTrapError:
        return cls(
            trigger=str(data.get("trigger") or ""),
            patch_version=str(data.get("patchVersion") or "3.25"),
            error=str(data.get("error") or "Removed legacy PoE1 gem or mechanic."),
            remediation=str(data.get("remediation") or ""),
            equivalent_command=data.get("equivalentCommand"),
            rule_id=data.get("ruleId"),
        )


@dataclass(frozen=True)
class HallucinationWarning:
    """Non-blocking false-friend, legacy-patch, or mistranslation warning attached to valid queries."""

    rule_id: str
    game: str
    category: str
    trigger: str
    summary: str
    poe1_behavior: str
    poe2_behavior: str
    canonical_term: str | None = None
    patch_version: str | None = None
    remediation: str | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "ruleId": self.rule_id,
            "category": self.category,
            "trigger": self.trigger,
            "warning": self.summary,
            "poe1Behavior": self.poe1_behavior,
            "poe2Behavior": self.poe2_behavior,
        }
        if self.canonical_term:
            out["canonicalTerm"] = self.canonical_term
        if self.patch_version:
            out["patchVersion"] = self.patch_version
        if self.remediation:
            out["remediation"] = self.remediation
        return out

    @classmethod
    def from_dict(cls, data: dict[str, Any], *, default_game: str = "poe1") -> HallucinationWarning:
        return cls(
            rule_id=str(data.get("ruleId") or ""),
            game=str(data.get("game") or default_game),
            category=str(data.get("category") or "false_friend"),
            trigger=str(data.get("trigger") or ""),
            summary=str(data.get("warning") or ""),
            poe1_behavior=str(data.get("poe1Behavior") or ""),
            poe2_behavior=str(data.get("poe2Behavior") or ""),
            canonical_term=data.get("canonicalTerm"),
            patch_version=data.get("patchVersion"),
            remediation=data.get("remediation"),
        )

    def format_stderr(self) -> str:
        if self.category == "legacy_patch":
            tag = "[POE1-PATCH-WARN]"
        elif self.game == "poe2":
            tag = "[POE2-TRAP-WARN]"
        else:
            tag = "[POE1-TRAP-WARN]"
        canon = f" (canonical: {self.canonical_term})" if self.canonical_term else ""
        return f"{tag} `{self.trigger}`{canon}: {self.summary}"

    def format_markdown(self) -> str:
        return f"> {self.format_stderr()}"

