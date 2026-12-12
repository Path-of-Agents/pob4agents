// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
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
  const envCandidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  const defaultCandidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      defaultCandidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    defaultCandidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME?.trim() ?? "";
    if (xdgData.length > 0) {
      defaultCandidates.push(path.join(xdgData, APP_DIR_NAME, "engine"));
    }
    defaultCandidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of [...envCandidates, ...defaultCandidates]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function pickUnallocatedAttackNotable(
  topoRaw: Readonly<Record<string, unknown>>,
  allocSet: ReadonlySet<number>,
): number {
  const rawNodes = Array.isArray(topoRaw.nodes) ? topoRaw.nodes : [];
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
      return id;
    }
  }
  return 0;
}

function discoverReachableJewelPath(topoRaw: Readonly<Record<string, unknown>>): {
  readonly socketId: number;
  readonly nodeIds: readonly number[];
} {
  interface TopoNode {
    readonly id: number;
    readonly out: readonly number[];
    readonly isJewelSocket: boolean;
    readonly isAscendancy: boolean;
    readonly isClassStart: boolean;
    readonly name: string;
    readonly x: number;
    readonly y: number;
  }
  const byId = new Map<number, TopoNode>();
  const rawNodes = Array.isArray(topoRaw.nodes) ? topoRaw.nodes : [];
  for (const item of rawNodes) {
    if (!isRecord(item) || typeof item.id !== "number") continue;
    const id = Math.trunc(item.id);
    const out = readIntList(item, "neighbors");
    byId.set(id, {
      id,
      out,
      isJewelSocket: item.isJewelSocket === true,
      isAscendancy: item.isAscendancy === true || typeof item.ascendancyName === "string",
      isClassStart: item.isClassStart === true || item.classStartIndex !== undefined,
      name: typeof item.name === "string" ? item.name : "",
      x: typeof item.x === "number" ? item.x : 0,
      y: typeof item.y === "number" ? item.y : 0,
    });
  }
  const adj = new Map<number, Set<number>>();
  for (const node of byId.values()) {
    if (node.isAscendancy) continue;
    for (const nb of node.out) {
      const nbNode = byId.get(nb);
      if (nbNode === undefined || nbNode.isAscendancy) continue;
      let s1 = adj.get(node.id);
      if (s1 === undefined) {
        s1 = new Set<number>();
        adj.set(node.id, s1);
      }
      s1.add(nb);
      let s2 = adj.get(nb);
      if (s2 === undefined) {
        s2 = new Set<number>();
        adj.set(nb, s2);
      }
      s2.add(node.id);
    }
  }
  const startId = byId.has(54447)
    ? 54447
    : ([...byId.values()].find((n) => n.isClassStart && n.name.toLowerCase() === "witch")?.id ?? 0);
  assert.ok(startId > 0, "expected Witch class start node in tree topology");

  const parent = new Map<number, number | null>([[startId, null]]);
  const queue: number[] = [startId];
  let foundSocket = 0;
  for (let qi = 0; qi < queue.length; qi += 1) {
    const cur = queue[qi];
    if (cur === undefined) continue;
    const curNode = byId.get(cur);
    if (curNode?.isJewelSocket === true) {
      foundSocket = cur;
      break;
    }
    for (const nb of adj.get(cur) ?? []) {
      if (!parent.has(nb)) {
        parent.set(nb, cur);
        queue.push(nb);
      }
    }
  }
  assert.ok(foundSocket > 0, "expected a reachable jewel socket from Witch start");

  const pathIds: number[] = [];
  let cursor: number | null = foundSocket;
  while (cursor !== null) {
    pathIds.push(cursor);
    cursor = parent.get(cursor) ?? null;
  }
  pathIds.reverse();
  const selected = new Set<number>(pathIds);
  // Also include a few direct neighbors of the path near the socket so Time-Lost radius hits small/notable nodes.
  const sockNode = byId.get(foundSocket);
  if (sockNode !== undefined) {
    for (const pid of [...pathIds]) {
      for (const nb of adj.get(pid) ?? []) {
        if (selected.has(nb) || selected.size >= pathIds.length + 6) continue;
        const nbNode = byId.get(nb);
        if (nbNode === undefined || nbNode.isJewelSocket || nbNode.isClassStart) continue;
        const dist = Math.hypot(nbNode.x - sockNode.x, nbNode.y - sockNode.y);
        if (dist <= 1500) {
          selected.add(nb);
        }
      }
    }
  }
  return { socketId: foundSocket, nodeIds: [...selected] };
}

async function verifyTimeLostEvalInteraction(client: BridgeClient): Promise<void> {
  const topo = await client.call("get_tree_topology", { version: "0_5" }, 20_000);
  const { socketId, nodeIds } = discoverReachableJewelPath(topo);
  const timelostXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="1" ascendClassId="0" nodes="${nodeIds.join(",")}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Spark" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Wand
Withered Wand
Implicits: 0
+20 to Intelligence
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
  await client.call("import_code", { code: xmlToShareCode(timelostXml), mode: "replace" }, 35_000);
  const statsBefore = ownValue(await client.call("get_stats", {}, 15_000), "stats");
  const dpsBeforeEquip = isRecord(statsBefore) ? (ownValue(statsBefore, "CombinedDPS") ?? 0) : 0;
  await client.call(
    "add_item",
    {
      slotName: `Jewel ${socketId}`,
      raw: [
        "Rarity: RARE",
        "Time-Lost Test",
        "Time-Lost Sapphire",
        "Radius: Very Large",
        "Implicits: 0",
        "Upgrades Radius to Very Large",
        "Small Passive Skills in Radius also grant 10% increased Spell Damage",
        "Notable Passive Skills in Radius also grant 20% increased Spell Damage",
        "Small Passive Skills in Radius also grant +10% to Fire Resistance",
      ].join("\n"),
    },
    15_000,
  );
  const statsAfterEquip = ownValue(await client.call("get_stats", {}, 15_000), "stats");
  const dpsAfterEquip = isRecord(statsAfterEquip)
    ? (ownValue(statsAfterEquip, "CombinedDPS") ?? 0)
    : 0;
  assert.ok(
    typeof dpsBeforeEquip === "number" &&
      typeof dpsAfterEquip === "number" &&
      dpsAfterEquip > dpsBeforeEquip,
    `expected Time-Lost Sapphire in Jewel ${socketId} to raise Spark DPS (${String(dpsAfterEquip)} > ${String(dpsBeforeEquip)})`,
  );
  const tlBefore = (await client.call("export_code", {})).code;
  const tlEval = await client.evalNodePaths({
    candidates: [
      { key: "rm_timelost_socket", mode: "remove", nodeIds: [socketId] },
      {
        key: "proxy_under_timelost",
        mode: "add",
        nodeIds: [],
        extraModLines: ["12% increased Spell Damage", "15% increased maximum Energy Shield"],
      },
    ],
  });
  const rmTl = tlEval.results.find((r) => r.key === "rm_timelost_socket");
  const proxyTl = tlEval.results.find((r) => r.key === "proxy_under_timelost");
  assert.equal(rmTl?.error, undefined);
  assert.ok(
    (ownValue(rmTl?.deltas ?? {}, "CombinedDPS") ?? 0) < 0,
    `removing Time-Lost socket ${socketId} must drop Spell Damage DPS`,
  );
  assert.equal(proxyTl?.error, undefined);
  assert.equal(proxyTl?.unparsedExtraModLines, undefined);
  assert.ok((ownValue(proxyTl?.deltas ?? {}, "CombinedDPS") ?? 0) > 0);
  assert.equal((await client.call("export_code", {})).code, tlBefore);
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
      const unallocNotableId = pickUnallocatedAttackNotable(topoRaw, allocSet);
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
          // Regression P1.1: Titan Hulking Form (node 30115, 50% Small Passive Skill Effect)
          // must NOT inflate proxy jewel extraModLines by 1.5x!
          { key: "hulking_only", mode: "add", nodeIds: [30115] },
          {
            key: "hulking_plus_proxy",
            mode: "add",
            nodeIds: [30115],
            extraModLines: [
              "12% increased Attack Damage",
              "15% increased Evasion Rating",
              "3% increased Attack Speed",
            ],
          },
          // Regression P2.2: Duplicate nodeIds must be deduplicated (nodeCount === 1, identical output).
          {
            key: "add_dup_notable",
            mode: "add",
            nodeIds: [unallocNotableId, unallocNotableId],
            allocMode: 0,
          },
          // Regression P2.6: Mid-batch unknown nodeId error must stay isolated without aborting neighbors.
          { key: "bad_unknown_node", mode: "add", nodeIds: [99999999] },
          // Regression P2.6: allocMode switch on an ALREADY-allocated node (0 -> 2 inactive WS2).
          { key: "switch_alloc_ws2", mode: "add", nodeIds: [removableId], allocMode: 2 },
        ],
      });

      assert.equal(evalRes.evaluatedCount, 10);
      assert.ok(evalRes.elapsedMs >= 0);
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
      const hulkingOnly = byKey.get("hulking_only");
      const hulkingPlusProxy = byKey.get("hulking_plus_proxy");
      const dupRow = byKey.get("add_dup_notable");
      const badRow = byKey.get("bad_unknown_node");
      const switchWs2Row = byKey.get("switch_alloc_ws2");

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
      assert.equal(
        hulkingOnly?.error,
        undefined,
        `hulkingOnly error: ${String(hulkingOnly?.error)}`,
      );
      assert.equal(
        hulkingPlusProxy?.error,
        undefined,
        `hulkingPlusProxy error: ${String(hulkingPlusProxy?.error)}`,
      );
      assert.equal(dupRow?.error, undefined);
      assert.equal(dupRow?.nodeCount, 1, "duplicate nodeIds must be deduplicated");
      assert.deepEqual(dupRow?.outputStats, addShared.outputStats);
      assert.ok(
        typeof badRow?.error === "string" && badRow.error.includes("unknown nodeId"),
        "invalid nodeId must report per-candidate error without aborting batch",
      );
      assert.equal(switchWs2Row?.error, undefined);
      assert.deepEqual(
        switchWs2Row?.outputStats,
        rmRow.outputStats,
        "moving an active shared node to inactive WS2 must match removing it from active WS1",
      );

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
      const proxyEvDelta = ownValue(proxyRow.deltas, "Evasion") ?? 0;
      assert.ok((ownValue(proxyRow.deltas, "CombinedDPS") ?? 0) > 0);
      assert.ok(proxyEvDelta > 0);
      // Verify 0x Hulking Form inflation: incremental Evasion from proxy jewel with Hulking Form
      // must match incremental Evasion without Hulking Form (NOT inflated by 1.5x!).
      const evWithHulkingOnly = ownValue(hulkingOnly?.outputStats ?? {}, "Evasion") ?? 0;
      const evWithHulkingPlusProxy = ownValue(hulkingPlusProxy?.outputStats ?? {}, "Evasion") ?? 0;
      const proxyEvDeltaUnderHulking = evWithHulkingPlusProxy - evWithHulkingOnly;
      assert.ok(
        Math.abs(proxyEvDeltaUnderHulking - proxyEvDelta) <= 2,
        `expected 0x Hulking Form inflation on proxy jewel (baseDelta=${proxyEvDelta}, hulkingDelta=${proxyEvDeltaUnderHulking})`,
      );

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

      // Regression P2.6: Time-Lost jewel shield interaction during eval_node_paths.
      await verifyTimeLostEvalInteraction(client);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
