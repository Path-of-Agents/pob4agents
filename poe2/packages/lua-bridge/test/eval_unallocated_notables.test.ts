// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import {
  BridgeClient,
  callEvalUnallocatedNotables,
  isValidEngineDir,
} from "@pob4agents/lua-bridge";
import {
  EvalUnallocatedNotablesRequestSchema,
  EvalUnallocatedNotablesResponseSchema,
} from "@pob4agents/schema";
import { digestFromStats } from "../src/snapshot/index.js";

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

function readIntList(obj: Readonly<Record<string, unknown>>, key: string): number[] {
  const raw = ownValue(obj, key);
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === "number" && Number.isFinite(item)) {
      out.push(Math.trunc(item));
    }
  }
  return out;
}

function computeBfsDistances(
  topoRaw: Readonly<Record<string, unknown>>,
  allocated: ReadonlySet<number>,
): { readonly dist: Map<number, number>; readonly lockedNodeIds: Set<number> } {
  const adj = new Map<number, Set<number>>();
  const lockedNodeIds = new Set<number>();
  const rawNodes = Array.isArray(topoRaw.nodes) ? topoRaw.nodes : [];
  for (const item of rawNodes) {
    if (!isRecord(item) || typeof item.id !== "number") continue;
    const id = Math.trunc(item.id);
    if (isRecord(item.unlockConstraint)) {
      lockedNodeIds.add(id);
    }
    if (item.isAscendancy === true || typeof item.ascendancyName === "string") continue;
    for (const nb of readIntList(item, "neighbors")) {
      let s1 = adj.get(id);
      if (s1 === undefined) {
        s1 = new Set<number>();
        adj.set(id, s1);
      }
      s1.add(nb);
      let s2 = adj.get(nb);
      if (s2 === undefined) {
        s2 = new Set<number>();
        adj.set(nb, s2);
      }
      s2.add(id);
    }
  }

  const dist = new Map<number, number>();
  const queue: number[] = [];
  for (const id of allocated) {
    dist.set(id, 0);
    queue.push(id);
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) continue;
    const curDist = dist.get(cur) ?? 0;
    const nbs = adj.get(cur);
    if (nbs === undefined) continue;
    for (const nb of nbs) {
      if (!dist.has(nb) && !lockedNodeIds.has(nb)) {
        dist.set(nb, curDist + 1);
        queue.push(nb);
      }
    }
  }
  return { dist, lockedNodeIds };
}

describe("eval_unallocated_notables schema and live PoB2 engine contract", () => {
  it("validates strict request/response schemas and rejects unknown keys or non-finite values", () => {
    const okReq = EvalUnallocatedNotablesRequestSchema.safeParse({
      includeKeystones: true,
      anointableOnly: false,
      nodeIds: [101, 202],
      metric: "Life",
    });
    assert.equal(okReq.success, true);

    const badReq = EvalUnallocatedNotablesRequestSchema.safeParse({
      includeKeystones: true,
      unexpectedKey: 1,
    });
    assert.equal(badReq.success, false);

    const okRes = EvalUnallocatedNotablesResponseSchema.safeParse({
      useFullDPS: false,
      dpsKey: "CombinedDPS",
      baseDps: 50_000,
      baseEhp: 25_000,
      nodes: [
        {
          id: 101,
          name: "Heart of Thunder",
          kind: "notable",
          anointable: true,
          dps: 54_000,
          dpsDelta: 4000,
          dpsPct: 8,
          ehp: 25_000,
          ehpDelta: 0,
          ehpPct: 0,
        },
      ],
      evaluatedCount: 1,
      skippedLockedCount: 3,
      errorCount: 0,
      elapsedMs: 12,
    });
    assert.equal(okRes.success, true);

    const badRes = EvalUnallocatedNotablesResponseSchema.safeParse({
      useFullDPS: false,
      dpsKey: "CombinedDPS",
      baseDps: Number.NaN,
      baseEhp: 25_000,
      nodes: [],
      evaluatedCount: 0,
      skippedLockedCount: 0,
      errorCount: 0,
      elapsedMs: 1,
    });
    assert.equal(badRes.success, false);
  });

  const engineDir = resolveLiveEngineDir();
  it("evaluates all unlocked Notable+Keystone nodes across Near/Mid/Far distances with zero drift and preserves nodePowerMaxDepth", {
    skip: engineDir.length === 0 ? "PoB2 engine not installed in environment" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-eval-notables-"));
    const client = new BridgeClient({
      slotName: "main",
      engineDir,
      runtimeDir,
      startupTimeoutMs: 45_000,
      defaultTimeoutMs: 60_000,
    });
    try {
      await client.start();
      const caps = client.getCaps();
      assert.equal(caps.evalUnallocatedNotables, true, "caps.evalUnallocatedNotables must be true");
      assert.equal(caps.nodePowerKernel, true, "caps.nodePowerKernel must be true");

      await client.call("import_code", {
        code: xmlToShareCode(LIVE_RANGER_XML),
        mode: "replace",
      });

      const beforeStats = await client.call("get_stats", {});
      const beforeTree = await client.call("get_tree_state", {});
      const beforeDigest = digestFromStats(beforeStats, beforeTree);
      const allocSet = new Set<number>(readIntList(beforeTree, "allocatedNodes"));

      // Run a depth-4 node_power query first (simulating diagnose --node-power) and verify
      // it does NOT pollute subsequent full-tree scans.
      const npLimited = await client.call(
        "node_power",
        { maxDepth: 4, stat: "CombinedDPS" },
        45_000,
      );
      assert.ok(Array.isArray(npLimited.report));

      const topoRaw = await client.call("get_tree_topology", {});
      const { dist, lockedNodeIds } = computeBfsDistances(topoRaw, allocSet);

      const batch = await callEvalUnallocatedNotables(client, { includeKeystones: true }, 90_000);
      assert.ok(
        batch.evaluatedCount >= 300,
        `expected full tree notable+keystone scan (>=300), got ${batch.evaluatedCount}`,
      );
      assert.equal(batch.errorCount, 0, "expected zero calculation errors");

      let nearHits = 0;
      let midHits = 0;
      let farHits = 0;
      let keystoneCount = 0;
      for (const n of batch.nodes) {
        assert.equal(allocSet.has(n.id), false, `allocated node ${n.id} must be skipped`);
        assert.equal(
          lockedNodeIds.has(n.id),
          false,
          `locked unlockConstraint node ${n.id} (${n.name}) must be excluded`,
        );
        if (n.kind === "keystone") keystoneCount += 1;
        const d = dist.get(n.id);
        if (d !== undefined) {
          if (d <= 4) nearHits += 1;
          else if (d <= 9) midHits += 1;
          else farHits += 1;
        }
      }
      assert.ok(keystoneCount > 0, "expected unallocated keystones in batch");
      assert.ok(midHits > 0, `expected Mid (5-9 pt) nodes evaluated, got ${midHits}`);
      assert.ok(farHits > 0, `expected Far (>=10 pt) nodes evaluated, got ${farHits}`);
      assert.ok(nearHits + midHits + farHits > 0, "expected non-empty distance-classified nodes");
      if (lockedNodeIds.size > 0) {
        assert.ok(
          batch.skippedLockedCount > 0,
          "expected unlockConstraint locked nodes to be counted in skippedLockedCount",
        );
      }

      // Verify zero baseline drift after batch evaluation.
      const afterStats = await client.call("get_stats", {});
      const afterTree = await client.call("get_tree_state", {});
      const afterDigest = digestFromStats(afterStats, afterTree);
      assert.deepEqual(
        afterDigest,
        beforeDigest,
        "eval_unallocated_notables must leave zero baseline drift",
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("keeps CombinedDPS and TotalDPS distinct from FullDPS on a FullDPS > 0 build unless useFullDPS is true", {
    skip: engineDir.length === 0 ? "PoB2 engine not installed in environment" : false,
  }, async () => {
    const FULL_DPS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1" includeInFullDPS="true">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1" includeInFullDPS="true">
        <Gem nameSpec="Lightning Rod" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 30 to 60 Physical Damage
Adds 20 to 50 Fire Damage
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-eval-notables-fulldps-"));
    const client = new BridgeClient({
      slotName: "main",
      engineDir,
      runtimeDir,
      startupTimeoutMs: 45_000,
      defaultTimeoutMs: 60_000,
    });
    try {
      await client.start();
      await client.call("import_code", {
        code: xmlToShareCode(FULL_DPS_XML),
        mode: "replace",
      });

      const statsRes = await client.call("get_stats", {});
      const stats = isRecord(statsRes.stats) ? statsRes.stats : {};
      const fullDps = typeof stats.FullDPS === "number" ? stats.FullDPS : 0;
      const combinedDps = typeof stats.CombinedDPS === "number" ? stats.CombinedDPS : 0;
      const totalDps = typeof stats.TotalDPS === "number" ? stats.TotalDPS : 0;
      assert.ok(fullDps > 0, `expected FullDPS > 0, got ${fullDps}`);
      assert.ok(combinedDps > 0, `expected CombinedDPS > 0, got ${combinedDps}`);
      assert.ok(totalDps > 0, `expected TotalDPS > 0, got ${totalDps}`);
      assert.ok(
        Math.abs(fullDps - combinedDps) > 1,
        `expected FullDPS (${fullDps}) != CombinedDPS (${combinedDps}) with two FullDPS groups`,
      );

      // Default (omitted useFullDPS) must stay on CombinedDPS and never auto-switch to FullDPS.
      const defaultBatch = await callEvalUnallocatedNotables(
        client,
        { includeKeystones: false },
        90_000,
      );
      assert.equal(defaultBatch.useFullDPS, false);
      assert.equal(defaultBatch.dpsKey, "CombinedDPS");
      assert.ok(
        Math.abs(defaultBatch.baseDps - combinedDps) <= Math.max(1, combinedDps * 1e-4),
        `expected default baseDps=${defaultBatch.baseDps} to match CombinedDPS=${combinedDps} (not FullDPS=${fullDps})`,
      );
      const sampleIds = defaultBatch.nodes.slice(0, 5).map((n) => n.id);
      assert.ok(sampleIds.length > 0);

      // Explicit metric="TotalDPS" with useFullDPS: false must expose TotalDPS via baseMetric/metric.
      const totalDpsBatch = await callEvalUnallocatedNotables(
        client,
        { nodeIds: sampleIds, includeKeystones: false, useFullDPS: false, metric: "TotalDPS" },
        90_000,
      );
      assert.equal(totalDpsBatch.useFullDPS, false);
      assert.equal(totalDpsBatch.dpsKey, "CombinedDPS");
      assert.equal(totalDpsBatch.metricKey, "TotalDPS");
      assert.ok(
        Math.abs((totalDpsBatch.baseMetric ?? 0) - totalDps) <= Math.max(1, totalDps * 1e-4),
        `expected baseMetric=${totalDpsBatch.baseMetric} to match TotalDPS=${totalDps}`,
      );
      assert.ok(
        totalDpsBatch.nodes.every(
          (n) =>
            typeof n.metric === "number" &&
            typeof n.metricDelta === "number" &&
            typeof n.metricPct === "number",
        ),
      );

      // Explicit useFullDPS: true must opt into FullDPS.
      const fullDpsBatch = await callEvalUnallocatedNotables(
        client,
        { nodeIds: sampleIds, includeKeystones: false, useFullDPS: true },
        90_000,
      );
      assert.equal(fullDpsBatch.useFullDPS, true);
      assert.equal(fullDpsBatch.dpsKey, "FullDPS");
      assert.ok(
        Math.abs(fullDpsBatch.baseDps - fullDps) <= Math.max(1, fullDps * 1e-4),
        `expected useFullDPS=true baseDps=${fullDpsBatch.baseDps} to match FullDPS=${fullDps}`,
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
