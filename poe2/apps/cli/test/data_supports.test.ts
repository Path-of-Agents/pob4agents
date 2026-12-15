// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { captureCli } from "./support/cli.js";

const CLI_FIXTURE_GEMS_LUA = [
  "return {",
  '\t["Metadata/Items/Gems/SkillGemAncestralCry"] = {',
  '\t\tname = "Ancestral Cry",',
  '\t\tgameId = "Metadata/Items/Gem/SkillGemAncestralCry",',
  '\t\tgrantedEffectId = "AncestralCryPlayer",',
  '\t\tadditionalGrantedEffectId1 = "AncestralCryShockwavePlayer",',
  '\t\tadditionalGrantedEffectId2 = "AncestralCryProjectilePlayer",',
  "\t\ttags = { warcry = true, grants_active_skill = true },",
  '\t\tgemType = "Warcry",',
  "\t\tTier = 13,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemDiallasDesireSupport"] = {',
  '\t\tname = "Dialla\'s Desire",',
  '\t\tgameId = "Metadata/Items/Gem/SupportGemDiallasDesire",',
  '\t\tgrantedEffectId = "SupportDiallasDesirePlayer",',
  "\t\ttags = { support = true, lineage = true },",
  '\t\tgemType = "Support",',
  '\t\tgemFamily = "Dialla\'s Desire",',
  "\t\tTier = 0,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemEchoingCrySupport"] = {',
  '\t\tname = "Echoing Cry",',
  '\t\tgameId = "Metadata/Items/Gems/SupportGemEchoingCry",',
  '\t\tgrantedEffectId = "SupportEchoingCryPlayer",',
  "\t\ttags = { support = true, warcry = true },",
  '\t\tgemType = "Support",',
  '\t\tgemFamily = "Echoing Cry",',
  "\t\tTier = 4,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemRagingCrySupport"] = {',
  '\t\tname = "Raging Cry",',
  '\t\tgrantedEffectId = "SupportRagingCryPlayer",',
  "\t\ttags = { support = true, warcry = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 2,",
  "\t},",
  '\t["Metadata/Items/Gems/SkillGemDecaySupport"] = {',
  '\t\tname = "Decay",',
  '\t\tgrantedEffectId = "SupportDecayPlayer",',
  "\t\ttags = { support = true },",
  '\t\tgemType = "Support",',
  "\t\tTier = 3,",
  "\t},",
  "}",
].join("\n");

const CLI_FIXTURE_SKILLS_LUA = [
  "local skills = ...",
  'skills["AncestralCryPlayer"] = {',
  '\tname = "Ancestral Cry",',
  "\tskillTypes = { [SkillType.Warcry] = true, [SkillType.Area] = true, [SkillType.HasUsageCondition] = true, },",
  "}",
  'skills["AncestralCryShockwavePlayer"] = {',
  '\tname = "Volcanic Steps",',
  "\thidden = true,",
  "\tskillTypes = { [SkillType.Area] = true, [SkillType.Attack] = true, [SkillType.Hit] = true, },",
  "}",
  'skills["AncestralCryProjectilePlayer"] = {',
  '\tname = "Volcanic Eruption",',
  "\thidden = true,",
  "\tskillTypes = { [SkillType.Area] = true, [SkillType.Projectile] = true, [SkillType.Hit] = true, },",
  "}",
  'skills["SupportDiallasDesirePlayer"] = {',
  '\tname = "Dialla\'s Desire",',
  "\tsupport = true,",
  "\tisLineage = true,",
  "\trequireSkillTypes = { },",
  "\texcludeSkillTypes = { },",
  "\taddSkillTypes = { },",
  "}",
  'skills["SupportEchoingCryPlayer"] = {',
  '\tname = "Echoing Cry",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Warcry, },",
  "\taddSkillTypes = { SkillType.HasUsageCondition, SkillType.SupportedByEchoingCry, },",
  "\texcludeSkillTypes = { SkillType.HasUsageCondition, SkillType.SupportedByEchoingCry, SkillType.NOT, SkillType.AND, },",
  "}",
  'skills["SupportRagingCryPlayer"] = {',
  '\tname = "Raging Cry",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Warcry, },",
  "\texcludeSkillTypes = { },",
  "\taddSkillTypes = { },",
  "}",
  'skills["SupportDecayPlayer"] = {',
  '\tname = "Decay",',
  "\tsupport = true,",
  "\trequireSkillTypes = { SkillType.Hit, },",
  "\texcludeSkillTypes = { },",
  "\taddSkillTypes = { },",
  "}",
].join("\n");

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

describe("CLI pob2 data supports (forward, reverse, validation)", () => {
  it("runs forward & reverse offline queries and rejects mutually exclusive / invalid flags with POE2-INVALID-ARGS", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-data-supports-"));
    const engineDir = path.join(tmpDir, "engine");
    const skillsDir = path.join(engineDir, "Data", "Skills");
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.writeFileSync(path.join(engineDir, "Data", "Gems.lua"), CLI_FIXTURE_GEMS_LUA, "utf8");
    fs.writeFileSync(path.join(skillsDir, "fixture.lua"), CLI_FIXTURE_SKILLS_LUA, "utf8");

    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      // Forward JSON
      const fwd = await captureCli(
        ["data", "supports", "Ancestral Cry", "--engine-dir", engineDir, "--json"],
        { env },
      );
      assert.equal(fwd.code, 0, fwd.stderr);
      const fwdObj = parseJsonObj(fwd.stdout);
      assert.equal(fwdObj.ok, true);
      assert.equal(fwdObj.mode, "forward");
      assert.equal(fwdObj.allPartsCount, 1);

      // Forward Markdown
      const fwdMd = await captureCli(
        [
          "data",
          "supports",
          "先祖战吼",
          "--only-part",
          "1",
          "--realm",
          "cn",
          "--engine-dir",
          engineDir,
        ],
        { env },
      );
      assert.equal(fwdMd.code, 0, fwdMd.stderr);
      assert.ok(fwdMd.stdout.includes("先祖战吼"));
      assert.ok(fwdMd.stdout.includes("Raging Cry"));
      assert.ok(!fwdMd.stdout.includes("Dialla's Desire"));

      // Reverse --by with --skill
      const rev = await captureCli(
        [
          "data",
          "supports",
          "--by",
          "Echoing Cry",
          "--skill",
          "Ancestral Cry",
          "--engine-dir",
          engineDir,
          "--json",
        ],
        { env },
      );
      assert.equal(rev.code, 0, rev.stderr);
      const revObj = parseJsonObj(rev.stdout);
      assert.equal(revObj.mode, "reverse");
      assert.ok(isRecord(revObj.targetSkill));
      assert.equal(revObj.targetSkill.overallSupported, false);

      // Mutual exclusion: --lineage + --no-lineage
      const badLineage = await captureCli(
        [
          "data",
          "supports",
          "Ancestral Cry",
          "--lineage",
          "--no-lineage",
          "--engine-dir",
          engineDir,
          "--json",
        ],
        { env },
      );
      assert.equal(badLineage.code, 1);
      assert.equal(parseJsonObj(badLineage.stdout).code, "POE2-INVALID-ARGS");

      // Mutual exclusion: --only-part + --all-parts
      const badPart = await captureCli(
        [
          "data",
          "supports",
          "Ancestral Cry",
          "--only-part",
          "1",
          "--all-parts",
          "--engine-dir",
          engineDir,
          "--json",
        ],
        { env },
      );
      assert.equal(badPart.code, 1);
      assert.equal(parseJsonObj(badPart.stdout).code, "POE2-INVALID-ARGS");

      // Missing skill and missing --by
      const missingArgs = await captureCli(
        ["data", "supports", "--engine-dir", engineDir, "--json"],
        { env },
      );
      assert.equal(missingArgs.code, 1);
      assert.equal(parseJsonObj(missingArgs.stdout).code, "POE2-INVALID-ARGS");

      // Forward-only flags rejected with --by
      const mixedReverse = await captureCli(
        [
          "data",
          "supports",
          "--by",
          "Echoing Cry",
          "--all-parts",
          "--engine-dir",
          engineDir,
          "--json",
        ],
        { env },
      );
      assert.equal(mixedReverse.code, 1);
      assert.equal(parseJsonObj(mixedReverse.stdout).code, "POE2-INVALID-ARGS");

      // Ambiguous tied --part selector ("Volcanic" matches both Volcanic Steps & Volcanic Eruption)
      const ambigPart = await captureCli(
        [
          "data",
          "supports",
          "Ancestral Cry",
          "--part",
          "Volcanic",
          "--engine-dir",
          engineDir,
          "--json",
        ],
        { env },
      );
      assert.equal(ambigPart.code, 1);
      const ambigObj = parseJsonObj(ambigPart.stdout);
      assert.equal(ambigObj.code, "POE2-INVALID-ARGS");
      assert.ok(String(ambigObj.error).includes("Ambiguous"));

      // Blank string filter flags rejected with POE2-INVALID-ARGS
      for (const badArgv of [
        ["data", "supports", "Ancestral Cry", "--part", "", "--engine-dir", engineDir, "--json"],
        [
          "data",
          "supports",
          "Ancestral Cry",
          "--only-part",
          "   ",
          "--engine-dir",
          engineDir,
          "--json",
        ],
        ["data", "supports", "Ancestral Cry", "--family", "", "--engine-dir", engineDir, "--json"],
        [
          "data",
          "supports",
          "Ancestral Cry",
          "--require-type",
          "",
          "--engine-dir",
          engineDir,
          "--json",
        ],
        [
          "data",
          "supports",
          "--by",
          "Echoing Cry",
          "--skill",
          "",
          "--engine-dir",
          engineDir,
          "--json",
        ],
      ]) {
        const res = await captureCli(badArgv, { env });
        assert.equal(res.code, 1, `Expected exit 1 for ${badArgv.join(" ")}`);
        assert.equal(parseJsonObj(res.stdout).code, "POE2-INVALID-ARGS");
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
