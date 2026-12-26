// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { runCli } from "../src/index.js";

async function runHelpJson(argv: readonly string[]): Promise<{
  readonly code: number;
  readonly bytes: number;
  readonly json: Record<string, unknown>;
}> {
  const out: string[] = [];
  const code = await runCli(
    argv,
    {
      stdout: (s) => out.push(s),
      stderr: () => {},
      readStdin: () => "",
    },
    { env: { POB2_NO_CHANGELOG_NOTICE: "1", POB2_OFFLINE: "1" } },
  );
  const raw = out.join("");
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed));
  return { code, bytes: Buffer.byteLength(raw, "utf8"), json: parsed };
}

describe("pob2 help --json slimming and --full opt-in", () => {
  it("keeps default help --json <= 16 KB while preserving all commands/subcommands and expands under --full", async () => {
    const slim = await runHelpJson(["help", "--json"]);
    assert.equal(slim.code, 0);
    assert.ok(slim.bytes <= 16_000, `Expected default help --json <= 16KB, got ${slim.bytes}B`);
    assert.ok(Array.isArray(slim.json.suggestedFields));
    assert.equal(typeof slim.json.hint, "string");

    const full = await runHelpJson(["help", "--full", "--json"]);
    assert.equal(full.code, 0);
    assert.ok(full.bytes > slim.bytes, `Expected --full (${full.bytes}B) > slim (${slim.bytes}B)`);

    assert.ok(Array.isArray(slim.json.commands));
    assert.ok(Array.isArray(full.json.commands));
    assert.equal(slim.json.commands.length, full.json.commands.length);
  });
});
