// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray } from "@pob4agents/core";
import {
  queryGameDataWithTotal,
  querySupportsForward,
  querySupportsReverse,
} from "@pob4agents/game-store";
import {
  renderSupportsForwardMarkdown,
  renderSupportsReverseMarkdown,
} from "../src/cli/commands/supports_format.js";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function buildLargeSupportsFixtureEngine(engineDir: string): void {
  const skillsDir = path.join(engineDir, "Data", "Skills");
  fs.mkdirSync(skillsDir, { recursive: true });

  const gemLines: string[] = ["return {"];
  const skillLines: string[] = ["local skills = ..."];

  for (let i = 1; i <= 35; i += 1) {
    const pad = String(i).padStart(2, "0");
    const longSuffix = "Resonance Cascade Amplification Matrix".repeat(3);
    gemLines.push(
      `\t["Metadata/Items/Gems/SkillGemVoltaic${pad}"] = {`,
      `\t\tname = "Voltaic Surge ${pad} ${longSuffix}",`,
      `\t\tgrantedEffectId = "VoltaicSurge${pad}Player",`,
      ...(i === 1
        ? [
            '\t\tadditionalGrantedEffectId1 = "VoltaicSurge01BurstPlayer",',
            '\t\tadditionalGrantedEffectId2 = "VoltaicSurge01NovaPlayer",',
          ]
        : []),
      `\t\ttags = { spell = true, lightning = true, grants_active_skill = true },`,
      `\t\tgemType = "Spell",`,
      `\t\tTier = ${(i % 5) + 1},`,
      "\t},",
    );
    skillLines.push(
      `skills["VoltaicSurge${pad}Player"] = {`,
      `\tname = "Voltaic Surge ${pad} ${longSuffix}",`,
      "\tskillTypes = { [SkillType.Spell] = true, [SkillType.Hit] = true, [SkillType.Lightning] = true, [SkillType.Area] = true, },",
      "}",
    );
  }
  skillLines.push(
    'skills["VoltaicSurge01BurstPlayer"] = {',
    '\tname = "Voltaic Burst",',
    "\thidden = true,",
    "\tskillTypes = { [SkillType.Spell] = true, [SkillType.Area] = true, },",
    "}",
    'skills["VoltaicSurge01NovaPlayer"] = {',
    '\tname = "Voltaic Nova",',
    "\thidden = true,",
    "\tskillTypes = { [SkillType.Spell] = true, [SkillType.Hit] = true, },",
    "}",
  );

  for (let i = 1; i <= 40; i += 1) {
    const pad = String(i).padStart(2, "0");
    const longDesc = "Overcharged Conduit Harmonic Multiplier".repeat(4);
    gemLines.push(
      `\t["Metadata/Items/Gems/SupportGemSurge${pad}"] = {`,
      `\t\tname = "Surge Support ${pad} ${longDesc}",`,
      `\t\tgrantedEffectId = "SupportSurge${pad}Player",`,
      `\t\ttags = { support = true, spell = true },`,
      `\t\tgemType = "Support",`,
      `\t\tgemFamily = "SurgeFamily${pad}",`,
      `\t\tTier = ${(i % 3) + 1},`,
      "\t},",
    );
    skillLines.push(
      `skills["SupportSurge${pad}Player"] = {`,
      `\tname = "Surge Support ${pad} ${longDesc}",`,
      "\tsupport = true,",
      "\trequireSkillTypes = { SkillType.Spell, },",
      "\texcludeSkillTypes = { },",
      "\taddSkillTypes = { },",
      "}",
    );
  }

  gemLines.push("}");
  fs.writeFileSync(path.join(engineDir, "Data", "Gems.lua"), gemLines.join("\n"), "utf8");
  fs.writeFileSync(path.join(skillsDir, "large_fixture.lua"), skillLines.join("\n"), "utf8");
}

describe("CLI default output slimming for data heavy domains and data supports", () => {
  it("slims heavy data domains (tree, gem, unique, rune) with real total counts, preserves --id/--limit/--full, and supports --fields/--max-output-bytes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-data-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      for (const spec of [
        { kind: "tree", query: "Damage", hasNativeTotalMatched: true },
        { kind: "gem", query: "a", hasNativeTotalMatched: false },
        { kind: "unique", query: "a", hasNativeTotalMatched: true },
        { kind: "rune", query: "a", hasNativeTotalMatched: false },
      ] as const) {
        const expectedTotal = queryGameDataWithTotal(spec.kind, spec.query, {
          runtimeDir: tmpDir,
          env,
          limit: 10,
        }).realTotalMatched;
        assert.ok(
          expectedTotal > 20,
          `expected > 20 real matches for data ${spec.kind} ${spec.query}, got ${expectedTotal}`,
        );

        const slimRun = await captureCli(["data", spec.kind, spec.query, "--json"], { env });
        assert.equal(slimRun.code, 0, slimRun.stderr);
        const fullRun = await captureCli(["data", spec.kind, spec.query, "--full", "--json"], {
          env,
        });
        assert.equal(fullRun.code, 0, fullRun.stderr);

        const slimObj = parseJsonObj(slimRun.stdout);
        const fullObj = parseJsonObj(fullRun.stdout);
        const slimItems = isUnknownArray(slimObj.items) ? slimObj.items : [];
        const fullItems = isUnknownArray(fullObj.items) ? fullObj.items : [];

        assert.equal(slimItems.length, 10, `expected 10 slim items for data ${spec.kind}`);
        assert.equal(fullItems.length, 20, `expected 20 full items for data ${spec.kind}`);
        assert.ok(
          Buffer.byteLength(slimRun.stdout, "utf8") < Buffer.byteLength(fullRun.stdout, "utf8"),
          `expected default data ${spec.kind} JSON to be smaller than --full`,
        );

        // Exact real omitted count (never fabricated from a 20-row fetch cap, never counting switchVariants keys).
        assert.equal(slimObj.truncatedCount, expectedTotal - 10);
        assert.equal(Object.hasOwn(fullObj, "truncatedCount"), false);
        assert.equal(Object.hasOwn(slimObj, "totalMatched"), spec.hasNativeTotalMatched);
        assert.equal(Object.hasOwn(fullObj, "totalMatched"), spec.hasNativeTotalMatched);
        assert.ok(Array.isArray(slimObj.warnings));
        assert.deepEqual(slimObj.warnings, fullObj.warnings);

        // Explicit --limit preserves exact full item shape with no truncatedCount injection.
        const explicitLimitRun = await captureCli(
          ["data", spec.kind, spec.query, "--limit", "3", "--json"],
          { env },
        );
        assert.equal(explicitLimitRun.code, 0, explicitLimitRun.stderr);
        const explicitObj = parseJsonObj(explicitLimitRun.stdout);
        assert.equal(Object.hasOwn(explicitObj, "truncatedCount"), false);
        assert.equal(isUnknownArray(explicitObj.items) ? explicitObj.items.length : 0, 3);

        // Default Markdown on gem/rune surfaces exact real total & omitted count while --full/--limit stay clean.
        if (!spec.hasNativeTotalMatched) {
          const mdSlim = await captureCli(["data", spec.kind, spec.query], { env });
          assert.equal(mdSlim.code, 0, mdSlim.stderr);
          assert.ok(mdSlim.stdout.includes(`count=10/${expectedTotal}`), mdSlim.stdout);
          assert.ok(
            mdSlim.stdout.includes(`+${expectedTotal - 10} more match(es) omitted`),
            mdSlim.stdout,
          );
          const mdFull = await captureCli(["data", spec.kind, spec.query, "--full"], { env });
          assert.equal(mdFull.code, 0, mdFull.stderr);
          assert.equal(mdFull.stdout.includes("more match(es) omitted"), false);
          const mdLimit = await captureCli(["data", spec.kind, spec.query, "--limit", "3"], {
            env,
          });
          assert.equal(mdLimit.code, 0, mdLimit.stderr);
          assert.equal(mdLimit.stdout.includes("more match(es) omitted"), false);
        }
      }

      // --full --fields consistency on gem/rune (never fails with POE2-INVALID-FIELD on suggestedFields).
      const gemFullProj = await captureCli(
        ["data", "gem", "a", "--full", "--fields", "count,items", "--json"],
        { env },
      );
      assert.equal(gemFullProj.code, 0, gemFullProj.stderr);
      assert.equal(parseJsonObj(gemFullProj.stdout).count, 20);

      // Tree --id lookup preserves full node shape (including neighbors & no truncatedCount).
      const byIdRun = await captureCli(["data", "tree", "--id", "56910", "--neighbors", "--json"], {
        env,
      });
      assert.equal(byIdRun.code, 0, byIdRun.stderr);
      const byIdObj = parseJsonObj(byIdRun.stdout);
      assert.equal(Object.hasOwn(byIdObj, "truncatedCount"), false);
      const byIdItems = isUnknownArray(byIdObj.items) ? byIdObj.items : [];
      assert.equal(byIdItems.length, 1);
      assert.ok(isRecord(byIdItems[0]) && Array.isArray(byIdItems[0].neighbors));

      // Tree non-id multi-item search folds switchVariants without miscounting them in truncatedCount.
      const pathRealTotal = queryGameDataWithTotal("tree", "Path", {
        runtimeDir: tmpDir,
        env,
        limit: 10,
      }).realTotalMatched;
      const switchSlimRun = await captureCli(["data", "tree", "Path", "--json"], { env });
      assert.equal(switchSlimRun.code, 0, switchSlimRun.stderr);
      const switchFullRun = await captureCli(["data", "tree", "Path", "--full", "--json"], {
        env,
      });
      assert.equal(switchFullRun.code, 0, switchFullRun.stderr);
      const switchSlimParsed = parseJsonObj(switchSlimRun.stdout);
      const switchSlimItems = isUnknownArray(switchSlimParsed.items) ? switchSlimParsed.items : [];
      for (const item of switchSlimItems) {
        if (isRecord(item)) {
          assert.equal(Object.hasOwn(item, "switchVariants"), false);
        }
      }
      assert.equal(switchSlimParsed.truncatedCount, Math.max(0, pathRealTotal - 10));
      assert.ok(
        Buffer.byteLength(switchSlimRun.stdout, "utf8") <
          Buffer.byteLength(switchFullRun.stdout, "utf8"),
      );

      // --fields and --max-output-bytes interop on data single-query.
      const projected = await captureCli(
        ["data", "gem", "a", "--fields", "count,truncatedCount", "--json"],
        { env },
      );
      assert.equal(projected.code, 0, projected.stderr);
      const projObj = parseJsonObj(projected.stdout);
      assert.equal(projObj.count, 10);
      assert.ok(typeof projObj.truncatedCount === "number" && projObj.truncatedCount > 20);
      assert.equal(Object.hasOwn(projObj, "items"), false);

      const overBudget = await captureCli(
        ["data", "gem", "a", "--max-output-bytes", "64", "--json"],
        { env },
      );
      assert.equal(overBudget.code, 1);
      assert.equal(parseJsonObj(overBudget.stdout).code, "POE2-OUTPUT-BUDGET");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("slims large data supports forward & reverse JSON/Markdown, exempts --by --skill targetSkill diagnosis, and restores complete dataset with --full", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-supports-"));
    const engineDir = path.join(tmpDir, "engine");
    buildLargeSupportsFixtureEngine(engineDir);

    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      // 1. Forward JSON: default (20 of 40) vs --full (all 40)
      const fwdSlim = await captureCli(
        ["data", "supports", "Voltaic Surge 01", "--engine-dir", engineDir, "--json"],
        { env },
      );
      assert.equal(fwdSlim.code, 0, fwdSlim.stderr);
      const fwdFull = await captureCli(
        ["data", "supports", "Voltaic Surge 01", "--engine-dir", engineDir, "--full", "--json"],
        { env },
      );
      assert.equal(fwdFull.code, 0, fwdFull.stderr);

      const fwdSlimObj = parseJsonObj(fwdSlim.stdout);
      const fwdFullObj = parseJsonObj(fwdFull.stdout);
      const fwdSlimItems = isUnknownArray(fwdSlimObj.items) ? fwdSlimObj.items : [];
      const fwdFullItems = isUnknownArray(fwdFullObj.items) ? fwdFullObj.items : [];
      assert.equal(fwdSlimItems.length, 20);
      assert.equal(fwdFullItems.length, 40);
      assert.equal(fwdSlimObj.truncatedCount, 20);
      assert.equal(Object.hasOwn(fwdFullObj, "truncatedCount"), false);
      assert.ok(
        Buffer.byteLength(fwdSlim.stdout, "utf8") <
          Buffer.byteLength(fwdFull.stdout, "utf8") * 0.55,
      );
      assert.deepEqual(fwdSlimObj.warnings, fwdFullObj.warnings);

      // Explicit --limit does not inject truncatedCount.
      const fwdExplicit = await captureCli(
        [
          "data",
          "supports",
          "Voltaic Surge 01",
          "--limit",
          "5",
          "--engine-dir",
          engineDir,
          "--json",
        ],
        { env },
      );
      assert.equal(fwdExplicit.code, 0, fwdExplicit.stderr);
      assert.equal(Object.hasOwn(parseJsonObj(fwdExplicit.stdout), "truncatedCount"), false);

      // 2. Forward Markdown: default (20 of 40) vs --full (all 40), plus 14,000-char cap check
      const fwdMdSlim = await captureCli(
        ["data", "supports", "Voltaic Surge 01", "--engine-dir", engineDir],
        { env },
      );
      assert.equal(fwdMdSlim.code, 0, fwdMdSlim.stderr);
      const fwdMdFull = await captureCli(
        ["data", "supports", "Voltaic Surge 01", "--full", "--engine-dir", engineDir],
        { env },
      );
      assert.equal(fwdMdFull.code, 0, fwdMdFull.stderr);
      assert.ok(fwdMdSlim.stdout.length < fwdMdFull.stdout.length);
      assert.ok(fwdMdSlim.stdout.includes("omitted 20 additional support(s)"));
      assert.equal(fwdMdFull.stdout.includes("omitted"), false);

      const rawFwdFull = querySupportsForward("Voltaic Surge 01", {
        engineDir,
        runtimeDir: tmpDir,
        env,
        limit: 40,
      });
      const hugeFwd = {
        ...rawFwdFull,
        totalCount: 120,
        count: 120,
        items: [...rawFwdFull.items, ...rawFwdFull.items, ...rawFwdFull.items],
        warnings: ["Preserve forward warning under MD cap"],
      };
      const cappedFwdMd = renderSupportsForwardMarkdown(hugeFwd, { full: false });
      const uncappedFwdMd = renderSupportsForwardMarkdown(hugeFwd, { full: true });
      assert.ok(cappedFwdMd.length < 15_000, `expected capped MD < 15k, got ${cappedFwdMd.length}`);
      assert.ok(uncappedFwdMd.length > 18_000, "expected uncapped MD > 18k");
      assert.ok(cappedFwdMd.includes("omitted"));
      assert.ok(cappedFwdMd.includes("Preserve forward warning under MD cap"));
      assert.equal(uncappedFwdMd.includes("omitted"), false);

      // 3. --fields & --max-output-bytes interop
      const supProj = await captureCli(
        [
          "data",
          "supports",
          "Voltaic Surge 01",
          "--engine-dir",
          engineDir,
          "--fields",
          "count,totalCount,truncatedCount",
          "--json",
        ],
        { env },
      );
      assert.equal(supProj.code, 0, supProj.stderr);
      const supProjObj = parseJsonObj(supProj.stdout);
      assert.equal(supProjObj.count, 20);
      assert.equal(supProjObj.totalCount, 40);
      assert.equal(supProjObj.truncatedCount, 20);

      const supBudget = await captureCli(
        [
          "data",
          "supports",
          "Voltaic Surge 01",
          "--engine-dir",
          engineDir,
          "--max-output-bytes",
          "100",
          "--json",
        ],
        { env },
      );
      assert.equal(supBudget.code, 1);
      assert.equal(parseJsonObj(supBudget.stdout).code, "POE2-OUTPUT-BUDGET");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("slims large data supports --by reverse JSON/Markdown and exempts --by --skill targetSkill diagnosis", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-supports-rev-"));
    const engineDir = path.join(tmpDir, "engine");
    buildLargeSupportsFixtureEngine(engineDir);

    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      // 1. Reverse JSON: default (20 of 35) vs --full (all 35)
      const revSlim = await captureCli(
        ["data", "supports", "--by", "Surge Support 01", "--engine-dir", engineDir, "--json"],
        { env },
      );
      assert.equal(revSlim.code, 0, revSlim.stderr);
      const revFull = await captureCli(
        [
          "data",
          "supports",
          "--by",
          "Surge Support 01",
          "--engine-dir",
          engineDir,
          "--full",
          "--json",
        ],
        { env },
      );
      assert.equal(revFull.code, 0, revFull.stderr);
      const revSlimObj = parseJsonObj(revSlim.stdout);
      const revFullObj = parseJsonObj(revFull.stdout);
      assert.equal(isUnknownArray(revSlimObj.items) ? revSlimObj.items.length : 0, 20);
      assert.equal(isUnknownArray(revFullObj.items) ? revFullObj.items.length : 0, 35);
      assert.equal(revSlimObj.truncatedCount, 15);
      assert.equal(Object.hasOwn(revFullObj, "truncatedCount"), false);
      assert.ok(
        Buffer.byteLength(revSlim.stdout, "utf8") < Buffer.byteLength(revFull.stdout, "utf8"),
      );
      assert.deepEqual(revSlimObj.warnings, revFullObj.warnings);

      // 2. Reverse single-skill diagnosis (`--by <support> --skill <skill>`): NEVER emits bogus truncatedCount!
      const revSkillRun = await captureCli(
        [
          "data",
          "supports",
          "--by",
          "Surge Support 01",
          "--skill",
          "Voltaic Surge 01",
          "--engine-dir",
          engineDir,
          "--json",
        ],
        { env },
      );
      assert.equal(revSkillRun.code, 0, revSkillRun.stderr);
      const revSkillObj = parseJsonObj(revSkillRun.stdout);
      assert.ok(isRecord(revSkillObj.targetSkill));
      assert.equal(revSkillObj.targetSkill.totalPartCount, 3);
      assert.equal(Object.hasOwn(revSkillObj, "truncatedCount"), false);
      assert.equal(Object.hasOwn(revSkillObj, "suggestedFields"), false);

      // 3. Reverse Markdown: default vs --full, plus 14,000-char cap check
      const revMdSlim = await captureCli(
        ["data", "supports", "--by", "Surge Support 01", "--engine-dir", engineDir],
        { env },
      );
      assert.equal(revMdSlim.code, 0, revMdSlim.stderr);
      const revMdFull = await captureCli(
        ["data", "supports", "--by", "Surge Support 01", "--full", "--engine-dir", engineDir],
        { env },
      );
      assert.equal(revMdFull.code, 0, revMdFull.stderr);
      assert.ok(revMdSlim.stdout.length < revMdFull.stdout.length);
      assert.ok(revMdSlim.stdout.includes("omitted 15 additional skill(s)"));
      assert.equal(revMdFull.stdout.includes("omitted"), false);

      const rawRevFull = querySupportsReverse("Surge Support 01", {
        engineDir,
        runtimeDir: tmpDir,
        env,
        limit: 35,
      });
      const hugeRev = {
        ...rawRevFull,
        totalCount: 105,
        count: 105,
        items: [...rawRevFull.items, ...rawRevFull.items, ...rawRevFull.items],
        warnings: ["Preserve reverse warning under MD cap"],
      };
      const cappedRevMd = renderSupportsReverseMarkdown(hugeRev, { full: false });
      const uncappedRevMd = renderSupportsReverseMarkdown(hugeRev, { full: true });
      assert.ok(cappedRevMd.length < 15_000, `expected capped MD < 15k, got ${cappedRevMd.length}`);
      assert.ok(uncappedRevMd.length > 18_000, "expected uncapped MD > 18k");
      assert.ok(cappedRevMd.includes("omitted"));
      assert.ok(cappedRevMd.includes("Preserve reverse warning under MD cap"));
      assert.equal(uncappedRevMd.includes("omitted"), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
