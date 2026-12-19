# SPDX-License-Identifier: GPL-3.0-or-later
"""Repo layout gate: keeps PoE1 (poe1/) and PoE2 (poe2/) separate products.

Stdlib only, never shipped. Run from anywhere inside the checkout:

    python3 .github/scripts/check_layout.py              # check tracked files
    python3 .github/scripts/check_layout.py --self-test  # prove every rule fires

Rules (each failure line names its rule):
  root-entries     the root holds only ROOT_ENTRIES
  product-files    each product keeps its required files
  symlink          no tracked symlinks (Windows checkouts and packaging break on them)
  retired-oracle   the retired poe2/oracle and poe2/deprecated directories and poe2/oracle references
                   never come back
  cross-product    code and config of one product never name the other's paths or package
  installer        each installer only knows its own product
  workflow-owner   every workflow belongs to one product (or is shared) and names only its paths
  license-copy     every LICENSE copy is byte-identical to the root LICENSE
  spdx             every product code file opens on line 1 (or line 2 after #!) with its SPDX header
  ignored-tracked  no tracked file matches a committed .gitignore rule (case-insensitive; reads git,
                   so --self-test does not cover it)
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path

# Installers and bucket/ stay at the root: installed clients fetch them from fixed raw `main` URLs.
ROOT_ENTRIES = frozenset(
    {
        ".gitattributes",
        ".github",
        ".gitignore",
        "AGENTS.md",
        "CLAUDE.md",
        "CONTRIBUTING.md",
        "LICENSE",
        "README.md",
        "README_EN.md",
        "SECURITY.md",
        "bucket",
        "install.ps1",
        "install.sh",
        "install-poe2.ps1",
        "install-poe2.sh",
        "poe1",
        "poe2",
    }
)

PRODUCT_FILES = {
    "poe1": (
        "README.md",
        "README_EN.md",
        "AGENTS.md",
        "CLAUDE.md",
        "CHANGELOG.md",
        "cli/src/pob_cli/skill/SKILL.md",
        "cli/pyproject.toml",
        "cli/LICENSE",
        "cli/NOTICES.md",
    ),
    "poe2": (
        "README.md",
        "README_EN.md",
        "AGENTS.md",
        "CLAUDE.md",
        "LICENSE",
        "ATTRIBUTION.md",
        "CHANGELOG.md",
        "skill/SKILL.md",
        "package.json",
        "pnpm-lock.yaml",
        "assets/manifest.json",
        "assets/lua/headless_runner.lua",
        "assets/data/mechanics_facts.json",
        "assets/data/mechanics_cookbook.json.gz",
        "assets/data/modsview_weights.json.gz",
        "assets/data/craft_jackpot_whitelist.json",
        "assets/data/CHANGELOG.md",
        "cookbook/README.md",
        "docs/unverified-mechanics.md",
    ),
}
OTHER = {"poe1": "poe2", "poe2": "poe1"}
# The one-way license boundary, visible per file: GPL-3.0-only code never lands in poe1/.
LICENSE_ID = {"poe1": "GPL-3.0-or-later", "poe2": "GPL-3.0-only"}
SPDX_SUFFIXES = frozenset({".py", ".pyi", ".spec", ".sh", ".ps1", ".lua", ".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"})
SPDX_RE = re.compile(r"SPDX-License-Identifier:\s*(\S+)")
# Python package names & retired oracle path, split so this file never trips its own scan.
PACKAGE = {"poe1": "pob" + "_cli", "poe2": "pob2" + "_cli"}
NPM_SCOPE = {"poe2": "@pob4agents/"}
# Release identity that only PoE2 uses; PoE1 installers and workflows never name it.
RELEASE_IDENTITY = {"poe2": (r"pob4agents2\b", r"poe2-v(?:\d|\*)")}
RETIRED_ORACLE_DIR = "poe2/" + "oracle"
RETIRED_ORACLE_RE = re.compile(
    r"#subdirectory=" + "poe2" + r"/oracle\b|(?<![\w-])" + "poe2" + r"[/\\]oracle(?![\w-])"
)
# Where the frozen Python oracle lived until it was deleted.
DELETED_ORACLE_DIR = "poe2/deprecated"
RETIRED_WORKFLOWS = frozenset({"ci-poe2.yml", "engine-poe2-pr.yml", "engine-poe2-release.yml"})
SELF_PATH = ".github/scripts/check_layout.py"

# What may live under .github/; anything else needs a decision about which product owns it.
GITHUB_ENTRIES = frozenset(
    {
        "CODEOWNERS",
        "ISSUE_TEMPLATE",
        "actionlint.yaml",
        "codeql",
        "dependabot.yml",
        "pull_request_template.md",
        "scripts",
        "workflows",
    }
)

INSTALLERS = {
    "install.sh": "poe1",
    "install.ps1": "poe1",
    "install-poe2.sh": "poe2",
    "install-poe2.ps1": "poe2",
}

# Every workflow is owned by one product or shared; a new workflow must be added here.
WORKFLOW_OWNER = {
    "ci.yml": "poe1",
    "engine.yml": "poe1",
    "engine-nightly.yml": "poe1",
    "engine-pr.yml": "poe1",
    "release.yml": "poe1",
    "ci-ts.yml": "poe2",
    "release-poe2.yml": "poe2",
    "codeql.yml": "shared",
    "mirror-gitcode.yml": "shared",
    "repo-layout.yml": "shared",
}

# (path, exact stripped line) pairs that may name the other product, each with its reason.
ALLOWED_LINES = {
    # PoE1's release freshness check lists poe2/ only to ignore PoE2-only commits.
    (".github/workflows/release.yml", '"poe2/",'),
}

TEXT_SUFFIXES = frozenset(
    {
        ".py",
        ".pyi",
        ".ts",
        ".mts",
        ".cts",
        ".js",
        ".mjs",
        ".cjs",
        ".json",
        ".toml",
        ".yml",
        ".yaml",
        ".lua",
        ".spec",
        ".sh",
        ".ps1",
        ".cfg",
        ".ini",
        ".txt",
        ".xml",
    }
)


@dataclass(frozen=True)
class Tracked:
    path: str
    mode: str


def fail(rule: str, path: str, line: int, problem: str, fix: str) -> str:
    return f"FAIL [{rule}] {path}:{line} -- {problem} | Fix: {fix}"


def is_text(path: str) -> bool:
    name = path.rsplit("/", 1)[-1]
    return "." in name and name[name.rindex(".") :] in TEXT_SUFFIXES


def reference_pattern(target: str, top_entries: Iterable[str], identity: bool = False) -> re.Pattern[str]:
    """Matches references into `target`: repo paths, its package names, and optionally its release identity.

    Paths: `poe2/assets`, `./poe2/skill`, `../poe2`, `poe2\\assets`, `$ROOT/poe2/x`, `${{ github.workspace }}/poe2`,
    `poe2/**`, and a bare directory after `working-directory:`, `cd`, `-C`, `--dir` or `--cwd`. A path counts
    only at a path start and only when a real top-level entry or a non-name character follows, so URLs
    (`poe.ninja/poe2/...`), engine data (`Data/poe2/...`) and data-file labels (`poe1/gems.json`) do not match.
    """
    entries = "|".join(sorted((re.escape(e) for e in top_entries), key=len, reverse=True))
    # A backslash counts as a separator only before a real entry: `poe2\.ninja` in a regex is not a path.
    tail = rf"{target}(?:/(?:(?:{entries})(?![\w-])|(?![\w-]))|\\(?:{entries})(?![\w-]))"
    parts = [
        rf"(?<![\w.:/\\-])(?:\.{{1,2}}[/\\])*{tail}",
        rf"(?:\$\{{\{{[^}}]*\}}\}}|\$\{{?[\w:]+\}}?)[/\\]{tail}",
        rf"(?:working-directory:|\bcd|(?<!\S)-C|--dir|--cwd)[\s=]+[\"']?(?:\.{{1,2}}[/\\])*{target}(?![\w/\\-])",
        rf"\b{PACKAGE[target]}\b",
    ]
    if target in NPM_SCOPE:
        parts.append(re.escape(NPM_SCOPE[target]))
    if identity:
        parts += [rf"\b{token}" for token in RELEASE_IDENTITY.get(target, ())]
    return re.compile("|".join(parts))


def scan(path: str, text: str, pattern: re.Pattern[str], rule: str, fix: str) -> list[str]:
    out: list[str] = []
    for no, line in enumerate(text.splitlines(), start=1):
        if (path, line.strip()) in ALLOWED_LINES:
            continue
        match = pattern.search(line)
        if match:
            out.append(fail(rule, path, no, f"names `{match.group(0)}`", fix))
    return out


def check(files: list[Tracked], read: Callable[[str], str]) -> list[str]:
    errors: list[str] = []
    paths = {f.path for f in files}
    top: dict[str, set[str]] = {"poe1": set(), "poe2": set()}
    for p in paths:
        head, _, rest = p.partition("/")
        if head in top and rest:
            top[head].add(rest.split("/", 1)[0])

    for entry in sorted({p.split("/", 1)[0] for p in paths} - ROOT_ENTRIES):
        errors.append(
            fail(
                "root-entries",
                entry,
                1,
                "not an allowed root entry",
                "Put product files under poe1/ or poe2/; a new root entry needs ROOT_ENTRIES.",
            )
        )

    for product, required in PRODUCT_FILES.items():
        for rel in required:
            if f"{product}/{rel}" not in paths:
                errors.append(
                    fail(
                        "product-files",
                        f"{product}/{rel}",
                        1,
                        "required file is missing",
                        f"Restore it, or update PRODUCT_FILES if {product} changed on purpose.",
                    )
                )

    github = {p.split("/", 2)[1] for p in paths if p.startswith(".github/") and p.count("/") >= 1}
    for entry in sorted(github - GITHUB_ENTRIES):
        errors.append(
            fail(
                "root-entries",
                f".github/{entry}",
                1,
                "not an allowed .github entry",
                "Decide which product owns it, then register it in GITHUB_ENTRIES (and WORKFLOW_OWNER-style rules).",
            )
        )

    root_license = read("LICENSE") if "LICENSE" in paths else None
    if root_license is None:
        errors.append(fail("license-copy", "LICENSE", 1, "root LICENSE is missing", "Restore the root LICENSE file."))
    for f in sorted(files, key=lambda t: t.path):
        head = f.path.split("/", 1)[0]
        for retired_dir, hint in (
            (RETIRED_ORACLE_DIR, "Use poe2/assets/{lua,data}."),
            (DELETED_ORACLE_DIR, "Delete it; the oracle's code stays in git history."),
        ):
            if f.path == retired_dir or f.path.startswith(f"{retired_dir}/"):
                errors.append(fail("retired-oracle", f.path, 1, f"{retired_dir}/ is retired", hint))
        if f.path.rsplit("/", 1)[-1] == "LICENSE" and f.path != "LICENSE" and read(f.path) != root_license:
            errors.append(fail("license-copy", f.path, 1, "differs from root LICENSE", "Copy root LICENSE over it."))
        owner = INSTALLERS.get(f.path) or (head if head in LICENSE_ID else None)
        if owner and f.mode != "120000" and Path(f.path).suffix in SPDX_SUFFIXES:
            want = LICENSE_ID[owner]
            lines = read(f.path).splitlines()
            idx = 1 if (lines and lines[0].lstrip("\ufeff").startswith("#!")) else 0
            match = SPDX_RE.search(lines[idx]) if idx < len(lines) else None
            found = match.group(1) if match else None
            if found != want:
                prob = "missing SPDX on line 1 (or 2 after #!)" if found is None else f"declares {found}"
                errors.append(fail("spdx", f.path, idx + 1, prob, f"Put {want} SPDX on line 1 (or 2 after #!)."))

    for f in files:
        if f.mode == "120000":
            errors.append(
                fail("symlink", f.path, 1, "tracked symlink", "Store a real file, or reference the source by path.")
            )

    patterns = {target: reference_pattern(target, top[target]) for target in ("poe1", "poe2")}
    # Installers and workflows also must not name the other product's release identity.
    release_patterns = {target: reference_pattern(target, top[target], identity=True) for target in ("poe1", "poe2")}
    for f in sorted(files, key=lambda t: t.path):
        if f.mode == "120000" or not is_text(f.path):
            continue
        head = f.path.split("/", 1)[0]
        if (
            f.path != SELF_PATH
            and not f.path.endswith("pnpm-lock.yaml")
            and (head in OTHER or f.path in INSTALLERS or f.path.startswith(".github/"))
        ):
            errors += scan(
                f.path,
                read(f.path),
                RETIRED_ORACLE_RE,
                "retired-oracle",
                f"Remove retired {RETIRED_ORACLE_DIR} reference; use poe2/assets/{{lua,data}} or pure SEA archives.",
            )
        if head in OTHER:
            if f.path.endswith("pnpm-lock.yaml"):
                continue
            other = OTHER[head]
            errors += scan(
                f.path,
                read(f.path),
                patterns[other],
                "cross-product",
                f"{head}/ must not use {other}/ code, paths or packages.",
            )
        elif f.path in INSTALLERS:
            other = OTHER[INSTALLERS[f.path]]
            errors += scan(
                f.path,
                read(f.path),
                release_patterns[other],
                "installer",
                f"This installer serves {INSTALLERS[f.path]} only.",
            )
        elif f.path.startswith(".github/workflows/") and f.path.endswith((".yml", ".yaml")):
            name = f.path.rsplit("/", 1)[-1]
            owner = WORKFLOW_OWNER.get(name)
            if owner is None:
                is_retired = name in RETIRED_WORKFLOWS
                errors.append(
                    fail(
                        "workflow-owner",
                        f.path,
                        1,
                        "retired PoE2 Python workflow must not be resurrected" if is_retired else "workflow has no owner",
                        "Delete it; PoE2 uses ci-ts.yml and release-poe2.yml."
                        if is_retired
                        else "Add it to WORKFLOW_OWNER in .github/scripts/check_layout.py.",
                    )
                )
            elif owner in OTHER:
                other = OTHER[owner]
                errors += scan(
                    f.path,
                    read(f.path),
                    release_patterns[other],
                    "workflow-owner",
                    f"A {owner} workflow must not touch {other}/; split the job.",
                )
    return errors


def git_files(root: Path) -> list[Tracked]:
    out = subprocess.run(["git", "ls-files", "-s", "-z"], cwd=root, check=True, capture_output=True).stdout
    files: list[Tracked] = []
    seen: set[str] = set()
    for record in out.decode("utf-8").split("\0"):
        if not record:
            continue
        meta, path = record.split("\t", 1)
        if not os.path.lexists(root / path):
            continue
        files.append(Tracked(path=path, mode=meta.split(" ", 1)[0]))
        seen.add(path)
    extra = subprocess.run(
        ["git", "ls-files", "--others", "--exclude-standard", "-z", "--", "poe1", "poe2", ".github"],
        cwd=root,
        check=True,
        capture_output=True,
    ).stdout
    for path in extra.decode("utf-8").split("\0"):
        if not path or path in seen or not os.path.lexists(root / path):
            continue
        mode = "120000" if os.path.islink(root / path) else "100644"
        files.append(Tracked(path=path, mode=mode))
        seen.add(path)
    return files


def ignored_tracked(root: Path) -> list[str]:
    """Tracked files an ignore rule matches: a new file beside them would be left out of git."""
    # Only the committed .gitignore files, matched case-insensitively as on macOS and Windows,
    # so every platform (and the case-sensitive Linux CI) reports the same files.
    out = subprocess.run(
        ["git", "-c", "core.ignorecase=true", "ls-files", "-ci", "--exclude-per-directory=.gitignore", "-z"],
        cwd=root,
        check=True,
        capture_output=True,
    ).stdout
    return [
        fail(
            "ignored-tracked",
            path,
            1,
            "tracked file matches a .gitignore rule, so new files beside it are silently ignored",
            "rename its folder, or narrow the rule (`git check-ignore -v --no-index <path>` names it)",
        )
        for path in out.decode("utf-8").split("\0")
        if path
    ]


def self_test() -> int:
    poe1_pkg, poe2_pkg = PACKAGE["poe1"], PACKAGE["poe2"]
    retired = RETIRED_ORACLE_DIR
    retired_win = retired.replace("/", "\\")
    base = {f"{product}/{rel}": "" for product, required in PRODUCT_FILES.items() for rel in required}
    or_later, only = "# SPDX-License-Identifier: GPL-3.0-or-later\n", "# SPDX-License-Identifier: GPL-3.0-only\n"
    gpl = "GNU GENERAL PUBLIC LICENSE\n"
    base |= {
        f"{product}/{rel}": gpl
        for product, required in PRODUCT_FILES.items()
        for rel in required
        if rel.endswith("LICENSE")
    }
    # Required code files carry their product's SPDX line, as the real ones do.
    base |= {
        f"{product}/{rel}": ("-- " if rel.endswith(".lua") else "# ") + f"SPDX-License-Identifier: {LICENSE_ID[product]}\n"
        for product, required in PRODUCT_FILES.items()
        for rel in required
        if rel.endswith((".py", ".lua"))
    }
    base |= {
        "LICENSE": gpl,
        "README.md": "",
        "install.sh": "#!/bin/sh\n" + or_later + 'echo "https://poe.ninja/poe2/builds"  # poe2-version\n',
        "install-poe2.sh": "#!/bin/sh\n" + only + 'URL="https://github.com/exilemoulei/pob4agents/releases/download/poe2-v0.1.0/pob4agents2-0.1.0-linux-x64.tar.gz"\n',
        "poe1/cli/src/x.py": or_later
        + 'URL = "https://poe.ninja/poe2/x"  # Data/poe2/gems.json\nRE = r"poe2\\.ninja"\n',
        "poe2/assets/lua/headless_runner.lua": "-- SPDX-License-Identifier: GPL-3.0-only\nlocal src = 'poe1/gems.json'\n",
        "poe2/apps/cli/x.ts": "// SPDX-License-Identifier: GPL-3.0-only\n" + 'import { z } from "@pob4agents/core";\n',
        ".github/workflows/ci.yml": "paths: ['poe1/**']\nworking-directory: poe1/cli\n",
        ".github/workflows/ci-ts.yml": "working-directory: poe2\nrun: pnpm -C poe2 test\n",
        ".github/workflows/release.yml": '  "poe2/",\n',
    }
    for name in WORKFLOW_OWNER:
        base.setdefault(f".github/workflows/{name}", "")

    def run(contents: dict[str, str], symlinks: tuple[str, ...] = ()) -> list[str]:
        files = [Tracked(p, "120000" if p in symlinks else "100644") for p in contents]
        return check(files, contents.__getitem__)

    baseline = run(base)
    if baseline:
        print("SELF-TEST FAILED: clean baseline has errors:\n" + "\n".join(baseline))
        return 1
    removed_poe1 = dict(base)
    del removed_poe1["poe1/cli/NOTICES.md"]
    removed_lua = dict(base)
    del removed_lua["poe2/assets/lua/headless_runner.lua"]
    removed_data = dict(base)
    del removed_data["poe2/assets/data/mechanics_facts.json"]
    cases: list[tuple[str, dict[str, str], tuple[str, ...]]] = [
        ("root-entries", base | {"package.json": "{}"}, ()),
        ("license-copy", base | {"poe2/LICENSE": "MIT License\n"}, ()),
        ("license-copy", base | {"poe1/cli/LICENSE": gpl + "\r\n"}, ()),
        ("spdx", base | {"poe1/cli/src/new.py": "x = 1\n"}, ()),
        ("spdx", base | {"poe1/cli/src/late.py": "# comment\n" + or_later + "x = 1\n"}, ()),
        ("spdx", base | {"poe1/cli/src/copied.py": only + "x = 1\n"}, ()),
        ("spdx", base | {"poe2/packages/core/a.ts": "// SPDX-License-Identifier: GPL-3.0-or-later\n"}, ()),
        ("spdx", base | {"install-poe2.ps1": "# SPDX-License-Identifier: GPL-3.0-or-later\n"}, ()),
        ("product-files", removed_poe1, ()),
        ("product-files", removed_lua, ()),
        ("product-files", removed_data, ()),
        ("symlink", base | {"poe2/skill/link.md": ""}, ("poe2/skill/link.md",)),
        ("retired-oracle", base | {f"{retired}/pyproject.toml": ""}, ()),
        ("retired-oracle", base | {f"{DELETED_ORACLE_DIR}/oracle/pyproject.toml": ""}, ()),
        ("retired-oracle", base | {"install-poe2.sh": only + f"pip install 'git+https://x#subdirectory={retired}'\n"}, ()),
        ("retired-oracle", base | {"install-poe2.ps1": only + f'$u = "#subdirectory={retired}"\n'}, ()),
        ("retired-oracle", base | {".github/workflows/ci-ts.yml": f"run: python {retired}/x.py\n"}, ()),
        ("retired-oracle", base | {".github/dependabot.yml": f"directory: /{retired}\n"}, ()),
        ("retired-oracle", base | {"poe2/apps/cli/x.mjs": "// SPDX-License-Identifier: GPL-3.0-only\n" + f'const d = "{retired}";\n'}, ()),
        ("cross-product", base | {"poe1/cli/src/z.py": or_later + f"import {poe2_pkg}\n"}, ()),
        ("cross-product", base | {"poe1/cli/pob.spec": or_later + "datas = ['../../poe2/skill/SKILL.md']\n"}, ()),
        ("cross-product", base | {"poe2/apps/cli/s.mjs": "// SPDX-License-Identifier: GPL-3.0-only\n" + 'const p = "../poe1/cli/src";\n'}, ()),
        ("cross-product", base | {"poe2/apps/cli/w.ts": "// SPDX-License-Identifier: GPL-3.0-only\n" + f'const p = "{poe1_pkg}";\n'}, ()),
        ("cross-product", base | {"poe1/cli/p.json": '{"dep": "@pob4agents/core"}\n'}, ()),
        ("installer", base | {"install.sh": or_later + "cp poe2/skill/SKILL.md .\n"}, ()),
        ("installer", base | {"install-poe2.sh": only + "#subdirectory=poe1/cli\n"}, ()),
        ("workflow-owner", base | {".github/workflows/new.yml": ""}, ()),
        ("workflow-owner", base | {".github/workflows/ci-poe2.yml": ""}, ()),
        ("workflow-owner", base | {".github/workflows/engine-poe2-pr.yml": ""}, ()),
        ("workflow-owner", base | {".github/workflows/engine-poe2-release.yml": ""}, ()),
        ("workflow-owner", base | {".github/workflows/ci.yml": "run: node poe2/apps/cli/x.js\n"}, ()),
        ("workflow-owner", base | {".github/workflows/ci-ts.yml": "paths: ['poe1/cli/**']\n"}, ()),
        ("workflow-owner", base | {".github/workflows/engine.yml": "paths: ['poe2/**']\n"}, ()),
        ("workflow-owner", base | {".github/workflows/ci.yml": "    working-directory: poe2\n"}, ()),
        ("workflow-owner", base | {".github/workflows/engine.yml": "run: pnpm -C poe2 test\n"}, ()),
        ("workflow-owner", base | {".github/workflows/engine.yml": "x: ${{ github.workspace }}/poe2/skill\n"}, ()),
        ("workflow-owner", base | {".github/workflows/release.yml": "tag: poe2-v1.0.0\n"}, ()),
        ("cross-product", base | {"poe1/cli/packaging/b.sh": or_later + "cp ./poe2/skill/SKILL.md out/\n"}, ()),
        ("cross-product", base | {"poe1/cli/packaging/c.sh": or_later + 'cd "$ROOT/poe2/assets"\n'}, ()),
        ("installer", base | {"install.ps1": or_later + "Copy-Item poe2\\skill\\SKILL.md .\n"}, ()),
        ("installer", base | {"install.sh": or_later + "APP=pob4agents2\n"}, ()),
        ("installer", base | {"install.ps1": or_later + '$src = "$env:ROOT\\poe2\\assets"\n'}, ()),
        ("workflow-owner", base | {".github/workflows/engine.yml": "run: cd ../poe2\n"}, ()),
        ("workflow-owner", base | {".github/workflows/engine.yml": "run: node x.js --cwd=poe2\n"}, ()),
        ("cross-product", base | {"poe1/cli/x.ps1": or_later + "Get-Item ..\\poe2\\assets\n"}, ()),
        ("retired-oracle", base | {"poe1/cli/x.ps1": or_later + f"Get-Item ..\\{retired_win}\n"}, ()),
        ("root-entries", base | {".github/actions/x/action.yml": ""}, ()),
    ]
    failed = 0
    for rule, contents, links in cases:
        errors = run(contents, links)
        if not any(f"[{rule}]" in e and "| Fix:" in e for e in errors):
            print(f"SELF-TEST FAILED: [{rule}] did not fire; got {errors}")
            failed += 1
    if failed:
        return 1
    print(f"SELF-TEST PASSED: {len(cases)} mutations caught, clean baseline passes.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--self-test", action="store_true", help="prove every rule fires on synthetic input")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    root = Path(
        subprocess.run(
            ["git", "rev-parse", "--show-toplevel"], check=True, capture_output=True, text=True
        ).stdout.strip()
    )
    files = git_files(root)

    def read(rel: str) -> str:
        path = root / rel
        return path.read_bytes().decode("utf-8", errors="replace") if path.is_file() else ""

    errors = check(files, read) + ignored_tracked(root)
    for line in errors:
        print(line)
    if errors:
        print(f"LAYOUT GATE FAILED: {len(errors)} problem(s) across {len(files)} tracked files.")
        return 1
    print(f"LAYOUT GATE OK: {len(files)} tracked files, products poe1/ and poe2/ separate.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
