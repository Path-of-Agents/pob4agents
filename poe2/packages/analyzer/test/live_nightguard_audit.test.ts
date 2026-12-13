// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createBridgeClientWorkerAdapter,
  diagnoseBuild,
  loadConfigOptionsFromEngine,
} from "@pob4agents/analyzer";
import { isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import {
  BridgeClient,
  captureDigest,
  diffDigest,
  isValidEngineDir,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import { UnsupportedModsAuditSchema } from "@pob4agents/schema";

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

function engineSupportsNightguard(engineDir: string): boolean {
  if (engineDir.length === 0) {
    return false;
  }
  return loadConfigOptionsFromEngine({ engineDir }).some((opt) => opt.var === "reservedNightguard");
}

function findConnectedPathToKeystone(topoRaw: unknown, keystoneName: string): readonly number[] {
  assert.equal(isRecord(topoRaw), true, "expected topology record");
  if (!isRecord(topoRaw) || !Array.isArray(topoRaw.nodes)) {
    return [];
  }
  interface TopoNode {
    readonly id: number;
    readonly name: string;
    readonly isClassStart: boolean;
    readonly isAscendancy: boolean;
    readonly neighbors: readonly number[];
  }
  const byId = new Map<number, TopoNode>();
  let startId = 0;
  let targetId = 0;
  for (const item of topoRaw.nodes) {
    if (!isRecord(item) || typeof item.id !== "number") continue;
    const id = Math.trunc(item.id);
    const name = typeof item.name === "string" ? item.name : "";
    const isClassStart = item.isClassStart === true;
    const isAscendancy = item.isAscendancy === true;
    const rawNb = ownValue(item, "neighbors");
    const neighbors = Array.isArray(rawNb)
      ? rawNb
          .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
          .map(Math.trunc)
      : [];
    byId.set(id, { id, name, isClassStart, isAscendancy, neighbors });
    if (name === keystoneName) {
      targetId = id;
    }
    if (isClassStart && name.toLowerCase() === "six") {
      startId = id;
    }
  }
  assert.ok(startId > 0, "expected Monk (SIX) class start node in 1_0 tree");
  assert.ok(targetId > 0, `expected keystone '${keystoneName}' in 1_0 tree`);

  const parent = new Map<number, number | null>([[startId, null]]);
  const queue: number[] = [startId];
  for (let i = 0; i < queue.length; i += 1) {
    const cur = queue[i];
    if (cur === undefined) continue;
    if (cur === targetId) break;
    for (const nb of byId.get(cur)?.neighbors ?? []) {
      const nbNode = byId.get(nb);
      if (nbNode !== undefined && !nbNode.isAscendancy && !parent.has(nb)) {
        parent.set(nb, cur);
        queue.push(nb);
      }
    }
  }
  assert.equal(parent.has(targetId), true, `expected connected path to '${keystoneName}'`);
  const pathIds: number[] = [];
  for (let cur: number | null = targetId; cur !== null; cur = parent.get(cur) ?? null) {
    pathIds.push(cur);
  }
  pathIds.reverse();
  return pathIds;
}

function makeEmbraceTheNightXml(options: {
  readonly nodes: readonly number[];
  readonly configVar?: "reservedNightguard" | "reservedDarkness" | undefined;
  readonly reservedValue?: number | undefined;
  readonly customMods?: string | undefined;
}): string {
  const cfgLines: string[] = [];
  if (options.configVar !== undefined && options.reservedValue !== undefined) {
    cfgLines.push(`      <Input name="${options.configVar}" number="${options.reservedValue}"/>`);
  }
  if (options.customMods !== undefined) {
    cfgLines.push(`      <Input name="customMods" string="${options.customMods}"/>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="50" targetVersion="0_1" className="Monk" ascendClassName="Acolyte of Chayula" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="10" ascendClassId="2" nodes="${options.nodes.join(",")}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Spark" level="10" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
${cfgLines.join("\n")}
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;
}

describe("@pob4agents/analyzer — live PoB2 Nightguard (#2764) calculation, legacy reservedDarkness migration & audit", () => {
  const engineDir = resolveLiveEngineDir();
  const hasNightguardEngine = engineSupportsNightguard(engineDir);

  it("computes Embrace the Night Nightguard independently of Shadow Darkness, migrates reservedDarkness XML, and emits reservedNightguard config hints", {
    skip:
      engineDir.length === 0
        ? "Set POB2_ENGINE_DIR to a valid local PoB2 engine checkout to run live engine verification"
        : !hasNightguardEngine
          ? "POB2_ENGINE_DIR points to a pre-#2764 engine without reservedNightguard in ConfigOptions.lua"
          : false,
    timeout: 120_000,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-nightguard-"));
    const assets = locatePoe2Assets();
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      luaDir: assets.luaDir,
      slotName: "live_nightguard_audit",
      startupTimeoutMs: 45_000,
    });
    const started = await client.start();
    assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
    const worker = createBridgeClientWorkerAdapter(client, { engineDir });

    try {
      const topo = await client.call("get_tree_topology", { version: "1_0" }, 20_000);
      const embracePath = findConnectedPathToKeystone(topo, "Embrace the Night");

      // 1. Native reservedNightguard=30 + Shadow "+5 to Maximum Darkness" custom mod (must NOT affect Nightguard).
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(
            makeEmbraceTheNightXml({
              nodes: embracePath,
              configVar: "reservedNightguard",
              reservedValue: 30,
              customMods: "+5 to Maximum Darkness",
            }),
          ),
          mode: "replace",
        },
        30_000,
      );
      const statsRes1 = await client.call("get_stats", {}, 20_000);
      const stats1 = isRecord(statsRes1.stats) ? statsRes1.stats : {};
      assert.equal(stats1.Spirit, 0);
      assert.equal(stats1.Nightguard, 600);
      assert.equal(stats1.ReservedNightguard, 30);
      assert.equal(stats1.UnreservedNightguard, 570);
      const digest1 = await captureDigest(worker);

      const diag1 = await diagnoseBuild(worker, { engineDir });
      UnsupportedModsAuditSchema.parse(diag1.audit.unsupportedMods);
      assert.equal(diag1.summary.defence.Nightguard, 600);
      assert.equal(diag1.summary.defence.ReservedNightguard, 30);
      assert.equal(diag1.summary.defence.UnreservedNightguard, 570);
      assert.equal(diag1.summary.coreStats.Nightguard, 600);

      const embraceSuspect = diag1.audit.unsupportedMods.coreSuspects.find((e) =>
        e.sourceName.includes("Embrace the Night"),
      );
      assert.ok(embraceSuspect !== undefined, "expected Embrace the Night in coreSuspects");
      assert.ok(embraceSuspect.affectedDimensions.includes("ehp"));
      assert.ok(embraceSuspect.affectedDimensions.includes("sustain"));
      assert.ok(embraceSuspect.affectedDimensions.includes("mechanics"));
      assert.equal(embraceSuspect.directionHint, "uncertain");
      const ngHint = embraceSuspect.nativeConfigHints?.find((h) => h.var === "reservedNightguard");
      assert.ok(ngHint !== undefined, "expected reservedNightguard nativeConfigHint");
      assert.match(ngHint.note, /已在 Configuration 中显示/);
      assert.equal(
        diag1.audit.dirtyConfig.dirtyEntries.some(
          (d) => d.varName === "reservedNightguard" && d.reason === "hidden_varctrl_dirty",
        ),
        false,
      );

      // 2. Legacy XML with reservedDarkness=45 auto-migrates in ConfigTab:Load -> reservedNightguard=45.
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(
            makeEmbraceTheNightXml({
              nodes: embracePath,
              configVar: "reservedDarkness",
              reservedValue: 45,
            }),
          ),
          mode: "replace",
        },
        30_000,
      );
      const statsRes2 = await client.call("get_stats", {}, 20_000);
      const stats2 = isRecord(statsRes2.stats) ? statsRes2.stats : {};
      assert.equal(stats2.Spirit, 0);
      assert.equal(stats2.Nightguard, 600);
      assert.equal(stats2.ReservedNightguard, 45);
      assert.equal(stats2.UnreservedNightguard, 555);
      const digest2 = await captureDigest(worker);

      const diag2 = await diagnoseBuild(worker, { engineDir });
      assert.equal(diag2.summary.defence.ReservedNightguard, 45);
      assert.equal(diag2.summary.defence.UnreservedNightguard, 555);
      assert.equal(
        diag2.audit.dirtyConfig.dirtyEntries.some((d) => d.varName === "reservedDarkness"),
        false,
      );

      // diffDigest reports Nightguard reservation delta when Nightguard is active.
      const delta = diffDigest(digest1, digest2);
      const resDelta = delta.deltas.find((d) => d.stat === "ReservedNightguard");
      assert.ok(resDelta !== undefined);
      assert.equal(resDelta.before, 30);
      assert.equal(resDelta.after, 45);

      // 3. Control build without Embrace the Night omits Nightguard keys from summary.defence/coreStats.
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(makeEmbraceTheNightXml({ nodes: embracePath.slice(0, 1) })),
          mode: "replace",
        },
        30_000,
      );
      const diagControl = await diagnoseBuild(worker, { engineDir });
      assert.equal(diagControl.summary.defence.Nightguard, undefined);
      assert.equal(diagControl.summary.coreStats.Nightguard, undefined);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
