# SPDX-License-Identifier: GPL-3.0-only
"""Tests for opt-in ``<!-- announce -->`` bilingual changelog, watermark lifecycle, CLI, and installers."""

from __future__ import annotations

import json
import sys
import tomllib
from pathlib import Path

import pytest
from click.testing import CliRunner

from pob2_cli import __version__, cli
from pob2_cli.updater import changelog as cl

_POB2_ROOT = Path(__file__).resolve().parents[1]
_REPO_ROOT = _POB2_ROOT.parent


def _sample_markdown() -> str:
    return (
        "# Changelog\n\n"
        "## v0.1.3\n\n"
        "### 中文\n\n- 内部缓存清理。\n\n"
        "### English\n\n- Internal cache cleanup.\n\n"
        "## poe2-v0.1.2\n\n"
        "<!-- ANNOUNCE -->\n\n"
        "### 中文\n\n- 新增市集推荐排序。\n\n"
        "### English\n\n- Added trade recommendation ranking.\n\n"
        "## v0.1.1\n\n"
        "<!-- not announce -->\n\n"
        "### 中文\n\n- 静默修复边界条件。\n\n"
        "### English\n\n- Silent edge-case fix.\n\n"
        "## v0.1.0\n\n"
        "<!-- announce -->\n\n"
        "### 中文\n\n- 初始版本。\n\n"
        "### English\n\n- Initial release.\n"
    )


def test_bundled_changelog_byte_identical_and_valid() -> None:
    root_cl = _POB2_ROOT / "CHANGELOG.md"
    data_cl = _POB2_ROOT / "src" / "pob2_cli" / "data" / "CHANGELOG.md"
    assert root_cl.is_file(), "pob2_cli/CHANGELOG.md must exist"
    assert data_cl.is_file(), "pob2_cli/src/pob2_cli/data/CHANGELOG.md must exist"
    assert root_cl.read_bytes() == data_cl.read_bytes(), (
        "pob2_cli/CHANGELOG.md and src/pob2_cli/data/CHANGELOG.md must be byte-identical"
    )
    bundled = cl.bundled_changelog_path()
    assert bundled.is_file(), f"bundled_changelog_path() must resolve to an existing file: {bundled}"
    assert bundled.read_bytes() == root_cl.read_bytes(), (
        "Installed/bundled CHANGELOG.md must stay byte-identical to pob2_cli/CHANGELOG.md"
    )

    entries = cl.load_changelog()
    assert entries, "Bundled CHANGELOG.md must contain at least one release entry"
    v010 = next((e for e in entries if e.version == "0.1.0"), None)
    assert v010 is not None
    assert v010.announced is True
    assert v010.zh and v010.en


def test_bundled_changelog_path_prefers_pyinstaller_meipass(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_bundle = tmp_path / "meipass" / "pob2_cli" / "data" / "CHANGELOG.md"
    fake_bundle.parent.mkdir(parents=True)
    fake_bundle.write_text("## v0.9.9\n\n<!-- announce -->\n\n### English\n\n- Bundled.\n", encoding="utf-8")
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path / "meipass"), raising=False)
    assert cl.bundled_changelog_path() == fake_bundle
    entries = cl.load_changelog()
    assert [e.version for e in entries] == ["0.9.9"]


def test_parse_changelog_announce_headings_sorting_and_lang_fallback() -> None:
    md = (
        "## v0.1.0\n\n"
        "### English\n\n- English only.\n\n"
        "## poe2-v0.2.0-rc.1\n\n"
        "  <!--  announce  -->  \n\n"
        "### 中文\n\n- 仅中文说明。\n\n"
        "## v0.1.5\n\n"
        "<!--announce-->\n\n"
        "### English\n\n- Compact announce marker.\n\n"
        "## v0.2.0\n\n"
        "<!-- announce: false -->\n\n"
        "### 中文\n\n- 静默补丁。\n\n"
        "### English\n\n- Silent patch.\n"
    )
    entries = cl.parse_changelog(md)
    assert [e.version for e in entries] == ["0.2.0", "0.2.0-rc.1", "0.1.5", "0.1.0"]
    assert [e.announced for e in entries] == [False, True, True, False]

    # Language fallback: zh-CN falls back to English for 0.1.0; en falls back to Chinese for 0.2.0-rc.1
    p_zh = cl.build_changelog_payload(lang="zh-CN", entries=[entries[3]])
    assert p_zh["notes"][0]["text"] == "- English only."
    p_en = cl.build_changelog_payload(lang="en", entries=[entries[1]])
    assert p_en["notes"][0]["text"] == "- 仅中文说明。"


def test_cross_version_jump_announced_only_and_all_silent() -> None:
    entries = cl.parse_changelog(_sample_markdown())

    # Jump 0.1.0 -> 0.1.3 where ONLY 0.1.2 is announced
    payload = cl.build_changelog_payload(
        since="0.1.0",
        lang="zh-CN",
        announced_only=True,
        entries=entries,
        current_version="0.1.3",
    )
    assert payload["installed"] == "0.1.3"
    assert payload["since"] == "0.1.0"
    assert payload["announcedOnly"] is True
    assert payload["versions"] == ["0.1.2"]
    assert len(payload["notes"]) == 1
    assert payload["notes"][0]["announced"] is True
    assert "新增市集推荐排序" in payload["text"]
    assert "0.1.1" not in payload["text"]
    assert "0.1.3" not in payload["text"]
    assert payload["releasesUrl"] == "https://github.com/exilemoulei/pob4agents/releases"

    rendered = cl.format_changelog_text(payload)
    assert cl.BEGIN_RELEASE_NOTES_MARKER in rendered
    assert cl.END_RELEASE_NOTES_MARKER in rendered
    assert "新增市集推荐排序" in rendered

    # All-silent jump (0.1.2 -> 0.1.3 where 0.1.3 is silent) -> empty, NO markers
    silent_payload = cl.build_changelog_payload(
        since="0.1.2",
        lang="en",
        announced_only=True,
        entries=entries,
        current_version="0.1.3",
    )
    assert silent_payload["versions"] == []
    assert silent_payload["notes"] == []
    assert silent_payload["text"] == ""
    silent_text = cl.format_changelog_text(silent_payload)
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in silent_text
    assert cl.END_RELEASE_NOTES_MARKER not in silent_text
    assert "0.1.2" in silent_text


def test_watermark_lifecycle_unit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    entries = cl.parse_changelog(_sample_markdown())
    monkeypatch.delenv("POB2_NO_CHANGELOG_NOTICE", raising=False)
    seen_file = tmp_path / "changelog_seen.txt"

    # 1. Fresh install: silent + seeds watermark
    assert not seen_file.exists()
    out = cl.consume_startup_changelog_notice(current_version="0.1.0", runtime_dir=tmp_path, entries=entries)
    assert out is None
    assert seen_file.read_text(encoding="utf-8").strip() == "0.1.0"

    # 2. Same version and downgrade: silent WITHOUT calling load_changelog()
    def _boom(*_a: object, **_kw: object) -> list[cl.ChangelogEntry]:
        raise AssertionError("load_changelog must not be called when current <= seen")

    monkeypatch.setattr(cl, "load_changelog", _boom)
    assert cl.consume_startup_changelog_notice(current_version="0.1.0", runtime_dir=tmp_path) is None
    assert cl.consume_startup_changelog_notice(current_version="0.0.9", runtime_dir=tmp_path) is None
    monkeypatch.undo()

    # 3. Silent-patch upgrade (0.1.0 -> 0.1.1): advances watermark silently
    out_silent = cl.consume_startup_changelog_notice(
        current_version="0.1.1", runtime_dir=tmp_path, lang="en", entries=entries
    )
    assert out_silent is None
    assert seen_file.read_text(encoding="utf-8").strip() == "0.1.1"

    # 4. Announced upgrade (0.1.1 -> 0.1.3, 0.1.2 announced): prints ONCE, advances watermark, then silent
    out_once = cl.consume_startup_changelog_notice(
        current_version="0.1.3", runtime_dir=tmp_path, lang="en", entries=entries
    )
    assert out_once is not None
    assert cl.BEGIN_RELEASE_NOTES_MARKER in out_once
    assert cl.END_RELEASE_NOTES_MARKER in out_once
    assert "Added trade recommendation ranking." in out_once
    assert "Internal cache cleanup." not in out_once
    assert seen_file.read_text(encoding="utf-8").strip() == "0.1.3"

    out_again = cl.consume_startup_changelog_notice(
        current_version="0.1.3", runtime_dir=tmp_path, lang="en", entries=entries
    )
    assert out_again is None

    # 5. POB2_NO_CHANGELOG_NOTICE=1 suppresses notice and leaves watermark unchanged
    seen_file.write_text("0.1.0\n", encoding="utf-8")
    monkeypatch.setenv("POB2_NO_CHANGELOG_NOTICE", "1")
    assert (
        cl.consume_startup_changelog_notice(
            current_version="0.1.2", runtime_dir=tmp_path, lang="en", entries=entries
        )
        is None
    )
    assert seen_file.read_text(encoding="utf-8").strip() == "0.1.0"


def test_watermark_not_advanced_on_missing_bundled_file_or_payload_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("POB2_NO_CHANGELOG_NOTICE", raising=False)
    seen_file = tmp_path / "changelog_seen.txt"
    seen_file.write_text("0.1.0\n", encoding="utf-8")

    # Missing bundled CHANGELOG.md must return None WITHOUT advancing watermark
    monkeypatch.setattr(cl, "bundled_changelog_path", lambda: tmp_path / "missing_changelog.md")
    assert cl.consume_startup_changelog_notice(current_version="0.1.2", runtime_dir=tmp_path) is None
    assert seen_file.read_text(encoding="utf-8").strip() == "0.1.0"
    monkeypatch.undo()

    # Failure inside build_changelog_payload must NOT advance watermark
    def _boom_payload(**_kw: object) -> cl.ChangelogPayload:
        raise RuntimeError("simulated parse failure")

    monkeypatch.setattr(cl, "build_changelog_payload", _boom_payload)
    with pytest.raises(RuntimeError, match="simulated parse failure"):
        cl.consume_startup_changelog_notice(current_version="0.1.2", runtime_dir=tmp_path)
    assert seen_file.read_text(encoding="utf-8").strip() == "0.1.0"


def test_cli_startup_hook_skips_export_import_out_and_compact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from pob2_cli import cli_build_io

    monkeypatch.setenv("POB2_RUNTIME_DIR", str(tmp_path))
    monkeypatch.setenv("POB2_LANG", "en")
    monkeypatch.delenv("POB2_NO_CHANGELOG_NOTICE", raising=False)
    seen_file = tmp_path / "changelog_seen.txt"
    seen_file.write_text("0.0.9\n", encoding="utf-8")
    runner = CliRunner()

    # 1. `export` is quiet: clean stdout, zero release notes, watermark untouched
    monkeypatch.setattr(
        cli_build_io,
        "daemon_call_cli",
        lambda _action, _params=None, **_kw: {"code": "FAKE_SHARE_CODE"},
    )
    r_exp = runner.invoke(cli.main, ["export"])
    assert r_exp.exit_code == 0, r_exp.output
    assert r_exp.stdout.strip() == "FAKE_SHARE_CODE"
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_exp.stdout
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"

    # 2. `import` is quiet: clean XML stdout, zero release notes, watermark untouched
    sample_xml = '<PathOfBuilding2><Build level="1"/></PathOfBuilding2>'
    sample_file = tmp_path / "build.xml"
    sample_file.write_text(sample_xml, encoding="utf-8")
    r_imp = runner.invoke(cli.main, ["import", str(sample_file)])
    assert r_imp.exit_code == 0, r_imp.output
    assert r_imp.stdout.strip() == sample_xml
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_imp.stdout
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"
    assert "save" in cli._QUIET_CHANGELOG_SUBCOMMANDS

    # 3. `--out`, `--out=*`, `-o`, and `--compact` skip notice and preserve watermark
    out_file_1 = tmp_path / "about1.txt"
    r_out1 = runner.invoke(cli.main, ["about", "--out", str(out_file_1)])
    assert r_out1.exit_code == 0, r_out1.output
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_out1.stdout
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in out_file_1.read_text(encoding="utf-8")
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"

    out_file_2 = tmp_path / "about2.txt"
    r_out2 = runner.invoke(cli.main, ["about", f"--out={out_file_2}"])
    assert r_out2.exit_code == 0, r_out2.output
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_out2.stdout
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"

    r_compact = runner.invoke(cli.main, ["about", "--compact"])
    assert r_compact.exit_code == 0, r_compact.output
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_compact.stdout
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"

    assert cli._args_request_machine_output(["about", "-o", "out.txt"]) is True
    assert cli._args_request_machine_output(["about", "--", "--out", "ignored"]) is False


def test_cli_startup_hook_respects_json_quiet_errors_and_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("POB2_RUNTIME_DIR", str(tmp_path))
    monkeypatch.setenv("POB2_LANG", "en")
    monkeypatch.delenv("POB2_NO_CHANGELOG_NOTICE", raising=False)

    seen_file = tmp_path / "changelog_seen.txt"
    seen_file.write_text("0.0.9\n", encoding="utf-8")
    runner = CliRunner()

    # 1. --json command: pure valid JSON stdout, zero notice, watermark NOT advanced
    r_json = runner.invoke(cli.main, ["about", "--json"])
    assert r_json.exit_code == 0, r_json.output
    assert r_json.stderr == ""
    parsed = json.loads(r_json.stdout)
    assert parsed["ok"] is True and parsed["game"] == "poe2"
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_json.stdout
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"

    # Root --json before subcommand also skips notice & keeps watermark
    r_root_json = runner.invoke(cli.main, ["--json", "about"])
    assert r_root_json.exit_code == 0, r_root_json.output
    assert json.loads(r_root_json.stdout)["ok"] is True
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"

    # 2. Quiet subcommand (`changelog` without --mark-seen) does NOT advance watermark
    r_quiet = runner.invoke(cli.main, ["changelog", "--since", "0.1.0"])
    assert r_quiet.exit_code == 0, r_quiet.output
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"

    # 3. Error exit does NOT print release notes and does NOT advance watermark
    r_err = runner.invoke(cli.main, ["about", "--no-such-option"])
    assert r_err.exit_code == 1
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_err.output
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"

    # 4. POB2_NO_CHANGELOG_NOTICE=yes suppresses notice and leaves watermark untouched
    monkeypatch.setenv("POB2_NO_CHANGELOG_NOTICE", "yes")
    r_suppressed = runner.invoke(cli.main, ["about"])
    assert r_suppressed.exit_code == 0, r_suppressed.output
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_suppressed.stdout
    assert seen_file.read_text(encoding="utf-8").strip() == "0.0.9"
    monkeypatch.delenv("POB2_NO_CHANGELOG_NOTICE", raising=False)

    # 5. Next normal human text command prints once-only notice AND advances watermark
    r_text = runner.invoke(cli.main, ["about"])
    assert r_text.exit_code == 0, r_text.output
    assert cl.BEGIN_RELEASE_NOTES_MARKER in r_text.stdout
    assert cl.END_RELEASE_NOTES_MARKER in r_text.stdout
    assert seen_file.read_text(encoding="utf-8").strip() == __version__

    # 6. Following text command is completely silent
    r_second = runner.invoke(cli.main, ["about"])
    assert r_second.exit_code == 0, r_second.output
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_second.stdout


def test_cli_changelog_command_options_and_invalid_inputs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("POB2_RUNTIME_DIR", str(tmp_path))
    monkeypatch.delenv("POB2_NO_CHANGELOG_NOTICE", raising=False)
    runner = CliRunner()

    # Default text output (zh-CN)
    r_zh = runner.invoke(cli.main, ["changelog", "--lang", "zh-CN"])
    assert r_zh.exit_code == 0, r_zh.output
    assert cl.BEGIN_RELEASE_NOTES_MARKER in r_zh.stdout
    assert "v0.1.0" in r_zh.stdout

    # English JSON + --mark-seen
    seen_file = tmp_path / "changelog_seen.txt"
    assert not seen_file.exists()
    r_json = runner.invoke(cli.main, ["changelog", "--lang", "en", "--announced-only", "--mark-seen", "--json"])
    assert r_json.exit_code == 0, r_json.output
    assert r_json.stderr == ""
    data = json.loads(r_json.stdout)
    assert data["ok"] is True
    assert data["game"] == "poe2"
    assert data["installed"] == __version__
    assert data["lang"] == "en"
    assert data["announcedOnly"] is True
    assert data["versions"] == ["0.1.0"]
    assert data["releasesUrl"] == cl.RELEASES_URL
    assert seen_file.read_text(encoding="utf-8").strip() == __version__

    # Empty --since returns plain text WITHOUT markers
    r_empty = runner.invoke(cli.main, ["changelog", "--since", "0.1.0", "--announced-only", "--lang", "en"])
    assert r_empty.exit_code == 0, r_empty.output
    assert cl.BEGIN_RELEASE_NOTES_MARKER not in r_empty.stdout
    assert cl.END_RELEASE_NOTES_MARKER not in r_empty.stdout

    # Invalid inputs fail fast with exit 1 and zero-stderr JSON envelopes when --json is set
    for bad_args in (
        ["changelog", "--since", "not-a-semver", "--json"],
        ["changelog", "--lang", "xx-INVALID", "--json"],
        ["changelog", "--limit", "0", "--json"],
    ):
        r_bad = runner.invoke(cli.main, bad_args)
        assert r_bad.exit_code == 1, f"{bad_args} exited {r_bad.exit_code}: {r_bad.output}"
        assert r_bad.stderr == ""
        err_data = json.loads(r_bad.stdout)
        assert err_data["ok"] is False and err_data["game"] == "poe2"


def test_packaging_and_installer_changelog_contracts() -> None:
    pyproject = tomllib.loads((_POB2_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    pkg_data = pyproject["tool"]["setuptools"]["package-data"]["pob2_cli"]
    assert "data/*.md" in pkg_data

    spec_text = (_POB2_ROOT / "packaging" / "pob2.spec").read_text(encoding="utf-8")
    assert '"CHANGELOG.md"' in spec_text
    assert '"pob2_cli.cli_changelog"' in spec_text

    # install-poe2.ps1 must stay 100% pure ASCII and invoke opt-in changelog safely
    ps1_bytes = (_REPO_ROOT / "install-poe2.ps1").read_bytes()
    non_ascii = [b for b in ps1_bytes if b >= 128]
    assert not non_ascii, f"install-poe2.ps1 must be pure ASCII, found {len(non_ascii)} non-ASCII bytes"
    ps1_text = ps1_bytes.decode("ascii")
    assert "--announced-only" in ps1_text and "--mark-seen" in ps1_text
    assert cl.BEGIN_RELEASE_NOTES_MARKER in ps1_text

    # install-poe2.sh must keep LF endings and invoke opt-in changelog safely
    sh_bytes = (_REPO_ROOT / "install-poe2.sh").read_bytes()
    assert b"\r\n" not in sh_bytes, "install-poe2.sh must keep LF line endings"
    sh_text = sh_bytes.decode("utf-8")
    assert "--announced-only" in sh_text and "--mark-seen" in sh_text
    assert cl.BEGIN_RELEASE_NOTES_MARKER in sh_text
