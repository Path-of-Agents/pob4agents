// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { checkReleaseKeyCopies } from "../src/rules_release_keys.js";
import { runArchLint } from "../src/runner.js";
import { formatViolation } from "../src/types.js";

const key = (fill: number): string => Buffer.alloc(32, fill).toString("base64");
const A = key(1);
const B = key(2);
const C = key(3);
const SOURCE = "packages/updater/src/net/signature.ts";
const SH = "../install-poe2.sh";
const PS1 = "../install-poe2.ps1";

function sourceText(keys: readonly string[]): string {
  const entries = keys.map((key) => `  "${key}",`);
  return [
    "// SPDX-License-Identifier: GPL-3.0-only",
    "export const RELEASE_PUBLIC_KEYS: readonly string[] = [",
    ...entries,
    "] as const;",
    "",
  ].join("\n");
}

/** Line 3 holds the first key; the self-test below reassigns the array and is not read. */
function shText(keys: readonly string[]): string {
  return [
    "#!/usr/bin/env bash",
    "RELEASE_PUBLIC_KEYS=(",
    ...keys.map((key) => `  ${key}`),
    ")",
    "self_test() {",
    '  RELEASE_PUBLIC_KEYS=("$k1" "$k2")',
    "}",
    "",
  ].join("\n");
}

/** Line 3 holds the first key; CRLF, as a Windows checkout may have it. */
function ps1Text(keys: readonly string[]): string {
  return [
    "# SPDX-License-Identifier: GPL-3.0-only",
    "$ReleasePublicKeys = @(",
    ...keys.map((key, i) => `    "${key}"${i < keys.length - 1 ? "," : ""}`),
    ")",
    "function Test-SelfTest {",
    "    $ReleasePublicKeys = @($pks[0], $pks[1])",
    "}",
    "",
  ].join("\r\n");
}

/** A repository with `poe2/` as the arch-lint root; a `null` text leaves that file out. */
function withRepo(
  texts: {
    readonly source?: string | null;
    readonly sh?: string | null;
    readonly ps1?: string | null;
  },
  fn: (rootDir: string) => void,
): void {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-keys-"));
  const rootDir = path.join(repo, "poe2");
  const files: ReadonlyArray<readonly [string, string | null]> = [
    [SOURCE, texts.source === undefined ? sourceText([A, B]) : texts.source],
    [SH, texts.sh === undefined ? shText([A, B]) : texts.sh],
    [PS1, texts.ps1 === undefined ? ps1Text([A, B]) : texts.ps1],
  ];
  try {
    for (const [rel, text] of files) {
      const full = path.join(rootDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      if (text !== null) {
        fs.writeFileSync(full, text, "utf8");
      }
    }
    fn(rootDir);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

const again = (first: number): string =>
  `The release key list is assigned again at the top level (first at line ${first}), so the keys in use may not be the ones read here.`;
const shape = (decl: string): string =>
  `The release key list is assigned in a shape this rule does not read, not as '${decl}' with one key per line.`;

/** Each finding as `file:line message`, so a test names the exact one it expects. */
function findings(rootDir: string): string[] {
  return checkReleaseKeyCopies(rootDir).map((v) => {
    assert.equal(v.rule, "release-keys");
    assert.ok(v.fix.length > 0);
    return `${v.file}:${v.line} ${v.message}`;
  });
}

describe("arch-lint release-keys rule", () => {
  it("accepts the same keys in the same order, past the installers' self-test reassignments", () => {
    withRepo({}, (rootDir) => assert.deepEqual(findings(rootDir), []));
    const three = [A, B, C];
    withRepo({ source: sourceText(three), sh: shText(three), ps1: ps1Text(three) }, (rootDir) =>
      assert.deepEqual(findings(rootDir), []),
    );
  });

  it("names the installer line of a changed, reordered, extra or missing key", () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ["sh", shText([A, C]), `${SH}:4 Release key 2 is '${C}' here but '${B}' in ${SOURCE}.`],
      ["ps1", ps1Text([C, B]), `${PS1}:3 Release key 1 is '${C}' here but '${A}' in ${SOURCE}.`],
      ["ps1", ps1Text([B, A]), `${PS1}:3 Release key 1 is '${B}' here but '${A}' in ${SOURCE}.`],
      ["sh", shText([A, B, C]), `${SH}:5 Release key 3 is '${C}' here but absent in ${SOURCE}.`],
      ["sh", shText([A]), `${SH}:4 Release key 2 is missing here but '${B}' in ${SOURCE}.`],
    ];
    for (const [which, text, expected] of cases) {
      withRepo(which === "sh" ? { sh: text } : { ps1: text }, (rootDir) =>
        assert.deepEqual(findings(rootDir), [expected]),
      );
    }
  });

  it("fails a list it cannot find or read, in each copy", () => {
    const nowhere = (decl: string) => `The release key list '${decl}' is declared nowhere.`;
    const cases: ReadonlyArray<readonly [Parameters<typeof withRepo>[0], readonly string[]]> = [
      [
        { sh: "#!/usr/bin/env bash\nKEYS=(\n  x\n)\n" },
        [`${SH}:1 ${nowhere("RELEASE_PUBLIC_KEYS=(")}`],
      ],
      [{ ps1: "$Keys = @(\r\n)\r\n" }, [`${PS1}:1 ${nowhere("$ReleasePublicKeys = @(")}`]],
      [
        { source: "export const KEYS = [];\n" },
        [`${SOURCE}:1 ${nowhere("export const RELEASE_PUBLIC_KEYS: readonly string[] = [")}`],
      ],
      [{ sh: null }, [`${SH}:1 File holding a copy of the release keys is missing.`]],
      [
        { source: null },
        [`${SOURCE}:1 File holding the release keys' source of truth is missing.`],
      ],
      [{ sh: `${shText([A, B])}${shText([A, B])}` }, [`${SH}:10 ${again(2)}`]],
      [
        { ps1: ps1Text([A, "not-a-key"]) },
        [`${PS1}:4 Line in the release key list is not one base64 Ed25519 public key.`],
      ],
      [
        { source: sourceText([A, `${B}", // spare`]) },
        [`${SOURCE}:4 Line in the release key list is not one base64 Ed25519 public key.`],
      ],
      [{ ps1: ps1Text([]) }, [`${PS1}:3 The release key list is empty.`]],
      [{ sh: `RELEASE_PUBLIC_KEYS=(\n  ${A}` }, [`${SH}:1 The release key list is never closed.`]],
      [
        { sh: `RELEASE_PUBLIC_KEYS=(\n  ${A}\n\n  ${B}\n)\n` },
        [`${SH}:3 Line in the release key list is not one base64 Ed25519 public key.`],
      ],
    ];
    for (const [texts, expected] of cases) {
      withRepo(texts, (rootDir) => assert.deepEqual(findings(rootDir), expected));
    }
  });

  it("fails any other top-level assignment to the list, which the installer would trust too", () => {
    const sh = shText([A, B]);
    const ps1 = ps1Text([A, B]);
    const cases: ReadonlyArray<readonly [Parameters<typeof withRepo>[0], string]> = [
      // A key added after the list, at the top level (line 9, after the self-test).
      [{ sh: `${sh}RELEASE_PUBLIC_KEYS+=(${C})\n` }, `${SH}:9 ${again(2)}`],
      [{ sh: `${sh}RELEASE_PUBLIC_KEYS[2]=${C}\n` }, `${SH}:9 ${again(2)}`],
      [{ sh: `${sh}declare -a RELEASE_PUBLIC_KEYS+=(${C})\n` }, `${SH}:9 ${again(2)}`],
      [{ ps1: `${ps1}$ReleasePublicKeys += "${C}"\r\n` }, `${PS1}:9 ${again(2)}`],
      [{ ps1: `${ps1}$script:releasepublickeys+="${C}"\r\n` }, `${PS1}:9 ${again(2)}`],
      [{ ps1: `${ps1}$ReleasePublicKeys[1] = "${C}"\r\n` }, `${PS1}:9 ${again(2)}`],
      [{ ps1: `${ps1}\${ReleasePublicKeys} += "${C}"\r\n` }, `${PS1}:9 ${again(2)}`],
      [{ ps1: `${ps1}\${Global:ReleasePublicKeys} += "${C}"\r\n` }, `${PS1}:9 ${again(2)}`],
      [{ ps1: `${ps1}$local:ReleasePublicKeys += "${C}"\r\n` }, `${PS1}:9 ${again(2)}`],
      [{ ps1: `${ps1}$private:ReleasePublicKeys += "${C}"\r\n` }, `${PS1}:9 ${again(2)}`],
      // The one list in another shape, even with the right keys.
      [
        { sh: `#!/usr/bin/env bash\nRELEASE_PUBLIC_KEYS=(${A} ${B})\n` },
        `${SH}:2 ${shape("RELEASE_PUBLIC_KEYS=(")}`,
      ],
      [
        { sh: `readonly RELEASE_PUBLIC_KEYS=(\n  ${A}\n  ${B}\n)\n` },
        `${SH}:1 ${shape("RELEASE_PUBLIC_KEYS=(")}`,
      ],
      [
        { ps1: `$ReleasePublicKeys = @("${A}","${B}")\r\n` },
        `${PS1}:1 ${shape("$ReleasePublicKeys = @(")}`,
      ],
      [
        { ps1: ps1.replace("$ReleasePublicKeys = @(", "[string[]]$ReleasePublicKeys = @(") },
        `${PS1}:2 ${shape("$ReleasePublicKeys = @(")}`,
      ],
      [
        { ps1: ps1.replace("$ReleasePublicKeys = @(", `\${ReleasePublicKeys} = @(`) },
        `${PS1}:2 ${shape("$ReleasePublicKeys = @(")}`,
      ],
      [
        { source: `export const RELEASE_PUBLIC_KEYS = ["${A}", "${B}"];\n` },
        `${SOURCE}:1 ${shape("export const RELEASE_PUBLIC_KEYS: readonly string[] = [")}`,
      ],
    ];
    for (const [texts, expected] of cases) {
      withRepo(texts, (rootDir) => assert.deepEqual(findings(rootDir), [expected]));
    }
  });

  it("points a list declared nowhere, or a missing file, at the rule's paths", () => {
    withRepo({ sh: "#!/usr/bin/env bash\n" }, (rootDir) => {
      const [only, ...rest] = checkReleaseKeyCopies(rootDir);
      assert.deepEqual(rest, []);
      assert.match(
        only?.fix ?? "",
        /update its path in tools\/arch-lint\/src\/rules_release_keys\.ts/,
      );
    });
    withRepo({ ps1: null }, (rootDir) => {
      const [only] = checkReleaseKeyCopies(rootDir);
      assert.match(
        only?.fix ?? "",
        /^Restore it\. If the list moved .*\/rules_release_keys\.ts\.$/,
      );
    });
  });

  it("is silent on a root with none of the three copies", () => {
    withRepo({ source: null, sh: null, ps1: null }, (rootDir) =>
      assert.deepEqual(findings(rootDir), []),
    );
  });

  it("runs as part of arch-lint, with file:line and a fix", () => {
    withRepo({ ps1: ps1Text([B, A]) }, (rootDir) => {
      const lines = runArchLint(rootDir)
        .violations.filter((v) => v.rule === "release-keys")
        .map(formatViolation);
      assert.equal(lines.length, 1, lines.join("\n"));
      assert.match(
        lines[0] ?? "",
        /^FAIL \[release-keys\] \.\.\/install-poe2\.ps1:3 -- .* \| Fix: /,
      );
    });
  });
});
