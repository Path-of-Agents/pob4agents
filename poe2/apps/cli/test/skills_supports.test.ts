// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { type DaemonRpcAction, safeParseDaemonRpcParams } from "@pob4agents/schema";
import { formatSkillsSupportsMarkdown } from "../src/cli/commands/builds/skills_supports.js";
import { registerSkillsSupportsHandler } from "../src/daemon/handlers/skills_supports.js";
import type { DaemonRpcHost } from "../src/daemon/types.js";
import { captureCli } from "./support/cli.js";

type Handler = (params: Readonly<Record<string, unknown>>) => Promise<Record<string, unknown>>;

const LIVE_WARRIOR_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Warrior" ascendClassName="Titan" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="6" ascendClassId="1" nodes=""/></Tree>',
  '  <Skills activeSkillSet="1"><SkillSet id="1">',
  '    <Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" includeInFullDPS="false">',
  '      <Gem gemId="Metadata/Items/Gems/SkillGemLeapSlam" skillId="LeapSlamPlayer" nameSpec="Leap Slam" level="20" quality="0" enabled="true" count="1"/>',
  '      <Gem gemId="Metadata/Items/Gems/SkillGemBrutalitySupport" skillId="SupportBrutalityPlayer" nameSpec="Brutality I" level="1" quality="0" enabled="true" count="1"/>',
  "    </Skill>",
  '    <Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" includeInFullDPS="false">',
  '      <Gem gemId="Metadata/Items/Gems/SkillGemRollingSlam" skillId="RollingSlamPlayer" nameSpec="Rolling Slam" level="20" quality="0" enabled="true" count="1">',
  '        <StatSetIndex grantedEffect="RollingSlamPlayer" index="2"/>',
  '        <StatSetCalcsIndex grantedEffect="RollingSlamPlayer" index="2"/>',
  "      </Gem>",
  "    </Skill>",
  '    <Skill enabled="false" mainActiveSkill="1" mainActiveSkillCalcs="1" includeInFullDPS="false">',
  '      <Gem gemId="Metadata/Items/Gems/SkillGemEarthshatter" skillId="EarthshatterPlayer" nameSpec="Earthshatter" level="20" quality="0" enabled="true" count="1"/>',
  "    </Skill>",
  "  </SkillSet></Skills>",
  '  <Items activeItemSet="1">',
  '    <Item id="1">Rarity: RARE\nTitan Hammer\nLeaden Greathammer\nAdds 120 to 220 Physical Damage\n120% increased Physical Damage\n20% increased Attack Speed</Item>',
  '    <ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet>',
  "  </Items>",
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

function fakeHost(): {
  handlers: Map<DaemonRpcAction, Handler>;
  host: Pick<DaemonRpcHost, "registerRpcHandler">;
} {
  const handlers = new Map<DaemonRpcAction, Handler>();
  return {
    handlers,
    host: {
      registerRpcHandler: (action, handler) => {
        handlers.set(action, async (rawParams) => {
          const checked = safeParseDaemonRpcParams(action, rawParams);
          if (!checked.success) {
            throw new AppError(
              "POE2-INVALID-ARGS",
              "InvalidArgs",
              checked.error.issues[0]?.message ?? "invalid",
            );
          }
          return await handler(checked.data);
        });
      },
    },
  };
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function resolveLiveEngineDir(): string {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  const candidates = [
    process.env.POB2_ENGINE_DIR,
    process.env.POB2_ROOT,
    localAppData ? path.join(localAppData, "pob4agents2", "engine") : undefined,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("skills supports daemon handler, CLI validation, and backward compatibility", () => {
  it("registers skills_supports behind runGated, forwards red_text_ack, and rejects invalid/blank args before touching worker", async () => {
    const { handlers, host } = fakeHost();
    const seenAcks: Array<string | undefined> = [];
    let workerCalls = 0;

    registerSkillsSupportsHandler(host, async (_target, gateOpts, run) => {
      seenAcks.push(gateOpts.ack);
      workerCalls += 1;
      return { gated: true, hasRunner: typeof run === "function" };
    });

    assert.deepEqual([...handlers.keys()], ["skills_supports"]);
    const handler = handlers.get("skills_supports");
    assert.ok(handler);

    // Invalid / mutually exclusive / blank params fail before invoking runGated
    for (const badParams of [
      { lineage: true, no_lineage: true },
      { only_part: "1", all_parts: true },
      { rank: "speed" },
      { realm: "jp" },
      { part: "   " },
      { family: "" },
    ]) {
      await assert.rejects(
        handler(badParams),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
    }
    assert.equal(workerCalls, 0);

    const out = await handler({ target: "main", red_text_ack: "gate-580", rank: "ehp" });
    assert.deepEqual(seenAcks, ["gate-580"]);
    assert.deepEqual(out, { gated: true, hasRunner: true });
    assert.equal(workerCalls, 1);
  });

  it("rejects invalid/mutually-exclusive/blank CLI flags with POE2-INVALID-ARGS and keeps bare `pob2 skills` intact", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-skills-supports-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      for (const badArgv of [
        ["skills", "supports", "--lineage", "--no-lineage", "--json"],
        ["skills", "supports", "--only-part", "1", "--all-parts", "--json"],
        ["skills", "supports", "--rank", "speed", "--json"],
        ["skills", "supports", "--group", "0", "--json"],
        ["skills", "supports", "--replace", "0", "--json"],
        ["skills", "supports", "--top", "0", "--json"],
        ["skills", "supports", "--part", "", "--json"],
        ["skills", "supports", "--family", "  ", "--json"],
      ]) {
        const res = await captureCli(badArgv, { env });
        assert.equal(res.code, 1, `Expected exit 1 for ${badArgv.join(" ")}`);
        assert.equal(parseJsonObj(res.stdout).code, "POE2-INVALID-ARGS");
      }

      // `pob2 help skills` lists `supports` and `pob2 help skills supports` matches `--max-candidates 150`
      const helpRes = await captureCli(["help", "skills"], { env });
      assert.equal(helpRes.code, 0, helpRes.stderr);
      assert.ok(helpRes.stdout.includes("supports"));

      const subHelpRes = await captureCli(["help", "skills", "supports"], { env });
      assert.equal(subHelpRes.code, 0, subHelpRes.stderr);
      assert.ok(subHelpRes.stdout.includes("--max-candidates 150"));
      assert.equal(subHelpRes.stdout.includes("--max-candidates 40"), false);

      // Bare `pob2 skills` rejects `supports`-only flags (proves bare `skills` parser is untouched)
      const bareReject = await captureCli(["skills", "--rank", "dps", "--json"], { env });
      assert.equal(bareReject.code, 1);
      assert.equal(parseJsonObj(bareReject.stdout).code, "POE2-INVALID-ARGS");

      // Zero-EHP & truncation Markdown notices render prominently without misleading EHP gains
      const md = formatSkillsSupportsMarkdown({
        groupIndex: 1,
        rank: "ehp",
        verified: true,
        skill: { name: "Leap Slam", zhCn: "跃击" },
        baseline: {
          dpsKey: "CombinedDPS",
          dps: 1800,
          ehp: 900,
          spiritUnreserved: 100,
          manaCost: 50,
        },
        totalOfflineCandidates: 226,
        eligibleCandidates: 226,
        totalEligibleCandidateCount: 226,
        evaluatedCount: 150,
        evaluatedCandidateCount: 150,
        truncated: true,
        truncatedCandidates: 76,
        metricHasPositiveDelta: false,
        allZeroTargetMetric: true,
        elapsedMs: 4200,
        ranked: [
          {
            rank: 1,
            name: "Heavy Swing",
            zhCn: "重击",
            tier: 2,
            isLineage: false,
            dpsDelta: 785.3,
            dpsPct: 42.8,
            ehpDelta: 0,
            ehpPct: 0,
            spiritUnreservedAfter: 100,
            spiritDelta: 0,
            manaCostDelta: 0,
            spiritOverflow: false,
            effective: true,
          },
        ],
      });
      assert.ok(md.includes("rank=ehp (no EHP gain)"));
      assert.ok(md.includes("> Note: Evaluated 150 of 226 eligible supports"));
      assert.ok(md.includes("--max-candidates 226"));
      assert.ok(md.includes("> Notice: No evaluated support improved EHP (all EHP deltas are 0)"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs live PoB2 CoW support ranking (--rank dps & --rank ehp) with verified=true and zero post-restore drift", {
    timeout: 120_000,
  }, async (t) => {
    const engineDir = resolveLiveEngineDir();
    if (engineDir.length === 0) {
      t.skip("No local PoB2 engine found; skipping live CoW support ranking test.");
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-skills-supports-"));
    const assets = locatePoe2Assets({});
    const daemon = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir,
      assetsDir: assets.assetsRoot,
      luaDir: assets.luaDir,
      dataDir: assets.dataDir,
      offline: true,
      idleTimeoutSec: 300,
    });

    try {
      const env = {
        POB2_RUNTIME_DIR: tmpDir,
        POB2_ENGINE_DIR: engineDir,
        POB2_ASSETS_DIR: assets.assetsRoot,
        ...(process.env.POB2_LUAJIT ? { POB2_LUAJIT: process.env.POB2_LUAJIT } : {}),
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const buildCode = xmlToShareCode(LIVE_WARRIOR_BUILD_XML);
      const loadRes = await captureCli(["load", buildCode, "--json"], { env });
      assert.equal(loadRes.code, 0, loadRes.stderr || loadRes.stdout);

      // Snapshot pre-ranking skills & summary
      const skillsBefore = parseJsonObj((await captureCli(["skills", "--json"], { env })).stdout);
      const summaryBefore = parseJsonObj((await captureCli(["summary", "--json"], { env })).stdout);
      assert.equal(skillsBefore.ok, true);
      assert.equal(summaryBefore.ok, true);

      // Run --rank dps --top 5 with default full pool (150) AND full-scan (--max-candidates 260) on real PoB2
      const dpsRun = await captureCli(
        ["skills", "supports", "--rank", "dps", "--top", "5", "--json"],
        {
          env,
        },
      );
      assert.equal(dpsRun.code, 0, dpsRun.stderr || dpsRun.stdout);
      const dpsObj = parseJsonObj(dpsRun.stdout);
      assert.equal(dpsObj.ok, true);
      assert.equal(
        dpsObj.verified,
        true,
        `Expected verified=true, drift=${JSON.stringify(dpsObj.drift)}`,
      );
      assert.ok(
        typeof dpsObj.evaluatedCount === "number" && dpsObj.evaluatedCount >= 150,
        `Expected default pool to evaluate >= 150 supports, got ${String(dpsObj.evaluatedCount)}`,
      );
      assert.ok(
        isRecord(dpsObj.baseline) &&
          typeof dpsObj.baseline.dps === "number" &&
          dpsObj.baseline.dps > 0,
      );
      assert.ok(isUnknownArray(dpsObj.ranked) && dpsObj.ranked.length === 5);
      assert.ok(
        dpsObj.ranked.some((r) => isRecord(r) && typeof r.dpsDelta === "number" && r.dpsDelta > 0),
        "Expected at least one positive real DPS delta on Leap Slam",
      );

      // Full-pool scan (200+ eligible supports) completes cleanly with deterministic Top 5 and zero drift
      const fullScanRun1 = await captureCli(
        ["skills", "supports", "--rank", "dps", "--top", "5", "--max-candidates", "260", "--json"],
        { env },
      );
      assert.equal(fullScanRun1.code, 0, fullScanRun1.stderr || fullScanRun1.stdout);
      const fullScanObj1 = parseJsonObj(fullScanRun1.stdout);
      assert.equal(fullScanObj1.ok, true);
      assert.equal(fullScanObj1.verified, true);
      assert.equal(fullScanObj1.truncated, false);
      assert.ok(
        typeof fullScanObj1.evaluatedCount === "number" && fullScanObj1.evaluatedCount >= 200,
        `Expected full scan to evaluate >= 200 supports, got ${String(fullScanObj1.evaluatedCount)}`,
      );
      assert.ok(isUnknownArray(fullScanObj1.ranked) && fullScanObj1.ranked.length === 5);
      const topNames1 = fullScanObj1.ranked.map((r) => (isRecord(r) ? r.name : ""));

      const fullScanRun2 = await captureCli(
        ["skills", "supports", "--rank", "dps", "--top", "5", "--max-candidates", "260", "--json"],
        { env },
      );
      assert.equal(fullScanRun2.code, 0, fullScanRun2.stderr || fullScanRun2.stdout);
      const fullScanObj2 = parseJsonObj(fullScanRun2.stdout);
      assert.equal(fullScanObj2.verified, true);
      assert.ok(isUnknownArray(fullScanObj2.ranked));
      const topNames2 = fullScanObj2.ranked.map((r) => (isRecord(r) ? r.name : ""));
      assert.deepEqual(
        topNames2,
        topNames1,
        "Full-pool Top 5 support ranking must be deterministic",
      );

      // Run --rank ehp --top 5
      const ehpRun = await captureCli(
        ["skills", "supports", "--rank", "ehp", "--top", "5", "--max-candidates", "15", "--json"],
        { env },
      );
      assert.equal(ehpRun.code, 0, ehpRun.stderr || ehpRun.stdout);
      const ehpObj = parseJsonObj(ehpRun.stdout);
      assert.equal(ehpObj.ok, true);
      assert.equal(
        ehpObj.verified,
        true,
        `Expected verified=true, drift=${JSON.stringify(ehpObj.drift)}`,
      );
      assert.equal(ehpObj.metricHasPositiveDelta, false);
      assert.equal(ehpObj.allZeroTargetMetric, true);
      assert.ok(isUnknownArray(ehpObj.ranked) && ehpObj.ranked.length > 0);

      // Run --group 2 (non-main enabled group: Rolling Slam) -> verifies CoW switch + zero-drift restore to main group #1
      const nonMainRun = await captureCli(
        [
          "skills",
          "supports",
          "--group",
          "2",
          "--rank",
          "dps",
          "--top",
          "3",
          "--max-candidates",
          "10",
          "--json",
        ],
        { env },
      );
      assert.equal(nonMainRun.code, 0, nonMainRun.stderr || nonMainRun.stdout);
      const nonMainObj = parseJsonObj(nonMainRun.stdout);
      assert.equal(nonMainObj.ok, true);
      assert.equal(nonMainObj.groupIndex, 2);
      assert.equal(nonMainObj.mainSocketGroup, 1);
      assert.equal(
        nonMainObj.verified,
        true,
        `Expected non-main group verified=true, drift=${JSON.stringify(nonMainObj.drift)}`,
      );
      assert.ok(isRecord(nonMainObj.skill) && nonMainObj.skill.name === "Rolling Slam");

      // Reject --replace 1 (active skill Leap Slam) and --group 3 (disabled group)
      const badReplace = await captureCli(["skills", "supports", "--replace", "1", "--json"], {
        env,
      });
      assert.equal(badReplace.code, 1);
      assert.equal(parseJsonObj(badReplace.stdout).code, "POE2-INVALID-ARGS");

      const badGroup = await captureCli(["skills", "supports", "--group", "3", "--json"], { env });
      assert.equal(badGroup.code, 1);
      assert.equal(parseJsonObj(badGroup.stdout).code, "POE2-INVALID-ARGS");

      // Verify zero post-ranking drift on live skills & summary (mainSocketGroup remains #1)
      const skillsAfter = parseJsonObj((await captureCli(["skills", "--json"], { env })).stdout);
      const summaryAfter = parseJsonObj((await captureCli(["summary", "--json"], { env })).stdout);
      assert.equal(skillsAfter.mainSocketGroup, skillsBefore.mainSocketGroup);
      assert.deepEqual(skillsAfter.groups, skillsBefore.groups);
      assert.equal(summaryAfter.primaryDps, summaryBefore.primaryDps);
      assert.equal(summaryAfter.totalEhp, summaryBefore.totalEhp);
    } finally {
      await daemon.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("ignores another group's FullDPS when ranking a non-FullDPS target group and restores zero drift", {
    timeout: 120_000,
  }, async (t) => {
    const engineDir = resolveLiveEngineDir();
    if (engineDir.length === 0) {
      t.skip("No local PoB2 engine found; skipping live non-FullDPS group ranking test.");
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-skills-non-fulldps-"));
    const assets = locatePoe2Assets({});
    const daemon = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir,
      assetsDir: assets.assetsRoot,
      luaDir: assets.luaDir,
      dataDir: assets.dataDir,
      offline: true,
      idleTimeoutSec: 300,
    });

    try {
      const env = {
        POB2_RUNTIME_DIR: tmpDir,
        POB2_ENGINE_DIR: engineDir,
        POB2_ASSETS_DIR: assets.assetsRoot,
        ...(process.env.POB2_LUAJIT ? { POB2_LUAJIT: process.env.POB2_LUAJIT } : {}),
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const mixedFullDpsXml = LIVE_WARRIOR_BUILD_XML.replace(
        '<Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" includeInFullDPS="false">\n      <Gem gemId="Metadata/Items/Gems/SkillGemLeapSlam"',
        '<Skill enabled="true" mainActiveSkill="1" mainActiveSkillCalcs="1" includeInFullDPS="true">\n      <Gem gemId="Metadata/Items/Gems/SkillGemLeapSlam"',
      );
      assert.notEqual(mixedFullDpsXml, LIVE_WARRIOR_BUILD_XML);
      const loadMixed = await captureCli(["load", xmlToShareCode(mixedFullDpsXml), "--json"], {
        env,
      });
      assert.equal(loadMixed.code, 0, loadMixed.stderr || loadMixed.stdout);

      const summaryBefore = parseJsonObj((await captureCli(["summary", "--json"], { env })).stdout);
      assert.equal(summaryBefore.ok, true);

      const run = await captureCli(
        [
          "skills",
          "supports",
          "--group",
          "2",
          "--rank",
          "dps",
          "--top",
          "5",
          "--max-candidates",
          "30",
          "--json",
        ],
        { env },
      );
      assert.equal(run.code, 0, run.stderr || run.stdout);
      const obj = parseJsonObj(run.stdout);
      assert.equal(obj.ok, true);
      assert.equal(obj.groupIndex, 2);
      assert.equal(obj.mainSocketGroup, 1);
      assert.equal(
        obj.verified,
        true,
        `Expected verified=true, drift=${JSON.stringify(obj.drift)}`,
      );
      assert.ok(
        isRecord(obj.baseline) && obj.baseline.dpsKey !== "FullDPS",
        `Expected non-FullDPS group #2 to ignore FullDPS, got ${JSON.stringify(obj.baseline)}`,
      );
      assert.equal(obj.metricHasPositiveDelta, true);
      assert.ok(
        isUnknownArray(obj.ranked) &&
          obj.ranked.some((r) => isRecord(r) && typeof r.dpsDelta === "number" && r.dpsDelta > 0),
        "Expected positive real CombinedDPS delta on non-FullDPS group #2",
      );

      const summaryAfter = parseJsonObj((await captureCli(["summary", "--json"], { env })).stdout);
      assert.equal(summaryAfter.primaryDps, summaryBefore.primaryDps);
      assert.equal(summaryAfter.totalEhp, summaryBefore.totalEhp);
    } finally {
      await daemon.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
