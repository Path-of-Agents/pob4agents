// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// dist/test/ -> apps/cli/ -> poe2/ -> repository root
const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "..",
);

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, ...relPath.split("/")), "utf8");
}

function firstGroup(text: string, pattern: RegExp, what: string): string {
  const value = pattern.exec(text)?.[1];
  assert.ok(value !== undefined, `${what} not found`);
  return value;
}

// The GitCode mirror lives under its own owner, which is not the GitHub one. When the GitHub
// repository moved, the installers kept building GitCode URLs from the GitHub name and every
// POB2_SOURCE=gitcode install failed with a 404.
describe("GitCode mirror owner", () => {
  const workflow = readRepoFile(".github/workflows/mirror-gitcode.yml");
  const mirrorSlug = `${firstGroup(workflow, /^\s*GITCODE_OWNER:\s*(\S+)\s*$/m, "GITCODE_OWNER")}/${firstGroup(workflow, /^\s*GITCODE_REPO:\s*(\S+)\s*$/m, "GITCODE_REPO")}`;

  // `\r?` because .ps1 and .md have no eol rule and check out with CRLF on Windows.
  const sources: readonly (readonly [string, RegExp | null, RegExp])[] = [
    // file, the constant that must name the mirror, how a GitHub-named GitCode URL would look
    ["install-poe2.sh", /^GITCODE_REPO="([^"]+)"\r?$/m, /\$REPO\b|\$\{REPO\}/],
    // PowerShell variable names are case-insensitive and may carry a scope prefix.
    ["install-poe2.ps1", /^\$GitCodeRepo = "([^"]+)"\r?$/m, /\$(?:script:)?Repo\b|\$\{Repo\}/i],
    [
      "poe2/apps/cli/scripts/release-tools.mjs",
      /^const GITCODE_REPO_SLUG = "([^"]+)";\r?$/m,
      /\$\{REPO_SLUG\}/,
    ],
    ["poe2/packages/updater/src/constants.ts", null, /\$\{/],
    // The documented one-liners for the mirror.
    ["poe2/README.md", null, /\$\{/],
    ["poe2/README_EN.md", null, /\$\{/],
    ["README.md", null, /\$\{/],
    ["README_EN.md", null, /\$\{/],
    ["poe2/skill/references/audit-and-whatif.md", null, /\$\{/],
    ["poe2/docs/ts-contributor-guide.md", null, /\$\{/],
    // The workflow spells the remote out beside the owner it is read from.
    [".github/workflows/mirror-gitcode.yml", null, /\$\{\{/],
  ];

  it("is the one the mirror workflow pushes to, wherever a GitCode URL is built", () => {
    assert.match(mirrorSlug, /^[\w.-]+\/[\w.-]+$/);
    for (const [file, constant, githubNamed] of sources) {
      const text = readRepoFile(file);
      if (constant !== null) {
        assert.equal(firstGroup(text, constant, `${file} GitCode constant`), mirrorSlug, file);
      }
      // `\\?` also takes the escaped dot of a URL written inside a regular expression.
      const gitcodeLines = text.split("\n").filter((line) => /gitcode\\?\.com\//.test(line));
      assert.ok(gitcodeLines.length > 0, `${file} builds no GitCode URL`);
      for (const line of gitcodeLines) {
        assert.equal(githubNamed.test(line), false, `${file}: ${line.trim()}`);
        // The repository name ends at `.git`, or at the first character a name cannot hold
        // (a sentence-final dot included), so a bare homepage link is checked too.
        for (const literal of line.matchAll(
          /gitcode\.com\/([\w.-]+\/[\w.-]+?)(?=\.git\b|\.?(?:[^\w.-]|$))/g,
        )) {
          assert.equal(literal[1], mirrorSlug, `${file}: ${line.trim()}`);
        }
      }
    }
  });
});
