# SPDX-License-Identifier: GPL-3.0-or-later
"""`pob setup` deploys the bundled skill to every harness's skills directory."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from click.testing import CliRunner

from pob_cli.cli import main
from pob_cli.cli_setup import SKILL_ROOTS, bundled_skill_dir, unparseable_frontmatter


def _run(args: list[str]) -> dict:
    res = CliRunner().invoke(main, ["setup", *args, "--json"])
    assert res.exit_code == 0, res.output
    return json.loads(res.output[res.output.index("{") :])


def test_bundled_skill_is_the_package_skill() -> None:
    src = bundled_skill_dir()
    assert (src / "SKILL.md").is_file()
    assert (src / "references" / "timeless.md").is_file()


def test_bundled_skill_frontmatter_parses() -> None:
    """The shipped skill must survive a host's YAML frontmatter parse."""
    raw = (bundled_skill_dir() / "SKILL.md").read_bytes()
    assert unparseable_frontmatter(raw) is None


def test_unparseable_frontmatter_is_reported() -> None:
    """An unquoted scalar holding ': ' is exactly what YAML rejects."""
    broken = b"---\nname: pob-poe1\ndescription: Path of Exile 1 (PoE1): the skill\n---\n\n# x\n"
    problem = unparseable_frontmatter(broken)
    assert problem is not None
    assert "': '" in problem

    quoted = b"---\nname: pob-poe1\ndescription: \"Path of Exile 1 (PoE1): the skill\"\n---\n\n# x\n"
    assert unparseable_frontmatter(quoted) is None

    assert unparseable_frontmatter(b"# no frontmatter\n") is not None
    assert unparseable_frontmatter(b"---\nname: x\n") is not None
    # A block scalar, a flow collection and an anchor are all valid YAML.
    for value in ("|", ">", "[", "{", "&", "*", "!"):
        ok = f"---\nname: pob-poe1\ndescription: {value} value\n---\n".encode()
        assert unparseable_frontmatter(ok) is None, value


def test_setup_deploys_to_every_workspace_root(tmp_path: Path) -> None:
    payload = _run(["--workspace", str(tmp_path)])
    assert {t["scope"] for t in payload["targets"]} == {"workspace"}
    expected = (bundled_skill_dir() / "SKILL.md").read_bytes()
    for root in SKILL_ROOTS:
        dest = tmp_path / root / "skills" / "pob"
        assert (dest / "SKILL.md").read_bytes() == expected
        assert (dest / "references" / "timeless.md").is_file()
    assert "references/timeless.md" in payload["files"]


def test_setup_global_backs_up_edited_copies(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = tmp_path / "home"
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    edited = home / ".claude" / "skills" / "pob" / "SKILL.md"
    edited.parent.mkdir(parents=True)
    edited.write_text("my notes", encoding="utf-8")

    payload = _run(["--global"])
    assert {t["scope"] for t in payload["targets"]} == {"global"}
    assert edited.read_bytes() == (bundled_skill_dir() / "SKILL.md").read_bytes()
    assert edited.with_name("SKILL.md.bak").read_text(encoding="utf-8") == "my notes"

    both = _run(["--all", "--workspace", str(tmp_path / "ws")])
    assert {t["scope"] for t in both["targets"]} == {"workspace", "global"}
    assert len(both["targets"]) == 2 * len(SKILL_ROOTS)
