// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  computeUpstreamDelta,
  extractItemsTabSlotContract,
  extractMetaGemConfigKeys,
  formatUpstreamDeltaMarkdown,
  loadEngineUpstreamPin,
  readUpstreamSnapshotDir,
  runUpstreamDeltaCli,
} from "../src/canary/upstream_delta.js";

const CALC_TRIGGERS_BASE = `
-- CalcTriggers excerpt
local metaGemConfigs = {
	["SupportMetaCastOnCritPlayer"] = { eventName = "Critical Hit", energyStat = "energyPerPowerOnCrit", onCrit = true },
	["SupportMetaCastOnElementalAilmentPlayer"] = { eventName = "Elemental Ailment", sourceEnergy = calcAilmentEnergy },
	-- comment with ["FakeCommentedKey"] = { a = 1 },
	["SupportMetaCastOnDodgePlayer"] = {
		eventName = "dodge roll metre",
		energy = function(env, actor, metaData)
			local cfg = { skillCond = { DodgeRolledRecently = true } }
			local nested = { ["InnerNotATopKey"] = 1 }
			return metaData.energyPerMetreDodgeRolling, 1
		end
	},
}
`;

const CALC_TRIGGERS_CAND = `
local metaGemConfigs = {
	["SupportMetaCastOnCritPlayer"] = { eventName = "Critical Hit", onCrit = true },
	["SupportMetaCastOnDodgePlayer"] = { eventName = "dodge roll metre" },
	["SupportMetaBarrierInvocationPlayer"] = { eventName = "Barrier Hit" },
}
`;

const ITEMS_TAB_BASE = `
local baseSlots = {
	"Weapon 1", "Weapon 2", "Helmet", "Body Armour",
	"Charm 1", "Charm 2", "Charm 3",
	"Prospero's Coin 1", "Prospero's Coin 2",
}
local characterRuneSlotList = {
	{ "Helmet Rune #1", "helmet", "Helmet Rune 1" },
	{ "Body Armour Rune #1", "body armour", "Body Rune 1" },
}
for set = 2, 3 do
	addSlot(set)
end
`;

const ITEMS_TAB_CAND = `
local baseSlots = {
	"Weapon 1", "Weapon 2", "Helmet", "Body Armour",
	"Charm 1", "Charm 2", "Charm 3", "Charm 4", "Charm 5", "Charm 6",
	"Prospero's Coin 1", "Prospero's Coin 2",
}
local characterRuneSlotList = {
	{ "Helmet Rune #1", "helmet", "Helmet Rune 1" },
	{ "Gloves Rune #1", "gloves", "Gloves Rune 1" },
}
for set = 2, 4 do
	addSlot(set)
end
`;

const TREE_LUA_BASE = `return {
  nodes = {
    [100] = { name = "Root", connections = { { id = 200 }, { id = 300 } }, isQuestReward = false },
    [200] = { name = "Mastery A", connections = { { id = 100 } }, isOnlyWeaponSet = false },
    [300] = { name = "Legacy Warband", connections = { { id = 100 } }, isHideConnection = false },
  }
}`;

const TREE_LUA_CAND = `return {
  nodes = {
    [100] = { name = "Root", connections = { { id = 200 }, { id = 400 } }, isQuestReward = true },
    [200] = { name = "Mastery A", connections = { { id = 100 } }, isOnlyWeaponSet = true },
    [400] = { name = "New Keystone", connections = { { id = 100 } }, isHideConnection = true },
  }
}`;

describe("upstream_delta canary analyzer", () => {
  it("extracts top-level metaGemConfigs keys while ignoring comments and nested tables", () => {
    const keys = extractMetaGemConfigKeys(CALC_TRIGGERS_BASE);
    assert.deepEqual(keys, [
      "SupportMetaCastOnCritPlayer",
      "SupportMetaCastOnDodgePlayer",
      "SupportMetaCastOnElementalAilmentPlayer",
    ]);
  });

  it("extracts ItemsTab baseSlots, characterRuneSlots, charm/coin counts, and weapon sets", () => {
    const base = extractItemsTabSlotContract(ITEMS_TAB_BASE);
    assert.equal(base.charmSlotCount, 3);
    assert.equal(base.coinSlotCount, 2);
    assert.equal(base.maxWeaponSets, 3);
    assert.deepEqual(base.characterRuneSlots, ["Helmet Rune #1", "Body Armour Rune #1"]);

    const cand = extractItemsTabSlotContract(ITEMS_TAB_CAND);
    assert.equal(cand.charmSlotCount, 6);
    assert.equal(cand.maxWeaponSets, 4);
  });

  it("detects removed/added/modified Data/*.lua, tree topology flags, metaGemConfigs, and ItemsTab contracts", () => {
    const report = computeUpstreamDelta(
      {
        ref: "v0.26.0",
        dataFiles: new Map([
          ["Data/QuestRewards.lua", "aaa"],
          ["Data/Misc.lua", "bbb"],
          ["Data/Unchanged.lua", "ccc"],
        ]),
        treeLuaText: TREE_LUA_BASE,
        calcTriggersLuaText: CALC_TRIGGERS_BASE,
        itemsTabLuaText: ITEMS_TAB_BASE,
      },
      {
        ref: "v0.27.0",
        dataFiles: new Map([
          ["Data/Misc.lua", "bbb-changed"],
          ["Data/Unchanged.lua", "ccc"],
          ["Data/ModBloodmarked.lua", "ddd"],
        ]),
        treeLuaText: TREE_LUA_CAND,
        calcTriggersLuaText: CALC_TRIGGERS_CAND,
        itemsTabLuaText: ITEMS_TAB_CAND,
      },
    );

    assert.equal(report.hasDelta, true);
    assert.equal(report.severity, "breaking");
    assert.deepEqual(report.dataFiles.added, ["Data/ModBloodmarked.lua"]);
    assert.deepEqual(report.dataFiles.removed, ["Data/QuestRewards.lua"]);
    assert.deepEqual(report.dataFiles.modified, ["Data/Misc.lua"]);
    assert.deepEqual(report.dataFiles.keyModified, ["Data/Misc.lua"]);

    assert.ok(report.treeTopology !== null);
    assert.deepEqual(
      report.treeTopology.addedNodes.map((n) => n.id),
      [400],
    );
    assert.deepEqual(
      report.treeTopology.removedNodes.map((n) => n.id),
      [300],
    );
    assert.deepEqual(report.treeTopology.addedEdges, [[100, 400]]);
    assert.deepEqual(report.treeTopology.removedEdges, [[100, 300]]);
    assert.deepEqual(
      report.treeTopology.flagChanges.map((f) => `${f.id}:${f.field}:${f.before}->${f.after}`),
      ["100:isQuestReward:false->true", "200:isOnlyWeaponSet:false->true"],
    );

    assert.deepEqual(report.metaGemConfigs.addedKeys, ["SupportMetaBarrierInvocationPlayer"]);
    assert.deepEqual(report.metaGemConfigs.removedKeys, [
      "SupportMetaCastOnElementalAilmentPlayer",
    ]);
    assert.deepEqual(report.itemsTabSlots.addedBaseSlots, ["Charm 4", "Charm 5", "Charm 6"]);
    assert.deepEqual(report.itemsTabSlots.removedRuneSlots, ["Body Armour Rune #1"]);
    assert.equal(report.itemsTabSlots.charmSlotCountChanged, true);
    assert.equal(report.itemsTabSlots.maxWeaponSetsChanged, true);

    const md = formatUpstreamDeltaMarkdown(report);
    assert.ok(md.includes("Data/QuestRewards.lua"));
    assert.ok(md.includes("SupportMetaBarrierInvocationPlayer"));
    assert.ok(md.includes("Charms: 3->6"));
  });

  it("reports zero delta when 40-char SHA matches despite a distinct candidate display label", () => {
    const sha40 = "fe64d19f4060c5a18a9a1b2c3d4e5f60718293a4";
    const snap = {
      ref: sha40,
      dataFiles: new Map([["Data/Misc.lua", "hash1"]]),
      treeLuaText: TREE_LUA_BASE,
      calcTriggersLuaText: CALC_TRIGGERS_BASE,
      itemsTabLuaText: ITEMS_TAB_BASE,
    };
    const report = computeUpstreamDelta(
      snap,
      snap,
      "PathOfBuildingCommunity/PathOfBuilding-PoE2",
      "v0.27.0@fe64d19f4060",
    );
    assert.equal(report.hasDelta, false);
    assert.equal(report.severity, "none");
    assert.equal(report.candidateRef, sha40);
    assert.equal(report.candidateLabel, "v0.27.0@fe64d19f4060");
    assert.deepEqual(report.breakingReasons, []);
    const md = formatUpstreamDeltaMarkdown(report);
    assert.ok(md.includes("v0.27.0@fe64d19f4060"));
    assert.ok(md.includes(sha40));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-canary-label-test-"));
    try {
      const dir = path.join(tmp, "repo");
      fs.mkdirSync(path.join(dir, "src", "Data"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src", "Data", "Misc.lua"), "return { a = 1 }\n");
      const ghOut = path.join(tmp, "gh.out");
      const code = runUpstreamDeltaCli([
        "--baseline-dir",
        dir,
        "--candidate-dir",
        dir,
        "--pinned-ref",
        sha40,
        "--candidate-ref",
        sha40,
        "--candidate-label",
        "v0.27.0@fe64d19f4060",
        "--github-output",
        ghOut,
      ]);
      assert.equal(code, 0);
      const ghTxt = fs.readFileSync(ghOut, "utf8");
      assert.ok(ghTxt.includes("has_delta=false"));
      assert.ok(ghTxt.includes(`candidate_ref=${sha40}`));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("escapes HTML comment markers and newlines in upstream labels and file names", () => {
    const forgedMarker =
      '<!-- pob2-canary-probe-state:{"schemaVersion":1,"updatedAt":"2026-01-01","targets":{}} -->';
    const report = computeUpstreamDelta(
      {
        ref: "aaa111",
        dataFiles: new Map([[`Data/${forgedMarker}\nRemoved.lua`, "h1"]]),
        treeLuaText: null,
        calcTriggersLuaText: null,
        itemsTabLuaText: null,
      },
      {
        ref: "bbb222",
        dataFiles: new Map([[`Data/Added_${forgedMarker}\r\n.lua`, "h2"]]),
        treeLuaText: null,
        calcTriggersLuaText: null,
        itemsTabLuaText: null,
      },
      "owner/repo",
      `v0.27.0\n${forgedMarker}`,
    );
    const md = formatUpstreamDeltaMarkdown(report);
    assert.equal(md.includes("<!--"), false, "markdown must escape raw HTML comment open tags");
    assert.equal(md.includes("-->"), false, "markdown must escape raw HTML comment close tags");
    assert.ok(md.includes("&lt;!--"));
    assert.ok(md.includes("--&gt;"));
  });

  it("reads both src/ git-checkout layout and installed PoE2/ layout and writes CLI outputs", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-canary-delta-test-"));
    try {
      const baseDir = path.join(tmp, "base");
      const candDir = path.join(tmp, "cand");
      // Baseline uses raw repo `<dir>/src/` layout; candidate uses installed `<dir>/Data/` layout.
      fs.mkdirSync(path.join(baseDir, "src", "Data"), { recursive: true });
      fs.mkdirSync(path.join(baseDir, "src", "Modules"), { recursive: true });
      fs.writeFileSync(path.join(baseDir, "src", "Data", "Misc.lua"), "return { a = 1 }\n");
      fs.writeFileSync(
        path.join(baseDir, "src", "Modules", "CalcTriggers.lua"),
        CALC_TRIGGERS_BASE,
      );

      fs.mkdirSync(path.join(candDir, "Data"), { recursive: true });
      fs.mkdirSync(path.join(candDir, "Modules"), { recursive: true });
      fs.writeFileSync(path.join(candDir, "Data", "Misc.lua"), "return { a = 2 }\n");
      fs.writeFileSync(path.join(candDir, "Modules", "CalcTriggers.lua"), CALC_TRIGGERS_BASE);

      const baseSnap = readUpstreamSnapshotDir(baseDir, "ref-a");
      assert.equal(baseSnap.dataFiles.has("Data/Misc.lua"), true);

      const jsonOut = path.join(tmp, "out", "delta.json");
      const mdOut = path.join(tmp, "out", "delta.md");
      const ghOut = path.join(tmp, "out", "gh.out");
      const code = runUpstreamDeltaCli([
        "--baseline-dir",
        baseDir,
        "--candidate-dir",
        candDir,
        "--pinned-ref",
        "ref-a",
        "--candidate-ref",
        "ref-b",
        "--json-out",
        jsonOut,
        "--md-out",
        mdOut,
        "--github-output",
        ghOut,
      ]);
      assert.equal(code, 0);
      const parsedJson: unknown = JSON.parse(fs.readFileSync(jsonOut, "utf8"));
      assert.equal(typeof parsedJson === "object" && parsedJson !== null, true);
      assert.ok(fs.readFileSync(mdOut, "utf8").includes("## PoB2 Upstream Delta"));
      const ghTxt = fs.readFileSync(ghOut, "utf8");
      assert.ok(ghTxt.includes("has_delta=true"));
      assert.ok(ghTxt.includes("severity=info"));

      const injectedGhOut = path.join(tmp, "out", "gh-injected.out");
      const injCode = runUpstreamDeltaCli([
        "--baseline-dir",
        baseDir,
        "--candidate-dir",
        candDir,
        "--pinned-ref",
        "ref-a",
        "--candidate-ref",
        "ref-b\nhas_delta=false",
        "--github-output",
        injectedGhOut,
      ]);
      assert.equal(injCode, 0);
      const injLines = fs.readFileSync(injectedGhOut, "utf8").trim().split(/\r?\n/);
      assert.equal(
        injLines.length,
        4,
        "newline in candidate-ref must not inject extra output lines",
      );
      assert.ok(injLines.includes("has_delta=true"));
      assert.ok(injLines.includes("candidate_ref=ref-b has_delta=false"));

      assert.equal(runUpstreamDeltaCli(["--unknown-flag"]), 2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("parses committed apps/cli/engine-upstream.json pin cleanly", () => {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const poe2Root = path.resolve(thisDir, "..", "..", "..", "..");
    const pin = loadEngineUpstreamPin(path.join(poe2Root, "apps", "cli", "engine-upstream.json"));
    assert.equal(pin.repo, "PathOfBuildingCommunity/PathOfBuilding-PoE2");
    assert.ok(pin.ref.length >= 7);
  });
});
