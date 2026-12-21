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
  sha256Hex,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { EXTREME_EXPERIMENTAL_WARNING_EN, ExtremeOutputSchema } from "@pob4agents/schema";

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
        <Gem nameSpec="Gem Enthusiast" enabled="true" level="20" quality="0"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Notes>Test build note with leaked secret hideout_token=eyJhbGciOiJIUzI1NiJ9.secret.sig and POB2_POESESSID=deadbeef1234567890</Notes>
</PathOfBuilding2>`;

function createMockExtremeWorker(opts: {
  readonly baseXml: string;
  readonly mutateOnExportAfter?: boolean;
  readonly coreRedTextLine?: string;
}): AnalyzerWorker {
  let exportCount = 0;
  let currentXml = opts.baseXml;

  const call: AnalyzerWorker["call"] = async (method) => {
    switch (String(method)) {
      case "export_code": {
        exportCount += 1;
        if (opts.mutateOnExportAfter && exportCount >= 2) {
          currentXml = `${opts.baseXml}\n<!-- drifted -->`;
        }
        return { code: xmlToShareCode(currentXml), xml: currentXml };
      }
      case "import_code":
        return { ok: true };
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
        return {
          stats: {
            CombinedDPS: 420_000,
            TotalDPS: 420_000,
            AverageDamage: 140_000,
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
            ChaosResist: 75,
            Str: 380,
            ReqStr: 300,
            Dex: 150,
            ReqDex: 120,
            Int: 180,
            ReqInt: 140,
          },
        };
      case "deep_audit_probe":
        return {
          pob2Version: "0.27.0",
          treeVersion: "1_0",
          resists: {
            Fire: { total: 95, max: 75, overcap: 20 },
            Cold: { total: 95, max: 75, overcap: 20 },
            Lightning: { total: 95, max: 75, overcap: 20 },
            Chaos: { total: 75, max: 75, overcap: 0 },
          },
        };
      case "eval_honest_dehydration":
        return {
          dpsInflationRatio: 1.15,
          scenarios: {
            Raw: { dps: 420_000 },
            PinnacleSustained: { dps: 365_000 },
          },
        };
      case "get_diagnostics":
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
              raw: "Rarity: UNIQUE\nMegalomaniac\nDiamond\nImplicits: 0",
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
      case "get_tree":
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
            "Build notes with POB2_POESESSID=deadbeef1234567890 and hideout_token=eyJhbGciOiJIUzI1NiJ9.secret.sig",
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
      case "set_config":
        return { ok: true };
      default:
        return { ok: true };
    }
  };

  return {
    slotName: "main",
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => 1,
    call,
    getCaps: () => ({}),
    lastGoodCode: xmlToShareCode(opts.baseXml),
  };
}

describe("extreme 7-phase analyzer pipeline invariants", () => {
  it("runs P0-P6 end-to-end, exports deterministic artifacts, preserves SHA-256 (I1), and redacts secrets/hideout_token (I8)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-test-"));
    try {
      const worker = createMockExtremeWorker({ baseXml: SAMPLE_BUILD_XML });
      const output = await runExtremePipeline(worker, {
        targetSlot: "main",
        profile: "all",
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
            id: "sup:ele_pen",
            label: "Support: Lightning Penetration",
            kind: "support",
            tierHint: "budget",
            deltaDpsPct: 16,
            deltaEhpPct: 0,
            shadowSubzeroDpsPct: 0,
          },
          {
            id: "sup:conc_effect",
            label: "Support: Concentrated Effect",
            kind: "support",
            tierHint: "budget",
            slot: "SkillGroup#1",
            deltaDpsPct: 24,
            deltaEhpPct: 0,
            shadowSubzeroDpsPct: 24,
            shadowBossDpsPct: 24,
            estimatedCostDiv: 1,
          },
        ],
      });

      const parsed = ExtremeOutputSchema.parse(output);
      assert.equal(parsed.schemaVersion, "1.0");
      assert.equal(parsed.experimental, true);
      assert.equal(parsed.experimentalWarning, EXTREME_EXPERIMENTAL_WARNING_EN);
      assert.equal(parsed.hygiene.sourceUnmodified, true);
      assert.equal(parsed.hygiene.sourceSha256Before, sha256Hex(SAMPLE_BUILD_XML));
      assert.equal(parsed.hygiene.sourceSha256After, parsed.hygiene.sourceSha256Before);
      assert.equal(parsed.hygiene.cloneGroupsDetected, 1);

      // Invariant I2: strictly native shadow configs, zero customMods
      for (const sc of parsed.shadowConfigs) {
        assert.ok(!Object.hasOwn(sc.configOverrides, "customMods"));
        assert.ok(!Object.hasOwn(sc.configOverrides, "custom_mods"));
      }

      // Invariant I7: all deterministic artifacts exist
      assert.ok(parsed.artifacts !== undefined);
      assert.ok(fs.existsSync(parsed.artifacts.baseXmlPath));
      assert.ok(fs.existsSync(parsed.artifacts.vetoLedgerPath));
      assert.ok(fs.existsSync(parsed.artifacts.replayLogPath));
      for (const tier of parsed.tiers) {
        assert.ok(tier.exportXmlPath !== undefined && fs.existsSync(tier.exportXmlPath));
      }

      // Invariant I8: zero raw POB2_POESESSID or hideout_token JWT across JSON, Markdown, XML, ledger, replay
      const md = formatExtremeMarkdownReport(parsed);
      assert.ok(md.includes(EXTREME_EXPERIMENTAL_WARNING_EN));
      const allTexts = [
        JSON.stringify(parsed),
        md,
        fs.readFileSync(parsed.artifacts.baseXmlPath, "utf8"),
        fs.readFileSync(parsed.artifacts.vetoLedgerPath, "utf8"),
        fs.readFileSync(parsed.artifacts.replayLogPath, "utf8"),
      ];
      for (const blob of allTexts) {
        assert.ok(!blob.includes("deadbeef1234567890"), "POB2_POESESSID leaked");
        assert.ok(!blob.includes("eyJhbGciOiJIUzI1NiJ9.secret.sig"), "hideout_token JWT leaked");
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces unified red-text gate (exitCode=2 BLOCKED without --autonomous)", async () => {
    const worker = createMockExtremeWorker({
      baseXml: SAMPLE_BUILD_XML,
      coreRedTextLine: "Trigger Socketed Lightning Spells on Melee Hit (unsimulated)",
    });

    await assert.rejects(
      () =>
        runExtremePipeline(worker, {
          targetSlot: "main",
          autonomous: false,
        }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, "RED_TEXT_GATE_REQUIRED");
        assert.equal(err.exitCode, EXIT_CODES.RED_TEXT_GATE_REQUIRED);
        return true;
      },
    );
  });

  it("fails closed when source slot SHA-256 drifts during execution (Invariant I1)", async () => {
    const worker = createMockExtremeWorker({
      baseXml: SAMPLE_BUILD_XML,
      mutateOnExportAfter: true,
    });

    await assert.rejects(
      () =>
        runExtremePipeline(worker, {
          targetSlot: "main",
          autonomous: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.match(err.message, /Invariant I1 violated/);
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
  it("runs single-daemon serial CoW P0-P6 against real PoB2 engine with zero source SHA-256 drift", async () => {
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
      const minimalBuildXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="91" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes=""/></Tree>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="Storm Caster">
        <Gem nameSpec="Arc" enabled="true" level="20" quality="20"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;
      const code = xmlToShareCode(minimalBuildXml);
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const worker = createBridgeClientWorkerAdapter(client, {
        engineDir: LIVE_ENGINE_DIR,
      });
      worker.lastGoodCode = code;

      const result = await runExtremePipeline(worker, {
        targetSlot: "main",
        profile: "budget",
        maxRounds: 1,
        maxSeconds: 90,
        outDir,
        offline: true,
        autonomous: true,
        engineDir: LIVE_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
      });

      const parsed = ExtremeOutputSchema.parse(result);
      assert.equal(parsed.hygiene.sourceUnmodified, true);
      assert.equal(parsed.hygiene.sourceSha256Before, parsed.hygiene.sourceSha256After);
      assert.equal(parsed.experimental, true);
      assert.ok(parsed.artifacts !== undefined);
      assert.ok(fs.existsSync(parsed.artifacts.baseXmlPath));
      assert.ok(fs.existsSync(parsed.artifacts.vetoLedgerPath));
      assert.ok(fs.existsSync(parsed.artifacts.replayLogPath));
    } finally {
      await client.close().catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
