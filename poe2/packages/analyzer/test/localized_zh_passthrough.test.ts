// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import { EMPTY_COOKBOOK_RUNTIME_BUNDLE } from "@pob4agents/game-data";
import { captureDigest, compactDigestSummary } from "@pob4agents/lua-bridge";
import { UnsupportedModsAuditSchema } from "@pob4agents/schema";
import {
  detectDuplicateFreeSpiritGroups,
  parseEngineSpiritReservations,
  pruneNodes,
  rankWheels,
} from "@pob4agents/solvers";
import { normalizeTreeSpecEntries } from "../src/build_sets_snapshot.js";
import {
  buildSummary,
  compareBuilds,
  diagnoseBuild,
  discoverRuntimeTreeTopology,
  inspectAllocatedTree,
  topologyToTreeGraph,
  triageRedTextProbe,
} from "../src/index.js";
import type { AnalyzerWorker } from "../src/worker_adapter.js";

function makeStubWorker(
  handler: (method: string, params: Readonly<Record<string, unknown>>) => Record<string, unknown>,
  locale?: string | undefined,
): AnalyzerWorker {
  return {
    slotName: "main",
    lastGoodCode: null,
    hasLoadedBuild: true,
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => 0,
    getCaps: () => ({ cowSnapshot: true, treeTopology: true }),
    ...(locale !== undefined ? { getLocale: () => locale } : {}),
    async call(method, params) {
      return handler(method, params ?? {});
    },
    async callBatch(calls) {
      return calls.map((c) => handler(c.method, c.params ?? {}));
    },
  };
}

describe("analyzer and solver *Zh passthrough contracts", () => {
  it("passes classNameZh/ascendClassNameZh through inspectAllocatedTree and nodePower in diagnoseBuild", async () => {
    const worker = makeStubWorker((method) => {
      switch (method) {
        case "get_tree_state":
          return { allocatedNodes: [1, 2], overrides: {} };
        case "get_build_info":
          return {
            classId: 1,
            className: "Witch",
            classNameZh: "女巫",
            ascendClassName: "Infernalist",
            ascendClassNameZh: "驱炎使",
            level: 95,
            treeVersion: "0_5",
            points: { used: 2 },
          };
        case "get_stats":
          return { stats: { CombinedDPS: 50000, TotalEHP: 20000, Life: 2500, Spirit: 120 } };
        case "deep_audit_probe":
          return {
            resists: {
              Fire: { final: 75, total: 95, cap: 75, overcapBuffer: 20, capped: true },
              Cold: { final: 75, total: 95, cap: 75, overcapBuffer: 20, capped: true },
              Lightning: { final: 75, total: 95, cap: 75, overcapBuffer: 20, capped: true },
              Chaos: { final: 20, total: 20, cap: 75, overcapBuffer: -55, capped: false },
            },
            spirit: { total: 120, unreserved: 60, overloaded: false, reservations: [] },
            weaponSetSwapAudit: { checked: false },
          };
        case "eval_honest_dehydration":
          return { scenarios: {}, dpsInflationRatio: 1, ehpInflationRatio: 1 };
        case "red_text_probe":
          return {
            items: [],
            passives: [],
            customMods: [],
            unsimulatedSkills: [],
            foxIdolUnsimulated: [],
          };
        case "node_power":
          return {
            stat: "CombinedDPS",
            classId: 1,
            className: "Witch",
            classNameZh: "女巫",
            report: [
              {
                id: 3,
                name: "Heart of Thunder",
                nameZh: "雷霆之心",
                allocated: false,
                power: 1200,
              },
            ],
          };
        default:
          return {};
      }
    });

    const tree = await inspectAllocatedTree(worker);
    assert.equal(tree.className, "Witch");
    assert.equal(tree.classNameZh, "女巫");
    assert.equal(tree.ascendClassName, "Infernalist");
    assert.equal(tree.ascendClassNameZh, "驱炎使");

    const diag = await diagnoseBuild(worker, { includeNodePower: true });
    assert.equal(diag.nodePower?.className, "Witch");
    assert.equal(diag.nodePower?.classNameZh, "女巫");
    assert.ok(Array.isArray(diag.nodePower?.topNodes));
    const first = diag.nodePower?.topNodes[0];
    assert.equal(first?.nameZh, "雷霆之心");
  });

  it("preserves sourceNameZh in triageRedTextProbe without altering gateKey and passes strict Zod schema", () => {
    const baseProbe = {
      activeWeaponSet: 1,
      items: [
        {
          slot: "Belt",
          itemId: 1,
          itemName: "Mageblood, Heavy Belt",
          rarity: "UNIQUE",
          inWeaponSetActive: true,
          line: "Magic Utility Flasks are counted as constantly active instead",
        },
      ],
      passives: [
        {
          nodeId: 42,
          dn: "Altered Flesh",
          nodeType: "Notable",
          ascendancyName: "Infernalist",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "20% of Cold Damage from Hits taken as Fire Damage instead",
        },
      ],
      unsimulatedSkills: [
        {
          skillName: "Tempest Bell",
          isMainGroup: true,
          issue: "#2123",
          reason: "Bell overlap is not simulated.",
        },
      ],
    };

    const zhProbe = {
      ...baseProbe,
      items: [{ ...baseProbe.items[0], itemNameZh: "魔血, 重革腰带" }],
      passives: [{ ...baseProbe.passives[0], dnZh: "异变血肉", ascendancyNameZh: "驱炎使" }],
      unsimulatedSkills: [{ ...baseProbe.unsimulatedSkills[0], skillNameZh: "风暴之钟" }],
    };

    const auditEn = triageRedTextProbe(baseProbe, {
      cookbookBundle: EMPTY_COOKBOOK_RUNTIME_BUNDLE,
    });
    const auditZh = triageRedTextProbe(zhProbe, {
      cookbookBundle: EMPTY_COOKBOOK_RUNTIME_BUNDLE,
    });

    assert.equal(auditZh.gate.gateKey, auditEn.gate.gateKey);
    const parsedZh = UnsupportedModsAuditSchema.parse(auditZh);
    const bySource = new Map(parsedZh.coreSuspects.map((e) => [e.sourceName, e.sourceNameZh]));
    assert.equal(bySource.get("Mageblood, Heavy Belt"), "魔血, 重革腰带");
    assert.equal(bySource.get("Infernalist: Altered Flesh"), "驱炎使: 异变血肉");
    assert.equal(bySource.get("Tempest Bell"), "风暴之钟");
    assert.ok(parsedZh.confirmPrompts[0]?.includes("魔血, 重革腰带"));
  });

  it("carries node nameZh through discoverRuntimeTreeTopology, rankWheels, and pruneNodes", async () => {
    const worker = makeStubWorker((method) => {
      if (method === "get_tree_topology") {
        return {
          treeVersion: "0_5",
          nodes: [
            {
              id: 1,
              name: "Start",
              type: "ClassStart",
              x: 0,
              y: 0,
              isClassStart: true,
              group: 1,
              stats: [],
              neighbors: [2],
            },
            {
              id: 2,
              name: "Spell Damage",
              nameZh: "法术伤害",
              type: "Normal",
              x: 10,
              y: 0,
              group: 2,
              stats: [],
              neighbors: [1, 3],
            },
            {
              id: 3,
              name: "Heart of Thunder",
              nameZh: "雷霆之心",
              type: "Notable",
              x: 20,
              y: 0,
              isNotable: true,
              group: 10,
              stats: [],
              neighbors: [2],
            },
          ],
        };
      }
      return {};
    });

    const topo = await discoverRuntimeTreeTopology(worker);
    const { graph } = topologyToTreeGraph(topo);
    const wheels = rankWheels({
      graph,
      allocatedIds: [1, 2],
      metricName: "CombinedDPS",
      nodeMetricGain: new Map([[3, 500]]),
    });
    assert.equal(wheels.length, 1);
    assert.deepEqual(wheels[0]?.notableNames, ["Heart of Thunder"]);
    assert.deepEqual(wheels[0]?.notableNamesZh, ["雷霆之心"]);

    const pruned = pruneNodes({
      graph,
      allocatedIds: [1, 2],
      characterLevel: 90,
      metricName: "CombinedDPS",
      nodeMetricLoss: new Map([[2, 10]]),
    });
    assert.equal(pruned.length, 1);
    assert.equal(pruned[0]?.name, "Spell Damage");
    assert.equal(pruned[0]?.nameZh, "法术伤害");
  });

  it("preserves nameZh and skillNameZh in Spirit reservation breakdown and duplicate detection", () => {
    const parsed = parseEngineSpiritReservations([
      {
        groupIndex: 1,
        label: "Herald of Ice",
        labelZh: "寒冰之捷",
        name: "Herald of Ice",
        nameZh: "寒冰之捷",
        reservedFlat: 30,
        totalGroupReservedFlat: 30,
        noReservation: false,
      },
      {
        groupIndex: 2,
        label: "Herald of Ice",
        labelZh: "寒冰之捷",
        name: "Herald of Ice",
        nameZh: "寒冰之捷",
        reservedFlat: 0,
        noReservation: true,
        fromItem: true,
        sourceSlot: "Amulet",
      },
    ]);
    assert.equal(parsed[0]?.nameZh, "寒冰之捷");
    const dups = detectDuplicateFreeSpiritGroups(parsed, -10);
    assert.equal(dups.length, 1);
    assert.equal(dups[0]?.skillName, "Herald of Ice");
    assert.equal(dups[0]?.skillNameZh, "寒冰之捷");
  });

  it("normalizes untranslated 1.0 ascendancies in tree specs across zh-CN, zh-TW, and en", () => {
    const rawSpecs = [
      {
        index: 1,
        title: "1.0 Duelist",
        treeVersion: "1_0",
        className: "Duelist",
        classNameZh: "决斗者",
        ascendClassName: "Master at Arms",
        ascendClassNameZh: "Master at Arms",
      },
      {
        index: 2,
        title: "1.0 Shadow",
        treeVersion: "1_0",
        className: "Shadow",
        classNameZh: "Shadow",
        ascendClassName: "Infiltrator",
        ascendClassNameZh: "Infiltrator",
      },
    ];
    const cnSpecs = normalizeTreeSpecEntries(rawSpecs, 1, "zh-CN");
    assert.equal(cnSpecs[0]?.classNameZh, "决斗者");
    assert.equal(cnSpecs[0]?.ascendClassNameZh, "武器大师");
    assert.equal(cnSpecs[1]?.classNameZh, "暗影");
    assert.equal(cnSpecs[1]?.ascendClassNameZh, "潜行者");

    const twSpecs = normalizeTreeSpecEntries(rawSpecs, 1, "zh-TW");
    assert.equal(twSpecs[0]?.classNameZh, "決鬥者");
    assert.equal(twSpecs[0]?.ascendClassNameZh, "武器大師");
    assert.equal(twSpecs[1]?.classNameZh, "暗影");
    assert.equal(twSpecs[1]?.ascendClassNameZh, "潛行者");

    const enSpecs = normalizeTreeSpecEntries(rawSpecs, 1, "en");
    assert.equal(enSpecs[0]?.ascendClassNameZh, undefined);
    assert.equal(enSpecs[1]?.classNameZh, undefined);

    // Unspecified locale also avoids fabricating Chinese onto English-only spec rows
    const unspecifiedSpecs = normalizeTreeSpecEntries(
      [{ index: 1, className: "Duelist", ascendClassName: "Master at Arms" }],
      1,
    );
    assert.equal(unspecifiedSpecs[0]?.classNameZh, undefined);
    assert.equal(unspecifiedSpecs[0]?.ascendClassNameZh, undefined);
  });

  it("never injects Chinese into English/unspecified digests and omits classNameZh when className is missing", async () => {
    const enWorker = makeStubWorker((method) => {
      if (method === "get_build_info") {
        return { level: 90, classId: 3, className: "Duelist", ascendClassName: "Master at Arms" };
      }
      if (method === "get_stats") {
        return { stats: { CombinedDPS: 10000, TotalEHP: 5000, Life: 1200, Spirit: 100 } };
      }
      return {};
    });
    const enDigest = await captureDigest(enWorker);
    assert.equal(enDigest.buildInfo.classNameZh, undefined);
    assert.equal(enDigest.buildInfo.ascendClassNameZh, undefined);

    const compactDefault = compactDigestSummary(enDigest);
    assert.ok(isRecord(compactDefault.build));
    assert.equal(compactDefault.build.classNameZh, undefined);
    assert.equal(compactDefault.build.ascendClassNameZh, undefined);

    const compactEn = compactDigestSummary(enDigest, "en");
    assert.ok(isRecord(compactEn.build));
    assert.equal(compactEn.build.classNameZh, undefined);
    assert.equal(compactEn.build.ascendClassNameZh, undefined);

    const compactCn = compactDigestSummary(enDigest, "zh-CN");
    assert.ok(isRecord(compactCn.build));
    assert.equal(compactCn.build.classNameZh, "决斗者");
    assert.equal(compactCn.build.ascendClassNameZh, "武器大师");

    // Missing className in zh-CN worker must keep classNameZh undefined rather than emitting "Unknown"
    const missingClassXml =
      '<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="90"/><Tree activeSpec="1"><Spec treeVersion="1_0" nodes="1"/></Tree><Items activeItemSet="1"><ItemSet id="1"/></Items></PathOfBuilding2>';
    const missingClassWorker = makeStubWorker((method) => {
      switch (method) {
        case "get_build_info":
          return { level: 90, treeVersion: "1_0", points: { used: 1 } };
        case "get_stats":
          return { stats: { CombinedDPS: 1000, TotalEHP: 1000, Life: 500, Spirit: 50 } };
        case "get_tree_state":
          return { allocatedNodes: [1], overrides: {} };
        case "save_xml":
          return { xml: missingClassXml };
        case "export_code":
          return { code: xmlToShareCode(missingClassXml) };
        default:
          return {};
      }
    }, "zh-CN");

    const sumMissing = await buildSummary(missingClassWorker);
    assert.equal(sumMissing.build.className, "Unknown");
    assert.equal(sumMissing.build.classNameZh, undefined);

    const treeMissing = await inspectAllocatedTree(missingClassWorker);
    assert.equal(treeMissing.className, "Unknown");
    assert.equal(treeMissing.classNameZh, undefined);

    const cmpMissing = await compareBuilds(missingClassWorker, { refXml: missingClassXml });
    assert.equal(cmpMissing.main.className, "Unknown");
    assert.equal(cmpMissing.main.classNameZh, undefined);
    assert.equal(cmpMissing.ref.className, "Unknown");
    assert.equal(cmpMissing.ref.classNameZh, undefined);
  });

  it("localizes untranslated 1.0 ascendancyNameZh in triageRedTextProbe while keeping English probes clean", () => {
    const probe10 = {
      activeWeaponSet: 1,
      items: [],
      passives: [
        {
          nodeId: 9001,
          dn: "Weapon Mastery",
          dnZh: "武器精通",
          nodeType: "Notable",
          ascendancyName: "Master at Arms",
          ascendancyNameZh: "Master at Arms",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Triggers an unsupported 1.0 weapon swap stance bonus",
        },
      ],
      unsimulatedSkills: [],
    };
    const auditCn = triageRedTextProbe(probe10, {
      cookbookBundle: EMPTY_COOKBOOK_RUNTIME_BUNDLE,
      lang: "zh-CN",
    });
    assert.equal(auditCn.coreSuspects[0]?.sourceNameZh, "武器大师: 武器精通");

    const auditTw = triageRedTextProbe(probe10, {
      cookbookBundle: EMPTY_COOKBOOK_RUNTIME_BUNDLE,
      lang: "zh-TW",
    });
    assert.equal(auditTw.coreSuspects[0]?.sourceNameZh, "武器大師: 武器精通");

    const enProbe10 = {
      activeWeaponSet: 1,
      items: [],
      passives: [
        {
          nodeId: 9001,
          dn: "Weapon Mastery",
          nodeType: "Notable",
          ascendancyName: "Master at Arms",
          allocMode: 0,
          activeWeaponSet: 1,
          line: "Triggers an unsupported 1.0 weapon swap stance bonus",
        },
      ],
      unsimulatedSkills: [],
    };
    const auditEn = triageRedTextProbe(enProbe10, {
      cookbookBundle: EMPTY_COOKBOOK_RUNTIME_BUNDLE,
      lang: "en",
    });
    assert.equal(auditEn.coreSuspects[0]?.sourceNameZh, undefined);
  });
});
