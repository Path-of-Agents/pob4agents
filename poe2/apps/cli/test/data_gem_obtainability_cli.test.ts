// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { UNOBTAINABLE_1_0_LABEL } from "@pob4agents/game-data";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

describe("CLI data gem 1.0 obtainability filtering and --include-unobtainable", () => {
  it("filters unobtainable gems by default in JSON/Markdown and annotates them when --include-unobtainable is set", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-gem-obt-"));
    try {
      const skillsDir = path.join(tmpDir, "PoE2", "Data", "Skills");
      fs.mkdirSync(skillsDir, { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "PoE2", "Data", "Gems.lua"),
        `return {
          ["Metadata/Items/Gems/SkillGemEmpoweredCullSupport"] = {
            name = "Murderous Intent",
            gameId = "Metadata/Items/Gems/SupportGemEmpoweredCull",
            grantedEffectId = "SupportMurderousIntentPlayer",
            gemType = "Support",
            tags = { support = true },
            Tier = 0,
            naturalMaxLevel = 1,
          },
          ["Metadata/Items/Gems/SkillGemBrutusBrainSupport"] = {
            name = "Brutus' Brain",
            gameId = "Metadata/Items/Gems/SupportGemBrutusBrain",
            grantedEffectId = "SupportBrutusBrainPlayer",
            gemType = "Support",
            tags = { support = true, lineage = true },
            Tier = 0,
            naturalMaxLevel = 1,
          },
          ["Metadata/Items/Gems/SkillGemElementalPenetrationSupport"] = {
            name = "Elemental Penetration",
            gameId = "Metadata/Items/Gems/SupportGemElementalPenetration",
            grantedEffectId = "SupportElementalPenetrationPlayer",
            gemType = "Support",
            tags = { support = true },
            Tier = 2,
            naturalMaxLevel = 1,
          },
        }`,
        "utf8",
      );

      const env = {
        POB2_RUNTIME_DIR: tmpDir,
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_LANG: "en",
      };

      // Default Markdown on direct query for removed gem displays filtered unobtainable block
      const murderMd = await captureCli(
        ["data", "gem", "Murderous Intent", "--engine-dir", tmpDir],
        {
          env,
        },
      );
      assert.equal(murderMd.code, 0, murderMd.stderr);
      assert.ok(murderMd.stdout.includes("count=0"));
      assert.ok(murderMd.stdout.includes(UNOBTAINABLE_1_0_LABEL));
      assert.ok(murderMd.stdout.includes("**Murderous Intent**"));
      assert.ok(murderMd.stdout.includes("--include-unobtainable"));

      // Default JSON on Brutus' Brain returns count=0 + filteredUnobtainableCount=1
      const brutusJsonRes = await captureCli(
        ["data", "gem", "Brutus' Brain", "--engine-dir", tmpDir, "--json"],
        { env },
      );
      assert.equal(brutusJsonRes.code, 0, brutusJsonRes.stderr);
      const brutusJson = parseJsonObj(brutusJsonRes.stdout);
      assert.equal(brutusJson.count, 0);
      assert.equal(brutusJson.filteredUnobtainableCount, 1);

      // --include-unobtainable JSON returns annotated item
      const brutusAllJsonRes = await captureCli(
        [
          "data",
          "gem",
          "Brutus' Brain",
          "--engine-dir",
          tmpDir,
          "--include-unobtainable",
          "--json",
        ],
        { env },
      );
      assert.equal(brutusAllJsonRes.code, 0, brutusAllJsonRes.stderr);
      const brutusAllJson = parseJsonObj(brutusAllJsonRes.stdout);
      assert.equal(brutusAllJson.count, 1);
      assert.ok(Array.isArray(brutusAllJson.items));
      const firstItem = brutusAllJson.items[0];
      assert.ok(isRecord(firstItem));
      assert.equal(firstItem.name, "Brutus' Brain");
      assert.equal(firstItem.obtainable, false);
      assert.equal(firstItem.obtainabilityLabel, UNOBTAINABLE_1_0_LABEL);

      // --include-unobtainable Markdown annotates item line with [1.0已移除/不可获取]
      const brutusAllMd = await captureCli(
        ["data", "gem", "Brutus' Brain", "--engine-dir", tmpDir, "--include-unobtainable"],
        { env },
      );
      assert.equal(brutusAllMd.code, 0, brutusAllMd.stderr);
      assert.ok(
        brutusAllMd.stdout.includes(`**Brutus' Brain**`),
        `expected item heading, got:\n${brutusAllMd.stdout}`,
      );
      assert.ok(
        brutusAllMd.stdout.includes(`[Support] ${UNOBTAINABLE_1_0_LABEL}`),
        `expected unobtainable badge on item line, got:\n${brutusAllMd.stdout}`,
      );

      // Live support remains visible in default mode without warnings
      const elePenJsonRes = await captureCli(
        ["data", "gem", "Elemental Penetration", "--engine-dir", tmpDir, "--json"],
        { env },
      );
      assert.equal(elePenJsonRes.code, 0, elePenJsonRes.stderr);
      const elePenJson = parseJsonObj(elePenJsonRes.stdout);
      assert.equal(elePenJson.count, 1);
      assert.equal(elePenJson.filteredUnobtainableCount, undefined);

      // Rejects --include-unobtainable on non-gem data subcommands
      const badFlag = await captureCli(["data", "base", "Ritual", "--include-unobtainable"], {
        env,
      });
      assert.notEqual(badFlag.code, 0);
      assert.ok(
        `${badFlag.stdout}\n${badFlag.stderr}`.includes("--include-unobtainable"),
        `expected clear InvalidArgs error, got: ${badFlag.stdout}\n${badFlag.stderr}`,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
