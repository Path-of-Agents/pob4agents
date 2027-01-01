// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray } from "@pob4agents/core";
import { querySupportsForward, querySupportsReverse } from "@pob4agents/game-store";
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
  it("slims heavy data domains (tree, gem, unique, rune) by default, preserves --id/--limit/--full, and supports --fields/--max-output-bytes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-data-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      for (const spec of [
        { kind: "tree", query: "Damage" },
        { kind: "gem", query: "a" },
        { kind: "unique", query: "a" },
        { kind: "rune", query: "a" },
      ] as const) {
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

        assert.equal(typeof slimObj.truncatedCount, "number");
        const slimTrunc = typeof slimObj.truncatedCount === "number" ? slimObj.truncatedCount : -1;
        assert.ok(slimTrunc >= 10, `expected truncatedCount >= 10 for data ${spec.kind}`);
        assert.equal(Object.hasOwn(fullObj, "truncatedCount"), false);
        assert.ok(Array.isArray(slimObj.warnings));
        assert.deepEqual(slimObj.warnings, fullObj.warnings);

        if (spec.kind === "gem" || spec.kind === "rune") {
          assert.equal(slimTrunc, fullItems.length - slimItems.length);
        } else if (spec.kind === "unique") {
          const totalMatched =
            typeof slimObj.totalMatched === "number" ? slimObj.totalMatched : fullItems.length;
          assert.equal(slimTrunc, totalMatched - slimItems.length);
        }

        // Explicit --limit preserves exact full item shape with no truncatedCount injection.
        const explicitLimitRun = await captureCli(
          ["data", spec.kind, spec.query, "--limit", "3", "--json"],
          { env },
        );
        assert.equal(explicitLimitRun.code, 0, explicitLimitRun.stderr);
        const explicitObj = parseJsonObj(explicitLimitRun.stdout);
        assert.equal(Object.hasOwn(explicitObj, "truncatedCount"), false);
        assert.equal(isUnknownArray(explicitObj.items) ? explicitObj.items.length : 0, 3);
      }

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

      // Tree non-id search folds switchVariants when present and restores them with --full.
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
      assert.equal(projObj.truncatedCount, 10);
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

  it("slims large data supports forward & reverse JSON/Markdown by default and restores complete dataset with --full", async () => {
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
        "expected slim data supports forward JSON to be materially smaller than --full",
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

      // Direct renderer check with >14,000 chars proves MAX_SUPPORTS_MD_CHARS cap & --full uncap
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
      assert.ok(uncappedFwdMd.length > 18_000, `expected uncapped MD > 18k`);
      assert.ok(cappedFwdMd.includes("omitted"));
      assert.ok(cappedFwdMd.includes("Preserve forward warning under MD cap"));
      assert.equal(uncappedFwdMd.includes("omitted"), false);

      // 3. Reverse JSON: default (20 of 35) vs --full (all 35)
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

      // 4. Reverse Markdown: default vs --full, plus 14,000-char cap check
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
      assert.ok(uncappedRevMd.length > 18_000, `expected uncapped MD > 18k`);
      assert.ok(cappedRevMd.includes("omitted"));
      assert.ok(cappedRevMd.includes("Preserve reverse warning under MD cap"));
      assert.equal(uncappedRevMd.includes("omitted"), false);

      // 5. --fields & --max-output-bytes interop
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
});
