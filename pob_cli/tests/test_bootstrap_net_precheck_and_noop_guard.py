"""Offline unit tests for Item 227 S2: bootstrap 5s precheck/error guidance and mutator no-op fail-fast."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from click.testing import CliRunner

import pob_cli.cli as cli_mod
import pob_cli.cli_optimize as cli_opt_mod
import pob_cli.mutators as mutators
import pob_cli.updater as updater
from pob_cli.mutators.batch_validate import validate_batch_op
from pob_cli.mutators.item_edit import _edit_raw_item_mods

_SAMPLE_RING_RAW = """\
Rarity: RARE
Tempest Loop
Two-Stone Ring
Item Level: 84
Implicits: 1
+15% to Fire and Cold Resistances
+72 to maximum Life
+41% to Lightning Resistance
+32 to Dexterity
Corrupted
"""


def _assert_high_snr_bootstrap_guidance(text: str, *, expected_stage: str, expected_url: str) -> None:
    assert expected_stage in text
    assert expected_url in text
    assert "--proxy" in text and "POB_PROXY" in text
    assert "POB_GITHUB_MIRROR" in text
    assert "--from-dir" in text
    assert "manifest.xml" in text
    assert "LF/CRLF" in text
    assert "SHA1" in text
    assert "严禁" in text


@pytest.mark.parametrize(
    ("exc_factory", "proxy_arg"),
    [
        (lambda _req: httpx.ConnectTimeout("timed out after 5s"), None),
        (lambda _req: httpx.ConnectError("Connection refused"), None),
        (lambda _req: httpx.ConnectError("SSL: CERTIFICATE_VERIFY_FAILED"), None),
        (
            lambda _req: httpx.ProxyError(
                "407 Proxy Authentication Required via http://alice:supersecret99@proxy.example.com:8080"
            ),
            "http://alice:supersecret99@proxy.example.com:8080",
        ),
    ],
)
def test_bootstrap_precheck_fast_fail_redacts_proxy_and_blocks_download(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    exc_factory: Any,
    proxy_arg: str | None,
) -> None:
    seen_methods: list[tuple[str, str, Any]] = []
    download_called = False

    def _boom_download(*_a: Any, **_kw: Any) -> Any:
        nonlocal download_called
        download_called = True
        raise AssertionError("Download metadata/assets must not run when connectivity precheck fails")

    def _make_client(*, timeout: Any, proxy: str | None = None, follow_redirects: bool = True, max_connections: int = 16) -> httpx.Client:
        def _handler(request: httpx.Request) -> httpx.Response:
            seen_methods.append((request.method, str(request.url), timeout))
            raise exc_factory(request)

        return httpx.Client(transport=httpx.MockTransport(_handler), timeout=timeout, follow_redirects=follow_redirects)

    monkeypatch.setattr(updater, "_make_http_client", _make_client)
    monkeypatch.setattr(updater, "fetch_pobtools_latest_info", _boom_download)
    monkeypatch.setattr(updater, "fetch_pob_manifest_remote", _boom_download)
    monkeypatch.delenv("POB_GITHUB_MIRROR", raising=False)
    monkeypatch.delenv("POB_PROXY", raising=False)
    monkeypatch.delenv("HTTPS_PROXY", raising=False)

    rt = tmp_path / "rt"
    eng = rt / "engine"
    state = updater.bootstrap_engine(target_dir=eng, runtime_dir=rt, proxy=proxy_arg)

    assert not download_called
    assert len(seen_methods) == 1
    method, url, used_timeout = seen_methods[0]
    assert method == "HEAD"
    assert url == updater.POBTOOLS_LATEST_URL
    assert isinstance(used_timeout, httpx.Timeout)
    assert used_timeout.connect == pytest.approx(5.0)
    assert used_timeout.read == pytest.approx(5.0)

    assert state["state"] == updater.STATE_BOOTSTRAP_MISSING
    assert state["failureStage"] == "connectivity_precheck"
    assert state["targetUrl"] == updater.POBTOOLS_LATEST_URL
    _assert_high_snr_bootstrap_guidance(
        state["userHint"],
        expected_stage="connectivity_precheck",
        expected_url=updater.POBTOOLS_LATEST_URL,
    )
    if proxy_arg:
        assert "supersecret99" not in state["networkError"]
        assert "supersecret99" not in state["userHint"]
        assert "alice:supersecret99" not in state["networkError"]
        assert "alice:supersecret99" not in state["userHint"]
        assert "***@proxy.example.com:8080" in state["userHint"]


def test_bootstrap_cli_text_and_json_match_and_redact_credentials(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    proxy_url = "http://user:my_secret_pw@proxy.example.com:8080"
    mirror_url = "https://mirror.example.org"

    def _make_client(*, timeout: Any, proxy: str | None = None, follow_redirects: bool = True, max_connections: int = 16) -> httpx.Client:
        def _handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ProxyError(f"Proxy handshake failed for {proxy}")

        return httpx.Client(transport=httpx.MockTransport(_handler), timeout=timeout, follow_redirects=follow_redirects)

    monkeypatch.setattr(updater, "_make_http_client", _make_client)
    monkeypatch.setattr("pob_cli.daemon.read_daemon_state", lambda *_a, **_kw: None)
    monkeypatch.setenv("POB_RUNTIME_DIR", str(tmp_path / "rt"))
    monkeypatch.setenv("POB_GITHUB_MIRROR", mirror_url)

    expected_target = f"{mirror_url}/{updater.POBTOOLS_LATEST_URL}"
    runner = CliRunner()

    res_txt = runner.invoke(cli_mod.main, ["bootstrap", "--proxy", proxy_url])
    assert res_txt.exit_code == 1
    _assert_high_snr_bootstrap_guidance(
        res_txt.output,
        expected_stage="connectivity_precheck",
        expected_url=expected_target,
    )
    assert "my_secret_pw" not in res_txt.output

    res_json = runner.invoke(cli_mod.main, ["bootstrap", "--proxy", proxy_url, "--json"])
    assert res_json.exit_code == 1
    json_start = res_json.output.find("{")
    assert json_start >= 0, res_json.output
    payload = json.loads(res_json.output[json_start:])
    assert payload["state"] == updater.STATE_BOOTSTRAP_MISSING
    assert payload["failureStage"] == "connectivity_precheck"
    assert payload["targetUrl"] == expected_target
    _assert_high_snr_bootstrap_guidance(
        payload["userHint"],
        expected_stage="connectivity_precheck",
        expected_url=expected_target,
    )
    _assert_high_snr_bootstrap_guidance(
        payload["updateWarning"],
        expected_stage="connectivity_precheck",
        expected_url=expected_target,
    )
    assert "my_secret_pw" not in res_json.output


def test_bootstrap_precheck_accepts_http_405_and_reports_download_stage_on_later_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    head_seen = False

    def _make_client(*, timeout: Any, proxy: str | None = None, follow_redirects: bool = True, max_connections: int = 16) -> httpx.Client:
        def _handler(request: httpx.Request) -> httpx.Response:
            nonlocal head_seen
            if request.method == "HEAD":
                head_seen = True
                return httpx.Response(405)
            raise httpx.ReadTimeout("stream stalled during manifest download")

        return httpx.Client(transport=httpx.MockTransport(_handler), timeout=timeout, follow_redirects=follow_redirects)

    monkeypatch.setattr(updater, "_make_http_client", _make_client)
    monkeypatch.delenv("POB_GITHUB_MIRROR", raising=False)

    rt = tmp_path / "rt"
    state = updater.bootstrap_engine(target_dir=rt / "engine", runtime_dir=rt)
    assert head_seen is True
    assert state["state"] == updater.STATE_BOOTSTRAP_MISSING
    assert state["failureStage"] == "download"
    _assert_high_snr_bootstrap_guidance(
        state["userHint"],
        expected_stage="download",
        expected_url=updater.POBTOOLS_LATEST_URL,
    )


def test_bootstrap_from_dir_skips_network_precheck(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    src = tmp_path / "offline_src"
    (src / "PoE1").mkdir(parents=True)
    (src / "Data" / "bridge").mkdir(parents=True)
    (src / "PoE1" / "lua51.dll").write_bytes(b"dll")
    (src / "PoE1" / "zlib1.dll").write_bytes(b"zlib")
    (src / "Data" / "bridge" / "bridge.lua").write_text("-- bridge\n", encoding="utf-8")

    def _forbid_http(*_a: Any, **_kw: Any) -> Any:
        raise AssertionError("--from-dir offline bootstrap must never touch network precheck or HTTP client")

    monkeypatch.setattr(updater, "_make_http_client", _forbid_http)
    monkeypatch.setattr(updater, "is_windows", lambda: True)

    rt = tmp_path / "rt"
    res = updater.bootstrap_engine(
        target_dir=rt / "engine",
        runtime_dir=rt,
        from_dir=src,
        probe_fn=lambda _p: {"ok": True, "pobVersion": "2.69.0", "bridgeVersion": "0.2.0", "caps": {}},
    )
    assert res["state"] == updater.STATE_UPDATED
    assert res["source"] == f"offline:{src}"


def test_bootstrap_permission_error_preserves_pob_runtime_dir_guidance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _deny_http(*_a: Any, **_kw: Any) -> Any:
        raise PermissionError(13, "Access is denied", str(tmp_path / "blocked_engine"))

    monkeypatch.setattr(updater, "_make_http_client", _deny_http)
    monkeypatch.setattr("pob_cli.daemon.read_daemon_state", lambda *_a, **_kw: None)
    monkeypatch.setenv("POB_RUNTIME_DIR", str(tmp_path / "rt"))

    runner = CliRunner()
    res_txt = runner.invoke(cli_mod.main, ["bootstrap"])
    assert res_txt.exit_code == 5
    assert "POB_RUNTIME_DIR" in res_txt.output
    assert "严禁自造轮子" not in res_txt.output

    res_json = runner.invoke(cli_mod.main, ["bootstrap", "--json"])
    assert res_json.exit_code == 5
    payload = json.loads(res_json.output)
    assert payload["ok"] is False
    assert payload["errorKind"] == "runtime_dir_permission"
    assert "POB_RUNTIME_DIR" in payload["error"]


def test_batch_and_sweep_empty_inputs_fail_fast_and_baseline_variant_preserved(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    daemon_called = False

    def _forbid_daemon(*_a: Any, **_kw: Any) -> Any:
        nonlocal daemon_called
        daemon_called = True
        raise AssertionError("CLI must fail fast before invoking daemon on empty batch/sweep input")

    monkeypatch.setattr(cli_opt_mod, "invoke_daemon", _forbid_daemon)

    with pytest.raises(ValueError, match="cannot be empty"):
        mutators.run_batch(None, [])  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="cannot be empty"):
        mutators.run_sweep(None, [])  # type: ignore[arg-type]

    runner = CliRunner()
    r_batch = runner.invoke(cli_mod.main, ["batch", "--json-ops", "[]"])
    assert r_batch.exit_code == 1
    assert "cannot be empty" in r_batch.output.lower()

    r_sweep = runner.invoke(cli_mod.main, ["sweep", "--json-variants", "[]"])
    assert r_sweep.exit_code == 1
    assert "cannot be empty" in r_sweep.output.lower()
    assert not daemon_called


def test_item_edit_noop_and_zero_match_fail_fast_with_mod_overview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner = CliRunner()
    r_empty = runner.invoke(cli_mod.main, ["item", "edit", "--slot", "Ring 1"])
    assert r_empty.exit_code == 1
    assert "--replace-mod" in r_empty.output

    r_blank = runner.invoke(cli_mod.main, ["item", "edit", "--slot", "Ring 1", "--add-mod", "   "])
    assert r_blank.exit_code == 1

    with pytest.raises(ValueError) as exc_rem:
        _edit_raw_item_mods(_SAMPLE_RING_RAW, remove_mods=["NonExistentChaosRes"])
    msg_rem = str(exc_rem.value)
    assert "0 matched" in msg_rem
    assert "Existing mods on item" in msg_rem
    assert "+72 to maximum Life" in msg_rem
    assert "[implicit] +15% to Fire and Cold Resistances" in msg_rem

    with pytest.raises(ValueError) as exc_rep:
        _edit_raw_item_mods(_SAMPLE_RING_RAW, replace_mods=[("NonExistentSpellCrit", "+10 to maximum Life")])
    msg_rep = str(exc_rep.value)
    assert "0 matched" in msg_rep
    assert "Existing mods on item" in msg_rep
    assert "+41% to Lightning Resistance" in msg_rep

    # End-to-end CLI exit 1 when daemon rejects 0-match edit
    def _fake_invoke(_method: str, _params: dict[str, Any] | None = None, **_kw: Any) -> dict[str, Any]:
        _edit_raw_item_mods(_SAMPLE_RING_RAW, remove_mods=["NonExistentChaosRes"])
        return {}

    from pob_cli.errors import DaemonRequestError

    def _fake_daemon(_method: str, params: dict[str, Any] | None = None, **_kw: Any) -> dict[str, Any]:
        try:
            return _fake_invoke(_method, params)
        except ValueError as exc:
            raise DaemonRequestError(str(exc)) from exc

    monkeypatch.setattr("pob_cli.daemon.call_daemon", _fake_daemon)
    r_zero = runner.invoke(cli_mod.main, ["item", "edit", "--slot", "Ring 1", "--remove-mod", "NonExistentChaosRes"])
    assert r_zero.exit_code == 1
    assert "0 matched" in r_zero.output
    assert "+72 to maximum Life" in r_zero.output


@pytest.mark.parametrize(
    ("kind", "step", "match"),
    [
        ("config", {"op": "config"}, "zero mutations"),
        ("config", {"op": "config", "set": {}, "reset": []}, "zero mutations"),
        ("item_edit", {"op": "item_edit", "slot": "Ring 1"}, "zero mutations"),
        ("item_edit", {"op": "item_edit", "slot": "Ring 1", "addMods": ["   "]}, "zero mutations"),
        ("set_class", {"op": "set_class"}, "zero mutations"),
        ("set_group", {"op": "set_group", "group": "main"}, "zero mutations"),
    ],
)
def test_validate_batch_op_blocks_silent_noop_steps(kind: str, step: dict[str, Any], match: str) -> None:
    with pytest.raises(ValueError, match=match):
        validate_batch_op(1, kind, step)


def test_direct_mutator_noop_guards_switch_main_and_modify_skill() -> None:
    with pytest.raises(ValueError, match="zero mutations"):
        mutators.switch_main(None)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="zero mutations"):
        mutators.modify_skill(None, group_selector="main")  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("malformed_proxy", "secret_user", "secret_pw", "expected_redacted_host"),
    [
        (
            "http://alice:supersecret99@proxy.local:notaport",
            "alice",
            "supersecret99",
            "http://***@proxy.local:notaport",
        ),
        (
            "socks5://bob:topsecret77@proxy.local:99999",
            "bob",
            "topsecret77",
            "socks5://***@proxy.local:99999",
        ),
        (
            "http://carol:mysecret55@[invalid:ipv6",
            "carol",
            "mysecret55",
            "http://***@[invalid:ipv6",
        ),
    ],
)
def test_redact_url_credentials_and_network_hint_survive_malformed_proxy_urls(
    malformed_proxy: str,
    secret_user: str,
    secret_pw: str,
    expected_redacted_host: str,
) -> None:
    from pob_cli.updater.bootstrap import _format_bootstrap_network_hint, _redact_url_credentials

    raw_err = f"Invalid proxy URL {malformed_proxy} (raw cred :{secret_pw}@ failed)"
    redacted = _redact_url_credentials(raw_err, proxy=malformed_proxy)
    assert secret_pw not in redacted
    assert f"{secret_user}:{secret_pw}" not in redacted
    assert expected_redacted_host in redacted

    hint = _format_bootstrap_network_hint(
        stage="connectivity_precheck",
        target_url=updater.POBTOOLS_LATEST_URL,
        error_msg=raw_err,
        proxy=malformed_proxy,
        mirror=None,
    )
    _assert_high_snr_bootstrap_guidance(
        hint,
        expected_stage="connectivity_precheck",
        expected_url=updater.POBTOOLS_LATEST_URL,
    )
    assert secret_pw not in hint
    assert f"{secret_user}:{secret_pw}" not in hint
    assert f"proxy={expected_redacted_host}" in hint
