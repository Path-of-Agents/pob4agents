# SPDX-License-Identifier: GPL-3.0-or-later
"""Self-test for the repo layout gate: every rule fires on a synthetic tree, a clean one passes.

Run through `check_layout.py --self-test`, which passes its own module so exactly one copy of
the gate is exercised, or directly:

    python3 .github/scripts/check_layout_selftest.py
"""

from __future__ import annotations

import sys
from types import ModuleType


def run_self_test(layout: ModuleType) -> int:
    """Run every rule on synthetic trees; `layout` is the check_layout module under test."""
    poe1_pkg, poe2_pkg = layout.PACKAGE["poe1"], layout.PACKAGE["poe2"]
    retired = layout.RETIRED_ORACLE_DIR
    retired_win = retired.replace("/", "\\")
    base = {f"{product}/{rel}": "" for product, required in layout.PRODUCT_FILES.items() for rel in required}
    or_later, only = "# SPDX-License-Identifier: GPL-3.0-or-later\n", "# SPDX-License-Identifier: GPL-3.0-only\n"
    gpl = "GNU GENERAL PUBLIC LICENSE\n"
    base |= {
        f"{product}/{rel}": gpl
        for product, required in layout.PRODUCT_FILES.items()
        for rel in required
        if rel.endswith("LICENSE")
    }
    # Required code files carry their product's SPDX line, as the real ones do.
    base |= {
        f"{product}/{rel}": ("-- " if rel.endswith(".lua") else "# ") + f"SPDX-License-Identifier: {layout.LICENSE_ID[product]}\n"
        for product, required in layout.PRODUCT_FILES.items()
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
    for name in layout.WORKFLOW_OWNER:
        base.setdefault(f".github/workflows/{name}", "")

    def run(contents: dict[str, str], symlinks: tuple[str, ...] = ()) -> list[str]:
        files = [layout.Tracked(p, "120000" if p in symlinks else "100644") for p in contents]
        return layout.check(files, contents.__getitem__)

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
        ("retired-oracle", base | {f"{layout.DELETED_ORACLE_DIR}/oracle/pyproject.toml": ""}, ()),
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


if __name__ == "__main__":
    import check_layout

    sys.exit(run_self_test(check_layout))
