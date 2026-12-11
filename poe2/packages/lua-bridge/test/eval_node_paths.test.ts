// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { EvalNodePathsRequestSchema, EvalNodePathsResponseSchema } from "@pob4agents/schema";
import { digestFromStats } from "../src/snapshot/index.js";

function readIntList(obj: Readonly<Record<string, unknown>>, key: string): number[] {
  const raw = ownValue(obj, key);
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === "number" && Number.isFinite(item)) {
      out.push(Math.trunc(item));
    }
  }
  return out;
}

// Ranger start (50459) + 4 connected normal passives on PoB2 tree.
const LIVE_RANGER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("eval_node_paths schema contract", () => {
  it("validates strict request and response envelopes", () => {
    const req = EvalNodePathsRequestSchema.parse({
      candidates: [
        { key: "add_1", mode: "add", nodeIds: [101, 102], allocMode: 1 },
        {
          key: "proxy_1",
          mode: "add",
          nodeIds: [201],
          extraModLines: ["15% increased maximum Energy Shield"],
        },
        { key: "rm_1", mode: "remove", nodeIds: [50] },
      ],
      useFullDPS: false,
    });
    assert.equal(req.candidates.length, 3);

    const res = EvalNodePathsResponseSchema.parse({
      useFullDPS: false,
      baseStats: { CombinedDPS: 1000, TotalEHP: 5000, SpiritUnreserved: 40 },
      results: [
        {
          key: "add_1",
          mode: "add",
          nodeCount: 2,
          outputStats: { CombinedDPS: 1120, TotalEHP: 5000, SpiritUnreserved: 40 },
          deltas: { CombinedDPS: 120, TotalEHP: 0, SpiritUnreserved: 0 },
        },
      ],
      evaluatedCount: 1,
      elapsedMs: 12,
    });
    assert.equal(res.evaluatedCount, 1);
    assert.equal(res.results[0]?.deltas?.CombinedDPS, 120);
  });
});

describe("live PoB2 eval_node_paths zero-residue batch CoW kernel", () => {
  const engineDir = resolveLiveEngineDir();

  it("evaluates add, remove, extraModLines, and allocMode without mutating build state", {
    skip: engineDir.length === 0 ? "POB2_ENGINE_DIR not configured" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-eval-node-paths-"));
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      slotName: "eval_paths_live",
    });
    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true);
      assert.equal(client.getCaps().evalNodePaths, true);

      const code = xmlToShareCode(LIVE_RANGER_XML);
      await client.call("import_code", { code, mode: "replace" }, 35_000);

      const [statsBefore, treeBefore, exportBefore, topoRaw] = await client.callBatch([
        { method: "get_stats" },
        { method: "get_tree_state" },
        { method: "export_code" },
        { method: "get_tree_topology", params: {} },
      ]);
      assert.ok(statsBefore && treeBefore && exportBefore && topoRaw);
      const digestBefore = digestFromStats(statsBefore);
      const allocBefore = readIntList(treeBefore, "allocatedNodes").sort((a, b) => a - b);
      const codeBefore = typeof exportBefore.code === "string" ? exportBefore.code : "";
      assert.ok(allocBefore.length >= 4);

      // Pick one allocated leaf node to remove and one unallocated notable with damage/defense stats to add.
      const allocSet = new Set<number>(allocBefore);
      const removableId = allocBefore.find((id) => id !== 50459) ?? 38143;
      const rawNodes = Array.isArray(topoRaw.nodes) ? topoRaw.nodes : [];
      let unallocNotableId = 0;
      for (const item of rawNodes) {
        if (!isRecord(item)) continue;
        const id = typeof item.id === "number" ? Math.trunc(item.id) : 0;
        const isNotable = item.isNotable === true;
        const isAsc = item.isAscendancy === true;
        const stats = Array.isArray(item.stats) ? item.stats : [];
        if (
          id > 0 &&
          isNotable &&
          !isAsc &&
          !allocSet.has(id) &&
          stats.some(
            (s) =>
              typeof s === "string" &&
              /^\d+% increased (?:Attack Damage|Projectile Damage|Damage with Bows|Attack Speed)$/i.test(
                s.trim(),
              ),
          )
        ) {
          unallocNotableId = id;
          break;
        }
      }
      assert.ok(unallocNotableId > 0, "expected at least one unallocated Attack/Evasion notable");

      const evalRes = await client.evalNodePaths({
        candidates: [
          { key: "rm_leaf", mode: "remove", nodeIds: [removableId] },
          { key: "add_notable_shared", mode: "add", nodeIds: [unallocNotableId], allocMode: 0 },
          { key: "add_notable_ws1", mode: "add", nodeIds: [unallocNotableId], allocMode: 1 },
          { key: "add_notable_ws2", mode: "add", nodeIds: [unallocNotableId], allocMode: 2 },
          {
            key: "proxy_jewel",
            mode: "add",
            nodeIds: [],
            extraModLines: [
              "12% increased Attack Damage",
              "15% increased Evasion Rating",
              "3% increased Attack Speed",
            ],
          },
        ],
      });

      assert.equal(evalRes.evaluatedCount, 5);
      assert.ok((ownValue(evalRes.baseStats, "CombinedDPS") ?? 0) > 0);
      assert.ok((ownValue(evalRes.baseStats, "TotalEHP") ?? 0) > 0);
      assert.ok(ownValue(evalRes.baseStats, "FireResistMax") !== undefined);
      assert.ok(ownValue(evalRes.baseStats, "SpiritUnreserved") !== undefined);

      const byKey = new Map(evalRes.results.map((r) => [r.key, r]));
      const rmRow = byKey.get("rm_leaf");
      const addShared = byKey.get("add_notable_shared");
      const addWs1 = byKey.get("add_notable_ws1");
      const addWs2 = byKey.get("add_notable_ws2");
      const proxyRow = byKey.get("proxy_jewel");

      assert.equal(rmRow?.error, undefined, `rmRow error: ${String(rmRow?.error)}`);
      assert.ok(rmRow?.deltas !== undefined);
      assert.equal(addShared?.error, undefined, `addShared error: ${String(addShared?.error)}`);
      assert.ok(addShared?.deltas !== undefined);
      assert.equal(addWs1?.error, undefined, `addWs1 error: ${String(addWs1?.error)}`);
      assert.ok(addWs1?.deltas !== undefined);
      assert.equal(addWs2?.error, undefined, `addWs2 error: ${String(addWs2?.error)}`);
      assert.ok(addWs2?.deltas !== undefined);
      assert.equal(proxyRow?.error, undefined, `proxyRow error: ${String(proxyRow?.error)}`);
      assert.ok(proxyRow?.deltas !== undefined);

      // Adding the notable in shared/WS1 mode changes DPS or EHP; in inactive WS2 mode its delta is 0.
      const sharedMove =
        Math.abs(ownValue(addShared.deltas, "CombinedDPS") ?? 0) +
        Math.abs(ownValue(addShared.deltas, "TotalEHP") ?? 0);
      const ws1Move =
        Math.abs(ownValue(addWs1.deltas, "CombinedDPS") ?? 0) +
        Math.abs(ownValue(addWs1.deltas, "TotalEHP") ?? 0);
      const ws2Move =
        Math.abs(ownValue(addWs2.deltas, "CombinedDPS") ?? 0) +
        Math.abs(ownValue(addWs2.deltas, "TotalEHP") ?? 0);
      assert.ok(sharedMove > 0, "expected shared notable addition to affect DPS or EHP");
      assert.ok(ws1Move > 0, "expected active WS1 notable addition to affect DPS or EHP");
      assert.equal(ws2Move, 0, "expected inactive WS2 notable addition to have zero active delta");

      // Real PoE2 Rare Jewel proxy lines parse with zero unparsed lines and boost both DPS and Evasion.
      assert.equal(proxyRow.unparsedExtraModLines, undefined);
      assert.ok((ownValue(proxyRow.deltas, "CombinedDPS") ?? 0) > 0);
      assert.ok((ownValue(proxyRow.deltas, "Evasion") ?? 0) > 0);

      // Zero-residue verification: live stats, allocated nodes, and exported share code are identical!
      const [statsAfter, treeAfter, exportAfter] = await client.callBatch([
        { method: "get_stats" },
        { method: "get_tree_state" },
        { method: "export_code" },
      ]);
      assert.ok(statsAfter && treeAfter && exportAfter);
      assert.deepEqual(digestFromStats(statsAfter), digestBefore);
      assert.deepEqual(
        readIntList(treeAfter, "allocatedNodes").sort((a, b) => a - b),
        allocBefore,
      );
      assert.equal(exportAfter.code, codeBefore);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
