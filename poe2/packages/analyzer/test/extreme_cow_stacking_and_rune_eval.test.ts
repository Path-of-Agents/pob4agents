// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { type AnalyzerWorker, runExtremePipeline } from "@pob4agents/analyzer";
import { shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { PriceBook } from "@pob4agents/craft";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { ExtremeOutputSchema } from "@pob4agents/schema";
import { resolveRunePriceEx } from "@pob4agents/solvers";
import { loadRuneInstillCatalogFromDir } from "../src/ssot_loaders.js";

function makeChestBuildXml(chestRaw: string, bootsRaw?: string): string {
  const bootsItem = bootsRaw !== undefined ? `\n    <Item id="2">\n${bootsRaw}\n    </Item>` : "";
  const bootsSlot = bootsRaw !== undefined ? `\n      <Slot name="Boots" itemId="2"/>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Warrior" ascendClassName="Titan" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="6" ascendClassId="1" nodes="100,200"/>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
${chestRaw}
    </Item>${bootsItem}
    <ItemSet id="1">
      <Slot name="Body Armour" itemId="1"/>${bootsSlot}
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" label="Main Setup">
        <Gem nameSpec="Thunderstep" skillId="ThunderstepPlayer" enabled="true" level="20" quality="20"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>`;
}

function extractItemRawById(xml: string, itemId: string): string {
  const open = `<Item id="${itemId}">`;
  const start = xml.indexOf(open);
  if (start < 0) {
    return "";
  }
  const bodyStart = start + open.length;
  const end = xml.indexOf("</Item>", bodyStart);
  return end > bodyStart ? xml.slice(bodyStart, end).trim() : "";
}

function replaceItemRawById(xml: string, itemId: string, newRaw: string): string {
  const open = `<Item id="${itemId}">`;
  const start = xml.indexOf(open);
  if (start < 0) {
    return xml;
  }
  const bodyStart = start + open.length;
  const end = xml.indexOf("</Item>", bodyStart);
  if (end < 0) {
    return xml;
  }
  return `${xml.slice(0, bodyStart)}\n${newRaw}\n    ${xml.slice(end)}`;
}

function countRuneLines(raw: string, runeName: string): number {
  const needle = `rune: ${runeName.toLowerCase()}`;
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l === needle).length;
}

interface StatefulChestWorkerOpts {
  readonly initialChestRaw: string;
  readonly initialBootsRaw?: string;
  readonly baseFireRes: number;
  readonly baseColdRes: number;
  readonly baseLightningRes?: number;
  readonly baseChaosRes?: number;
  readonly baseStr?: number;
  readonly ironRuneProvidesStr?: number;
  readonly bootsDesertProvidesStr?: number;
  readonly failTooltipEval?: boolean;
  readonly failAddItem?: boolean;
  readonly boostNonIronRune?: boolean;
  readonly onSupportImported?: (xml: string) => void;
  readonly onExportCode?: (xml: string) => void;
}

function computeChestStatsFromXml(
  xml: string,
  opts: StatefulChestWorkerOpts,
): Record<string, number> {
  const chestRaw = extractItemRawById(xml, "1");
  const bootsRaw = extractItemRawById(xml, "2");
  const allGearRaw = `${chestRaw}\n${bootsRaw}`;
  const desertCount = countRuneLines(allGearRaw, "Desert Rune");
  const glacialCount = countRuneLines(allGearRaw, "Glacial Rune");
  const stormCount = countRuneLines(allGearRaw, "Storm Rune");
  const ironCount = countRuneLines(allGearRaw, "Iron Rune");
  const hasConc = xml.includes("Concentrated Effect");
  const hasBrutality = xml.includes("Brutality");

  const fireRes = opts.baseFireRes + desertCount * 12;
  const coldRes = opts.baseColdRes + glacialCount * 12;
  const lightRes = (opts.baseLightningRes ?? 95) + stormCount * 12;
  const chaosRes = opts.baseChaosRes ?? 75;
  const strVal =
    (opts.baseStr ?? 380) +
    ironCount * (opts.ironRuneProvidesStr ?? 0) +
    countRuneLines(bootsRaw, "Desert Rune") * (opts.bootsDesertProvidesStr ?? 0);
  const dps =
    400_000 +
    (hasConc ? 40_000 : 0) +
    (hasBrutality ? 24_000 : 0) -
    desertCount * 2_000 -
    glacialCount * 2_000;
  const ehp =
    70_000 + ironCount * 3_500 + desertCount * 4_200 + glacialCount * 4_200 + stormCount * 4_200;

  return {
    CombinedDPS: dps,
    TotalDPS: dps,
    AverageDamage: Math.round(dps / 2),
    Speed: 2.0,
    TotalEHP: ehp,
    Life: 3200,
    EnergyShield: 1000,
    Mana: 450,
    Spirit: 160,
    SpiritReserved: 120,
    SpiritUnreserved: 40,
    FireResist: Math.min(75, fireRes),
    FireResistOverCap: Math.max(0, fireRes - 75),
    ColdResist: Math.min(75, coldRes),
    ColdResistOverCap: Math.max(0, coldRes - 75),
    LightningResist: Math.min(75, lightRes),
    LightningResistOverCap: Math.max(0, lightRes - 75),
    ChaosResist: chaosRes,
    Str: strVal,
    ReqStr: 300,
    Dex: 150,
    ReqDex: 120,
    Int: 180,
    ReqInt: 140,
  };
}

function buildMockItemTooltipPayload(
  currentXml: string,
  rawStr: string,
  opts: StatefulChestWorkerOpts,
): Record<string, unknown> {
  if (opts.failTooltipEval) {
    throw new Error("simulated tooltip evaluation failure");
  }
  const baseStats = computeChestStatsFromXml(currentXml, opts);
  const hypXml = replaceItemRawById(currentXml, "1", rawStr);
  const hypStats = computeChestStatsFromXml(hypXml, opts);
  const nonIronRuneAdded =
    opts.boostNonIronRune === true &&
    rawStr
      .split(/\r?\n/)
      .some(
        (l) =>
          l.trim().toLowerCase().startsWith("rune:") &&
          l.trim().toLowerCase() !== "rune: iron rune",
      );
  const bonus = nonIronRuneAdded ? 15_000 : 0;
  const ehpDelta = (hypStats.TotalEHP ?? 0) - (baseStats.TotalEHP ?? 0) + bonus;
  const dpsDelta = (hypStats.CombinedDPS ?? 0) - (baseStats.CombinedDPS ?? 0);
  const signEhp = ehpDelta >= 0 ? "+" : "";
  const signDps = dpsDelta >= 0 ? "+" : "";
  return {
    lines: [
      "Equipping this item will give you:",
      `${signEhp}${ehpDelta} Effective Hit Pool`,
      `${signDps}${dpsDelta} Combined DPS`,
    ],
  };
}

function createStatefulChestWorker(opts: StatefulChestWorkerOpts): {
  readonly worker: AnalyzerWorker;
  readonly getCurrentXml: () => string;
} {
  let currentXml = makeChestBuildXml(opts.initialChestRaw, opts.initialBootsRaw);
  let totalCalls = 0;

  const computeStatsFromXml = (xml: string): Record<string, number> =>
    computeChestStatsFromXml(xml, opts);

  const call: AnalyzerWorker["call"] = async (method, params) => {
    totalCalls += 1;
    const m = String(method);
    switch (m) {
      case "export_code":
        opts.onExportCode?.(currentXml);
        return { code: xmlToShareCode(currentXml), xml: currentXml };
      case "save_xml":
        return { xml: currentXml };
      case "import_code": {
        const rawCode =
          typeof params === "object" && params !== null && "code" in params
            ? String(params.code)
            : "";
        if (rawCode.length > 0) {
          currentXml = shareCodeToXml(rawCode);
          opts.onSupportImported?.(currentXml);
        }
        return { ok: true };
      }
      case "add_item": {
        if (opts.failAddItem) {
          throw new Error("simulated CoW add_item failure during rune eval");
        }
        const raw =
          typeof params === "object" && params !== null && "raw" in params
            ? String(params.raw)
            : "";
        const slotName =
          typeof params === "object" && params !== null && "slotName" in params
            ? String(params.slotName)
            : "Body Armour";
        const targetId = slotName.toLowerCase() === "boots" ? "2" : "1";
        if (raw.length > 0) {
          currentXml = replaceItemRawById(currentXml, targetId, raw);
        }
        return { id: Number.parseInt(targetId, 10), ok: true };
      }
      case "equip_item":
        return { ok: true };
      case "item_tooltip": {
        const rawStr =
          typeof params === "object" && params !== null && "raw" in params
            ? String(params.raw)
            : "";
        return buildMockItemTooltipPayload(currentXml, rawStr, opts);
      }
      case "snapshot_take": {
        if (opts.failTooltipEval) {
          throw new Error("simulated snapshot failure during rune eval");
        }
        return { ok: true, id: 1 };
      }
      case "get_build_info":
        return {
          level: 92,
          classId: 6,
          className: "Warrior",
          ascendClassName: "Titan",
          treeVersion: "1_0",
          pob2Version: "0.27.0",
          points: { used: 95, total: 115 },
        };
      case "get_stats": {
        return { stats: computeStatsFromXml(currentXml) };
      }
      case "deep_audit_probe": {
        const s = computeStatsFromXml(currentXml);
        return {
          pob2Version: "0.27.0",
          treeVersion: "1_0",
          resists: {
            Fire: {
              total: (s.FireResist ?? 0) + (s.FireResistOverCap ?? 0),
              max: 75,
              overcap: s.FireResistOverCap ?? 0,
            },
            Cold: {
              total: (s.ColdResist ?? 0) + (s.ColdResistOverCap ?? 0),
              max: 75,
              overcap: s.ColdResistOverCap ?? 0,
            },
            Lightning: {
              total: (s.LightningResist ?? 0) + (s.LightningResistOverCap ?? 0),
              max: 75,
              overcap: s.LightningResistOverCap ?? 0,
            },
            Chaos: { total: s.ChaosResist ?? 0, max: 75, overcap: 0 },
          },
        };
      }
      case "eval_honest_dehydration":
        return {
          dpsInflationRatio: 1.0,
          scenarios: { Raw: { dps: 400_000 }, PinnacleSustained: { dps: 400_000 } },
        };
      case "get_engine_diagnostics":
        return { ok: true, warnings: [] };
      case "list_items": {
        const chestRaw = extractItemRawById(currentXml, "1");
        const bootsRaw = extractItemRawById(currentXml, "2");
        const slots = [{ name: "Body Armour", selItemId: 1, shown: true }];
        const items = [
          {
            id: 1,
            slot: "Body Armour",
            name: "Test Plate",
            baseName: "Steel Plate",
            type: "Body Armour",
            rarity: "RARE",
            raw: chestRaw,
          },
        ];
        if (bootsRaw.length > 0) {
          slots.push({ name: "Boots", selItemId: 2, shown: true });
          items.push({
            id: 2,
            slot: "Boots",
            name: "Test Greaves",
            baseName: "Steel Greaves",
            type: "Boots",
            rarity: "RARE",
            raw: bootsRaw,
          });
        }
        return { slots, items, itemSets: [], activeItemSetId: 1 };
      }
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
        return { notes: "" };
      case "red_text_probe":
        return { items: [], passives: [], unsimulatedSkills: [] };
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
      lastGoodCode: xmlToShareCode(currentXml),
    },
    getCurrentXml: () => currentXml,
  };
}

describe("extreme single-socket rune mining, degraded heuristic quarantine, incremental remediation, and timeout convergence", () => {
  it("exports A+B (not B+B) on dual-socket item with existing A + open socket, prices 1 rune accurately, and drops unconstructible candidates", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-rune-ab-"));
    try {
      const assets = locatePoe2Assets({});
      const catalog = loadRuneInstillCatalogFromDir(assets.dataDir);

      const initialChest = [
        "Rarity: RARE",
        "Test Plate",
        "Steel Plate",
        "Sockets: S S",
        "Rune: Iron Rune",
        "Implicits: 1",
        "{enchant}{rune}20% increased Armour, Evasion and Energy Shield",
        "+80 to maximum Life",
      ].join("\n");

      const mock = createStatefulChestWorker({
        initialChestRaw: initialChest,
        baseFireRes: 95,
        baseColdRes: 95,
        boostNonIronRune: true,
      });

      const output = await runExtremePipeline(mock.worker, {
        targetSlot: "main",
        profile: "budget",
        overcap: 15,
        chaosFloor: 75,
        maxRounds: 2,
        maxSeconds: 60,
        outDir: tmpDir,
        offline: true,
        autonomous: true,
        assetsDir: assets.assetsRoot,
        extraCandidates: [
          {
            id: "broken:no_mutation",
            label: "Unconstructible Raw Candidate",
            kind: "item",
            tierHint: "budget",
            slot: "Gloves",
            deltaDpsPct: 30,
            deltaEhpPct: 5,
            // No mutation payload: MUST be dropped and never enter selectedCandidates
          },
        ],
      });

      const parsed = ExtremeOutputSchema.parse(output);
      const tier = parsed.tiers[0];
      assert.ok(tier !== undefined);
      // Unconstructible candidate dropped
      assert.ok(!tier.selectedCandidates.some((c) => c.id === "broken:no_mutation"));

      const runeCandidate = tier.selectedCandidates.find((c) => c.kind === "rune");
      assert.ok(runeCandidate !== undefined, "Expected live mined single-socket rune candidate");
      const chosenRuneName = runeCandidate.label.split(": ").slice(1).join(": ").trim();
      const chosenEntry = catalog.runes.find((r) => r.name === chosenRuneName);
      assert.ok(chosenEntry !== undefined, `Expected catalog entry for '${chosenRuneName}'`);
      const expectedSingleRuneDiv = Number(
        (resolveRunePriceEx(chosenEntry)[0] / PriceBook.build().divineRateEx).toFixed(3),
      );
      assert.equal(runeCandidate.estimatedCostDiv, expectedSingleRuneDiv);

      const candXml = fs.readFileSync(tier.exportXmlPath ?? "", "utf8");
      const exportedChestRaw = extractItemRawById(candXml, "1");
      // Strictly A + B (Iron Rune preserved + 1 chosen rune added), NEVER B + B
      assert.equal(countRuneLines(exportedChestRaw, "Iron Rune"), 1);
      assert.equal(countRuneLines(exportedChestRaw, chosenRuneName), 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("quarantines offline_heuristic degraded rune results and forwards degradation warnings", async () => {
    const assets = locatePoe2Assets({});
    const initialChest = [
      "Rarity: RARE",
      "Test Plate",
      "Steel Plate",
      "Sockets: S S",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");

    const mock = createStatefulChestWorker({
      initialChestRaw: initialChest,
      baseFireRes: 95,
      baseColdRes: 95,
      failTooltipEval: true,
      failAddItem: true,
    });

    const output = await runExtremePipeline(mock.worker, {
      targetSlot: "main",
      profile: "budget",
      overcap: 15,
      chaosFloor: 75,
      maxRounds: 1,
      maxSeconds: 60,
      offline: true,
      autonomous: true,
      assetsDir: assets.assetsRoot,
    });

    const parsed = ExtremeOutputSchema.parse(output);
    assert.ok(
      parsed.warnings.some((w) => w.includes("live-eval-degraded")),
      "Expected forwarded [live-eval-degraded] warning",
    );
    assert.ok(
      parsed.warnings.some((w) => w.includes("rune-unmeasured")),
      "Expected [rune-unmeasured] quarantine warning",
    );
    assert.equal(
      parsed.tiers[0]?.selectedCandidates.length ?? 0,
      0,
      "Degraded offline_heuristic rune MUST NOT be selected as live DPS",
    );
  });

  it("applies multi-pass incremental dual-resist remediation preserving both runes and reports unified CoW DPS/EHP delta", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-remed-"));
    try {
      const assets = locatePoe2Assets({});
      const initialChest = [
        "Rarity: RARE",
        "Test Plate",
        "Steel Plate",
        "Sockets: S S",
        "Implicits: 0",
        "+80 to maximum Life",
      ].join("\n");

      // Both Fire (65) and Cold (65) are below 75% hard floor; each resist rune adds +12% -> 77% >= 75%.
      // Adding each resist rune also changes DPS (-2000 each -> -1.0% total) and EHP (+4200 each -> +12.0% total).
      const mock = createStatefulChestWorker({
        initialChestRaw: initialChest,
        baseFireRes: 65,
        baseColdRes: 65,
        failTooltipEval: true, // keep primary mining empty so this is a pure remediation-only path
      });

      const output = await runExtremePipeline(mock.worker, {
        targetSlot: "main",
        profile: "budget",
        overcap: 0,
        chaosFloor: 75,
        maxRounds: 3,
        maxSeconds: 60,
        outDir: tmpDir,
        offline: true,
        autonomous: true,
        assetsDir: assets.assetsRoot,
      });

      const parsed = ExtremeOutputSchema.parse(output);
      const tier = parsed.tiers[0];
      assert.ok(tier !== undefined);
      assert.equal(parsed.baseline.hardFloorsMet, false);
      assert.equal(tier.hardFloorsMet, true);
      assert.equal(tier.selectedCandidates.length, 2);

      // Exported XML must contain BOTH Desert Rune AND Glacial Rune (Round 3 preserved Round 2's rune!)
      const exportedXml = fs.readFileSync(tier.exportXmlPath ?? "", "utf8");
      const exportedChest = extractItemRawById(exportedXml, "1");
      assert.equal(countRuneLines(exportedChest, "Desert Rune"), 1);
      assert.equal(countRuneLines(exportedChest, "Glacial Rune"), 1);

      // Unified live CoW delta: exact (396,000 - 400,000) / 400,000 = -1% DPS (NOT hardcoded 0!)
      // and exact (78,400 - 70,000) / 70,000 = +12% EHP (NOT double-summed!)
      assert.equal(tier.stackedDeltaDpsPct, -1);
      assert.equal(tier.stackedDeltaEhpPct, 12);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks remediation via G6_COST_REALISM when budgetDiv is exhausted", async () => {
    const assets = locatePoe2Assets({});
    const initialChest = [
      "Rarity: RARE",
      "Test Plate",
      "Steel Plate",
      "Sockets: S S",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");

    const mock = createStatefulChestWorker({
      initialChestRaw: initialChest,
      baseFireRes: 65,
      baseColdRes: 65,
      failTooltipEval: true,
    });

    const output = await runExtremePipeline(mock.worker, {
      targetSlot: "main",
      profile: "budget",
      budgetDiv: 0,
      overcap: 0,
      chaosFloor: 75,
      maxRounds: 3,
      maxSeconds: 60,
      offline: true,
      autonomous: true,
      assetsDir: assets.assetsRoot,
    });

    const parsed = ExtremeOutputSchema.parse(output);
    const tier = parsed.tiers[0];
    assert.ok(tier !== undefined);
    assert.equal(tier.selectedCandidates.length, 0);
    assert.equal(tier.hardFloorsMet, false);
    assert.ok(
      parsed.vetoLedger.some((e) => e.gateId === "G6_COST_REALISM" && e.verdict === "VETOED"),
      "Expected G6_COST_REALISM veto entry when remediation exceeds exhausted budget",
    );
  });

  it("reports converged=false and stoppedReason=max_seconds on mid-pass wall-clock timeout and adjacent-pass marginalGainPct", async () => {
    const assets = locatePoe2Assets({});
    const initialChest = [
      "Rarity: RARE",
      "Test Plate",
      "Steel Plate",
      "Sockets: S S",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");

    let fakeNow = 1_000_000;
    const mockTimeout = createStatefulChestWorker({
      initialChestRaw: initialChest,
      baseFireRes: 95,
      baseColdRes: 95,
      failTooltipEval: true,
      onSupportImported: (xml) => {
        // Jump clock past maxSeconds=10 right after candidate #1 (Concentrated Effect) is imported
        if (xml.includes("Concentrated Effect")) {
          fakeNow += 20_000;
        }
      },
    });

    const timedOutRes = await runExtremePipeline(mockTimeout.worker, {
      targetSlot: "main",
      profile: "budget",
      overcap: 15,
      chaosFloor: 75,
      maxRounds: 3,
      maxSeconds: 10,
      offline: true,
      autonomous: true,
      assetsDir: assets.assetsRoot,
      nowMs: () => fakeNow,
      extraCandidates: [
        {
          id: "sup:conc",
          label: "Support: Concentrated Effect",
          kind: "support",
          tierHint: "budget",
          deltaDpsPct: 10,
          deltaEhpPct: 0,
          mutation: {
            kind: "support_add",
            groupIndex: 1,
            gemName: "Concentrated Effect",
            level: 20,
            quality: 20,
          },
        },
        {
          id: "sup:brutality",
          label: "Support: Brutality",
          kind: "support",
          tierHint: "budget",
          deltaDpsPct: 6,
          deltaEhpPct: 0,
          mutation: {
            kind: "support_add",
            groupIndex: 1,
            gemName: "Brutality",
            level: 20,
            quality: 20,
          },
        },
      ],
    });

    const parsedTimeout = ExtremeOutputSchema.parse(timedOutRes);
    assert.equal(parsedTimeout.tiers[0]?.converged, false);
    assert.equal(parsedTimeout.convergence.stoppedReason, "max_seconds");
    assert.equal(parsedTimeout.tiers[0]?.selectedCandidates.length, 1);

    // Adjacent-round marginalGainPct: Round 1 adds Concentrated Effect (+10% DPS),
    // Round 2 adds Desert Rune (-0.5% DPS -> 9.5% total), so finalMarginalGainPct = -0.5% (NOT +9.5%)!
    const mockMulti = createStatefulChestWorker({
      initialChestRaw: initialChest,
      baseFireRes: 65,
      baseColdRes: 95,
      failTooltipEval: true,
    });
    const multiRes = await runExtremePipeline(mockMulti.worker, {
      targetSlot: "main",
      profile: "budget",
      overcap: 0,
      chaosFloor: 75,
      maxRounds: 3,
      maxSeconds: 60,
      offline: true,
      autonomous: true,
      assetsDir: assets.assetsRoot,
      extraCandidates: [
        {
          id: "sup:conc",
          label: "Support: Concentrated Effect",
          kind: "support",
          tierHint: "budget",
          deltaDpsPct: 10,
          deltaEhpPct: 0,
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
    const parsedMulti = ExtremeOutputSchema.parse(multiRes);
    assert.equal(parsedMulti.tiers[0]?.stackedDeltaDpsPct, 9.5);
    assert.equal(parsedMulti.convergence.finalMarginalGainPct, -0.5);
    assert.equal(parsedMulti.tiers[0]?.converged, true);
  });

  it("reverts full-socket remediation that introduces an attribute deficit, preserves original rune, and does not deduct budget", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-attr-regress-"));
    try {
      const assets = locatePoe2Assets({});
      const catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
      const desertEntry = catalog.runes.find((r) => r.name === "Desert Rune");
      assert.ok(desertEntry !== undefined);
      const singleRuneDiv = Number(
        (resolveRunePriceEx(desertEntry)[0] / PriceBook.build().divineRateEx).toFixed(3),
      );

      // Full 1-socket chest holds Iron Rune supplying +30 Str (290 + 30 = 320 >= ReqStr 300).
      // Replacing Iron Rune with Desert Rune fixes FireResist (65 -> 77) with small EHP change,
      // but drops Str to 290 (< 300, deficit 0 -> 10), so it MUST be rolled back!
      // Exact 1-rune budgetDiv verifies rolled-back attempt did NOT consume budget (Boots succeeds!).
      const fullChest = [
        "Rarity: RARE",
        "Test Plate",
        "Steel Plate",
        "Sockets: S",
        "Rune: Iron Rune",
        "Implicits: 1",
        "{enchant}{rune}20% increased Armour, Evasion and Energy Shield",
        "+80 to maximum Life",
      ].join("\n");
      const openBoots = [
        "Rarity: RARE",
        "Test Greaves",
        "Steel Greaves",
        "Sockets: S",
        "Implicits: 0",
        "+50 to maximum Life",
      ].join("\n");

      const mock = createStatefulChestWorker({
        initialChestRaw: fullChest,
        initialBootsRaw: openBoots,
        baseFireRes: 65,
        baseColdRes: 95,
        baseStr: 290,
        ironRuneProvidesStr: 30,
        failTooltipEval: true,
      });

      const output = await runExtremePipeline(mock.worker, {
        targetSlot: "main",
        profile: "budget",
        budgetDiv: singleRuneDiv,
        overcap: 0,
        chaosFloor: 75,
        maxRounds: 2,
        maxSeconds: 60,
        outDir: tmpDir,
        offline: true,
        autonomous: true,
        assetsDir: assets.assetsRoot,
      });

      const parsed = ExtremeOutputSchema.parse(output);
      const tier = parsed.tiers[0];
      assert.ok(tier !== undefined);
      assert.ok(
        tier.cliffRemediationNotes.some((n) => n.includes("Str deficit 0 -> 10")),
        "Expected remediation rollback note naming Str deficit regression",
      );
      // Chest remediation MUST NOT be marked SURVIVED; only Boots remediation succeeded within exact 1-rune budget
      assert.equal(tier.selectedCandidates.length, 1);
      assert.equal(tier.selectedCandidates[0]?.slot, "Boots");
      assert.equal(tier.hardFloorsMet, true);

      const exportedXml = fs.readFileSync(tier.exportXmlPath ?? "", "utf8");
      const exportedChest = extractItemRawById(exportedXml, "1");
      const exportedBoots = extractItemRawById(exportedXml, "2");
      assert.equal(countRuneLines(exportedChest, "Iron Rune"), 1);
      assert.equal(countRuneLines(exportedChest, "Desert Rune"), 0);
      assert.equal(countRuneLines(exportedBoots, "Desert Rune"), 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reports converged=false and stoppedReason=max_seconds when the final tier export crosses wall-clock budget on a healthy single-candidate build", async () => {
    const assets = locatePoe2Assets({});
    const initialChest = [
      "Rarity: RARE",
      "Test Plate",
      "Steel Plate",
      "Sockets: S S",
      "Implicits: 0",
      "+80 to maximum Life",
    ].join("\n");

    let fakeNow = 2_000_000;
    const mock = createStatefulChestWorker({
      initialChestRaw: initialChest,
      baseFireRes: 95,
      baseColdRes: 95,
      failTooltipEval: true,
      onExportCode: (xml) => {
        // Cross maxSeconds=10 ONLY on the final tier export (after the sole candidate already applied)
        if (xml.includes("Concentrated Effect")) {
          fakeNow += 15_000;
        }
      },
    });

    const output = await runExtremePipeline(mock.worker, {
      targetSlot: "main",
      profile: "budget",
      overcap: 15,
      chaosFloor: 75,
      maxRounds: 3,
      maxSeconds: 10,
      offline: true,
      autonomous: true,
      assetsDir: assets.assetsRoot,
      nowMs: () => fakeNow,
      extraCandidates: [
        {
          id: "sup:conc",
          label: "Support: Concentrated Effect",
          kind: "support",
          tierHint: "budget",
          deltaDpsPct: 10,
          deltaEhpPct: 0,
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
    const tier = parsed.tiers[0];
    assert.ok(tier !== undefined);
    assert.equal(tier.hardFloorsMet, true);
    assert.equal(tier.roundCount, 1);
    assert.equal(tier.converged, false);
    assert.equal(parsed.convergence.stoppedReason, "max_seconds");
  });

  it("retries a previously reverted socket once another slot commits attribute headroom", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-temp-excl-"));
    try {
      const assets = locatePoe2Assets({});
      const fullChest = [
        "Rarity: RARE",
        "Test Plate",
        "Steel Plate",
        "Sockets: S",
        "Rune: Iron Rune",
        "Implicits: 1",
        "{enchant}{rune}20% increased Armour, Evasion and Energy Shield",
        "+80 to maximum Life",
      ].join("\n");
      const openBoots = [
        "Rarity: RARE",
        "Test Greaves",
        "Steel Greaves",
        "Sockets: S",
        "Implicits: 0",
        "+50 to maximum Life",
      ].join("\n");

      // Both Fire (65) and Cold (65) are below 75%.
      // Pass 1: Body Armour socket #0 swap fails due to Str deficit (320 -> 290), enters tempExcludedSockets;
      // Boots socket #0 then commits Desert Rune (+12% Fire, +40 Str -> 360) and clears tempExcludedSockets.
      // Pass 2: Body Armour socket #0 is retried with Glacial Rune (Str 330 >= 300, Cold 77 >= 75) and succeeds!
      const mock = createStatefulChestWorker({
        initialChestRaw: fullChest,
        initialBootsRaw: openBoots,
        baseFireRes: 65,
        baseColdRes: 65,
        baseStr: 290,
        ironRuneProvidesStr: 30,
        bootsDesertProvidesStr: 40,
        failTooltipEval: true,
      });

      const output = await runExtremePipeline(mock.worker, {
        targetSlot: "main",
        profile: "budget",
        overcap: 0,
        chaosFloor: 75,
        maxRounds: 3,
        maxSeconds: 60,
        outDir: tmpDir,
        offline: true,
        autonomous: true,
        assetsDir: assets.assetsRoot,
      });

      const parsed = ExtremeOutputSchema.parse(output);
      const tier = parsed.tiers[0];
      assert.ok(tier !== undefined);
      assert.ok(tier.cliffRemediationNotes.some((n) => n.includes("Str deficit 0 -> 10")));
      assert.equal(tier.selectedCandidates.length, 2);
      assert.equal(tier.selectedCandidates[0]?.slot, "Boots");
      assert.equal(tier.selectedCandidates[1]?.slot, "Body Armour");
      assert.equal(tier.hardFloorsMet, true);

      const exportedXml = fs.readFileSync(tier.exportXmlPath ?? "", "utf8");
      assert.equal(countRuneLines(extractItemRawById(exportedXml, "2"), "Desert Rune"), 1);
      assert.equal(countRuneLines(extractItemRawById(exportedXml, "1"), "Glacial Rune"), 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
