// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ALL_COMMAND_SPECS } from "../src/cli/commands/command_specs.js";
import { captureCli as captureCliWith } from "./support/cli.js";

const RAW_ERROR_CODE_RE = /POE2-[A-Z0-9-]+/;
const LUA_ERROR_RE = /Lua error/i;

function captureHelp(argv: readonly string[]) {
  return captureCliWith(argv, {
    env: { POB2_NO_CHANGELOG_NOTICE: "1", POB2_OFFLINE: "1" },
  });
}

function assertCleanHelpOutput(label: string, text: string): void {
  const codeMatch = RAW_ERROR_CODE_RE.exec(text);
  assert.equal(
    codeMatch,
    null,
    `${label} emitted raw uppercase error code literal '${codeMatch?.[0] ?? ""}'`,
  );
  const luaMatch = LUA_ERROR_RE.exec(text);
  assert.equal(luaMatch, null, `${label} emitted raw '${luaMatch?.[0] ?? ""}' string`);
}

describe("CLI --help / help outputs emit zero raw POE2-* error codes or Lua error literals", () => {
  it("emits zero raw error-code literals across top-level help, --brief, --json, and --full --json", async () => {
    const cases: readonly (readonly string[])[] = [
      ["--help"],
      ["help"],
      ["help", "--brief"],
      ["help", "--json"],
      ["help", "--full", "--json"],
    ];

    for (const argv of cases) {
      const res = await captureHelp(argv);
      assert.equal(res.code, 0, `${argv.join(" ")} failed: ${res.stderr}`);
      assertCleanHelpOutput(`pob2 ${argv.join(" ")}`, res.stdout);
      assertCleanHelpOutput(`pob2 ${argv.join(" ")} stderr`, res.stderr);
    }

    const helpJson = await captureHelp(["help", "--json"]);
    assert.equal(helpJson.code, 0);
    const bytes = Buffer.byteLength(helpJson.stdout, "utf8");
    assert.ok(bytes <= 16_000, `Expected pob2 help --json <= 16KB, got ${bytes}B`);
  });

  it("emits zero raw error-code literals across every visible command and subcommand --help", async () => {
    const visibleSpecs = ALL_COMMAND_SPECS.filter((s) => s.hidden !== true);
    assert.ok(visibleSpecs.length > 0);

    for (const spec of visibleSpecs) {
      const cmdRes = await captureHelp([spec.name, "--help"]);
      assert.equal(cmdRes.code, 0, `${spec.name} --help failed: ${cmdRes.stderr}`);
      assertCleanHelpOutput(`pob2 ${spec.name} --help`, cmdRes.stdout);

      const helpCmdJson = await captureHelp(["help", spec.name, "--json"]);
      assert.equal(helpCmdJson.code, 0, `help ${spec.name} --json failed: ${helpCmdJson.stderr}`);
      assertCleanHelpOutput(`pob2 help ${spec.name} --json`, helpCmdJson.stdout);

      for (const sub of spec.subcommands ?? []) {
        const subRes = await captureHelp([spec.name, sub.name, "--help"]);
        assert.equal(subRes.code, 0, `${spec.name} ${sub.name} --help failed: ${subRes.stderr}`);
        assertCleanHelpOutput(`pob2 ${spec.name} ${sub.name} --help`, subRes.stdout);
      }
    }

    // Confirm natural-language guidance replaced raw error code tokens on what-if skill and --max-output-bytes
    const whatIfSkill = await captureHelp(["what-if", "skill", "--help"]);
    assert.ok(whatIfSkill.stdout.includes("fails if the edit makes no change"));
    const fullHelp = await captureHelp(["help"]);
    assert.ok(fullHelp.stdout.includes("refuses output that exceeds the limit"));
  });
});
