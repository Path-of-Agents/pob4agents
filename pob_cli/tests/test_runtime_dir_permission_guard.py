"""Offline tests for POB_RUNTIME_DIR permission-error guidance and SKILL.md lightweight constraints."""

from __future__ import annotations

import errno
import json
import threading
from pathlib import Path
from typing import Any

import pytest
from click.testing import CliRunner

import pob_cli.daemon as daemon_mod
from pob_cli import cli, updater
from pob_cli.daemon import client as daemon_client_mod
from pob_cli.daemon import runtime as daemon_runtime_mod
from pob_cli.errors import (
    RuntimeDirPermissionError,
    append_runtime_dir_permission_hint,
    enrich_permission_error,
    format_runtime_dir_permission_hint,
    has_runtime_dir_permission_hint,
    is_permission_error,
)
from pob_cli.game_data import paths as gd_paths_mod
from pob_cli.updater import bootstrap as bootstrap_mod
from pob_cli.updater import state as state_mod
from pob_cli.updater import sync as sync_mod
from pob_cli.updater.engine_lock import EngineBusyError, EngineLockError, engine_update_lock
from pob_cli.updater.state import save_update_state

REPO_ROOT = Path(__file__).resolve().parents[2]


def _make_winerror5(path: Path | str) -> OSError:
    err = OSError(errno.EACCES, "Access is denied", str(path))
    err.winerror = 5
    return err


def _count_hint_occurrences(text: str) -> int:
    return text.count("$env:POB_RUNTIME_DIR")


# ---------------------------------------------------------------------------
# 1. Single-source L0 helper tests (`errors.py`)
# ---------------------------------------------------------------------------


def test_is_permission_error_detection() -> None:
    assert is_permission_error(PermissionError(13, "Permission denied", "/restricted/rt"))
    assert is_permission_error(OSError(errno.EACCES, "Permission denied", "/restricted/rt"))
    win_err = OSError(0, "Access is denied", "/restricted/rt")
    win_err.winerror = 5
    assert is_permission_error(win_err)

    assert not is_permission_error(OSError(errno.ENOENT, "No such file"))
    assert not is_permission_error(RuntimeError("generic failure"))


def test_format_and_idempotency_unset_vs_set_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    hint_default = format_runtime_dir_permission_hint("/restricted/default")
    assert "POB_RUNTIME_DIR" in hint_default
    assert "$env:POB_RUNTIME_DIR" in hint_default
    assert 'POB_RUNTIME_DIR="./.pob-runtime"' in hint_default
    assert "/restricted/default" in hint_default
    assert "默认运行时目录" in hint_default

    monkeypatch.setenv("POB_RUNTIME_DIR", "/custom/readonly-rt")
    hint_custom = format_runtime_dir_permission_hint("/custom/readonly-rt/engine")
    assert "/custom/readonly-rt" in hint_custom
    assert "不可写" in hint_custom
    assert "$env:POB_RUNTIME_DIR" in hint_custom
    assert 'POB_RUNTIME_DIR="./.pob-runtime"' in hint_custom

    # Idempotent: applying twice never duplicates guidance.
    raw_exc = _make_winerror5("/custom/readonly-rt/engine")
    once = append_runtime_dir_permission_hint("Write failed", raw_exc)
    twice = append_runtime_dir_permission_hint(once, raw_exc)
    assert twice == once
    assert _count_hint_occurrences(twice) == 1
    assert has_runtime_dir_permission_hint(once)

    enriched = enrich_permission_error(raw_exc, target_path="/custom/readonly-rt/engine")
    assert isinstance(enriched, PermissionError)
    assert isinstance(enriched, RuntimeDirPermissionError)
    assert enriched.errno == errno.EACCES
    assert getattr(enriched, "winerror", None) == 5
    assert enrich_permission_error(enriched) is enriched
    assert _count_hint_occurrences(str(enriched)) == 1


# ---------------------------------------------------------------------------
# 2. `updater/engine_lock.py`: permission denied vs normal lock contention
# ---------------------------------------------------------------------------


def test_engine_lock_permission_denied_surfaces_pob_runtime_dir_hint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    engine = tmp_path / "locked-engine"

    def _deny_mkdir(self: Path, *args: Any, **kwargs: Any) -> None:
        if self == engine:
            raise _make_winerror5(self)

    monkeypatch.setattr(Path, "mkdir", _deny_mkdir)
    with pytest.raises(EngineLockError) as caught:
        with engine_update_lock(engine):
            pass

    assert not isinstance(caught.value, EngineBusyError)
    msg = str(caught.value)
    assert str(engine) in msg
    assert "POB_RUNTIME_DIR" in msg
    assert "$env:POB_RUNTIME_DIR" in msg
    assert _count_hint_occurrences(msg) == 1


def test_engine_lock_normal_contention_does_not_misreport_pob_runtime_dir(tmp_path: Path) -> None:
    engine = tmp_path / "busy-engine"
    taken, release = threading.Event(), threading.Event()

    def _holder() -> None:
        with engine_update_lock(engine):
            taken.set()
            release.wait(timeout=30)

    thread = threading.Thread(target=_holder, daemon=True)
    thread.start()
    assert taken.wait(timeout=10)
    try:
        with pytest.raises(EngineBusyError) as caught:
            with engine_update_lock(engine):
                pass
        msg = str(caught.value)
        assert "installing or updating the engine" in msg
        assert "POB_RUNTIME_DIR" not in msg
        assert "$env:POB_RUNTIME_DIR" not in msg
    finally:
        release.set()
        thread.join(timeout=10)


# ---------------------------------------------------------------------------
# 3. `updater/state.py`: `_replace_when_free` & `save_update_state`
# ---------------------------------------------------------------------------


def test_save_update_state_replace_permission_error_enriches_without_duplication(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    rt = tmp_path / "rt"
    rt.mkdir(parents=True)

    def _always_deny(_src: Any, dst: Any) -> None:
        raise _make_winerror5(dst)

    monkeypatch.setattr(state_mod.os, "replace", _always_deny)
    monkeypatch.setattr(state_mod.time, "sleep", lambda _s: None)

    with pytest.raises(PermissionError) as caught:
        save_update_state({"state": "up_to_date"}, rt)

    msg = str(caught.value)
    assert "Access is denied" in msg
    assert "update_state.json" in msg
    assert "POB_RUNTIME_DIR" in msg
    assert _count_hint_occurrences(msg) == 1
    assert list(rt.iterdir()) == []


def test_save_update_state_mkdir_permission_error_enriches_with_custom_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rt = tmp_path / "blocked-rt"
    monkeypatch.setenv("POB_RUNTIME_DIR", str(rt))

    def _deny_mkdir(self: Path, *args: Any, **kwargs: Any) -> None:
        if self == rt:
            raise PermissionError(errno.EACCES, "Permission denied", str(self))

    monkeypatch.setattr(Path, "mkdir", _deny_mkdir)
    with pytest.raises(PermissionError) as caught:
        save_update_state({"state": "up_to_date"}, rt)

    msg = str(caught.value)
    assert str(rt) in msg
    assert "不可写" in msg
    assert _count_hint_occurrences(msg) == 1


# ---------------------------------------------------------------------------
# 4. Daemon, game_data cache dir, and locale_cfg write guards
# ---------------------------------------------------------------------------


def test_daemon_and_runtime_aux_writers_enrich_permission_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    rt = tmp_path / "rt"
    rt.mkdir()

    # write_private_json
    monkeypatch.setattr(
        daemon_runtime_mod.os,
        "open",
        lambda *_a, **_k: (_ for _ in ()).throw(_make_winerror5(rt / "daemon.json")),
    )
    with pytest.raises(PermissionError) as caught_priv:
        daemon_runtime_mod.write_private_json(rt / "daemon.json", {"pid": 1})
    assert "POB_RUNTIME_DIR" in str(caught_priv.value)
    assert _count_hint_occurrences(str(caught_priv.value)) == 1
    monkeypatch.undo()

    # _ensure_daemon mkdir failure
    blocked_rt = tmp_path / "blocked-daemon-rt"
    real_mkdir = Path.mkdir

    def _deny_blocked(self: Path, *args: Any, **kwargs: Any) -> None:
        if self == blocked_rt:
            raise _make_winerror5(self)
        real_mkdir(self, *args, **kwargs)

    monkeypatch.setattr(Path, "mkdir", _deny_blocked)
    with pytest.raises(PermissionError) as caught_daemon:
        daemon_client_mod._ensure_daemon(blocked_rt)
    assert "POB_RUNTIME_DIR" in str(caught_daemon.value)

    # game_data._shared_cache_dir mkdir failure
    monkeypatch.setenv("POB_CACHE_DIR", str(blocked_rt))
    with pytest.raises(PermissionError) as caught_cache:
        gd_paths_mod._shared_cache_dir(blocked_rt)
    assert "POB_RUNTIME_DIR" in str(caught_cache.value)

    # `pob lang` surfaces clean POB_RUNTIME_DIR guidance when config.json cannot be written
    monkeypatch.setenv("POB_RUNTIME_DIR", str(blocked_rt))
    res_lang = CliRunner().invoke(cli.main, ["lang", "en"])
    assert res_lang.exit_code == 5, res_lang.output
    assert "Traceback" not in res_lang.output
    assert "POB_RUNTIME_DIR" in res_lang.output


def test_ensure_daemon_lock_permission_fails_fast_while_file_exists_waits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    rt = tmp_path / "existing-rt"
    rt.mkdir()
    lock_file = rt / "daemon.start.lock"

    # Case 1: rt_dir exists, os.open(daemon.start.lock) raises WinError 5 -> fail fast, never sleep/wait 60s.
    sleep_calls = 0

    def _no_sleep(_sec: float) -> None:
        nonlocal sleep_calls
        sleep_calls += 1

    monkeypatch.setattr(daemon_client_mod.time, "sleep", _no_sleep)
    monkeypatch.setattr(
        daemon_client_mod.os,
        "open",
        lambda *_a, **_k: (_ for _ in ()).throw(_make_winerror5(lock_file)),
    )
    with pytest.raises(PermissionError) as caught:
        daemon_client_mod._ensure_daemon(rt)
    assert sleep_calls == 0
    assert str(lock_file) in str(caught.value)
    assert "POB_RUNTIME_DIR" in str(caught.value)
    assert _count_hint_occurrences(str(caught.value)) == 1

    # Case 2: FileExistsError still enters the normal concurrent-wait branch and succeeds when peer starts.
    fake_state = {"pid": 12345, "port": 54321, "token": "tok"}
    fake_status = {"ok": True, "pid": 12345}
    monkeypatch.setattr(
        daemon_client_mod.os,
        "open",
        lambda *_a, **_k: (_ for _ in ()).throw(FileExistsError(errno.EEXIST, "File exists", str(lock_file))),
    )
    monkeypatch.setattr(daemon_mod, "read_daemon_state", lambda *_a, **_k: fake_state)
    monkeypatch.setattr(daemon_client_mod, "_probe_daemon", lambda *_a, **_k: fake_status)

    st, status = daemon_client_mod._ensure_daemon(rt)
    assert st == fake_state
    assert status == fake_status


def test_apply_and_finalize_update_staging_permission_raises_not_network_degraded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    rt = tmp_path / "rt"
    write_dir = rt / "engine"
    write_dir.mkdir(parents=True)

    monkeypatch.setattr(
        sync_mod,
        "_stage_incremental_updates",
        lambda *_a, **_k: (_ for _ in ()).throw(_make_winerror5(write_dir / ".staging")),
    )
    with pytest.raises(PermissionError) as caught:
        sync_mod._apply_and_finalize_update(
            write_dir=write_dir,
            rt_dir=rt,
            prev_state={},
            local_vers={"localPobVersion": "2.69.0", "pobToolsVersion": "1.0.0", "pobToolsTag": "v1.0.0", "dataVersion": "d1"},
            remote_manifest=None,
            remote_pob_ver="2.70.0",
            new_etag=None,
            pob_needs_update=True,
            to_download=[],
            to_delete=[],
            tools_info={"tag": "v1.0.0", "version": "1.0.0"},
            tools_needs_update=False,
            data_needs_update=False,
            remote_data_tag=None,
            proxy=None,
            mirror=None,
            probe_callable=lambda _p: {"ok": True},
        )
    msg = str(caught.value)
    assert "POB_RUNTIME_DIR" in msg
    assert _count_hint_occurrences(msg) == 1
    assert not (rt / updater.UPDATE_STATE_FILENAME).exists()


def test_apply_staged_files_with_gate_replace_permission_rolls_back_with_single_hint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    engine = tmp_path / "engine"
    main_dst = engine / "PoE1" / "Modules" / "Main.lua"
    extra_dst = engine / "PoE1" / "Modules" / "Extra.lua"
    main_dst.parent.mkdir(parents=True)
    main_dst.write_bytes(b"old main\n")
    extra_dst.write_bytes(b"old extra\n")

    staging = engine / ".staging" / "PoE1" / "Modules"
    staging.mkdir(parents=True)
    staged_main = staging / "Main.lua"
    staged_extra = staging / "Extra.lua"
    staged_main.write_bytes(b"new main\n")
    staged_extra.write_bytes(b"new extra\n")

    real_replace = bootstrap_mod.os.replace

    def _deny_extra(src: Any, dst: Any) -> None:
        if Path(dst) == extra_dst and Path(src) == staged_extra:
            raise _make_winerror5(dst)
        real_replace(src, dst)

    monkeypatch.setattr(bootstrap_mod.os, "replace", _deny_extra)
    res = bootstrap_mod._apply_staged_files_with_gate(
        engine,
        {
            Path("PoE1/Modules/Main.lua"): staged_main,
            Path("PoE1/Modules/Extra.lua"): staged_extra,
        },
        probe_fn=lambda _p: {"ok": True},
    )
    assert res["ok"] is False
    assert res["rolledBack"] is True
    assert main_dst.read_bytes() == b"old main\n"
    assert extra_dst.read_bytes() == b"old extra\n"
    assert "POB_RUNTIME_DIR" in res["error"]
    assert _count_hint_occurrences(res["error"]) == 1


# ---------------------------------------------------------------------------
# 5. `cli_lifecycle.py`: bootstrap / update / serve / status (text + --json)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("env_rt", [None, "./custom-locked-rt"])
def test_cli_bootstrap_permission_error_text_and_json(
    monkeypatch: pytest.MonkeyPatch, env_rt: str | None
) -> None:
    if env_rt is None:
        monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    else:
        monkeypatch.setenv("POB_RUNTIME_DIR", env_rt)

    monkeypatch.setattr(daemon_mod, "read_daemon_state", lambda *a, **k: None)
    monkeypatch.setattr(
        updater,
        "bootstrap_engine",
        lambda **_: (_ for _ in ()).throw(_make_winerror5("/restricted/pob4agents/engine")),
    )

    res_txt = CliRunner().invoke(cli.main, ["bootstrap"])
    assert res_txt.exit_code == 5, res_txt.output
    assert "Traceback" not in res_txt.output
    assert "POB_RUNTIME_DIR" in res_txt.output
    assert _count_hint_occurrences(res_txt.output) == 1
    if env_rt is not None:
        assert env_rt in res_txt.output and "不可写" in res_txt.output

    res_json = CliRunner().invoke(cli.main, ["bootstrap", "--json"])
    assert res_json.exit_code == 5, res_json.output
    assert "Traceback" not in res_json.output
    payload = json.loads(res_json.output)
    assert payload["ok"] is False
    assert payload["errorKind"] == "runtime_dir_permission"
    assert "POB_RUNTIME_DIR" in payload["error"]
    assert "POB_RUNTIME_DIR" in payload["hint"]
    assert _count_hint_occurrences(payload["error"]) == 1


def test_cli_bootstrap_engine_lock_error_idempotent_and_busy_clean(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    monkeypatch.setattr(daemon_mod, "read_daemon_state", lambda *a, **k: None)

    perm_msg = append_runtime_dir_permission_hint(
        "Cannot write to the engine folder /restricted/engine: Access is denied",
        _make_winerror5("/restricted/engine"),
        target_path="/restricted/engine",
    )
    monkeypatch.setattr(
        updater,
        "bootstrap_engine",
        lambda **_: (_ for _ in ()).throw(EngineLockError(perm_msg)),
    )
    res_perm = CliRunner().invoke(cli.main, ["bootstrap"])
    assert res_perm.exit_code == 5, res_perm.output
    assert _count_hint_occurrences(res_perm.output) == 1
    assert "Traceback" not in res_perm.output

    # EngineBusyError must NOT emit POB_RUNTIME_DIR guidance (text or --json).
    busy_msg = "Another pob process is installing or updating the engine in /eng; let it finish first."
    monkeypatch.setattr(
        updater,
        "bootstrap_engine",
        lambda **_: (_ for _ in ()).throw(EngineBusyError(busy_msg)),
    )
    res_busy = CliRunner().invoke(cli.main, ["bootstrap", "--json"])
    assert res_busy.exit_code == 5, res_busy.output
    payload = json.loads(res_busy.output)
    assert payload["ok"] is False
    assert payload["errorKind"] == "daemon"
    assert "POB_RUNTIME_DIR" not in payload["error"]
    assert "hint" not in payload


def test_cli_update_permission_error_text_and_json(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    monkeypatch.setattr(daemon_mod, "read_daemon_state", lambda *a, **k: None)
    enriched = enrich_permission_error(_make_winerror5("/restricted/rt/update_state.json"))
    monkeypatch.setattr(
        updater,
        "check_and_apply_updates",
        lambda **_: (_ for _ in ()).throw(enriched),
    )

    res_txt = CliRunner().invoke(cli.main, ["update"])
    assert res_txt.exit_code == 5, res_txt.output
    assert "Traceback" not in res_txt.output
    assert "POB_RUNTIME_DIR" in res_txt.output
    assert _count_hint_occurrences(res_txt.output) == 1

    res_json = CliRunner().invoke(cli.main, ["update", "--json"])
    assert res_json.exit_code == 5, res_json.output
    assert "Traceback" not in res_json.output
    payload = json.loads(res_json.output)
    assert payload["ok"] is False
    assert payload["errorKind"] == "runtime_dir_permission"
    assert _count_hint_occurrences(payload["error"]) == 1
    assert "POB_RUNTIME_DIR" in payload["hint"]


def test_cli_serve_permission_error_vs_normal_os_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("POB_RUNTIME_DIR", raising=False)
    monkeypatch.setattr(
        daemon_mod,
        "run_daemon_forever",
        lambda **_: (_ for _ in ()).throw(_make_winerror5("/restricted/rt/daemon.json")),
    )
    res_perm = CliRunner().invoke(cli.main, ["serve"])
    assert res_perm.exit_code == 5, res_perm.output
    assert "Traceback" not in res_perm.output
    assert "POB_RUNTIME_DIR" in res_perm.output
    assert _count_hint_occurrences(res_perm.output) == 1

    monkeypatch.setattr(
        daemon_mod,
        "run_daemon_forever",
        lambda **_: (_ for _ in ()).throw(OSError("Address already in use")),
    )
    res_norm = CliRunner().invoke(cli.main, ["serve"])
    assert res_norm.exit_code == 5, res_norm.output
    assert "Address already in use" in res_norm.output
    assert "POB_RUNTIME_DIR" not in res_norm.output


def test_cli_status_permission_error_text_and_json(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("POB_RUNTIME_DIR", "./locked-status-rt")
    monkeypatch.setattr(
        daemon_mod,
        "call_daemon",
        lambda *_a, **_k: (_ for _ in ()).throw(_make_winerror5("./locked-status-rt/daemon.log")),
    )

    res_txt = CliRunner().invoke(cli.main, ["status"])
    assert res_txt.exit_code == 5, res_txt.output
    assert "Traceback" not in res_txt.output
    assert "POB_RUNTIME_DIR" in res_txt.output
    assert "./locked-status-rt" in res_txt.output
    assert _count_hint_occurrences(res_txt.output) == 1

    res_json = CliRunner().invoke(cli.main, ["status", "--json"])
    assert res_json.exit_code == 5, res_json.output
    assert "Traceback" not in res_json.output
    payload = json.loads(res_json.output)
    assert payload["ok"] is False
    assert payload["errorKind"] == "runtime_dir_permission"
    assert "./locked-status-rt" in payload["error"]
    assert _count_hint_occurrences(payload["error"]) == 1
    assert "POB_RUNTIME_DIR" in payload["hint"]


# ---------------------------------------------------------------------------
# 6. `skills/pob/SKILL.md`: lightweight anti-rewrite & anti-large-output guard
# ---------------------------------------------------------------------------


def test_skill_md_lightweight_input_and_output_efficiency_guidance() -> None:
    skill_text = (REPO_ROOT / "skills" / "pob" / "SKILL.md").read_text(encoding="utf-8")
    lines = skill_text.splitlines()
    assert len(skill_text.encode("utf-8")) <= 6500, f"SKILL.md is {len(skill_text.encode('utf-8'))} bytes (must be <= 6500)"
    assert len(lines) <= 160, f"SKILL.md has {len(lines)} lines (must be <= 160)"
    end_fm = lines.index("---", 1)
    for ln in lines[end_fm + 1 :]:
        assert len(ln) <= (240 if ln.lstrip().startswith(("|", "```")) else 220)
        assert "| pob " not in ln
    assert "--fields where supported" not in skill_text
    assert "pobb.in" in skill_text
    assert ".txt" in skill_text and ".xml" in skill_text
    assert "chat-pasted PoB export code" in skill_text
    assert "pob items --slot <S>" in skill_text
    assert "pob items --all --raw" in skill_text

    # Strong-Model First red line: never add step caps or nagging restrictions.
    low = skill_text.lower()
    for forbidden in ("stop exploring", "max steps", "step limit", "call limit", "forbid --all", "never use --raw"):
        assert forbidden not in low, f"Forbidden strong-model-hostile phrasing found: {forbidden!r}"
