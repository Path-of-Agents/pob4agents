"""Offline unit tests for PoE1 inline >4KB size guard and `--clipboard` input flow."""

from __future__ import annotations

import ctypes
import hashlib
import subprocess
from pathlib import Path
from typing import Any

import pytest
from click.testing import CliRunner

from pob_cli import cli as cli_mod
from pob_cli import os_util
from pob_cli.cli_common import MAX_INLINE_SOURCE_CHARS, _prepare_load_source_with_stage
from pob_cli.importers_codec import xml_to_share_code

_FAKE_LOAD_RES: dict[str, Any] = {
    "importMethod": "code",
    "buildInfo": {
        "level": 95,
        "className": "Templar",
        "ascendClassName": "Hierophant",
        "treeVersion": "3_30",
        "points": {"used": 115, "usedMax": 123, "ascUsed": 8, "ascMax": 8},
    },
    "buildHeader": {
        "mainSocketGroup": {"index": 1, "list": ["Archmage"]},
        "mainSkill": {"index": 1, "list": ["Ice Nova of Frostbolts"]},
    },
}

_FAKE_DIAGNOSE_RES: dict[str, Any] = {
    "mode": "single",
    "target": "main",
    "buildInfo": {"level": 95, "className": "Templar", "ascendClassName": "Hierophant"},
    "summary": {},
}


def _make_poe1_xml(*, min_chars: int = 0, marker: str = "POE1_SAMPLE") -> str:
    """Build a valid PoE1 `<PathOfBuilding>` XML string with optional deterministic padding."""
    pad = ""
    if min_chars > 0:
        chunks: list[str] = []
        i = 0
        while sum(len(c) for c in chunks) < min_chars:
            chunks.append(hashlib.sha256(f"{marker}:{i}".encode()).hexdigest())
            i += 1
        pad = "".join(chunks)
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        "<PathOfBuilding>\n"
        '  <Build level="95" className="Templar" ascendClassName="Hierophant" targetVersion="3_0" />\n'
        f"  <Notes>{marker}:{pad}</Notes>\n"
        "</PathOfBuilding>"
    )


def _make_large_share_code(min_code_chars: int = MAX_INLINE_SOURCE_CHARS + 512) -> str:
    """Generate a valid zlib+base64 PoE1 share code strictly longer than `min_code_chars`."""
    # Hex SHA-256 digests compress ~2:1, so generate enough entropy for the base64 code to exceed threshold.
    xml = _make_poe1_xml(min_chars=min_code_chars * 3, marker="LARGE_CODE_TEST")
    code = xml_to_share_code(xml)
    assert len(code) > min_code_chars
    return code


def _patch_daemon(monkeypatch: pytest.MonkeyPatch, calls: list[tuple[str, dict[str, Any]]]) -> None:
    def _fake_daemon(action: str, params: dict[str, Any] | None = None, **_kwargs: Any) -> dict[str, Any]:
        calls.append((action, dict(params or {})))
        if action == "diagnose":
            return dict(_FAKE_DIAGNOSE_RES)
        return dict(_FAKE_LOAD_RES)

    monkeypatch.setattr(cli_mod, "_daemon_call", _fake_daemon)


# ---------------------------------------------------------------------------
# 1. Inline > 4,096 char hard guard (load, diagnose, diagnose --compare)
# ---------------------------------------------------------------------------


def test_inline_short_code_and_boundary_4096_allowed(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    short_code = xml_to_share_code(_make_poe1_xml())
    assert len(short_code) <= MAX_INLINE_SOURCE_CHARS

    res = CliRunner().invoke(cli_mod.main, ["load", short_code])
    assert res.exit_code == 0, res.output
    assert calls and calls[0][0] == "load"
    assert calls[0][1]["source"] == short_code

    # Exact 4096-char inline string is allowed through the size guard.
    exact_boundary = "A" * MAX_INLINE_SOURCE_CHARS
    resolved_src, resolved_xml, _ = _prepare_load_source_with_stage(exact_boundary)
    assert resolved_src == exact_boundary
    assert resolved_xml is None


@pytest.mark.parametrize("kind", ["base64", "xml"])
def test_load_rejects_inline_over_4096_without_echoing_payload(
    monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    sentinel = "UNIQUE_INLINE_SECRET_MARKER_7731"
    if kind == "base64":
        payload = sentinel + ("A" * (MAX_INLINE_SOURCE_CHARS + 50))
    else:
        payload = _make_poe1_xml(min_chars=MAX_INLINE_SOURCE_CHARS + 200, marker=sentinel)
    assert len(payload) > MAX_INLINE_SOURCE_CHARS

    res = CliRunner().invoke(cli_mod.main, ["load", payload])
    assert res.exit_code == 1
    assert not calls, "daemon must never be called when inline size guard rejects"
    assert str(len(payload)) in res.output
    assert "--clipboard" in res.output
    assert "@build.txt" in res.output
    assert sentinel not in res.output
    assert payload[:24] not in res.output


def test_diagnose_and_compare_reject_inline_over_4096_without_echo(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    sentinel = "DIAGNOSE_SECRET_SNIPPET_8822"
    big_xml = _make_poe1_xml(min_chars=MAX_INLINE_SOURCE_CHARS + 128, marker=sentinel)

    res_src = CliRunner().invoke(cli_mod.main, ["diagnose", big_xml])
    assert res_src.exit_code == 1
    assert not calls
    assert str(len(big_xml)) in res_src.output
    assert sentinel not in res_src.output

    res_cmp = CliRunner().invoke(cli_mod.main, ["diagnose", "--compare", big_xml])
    assert res_cmp.exit_code == 1
    assert not calls
    assert str(len(big_xml)) in res_cmp.output
    assert sentinel not in res_cmp.output


def test_at_file_and_urls_bypass_4096_inline_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)

    # @file pointing to >4KB XML
    xml_file = tmp_path / "big_build.xml"
    xml_file.write_text(_make_poe1_xml(min_chars=MAX_INLINE_SOURCE_CHARS + 1024), encoding="utf-8")
    res_xml = CliRunner().invoke(cli_mod.main, ["load", f"@{xml_file}"])
    assert res_xml.exit_code == 0, res_xml.output
    assert calls[-1][1].get("xml_code")

    # @file pointing to >4KB Base64 code
    big_code = _make_large_share_code()
    code_file = tmp_path / "big_code.txt"
    code_file.write_text(big_code, encoding="utf-8")
    res_code = CliRunner().invoke(cli_mod.main, ["load", f"@{code_file}"])
    assert res_code.exit_code == 0, res_code.output
    assert calls[-1][1].get("source") == big_code

    # Long https:// URL is not rejected by inline size guard
    long_url = "https://pobb.in/abc123?" + ("q=" + "x" * (MAX_INLINE_SOURCE_CHARS + 200))
    res_url = CliRunner().invoke(cli_mod.main, ["load", long_url])
    assert res_url.exit_code == 0, res_url.output
    assert calls[-1][1].get("source") == long_url


def test_path_exists_oserror_or_valueerror_handled_safely(monkeypatch: pytest.MonkeyPatch) -> None:
    def _boom(_self: Path) -> bool:
        raise ValueError("embedded null byte")

    monkeypatch.setattr(Path, "exists", _boom)
    src, xml_code, _ = _prepare_load_source_with_stage("short_test_code")
    assert src == "short_test_code"
    assert xml_code is None


# ---------------------------------------------------------------------------
# 2. `pob load --clipboard` and `pob diagnose --clipboard`
# ---------------------------------------------------------------------------


def test_load_clipboard_accepts_large_base64_over_4096(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    big_code = _make_large_share_code()
    assert len(big_code) > MAX_INLINE_SOURCE_CHARS
    monkeypatch.setattr(os_util, "read_clipboard_text", lambda **_kw: f"  {big_code}\r\n")

    res = CliRunner().invoke(cli_mod.main, ["load", "--clipboard"])
    assert res.exit_code == 0, res.output
    assert calls and calls[0][0] == "load"
    assert calls[0][1]["source"] == big_code
    assert big_code[:32] not in res.output


def test_load_clipboard_accepts_xml_and_build_urls(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)

    # Large XML from clipboard
    big_xml = _make_poe1_xml(min_chars=MAX_INLINE_SOURCE_CHARS + 512)
    monkeypatch.setattr(os_util, "read_clipboard_text", lambda **_kw: big_xml)
    res_xml = CliRunner().invoke(cli_mod.main, ["load", "--clipboard"])
    assert res_xml.exit_code == 0, res_xml.output
    assert calls[-1][1].get("xml_code")

    # pobb.in URL from clipboard
    pobb_url = "https://pobb.in/AWqOLSSmyG"
    monkeypatch.setattr(os_util, "read_clipboard_text", lambda **_kw: pobb_url)
    res_pobb = CliRunner().invoke(cli_mod.main, ["load", "--clipboard"])
    assert res_pobb.exit_code == 0, res_pobb.output
    assert calls[-1][1].get("source") == pobb_url

    # pathofexile.com profile URL from clipboard
    profile_url = "https://www.pathofexile.com/account/view-profile/ExileAccount-1234/characters"
    monkeypatch.setattr(os_util, "read_clipboard_text", lambda **_kw: profile_url)
    res_prof = CliRunner().invoke(cli_mod.main, ["load", "--clipboard"])
    assert res_prof.exit_code == 0, res_prof.output
    assert calls[-1][1].get("source") == profile_url


def test_diagnose_clipboard_and_no_arg_semantics(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    big_code = _make_large_share_code()
    monkeypatch.setattr(os_util, "read_clipboard_text", lambda **_kw: big_code)

    res_clip = CliRunner().invoke(cli_mod.main, ["diagnose", "--clipboard", "--json"])
    assert res_clip.exit_code == 0, res_clip.output
    assert calls[-1][0] == "diagnose"
    assert calls[-1][1]["source"] == big_code

    # Mutual exclusion: SOURCE + --clipboard -> exit 1
    res_both = CliRunner().invoke(cli_mod.main, ["diagnose", "https://pobb.in/abc", "--clipboard"])
    assert res_both.exit_code == 1
    assert "Cannot pass both SOURCE and --clipboard" in res_both.output

    # No args: preserves existing "diagnose currently loaded build" behavior
    calls.clear()
    res_cur = CliRunner().invoke(cli_mod.main, ["diagnose", "--json"])
    assert res_cur.exit_code == 0, res_cur.output
    assert calls and calls[0][0] == "diagnose"
    assert "source" not in calls[0][1] and "xml_code" not in calls[0][1]


def test_load_mutual_exclusion_and_missing_source(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)

    res_both = CliRunner().invoke(cli_mod.main, ["load", "https://pobb.in/abc", "--clipboard"])
    assert res_both.exit_code == 1
    assert not calls
    assert "Cannot pass both SOURCE and --clipboard" in res_both.output

    res_none = CliRunner().invoke(cli_mod.main, ["load"])
    assert res_none.exit_code == 1
    assert not calls
    assert "--clipboard" in res_none.output


@pytest.mark.parametrize("raw_clip", ["", "   \r\n\t  "])
def test_load_clipboard_empty_or_whitespace_rejected(
    monkeypatch: pytest.MonkeyPatch, raw_clip: str
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    monkeypatch.setattr(os_util, "read_clipboard_text", lambda **_kw: raw_clip)

    res = CliRunner().invoke(cli_mod.main, ["load", "--clipboard"])
    assert res.exit_code == 1
    assert not calls
    assert "empty" in res.output.lower()
    assert "@build.txt" in res.output


@pytest.mark.parametrize("extra_args", [[], ["--json"]])
def test_load_clipboard_secret_zero_leak_in_text_and_json(
    monkeypatch: pytest.MonkeyPatch, extra_args: list[str]
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    secret = "POESESSID=super_secret_token_999"
    monkeypatch.setattr(os_util, "read_clipboard_text", lambda **_kw: secret)

    res = CliRunner().invoke(cli_mod.main, ["load", "--clipboard", *extra_args])
    assert res.exit_code == 1
    assert not calls
    expected = (
        f"Clipboard does not contain a valid PoB export code, XML, or build URL (read {len(secret)} chars). "
        "Copy the build code from Path of Building or save it to a file and pass @build.txt."
    )
    assert expected in res.output
    assert "POESESSID" not in res.output
    assert "super_secret_token_999" not in res.output


# ---------------------------------------------------------------------------
# 3. Cross-platform clipboard backend fallback tests (offline, mocked)
# ---------------------------------------------------------------------------


def test_linux_missing_clipboard_tools_falls_back_gracefully(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(os_util.shutil, "which", lambda _name: None)
    monkeypatch.setattr(os_util, "_is_wsl", lambda: False)
    monkeypatch.setattr(os_util.sys, "platform", "linux")

    with pytest.raises(os_util.ClipboardError) as exc_info:
        os_util.read_clipboard_text()
    assert "@build.txt" in str(exc_info.value)

    # Also verify CLI surfaces exit 1 with @build.txt guidance
    res = CliRunner().invoke(cli_mod.main, ["load", "--clipboard"])
    assert res.exit_code == 1
    assert "@build.txt" in res.output


def test_linux_clipboard_probes_wl_paste_then_xclip(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(os_util, "_is_wsl", lambda: False)
    monkeypatch.setattr(os_util.shutil, "which", lambda name: f"/usr/bin/{name}" if name in ("wl-paste", "xclip") else None)
    seen_cmds: list[list[str]] = []

    class _FakeSub:
        @staticmethod
        def run(cmd: list[str], **_kw: Any) -> subprocess.CompletedProcess[str]:
            seen_cmds.append(list(cmd))
            if cmd[0] == "wl-paste":
                return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="no wayland")
            return subprocess.CompletedProcess(cmd, 0, stdout="https://pobb.in/xclipOK", stderr="")

    text = os_util.read_clipboard_text(platform="linux", sub=_FakeSub)
    assert text == "https://pobb.in/xclipOK"
    assert [c[0] for c in seen_cmds] == ["wl-paste", "xclip"]


def test_macos_clipboard_uses_pbpaste(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(os_util.shutil, "which", lambda name: "/usr/bin/pbpaste" if name == "pbpaste" else None)

    class _FakeSub:
        @staticmethod
        def run(cmd: list[str], **_kw: Any) -> subprocess.CompletedProcess[str]:
            return subprocess.CompletedProcess(cmd, 0, stdout="https://pobb.in/macOK", stderr="")

    assert os_util.read_clipboard_text(platform="darwin", sub=_FakeSub) == "https://pobb.in/macOK"


def test_windows_ctypes_clipboard_retries_and_cleans_up(monkeypatch: pytest.MonkeyPatch) -> None:
    buf = ctypes.create_unicode_buffer("https://pobb.in/winOK")
    ptr_addr = ctypes.addressof(buf)
    events: list[str] = []
    open_attempts = {"n": 0}

    class _FakeUser32:
        def OpenClipboard(self, _hwnd: Any) -> int:
            open_attempts["n"] += 1
            events.append("open")
            return 1 if open_attempts["n"] >= 2 else 0

        def IsClipboardFormatAvailable(self, fmt: int) -> int:
            assert fmt == 13
            return 1

        def GetClipboardData(self, fmt: int) -> int:
            assert fmt == 13
            return 0x1234

        def CloseClipboard(self) -> int:
            events.append("close")
            return 1

    class _FakeKernel32:
        def GlobalLock(self, handle: int) -> int:
            assert handle == 0x1234
            events.append("lock")
            return ptr_addr

        def GlobalUnlock(self, handle: int) -> int:
            assert handle == 0x1234
            events.append("unlock")
            return 1

    monkeypatch.setattr(os_util, "_get_clipboard_win32", lambda: (_FakeUser32(), _FakeKernel32()))
    monkeypatch.setattr(os_util.time, "sleep", lambda _sec: None)

    assert os_util._read_clipboard_windows(retries=3, retry_delay=0.0) == "https://pobb.in/winOK"
    assert events == ["open", "open", "lock", "unlock", "close"]


# ---------------------------------------------------------------------------
# 4. macOS sandbox stop-loss & `pob load -` / `pob diagnose -` stdin channel
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("returncode", "stdout"),
    [
        (1, ""),
        (0, ""),
        (0, "   \n\t  "),
    ],
)
def test_macos_clipboard_sandbox_failure_and_empty_emit_stop_loss_guidance(
    monkeypatch: pytest.MonkeyPatch,
    returncode: int,
    stdout: str,
) -> None:
    monkeypatch.setattr(os_util.sys, "platform", "darwin")
    monkeypatch.setattr(os_util.shutil, "which", lambda name: "/usr/bin/pbpaste" if name == "pbpaste" else None)

    class _FakeSub:
        @staticmethod
        def run(cmd: list[str], **_kw: Any) -> subprocess.CompletedProcess[str]:
            return subprocess.CompletedProcess(cmd, returncode, stdout=stdout, stderr="sandbox denied")

    with pytest.raises(os_util.ClipboardError) as exc_info:
        os_util.read_clipboard_text(platform="darwin", sub=_FakeSub)
    msg = str(exc_info.value)
    assert "macOS sandbox" in msg
    assert "Do not retry" in msg
    assert "osascript" in msg
    assert "pobb.in" in msg
    assert "@build.txt" in msg
    assert "pob load -" in msg

    monkeypatch.setattr(os_util, "subprocess", _FakeSub)
    monkeypatch.setattr(os_util, "_run_clipboard_cmd", lambda cmd, **_kw: (returncode == 0, stdout))
    res = CliRunner().invoke(cli_mod.main, ["load", "--clipboard"])
    assert res.exit_code == 1
    assert "macOS sandbox" in res.output
    assert "osascript" in res.output
    assert "pob load -" in res.output


def test_stdin_load_and_diagnose_accept_over_4096_code_and_xml_without_echo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    big_code = _make_large_share_code()
    big_xml = _make_poe1_xml(min_chars=MAX_INLINE_SOURCE_CHARS + 512, marker="STDIN_XML_MARKER")
    assert len(big_code) > MAX_INLINE_SOURCE_CHARS
    assert len(big_xml) > MAX_INLINE_SOURCE_CHARS

    runner = CliRunner()
    r_load_code = runner.invoke(cli_mod.main, ["load", "-"], input=big_code)
    assert r_load_code.exit_code == 0, r_load_code.output
    assert calls[-1][0] == "load" and calls[-1][1]["source"] == big_code
    assert big_code[:32] not in r_load_code.output

    r_load_xml = runner.invoke(cli_mod.main, ["load", "-"], input=big_xml)
    assert r_load_xml.exit_code == 0, r_load_xml.output
    assert calls[-1][0] == "load" and calls[-1][1].get("xml_code")
    assert "STDIN_XML_MARKER" not in r_load_xml.output

    r_diag_code = runner.invoke(cli_mod.main, ["diagnose", "-", "--json"], input=big_code)
    assert r_diag_code.exit_code == 0, r_diag_code.output
    assert calls[-1][0] == "diagnose" and calls[-1][1]["source"] == big_code

    r_diag_cmp = runner.invoke(cli_mod.main, ["diagnose", "--compare", "-", "--json"], input=big_xml)
    assert r_diag_cmp.exit_code == 0, r_diag_cmp.output
    assert calls[-1][0] == "diagnose" and calls[-1][1].get("compare_xml_code")
    assert "source" not in calls[-1][1] and "xml_code" not in calls[-1][1]


@pytest.mark.parametrize("raw_stdin", ["", "   \r\n\t  "])
def test_stdin_empty_or_whitespace_rejected(monkeypatch: pytest.MonkeyPatch, raw_stdin: str) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    res = CliRunner().invoke(cli_mod.main, ["load", "-"], input=raw_stdin)
    assert res.exit_code == 1
    assert not calls
    assert "empty" in res.output.lower()
    assert "@build.txt" in res.output
    assert "pobb.in" in res.output


@pytest.mark.parametrize("extra_args", [[], ["--json"]])
def test_stdin_secret_zero_leak_in_text_and_json(
    monkeypatch: pytest.MonkeyPatch, extra_args: list[str]
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    secret = "POESESSID=secret123"
    res = CliRunner().invoke(cli_mod.main, ["load", "-", *extra_args], input=secret)
    assert res.exit_code == 1
    assert not calls
    assert f"(read {len(secret)} chars)" in res.output
    assert "@build.txt" in res.output
    assert "POESESSID" not in res.output
    assert "secret123" not in res.output


def test_stdin_mutual_exclusion_guards(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)
    runner = CliRunner()

    r_load_both = runner.invoke(cli_mod.main, ["load", "-", "--clipboard"], input="https://pobb.in/abc")
    assert r_load_both.exit_code == 1
    assert "Cannot pass both SOURCE and --clipboard" in r_load_both.output

    r_diag_both = runner.invoke(cli_mod.main, ["diagnose", "-", "--clipboard"], input="https://pobb.in/abc")
    assert r_diag_both.exit_code == 1
    assert "Cannot pass both SOURCE and --clipboard" in r_diag_both.output

    r_diag_double_stdin = runner.invoke(
        cli_mod.main, ["diagnose", "-", "--compare", "-"], input="https://pobb.in/abc"
    )
    assert r_diag_double_stdin.exit_code == 1
    assert "both SOURCE and --compare" in r_diag_double_stdin.output
    assert not calls


def test_stdin_tty_and_none_fail_fast_without_blocking(monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace

    from pob_cli import cli_inputs

    calls: list[tuple[str, dict[str, Any]]] = []
    _patch_daemon(monkeypatch, calls)

    class _FakeTTY:
        def isatty(self) -> bool:
            return True

        def read(self) -> str:
            raise AssertionError("must not block reading TTY")

    monkeypatch.setattr(cli_inputs, "sys", SimpleNamespace(stdin=_FakeTTY()))
    runner = CliRunner()
    for argv in (["load", "-"], ["diagnose", "-"]):
        res = runner.invoke(cli_mod.main, argv)
        assert res.exit_code == 1
        assert "No stdin data:" in res.output
        assert "pbpaste | pob load -" in res.output
        assert "--clipboard" in res.output
        assert "@build.txt" in res.output

    monkeypatch.setattr(cli_inputs, "sys", SimpleNamespace(stdin=None))
    res_none = runner.invoke(cli_mod.main, ["load", "-"])
    assert res_none.exit_code == 1
    assert "No stdin data:" in res_none.output
    assert not calls
