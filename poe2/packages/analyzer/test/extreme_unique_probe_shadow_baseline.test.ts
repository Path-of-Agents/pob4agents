// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type BridgeRequest,
  type BridgeResponse,
  type BridgeTransport,
  isRecord,
  ok,
  type Result,
} from "@pob4agents/core";
import { type ExtremeVetoContext, selectTierStackingCandidates } from "@pob4agents/solvers";
import { runExtremeP0Hygiene } from "../src/extreme/p0_hygiene.js";
import { type ExtremeP1Result, runExtremeP1Audit } from "../src/extreme/p1_audit.js";
import { buildExtremeShadowConfigs } from "../src/extreme/p2_shadow.js";
import { mineOfflineUniqueCandidatesLive } from "../src/extreme/p3_unique_probe.js";
import { createTransportWorkerAdapter } from "../src/index.js";
import type { AnalyzerWorker } from "../src/worker_adapter.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

interface ShadowUniqueScenario {
  readonly baseNormalDps: number;
  readonly baseSubzeroDps: number;
  readonly baseBossDps: number;
  readonly baseEhp: number;
  readonly rankedUniques: ReadonlyArray<{
    readonly name: string;
    readonly baseName: string;
    readonly raw: string;
    readonly estDpsPct: number;
    readonly normalDps: number;
    readonly subzeroDps: number;
    readonly bossDps: number;
  }>;
}

interface ShadowWorkerTelemetry {
  readonly baselineShadowActivations: { subzero: number; boss: number };
  readonly candidateShadowActivations: { subzero: number; boss: number };
}

function createShadowMockBridgeForScenario(scenario: ShadowUniqueScenario) {
  return createStatefulMockBridge({
    level: 92,
    classId: 7,
    className: "Sorceress",
    ascendClassName: "Stormweaver",
    stats: {
      CombinedDPS: scenario.baseNormalDps,
      TotalDPS: scenario.baseNormalDps,
      TotalEHP: scenario.baseEhp,
      Life: 2500,
      LifeUnreserved: 2500,
      Mana: 1000,
      ManaUnreserved: 900,
      ManaRegenRecovery: 200,
      Spirit: 100,
      SpiritUnreserved: 20,
      EnergyShield: 500,
      FireResist: 75,
      FireResistTotal: 90,
      ColdResist: 75,
      ColdResistTotal: 90,
      LightningResist: 75,
      LightningResistTotal: 90,
      ChaosResist: 75,
      ChaosResistTotal: 75,
      Str: 150,
      Dex: 150,
      Int: 200,
      ReqStr: 100,
      ReqDex: 100,
      ReqInt: 120,
    },
    items: [
      {
        id: 1,
        name: "Plain Iron Ring",
        baseName: "Iron Ring",
        type: "Ring",
        rarity: "RARE",
        raw: "Rarity: RARE\nPlain Iron Ring\nIron Ring\nImplicits: 0\n+20 to maximum Life",
      },
    ],
    slots: [{ name: "Ring 1", itemId: 1 }],
    configSections: [
      {
        name: "Enemy",
        items: [
          { var: "enemyFireResist", value: 50 },
          { var: "enemyColdResist", value: 50 },
          { var: "enemyLightningResist", value: 50 },
          { var: "enemyChaosResist", value: 0 },
          { var: "enemyIsBoss", value: "None" },
          { var: "enemyDistance", value: 10 },
          { var: "conditionKilledShockedLast3Seconds", value: true },
        ],
      },
    ],
  });
}

function createShadowUniqueWorker(scenario: ShadowUniqueScenario): {
  readonly worker: AnalyzerWorker;
  readonly telemetry: ShadowWorkerTelemetry;
  enableProbeTracking(): void;
} {
  const baseMock = createShadowMockBridgeForScenario(scenario);

  interface ShadowOverlayState {
    equippedName: string | null;
    enemyFireResist: number;
    enemyIsBoss: string;
    killedShocked: boolean;
  }

  let overlay: ShadowOverlayState = {
    equippedName: null,
    enemyFireResist: 50,
    enemyIsBoss: "None",
    killedShocked: true,
  };
  let trackProbeReads = false;
  let nextItemId = 500;
  const overlaySnapshots = new Map<string, ShadowOverlayState>();
  const addedItemNames = new Map<number, string>();
  const telemetry: ShadowWorkerTelemetry = {
    baselineShadowActivations: { subzero: 0, boss: 0 },
    candidateShadowActivations: { subzero: 0, boss: 0 },
  };

  const computeShadowDps = (): number => {
    const isSubzero = overlay.enemyFireResist <= -20;
    const isBoss = overlay.enemyIsBoss === "Pinnacle" && !overlay.killedShocked;
    if (overlay.equippedName === null) {
      if (isSubzero) {
        return scenario.baseSubzeroDps;
      }
      if (isBoss) {
        return scenario.baseBossDps;
      }
      return scenario.baseNormalDps;
    }
    const cand = scenario.rankedUniques.find((u) => u.name === overlay.equippedName);
    if (cand === undefined) {
      return scenario.baseNormalDps;
    }
    if (isSubzero) {
      return cand.subzeroDps;
    }
    if (isBoss) {
      return cand.bossDps;
    }
    return cand.normalDps;
  };

  const transport: BridgeTransport = {
    start: () => baseMock.transport.start(),
    health: () => baseMock.transport.health(),
    close: () => baseMock.transport.close(),
    async request(req: BridgeRequest): Promise<Result<BridgeResponse>> {
      const p = isRecord(req.params) ? req.params : {};
      if (req.method === "rank_uniques_slot") {
        return ok({
          id: req.id,
          durationMs: 1,
          result: {
            slot: p.slot ?? "Ring 1",
            results: scenario.rankedUniques.map((u) => ({
              name: u.name,
              baseName: u.baseName,
              raw: u.raw,
              deltaDpsPct: u.estDpsPct,
              deltaEhpPct: 0,
            })),
          },
        });
      }
      if (req.method === "add_item") {
        const raw = String(p.raw ?? "");
        const matched = scenario.rankedUniques.find((u) => raw.includes(u.name));
        if (matched !== undefined) {
          const id = nextItemId++;
          addedItemNames.set(id, matched.name);
          return ok({ id: req.id, durationMs: 1, result: { id } });
        }
      }
      if (req.method === "equip_item") {
        const nm = addedItemNames.get(Number(p.id ?? 0));
        if (nm !== undefined) {
          overlay.equippedName = nm;
          return ok({ id: req.id, durationMs: 1, result: { ok: true } });
        }
      }
      if (req.method === "set_config") {
        const key = String(p.var ?? "");
        if (key === "enemyFireResist" && typeof p.value === "number") {
          overlay.enemyFireResist = p.value;
          if (trackProbeReads && p.value <= -20) {
            if (overlay.equippedName === null) {
              telemetry.baselineShadowActivations.subzero += 1;
            } else {
              telemetry.candidateShadowActivations.subzero += 1;
            }
          }
        } else if (key === "enemyIsBoss" && typeof p.value === "string") {
          overlay.enemyIsBoss = p.value;
          if (trackProbeReads && p.value === "Pinnacle") {
            if (overlay.equippedName === null) {
              telemetry.baselineShadowActivations.boss += 1;
            } else {
              telemetry.candidateShadowActivations.boss += 1;
            }
          }
        } else if (key === "conditionKilledShockedLast3Seconds" && typeof p.value === "boolean") {
          overlay.killedShocked = p.value;
        }
      }

      const res = await baseMock.transport.request(req);
      if (!res.ok) return res;

      if (req.method === "cow_snapshot" && isRecord(res.value.result)) {
        const snapId = String(res.value.result.snapId ?? "");
        if (snapId.length > 0) {
          overlaySnapshots.set(snapId, { ...overlay });
        }
      } else if (req.method === "cow_restore") {
        const snapId = String(p.snapId ?? "");
        const saved = overlaySnapshots.get(snapId);
        if (saved !== undefined) {
          overlay = { ...saved };
        }
        if (p.drop === true) {
          overlaySnapshots.delete(snapId);
        }
      } else if (req.method === "cow_drop") {
        overlaySnapshots.delete(String(p.snapId ?? ""));
      } else if (req.method === "get_stats" && isRecord(res.value.result)) {
        const dps = computeShadowDps();
        const rawStats = isRecord(res.value.result.stats) ? res.value.result.stats : {};
        return ok({
          ...res.value,
          result: {
            ...res.value.result,
            stats: {
              ...rawStats,
              CombinedDPS: dps,
              TotalDPS: dps,
              TotalEHP: scenario.baseEhp,
            },
          },
        });
      }

      return res;
    },
  };

  return {
    worker: createTransportWorkerAdapter(transport),
    telemetry,
    enableProbeTracking: () => {
      trackProbeReads = true;
    },
  };
}

function makeBaseVetoContext(p1: ExtremeP1Result): Omit<ExtremeVetoContext, "targetTier"> {
  return {
    ascendancyName: p1.baseline.ascendClassName,
    triggerModel: p1.triggerModel,
    overcapTarget: 0,
    chaosFloor: 0,
    hasRakiataInversion: false,
    hasLuckyAlready: false,
    hasRunicWard: false,
    hasKalandrasTouch: false,
    hasUhtredsChalice: false,
    isCritBuild: false,
    isSpellBuild: true,
  };
}

describe("extreme P3 unique probe shadow-baseline alignment", () => {
  it("computes SHADOW_SUBZERO_RES delta against unequipped subzero baseline so pure-penetration uniques trigger Gate #1/#7 veto", async () => {
    const { worker, enableProbeTracking } = createShadowUniqueWorker({
      baseNormalDps: 100_000,
      baseSubzeroDps: 160_000,
      baseBossDps: 100_000,
      baseEhp: 40_000,
      rankedUniques: [
        {
          name: "Penetration Illusion Band",
          baseName: "Topaz Ring",
          raw: "Rarity: UNIQUE\nPenetration Illusion Band\nTopaz Ring\nImplicits: 0\nDamage Penetrates 20% Elemental Resistances",
          estDpsPct: 20,
          normalDps: 120_000,
          subzeroDps: 160_000,
          bossDps: 120_000,
        },
      ],
    });
    const p0 = await runExtremeP0Hygiene(worker, { targetSlot: "main" });
    const p1 = await runExtremeP1Audit(worker, p0, {
      targetSlot: "main",
      overcap: 0,
      chaosFloor: 0,
    });
    const shadows = buildExtremeShadowConfigs(p1);
    enableProbeTracking();

    const probe = await mineOfflineUniqueCandidatesLive(worker, p0, p1, shadows, {
      maxSeconds: 60,
      elapsedSecondsFn: () => 0,
    });
    assert.equal(probe.candidates.length, 1);
    const cand = probe.candidates[0];
    assert.ok(cand !== undefined);
    assert.equal(cand.deltaDpsPct, 20);
    assert.equal(
      cand.shadowSubzeroDpsPct,
      0,
      "Pure penetration unique must have 0% delta against unequipped SHADOW_SUBZERO_RES baseline",
    );

    const tierRes = selectTierStackingCandidates({
      tier: "balanced",
      candidates: probe.candidates,
      baseContext: makeBaseVetoContext(p1),
    });
    assert.equal(tierRes.selected.length, 0, "Pure penetration unique must be vetoed");
    assert.ok(
      tierRes.vetoLedgerEntries.some(
        (e) =>
          e.candidateId === cand.id &&
          e.verdict === "VETOED" &&
          e.reason.includes("SHADOW_SUBZERO_RES"),
      ),
      `Expected SHADOW_SUBZERO_RES veto entry, got: ${JSON.stringify(tierRes.vetoLedgerEntries)}`,
    );
  });

  it("computes SHADOW_BOSS delta against unequipped boss baseline and caches shadow baselines once across multiple candidates", async () => {
    const { worker, telemetry, enableProbeTracking } = createShadowUniqueWorker({
      baseNormalDps: 200_000,
      baseSubzeroDps: 240_000,
      baseBossDps: 90_000,
      baseEhp: 40_000,
      rankedUniques: [
        {
          name: "True Boss Upgrade Signet",
          baseName: "Ruby Ring",
          raw: "Rarity: UNIQUE\nTrue Boss Upgrade Signet\nRuby Ring\nImplicits: 0\n25% more Damage against Unique Enemies",
          estDpsPct: 10,
          normalDps: 220_000,
          subzeroDps: 264_000,
          bossDps: 112_500,
        },
        {
          name: "Secondary Boss Upgrade Loop",
          baseName: "Sapphire Ring",
          raw: "Rarity: UNIQUE\nSecondary Boss Upgrade Loop\nSapphire Ring\nImplicits: 0\n15% more Spell Damage",
          estDpsPct: 8,
          normalDps: 216_000,
          subzeroDps: 259_200,
          bossDps: 103_500,
        },
      ],
    });
    const p0 = await runExtremeP0Hygiene(worker, { targetSlot: "main" });
    const p1 = await runExtremeP1Audit(worker, p0, {
      targetSlot: "main",
      overcap: 0,
      chaosFloor: 0,
    });
    const shadows = buildExtremeShadowConfigs(p1);
    enableProbeTracking();

    const probe = await mineOfflineUniqueCandidatesLive(worker, p0, p1, shadows, {
      maxSeconds: 60,
      elapsedSecondsFn: () => 0,
    });
    assert.equal(probe.candidates.length, 2);
    const first = probe.candidates.find((c) => c.uniqueName === "True Boss Upgrade Signet");
    const second = probe.candidates.find((c) => c.uniqueName === "Secondary Boss Upgrade Loop");
    assert.ok(first !== undefined && second !== undefined);

    assert.equal(first.deltaDpsPct, 10);
    assert.equal(first.shadowSubzeroDpsPct, 10);
    assert.equal(
      first.shadowBossDpsPct,
      25,
      "Boss upgrade under SHADOW_BOSS must be +25% vs 90k boss baseline, not -43.75% vs 200k normal baseline",
    );
    assert.equal(second.shadowBossDpsPct, 15);

    // Unequipped shadow baselines must be measured once and cached across all candidates.
    assert.equal(telemetry.baselineShadowActivations.subzero, 1);
    assert.equal(telemetry.baselineShadowActivations.boss, 1);
    assert.equal(telemetry.candidateShadowActivations.subzero, 2);
    assert.equal(telemetry.candidateShadowActivations.boss, 2);
  });

  it("omits shadow deltas safely without NaN or Infinity when a shadow baseline DPS is zero", async () => {
    const { worker, telemetry, enableProbeTracking } = createShadowUniqueWorker({
      baseNormalDps: 100_000,
      baseSubzeroDps: 0,
      baseBossDps: 0,
      baseEhp: 40_000,
      rankedUniques: [
        {
          name: "Zero Shadow Baseline Band",
          baseName: "Iron Ring",
          raw: "Rarity: UNIQUE\nZero Shadow Baseline Band\nIron Ring\nImplicits: 0\n+20% Spell Damage",
          estDpsPct: 12,
          normalDps: 112_000,
          subzeroDps: 112_000,
          bossDps: 112_000,
        },
      ],
    });
    const p0 = await runExtremeP0Hygiene(worker, { targetSlot: "main" });
    const p1 = await runExtremeP1Audit(worker, p0, {
      targetSlot: "main",
      overcap: 0,
      chaosFloor: 0,
    });
    const shadows = buildExtremeShadowConfigs(p1);
    enableProbeTracking();

    const probe = await mineOfflineUniqueCandidatesLive(worker, p0, p1, shadows, {
      maxSeconds: 60,
      elapsedSecondsFn: () => 0,
    });
    assert.equal(probe.candidates.length, 1);
    const cand = probe.candidates[0];
    assert.ok(cand !== undefined);
    assert.equal(cand.deltaDpsPct, 12);
    assert.equal(cand.shadowSubzeroDpsPct, undefined);
    assert.equal(cand.shadowBossDpsPct, undefined);
    assert.equal(telemetry.candidateShadowActivations.subzero, 0);
    assert.equal(telemetry.candidateShadowActivations.boss, 0);
  });
});
