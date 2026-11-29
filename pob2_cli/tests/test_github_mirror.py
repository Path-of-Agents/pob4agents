# SPDX-License-Identifier: GPL-3.0-only
"""Offline unit tests for POB2_GITHUB_MIRROR rewriting, propagation, validation, and signature enforcement."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import tarfile
import zipfile
from pathlib import Path
from typing import Any

import httpx
import pytest
from click.testing import CliRunner

from pob2_cli import cli, updater
from pob2_cli.daemon import DaemonManager
from pob2_cli.game_profile import ENV_GITHUB_MIRROR, ENV_SOURCE
from pob2_cli.updater import (
    POB2_CHANNEL_JSON_URL,
    POB2_DOWNLOAD_BASE,
    POB2_GITCODE_CHANNEL_JSON_URL,
    POB2_GITCODE_DOWNLOAD_BASE,
    POB2_MANIFEST_URL,
    POBTOOLS_DOWNLOAD_BASE,
    POBTOOLS_LATEST_URL,
    POSIX_LUAJIT_TARBALL_URL,
    POSIX_LUAUTF8_TARBALL_URL,
    UpdateError,
    asset_url,
    latest_release_tag,
    resolve_mirror,
    resolve_release_source,
    rewrite_github_url,
    signed_sums,
)
from pob2_cli.updater import posix_runtime as updater_posix
from pob2_cli.updater import releases as updater_releases
from pob2_cli.updater import remote as updater_remote
from pob2_cli.updater import signature as updater_signature

# RFC 8032 section 7.1 TEST 1 (empty message)
_RFC_PUB_B64 = base64.b64encode(
    bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
).decode("ascii")
_RFC_SIG_B64 = base64.b64encode(
    bytes.fromhex(
        "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155"
        "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
    )
).decode("ascii")


def _make_zip_bytes(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return buf.getvalue()


def _make_tar_gz_bytes(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data in files.items():
            info = tarfile.TarInfo(name=name)
            info.size = len(data)
            info.mode = 0o755
            tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


# --- 1. Prefix normalization, GitHub-only allowlist, and invalid prefix rejection ----------------


def test_mirror_trailing_slash_normalization_and_github_only_rewrite(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(ENV_GITHUB_MIRROR, "  https://gh-proxy.example///  ")
    assert resolve_mirror() == "https://gh-proxy.example"
    assert resolve_mirror("https://explicit.example/sub//") == "https://explicit.example/sub"

    gh_url = "https://github.com/exilemoulei/pob4agents/releases/download/poe2-v0.1.0/SHA256SUMS.txt"
    raw_url = "https://raw.githubusercontent.com/exilemoulei/pob4agents/main/bucket/pob2.json"
    assert rewrite_github_url(gh_url) == f"https://gh-proxy.example/{gh_url}"
    assert rewrite_github_url(raw_url) == f"https://gh-proxy.example/{raw_url}"

    # Non-GitHub URLs (and objects.githubusercontent.com / plain http) must never be rewritten
    for untouched in (
        "https://example.com/archive.zip",
        "https://objects.githubusercontent.com/github-production-release-asset/123",
        "http://github.com/exilemoulei/pob4agents",
        "https://pobb.in/abc123",
    ):
        assert rewrite_github_url(untouched) == untouched


@pytest.mark.parametrize(
    "bad_prefix",
    [
        "ftp://mirror.example",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "gh-proxy.example",
        "https://",
        "http:///no-host",
        "https://mirror.example:notaport",
        "https://mirror.example/?url=1",
        "https://mirror.example/#frag",
        "https://mirror example.com",
        "https://mirror.example\nX-Injected: 1",
    ],
)
def test_mirror_rejects_invalid_prefixes(bad_prefix: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_GITHUB_MIRROR, bad_prefix)
    with pytest.raises(UpdateError, match="Invalid GitHub mirror prefix"):
        resolve_mirror()
    with pytest.raises(UpdateError, match="Invalid GitHub mirror prefix"):
        rewrite_github_url("https://github.com/exilemoulei/pob4agents")
    with pytest.raises(UpdateError, match="Invalid GitHub mirror prefix"):
        rewrite_github_url("https://example.com/not-github")


# --- 2. Release discovery, asset URLs, and strict Ed25519 signature enforcement ------------------


def test_releases_mirror_rewrite_and_mandatory_ed25519_verification(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(ENV_GITHUB_MIRROR, "https://mirror.example/")
    seen: list[str] = []

    sums_line = f"{'a' * 64}  pob24agents-runtime-0.2.0-linux-x64.tar.gz\n"

    def _handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        seen.append(url)
        if url == f"https://mirror.example/{POB2_CHANNEL_JSON_URL}":
            return httpx.Response(200, json={"version": "0.2.0"})
        if url == f"https://mirror.example/{POB2_DOWNLOAD_BASE}/poe2-v0.2.0/SHA256SUMS.txt":
            return httpx.Response(200, content=sums_line.encode("utf-8"))
        if url == f"https://mirror.example/{POB2_DOWNLOAD_BASE}/poe2-v0.2.0/SHA256SUMS.txt.sig":
            return httpx.Response(200, text="INVALID_SIG")
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(_handler)) as client:
        assert latest_release_tag(client, None) == "poe2-v0.2.0"
        assert asset_url("poe2-v0.2.0", "app.zip", None) == (
            f"https://mirror.example/{POB2_DOWNLOAD_BASE}/poe2-v0.2.0/app.zip"
        )
        # Invalid signature MUST fail even when fetched through a mirror
        assert signed_sums(client, "poe2-v0.2.0", None) is None

    assert seen == [
        f"https://mirror.example/{POB2_CHANNEL_JSON_URL}",
        f"https://mirror.example/{POB2_DOWNLOAD_BASE}/poe2-v0.2.0/SHA256SUMS.txt",
        f"https://mirror.example/{POB2_DOWNLOAD_BASE}/poe2-v0.2.0/SHA256SUMS.txt.sig",
    ]

    # Valid Ed25519 signature succeeds; tampering 1 byte of SHA256SUMS.txt fails
    monkeypatch.setattr(updater_signature, "RELEASE_PUBLIC_KEYS", (_RFC_PUB_B64,))
    monkeypatch.setattr(updater_releases, "verify_sums", lambda b, s: updater_signature.verify_sums(b, s))

    def _signed_handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        if url.endswith("SHA256SUMS.txt"):
            return httpx.Response(200, content=b"")
        if url.endswith("SHA256SUMS.txt.sig"):
            return httpx.Response(200, text=_RFC_SIG_B64)
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(_signed_handler)) as client:
        assert signed_sums(client, "poe2-v0.2.0", None) == {}

    def _tampered_handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        if url.endswith("SHA256SUMS.txt"):
            return httpx.Response(200, content=b"tampered")
        if url.endswith("SHA256SUMS.txt.sig"):
            return httpx.Response(200, text=_RFC_SIG_B64)
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(_tampered_handler)) as client:
        assert signed_sums(client, "poe2-v0.2.0", None) is None


# --- 3. bootstrap_engine & POSIX runtime full-chain POB2_GITHUB_MIRROR propagation ---------------


def test_bootstrap_engine_propagates_env_mirror_to_all_downloads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(ENV_GITHUB_MIRROR, "https://mirror.example///")
    monkeypatch.setattr(updater, "is_windows", lambda: True)

    lua_bytes = b"return { patch = '0.5.5' }\n"
    lua_sha1 = hashlib.sha1(lua_bytes).hexdigest()
    manifest_xml = (
        '<PoBVersion><Version number="0.5.5" branch="master" platform="win32"/>'
        '<Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>'
        f'<File name="GameVersions.lua" sha1="{lua_sha1}" part="program"/></PoBVersion>'
    )
    app_zip = _make_zip_bytes({"Data/bridge/test.lua": b"-- bridge\n"})
    app_sha256 = hashlib.sha256(app_zip).hexdigest()
    tools_manifest = {
        "version": "1.8.14",
        "assets": [{"name": "PobTools-update-1.8.14.zip", "sha256": app_sha256}],
    }

    seen: list[str] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        seen.append(url)
        assert url.startswith("https://mirror.example/https://"), f"Un-mirrored request: {url}"
        if url == f"https://mirror.example/{POBTOOLS_LATEST_URL}":
            return httpx.Response(302, headers={"location": "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.8.14"})
        if url == f"https://mirror.example/{POBTOOLS_DOWNLOAD_BASE}/v1.8.14/PobTools-manifest-v1.8.14.json":
            return httpx.Response(200, json=tools_manifest)
        if url == f"https://mirror.example/{POBTOOLS_DOWNLOAD_BASE}/v1.8.14/PobTools-update-1.8.14.zip":
            return httpx.Response(200, content=app_zip)
        if url == f"https://mirror.example/{POB2_MANIFEST_URL}":
            return httpx.Response(200, text=manifest_xml)
        if url.endswith("/PathOfBuilding-PoE2/master/src/GameVersions.lua"):
            return httpx.Response(200, content=lua_bytes)
        return httpx.Response(404)

    monkeypatch.setattr(
        updater,
        "_make_http_client",
        lambda *, timeout, proxy=None, follow_redirects=True, max_connections=16: httpx.Client(
            transport=httpx.MockTransport(_handler), follow_redirects=follow_redirects
        ),
    )

    rt_dir = tmp_path / "rt"
    eng_dir = rt_dir / "engine"
    res = updater.bootstrap_engine(
        target_dir=eng_dir,
        runtime_dir=rt_dir,
        include_zh=False,
        probe_fn=lambda _d: {"ok": True, "pobVersion": "0.5.5"},
    )
    assert res["state"] == updater.STATE_UPDATED
    assert (eng_dir / "PoE2" / "GameVersions.lua").read_bytes() == lua_bytes
    assert (eng_dir / "Data" / "bridge" / "test.lua").is_file()
    assert len(seen) == 5


def test_posix_runtime_prebuilt_and_source_mirror_and_sha256_enforcement(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(ENV_GITHUB_MIRROR, "https://mirror.example/")
    monkeypatch.setattr(updater_posix, "release_platform_tag", lambda: "linux-x64")
    monkeypatch.setattr(updater_posix, "_self_test_runtime", lambda _bin: None)

    tar_bytes = _make_tar_gz_bytes({"bin/luajit": b"ELF", "bin/lua-utf8.so": b"SO"})
    tar_sha = hashlib.sha256(tar_bytes).hexdigest()
    asset_name = updater_posix.runtime_asset_name("0.2.0", "linux-x64")
    seen: list[str] = []

    def _prebuilt_handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        seen.append(url)
        assert url.startswith("https://mirror.example/https://")
        if url == f"https://mirror.example/{POB2_CHANNEL_JSON_URL}":
            return httpx.Response(200, json={"version": "0.2.0"})
        if url == f"https://mirror.example/{POB2_DOWNLOAD_BASE}/poe2-v0.2.0/SHA256SUMS.txt":
            return httpx.Response(200, text=f"{tar_sha}  {asset_name}\n")
        if url == f"https://mirror.example/{POB2_DOWNLOAD_BASE}/poe2-v0.2.0/SHA256SUMS.txt.sig":
            return httpx.Response(200, text="VALID_SIG")
        if url == f"https://mirror.example/{POB2_DOWNLOAD_BASE}/poe2-v0.2.0/{asset_name}":
            return httpx.Response(200, content=tar_bytes)
        return httpx.Response(404)

    monkeypatch.setattr(
        updater,
        "_make_http_client",
        lambda *, timeout, proxy=None, follow_redirects=True, max_connections=16: httpx.Client(
            transport=httpx.MockTransport(_prebuilt_handler), follow_redirects=follow_redirects
        ),
    )
    monkeypatch.setattr(updater_releases, "verify_sums", lambda _b, sig: sig == "VALID_SIG")

    staged = updater_posix._try_download_prebuilt_posix_runtime(tmp_path / "stage")
    assert staged is not None
    assert Path("bin") / "luajit" in staged
    assert any(u == f"https://mirror.example/{POB2_CHANNEL_JSON_URL}" for u in seen)
    assert any(u.endswith(f"poe2-v0.2.0/{asset_name}") for u in seen)

    # Source build path also rewrites tarball URLs via mirror AND enforces pinned SHA256
    src_seen: list[str] = []

    def _src_handler(req: httpx.Request) -> httpx.Response:
        src_seen.append(str(req.url))
        return httpx.Response(200, content=b"corrupted-tarball")

    monkeypatch.setattr(
        updater,
        "_make_http_client",
        lambda *, timeout, proxy=None, follow_redirects=True, max_connections=16: httpx.Client(
            transport=httpx.MockTransport(_src_handler), follow_redirects=follow_redirects
        ),
    )
    monkeypatch.setattr(updater_posix.shutil, "which", lambda name: f"/usr/bin/{name}")
    with pytest.raises(UpdateError, match="pinned SHA-256"):
        updater_posix._build_posix_runtime_from_source(tmp_path / "src_stage")
    assert src_seen == [f"https://mirror.example/{POSIX_LUAJIT_TARBALL_URL}"]
    assert rewrite_github_url(POSIX_LUAUTF8_TARBALL_URL) == f"https://mirror.example/{POSIX_LUAUTF8_TARBALL_URL}"


def test_release_zip_sha256_mismatch_rejected_under_mirror(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(ENV_GITHUB_MIRROR, "https://mirror.example")
    monkeypatch.setattr(
        updater,
        "_make_http_client",
        lambda *, timeout, proxy=None, follow_redirects=True, max_connections=16: httpx.Client(
            transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=b"tampered-zip"))
        ),
    )
    with pytest.raises(UpdateError, match="SHA256 mismatch"):
        updater_remote._download_and_stage_release_zip(
            "v1.8.14",
            {"name": "PobTools-update-1.8.14.zip", "sha256": "0" * 64},
            tmp_path / "stage",
        )


# --- 4. CLI & Daemon update/bootstrap mirror pass-through and invalid prefix errors --------------


def test_cli_bootstrap_and_update_mirror_passthrough_and_invalid_prefix(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    runner = CliRunner()
    captured: list[tuple[str, dict[str, Any]]] = []
    monkeypatch.setattr(
        "pob2_cli.cli_lifecycle.daemon_call_cli",
        lambda action, params, **_kw: (
            captured.append((action, dict(params))) or {"state": "up_to_date", "pobVersion": "0.5.5"}
        ),
    )

    monkeypatch.setenv(ENV_GITHUB_MIRROR, "https://mirror.example///")
    res_ok = runner.invoke(cli.main, ["update", "--check"])
    assert res_ok.exit_code == 0, res_ok.output
    assert captured == [
        ("update", {"check_only": True, "force": False, "proxy": None, "mirror": "https://mirror.example"})
    ]

    # Invalid POB2_GITHUB_MIRROR fails fast with exit 1 on both bootstrap and update
    monkeypatch.setenv(ENV_GITHUB_MIRROR, "ftp://bad-mirror.example")
    res_upd_bad = runner.invoke(cli.main, ["update", "--check", "--json"])
    assert res_upd_bad.exit_code == 1
    assert "Invalid GitHub mirror prefix" in json.loads(res_upd_bad.output)["error"]

    res_boot_bad = runner.invoke(cli.main, ["bootstrap", "--json"])
    assert res_boot_bad.exit_code == 1
    assert "Invalid GitHub mirror prefix" in json.loads(res_boot_bad.output)["error"]

    # DaemonManager.dispatch('update', {'mirror': None}) keeps manager.mirror fallback
    seen_mgr: list[str | None] = []
    monkeypatch.setattr(
        "pob2_cli.daemon.check_and_apply_updates",
        lambda **kw: (seen_mgr.append(kw.get("mirror")) or {"state": "up_to_date"}),
    )
    mgr = DaemonManager(pob_dir=tmp_path / "eng", runtime_dir=tmp_path / "rt", mirror="https://mgr.example")
    mgr.dispatch("update", {"check_only": True, "mirror": None, "proxy": None})
    assert seen_mgr == ["https://mgr.example"]


# --- 5. GitCode official mirror source (POB2_SOURCE=gitcode) & coexistence with mirror -----------


def test_gitcode_release_source_coexists_with_mirror_and_enforces_ed25519(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(ENV_SOURCE, raising=False)
    assert resolve_release_source() == "github"
    monkeypatch.setenv(ENV_SOURCE, "  GitCode ")
    assert resolve_release_source() == "gitcode"

    # Coexistence: POB2_GITHUB_MIRROR must NOT double-rewrite GitCode URLs
    monkeypatch.setenv(ENV_GITHUB_MIRROR, "https://gh-proxy.example///")
    seen: list[str] = []

    def _gc_handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        seen.append(url)
        assert not url.startswith("https://gh-proxy.example/"), f"GitCode URL double-rewritten: {url}"
        if url == POB2_GITCODE_CHANNEL_JSON_URL:
            return httpx.Response(200, json={"version": "0.3.0"})
        if url == f"{POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/SHA256SUMS.txt":
            return httpx.Response(200, content=b"")
        if url == f"{POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/SHA256SUMS.txt.sig":
            return httpx.Response(200, text="BAD_SIG")
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(_gc_handler)) as client:
        assert latest_release_tag(client, None) == "poe2-v0.3.0"
        assert asset_url("poe2-v0.3.0", "pob2.zip", None) == f"{POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/pob2.zip"
        # Bad Ed25519 signature MUST fail on GitCode source
        assert signed_sums(client, "poe2-v0.3.0", None) is None

    assert seen == [
        POB2_GITCODE_CHANNEL_JSON_URL,
        f"{POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/SHA256SUMS.txt",
        f"{POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/SHA256SUMS.txt.sig",
    ]

    # Valid Ed25519 signature succeeds on GitCode source
    monkeypatch.setattr(updater_signature, "RELEASE_PUBLIC_KEYS", (_RFC_PUB_B64,))
    monkeypatch.setattr(updater_releases, "verify_sums", lambda b, s: updater_signature.verify_sums(b, s))

    def _gc_signed(req: httpx.Request) -> httpx.Response:
        if str(req.url).endswith("SHA256SUMS.txt"):
            return httpx.Response(200, content=b"")
        if str(req.url).endswith("SHA256SUMS.txt.sig"):
            return httpx.Response(200, text=_RFC_SIG_B64)
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(_gc_signed)) as client:
        assert signed_sums(client, "poe2-v0.3.0", None) == {}

    # Prebuilt POSIX runtime under POB2_SOURCE=gitcode + POB2_GITHUB_MIRROR downloads from GitCode
    monkeypatch.setattr(updater_posix, "release_platform_tag", lambda: "linux-x64")
    monkeypatch.setattr(updater_posix, "_self_test_runtime", lambda _bin: None)
    tar_bytes = _make_tar_gz_bytes({"bin/luajit": b"ELF", "bin/lua-utf8.so": b"SO"})
    tar_sha = hashlib.sha256(tar_bytes).hexdigest()
    asset_name = updater_posix.runtime_asset_name("0.3.0", "linux-x64")
    posix_seen: list[str] = []

    def _posix_gc_handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        posix_seen.append(url)
        if url == POB2_GITCODE_CHANNEL_JSON_URL:
            return httpx.Response(200, json={"version": "0.3.0"})
        if url == f"{POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/SHA256SUMS.txt":
            return httpx.Response(200, text=f"{tar_sha}  {asset_name}\n")
        if url == f"{POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/SHA256SUMS.txt.sig":
            return httpx.Response(200, text="VALID_GC_SIG")
        if url == f"{POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/{asset_name}":
            return httpx.Response(200, content=tar_bytes)
        return httpx.Response(404)

    monkeypatch.setattr(
        updater,
        "_make_http_client",
        lambda *, timeout, proxy=None, follow_redirects=True, max_connections=16: httpx.Client(
            transport=httpx.MockTransport(_posix_gc_handler), follow_redirects=follow_redirects
        ),
    )
    monkeypatch.setattr(updater_releases, "verify_sums", lambda _b, sig: sig == "VALID_GC_SIG")
    staged = updater_posix._try_download_prebuilt_posix_runtime(tmp_path / "gc_stage")
    assert staged is not None
    assert POB2_GITCODE_CHANNEL_JSON_URL in posix_seen
    assert f"{POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/{asset_name}" in posix_seen


def test_invalid_release_source_rejected_by_resolver_and_cli(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_SOURCE, "gitlab")
    with pytest.raises(UpdateError, match="Invalid release source"):
        resolve_release_source()

    runner = CliRunner()
    res_boot = runner.invoke(cli.main, ["bootstrap", "--json"])
    assert res_boot.exit_code == 1
    assert "Invalid release source" in json.loads(res_boot.output)["error"]

    res_upd = runner.invoke(cli.main, ["update", "--check", "--json"])
    assert res_upd.exit_code == 1
    assert "Invalid release source" in json.loads(res_upd.output)["error"]

