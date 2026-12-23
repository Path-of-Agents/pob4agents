// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  createBridgeClientWorkerAdapter,
  formatExtremeMarkdownReport,
  runExtremePipeline,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { EXTREME_EXPERIMENTAL_WARNING_EN, ExtremeOutputSchema } from "@pob4agents/schema";
import { canonicalizePob2XmlForHash, sha256Hex } from "../src/extreme/p0_hygiene.js";

const SAMPLE_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="93" className="Warrior" ascendClassName="Titan" mainSocketGroup="1">
    <PlayerStat stat="CombinedDPS" value="420000"/>
    <PlayerStat stat="TotalEHP" value="78000"/>
  </Build>
  <Tree activeSpec="1">
    <Spec treeVersion="0_4" classId="6" ascendClassId="1" nodes="100,200"/>
  </Tree>
  <Items>
    <Item id="1">
Rarity: UNIQUE
Megalomaniac
Diamond
Implicits: 0
    </Item>
    <Slot name="Jewel 1" itemId="1"/>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="Main Setup">
        <Gem nameSpec="Thunderstep" skillId="ThunderstepPlayer" enabled="true" level="20" quality="20"/>
      </Skill>
      <Skill enabled="true" label="Main Setup (Supports)">
        <Gem nameSpec="Thunderstep" skillId="ThunderstepPlayer" enabled="true" level="20" quality="20"/>
        <Gem nameSpec="Gem Enthusiast" enabled="true" level="20" quality="0"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Notes>Test note with POB2_POESESSID=deadbeef1234567890 and {"hideout_token": "eyJhbGciOiJIUzI1NiJ9.colon.secret"}</Notes>
</PathOfBuilding2>`;

function buildMockStatsPayload(currentXml: string, chaosRes: number): Record<string, unknown> {
  const hasInjected = currentXml.includes("Allocates Heavy Buffer");
  const hasConc = currentXml.includes("Concentrated Effect");
  const dps = 420_000 + (hasInjected ? 30_000 : 0) + (hasConc ? 90_000 : 0);
  return {
    stats: {
      CombinedDPS: dps,
      TotalDPS: dps,
      AverageDamage: Math.round(dps / 3),
      Speed: 2.2,
      TotalEHP: 78_000,
      Life: 3200,
      EnergyShield: 1200,
      Mana: 450,
      Spirit: 160,
      SpiritReserved: 120,
      SpiritUnreserved: 40,
      FireResist: 75,
      FireResistOverCap: 20,
      ColdResist: 75,
      ColdResistOverCap: 20,
      LightningResist: 75,
      LightningResistOverCap: 20,
      ChaosResist: chaosRes,
      Str: 380,
      ReqStr: 300,
      Dex: 150,
      ReqDex: 120,
      Int: 180,
      ReqInt: 140,
    },
  };
}

function createMockExtremeWorker(opts: {
  readonly baseXml: string;
  readonly failPostExport?: boolean;
  readonly mutateOnFinalExport?: boolean;
  readonly throwDuringAudit?: boolean;
  readonly coreRedTextLine?: string;
  readonly chaosResist?: number;
}): {
  readonly worker: AnalyzerWorker;
  readonly importedXmls: string[];
  readonly getCurrentXml: () => string;
} {
  let currentXml = opts.baseXml;
  let exportCalls = 0;
  let totalCalls = 0;
  let auditCalls = 0;
  const importedXmls: string[] = [];

  const call: AnalyzerWorker["call"] = async (method, params) => {
    totalCalls += 1;
    const m = String(method);
    const chaosRes = opts.chaosResist ?? 75;
    switch (m) {
      case "export_code": {
        exportCalls += 1;
        if (opts.failPostExport && exportCalls >= 3) {
          throw new Error("simulated export_code failure");
        }
        const outXml =
          opts.mutateOnFinalExport && exportCalls >= 5
            ? `${currentXml}\n<!-- drifted -->`
            : currentXml;
        return { code: xmlToShareCode(outXml), xml: outXml };
      }
      case "save_xml": {
        if (opts.failPostExport && exportCalls >= 3) {
          throw new Error("simulated save_xml failure");
        }
        const outXml =
          opts.mutateOnFinalExport && exportCalls >= 5
            ? `${currentXml}\n<!-- drifted -->`
            : currentXml;
        return { xml: outXml };
      }
      case "import_code": {
        const rawCode =
          typeof params === "object" && params !== null && "code" in params
            ? String(params.code)
            : "";
        if (rawCode.length > 0) {
          currentXml = shareCodeToXml(rawCode);
          importedXmls.push(currentXml);
        }
        return { ok: true };
      }
      case "get_build_info":
        return {
          level: 93,
          classId: 6,
          className: "Warrior",
          ascendClassName: "Titan",
          treeVersion: "1_0",
          pob2Version: "0.27.0",
          points: { used: 95, total: 115 },
        };
      case "get_stats":
        return buildMockStatsPayload(currentXml, chaosRes);
      case "deep_audit_probe": {
        auditCalls += 1;
        if (opts.throwDuringAudit && auditCalls === 1) {
          throw new Error("simulated mid-pipeline audit crash");
        }
        return {
          pob2Version: "0.27.0",
          treeVersion: "1_0",
          resists: {
            Fire: { total: 95, max: 75, overcap: 20 },
            Cold: { total: 95, max: 75, overcap: 20 },
            Lightning: { total: 95, max: 75, overcap: 20 },
            Chaos: { total: chaosRes, max: 75, overcap: 0 },
          },
        };
      }
      case "eval_honest_dehydration":
        return {
          dpsInflationRatio: 1.15,
          scenarios: { Raw: { dps: 420_000 }, PinnacleSustained: { dps: 365_000 } },
        };
      case "get_engine_diagnostics":
        return { ok: true, warnings: [] };
      case "list_items":
        return {
          slots: [{ name: "Jewel 1", selItemId: 1, shown: true }],
          items: [
            {
              id: 1,
              slot: "Jewel 1",
              name: "Megalomaniac",
              baseName: "Diamond",
              rarity: "UNIQUE",
              raw: currentXml.includes("Allocates Heavy Buffer")
                ? "Rarity: UNIQUE\nMegalomaniac\nDiamond\nImplicits: 0\nAllocates Heavy Buffer"
                : "Rarity: UNIQUE\nMegalomaniac\nDiamond\nImplicits: 0",
            },
          ],
          itemSets: [],
          activeItemSetId: 1,
        };
      case "list_skills":
        return {
          mainSocketGroup: 1,
          groups: [
            {
              enabled: true,
              label: "Main Setup",
              gems: [
                {
                  name: "Thunderstep",
                  nameSpec: "Thunderstep",
                  skillId: "ThunderstepPlayer",
                  enabled: true,
                  level: 20,
                  quality: 20,
                  support: false,
                },
              ],
            },
          ],
          skillWeaponSets: [],
          skillSets: [],
          activeSkillSetId: 1,
        };
      case "list_config":
        return { inputs: {}, sections: [] };
      case "get_tree_state":
        return {
          classId: 6,
          className: "Warrior",
          ascendClassName: "Titan",
          allocatedNodes: [100, 200],
          ascendancyNotables: [],
          keystones: [],
          overrides: {},
          weaponSetState: {},
          specs: [],
          activeSpecId: 1,
          points: { used: 95, total: 115 },
        };
      case "get_notes":
        return {
          notes:
            'POB2_POESESSID=deadbeef1234567890 and {"hideout_token": "eyJhbGciOiJIUzI1NiJ9.colon.secret"}',
        };
      case "red_text_probe":
        return {
          items:
            opts.coreRedTextLine !== undefined
              ? [
                  {
                    slot: "Weapon 1",
                    itemName: "Mjölner",
                    rarity: "UNIQUE",
                    line: opts.coreRedTextLine,
                    inWeaponSetActive: true,
                  },
                ]
              : [],
          passives: [],
          unsimulatedSkills: [],
        };
      default:
        return { ok: true };
    }
  };

  return {
    worker: {
      slotName: "main",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => totalCalls,
      call,
      getCaps: () => ({}),
      lastGoodCode: xmlToShareCode(opts.baseXml),
    },
    importedXmls,
    getCurrentXml: () => currentXml,
  };
}

describe("extreme 7-phase analyzer pipeline invariants and shadowXml CoW fidelity", () => {
  it("loads shadowXml with --inject-allocates, stacks real support mutation into exported tier XML, restores source SHA-256 (I1), and redacts JSON-colon hideout_token (I8)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-test-"));
    try {
      const mock = createMockExtremeWorker({ baseXml: SAMPLE_BUILD_XML });
      const output = await runExtremePipeline(mock.worker, {
        targetSlot: "main",
        profile: "budget",
        overcap: 15,
        chaosFloor: 75,
        maxRounds: 2,
        maxSeconds: 60,
        injectAllocates: ["Jewel 1:Heavy Buffer,Lightning Rod"],
        outDir: tmpDir,
        offline: true,
        autonomous: true,
        extraCandidates: [
          {
            id: "sup:conc_effect",
            label: "Support: Concentrated Effect",
            kind: "support",
            tierHint: "budget",
            slot: "SkillGroup#1",
            gemName: "Concentrated Effect",
            deltaDpsPct: 20,
            deltaEhpPct: 0,
            shadowSubzeroDpsPct: 20,
            shadowBossDpsPct: 20,
            estimatedCostDiv: 1,
            mutation: {
              kind: "support_add",
              groupIndex: 1,
              gemName: "Concentrated Effect",
              level: 20,
              quality: 20,
            },
          },
        ],
      });

      const parsed = ExtremeOutputSchema.parse(output);
      // shadowXml with injected allocates genuinely affected P1 baseline (420k + 30k = 450k)
      assert.equal(parsed.baseline.dps, 450_000);
      assert.ok(mock.importedXmls.some((x) => x.includes("Allocates Heavy Buffer")));
      // Real CoW stacked delta measured from engine (450k -> 540k = +20%)
      assert.equal(parsed.tiers[0]?.stackedDeltaDpsPct, 20);
      assert.equal(parsed.tiers[0]?.hardFloorsMet, true);

      // Exported extreme-cand-budget.xml MUST contain the actual inserted <Gem nameSpec="Concentrated Effect"/>
      const candXmlPath = parsed.tiers[0]?.exportXmlPath ?? "";
      assert.ok(fs.existsSync(candXmlPath));
      const candXmlText = fs.readFileSync(candXmlPath, "utf8");
      assert.ok(candXmlText.includes('nameSpec="Concentrated Effect"'));
      assert.ok(candXmlText.includes("Allocates Heavy Buffer"));

      // Invariant I1: source slot restored bit-for-bit and canonical hash matches
      assert.equal(parsed.hygiene.sourceUnmodified, true);
      assert.equal(
        parsed.hygiene.sourceSha256Before,
        sha256Hex(canonicalizePob2XmlForHash(SAMPLE_BUILD_XML)),
      );
      assert.equal(parsed.hygiene.sourceSha256After, parsed.hygiene.sourceSha256Before);
      assert.equal(sha256Hex(mock.getCurrentXml()), sha256Hex(SAMPLE_BUILD_XML));
      assert.equal(
        sha256Hex(canonicalizePob2XmlForHash(mock.getCurrentXml())),
        parsed.hygiene.sourceSha256Before,
      );

      // Invariant I8: zero raw POB2_POESESSID or JSON-colon hideout_token across ALL outputs
      const md = formatExtremeMarkdownReport(parsed);
      assert.ok(md.includes(EXTREME_EXPERIMENTAL_WARNING_EN));
      const allBlobs = [
        JSON.stringify(parsed),
        md,
        candXmlText,
        fs.readFileSync(parsed.artifacts?.baseXmlPath ?? "", "utf8"),
        fs.readFileSync(parsed.artifacts?.vetoLedgerPath ?? "", "utf8"),
        fs.readFileSync(parsed.artifacts?.replayLogPath ?? "", "utf8"),
      ];
      for (const blob of allBlobs) {
        assert.ok(!blob.includes("deadbeef1234567890"), "POB2_POESESSID leaked");
        assert.ok(
          !blob.includes("eyJhbGciOiJIUzI1NiJ9.colon.secret"),
          "colon hideout_token leaked",
        );
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reports hardFloorsMet=false when baseline chaos resistance is unmet and no fix resolves it", async () => {
    const mock = createMockExtremeWorker({ baseXml: SAMPLE_BUILD_XML, chaosResist: 20 });
    const output = await runExtremePipeline(mock.worker, {
      targetSlot: "main",
      profile: "budget",
      chaosFloor: 75,
      maxRounds: 2,
      maxSeconds: 60,
      autonomous: true,
    });
    assert.equal(output.baseline.hardFloorsMet, false);
    assert.equal(output.tiers[0]?.hardFloorsMet, false);
  });

  it("throws when final worker export fails (requireWorkerExport: true prevents self-comparison)", async () => {
    const mock = createMockExtremeWorker({ baseXml: SAMPLE_BUILD_XML, failPostExport: true });
    await assert.rejects(() =>
      runExtremePipeline(mock.worker, {
        targetSlot: "main",
        profile: "budget",
        autonomous: true,
      }),
    );
  });

  it("restores source XML even when mid-pipeline audit throws after shadowXml import", async () => {
    const mock = createMockExtremeWorker({ baseXml: SAMPLE_BUILD_XML, throwDuringAudit: true });
    await assert.rejects(
      () =>
        runExtremePipeline(mock.worker, {
          targetSlot: "main",
          profile: "budget",
          injectAllocates: ["Jewel 1:Heavy Buffer"],
          autonomous: true,
        }),
      /simulated mid-pipeline audit crash/,
    );
    // Source slot MUST be restored back to original baseXml
    assert.equal(sha256Hex(mock.getCurrentXml()), sha256Hex(SAMPLE_BUILD_XML));
  });

  it("enforces unified red-text gate (exitCode=2 BLOCKED without --autonomous)", async () => {
    const mock = createMockExtremeWorker({
      baseXml: SAMPLE_BUILD_XML,
      coreRedTextLine: "Trigger Socketed Lightning Spells on Melee Hit (unsimulated)",
    });
    await assert.rejects(
      () => runExtremePipeline(mock.worker, { targetSlot: "main", autonomous: false }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, "RED_TEXT_GATE_REQUIRED");
        assert.equal(err.exitCode, EXIT_CODES.RED_TEXT_GATE_REQUIRED);
        return true;
      },
    );
  });
});

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

describe("extreme live PoB2 engine E2E regression", { skip: LIVE_ENGINE_DIR.length === 0 }, () => {
  it("mines real supports, executes CoW stacking, writes real modified tier XML, honors unmet hardFloorsMet, and preserves source slot SHA-256", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-live-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    const outDir = path.join(tmpDir, "out");
    fs.mkdirSync(runtimeDir, { recursive: true });

    const assets = locatePoe2Assets({});
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      assetsDir: assets.assetsRoot,
      luaDir: assets.luaDir,
      dataDir: assets.dataDir,
    });

    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true);
      const liveBuildXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="91" targetVersion="0_1" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes=""/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Arc Setup">
        <Gem nameSpec="Arc" enabled="true" level="20" quality="20"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Storm Wand
Attuned Wand
Quality: 20
Implicits: 0
65% increased Spell Damage
+2 to Level of all Lightning Spell Skills
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
  <Notes>Live E2E secret guard check {"hideout_token": "eyJ.live.secret.jwt"} POB2_POESESSID=live_cookie_123456</Notes>
</PathOfBuilding2>`;
      const code = xmlToShareCode(liveBuildXml);
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const beforeStatsRes = await client.call("get_stats", {}, 20_000);
      const worker = createBridgeClientWorkerAdapter(client, {
        engineDir: LIVE_ENGINE_DIR,
      });
      worker.lastGoodCode = code;

      const result = await runExtremePipeline(worker, {
        targetSlot: "main",
        profile: "budget",
        chaosFloor: 75,
        maxRounds: 1,
        maxSeconds: 90,
        outDir,
        offline: true,
        autonomous: true,
        engineDir: LIVE_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
      });

      const parsed = ExtremeOutputSchema.parse(result);
      // Invariant I1: source slot SHA-256 unchanged and post-run live stats match original
      assert.equal(parsed.hygiene.sourceUnmodified, true);
      assert.equal(parsed.hygiene.sourceSha256Before, parsed.hygiene.sourceSha256After);
      const afterStatsRes = await client.call("get_stats", {}, 20_000);
      assert.deepEqual(afterStatsRes.stats, beforeStatsRes.stats);

      // P1/P2: inferSkillProfileHints detected Lightning -> enemyLightningResist shadow applied!
      const subzeroShadow = parsed.shadowConfigs.find((s) => s.name === "SHADOW_SUBZERO_RES");
      assert.ok(subzeroShadow !== undefined);
      assert.equal(subzeroShadow.configOverrides.enemyLightningResist, -20);
      assert.equal(subzeroShadow.applied, true);

      // Unmet chaos floor (0% < 75%) truthfully reports hardFloorsMet=false
      assert.equal(parsed.baseline.hardFloorsMet, false);
      const budgetTier = parsed.tiers[0];
      assert.ok(budgetTier !== undefined);
      assert.equal(budgetTier.hardFloorsMet, false);

      // P3/P5/P6: real support mined & genuinely inserted into extreme-cand-budget.xml
      assert.ok(
        budgetTier.selectedCandidates.length > 0,
        "Expected live PoB2 engine to mine and stack at least one real support upgrade for bare Arc",
      );
      assert.ok(budgetTier.stackedDeltaDpsPct > 0);
      assert.ok(budgetTier.exportXmlPath !== undefined && fs.existsSync(budgetTier.exportXmlPath));
      const exportedTierXml = fs.readFileSync(budgetTier.exportXmlPath, "utf8");
      const firstGemLabel =
        budgetTier.selectedCandidates[0]?.label.replace(/^Support:\s*/i, "") ?? "";
      assert.ok(
        exportedTierXml.includes(firstGemLabel),
        `Expected exported tier XML to contain stacked support '${firstGemLabel}'`,
      );
      // Re-importing exported tier XML produces higher real DPS than baseline!
      await client.call(
        "import_code",
        { code: xmlToShareCode(exportedTierXml), mode: "replace" },
        30_000,
      );
      const reimportedStats = await client.call("get_stats", {}, 20_000);
      const rawReStats =
        typeof reimportedStats.stats === "object" && reimportedStats.stats !== null
          ? reimportedStats.stats
          : {};
      const reDps = Number(
        Reflect.get(rawReStats, "CombinedDPS") ?? Reflect.get(rawReStats, "TotalDPS") ?? 0,
      );
      assert.ok(
        reDps > parsed.baseline.dps,
        `Expected re-imported tier XML DPS (${reDps}) > baseline (${parsed.baseline.dps})`,
      );

      // Invariant I8: zero raw hideout_token or POB2_POESESSID in any exported file
      assert.ok(!exportedTierXml.includes("eyJ.live.secret.jwt"));
      assert.ok(!exportedTierXml.includes("live_cookie_123456"));
      const baseXmlDisk = fs.readFileSync(parsed.artifacts?.baseXmlPath ?? "", "utf8");
      assert.ok(!baseXmlDisk.includes("eyJ.live.secret.jwt"));
      assert.ok(!baseXmlDisk.includes("live_cookie_123456"));
    } finally {
      await client.close().catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
