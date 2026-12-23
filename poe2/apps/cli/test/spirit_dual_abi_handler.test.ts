// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { type AnalyzerWorker, createInMemorySlotHistory } from "@pob4agents/analyzer";
import { isRecord } from "@pob4agents/core";
import { parseRuneInstillCatalog, type RuneInstillCatalog } from "@pob4agents/solvers";
import {
  resolveSpiritQuestAbi,
  runLiveSpiritAudit,
} from "../src/daemon/handlers/rebalance_rune.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = path.resolve(HERE, "../../../../assets/data/rune_instill_catalog.json.gz");

function loadCatalog(): RuneInstillCatalog {
  const raw: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(CATALOG_PATH)).toString("utf8"));
  const res = parseRuneInstillCatalog(raw);
  assert.equal(res.ok, true);
  if (!res.ok) {
    throw new Error("failed to parse rune instill catalog");
  }
  return res.value;
}

function createSpiritMockWorker(opts: {
  readonly configInputs: Readonly<Record<string, unknown>>;
  readonly allocatedNodes: readonly number[];
  readonly level?: number | undefined;
  readonly treeVersion?: string | undefined;
}): { readonly worker: AnalyzerWorker; readonly calledMethods: string[] } {
  const calledMethods: string[] = [];
  const worker: AnalyzerWorker = {
    slotName: "main",
    lastGoodCode: "stub-code",
    hasLoadedBuild: true,
    slotHistory: createInMemorySlotHistory("main", "stub-code"),
    isAlive: () => true,
    getGeneration: () => 1,
    getRequestCount: () => calledMethods.length,
    getCaps: () => ({ cowSnapshot: true }),
    async call(method: string): Promise<Record<string, unknown>> {
      calledMethods.push(method);
      switch (method) {
        case "get_build_info":
          return {
            level: opts.level ?? 90,
            ascendClassName: "Invoker",
            treeVersion: opts.treeVersion ?? "1_0",
          };
        case "get_stats":
          return {
            stats: {
              Life: 2200,
              Mana: 600,
              EnergyShield: 500,
              Spirit: 100,
              SpiritReserved: 0,
              SpiritUnreserved: 100,
            },
          };
        case "list_skills":
          return { mainSocketGroup: 1, groups: [], skillWeaponSets: [] };
        case "list_config":
          return { inputs: opts.configInputs, sections: [] };
        case "get_notes":
          return { text: "" };
        case "get_spirit_breakdown":
          return { entries: [], breakdownReservations: [] };
        case "get_tree_state":
          return { allocatedNodes: [...opts.allocatedNodes] };
        default:
          return {};
      }
    },
  };
  return { worker, calledMethods };
}

describe("live spirit handler dual-ABI quest detection", () => {
  it("routes v0.27.0 engines (no Data/QuestRewards.lua) through tree_nodes even with non-empty unrelated configFlags", async () => {
    const tmpEngine = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-abi-v0270-"));
    try {
      fs.mkdirSync(path.join(tmpEngine, "PoE2", "Data"), { recursive: true });
      assert.equal(resolveSpiritQuestAbi(tmpEngine, "1_0"), "tree_nodes");
      assert.equal(resolveSpiritQuestAbi(tmpEngine, "0_5"), "quest_rewards_lua");

      // Legacy 0_x treeVersion on a v0.27 engine dir must NOT probe 1.0 hardcoded tree nodes
      const legacyTreeCase = createSpiritMockWorker({
        configInputs: { enemyIsBoss: "Pinnacle" },
        allocatedNodes: [],
        treeVersion: "0_5",
      });
      const legacyTreeOut = await runLiveSpiritAudit(legacyTreeCase.worker, {
        target: "main",
        metric: "CombinedDPS",
        fullRepack: false,
        catalog: loadCatalog(),
        engineDir: tmpEngine,
      });
      assert.equal(legacyTreeCase.calledMethods.includes("get_tree_state"), false);
      assert.deepEqual(legacyTreeOut.missingCampaignSpirit, []);
      assert.equal(legacyTreeOut.missingSpiritCommand, undefined);

      const { worker, calledMethods } = createSpiritMockWorker({
        configInputs: { enemyIsBoss: "Pinnacle", conditionKilledRecently: true },
        allocatedNodes: [46213], // Act 1 +30 allocated; Act 3 (+30), Act 5 (+40), Logbook #7753 (+10) missing
      });
      const out = await runLiveSpiritAudit(worker, {
        target: "main",
        metric: "CombinedDPS",
        fullRepack: false,
        catalog: loadCatalog(),
        engineDir: tmpEngine,
      });

      assert.equal(calledMethods.includes("get_tree_state"), true);
      assert.equal(out.missingSpiritCommand, undefined);
      assert.ok(Array.isArray(out.missingCampaignSpirit));
      const missing = out.missingCampaignSpirit
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .map((item) => ({
          configVar: typeof item.configVar === "string" ? item.configVar : "",
          spiritGain: typeof item.spiritGain === "number" ? item.spiritGain : 0,
        }));
      assert.equal(missing.length, 2);
      assert.equal(
        missing.reduce((acc, q) => acc + q.spiritGain, 0),
        70,
      );
      assert.equal(
        missing.some((q) => q.configVar === "QuestFlagRewardPassiveLogbookQuestRune3Used"),
        false,
      );
      assert.ok(Array.isArray(out.optionalLogbookSpirit));
      const logbookMissing = out.optionalLogbookSpirit
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .map((item) => ({
          configVar: typeof item.configVar === "string" ? item.configVar : "",
          spiritGain: typeof item.spiritGain === "number" ? item.spiritGain : 0,
        }));
      assert.equal(logbookMissing.length, 1);
      assert.equal(logbookMissing[0]?.configVar, "QuestFlagRewardPassiveLogbookQuestRune3Used");
      assert.equal(logbookMissing[0]?.spiritGain, 10);
    } finally {
      fs.rmSync(tmpEngine, { recursive: true, force: true });
    }
  });

  it("keeps v0.26.0 engines (with Data/QuestRewards.lua) on legacy config ABI without falsely flagging #7753", async () => {
    const tmpEngine = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-abi-v0260-"));
    try {
      const dataDir = path.join(tmpEngine, "PoE2", "Data");
      fs.mkdirSync(dataDir, { recursive: true });
      const act1Key = "questAct 1FreythornKing In The Mists";
      const act3Key = "questAct 3Azak BogIgnagduk";
      const interludeKey = "questInterlude 3Kriar VillageLythara";
      fs.writeFileSync(
        path.join(dataDir, "QuestRewards.lua"),
        `return { Quests = { { Act = 1, Area = "Freythorn", Type = "Spirit", Stat = "+30 to Spirit", useConfig = true, Key = "${act1Key}" } } }\n`,
        "utf8",
      );
      assert.equal(resolveSpiritQuestAbi(tmpEngine), "quest_rewards_lua");
      assert.equal(
        resolveSpiritQuestAbi(path.join(tmpEngine, "nonexistent-mock-engine")),
        "quest_rewards_lua",
      );

      // Empty campaign flags on v0.26.0 must stay empty (never fall back to tree nodes / #7753)
      const emptyCase = createSpiritMockWorker({
        configInputs: { enemyIsBoss: "Pinnacle" },
        allocatedNodes: [],
      });
      const emptyOut = await runLiveSpiritAudit(emptyCase.worker, {
        target: "main",
        metric: "CombinedDPS",
        fullRepack: false,
        catalog: loadCatalog(),
        engineDir: tmpEngine,
      });
      assert.equal(emptyCase.calledMethods.includes("get_tree_state"), false);
      assert.deepEqual(emptyOut.missingCampaignSpirit, []);
      assert.equal(emptyOut.missingSpiritCommand, undefined);

      // Explicit false campaign flag on v0.26.0 reports legacy quest + configVars command
      const missingCase = createSpiritMockWorker({
        configInputs: {
          [act1Key]: false,
          [act3Key]: true,
          [interludeKey]: true,
        },
        allocatedNodes: [],
      });
      const missingOut = await runLiveSpiritAudit(missingCase.worker, {
        target: "main",
        metric: "CombinedDPS",
        fullRepack: false,
        catalog: loadCatalog(),
        engineDir: tmpEngine,
      });
      assert.ok(Array.isArray(missingOut.missingCampaignSpirit));
      const missing = missingOut.missingCampaignSpirit
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .map((item) => ({
          configVar: typeof item.configVar === "string" ? item.configVar : "",
          spiritGain: typeof item.spiritGain === "number" ? item.spiritGain : 0,
        }));
      assert.equal(missing.length, 1);
      assert.equal(missing[0]?.configVar, act1Key);
      assert.equal(missing[0]?.spiritGain, 30);
      assert.equal(typeof missingOut.missingSpiritCommand, "string");
      assert.ok(String(missingOut.missingSpiritCommand).includes(act1Key));
    } finally {
      fs.rmSync(tmpEngine, { recursive: true, force: true });
    }
  });

  it("prefers tree_nodes ABI over orphaned Data/QuestRewards.lua on upgraded v0.27.0 engines", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-abi-orphan-"));
    const legacyQuestLua =
      'return { Quests = { { Act = 1, Area = "Freythorn", Type = "Spirit", Stat = "+30 to Spirit", useConfig = true } } }\n';
    try {
      // 1. Native TreeData/1_0/tree.lua with isQuestReward + orphaned Data/QuestRewards.lua
      const treeAndOrphanDir = path.join(tmpRoot, "tree-and-orphan");
      fs.mkdirSync(path.join(treeAndOrphanDir, "PoE2", "Data"), { recursive: true });
      fs.mkdirSync(path.join(treeAndOrphanDir, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(treeAndOrphanDir, "PoE2", "Data", "QuestRewards.lua"),
        legacyQuestLua,
        "utf8",
      );
      fs.writeFileSync(
        path.join(treeAndOrphanDir, "PoE2", "TreeData", "1_0", "tree.lua"),
        [
          "return {",
          "  nodes = {",
          '    [7753] = { name = "Uhtred\'s Boon", stringId = "QuestFlagRewardPassiveLogbookQuestRune3Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+10 to Spirit" } },',
          '    [46213] = { name = "Gembloom Skull", stringId = "QuestFlagRewardPassiveSpiritDraught1Used", isFreeAllocate = true, isQuestReward = true, stats = { [1] = "+30 to Spirit" } },',
          "  },",
          "}",
        ].join("\n"),
        "utf8",
      );
      assert.equal(resolveSpiritQuestAbi(treeAndOrphanDir, "1_0"), "tree_nodes");
      assert.equal(resolveSpiritQuestAbi(treeAndOrphanDir), "tree_nodes");

      const { worker, calledMethods } = createSpiritMockWorker({
        configInputs: { enemyIsBoss: "Pinnacle" },
        allocatedNodes: [46213],
      });
      const out = await runLiveSpiritAudit(worker, {
        target: "main",
        metric: "CombinedDPS",
        fullRepack: false,
        catalog: loadCatalog(),
        engineDir: treeAndOrphanDir,
      });
      assert.equal(calledMethods.includes("get_tree_state"), true);
      assert.equal(out.missingSpiritCommand, undefined);
      assert.ok(Array.isArray(out.missingCampaignSpirit));
      assert.equal(out.missingCampaignSpirit.length, 2);
      assert.ok(Array.isArray(out.optionalLogbookSpirit));
      assert.equal(out.optionalLogbookSpirit.length, 1);

      // 2. manifest.xml >= 0.27.0 + orphaned Data/QuestRewards.lua (without native tree.lua)
      const manifestAndOrphanDir = path.join(tmpRoot, "manifest-and-orphan");
      fs.mkdirSync(path.join(manifestAndOrphanDir, "PoE2", "Data"), { recursive: true });
      fs.writeFileSync(
        path.join(manifestAndOrphanDir, "PoE2", "manifest.xml"),
        '<?xml version="1.0" encoding="UTF-8"?>\n<PoBVersion><Version number="0.27.0" /></PoBVersion>\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(manifestAndOrphanDir, "PoE2", "Data", "QuestRewards.lua"),
        legacyQuestLua,
        "utf8",
      );
      assert.equal(resolveSpiritQuestAbi(manifestAndOrphanDir, "1_0"), "tree_nodes");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
