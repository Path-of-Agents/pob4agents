// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  createBridgeClientWorkerAdapter,
  createTransportWorkerAdapter,
  evaluateInstillsLive,
  loadRuneInstillCatalogFromDir,
} from "@pob4agents/analyzer";
import {
  APP_DIR_NAME,
  type BridgeTransport,
  isRecord,
  ok,
  ownValue,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  BridgeClient,
  callEvalUnallocatedNotables,
  isValidEngineDir,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import {
  type EvalUnallocatedNotableItem,
  type EvalUnallocatedNotablesRequest,
  EvalUnallocatedNotablesRequestSchema,
  type EvalUnallocatedNotablesResponse,
  EvalUnallocatedNotablesResponseSchema,
} from "@pob4agents/schema";
import { parseRuneInstillCatalog, type RankedCandidate } from "@pob4agents/solvers";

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

function makeMockCatalog(count: number) {
  const instills = [];
  for (let i = 1; i <= count; i += 1) {
    // Make node #1 a cheap Pareto budget candidate (Ire/Ire/Ire = cheap),
    // and others more expensive so Pareto frontier includes low-cost nodes beyond Top-25.
    const emotion = i === 1 ? "Ire" : "Guilt";
    instills.push({
      name: `Notable ${i}`,
      zh_cn: `大点${i}`,
      node_id: 20_000 + i,
      recipe: [emotion, emotion, emotion],
      stats: ["10% increased Attack Damage"],
    });
  }
  const parsed = parseRuneInstillCatalog({
    version: "1.0",
    runes: [],
    emotions: [
      {
        short: "Ire",
        legacy_name: "Distilled Ire",
        live_name: "Liquid Ire",
        metadata_id: "Metadata/Items/Currency/DistilledEmotionIre",
        tier_level: 1,
        zh_cn: "愤怒",
        zh_tw: "憤怒",
      },
      {
        short: "Guilt",
        legacy_name: "Distilled Guilt",
        live_name: "Liquid Guilt",
        metadata_id: "Metadata/Items/Currency/DistilledEmotionGuilt",
        tier_level: 2,
        zh_cn: "内疚",
        zh_tw: "內疚",
      },
    ],
    excluded_jewel_emotions: [],
    instills,
  });
  assert.equal(parsed.ok, true);
  return parsed.value;
}

interface RecordedEvalCall {
  readonly nodeIds: readonly number[];
  readonly skipEHP: boolean | undefined;
  readonly skipTranslate: boolean | undefined;
  readonly useFullDPS: boolean | undefined;
  readonly metric: string | undefined;
}

function makeTwoPassMockWorker(amuletRaw: string) {
  const evalCalls: RecordedEvalCall[] = [];
  const transport: BridgeTransport = {
    start: async () => ok(undefined),
    health: async () => ok({ ready: true, backend: "mock" }),
    close: async () => undefined,
    request: async (req) => {
      const reply = (result: Record<string, unknown>) => ok({ id: req.id, result, durationMs: 1 });
      if (req.method === "get_tree_state") {
        return reply({ allocatedNodes: [1], overrides: {} });
      }
      if (req.method === "list_items") {
        return reply({
          slots: [{ name: "Amulet", selItemId: 1 }],
          items: [{ id: 1, type: "Amulet", baseName: "Gold Amulet", raw: amuletRaw }],
        });
      }
      if (req.method === "eval_unallocated_notables") {
        const params = isRecord(req.params) ? req.params : {};
        const rawIds = ownValue(params, "nodeIds");
        const nodeIds = Array.isArray(rawIds)
          ? rawIds.filter((n): n is number => typeof n === "number")
          : [];
        const skipEHP = typeof params.skipEHP === "boolean" ? params.skipEHP : undefined;
        const skipTranslate =
          typeof params.skipTranslate === "boolean" ? params.skipTranslate : undefined;
        const useFullDPS = typeof params.useFullDPS === "boolean" ? params.useFullDPS : undefined;
        const metric = typeof params.metric === "string" ? params.metric : undefined;
        evalCalls.push({ nodeIds, skipEHP, skipTranslate, useFullDPS, metric });

        const nodes = nodeIds.map((id) => {
          const idx = id - 20_000;
          // Top candidate (#45) gains tiny +0.5% DPS while losing -8% EHP (triggers tradeoff warning only when Pass 2 populates exact EHP!).
          const dpsDelta = idx === 45 ? 500 : idx === 1 ? 50 : idx * 10;
          const trueEhpDelta = idx === 45 ? -1600 : idx === 1 ? 400 : idx * 20;
          const ehpDelta = skipEHP === true ? 0 : trueEhpDelta;
          return {
            id,
            name: `Notable ${idx}`,
            kind: "notable",
            anointable: true,
            dps: 100_000 + dpsDelta,
            dpsDelta,
            dpsPct: (dpsDelta / 100_000) * 100,
            ehp: 20_000 + ehpDelta,
            ehpDelta,
            ehpPct: (ehpDelta / 20_000) * 100,
            ...(metric !== undefined
              ? { metric: 100 + idx, metricDelta: idx, metricPct: idx }
              : {}),
          };
        });
        return reply({
          useFullDPS: useFullDPS === true,
          dpsKey: useFullDPS === true ? "FullDPS" : "CombinedDPS",
          baseDps: 100_000,
          baseEhp: 20_000,
          ...(metric !== undefined ? { metricKey: metric, baseMetric: 100 } : {}),
          nodes,
          evaluatedCount: nodes.length,
          skippedLockedCount: 0,
          errorCount: 0,
          elapsedMs: 3,
        });
      }
      return reply({});
    },
  };
  const worker = createTransportWorkerAdapter(transport, {
    caps: { evalUnallocatedNotables: true },
  });
  return { worker, evalCalls };
}

function assertCandidateClose(
  actual: RankedCandidate | null | undefined,
  expected: RankedCandidate | null | undefined,
  label: string,
): void {
  if (expected === null || expected === undefined) {
    assert.equal(actual ?? null, null, `${label} must be null`);
    return;
  }
  assert.ok(actual !== null && actual !== undefined, `${label} must be present`);
  assert.equal(actual.name, expected.name, `${label} name mismatch`);
  assert.ok(
    Math.abs(actual.gain - expected.gain) <= 1e-4 * Math.max(1, Math.abs(expected.gain)),
    `${label} gain mismatch: got ${actual.gain}, expected ${expected.gain}`,
  );
  assert.ok(
    Math.abs(actual.gainPct - expected.gainPct) <= 1e-3,
    `${label} gainPct mismatch: got ${actual.gainPct}, expected ${expected.gainPct}`,
  );
  assert.ok(
    Math.abs((actual.deltaEhp ?? 0) - (expected.deltaEhp ?? 0)) <=
      1e-2 * Math.max(1, Math.abs(expected.deltaEhp ?? 0)),
    `${label} deltaEhp mismatch: got ${actual.deltaEhp}, expected ${expected.deltaEhp}`,
  );
  assert.ok(
    Math.abs((actual.deltaEhpPct ?? 0) - (expected.deltaEhpPct ?? 0)) <= 1e-2,
    `${label} deltaEhpPct mismatch: got ${actual.deltaEhpPct}, expected ${expected.deltaEhpPct}`,
  );
}

function assertExactNodeMatchesCandidate(
  cand: RankedCandidate,
  exactRow: EvalUnallocatedNotableItem,
  metric: "CombinedDPS" | "FullDPS" | "balanced" | "TotalEHP" | "Spirit",
  label: string,
): void {
  const expectedGain =
    metric === "balanced"
      ? exactRow.dpsPct + 0.6 * exactRow.ehpPct
      : metric === "TotalEHP"
        ? exactRow.ehpDelta
        : metric === "Spirit"
          ? (exactRow.metricDelta ?? 0)
          : exactRow.dpsDelta;
  const expectedGainPct =
    metric === "balanced"
      ? exactRow.dpsPct + 0.6 * exactRow.ehpPct
      : metric === "TotalEHP"
        ? exactRow.ehpPct
        : metric === "Spirit"
          ? (exactRow.metricPct ?? 0)
          : exactRow.dpsPct;
  assert.ok(
    Math.abs(cand.gain - expectedGain) <= 1e-3 * Math.max(1, Math.abs(expectedGain)),
    `${label} gain vs exactBatch mismatch: got ${cand.gain}, exact ${expectedGain}`,
  );
  assert.ok(
    Math.abs(cand.gainPct - expectedGainPct) <= 1e-2,
    `${label} gainPct vs exactBatch mismatch: got ${cand.gainPct}, exact ${expectedGainPct}`,
  );
  assert.ok(
    Math.abs((cand.deltaEhp ?? 0) - exactRow.ehpDelta) <=
      1e-1 * Math.max(1, Math.abs(exactRow.ehpDelta)),
    `${label} deltaEhp vs exactBatch mismatch: got ${cand.deltaEhp}, exact ${exactRow.ehpDelta}`,
  );
  assert.ok(
    Math.abs((cand.deltaEhpPct ?? 0) - exactRow.ehpPct) <= 2e-2,
    `${label} deltaEhpPct vs exactBatch mismatch: got ${cand.deltaEhpPct}, exact ${exactRow.ehpPct}`,
  );
}

function assertNodeRowClose(
  actual: EvalUnallocatedNotableItem,
  expected: EvalUnallocatedNotableItem,
  label: string,
): void {
  assert.equal(actual.id, expected.id, `${label} id`);
  assert.ok(
    Math.abs(actual.dps - expected.dps) <= 1e-6 * Math.max(1, Math.abs(expected.dps)),
    `${label} dps: ${actual.dps} vs ${expected.dps}`,
  );
  assert.ok(
    Math.abs(actual.dpsDelta - expected.dpsDelta) <=
      1e-6 * Math.max(1, Math.abs(expected.dpsDelta)),
    `${label} dpsDelta: ${actual.dpsDelta} vs ${expected.dpsDelta}`,
  );
  assert.ok(
    Math.abs(actual.ehp - expected.ehp) <= 1e-6 * Math.max(1, Math.abs(expected.ehp)),
    `${label} ehp: ${actual.ehp} vs ${expected.ehp}`,
  );
  assert.ok(
    Math.abs(actual.ehpDelta - expected.ehpDelta) <=
      1e-6 * Math.max(1, Math.abs(expected.ehpDelta)),
    `${label} ehpDelta: ${actual.ehpDelta} vs ${expected.ehpDelta}`,
  );
  if (expected.metric !== undefined) {
    assert.ok(
      Math.abs((actual.metric ?? 0) - expected.metric) <=
        1e-6 * Math.max(1, Math.abs(expected.metric)),
      `${label} metric: ${actual.metric} vs ${expected.metric}`,
    );
  }
}

function assertPass1NodeRowClose(
  actual: EvalUnallocatedNotableItem,
  expected: EvalUnallocatedNotableItem,
  skipEhp: boolean,
  label: string,
): void {
  assert.equal(actual.id, expected.id, `${label} id`);
  assert.ok(
    Math.abs(actual.dps - expected.dps) <= 1e-6 * Math.max(1, Math.abs(expected.dps)),
    `${label} dps: ${actual.dps} vs ${expected.dps}`,
  );
  assert.ok(
    Math.abs(actual.dpsDelta - expected.dpsDelta) <=
      1e-6 * Math.max(1, Math.abs(expected.dpsDelta)),
    `${label} dpsDelta: ${actual.dpsDelta} vs ${expected.dpsDelta}`,
  );
  assert.ok(
    Math.abs(actual.dpsPct - expected.dpsPct) <= 1e-4,
    `${label} dpsPct: ${actual.dpsPct} vs ${expected.dpsPct}`,
  );
  if (skipEhp) {
    assert.equal(actual.ehpDelta, 0, `${label} skipEHP pass1 must leave ehpDelta=0`);
    assert.equal(actual.ehpPct, 0, `${label} skipEHP pass1 must leave ehpPct=0`);
  } else {
    assert.ok(
      Math.abs(actual.ehp - expected.ehp) <= 1e-6 * Math.max(1, Math.abs(expected.ehp)),
      `${label} ehp: ${actual.ehp} vs ${expected.ehp}`,
    );
    assert.ok(
      Math.abs(actual.ehpDelta - expected.ehpDelta) <=
        1e-6 * Math.max(1, Math.abs(expected.ehpDelta)),
      `${label} ehpDelta: ${actual.ehpDelta} vs ${expected.ehpDelta}`,
    );
    assert.ok(
      Math.abs(actual.ehpPct - expected.ehpPct) <= 1e-4,
      `${label} ehpPct: ${actual.ehpPct} vs ${expected.ehpPct}`,
    );
  }
  if (expected.metric !== undefined) {
    assert.ok(
      Math.abs((actual.metric ?? 0) - expected.metric) <=
        1e-6 * Math.max(1, Math.abs(expected.metric)),
      `${label} metric: ${actual.metric} vs ${expected.metric}`,
    );
    assert.ok(
      Math.abs((actual.metricDelta ?? 0) - (expected.metricDelta ?? 0)) <=
        1e-6 * Math.max(1, Math.abs(expected.metricDelta ?? 0)),
      `${label} metricDelta: ${actual.metricDelta} vs ${expected.metricDelta}`,
    );
    assert.ok(
      Math.abs((actual.metricPct ?? 0) - (expected.metricPct ?? 0)) <= 1e-4,
      `${label} metricPct: ${actual.metricPct} vs ${expected.metricPct}`,
    );
  }
}

interface CapturedEvalBatchCall {
  readonly req: EvalUnallocatedNotablesRequest;
  readonly res: EvalUnallocatedNotablesResponse;
}

function createRecordingEvalWorker(base: AnalyzerWorker): {
  readonly worker: AnalyzerWorker;
  readonly calls: CapturedEvalBatchCall[];
} {
  const calls: CapturedEvalBatchCall[] = [];
  const worker: AnalyzerWorker = {
    ...base,
    async call(method, params, timeoutMs) {
      const raw = await base.call(method, params, timeoutMs);
      if (method === "eval_unallocated_notables") {
        calls.push({
          req: EvalUnallocatedNotablesRequestSchema.parse(params),
          res: EvalUnallocatedNotablesResponseSchema.parse(raw),
        });
      }
      return raw;
    },
  };
  return { worker, calls };
}

const UNACCEL_CHUNK = 40;

const LIVE_EQUIV_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1" includeInFullDPS="true">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Martial Tempo" level="20" quality="20" enabled="true"/>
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
Sockets: S S
Implicits: 0
Adds 30 to 60 Physical Damage
Adds 20 to 50 Lightning Damage
</Item>
    <Item id="2">Rarity: RARE
Storm Coat
Sleek Jacket
Quality: 20
Sockets: S S
Implicits: 0
+90 to maximum Life
+30 to Spirit
+30% to Fire Resistance
</Item>
    <Item id="3">Rarity: RARE
Solar Pendant
Gold Amulet
Implicits: 1
Allocates Heart of Thunder
+50 to maximum Life
+35 to Spirit
+25% to Lightning Resistance
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
      <Slot name="Amulet" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

function createUnaccelReferenceWorker(
  worker: AnalyzerWorker,
  client: BridgeClient,
): AnalyzerWorker {
  return {
    ...worker,
    async call(method, params, timeoutMs) {
      if (method === "eval_unallocated_notables") {
        const parsed = EvalUnallocatedNotablesRequestSchema.parse(params);
        const { skipEHP: _drop, nodeIds, ...rest } = parsed;
        if (nodeIds !== undefined && nodeIds.length > UNACCEL_CHUNK) {
          const mergedNodes: EvalUnallocatedNotableItem[] = [];
          let firstRes: Awaited<ReturnType<typeof callEvalUnallocatedNotables>> | null = null;
          let skippedLockedCount = 0;
          let errorCount = 0;
          let elapsedMs = 0;
          for (let i = 0; i < nodeIds.length; i += UNACCEL_CHUNK) {
            const chunk = nodeIds.slice(i, i + UNACCEL_CHUNK);
            const part = await callEvalUnallocatedNotables(
              client,
              { ...rest, nodeIds: chunk },
              timeoutMs ?? 60_000,
            );
            if (firstRes === null) firstRes = part;
            mergedNodes.push(...part.nodes);
            skippedLockedCount += part.skippedLockedCount;
            errorCount += part.errorCount;
            elapsedMs += part.elapsedMs;
          }
          assert.ok(firstRes !== null);
          return {
            ...firstRes,
            nodes: mergedNodes,
            evaluatedCount: mergedNodes.length,
            skippedLockedCount,
            errorCount,
            elapsedMs,
          };
        }
        return client.call("eval_unallocated_notables", { ...rest, nodeIds }, timeoutMs);
      }
      return worker.call(method, params, timeoutMs);
    },
  };
}

async function verifyMetricLiveEquivalence(params: {
  readonly worker: AnalyzerWorker;
  readonly refWorker: AnalyzerWorker;
  readonly catalog: ReturnType<typeof loadRuneInstillCatalogFromDir>;
  readonly engineDir: string;
  readonly metric: "CombinedDPS" | "FullDPS" | "balanced" | "TotalEHP" | "Spirit";
}): Promise<void> {
  const { worker, refWorker, catalog, engineDir, metric } = params;
  const expectsTwoPass = metric === "CombinedDPS" || metric === "FullDPS" || metric === "Spirit";

  const fastRec = createRecordingEvalWorker(worker);
  const refRec = createRecordingEvalWorker(refWorker);

  const fastRep = await evaluateInstillsLive(fastRec.worker, {
    catalog,
    metric,
    limit: 15,
    engineDir,
  });
  const refRep = await evaluateInstillsLive(refRec.worker, {
    catalog,
    metric,
    limit: 15,
    engineDir,
  });

  // Verify Pass 1 actually hit the fast channel (>40 candidates, skipEHP=true for 2-pass metrics)
  // and compare EVERY Pass 1 node against the <=40 chunked unaccelerated reference by nodeId.
  assert.equal(
    fastRec.calls.length,
    expectsTwoPass ? 2 : 1,
    `${metric} expected ${expectsTwoPass ? 2 : 1} eval_unallocated_notables call(s), got ${fastRec.calls.length}`,
  );
  assert.ok(refRec.calls.length >= 1, `${metric} refWorker must record Pass 1 call`);
  const fastPass1 = fastRec.calls[0];
  const refPass1 = refRec.calls[0];
  assert.ok(fastPass1 !== undefined && refPass1 !== undefined);
  assert.equal(
    fastPass1.req.skipEHP,
    expectsTwoPass ? true : undefined,
    `${metric} Pass 1 skipEHP flag mismatch`,
  );
  assert.ok(
    fastPass1.res.evaluatedCount > UNACCEL_CHUNK,
    `${metric} Pass 1 must cross >${UNACCEL_CHUNK} fastEnv threshold, got ${fastPass1.res.evaluatedCount}`,
  );
  assert.equal(fastPass1.res.errorCount, 0, `${metric} fastPass1 errorCount`);
  assert.equal(refPass1.res.errorCount, 0, `${metric} refPass1 errorCount`);

  const refPass1ById = new Map(refPass1.res.nodes.map((n) => [n.id, n]));
  assert.equal(
    fastPass1.res.nodes.length,
    refPass1ById.size,
    `${metric} Pass 1 node count vs unaccelerated reference`,
  );
  for (const fastRow of fastPass1.res.nodes) {
    const refRow = refPass1ById.get(fastRow.id);
    assert.ok(refRow !== undefined, `${metric} refPass1 missing node ${fastRow.id}`);
    assertPass1NodeRowClose(fastRow, refRow, expectsTwoPass, `${metric}:pass1:${fastRow.id}`);
  }

  // Also verify final reported topCandidates + paretoFrontier against the <=40 unaccelerated ground truth.
  for (const cand of [...fastRep.topCandidates, ...fastRep.paretoFrontier]) {
    const nid = cand.details.nodeId;
    assert.equal(typeof nid, "number", `${metric} candidate ${cand.name} must carry nodeId`);
    const exactRow = typeof nid === "number" ? refPass1ById.get(nid) : undefined;
    assert.ok(exactRow !== undefined, `${metric} refPass1 missing candidate node ${String(nid)}`);
    assertExactNodeMatchesCandidate(cand, exactRow, metric, `${metric}:${cand.name}`);
  }

  assert.equal(fastRep.evaluatedCount, refRep.evaluatedCount, `${metric} evaluatedCount`);
  assert.equal(
    fastRep.topCandidates.length,
    refRep.topCandidates.length,
    `${metric} topCandidates length`,
  );
  assertCandidateClose(fastRep.bisAnchor, refRep.bisAnchor, `${metric} bisAnchor`);
  assertCandidateClose(fastRep.budgetChampion, refRep.budgetChampion, `${metric} budgetChampion`);
  assert.equal(
    fastRep.paretoFrontier.length,
    refRep.paretoFrontier.length,
    `${metric} paretoFrontier length`,
  );
  for (let i = 0; i < refRep.topCandidates.length; i += 1) {
    assertCandidateClose(fastRep.topCandidates[i], refRep.topCandidates[i], `${metric} top[${i}]`);
  }
  for (let i = 0; i < refRep.paretoFrontier.length; i += 1) {
    assertCandidateClose(
      fastRep.paretoFrontier[i],
      refRep.paretoFrontier[i],
      `${metric} pareto[${i}]`,
    );
  }
}

async function verifyBoundaryAndHygieneLive(
  client: BridgeClient,
  catalog: ReturnType<typeof loadRuneInstillCatalogFromDir>,
): Promise<void> {
  // Build the real evaluable candidate pool (present in pinned tree, non-ascendancy, unallocated, unlocked)
  // so 40 vs 41 truly crosses the `> 40` fastEnv threshold instead of shrinking below 40 after filtering.
  const fullPool = await callEvalUnallocatedNotables(
    client,
    {
      nodeIds: catalog.instills.map((i) => i.nodeId),
      includeKeystones: false,
      useFullDPS: false,
      skipEHP: true,
      skipTranslate: true,
    },
    60_000,
  );
  assert.equal(fullPool.errorCount, 0);
  const validPoolIds = fullPool.nodes.map((n) => n.id);
  const validPoolSet = new Set(validPoolIds);
  const belowTalisman = validPoolIds.filter((id) => id < 39935);
  const aboveTalisman = validPoolIds.filter((id) => id > 39935);
  assert.ok(
    belowTalisman.length >= 20 && aboveTalisman.length >= 21,
    `expected >=20 valid notables below and >=21 above #39935, got ${belowTalisman.length}/${aboveTalisman.length}`,
  );
  const sampleIds41 = [...belowTalisman.slice(0, 20), ...aboveTalisman.slice(0, 21)];
  assert.equal(sampleIds41.length, 41);

  const batch40a = await callEvalUnallocatedNotables(
    client,
    { nodeIds: sampleIds41.slice(0, 40), includeKeystones: false, useFullDPS: false },
    60_000,
  );
  const batch40b = await callEvalUnallocatedNotables(
    client,
    { nodeIds: sampleIds41.slice(40, 41), includeKeystones: false, useFullDPS: false },
    60_000,
  );
  const batch41 = await callEvalUnallocatedNotables(
    client,
    { nodeIds: sampleIds41, includeKeystones: false, useFullDPS: false },
    60_000,
  );
  assert.equal(batch40a.evaluatedCount, 40, "40-node batch must evaluate all 40 valid candidates");
  assert.equal(batch40b.evaluatedCount, 1, "1-node tail batch must evaluate 1 valid candidate");
  assert.equal(batch41.evaluatedCount, 41, "41-node batch must evaluate all 41 valid candidates");
  assert.ok(
    batch41.evaluatedCount > UNACCEL_CHUNK,
    `41-node batch must cross >${UNACCEL_CHUNK} fastEnv threshold, got ${batch41.evaluatedCount}`,
  );
  const ref40Map = new Map([...batch40a.nodes, ...batch40b.nodes].map((n) => [n.id, n]));
  assert.equal(batch41.nodes.length, ref40Map.size, "40/41 boundary evaluated count");
  for (const row of batch41.nodes) {
    const exp = ref40Map.get(row.id);
    assert.ok(exp !== undefined, `40/41 missing ref node ${row.id}`);
    assertNodeRowClose(row, exp, `boundary40_41:${row.id}`);
  }

  // Necromantic Talisman (#39935) inside a >40 fastEnv batch must be evaluated and must not poison subsequent nodes.
  const talismanBatchIds = [39935, ...sampleIds41];
  const talismanFast = await callEvalUnallocatedNotables(
    client,
    { nodeIds: talismanBatchIds, includeKeystones: true, useFullDPS: false },
    60_000,
  );
  assert.equal(talismanFast.errorCount, 0);
  assert.ok(
    talismanFast.evaluatedCount > UNACCEL_CHUNK,
    `talismanFast must cross >${UNACCEL_CHUNK} fastEnv threshold, got ${talismanFast.evaluatedCount}`,
  );
  const talismanIdx = talismanFast.nodes.findIndex((n) => n.id === 39935);
  assert.ok(
    talismanIdx >= 0,
    "Necromantic Talisman (#39935) must be evaluated in talismanFast batch",
  );
  let comparedAfterTalisman = 0;
  for (let i = 0; i < talismanFast.nodes.length; i += 1) {
    const row = talismanFast.nodes[i];
    if (row === undefined || row.id === 39935) continue;
    const exp = ref40Map.get(row.id);
    assert.ok(exp !== undefined, `postTalisman missing ref node ${row.id}`);
    assertNodeRowClose(row, exp, `postTalisman:${row.id}`);
    if (i > talismanIdx) {
      comparedAfterTalisman += 1;
    }
  }
  assert.ok(
    comparedAfterTalisman >= 20,
    `expected >=20 nodes evaluated and compared after #39935, got ${comparedAfterTalisman}`,
  );

  // Same-modKey dual-node equivalence (live engine): cached pair batch matches 1-by-1 uncached calls.
  const byStatSig = new Map<string, number[]>();
  for (const inst of catalog.instills) {
    if (inst.stats.length === 0 || !validPoolSet.has(inst.nodeId)) continue;
    const sig = inst.stats.join("|");
    const list = byStatSig.get(sig) ?? [];
    list.push(inst.nodeId);
    byStatSig.set(sig, list);
  }
  const dupPair = Array.from(byStatSig.values()).find((ids) => ids.length >= 2);
  if (dupPair !== undefined && dupPair[0] !== undefined && dupPair[1] !== undefined) {
    const [idA, idB] = dupPair;
    const singleA = await callEvalUnallocatedNotables(
      client,
      { nodeIds: [idA], includeKeystones: false, useFullDPS: false },
      30_000,
    );
    const singleB = await callEvalUnallocatedNotables(
      client,
      { nodeIds: [idB], includeKeystones: false, useFullDPS: false },
      30_000,
    );
    const pairBatch = await callEvalUnallocatedNotables(
      client,
      { nodeIds: [idA, idB], includeKeystones: false, useFullDPS: false },
      30_000,
    );
    const pairMap = new Map(pairBatch.nodes.map((n) => [n.id, n]));
    for (const singleRes of [singleA, singleB]) {
      for (const exp of singleRes.nodes) {
        const got = pairMap.get(exp.id);
        assert.ok(got !== undefined, `dupPair missing node ${exp.id}`);
        assertNodeRowClose(got, exp, `dupPair:${exp.id}`);
      }
    }
  }
}

describe("instill rank two-pass fast screening and exact verification", () => {
  it("screens full pool with skipEHP=true then verifies Top-N + Pareto frontier with exact EHP and tradeoff warnings", async () => {
    const catalog = makeMockCatalog(50);
    const anointedAmulet = [
      "Rarity: RARE",
      "Solar Locket",
      "Gold Amulet",
      "Implicits: 1",
      "Allocates Existing Anoint",
      "+40 to maximum Life",
    ].join("\n");
    const { worker, evalCalls } = makeTwoPassMockWorker(anointedAmulet);

    const rep = await evaluateInstillsLive(worker, {
      catalog,
      metric: "CombinedDPS",
      limit: 10,
    });

    assert.equal(evalCalls.length, 2, "must execute Pass 1 fast screen + Pass 2 exact verify");
    assert.equal(evalCalls[0]?.nodeIds.length, 50);
    assert.equal(evalCalls[0]?.skipEHP, true);
    assert.equal(evalCalls[0]?.skipTranslate, true);

    const pass2Ids = new Set(evalCalls[1]?.nodeIds ?? []);
    assert.equal(evalCalls[1]?.skipEHP, undefined, "Pass 2 must compute full exact EHP");
    assert.equal(evalCalls[1]?.skipTranslate, true);
    assert.ok(pass2Ids.size >= 25, `Pass 2 shortlist must cover >=25 nodes, got ${pass2Ids.size}`);
    assert.equal(
      pass2Ids.has(20_001),
      true,
      "Pass 2 shortlist must include cheap Pareto candidate #1 even when outside Top-25 raw DPS",
    );
    assert.equal(pass2Ids.has(20_045), true);

    assert.equal(rep.topCandidates[0]?.name, "Notable 45");
    assert.equal(rep.topCandidates[0]?.deltaEhp, -1600);
    assert.equal(rep.topCandidates[0]?.deltaEhpPct, -8);
    assert.ok(
      rep.warnings.some((w) => w.includes("[instill-ehp-tradeoff]")),
      "must emit [instill-ehp-tradeoff] warning from exact Pass-2 EHP",
    );
    const budgetCand = rep.paretoFrontier.find((c) => c.name === "Notable 1");
    assert.equal(budgetCand?.deltaEhp, 400, "Pareto frontier candidate must have exact Pass-2 EHP");
  });

  it("uses single exact pass without skipEHP for EHP-dependent metrics and small pools, and scales shortlist with limit", async () => {
    const largeCatalog = makeMockCatalog(50);
    const smallCatalog = makeMockCatalog(12);
    const bareAmulet = "Rarity: RARE\nSolar Locket\nGold Amulet\nImplicits: 0\n+40 to maximum Life";

    const balMock = makeTwoPassMockWorker(bareAmulet);
    await evaluateInstillsLive(balMock.worker, {
      catalog: largeCatalog,
      metric: "balanced",
      limit: 10,
    });
    assert.equal(balMock.evalCalls.length, 1, "balanced must run single full-EHP pass");
    assert.equal(balMock.evalCalls[0]?.skipEHP, undefined);

    const ehpMock = makeTwoPassMockWorker(bareAmulet);
    await evaluateInstillsLive(ehpMock.worker, {
      catalog: largeCatalog,
      metric: "TotalEHP",
      limit: 10,
    });
    assert.equal(ehpMock.evalCalls.length, 1, "TotalEHP must run single full-EHP pass");
    assert.equal(ehpMock.evalCalls[0]?.skipEHP, undefined);

    const smallMock = makeTwoPassMockWorker(bareAmulet);
    await evaluateInstillsLive(smallMock.worker, {
      catalog: smallCatalog,
      metric: "CombinedDPS",
      limit: 10,
    });
    assert.equal(smallMock.evalCalls.length, 1, "pool <= 25 must skip 2-pass split");
    assert.equal(smallMock.evalCalls[0]?.skipEHP, undefined);

    const bigLimitMock = makeTwoPassMockWorker(bareAmulet);
    await evaluateInstillsLive(bigLimitMock.worker, {
      catalog: largeCatalog,
      metric: "CombinedDPS",
      limit: 32,
    });
    assert.equal(bigLimitMock.evalCalls.length, 2);
    assert.ok(
      (bigLimitMock.evalCalls[1]?.nodeIds.length ?? 0) >= 32,
      "Pass 2 shortlist must expand to at least limit when limit > 25",
    );
  });

  const engineDir = resolveLiveEngineDir();
  it("matches unaccelerated single-pass evaluation with zero ranking/value drift on live PoB2 engine across all metrics, 40/41 threshold, Necromantic Talisman, and duplicate modKeys", {
    skip: engineDir.length === 0 ? "PoB2 engine not installed in environment" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-instill-fast-eq-"));
    const client = new BridgeClient({
      slotName: "main",
      engineDir,
      runtimeDir,
      startupTimeoutMs: 45_000,
      defaultTimeoutMs: 120_000,
    });
    try {
      await client.start();
      await client.call("import_code", { code: xmlToShareCode(LIVE_EQUIV_XML), mode: "replace" });
      const worker = createBridgeClientWorkerAdapter(client, { engineDir });
      const refWorker = createUnaccelReferenceWorker(worker, client);
      const assets = locatePoe2Assets({});
      const catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
      const beforeStats = await client.call("get_stats", {});
      const beforeTree = await client.call("get_tree_state", {});

      for (const metric of ["CombinedDPS", "FullDPS", "balanced", "TotalEHP", "Spirit"] as const) {
        await verifyMetricLiveEquivalence({
          worker,
          refWorker,
          catalog,
          engineDir,
          metric,
        });
      }
      await verifyBoundaryAndHygieneLive(client, catalog);

      const afterStats = await client.call("get_stats", {});
      const afterTree = await client.call("get_tree_state", {});
      assert.deepEqual(
        afterTree,
        beforeTree,
        "tree state must remain identical after instill rank",
      );
      assert.deepEqual(afterStats, beforeStats, "stats must remain identical after instill rank");
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
