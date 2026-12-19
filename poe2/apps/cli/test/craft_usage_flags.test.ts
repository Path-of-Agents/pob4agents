// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createDefaultCommandRegistry } from "@pob4agents/pob2-cli";
import { captureCli } from "./support/cli.js";

// The flags each parser takes (`odds_cmd.ts`; `emulate_cmd.ts`, its four actions together).
const PARSED_FLAGS: Readonly<Record<"odds" | "emulate", readonly string[]>> = {
  odds: [
    "--base",
    "--catalyst",
    "--clipboard",
    "--exclude",
    "--file",
    "--ilvl",
    "--league",
    "--lever",
    "--omen",
    "--outcomes",
    "--quality",
    "--realm",
    "--text",
    "--want",
  ],
  emulate: [
    "--base",
    "--catalyst",
    "--ilvl",
    "--league",
    "--lever",
    "--omen",
    "--quality",
    "--realm",
    "--seed",
    "--session",
    "--want",
  ],
};

const EMULATE_ACTIONS = ["start", "inspect", "hover", "apply"] as const;

function usageFlags(sub: string): string[] {
  const craft = createDefaultCommandRegistry().get("craft");
  const usage = craft?.subcommands?.find((entry) => entry.name === sub)?.usage ?? "";
  return [...new Set(usage.match(/--[a-z][a-z0-9-]*/g) ?? [])].sort();
}

describe("craft odds and craft emulate usage", () => {
  let tmpRoot = "";
  const env = { POB2_OFFLINE: "1", POB2_NO_CHANGELOG_NOTICE: "1" } as const;

  before(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pob2-craft-usage-")));
  });

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  /** True when some spelling of the command takes `flag`; it may still refuse its value. */
  async function parses(sub: "odds" | "emulate", flag: string): Promise<boolean> {
    const heads = sub === "odds" ? [["odds"]] : EMULATE_ACTIONS.map((action) => [sub, action]);
    for (const head of heads) {
      // `--flag=x`: a string flag takes the value, a boolean one refuses it as such.
      const res = await captureCli(["craft", ...head, `${flag}=x`, "--json"], {
        cwd: tmpRoot,
        runtimeDir: path.join(tmpRoot, "runtime"),
        env,
      });
      if (!res.stdout.includes("Unknown option")) return true;
    }
    return false;
  }

  for (const sub of ["odds", "emulate"] as const) {
    it(`craft ${sub} lists every flag its parser takes, and no other`, async () => {
      assert.deepEqual(usageFlags(sub), [...PARSED_FLAGS[sub]].sort());
      for (const flag of PARSED_FLAGS[sub]) {
        assert.equal(await parses(sub, flag), true, `${flag} is not parsed by craft ${sub}`);
      }
      assert.equal(await parses(sub, "--no-such-flag"), false);
    });
  }
});
