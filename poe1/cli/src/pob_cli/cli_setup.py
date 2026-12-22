# SPDX-License-Identifier: GPL-3.0-or-later
"""`pob setup`: deploy the PoE1 agent skill bundled with this `pob` where agent harnesses look for skills."""

from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Any

import click

from .cli_common import _emit_json, _emit_text, _output_options

# Each harness reads `<root>/skills/<dir>/SKILL.md`, in the workspace or in the home directory. The
# directory stays `pob`, where earlier READMEs had users copy the skill, so a setup run replaces that
# copy instead of leaving a second skill with the same `name:` beside it.
SKILL_ROOTS = (".claude", ".agents", ".dsh")
SKILL_NAME = "pob"


def bundled_skill_dir() -> Path:
    """The skill shipped inside this install (source tree, wheel or frozen build)."""
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        return Path(meipass) / "pob_cli" / "skill"
    return Path(__file__).resolve().parent / "skill"


def skill_files(src: Path) -> dict[str, bytes]:
    """Every Markdown file of the skill, keyed by its POSIX path relative to `src`."""
    files = {p.relative_to(src).as_posix(): p.read_bytes() for p in sorted(src.rglob("*.md")) if p.is_file()}
    if "SKILL.md" not in files:
        raise click.ClickException(f"This pob install has no bundled skill ({src / 'SKILL.md'} is missing).")
    problem = unparseable_frontmatter(files["SKILL.md"])
    if problem is not None:
        raise click.ClickException(
            f"This pob install ships a skill whose YAML frontmatter cannot be parsed ({problem}). "
            "A host that loads the skill would drop it silently."
        )
    return files


_FRONTMATTER_KEY_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_.-]*)\s*:\s*(.*)$")


def unparseable_frontmatter(raw: bytes) -> str | None:
    """Why the SKILL.md frontmatter cannot be parsed as YAML, or None when it parses.

    A plain (unquoted) block-mapping scalar must not contain ": " — YAML reads
    that colon as a nested mapping key and rejects the whole document. A host
    that parses the frontmatter before registering the skill drops the file on a
    parse error, so a skill that cannot be parsed simply disappears from the
    agent's catalog. The check is linear and does not try to be a YAML parser:
    it only rejects the shapes that YAML itself rejects.
    """
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return "the file is not valid UTF-8"
    lines = text.replace("\r\n", "\n").split("\n")
    if not lines or lines[0].strip() != "---":
        return "the file has no YAML frontmatter"
    end = next((i for i, line in enumerate(lines[1:], start=1) if line.strip() == "---"), -1)
    if end < 0:
        return "the frontmatter is not terminated"
    for index, line in enumerate(lines[1:end], start=2):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        match = _FRONTMATTER_KEY_RE.match(stripped)
        if match is None:
            continue
        key = match.group(1)
        value = match.group(2).strip()
        if not value:
            continue
        head = value[0]
        if head in ('"', "'"):
            if len(value) < 2 or not value.endswith(head):
                return f"'{key}' has an unbalanced {head} quote"
            continue
        if head in "[{|>&*!":
            continue
        plain = value.split(" #")[0]
        if ": " in plain or plain.endswith(":"):
            return f"'{key}' is an unquoted scalar containing ': '"
    return None


def deploy_skill(
    files: dict[str, bytes], *, workspace: Path | None, home: Path | None
) -> list[dict[str, Any]]:
    """Write the skill to every target; an existing file that differs is kept as `<file>.bak` first."""
    targets: list[dict[str, Any]] = []
    for scope, base in (("workspace", workspace), ("global", home)):
        if base is None:
            continue
        for root in SKILL_ROOTS:
            dest_dir = base / root / "skills" / SKILL_NAME
            backups: list[str] = []
            for rel, content in files.items():
                dest = dest_dir / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                if dest.is_file() and dest.read_bytes() != content:
                    backup = dest.with_name(dest.name + ".bak")
                    backup.write_bytes(dest.read_bytes())
                    backups.append(str(backup))
                dest.write_bytes(content)
            targets.append({"scope": scope, "dir": str(dest_dir), "backedUpFiles": backups})
    return targets


@click.command("setup")
@click.option("--global", "global_", is_flag=True, help="Deploy to the home directory instead of the workspace.")
@click.option("--all", "all_", is_flag=True, help="Deploy to both the workspace and the home directory.")
@click.option(
    "--workspace",
    "workspace_dir",
    type=click.Path(file_okay=False),
    default=None,
    help="Workspace directory (default: the current directory).",
)
@click.option("--json", "as_json", is_flag=True, help="Output raw JSON.")
@_output_options
def cmd_setup(
    global_: bool,
    all_: bool,
    workspace_dir: str | None,
    as_json: bool,
    compact: bool,
    out_path: str | None,
) -> None:
    """Deploy the bundled PoE1 skill to `.claude`, `.agents` and `.dsh` `skills/pob`."""
    src = bundled_skill_dir()
    files = skill_files(src)
    workspace = None if global_ and not all_ else Path(workspace_dir or Path.cwd()).resolve()
    home = Path.home().resolve() if global_ or all_ else None
    try:
        targets = deploy_skill(files, workspace=workspace, home=home)
    except OSError as exc:
        raise click.ClickException(f"Could not write the skill: {exc}") from exc
    payload = {"ok": True, "files": list(files), "targets": targets}
    if as_json:
        _emit_json(payload, compact=compact, out_path=out_path)
        return
    lines = [f"Deployed the pob skill ({len(files)} files) to:"]
    lines += [f"- [{t['scope']}] {t['dir']}" for t in targets]
    backups = [b for t in targets for b in t["backedUpFiles"]]
    if backups:
        lines.append(f"Kept your edited copies as: {', '.join(backups)}")
    lines.append("Open a new agent session so it loads the skill.")
    _emit_text("\n".join(lines), out_path=out_path)
