// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createBridgeClientWorkerAdapter, runAblate } from "@pob4agents/analyzer";
import { isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";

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

function collectConnectedRangerNodes(topoRaw: unknown, count: number): readonly number[] {
  assert.equal(isRecord(topoRaw), true, "expected topology record");
  if (!isRecord(topoRaw) || !Array.isArray(topoRaw.nodes)) {
    return [];
  }
  interface TopoEntry {
    readonly id: number;
    readonly name: string;
    readonly isClassStart: boolean;
    readonly isAscendancy: boolean;
    readonly isNotable: boolean;
    readonly neighbors: readonly number[];
  }
  const byId = new Map<number, TopoEntry>();
  let startId = 0;
  for (const item of topoRaw.nodes) {
    if (!isRecord(item) || typeof item.id !== "number") {
      continue;
    }
    const id = Math.trunc(item.id);
    const name = typeof item.name === "string" ? item.name : "";
    const isClassStart = item.isClassStart === true;
    const isAscendancy = item.isAscendancy === true;
    const isNotable = item.isNotable === true;
    const rawNb = ownValue(item, "neighbors");
    const neighbors = Array.isArray(rawNb)
      ? rawNb
          .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
          .map(Math.trunc)
      : [];
    byId.set(id, { id, name, isClassStart, isAscendancy, isNotable, neighbors });
    if (isClassStart && name.toLowerCase() === "ranger") {
      startId = id;
    }
  }
  assert.ok(startId > 0, "expected Ranger class start node in 1_0 tree");

  const visited = new Set<number>([startId]);
  const queue: number[] = [startId];
  const selected: number[] = [];
  for (let i = 0; i < queue.length && selected.length < count; i += 1) {
    const cur = queue[i];
    if (cur === undefined) {
      continue;
    }
    selected.push(cur);
    const nbs = [...(byId.get(cur)?.neighbors ?? [])].sort((a, b) => {
      const na = byId.get(a)?.isNotable === true ? 0 : 1;
      const nb = byId.get(b)?.isNotable === true ? 0 : 1;
      return na - nb || a - b;
    });
    for (const nb of nbs) {
      const nbNode = byId.get(nb);
      if (nbNode !== undefined && !nbNode.isAscendancy && !visited.has(nb)) {
        visited.add(nb);
        queue.push(nb);
      }
    }
  }
  assert.ok(selected.length >= 15, `expected >= 15 connected nodes, got ${selected.length}`);
  return selected;
}

function makeLiveAblateBuildXml(nodes: readonly number[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="2" ascendClassId="1" nodes="${nodes.join(",")}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" includeInFullDPS="false" mainActiveSkill="1" label="Main Bow">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Martial Tempo" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Primal Armament" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Lightning Infusion" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Inspiration" level="20" quality="0" enabled="false"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="false" mainActiveSkill="1" label="Secondary">
        <Gem nameSpec="Lightning Rod" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Scattershot" level="20" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="false" includeInFullDPS="false" mainActiveSkill="1" label="Disabled Group">
        <Gem nameSpec="Rain of Arrows" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
150% increased Physical Damage
Adds 30 to 60 Physical Damage
Adds 25 to 90 Lightning Damage
20% increased Attack Speed
</Item>
    <Item id="2">Rarity: RARE
Storm Coat
Sleek Jacket
Quality: 20
Implicits: 0
+120 to maximum Life
+40% to Fire Resistance
+40% to Cold Resistance
+40% to Lightning Resistance
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;
}

describe("@pob4agents/analyzer — live PoB2 engine ablate integration", () => {
  const engineDir = resolveLiveEngineDir();

  it("runs ablate --kind node (with pairs) and --kind gem on real PoB2 when FullDPS=0 and CombinedDPS>0", {
    skip:
      engineDir.length === 0
        ? "Set POB2_ENGINE_DIR to a valid local PoB2 engine checkout to run live ablate tests"
        : false,
    timeout: 120_000,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-ablate-"));
    let client: BridgeClient | undefined;
    try {
      const assets = locatePoe2Assets();
      client = new BridgeClient({
        engineDir,
        runtimeDir,
        luaDir: assets.luaDir,
        slotName: "live_ablate",
        startupTimeoutMs: 45_000,
      });
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      const worker = createBridgeClientWorkerAdapter(client, { engineDir });
      const topo = await client.call("get_tree_topology", { version: "1_0" }, 20_000);
      const nodes = collectConnectedRangerNodes(topo, 30);
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeLiveAblateBuildXml(nodes)), mode: "replace" },
        30_000,
      );

      const rawStatsRes = await client.call("get_stats", {}, 20_000);
      const rawStats = isRecord(rawStatsRes.stats) ? rawStatsRes.stats : {};
      assert.equal(
        rawStats.FullDPS === undefined || rawStats.FullDPS === 0,
        true,
        `expected FullDPS to be 0/absent on default build, got ${String(rawStats.FullDPS)}`,
      );
      assert.ok(
        typeof rawStats.CombinedDPS === "number" && rawStats.CombinedDPS > 0,
        `expected CombinedDPS > 0, got ${String(rawStats.CombinedDPS)}`,
      );
      const expectedBaselineDps = rawStats.CombinedDPS;

      // 1. Node ablation via eval_node_paths batch + pair interactions
      const tNodeStart = Date.now();
      const nodeReport = await runAblate(worker, { kind: "node", metric: "dps", pairs: 2 });
      const nodeElapsedMs = Date.now() - tNodeStart;

      assert.equal(nodeReport.ok, true);
      assert.equal(nodeReport.baseline.dpsKey, "CombinedDPS");
      assert.equal(nodeReport.baseline.dps, expectedBaselineDps);
      assert.ok(
        nodeReport.candidateCount >= 20,
        `expected >= 20 passive node candidates, got ${nodeReport.candidateCount}`,
      );
      assert.equal(nodeReport.evaluated, nodeReport.candidateCount);
      assert.equal(
        nodeReport.skipped,
        0,
        `unexpected skipped nodes: ${JSON.stringify(nodeReport.skippedCandidates.slice(0, 5))}`,
      );
      assert.equal(nodeReport.complete, true);
      assert.ok(nodeReport.ranked.length > 0, "expected non-empty node ranking");
      assert.ok(
        nodeReport.ranked.some((row) => row.loss > 0),
        "expected at least one passive node with positive DPS loss",
      );
      assert.ok(
        nodeReport.ranked.some((row) => !row.label.startsWith("node ")),
        "expected topology-enriched passive node names",
      );
      assert.equal(nodeReport.pairs.length, 2, "expected 2 node pair interactions");
      assert.ok(nodeElapsedMs < 30_000, `batch node ablate took too long: ${nodeElapsedMs}ms`);

      // 2. Gem ablation via CoW what-if (reading real list_skills group.gems + WhatIfMetricDelta)
      const tGemStart = Date.now();
      const gemReport = await runAblate(worker, { kind: "gem", metric: "dps" });
      const gemElapsedMs = Date.now() - tGemStart;

      assert.equal(gemReport.ok, true);
      assert.equal(gemReport.baseline.dpsKey, "CombinedDPS");
      assert.equal(gemReport.baseline.dps, expectedBaselineDps);
      // Group 1 has 4 enabled gems (1 disabled skipped), Group 2 has 2 enabled gems, Group 3 is disabled.
      assert.ok(
        gemReport.candidateCount >= 6,
        `expected >= 6 enabled gem candidates, got ${gemReport.candidateCount}`,
      );
      assert.equal(gemReport.evaluated, gemReport.candidateCount);
      assert.equal(
        gemReport.skipped,
        0,
        `unexpected skipped gems: ${JSON.stringify(gemReport.skippedCandidates)}`,
      );
      assert.equal(gemReport.complete, true);
      assert.equal(gemReport.qualityComplete, true);
      assert.ok(
        gemReport.ranked.length >= 6,
        "expected all enabled gems ranked (including zero-DPS secondary gems)",
      );
      assert.ok(
        (gemReport.ranked[0]?.loss ?? 0) > 0,
        `expected top gem to have positive DPS loss, got ${JSON.stringify(gemReport.ranked[0])}`,
      );
      assert.ok(
        gemReport.ranked.some((row) => row.label.includes("Lightning Arrow")),
        "expected Lightning Arrow in gem ranking",
      );
      assert.equal(
        gemReport.ranked.some(
          (row) => row.label.includes("Inspiration") || row.label.includes("Rain of Arrows"),
        ),
        false,
        "disabled gems/groups must not be enumerated",
      );
      assert.ok(gemElapsedMs < 60_000, `gem ablate took too long: ${gemElapsedMs}ms`);

      // 3. Verify zero baseline drift after both ablate runs.
      const postStatsRes = await client.call("get_stats", {}, 20_000);
      const postStats = isRecord(postStatsRes.stats) ? postStatsRes.stats : {};
      assert.equal(postStats.CombinedDPS, expectedBaselineDps);
    } finally {
      if (client !== undefined) {
        await client.close();
      }
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
