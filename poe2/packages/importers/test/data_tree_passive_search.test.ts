// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { isRecord } from "@pob4agents/core";
import { GameDataStore, queryGameData } from "@pob4agents/importers";
import { findTreeLua } from "@pob4agents/lua-bridge";
import { resolveEngineRoot } from "@pob4agents/updater";

function extractNodeIds(items: readonly Record<string, unknown>[]): number[] {
  return items
    .map((item) => (typeof item.nodeId === "number" ? item.nodeId : -1))
    .filter((id) => id > 0);
}

function extractNames(items: readonly Record<string, unknown>[]): string[] {
  return items
    .map((item) => (typeof item.name === "string" ? item.name : ""))
    .filter((name) => name.length > 0);
}

const SYNTHETIC_ENGINE_1_0_TREE_LUA = `return {
  ["classes"]={
    [1]={
      ["name"]="Witch",
      ["integerId"]=1,
      ["ascendancies"]={
        [1]={ ["id"]="Witch1", ["name"]="Infernalist" },
      },
    },
  },
  ["jewelSlots"]={ [1]=344 },
  ["nodes"]={
    [344]={
      name="Jewel Socket",
      isJewelSocket=true,
      stats={},
    },
    [65204]={
      name="Overflowing Power",
      isNotable=true,
      stats={ [1]="+1 to Maximum Power Charges" },
    },
    [54289]={
      name="Gift of the Plains",
      isNotable=true,
      stats={ [1]="10% chance that if you would gain Power Charges, you instead gain up to\\nyour maximum number of Power Charges" },
      unlockConstraint={ ascendancy="Oracle", nodes={ [1]=5571 } },
    },
    [13228]={
      name="Gain Maximum Power Charges on Gaining Power Charge",
      stats={ [1]="2% chance that if you would gain Power Charges, you instead gain up to\\nyour maximum number of Power Charges" },
      unlockConstraint={ ascendancy="Oracle", nodes={ [1]=5571 } },
    },
    [90001]={
      name="Engine Exclusive Test Notable",
      isNotable=true,
      stats={ [1]="+1 to Maximum Power Charges" },
    },
  },
}`;

describe("data tree 1.0 passive tree search, singular/plural parity & offline fallback", () => {
  it("matches PoE2 1.0 Power/Frenzy/Endurance charge nodes consistently across singular and plural queries offline", () => {
    const store = new GameDataStore();

    const powerSing = queryGameData("tree", "maximum Power Charge", { store });
    const powerPlur = queryGameData("tree", "maximum Power Charges", { store });
    assert.equal(powerSing.ok, true);
    assert.equal(powerSing.warnings.length, 0);
    assert.deepEqual(extractNodeIds(powerSing.items), extractNodeIds(powerPlur.items));
    assert.ok(powerSing.count >= 5, `expected >= 5 Power Charge nodes, got ${powerSing.count}`);
    const powerIds = new Set(extractNodeIds(powerSing.items));
    assert.ok(powerIds.has(65204), "must include Overflowing Power (#65204)");
    assert.ok(powerIds.has(54289), "must include Oracle notable Gift of the Plains (#54289)");
    assert.ok(powerIds.has(13228), "must include small passive #13228");
    assert.ok(
      !extractNames(powerSing.items).includes("Well of Power"),
      "must not false-positive match Well of Power (maximum Mana + Power Charge)",
    );

    // Exact +1 stat phrasing works in both singular and plural.
    const plusSing = queryGameData("tree", "+1 to Maximum Power Charge", { store });
    const plusPlur = queryGameData("tree", "+1 to Maximum Power Charges", { store });
    assert.deepEqual(extractNodeIds(plusSing.items), [65204]);
    assert.deepEqual(extractNodeIds(plusPlur.items), [65204]);

    const frenzySing = queryGameData("tree", "maximum Frenzy Charge", { store });
    const frenzyPlur = queryGameData("tree", "maximum Frenzy Charges", { store });
    assert.deepEqual(extractNodeIds(frenzySing.items), extractNodeIds(frenzyPlur.items));
    const frenzyIds = new Set(extractNodeIds(frenzySing.items));
    assert.ok(frenzyIds.has(21537), "must include Fervour (#21537)");
    assert.ok(frenzyIds.has(26228), "must include Prize of the Hunt (#26228)");

    const endurSing = queryGameData("tree", "maximum Endurance Charge", { store });
    const endurPlur = queryGameData("tree", "maximum Endurance Charges", { store });
    assert.deepEqual(extractNodeIds(endurSing.items), extractNodeIds(endurPlur.items));
    const endurIds = new Set(extractNodeIds(endurSing.items));
    assert.ok(endurIds.has(5663), "must include Endurance (#5663)");
    assert.ok(endurIds.has(50908), "must include Strength of the Deep (#50908)");
    assert.ok(
      !extractNames(endurSing.items).includes("Guts"),
      "must not false-positive match Guts (maximum Life + Endurance Charge)",
    );

    // Non-instill 1.0 Keystones, Ascendancy notables, jewel sockets, and class specs are searchable.
    const keystoneRes = queryGameData("tree", "Embrace the Night", { store });
    assert.equal(keystoneRes.items[0]?.entryType, "keystone");
    assert.equal(keystoneRes.items[0]?.nodeId, 14793);
    assert.equal(keystoneRes.items[0]?.source, "bundled_tree_1_0");
    assert.ok(
      Array.isArray(keystoneRes.items[0]?.stats) && keystoneRes.items[0].stats.length >= 4,
      "expected split multi-line keystone stats",
    );

    const ascRes = queryGameData("tree", "Beidat's Hand", { store });
    assert.equal(ascRes.items[0]?.entryType, "ascendancy_notable");
    assert.equal(ascRes.items[0]?.ascendancyName, "Infernalist");

    const sockSing = queryGameData("tree", "jewel socket", { store });
    const sockPlur = queryGameData("tree", "jewel sockets", { store });
    assert.ok(sockSing.items.some((i) => i.entryType === "jewel_sockets"));
    assert.ok(sockPlur.items.some((i) => i.entryType === "jewel_sockets"));

    const witchRes = queryGameData("tree", "Witch", { store, limit: 5 });
    assert.ok(
      witchRes.items.some((i) => i.entryType === "class_spec" && i.className === "Witch"),
      "exact class query must include Witch class_spec within top results",
    );

    // -us / -uses singular/plural symmetry (bonuses <-> bonus) without breaking charge queries.
    const bonusSing = queryGameData("tree", "Critical Damage Bonus", { store, limit: 15 });
    const bonusPlur = queryGameData("tree", "Critical Damage Bonuses", { store, limit: 15 });
    assert.ok(bonusSing.count > 0, "expected Critical Damage Bonus matches");
    assert.deepEqual(extractNodeIds(bonusSing.items), extractNodeIds(bonusPlur.items));
  });

  it("prefers native engine TreeData/1_0/tree.lua when installed and degrades cleanly when full tree is absent", () => {
    const tmpEng = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-tree-eng-"));
    const tmpMinimal = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-tree-min-"));
    try {
      const tree10Dir = path.join(tmpEng, "PoE2", "TreeData", "1_0");
      fs.mkdirSync(tree10Dir, { recursive: true });
      fs.writeFileSync(path.join(tree10Dir, "tree.lua"), SYNTHETIC_ENGINE_1_0_TREE_LUA, "utf8");

      const engStore = new GameDataStore({ engineDir: tmpEng });
      const engRes = queryGameData("tree", "maximum Power Charge", { store: engStore });
      const exclusive = engRes.items.find((i) => i.nodeId === 90001);
      assert.ok(
        isRecord(exclusive),
        "must load native engine TreeData/1_0/tree.lua over bundled gz",
      );
      assert.equal(exclusive.source, "engine_tree_lua");
      assert.equal(exclusive.treeVersion, "1_0");

      // Also verify against the real installed PoB2 1.0 engine when present on the host.
      const defaultEngineDir = resolveEngineRoot(path.join(tmpEng, "rt"));
      const nativeReal = findTreeLua(defaultEngineDir, "1_0", { allowOverlay: false });
      if (nativeReal !== null && nativeReal.version === "1_0") {
        const realStore = new GameDataStore({ engineDir: defaultEngineDir });
        const realRes = queryGameData("tree", "maximum Power Charge", { store: realStore });
        const realOracle = realRes.items.find((i) => i.nodeId === 54289);
        assert.ok(isRecord(realOracle), "real engine 1_0/tree.lua must return Gift of the Plains");
        assert.equal(realOracle.source, "engine_tree_lua");
        assert.equal(realOracle.treeVersion, "1_0");
      }

      // Minimal dataDir without tree_1_0.lua.gz and without engineDir degrades to instills + warning.
      fs.writeFileSync(
        path.join(tmpMinimal, "rune_instill_catalog.json.gz"),
        zlib.gzipSync(
          JSON.stringify({
            version: "1.0.0",
            runes: [],
            emotions: [],
            instills: [
              {
                node_id: 65204,
                name: "Overflowing Power",
                zh_cn: "泛滥神力",
                recipe: ["Isolation", "Envy", "Greed"],
                stats: ["+1 to Maximum Power Charges"],
              },
            ],
            gold_respec_prices: [],
            spirit_supports: [],
          }),
        ),
      );
      const minStore = new GameDataStore({ dataDir: tmpMinimal });
      const minRes = queryGameData("tree", "maximum Power Charge", { store: minStore });
      assert.equal(minRes.count, 1);
      assert.equal(minRes.items[0]?.nodeId, 65204);
      assert.ok(
        minRes.warnings.some((w) => w.includes("instillable notable subset")),
        `expected clear degradation warning, got: ${JSON.stringify(minRes.warnings)}`,
      );

      // Corrupted / truncated native TreeData/1_0/tree.lua must fall back cleanly to bundled_tree_1_0.
      const tmpCorrupt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-tree-corrupt-"));
      try {
        const corruptDir = path.join(tmpCorrupt, "PoE2", "TreeData", "1_0");
        fs.mkdirSync(corruptDir, { recursive: true });
        fs.writeFileSync(path.join(corruptDir, "tree.lua"), "return { broken = {{{", "utf8");
        const corruptStore = new GameDataStore({ engineDir: tmpCorrupt });
        const fallbackRes = queryGameData("tree", "Embrace the Night", { store: corruptStore });
        assert.equal(fallbackRes.items[0]?.nodeId, 14793);
        assert.equal(fallbackRes.items[0]?.source, "bundled_tree_1_0");
        assert.equal(fallbackRes.warnings.length, 0);
      } finally {
        fs.rmSync(tmpCorrupt, { recursive: true, force: true });
      }

      // Failed tree load must NOT be negatively cached: adding tree_1_0.lua.gz later recovers on the same store.
      const tmpRecover = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-tree-recover-"));
      try {
        const recStore = new GameDataStore({ dataDir: tmpRecover, engineDir: tmpRecover });
        const beforeRec = queryGameData("tree", "Engine Exclusive Test Notable", {
          store: recStore,
        });
        assert.equal(beforeRec.count, 0);
        assert.ok(beforeRec.warnings.length > 0);

        const recTreeDir = path.join(tmpRecover, "PoE2", "TreeData", "1_0");
        fs.mkdirSync(recTreeDir, { recursive: true });
        fs.writeFileSync(path.join(recTreeDir, "tree.lua"), SYNTHETIC_ENGINE_1_0_TREE_LUA, "utf8");

        const afterRec = queryGameData("tree", "Engine Exclusive Test Notable", {
          store: recStore,
        });
        assert.equal(afterRec.count, 1);
        assert.equal(afterRec.items[0]?.nodeId, 90001);
        assert.equal(afterRec.warnings.length, 0);
      } finally {
        fs.rmSync(tmpRecover, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpEng, { recursive: true, force: true });
      fs.rmSync(tmpMinimal, { recursive: true, force: true });
    }
  });

  it("handles prototype-pollution keys and long adversarial queries safely in linear time", () => {
    const store = new GameDataStore();
    for (const key of ["constructor", "__proto__", "toString", "valueOf"]) {
      const res = queryGameData("tree", key, { store });
      assert.equal(res.ok, true);
      assert.equal(res.count, 0);
    }
    const longQuery = `${"maximum ".repeat(2_500)}Power Charges`;
    const advRes = queryGameData("tree", longQuery, { store });
    assert.equal(advRes.ok, true);
    assert.equal(advRes.count, 0);
  });
});
