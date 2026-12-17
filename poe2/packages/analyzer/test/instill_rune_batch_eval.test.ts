// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type AnalyzerWorker,
  buildTreePlan,
  createBridgeClientWorkerAdapter,
  createTransportWorkerAdapter,
  evaluateInstillsLive,
  evaluateRunesLive,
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
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { parseRuneInstillCatalog } from "@pob4agents/solvers";
import { fetchMergedNodePowerSignals } from "../src/tree/plan_signals.js";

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

function makeLargeMockInstillCatalog(count: number) {
  const instills = [];
  for (let i = 1; i <= count; i += 1) {
    instills.push({
      name: `Test Notable ${i}`,
      zh_cn: `测试大点${i}`,
      node_id: 10_000 + i,
      recipe: ["Ire", "Ire", "Ire"],
      stats: i <= 20 ? [`${30 - i}% increased Attack Damage`] : ["10% increased Light Radius"],
    });
  }
  const parsed = parseRuneInstillCatalog({
    version: "1.0",
    runes: [
      {
        name: "Iron Rune",
        zh_cn: "钢铁符文",
        kind: "rune",
        req_level: 1,
        price_ex: 1,
        slots: {
          armour: { req_level: 1, stats: ["20% increased Armour, Evasion and Energy Shield"] },
          weapon: { req_level: 1, stats: ["20% increased Physical Damage"] },
        },
      },
      {
        name: "Body Rune",
        zh_cn: "生命符文",
        kind: "rune",
        req_level: 1,
        price_ex: 1,
        slots: {
          armour: { req_level: 1, stats: ["+30 to maximum Life"] },
        },
      },
    ],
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
    ],
    excluded_jewel_emotions: [],
    instills,
  });
  assert.equal(parsed.ok, true);
  return parsed.value;
}

function makeBatchMockWorker(cfg: {
  readonly amuletRaw: string;
  readonly bodyArmourRaw?: string | undefined;
  readonly shieldRaw?: string | undefined;
  readonly bowRaw?: string | undefined;
  readonly evalUnallocatedNotablesCap?: boolean | undefined;
}): {
  readonly worker: AnalyzerWorker;
  readonly calls: string[];
  readonly evalNotableReplaceRaws: string[];
  readonly itemTooltipRaws: string[];
} {
  const calls: string[] = [];
  const evalNotableReplaceRaws: string[] = [];
  const itemTooltipRaws: string[] = [];
  const transport: BridgeTransport = {
    start: async () => ok(undefined),
    health: async () => ok({ ready: true, backend: "mock" }),
    close: async () => undefined,
    request: async (req) => {
      const reply = (result: Record<string, unknown>) => ok({ id: req.id, result, durationMs: 1 });
      const method = req.method;
      const params: unknown = req.params;
      calls.push(method);
      if (method === "get_tree_state") {
        return reply({ allocatedNodes: [1], overrides: {} });
      }
      if (method === "get_stats") {
        return reply({ stats: { CombinedDPS: 100_000, TotalEHP: 20_000, Life: 3000 } });
      }
      if (method === "list_items") {
        return reply({
          slots: [
            { name: "Amulet", selItemId: 1 },
            { name: "Body Armour", selItemId: 2 },
            { name: "Weapon 1", selItemId: 3 },
            { name: "Weapon 2", selItemId: 4 },
          ],
          items: [
            { id: 1, type: "Amulet", baseName: "Gold Amulet", raw: cfg.amuletRaw },
            {
              id: 2,
              type: "Body Armour",
              baseName: "Expert Hexer's Robe",
              raw:
                cfg.bodyArmourRaw ??
                "Rarity: RARE\nTest Vest\nExpert Hexer's Robe\nSockets: S S\nImplicits: 0\n+80 to maximum Life",
            },
            {
              id: 3,
              type: "Bow",
              baseName: "Gemini Bow",
              raw:
                cfg.bowRaw ??
                "Rarity: RARE\nTest Bow\nGemini Bow\nSockets: S S\nImplicits: 0\nAdds 20 to 40 Physical Damage",
            },
            {
              id: 4,
              type: "Shield",
              baseName: "Expert Stone Tower Shield",
              raw:
                cfg.shieldRaw ??
                "Rarity: RARE\nTest Shield\nExpert Stone Tower Shield\nSockets: S S\nImplicits: 0\n+60 to maximum Life",
            },
          ],
        });
      }
      if (method === "item_tooltip") {
        const rawVal = isRecord(params) ? ownValue(params, "raw") : undefined;
        const raw = typeof rawVal === "string" ? rawVal : "";
        itemTooltipRaws.push(raw);
        const isIron = raw.includes("Iron Rune");
        const isBody = raw.includes("Body Rune");
        return reply({
          lines: [
            { text: "Equipping this item will give you:" },
            { text: "+0.0 Total DPS (+0.0%)" },
            {
              text: isIron
                ? "+1,200 Effective Hit Pool (+6.0%)"
                : isBody
                  ? "+800 Effective Hit Pool (+4.0%)"
                  : "+0 Effective Hit Pool (+0.0%)",
            },
          ],
        });
      }
      if (method === "eval_unallocated_notables") {
        const replaceRawVal = isRecord(params) ? ownValue(params, "replaceItemRaw") : undefined;
        if (typeof replaceRawVal === "string") {
          evalNotableReplaceRaws.push(replaceRawVal);
        }
        const rawNodeIds = isRecord(params) ? ownValue(params, "nodeIds") : undefined;
        const rawIds: number[] = Array.isArray(rawNodeIds)
          ? rawNodeIds.filter((n): n is number => typeof n === "number")
          : [];
        const nodes = rawIds.map((id) => {
          const idx = id - 10_000;
          const dpsDelta = idx === 28 ? 15_000 : idx * 200;
          const ehpDelta = idx === 28 ? 3000 : idx === 25 ? 5000 : 100;
          return {
            id,
            name: `Test Notable ${idx}`,
            kind: "notable",
            anointable: true,
            dps: 100_000 + dpsDelta,
            dpsDelta,
            dpsPct: (dpsDelta / 100_000) * 100,
            ehp: 20_000 + ehpDelta,
            ehpDelta,
            ehpPct: (ehpDelta / 20_000) * 100,
          };
        });
        return reply({
          useFullDPS: false,
          dpsKey: "CombinedDPS",
          baseDps: 100_000,
          baseEhp: 20_000,
          nodes,
          evaluatedCount: nodes.length,
          skippedLockedCount: 0,
          errorCount: 0,
          elapsedMs: 5,
        });
      }
      return reply({});
    },
  };
  const worker = createTransportWorkerAdapter(transport, {
    caps: {
      evalUnallocatedNotables: cfg.evalUnallocatedNotablesCap ?? true,
      evalNodePaths: true,
      nodePowerKernel: true,
    },
  });
  return { worker, calls, evalNotableReplaceRaws, itemTooltipRaws };
}

describe("instill rank single-pass Lua batch and rune rank armour default metric", () => {
  it("evaluates all unlocked instillations without top-20 offline truncation and handles corrupted --ignore-corrupted", async () => {
    const catalog = makeLargeMockInstillCatalog(30);
    const cleanAmulet =
      "Rarity: RARE\nSolar Locket\nGold Amulet\nImplicits: 0\n+40 to maximum Life";
    const { worker, calls } = makeBatchMockWorker({ amuletRaw: cleanAmulet });

    const rep = await evaluateInstillsLive(worker, { catalog, metric: "CombinedDPS", limit: 10 });
    assert.equal(
      rep.evaluatedCount,
      30,
      "must evaluate all 30 candidates with zero offline top-20 cutoff",
    );
    assert.equal(
      rep.topCandidates[0]?.name,
      "Test Notable 28",
      "must discover candidate #28 beyond old top-20",
    );
    assert.equal(rep.shortlistedFrom, undefined);
    assert.equal(calls.includes("eval_unallocated_notables"), true);
    assert.equal(calls.includes("item_tooltip"), false, "must not run serial item_tooltip calls");

    const repBal = await evaluateInstillsLive(worker, { catalog, metric: "balanced", limit: 10 });
    assert.equal(repBal.evaluatedCount, 30);
    assert.equal(repBal.topCandidates[0]?.name, "Test Notable 28");

    const corruptedAmulet = `${cleanAmulet}\nCorrupted`;
    const corrDefault = await evaluateInstillsLive(
      makeBatchMockWorker({ amuletRaw: corruptedAmulet }).worker,
      { catalog, metric: "CombinedDPS" },
    );
    assert.equal(corrDefault.evaluatedCount, 0);
    assert.ok(corrDefault.warnings.some((w) => w.includes("--ignore-corrupted")));
    assert.equal(corrDefault.hypothetical, undefined);

    const corrHyp = await evaluateInstillsLive(
      makeBatchMockWorker({ amuletRaw: corruptedAmulet }).worker,
      { catalog, metric: "CombinedDPS", ignoreCorrupted: true },
    );
    assert.equal(corrHyp.evaluatedCount, 30);
    assert.equal(corrHyp.hypothetical, true);
    assert.equal(corrHyp.topCandidates[0]?.name, "Test Notable 28");
    assert.ok(corrHyp.warnings.some((w) => w.includes("[hypothetical]")));

    // PoE2 1.0 Twice Corrupted (and Chinese immutable footer variants) block by default
    // and strip immutable lines when evaluating hypothetical replacement with --ignore-corrupted.
    for (const [footer, expectedReason] of [
      ["Twice Corrupted", "twice corrupted"],
      ["双重腐化", "twice corrupted"],
      ["雙重汙染", "twice corrupted"],
      ["已神圣化", "sanctified"],
    ] as const) {
      const immutableAmulet = [
        "Rarity: UNIQUE",
        "Choir of the Storm",
        "Jade Amulet",
        "Implicits: 1",
        "Allocates Test Notable 1",
        "+30% to Lightning Resistance",
        "Corrupted Blood cannot be inflicted on you",
        footer,
      ].join("\n");

      const blocked = await evaluateInstillsLive(
        makeBatchMockWorker({ amuletRaw: immutableAmulet }).worker,
        { catalog, metric: "CombinedDPS" },
      );
      assert.equal(blocked.evaluatedCount, 0, `expected 0 evaluated for ${footer}`);
      assert.equal(blocked.hypothetical, undefined);
      assert.ok(
        blocked.warnings.some(
          (w) => w.includes(expectedReason) && w.includes("--ignore-corrupted"),
        ),
        `expected warning mentioning ${expectedReason} for ${footer}`,
      );

      const hypMock = makeBatchMockWorker({ amuletRaw: immutableAmulet });
      const hyp = await evaluateInstillsLive(hypMock.worker, {
        catalog,
        metric: "CombinedDPS",
        ignoreCorrupted: true,
      });
      const capturedReplaceRaw = hypMock.evalNotableReplaceRaws[0] ?? "";
      assert.equal(hyp.evaluatedCount, 29);
      assert.equal(hyp.hypothetical, true);
      assert.ok(
        hyp.warnings.some((w) => w.includes("[hypothetical]") && w.includes(expectedReason)),
      );
      assert.ok(capturedReplaceRaw.includes("Choir of the Storm"));
      assert.ok(
        capturedReplaceRaw.includes("Corrupted Blood cannot be inflicted on you"),
        "normal mod lines mentioning 'Corrupted' must never be stripped",
      );
      assert.equal(
        capturedReplaceRaw.includes(footer),
        false,
        `expected hypothetical replaceItemRaw to strip '${footer}'`,
      );
    }

    // Legacy fallback path (evalUnallocatedNotables: false) also handles Twice Corrupted cleanly
    const legacyTwiceAmulet = [
      "Rarity: UNIQUE",
      "Choir of the Storm",
      "Jade Amulet",
      "Implicits: 1",
      "Allocates Test Notable 1",
      "Corrupted Blood cannot be inflicted on you",
      "Twice Corrupted",
    ].join("\n");
    const legacyMock = makeBatchMockWorker({
      amuletRaw: legacyTwiceAmulet,
      evalUnallocatedNotablesCap: false,
    });
    const legacyHyp = await evaluateInstillsLive(legacyMock.worker, {
      catalog: makeLargeMockInstillCatalog(5),
      metric: "CombinedDPS",
      ignoreCorrupted: true,
      topLiveEval: 3,
    });
    assert.equal(legacyHyp.hypothetical, true);
    assert.ok(legacyHyp.evaluatedCount >= 1);
    assert.ok(legacyMock.calls.includes("item_tooltip"));
    assert.ok(legacyMock.itemTooltipRaws.length >= 2);
    for (const rawSent of legacyMock.itemTooltipRaws) {
      assert.ok(rawSent.includes("Corrupted Blood cannot be inflicted on you"));
      assert.equal(rawSent.includes("Twice Corrupted"), false);
    }
  });

  it("auto-selects TotalEHP for armour and shield slots when --metric is omitted, while respecting explicit --metric dps", async () => {
    const catalog = makeLargeMockInstillCatalog(5);
    const { worker } = makeBatchMockWorker({
      amuletRaw: "Rarity: RARE\nSolar Locket\nGold Amulet\nImplicits: 0\n+40 to maximum Life",
    });

    const bodyAuto = await evaluateRunesLive(worker, { catalog, slot: "Body Armour" });
    assert.equal(bodyAuto.metric, "TotalEHP");
    assert.equal(bodyAuto.metricAutoSelected, true);
    assert.ok(
      (bodyAuto.topCandidates[0]?.gain ?? 0) > 0,
      "Body Armour auto TotalEHP must yield positive gain",
    );

    const shieldAuto = await evaluateRunesLive(worker, { catalog, slot: "Weapon 2" });
    assert.equal(shieldAuto.metric, "TotalEHP");
    assert.equal(shieldAuto.metricAutoSelected, true);

    const bodyExplicitDps = await evaluateRunesLive(worker, {
      catalog,
      slot: "Body Armour",
      metric: "dps",
    });
    assert.equal(bodyExplicitDps.metric, "dps");
    assert.equal(bodyExplicitDps.metricAutoSelected, undefined);

    const weaponAuto = await evaluateRunesLive(worker, { catalog, slot: "Weapon 1" });
    assert.equal(weaponAuto.metric, "CombinedDPS");
    assert.equal(weaponAuto.metricAutoSelected, undefined);
  });

  it("passes explicit useFullDPS:false and metric:'TotalDPS', surfaces errorCount warnings, and omits maxDepth on legacy node_power fallback", async () => {
    const receivedParams: Array<{
      readonly method: string;
      readonly params: Record<string, unknown>;
    }> = [];
    const batchTransport: BridgeTransport = {
      start: async () => ok(undefined),
      health: async () => ok({ ready: true, backend: "mock" }),
      close: async () => undefined,
      request: async (req) => {
        const params = isRecord(req.params) ? req.params : {};
        receivedParams.push({ method: req.method, params });
        if (req.method === "eval_unallocated_notables") {
          return ok({
            id: req.id,
            durationMs: 1,
            result: {
              useFullDPS: false,
              dpsKey: "CombinedDPS",
              metricKey: "TotalDPS",
              baseDps: 100_000,
              baseEhp: 20_000,
              baseMetric: 80_000,
              nodes: [
                {
                  id: 10_001,
                  name: "Test Notable 1",
                  kind: "notable",
                  anointable: true,
                  dps: 102_000,
                  dpsDelta: 2000,
                  dpsPct: 2.0,
                  ehp: 20_000,
                  ehpDelta: 0,
                  ehpPct: 0,
                  metric: 88_000,
                  metricDelta: 8000,
                  metricPct: 10.0,
                },
                {
                  id: 10_002,
                  name: "Test Notable 2",
                  kind: "notable",
                  anointable: true,
                  dps: 110_000,
                  dpsDelta: 10_000,
                  dpsPct: 10.0,
                  ehp: 20_000,
                  ehpDelta: 0,
                  ehpPct: 0,
                  metric: 81_600,
                  metricDelta: 1600,
                  metricPct: 2.0,
                },
              ],
              evaluatedCount: 2,
              skippedLockedCount: 0,
              errorCount: 3,
              elapsedMs: 2,
            },
          });
        }
        if (req.method === "list_items") {
          return ok({
            id: req.id,
            durationMs: 1,
            result: {
              slots: [{ name: "Amulet", selItemId: 1 }],
              items: [
                {
                  id: 1,
                  type: "Amulet",
                  baseName: "Gold Amulet",
                  raw: "Rarity: RARE\nSolar Locket\nGold Amulet\nImplicits: 0\n+40 to maximum Life",
                },
              ],
            },
          });
        }
        if (req.method === "get_tree_state") {
          return ok({ id: req.id, durationMs: 1, result: { allocatedNodes: [1], overrides: {} } });
        }
        return ok({ id: req.id, durationMs: 1, result: {} });
      },
    };
    const batchWorker = createTransportWorkerAdapter(batchTransport, {
      caps: { evalUnallocatedNotables: true, nodePowerKernel: true },
    });

    const planWarnings: string[] = [];
    const signals = await fetchMergedNodePowerSignals(batchWorker, "TotalDPS", planWarnings);
    assert.equal(signals.get(10_001)?.power, 10.0, "TotalDPS must read metricPct, not dpsPct");
    assert.equal(signals.get(10_002)?.power, 2.0);
    assert.ok(planWarnings.some((w) => w.includes("skipped 3 node(s)")));
    const planReq = receivedParams.find((r) => r.method === "eval_unallocated_notables")?.params;
    assert.equal(planReq?.useFullDPS, false);
    assert.equal(planReq?.metric, "TotalDPS");

    const catalog = makeLargeMockInstillCatalog(2);
    const instillRes = await evaluateInstillsLive(batchWorker, {
      catalog,
      metric: "TotalDPS",
      limit: 5,
    });
    assert.equal(
      instillRes.topCandidates[0]?.name,
      "Test Notable 1",
      "instill TotalDPS must rank by metricDelta/metricPct rather than CombinedDPS",
    );
    assert.ok(instillRes.warnings.some((w) => w.includes("skipped 3 candidate(s)")));

    // Legacy bridge without nodePowerKernel must NOT receive maxDepth: 0 on node_power fallback.
    const legacyCalls: Array<Record<string, unknown>> = [];
    const legacyTransport: BridgeTransport = {
      start: async () => ok(undefined),
      health: async () => ok({ ready: true, backend: "mock" }),
      close: async () => undefined,
      request: async (req) => {
        if (req.method === "node_power") {
          legacyCalls.push(isRecord(req.params) ? req.params : {});
          return ok({ id: req.id, durationMs: 1, result: { report: [] } });
        }
        return ok({ id: req.id, durationMs: 1, result: {} });
      },
    };
    const legacyWorker = createTransportWorkerAdapter(legacyTransport, { caps: {} });
    await fetchMergedNodePowerSignals(legacyWorker, "CombinedDPS", []);
    assert.equal(legacyCalls.length, 1);
    assert.equal(Object.hasOwn(legacyCalls[0] ?? {}, "maxDepth"), false);

    const kernelCalls: Array<Record<string, unknown>> = [];
    const kernelWorker = createTransportWorkerAdapter(
      {
        ...legacyTransport,
        request: async (req) => {
          if (req.method === "node_power") {
            kernelCalls.push(isRecord(req.params) ? req.params : {});
            return ok({ id: req.id, durationMs: 1, result: { report: [] } });
          }
          return ok({ id: req.id, durationMs: 1, result: {} });
        },
      },
      { caps: { nodePowerKernel: true } },
    );
    await fetchMergedNodePowerSignals(kernelWorker, "CombinedDPS", []);
    assert.equal(kernelCalls[0]?.maxDepth, 0);
  });

  const engineDir = resolveLiveEngineDir();
  it("runs live PoB2 engine tree plan (Near/Mid/Far), full-pool instill rank (incl. --ignore-corrupted), and Body Armour rune rank", {
    skip: engineDir.length === 0 ? "PoB2 engine not installed in environment" : false,
  }, async () => {
    const LIVE_XML = `<?xml version="1.0" encoding="UTF-8"?>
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
Sockets: S S
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <Item id="2">Rarity: RARE
Storm Coat
Sleek Jacket
Quality: 20
Sockets: S S
Implicits: 0
+80 to maximum Life
+30% to Fire Resistance
</Item>
    <Item id="3">Rarity: RARE
Vaal Pendant
Gold Amulet
Implicits: 0
+50 to maximum Life
Corrupted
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

    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-instill-rune-live-"));
    const client = new BridgeClient({
      slotName: "main",
      engineDir,
      runtimeDir,
      startupTimeoutMs: 45_000,
      defaultTimeoutMs: 90_000,
    });
    try {
      await client.start();
      await client.call("import_code", { code: xmlToShareCode(LIVE_XML), mode: "replace" });
      const worker = createBridgeClientWorkerAdapter(client, { engineDir });
      const assets = locatePoe2Assets({});
      const catalog = loadRuneInstillCatalogFromDir(assets.dataDir);

      const plan = await buildTreePlan(worker, { metric: "balanced", limit: 6, engineDir });
      assert.ok(plan.globalPassives.scannedCount >= 300);
      assert.ok(plan.globalPassives.midTotal > 0, "tree plan must cover Mid (5-9 pt) notables");
      assert.ok(plan.globalPassives.farTotal > 0, "tree plan must cover Far (>=10 pt) notables");

      const corrBlocked = await evaluateInstillsLive(worker, {
        catalog,
        metric: "CombinedDPS",
        engineDir,
      });
      assert.equal(corrBlocked.evaluatedCount, 0);
      assert.ok(corrBlocked.warnings.some((w) => w.includes("--ignore-corrupted")));

      const corrHyp = await evaluateInstillsLive(worker, {
        catalog,
        metric: "CombinedDPS",
        ignoreCorrupted: true,
        limit: 10,
        engineDir,
      });
      assert.equal(corrHyp.hypothetical, true);
      assert.ok(
        corrHyp.evaluatedCount > 100,
        `expected full catalog evaluation (>100), got ${corrHyp.evaluatedCount}`,
      );
      assert.ok(
        (corrHyp.topCandidates[0]?.gain ?? 0) > 0,
        "top instill must yield positive real DPS gain",
      );

      const armourRunes = await evaluateRunesLive(worker, {
        catalog,
        slot: "Body Armour",
        limit: 8,
      });
      assert.equal(armourRunes.metric, "TotalEHP");
      assert.equal(armourRunes.metricAutoSelected, true);
      assert.ok(
        (armourRunes.topCandidates[0]?.gain ?? 0) > 0,
        `Body Armour rune rank must produce positive TotalEHP gain, got ${armourRunes.topCandidates[0]?.gain}`,
      );
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
