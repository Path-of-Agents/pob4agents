// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runArchLint } from "../src/runner.js";

function withSkillFixture(content: string, fn: (rootDir: string) => void): void {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-skill-fm-"));
  try {
    const skillDir = path.join(rootDir, "skill");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), content, "utf8");
    fn(rootDir);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}

function buildSkillMd(frontmatterBody: string): string {
  return [
    "---",
    frontmatterBody,
    "---",
    "# PoE2 Skill",
    "> 1. Inline export ban: >4,096 chars forbidden, use --clipboard or @file.",
    "> 2. Set POB2_RUNTIME_DIR=<workspace>/.pob2-runtime on permission errors.",
    "",
  ].join("\n");
}

describe("Rule 8 (skill-budget) YAML frontmatter scalar guard", () => {
  it("rejects unquoted plain scalars with ': ' or trailing ':' and unbalanced single- or multi-line quotes", () => {
    const invalidCases: readonly [string, string][] = [
      ["name: pob-poe2\ndescription: PoE2 (pob2): diagnose and audit.", "unquoted YAML scalar"],
      ["name: pob-poe2\ndescription: trailing colon:", "unquoted YAML scalar"],
      ["name: pob-poe2\ndescription: before comment:   # note", "unquoted YAML scalar"],
      ['name: pob-poe2\ndescription: "unclosed double quote', "unbalanced"],
      ['name: pob-poe2\ndescription: "escaped trailing \\"', "unbalanced"],
      ["name: pob-poe2\ndescription: 'unclosed single quote", "unbalanced"],
      ["name: pob-poe2\ndescription: 'escaped trailing ''", "unbalanced"],
      ['name: pob-poe2\ndescription: "closed" stray', "unbalanced"],
      ['name: pob-poe2\ndescription: "multiline unclosed:\n  still open \\"', "unbalanced"],
      ["name: pob-poe2\ndescription: 'multiline unclosed:\n  still open ''", "unbalanced"],
    ];

    for (const [fm, expected] of invalidCases) {
      withSkillFixture(buildSkillMd(fm), (rootDir) => {
        const hits = runArchLint(rootDir).violations.filter((v) => v.rule === "skill-budget");
        assert.ok(
          hits.some((v) => v.message.includes(expected)),
          `expected '${expected}' for ${fm}: ${JSON.stringify(hits)}`,
        );
      });
    }
  });

  it("allows valid single-line and multi-line quoted scalars, block scalars, flow collections, anchors, and comments", () => {
    const validCases: readonly string[] = [
      'name: pob-poe2\ndescription: "PoE2 (\\"pob2\\"): diagnose" # comment',
      "name: pob-poe2\ndescription: 'PoE2 ''pob2'': diagnose' # comment",
      'name: pob-poe2\ndescription: "PoE2 1.0 (\\"pob2\\"):\n  diagnose and audit" # trailing comment',
      "name: pob-poe2\ndescription: 'PoE2 ''1.0'':\n  diagnose and audit' # trailing comment",
      "name: pob-poe2 # note: ok\ndescription: |\n  PoE2: indented block scalar\n# comment",
      "name: pob-poe2\ndescription: >\n  folded: line\ntags: [a, b]\nmeta: {k: v}\nanchor: &a val\nalias: *a\ntyped: !str val\nempty:",
    ];

    for (const fm of validCases) {
      withSkillFixture(buildSkillMd(fm), (rootDir) => {
        const report = runArchLint(rootDir);
        assert.equal(report.ok, true, `${fm} -> ${JSON.stringify(report.violations, null, 2)}`);
      });
    }
  });
});
