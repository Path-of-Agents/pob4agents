# SPDX-License-Identifier: GPL-3.0-or-later
"""Tests for bundled bilingual CHANGELOG.md, `pob changelog`, and installer welcome tips."""

from __future__ import annotations

import base64
import json
import re
from pathlib import Path

import pytest
from click.testing import CliRunner

from pob_cli import __version__
from pob_cli.cli import main
from pob_cli.locale_cfg import set_active_lang
from pob_cli.updater import changelog

REPO = Path(__file__).resolve().parents[3]

EXPECTED_WELCOME_ZH = """本插件由b站@流放降临-某雷 维护，永久免费开源，喜欢的话来点个star或者关注吧！
项目地址：https://github.com/Path-of-Agents/pob4agents
这个插件能让你一句话：分析流放之路的角色链接/生成所有装备购买链接/估算角色造价，甚至还能帮你找永恒珠宝！
它会强制要求AI用PoB里可以验证的真实数据说话，让它不能胡编乱造
插件目前还不太完善，记得两件事：聊多了就开个新窗口，最好不要超过6轮对话，以及多给它一些补充信息，比如你玩的是什么bd/抄的谁的作业/有什么特殊机制，会很有帮助！
还有更多强大功能等待你解锁，可以多问问它！"""

EXPECTED_WELCOME_EN = """pob4agents is maintained by @moulei (https://www.youtube.com/@moulei) and is permanently free and open-source — if you find it helpful, please drop a Star or subscribe!
GitHub: https://github.com/Path-of-Agents/pob4agents
With one prompt, it can analyze Path of Exile character/PoB links, generate trade shopping links for your gear, estimate build cost, and even hunt Timeless Jewels for you!
It forces AI to back every claim with verifiable Path of Building calculations instead of making numbers up.
It's still evolving, so remember two things: start a fresh chat window before going past ~6 turns, and share extra context (what build you're playing, whose guide/PoB you're following, and any special mechanics) — it helps a ton!
There are plenty more powerful features waiting for you — just ask your agent!"""


def test_repo_and_bundled_changelog_are_byte_identical() -> None:
    root_md = REPO / "poe1" / "CHANGELOG.md"
    bundled_md = changelog.bundled_changelog_path()
    assert root_md.is_file()
    assert bundled_md.is_file()
    assert root_md.read_bytes() == bundled_md.read_bytes()


def test_bundled_v011_changelog_contains_exact_author_texts() -> None:
    entries = changelog.load_changelog()
    assert any(e.version == "0.11.0" for e in entries)
    assert any(e.version == "0.11.1" for e in entries)
    v011 = next(e for e in entries if e.version == "0.11.0")
    v0111 = next(e for e in entries if e.version == "0.11.1")
    assert v011.announced is True
    assert v0111.announced is False
    assert "<!--" not in v011.zh and "<!--" not in v011.en
    assert v011.zh.startswith("0.11 新增功能\n1.大幅优化了购物体验")
    assert "由b站@流放降临-某雷 维护" in v011.zh
    assert v011.zh.endswith("项目地址：https://github.com/exilemoulei/pob4agents")
    assert v011.en.startswith("0.11 What's New\n1. Massively improved the shopping experience")
    assert "https://www.youtube.com/@moulei" in v011.en
    assert v011.en.endswith("https://github.com/exilemoulei/pob4agents")


def test_pob_changelog_cli_lang_resolution_and_relay_framing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("POB_RUNTIME_DIR", str(tmp_path))
    monkeypatch.delenv("POB_LANG", raising=False)
    runner = CliRunner()

    # Default zh-CN
    res_zh = runner.invoke(main, ["changelog"])
    assert res_zh.exit_code == 0, res_zh.output
    assert "--- BEGIN USER RELEASE NOTES ---" in res_zh.output
    assert "--- END USER RELEASE NOTES ---" in res_zh.output
    assert "本次为小版本" in res_zh.output

    # Explicit --lang en overrides config/default
    res_en = runner.invoke(main, ["changelog", "--lang", "en"])
    assert res_en.exit_code == 0, res_en.output
    assert "Below are the author's release notes for the user." in res_en.output
    assert "This is a small release focused on bug fixes" in res_en.output

    # Persisted `pob lang en` config is respected
    set_active_lang("en", tmp_path)
    res_cfg = runner.invoke(main, ["changelog"])
    assert res_cfg.exit_code == 0, res_cfg.output
    assert "This is a small release focused on bug fixes" in res_cfg.output

    # POB_LANG overrides config.json
    monkeypatch.setenv("POB_LANG", "zh-TW")
    res_env = runner.invoke(main, ["changelog", "--json"])
    assert res_env.exit_code == 0, res_env.output
    data = json.loads(res_env.stdout)
    assert data["lang"] == "zh-TW"
    assert data["installed"] == __version__
    assert data["since"] is None
    assert data["versions"] == [__version__]
    assert data["truncated"] is True  # default limit is 1, CHANGELOG holds more entries
    assert data["releasesUrl"] == changelog.RELEASES_URL
    assert "本次为小版本" in data["text"]


def test_pob_changelog_since_filtering_limit_and_truncation(monkeypatch: pytest.MonkeyPatch) -> None:
    sample_md = """# Changelog

## v0.14.0
### 中文
v0.14 中文说明
### English
v0.14 English notes

## v0.13.0
### 中文
v0.13 中文说明
### English
v0.13 English notes

## v0.12.0
### 中文
v0.12 中文说明
### English
v0.12 English notes

## v0.11.0
### 中文
v0.11 中文说明
### English
v0.11 English notes
"""
    entries = changelog.parse_changelog(sample_md)
    monkeypatch.setattr(changelog, "load_changelog", lambda _path=None: entries)
    runner = CliRunner()

    # Without --since, default limit is 1
    res_default = runner.invoke(main, ["changelog", "--lang", "en", "--json"])
    assert res_default.exit_code == 0
    d_default = json.loads(res_default.stdout)
    assert d_default["versions"] == ["0.14.0"]
    assert d_default["truncated"] is True
    assert changelog.RELEASES_URL in d_default["text"]

    # With --since 0.10.0, default limit is 3 (4 matches -> truncated)
    res_since = runner.invoke(main, ["changelog", "--since", "0.10.0", "--lang", "en", "--json"])
    assert res_since.exit_code == 0
    d_since = json.loads(res_since.stdout)
    assert d_since["since"] == "0.10.0"
    assert d_since["versions"] == ["0.14.0", "0.13.0", "0.12.0"]
    assert d_since["truncated"] is True
    assert changelog.RELEASES_URL in d_since["text"]

    # With --since 0.12.0, 2 matches -> not truncated
    res_two = runner.invoke(main, ["changelog", "--since", "v0.12.0", "--lang", "zh-CN", "--json"])
    assert res_two.exit_code == 0
    d_two = json.loads(res_two.stdout)
    assert d_two["since"] == "0.12.0"
    assert d_two["versions"] == ["0.14.0", "0.13.0"]
    assert d_two["truncated"] is False
    assert [n["version"] for n in d_two["notes"]] == ["0.14.0", "0.13.0"]

    # With --since equal to latest -> up-to-date message without relay markers
    res_none = runner.invoke(main, ["changelog", "--since", "0.14.0", "--lang", "en"])
    assert res_none.exit_code == 0
    assert "No release notes newer than v0.14.0" in res_none.output
    assert "BEGIN USER RELEASE NOTES" not in res_none.output

    # Invalid --since and --lang fail cleanly
    assert runner.invoke(main, ["changelog", "--since", "not-a-ver"]).exit_code != 0
    assert runner.invoke(main, ["changelog", "--lang", "fr"]).exit_code != 0


def test_install_ps1_is_pure_ascii_and_welcome_tips_match_exact_text() -> None:
    ps1_raw = (REPO / "install.ps1").read_bytes()
    non_ascii = [b for b in ps1_raw if b >= 128]
    assert non_ascii == [], "install.ps1 must stay 100% pure ASCII for PowerShell 5.1 irm|iex safety"

    ps1_text = ps1_raw.decode("ascii")
    m = re.search(r'\$WelcomeTipZhB64\s*=\s*"([A-Za-z0-9+/=]+)"', ps1_text)
    assert m is not None
    decoded_zh = base64.b64decode(m.group(1)).decode("utf-8")
    assert "--- BEGIN USER WELCOME TIPS ---" in decoded_zh
    assert EXPECTED_WELCOME_ZH in decoded_zh
    assert "--- END USER WELCOME TIPS ---" in decoded_zh
    assert "[Console]::OutputEncoding" in ps1_text
    assert "--- BEGIN USER RELEASE NOTES ---" in ps1_text
    assert "changelog --since $PreviousVersion --announced-only --mark-seen" in ps1_text
    assert "Release notes for ${Tag}:" not in ps1_text
    assert "Remember to refresh skills/pob" not in ps1_text

    sh_text = (REPO / "install.sh").read_text(encoding="utf-8")
    assert EXPECTED_WELCOME_ZH in sh_text
    assert EXPECTED_WELCOME_EN in sh_text
    assert "--- BEGIN USER RELEASE NOTES ---" in sh_text
    assert 'changelog --since "$1" --announced-only --mark-seen' in sh_text
    assert "Release notes for $3:" not in sh_text
    assert "Remember to refresh skills/pob" not in sh_text


def test_parse_changelog_announce_marker_variants_and_stripping() -> None:
    md = """# Changelog

## v0.12.2
### 中文
小修 bug（未开启 announce）
### English
Minor bugfix (not announced)

## v0.12.1
  <!--   ANNOUNCE  -->
### 中文
带空格和大写标记的大更新
### English
Major update with case/space marker

## v0.12.0
### 中文
<!-- announce -->
行内标记内容 <!-- ANNOUNCE -->
### English
Inside body marker
"""
    entries = {e.version: e for e in changelog.parse_changelog(md)}
    assert entries["0.12.2"].announced is False
    assert entries["0.12.1"].announced is True
    assert entries["0.12.0"].announced is True
    for entry in entries.values():
        assert "announce" not in entry.zh.lower() or "未开启 announce" in entry.zh
        assert "<!--" not in entry.zh
        assert "<!--" not in entry.en
    assert entries["0.12.0"].zh == "行内标记内容"
    assert entries["0.12.1"].en == "Major update with case/space marker"


def test_changelog_announced_only_jump_silence_json_and_mark_seen(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    sample_md = """# Changelog

## v0.11.3
### 中文
v0.11.3 小修
### English
v0.11.3 minor fix

## v0.11.2
<!-- announce -->
### 中文
v0.11.2 重要更新
### English
v0.11.2 major release

## v0.11.1
### 中文
v0.11.1 小修
### English
v0.11.1 minor fix

## v0.11.0
<!-- announce -->
### 中文
v0.11.0 重要更新
### English
v0.11.0 major release
"""
    entries = changelog.parse_changelog(sample_md)
    monkeypatch.setenv("POB_RUNTIME_DIR", str(tmp_path))
    monkeypatch.setattr(changelog, "load_changelog", lambda _path=None: entries)
    runner = CliRunner()

    # Multi-version jump (0.11.0 -> 0.11.3) with --announced-only picks only 0.11.2
    res_jump = runner.invoke(main, ["changelog", "--since", "0.11.0", "--announced-only", "--lang", "en"])
    assert res_jump.exit_code == 0, res_jump.output
    assert "--- BEGIN USER RELEASE NOTES ---" in res_jump.output
    assert "v0.11.2 major release" in res_jump.output
    assert "v0.11.3" not in res_jump.output
    assert "v0.11.1" not in res_jump.output

    # --json includes "announced": bool on every entry
    res_json_all = runner.invoke(main, ["changelog", "--since", "0.11.0", "--lang", "en", "--json"])
    assert res_json_all.exit_code == 0, res_json_all.output
    all_data = json.loads(res_json_all.stdout)
    assert [(n["version"], n["announced"]) for n in all_data["notes"]] == [
        ("0.11.3", False),
        ("0.11.2", True),
        ("0.11.1", False),
    ]

    # 0 announced matches -> completely silent stdout (no markers, no fallback text), exit 0
    seen_file = tmp_path / changelog.SEEN_FILENAME
    assert not seen_file.exists()
    res_silent = runner.invoke(
        main, ["changelog", "--since", "0.11.2", "--announced-only", "--mark-seen", "--lang", "en"]
    )
    assert res_silent.exit_code == 0
    assert res_silent.output == ""
    assert "--- BEGIN USER RELEASE NOTES ---" not in res_silent.output
    assert "--- END USER RELEASE NOTES ---" not in res_silent.output
    # --mark-seen writes installed __version__ even on 0 matches
    assert seen_file.read_text(encoding="utf-8").strip() == __version__

    # 0 announced matches in --json mode -> notes == []
    res_json_empty = runner.invoke(main, ["changelog", "--since", "0.11.2", "--announced-only", "--json"])
    assert res_json_empty.exit_code == 0
    empty_data = json.loads(res_json_empty.stdout)
    assert empty_data["notes"] == []
    assert empty_data["versions"] == []
    assert empty_data["text"] == ""


def test_startup_watermark_state_machine_and_env_switch(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    sample_md = """# Changelog

## v0.12.1
### 中文
v0.12.1 小修
### English
v0.12.1 minor fix

## v0.12.0
<!-- announce -->
### 中文
v0.12.0 重大更新
### English
v0.12.0 major update

## v0.11.0
<!-- announce -->
### 中文
v0.11.0 旧大版本
### English
v0.11.0 old major
"""
    entries = changelog.parse_changelog(sample_md)
    monkeypatch.setenv("POB_RUNTIME_DIR", str(tmp_path))
    monkeypatch.setenv("POB_LANG", "en")
    monkeypatch.delenv("POB_NO_CHANGELOG_NOTICE", raising=False)
    monkeypatch.setattr(changelog, "load_changelog", lambda _path=None: entries)
    seen_file = tmp_path / changelog.SEEN_FILENAME
    runner = CliRunner()

    # 0. POB_NO_CHANGELOG_NOTICE=1 skips completely without writing watermark
    monkeypatch.setenv("POB_NO_CHANGELOG_NOTICE", "1")
    r_disabled = runner.invoke(main, ["ground", "Hatred"])
    assert r_disabled.exit_code == 0, r_disabled.output
    assert not seen_file.exists()
    assert "--- BEGIN USER RELEASE NOTES ---" not in r_disabled.output
    monkeypatch.delenv("POB_NO_CHANGELOG_NOTICE", raising=False)

    # 1. First install (missing watermark): silently seeds __version__
    monkeypatch.setattr(changelog, "__version__", "0.12.0")
    r_first = runner.invoke(main, ["ground", "Hatred"])
    assert r_first.exit_code == 0, r_first.output
    assert "--- BEGIN USER RELEASE NOTES ---" not in r_first.output
    assert seen_file.read_text(encoding="utf-8").strip() == "0.12.0"

    # Empty or unparseable watermark also seeds silently
    seen_file.write_text("   \n", encoding="utf-8")
    assert changelog.consume_startup_changelog_notice(tmp_path, current_version="0.12.0", entries=entries) is None
    assert seen_file.read_text(encoding="utf-8").strip() == "0.12.0"
    seen_file.write_text("not-a-version\n", encoding="utf-8")
    assert changelog.consume_startup_changelog_notice(tmp_path, current_version="0.12.0", entries=entries) is None
    assert seen_file.read_text(encoding="utf-8").strip() == "0.12.0"

    # 2. Normal daily startup (current <= last_seen): skips silently
    r_same = runner.invoke(main, ["ground", "Hatred"])
    assert r_same.exit_code == 0
    assert "--- BEGIN USER RELEASE NOTES ---" not in r_same.output
    assert changelog.consume_startup_changelog_notice(tmp_path, current_version="0.11.0", entries=entries) is None

    # 3a. Upgrade across announced version (0.11.0 -> 0.12.0): prints once, silent on 2nd run
    seen_file.write_text("0.11.0\n", encoding="utf-8")
    r_upg = runner.invoke(main, ["ground", "Hatred"])
    assert r_upg.exit_code == 0, r_upg.output
    assert "--- BEGIN USER RELEASE NOTES ---" in r_upg.output
    assert "v0.12.0 major update" in r_upg.output
    assert "v0.11.0 old major" not in r_upg.output
    assert "--- END USER RELEASE NOTES ---" in r_upg.output
    assert seen_file.read_text(encoding="utf-8").strip() == "0.12.0"

    r_second = runner.invoke(main, ["ground", "Hatred"])
    assert r_second.exit_code == 0
    assert "--- BEGIN USER RELEASE NOTES ---" not in r_second.output

    # 3b. Upgrade across unannounced-only version (0.12.0 -> 0.12.1): advances watermark silently
    monkeypatch.setattr(changelog, "__version__", "0.12.1")
    r_minor = runner.invoke(main, ["ground", "Hatred"])
    assert r_minor.exit_code == 0, r_minor.output
    assert "--- BEGIN USER RELEASE NOTES ---" not in r_minor.output
    assert seen_file.read_text(encoding="utf-8").strip() == "0.12.1"


def test_startup_watermark_guardrails_json_deferral_and_io_resilience(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    import click

    from pob_cli import cli_self_update

    sample_md = """# Changelog

## v0.12.0
<!-- announce -->
### 中文
v0.12.0 大更新
### English
v0.12.0 major update
"""
    entries = changelog.parse_changelog(sample_md)
    monkeypatch.setenv("POB_RUNTIME_DIR", str(tmp_path))
    monkeypatch.setenv("POB_LANG", "en")
    monkeypatch.delenv("POB_NO_CHANGELOG_NOTICE", raising=False)
    monkeypatch.setattr(changelog, "load_changelog", lambda _path=None: entries)
    monkeypatch.setattr(changelog, "__version__", "0.12.0")

    seen_file = tmp_path / changelog.SEEN_FILENAME
    seen_file.write_text("0.11.0\n", encoding="utf-8")
    runner = CliRunner()

    # Every guarded command must be recognized by _is_changelog_guarded without touching watermark
    for guarded_cmd in ("_daemon", "_lua-host", "serve", "stop", "_release-check", "self-update", "changelog"):
        fake_ctx = click.Context(main)
        fake_ctx.invoked_subcommand = guarded_cmd
        fake_ctx.meta["pob_raw_args"] = [guarded_cmd]
        assert cli_self_update._is_changelog_guarded(fake_ctx) is True
        cli_self_update._show_changelog_notice(fake_ctx)
        assert seen_file.read_text(encoding="utf-8").strip() == "0.11.0"

    # End-to-end check on real guarded CLI invocations (--help, -h, --version, -V, changelog, stop)
    for argv in (
        ["--help"],
        ["-h"],
        ["--version"],
        ["-V"],
        ["ground", "--help"],
        ["ground", "-h"],
        ["changelog", "--since", "0.11.0"],
    ):
        res = runner.invoke(main, argv)
        assert res.exit_code == 0, (argv, res.output)
        if argv[0] != "changelog":
            assert "--- BEGIN USER RELEASE NOTES ---" not in res.output
        assert seen_file.read_text(encoding="utf-8").strip() == "0.11.0"

    # --json deferral: JSON stays strictly parseable and watermark does NOT advance
    res_json = runner.invoke(main, ["ground", "Divine Blessing with Hatred", "--json"])
    assert res_json.exit_code == 0, res_json.output
    parsed = json.loads(res_json.stdout)
    assert isinstance(parsed, dict)
    assert "--- BEGIN USER RELEASE NOTES ---" not in res_json.output
    assert seen_file.read_text(encoding="utf-8").strip() == "0.11.0"

    # Next normal text command announces once and advances watermark
    res_text = runner.invoke(main, ["ground", "Divine Blessing with Hatred"])
    assert res_text.exit_code == 0, res_text.output
    assert "--- BEGIN USER RELEASE NOTES ---" in res_text.output
    assert "v0.12.0 major update" in res_text.output
    assert seen_file.read_text(encoding="utf-8").strip() == "0.12.0"

    # Resilience: I/O failures reading changelog or writing watermark never crash CLI
    seen_file.write_text("0.11.0\n", encoding="utf-8")

    def _boom(*_a: object, **_kw: object) -> list[changelog.ChangelogEntry]:
        raise OSError("disk read error")

    monkeypatch.setattr(changelog, "load_changelog", _boom)
    res_io_err = runner.invoke(main, ["ground", "Hatred"])
    assert res_io_err.exit_code == 0, res_io_err.output
    assert "--- BEGIN USER RELEASE NOTES ---" not in res_io_err.output

    # Unwritable path (file where directory expected) fails silently
    blocker = tmp_path / "not_a_dir"
    blocker.write_text("x", encoding="utf-8")
    assert changelog.write_seen_version(blocker / "child", "0.12.0") is False
