// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, readStringOr } from "@pob4agents/core";
import { PriceBook } from "@pob4agents/craft";
import { detectImmutableItemFlag } from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { ExtremeShadowConfigSpec } from "@pob4agents/schema";
import {
  applyAnointToAmuletRaw,
  type ExtremeCandidateInput,
  MAX_SUPPORTS_PER_ACTIVE_GROUP,
} from "@pob4agents/solvers";
import { evalItemRawDeltasLive, readMetricValue } from "../eval/live_eval.js";
import { evaluateInstillsLive } from "../eval/live_instill_eval.js";
import { loadRuneInstillCatalogFromDir } from "../ssot_loaders.js";
import { rankBuildSupports } from "../supports/rank_supports.js";
import { withShadowConfigOverrides } from "../what_if/config_overrides.js";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readRecord,
  readRecordArray,
  roundTo,
} from "../worker_adapter.js";
import type { ExtremeP1Result } from "./p1_audit.js";
import { isSupportGemRecord, resolveEquippedSlotItems } from "./p1_skill_probe.js";

export interface SupportMiningTimeBudget {
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly maxSeconds: number;
  readonly elapsedSecondsFn: () => number;
}

const SUPPORT_EVAL_POOL_CAP = 60;
const SUPPORT_TOP_K = 24;

function remainingTimeoutMs(options: SupportMiningTimeBudget, capMs = 60_000): number {
  const remainingSec = options.maxSeconds - options.elapsedSecondsFn();
  return Math.max(1_000, Math.min(capMs, Math.round(remainingSec * 1_000)));
}

function hasRemainingTime(options: SupportMiningTimeBudget, minSeconds = 2): boolean {
  return options.maxSeconds - options.elapsedSecondsFn() >= minSeconds;
}

function classifySupportTier(
  isLineage: boolean,
  deltaDpsPct: number,
): "budget" | "balanced" | "endgame" | "boss" {
  if (isLineage) {
    return deltaDpsPct >= 15 ? "endgame" : "boss";
  }
  return deltaDpsPct >= 8 ? "budget" : "balanced";
}

function isPenetrationSensitiveName(name: string): boolean {
  const low = name.toLowerCase();
  return low.includes("penetration") || low.includes("exposure") || low.includes("weakspot");
}

function isAttackSpeedSupportName(name: string): boolean {
  const low = name.toLowerCase();
  return (
    low.includes("rapid attacks") ||
    low.includes("faster attacks") ||
    low.includes("martial tempo") ||
    low.includes("attack speed")
  );
}

function isCritDisablingSupportName(name: string): boolean {
  return name.toLowerCase().includes("controlled destruction");
}

function isCoreTriggerEnablerSupport(name: string): boolean {
  const low = name.toLowerCase();
  return (
    low.includes("lundara") ||
    low.includes("cast on") ||
    low.includes("invocation") ||
    low.includes("sione") ||
    low.includes("trigger")
  );
}

interface WeakestSupportChoice {
  readonly gemIndex: number;
  readonly name: string;
}

function collectEnabledSupportsInGroup(
  group: Readonly<Record<string, unknown>>,
): readonly WeakestSupportChoice[] {
  const gems =
    readRecordArray(group, "gems").length > 0
      ? readRecordArray(group, "gems")
      : readRecordArray(group, "gemList");
  const supports: WeakestSupportChoice[] = [];
  for (let i = 0; i < gems.length; i += 1) {
    const gem = gems[i];
    if (gem === undefined || gem.enabled === false) {
      continue;
    }
    const name = (readStringOr(gem, "name") || readStringOr(gem, "nameSpec")).trim();
    if (isSupportGemRecord(gem) && name.length > 0) {
      supports.push({ gemIndex: i + 1, name });
    }
  }
  return supports;
}

async function reEnableSupportGemStrict(
  worker: AnalyzerWorker,
  groupIndex: number,
  sup: WeakestSupportChoice,
): Promise<void> {
  try {
    const restRes = await worker.call(
      "set_gem",
      { group: groupIndex, index: sup.gemIndex, enabled: true },
      10_000,
    );
    if (restRes.ok === false) {
      throw new Error("bridge returned ok=false");
    }
  } catch (cause: unknown) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      `Failed to re-enable support gem #${sup.gemIndex} ('${sup.name}') in SkillGroup#${groupIndex}: ${msg}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
}

async function selectWeakestSupportToReplace(
  worker: AnalyzerWorker,
  groupIndex: number,
  enabledSupports: readonly WeakestSupportChoice[],
  baseDps: number,
  baseEhp: number,
): Promise<WeakestSupportChoice> {
  const fallback =
    enabledSupports.find((s) => !isCoreTriggerEnablerSupport(s.name)) ?? enabledSupports[0];
  if (fallback === undefined) {
    return { gemIndex: 2, name: "Support" };
  }
  let bestChoice = fallback;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const sup of enabledSupports) {
    if (isCoreTriggerEnablerSupport(sup.name)) {
      continue;
    }
    let disabledInWorker = false;
    try {
      // Mark dirty BEFORE sending the mutating RPC so a timeout/reject after the worker disabled
      // the gem never lets `finally` skip re-enabling it before ranking continues.
      disabledInWorker = true;
      const disRes = await worker.call(
        "set_gem",
        { group: groupIndex, index: sup.gemIndex, enabled: false },
        10_000,
      );
      if (disRes.ok === false) {
        break;
      }
      const stPayload = await worker.call("get_stats", {}, 10_000);
      const rawSt = readRecord(stPayload, "stats");
      const stMap = Object.keys(rawSt).length > 0 ? rawSt : stPayload;
      const afterDps =
        readFiniteNumber(stMap, "CombinedDPS", 0) || readFiniteNumber(stMap, "TotalDPS", 0);
      const afterEhp = readFiniteNumber(stMap, "TotalEHP", 0);
      const dpsLossPct = baseDps > 0 ? ((baseDps - afterDps) / baseDps) * 100 : 0;
      const ehpLossPct = baseEhp > 0 ? ((baseEhp - afterEhp) / baseEhp) * 100 : 0;
      // Avoid replacing a load-bearing EHP support unless every support loses EHP.
      const penalty = ehpLossPct >= 5 ? 1_000 + ehpLossPct : 0;
      const score = Math.max(0, dpsLossPct) + penalty;
      if (score < bestScore) {
        bestScore = score;
        bestChoice = sup;
      }
    } catch {
      // If set_gem or get_stats fails on a mock worker, abort probing and keep fallback selection.
      break;
    } finally {
      if (disabledInWorker) {
        await reEnableSupportGemStrict(worker, groupIndex, sup);
      }
    }
  }
  return bestChoice;
}

function buildInlineSupportShadowSpecs(
  worker: AnalyzerWorker,
  subzeroSpec: ExtremeShadowConfigSpec | undefined,
  bossSpec: ExtremeShadowConfigSpec | undefined,
): Array<{
  readonly name: string;
  readonly configOverrides: ExtremeShadowConfigSpec["configOverrides"];
}> {
  if (worker.getCaps().supportRankShadows !== true) {
    return [];
  }
  const specs: Array<{
    readonly name: string;
    readonly configOverrides: ExtremeShadowConfigSpec["configOverrides"];
  }> = [];
  if (subzeroSpec !== undefined) {
    specs.push({ name: "SHADOW_SUBZERO_RES", configOverrides: subzeroSpec.configOverrides });
  }
  if (bossSpec !== undefined) {
    specs.push({ name: "SHADOW_BOSS", configOverrides: bossSpec.configOverrides });
  }
  return specs;
}

async function resolveSupportShadowDpsMap(params: {
  readonly worker: AnalyzerWorker;
  readonly shadowName: string;
  readonly spec: ExtremeShadowConfigSpec | undefined;
  readonly inlineResult:
    | { readonly ranked: readonly { readonly name: string; readonly dpsPct: number }[] }
    | undefined;
  readonly inlineVerified: boolean;
  readonly groupIndex: number;
  readonly replaceOpt: { readonly replace?: number };
  readonly options: SupportMiningTimeBudget;
  readonly appliedShadowNames: Set<string>;
  readonly warnings: string[];
}): Promise<{ readonly byName: Map<string, number>; readonly succeeded: boolean }> {
  const byName = new Map<string, number>();
  if (params.inlineResult !== undefined && params.inlineVerified) {
    params.appliedShadowNames.add(params.shadowName);
    for (const row of params.inlineResult.ranked) {
      byName.set(row.name.toLowerCase(), row.dpsPct);
    }
    return { byName, succeeded: true };
  }
  if (params.spec === undefined || !hasRemainingTime(params.options)) {
    return { byName, succeeded: false };
  }
  const res = await rankBuildSupports(params.worker, {
    engineDir: params.options.engineDir ?? params.worker.engineDir,
    assetsDir: params.options.assetsDir,
    group: params.groupIndex,
    ...params.replaceOpt,
    rank: "dps",
    top: SUPPORT_EVAL_POOL_CAP,
    maxCandidates: SUPPORT_EVAL_POOL_CAP,
    configOverrides: params.spec.configOverrides,
    timeoutMs: remainingTimeoutMs(params.options, 90_000),
  }).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    params.warnings.push(`${params.shadowName} support pass failed (${msg.slice(0, 120)}).`);
    return null;
  });
  if (res === null) {
    return { byName, succeeded: false };
  }
  params.appliedShadowNames.add(params.shadowName);
  for (const row of res.ranked) {
    byName.set(row.name.toLowerCase(), row.dpsPct);
  }
  return { byName, succeeded: true };
}

/**
 * Mine support candidates for `p1.selectedMainSocketGroup`, strictly enforcing PoE2's
 * 5-support cap: when the active group already has 5 supports, switch to in-place
 * replacement (`--replace <weakestSupportIndex>`) instead of illegally appending a 6th support.
 */
export async function mineSupportCandidatesWithCap(
  worker: AnalyzerWorker,
  p1: Pick<ExtremeP1Result, "selectedMainSocketGroup" | "skills" | "baseline">,
  shadows: readonly ExtremeShadowConfigSpec[],
  options: SupportMiningTimeBudget,
  appliedShadowNames: Set<string>,
  warnings: string[],
): Promise<readonly ExtremeCandidateInput[]> {
  if (worker.getCaps().supportRankKernel !== true) {
    warnings.push("Support mining skipped: supportRankKernel capability unavailable.");
    return [];
  }
  if (!hasRemainingTime(options)) {
    return [];
  }

  const groupIndex = p1.selectedMainSocketGroup;
  const targetGroup = p1.skills.groups[groupIndex - 1];
  const enabledSupports =
    targetGroup !== undefined ? collectEnabledSupportsInGroup(targetGroup) : [];
  let replaceTarget: WeakestSupportChoice | null = null;
  if (enabledSupports.length >= MAX_SUPPORTS_PER_ACTIVE_GROUP) {
    replaceTarget = await selectWeakestSupportToReplace(
      worker,
      groupIndex,
      enabledSupports,
      p1.baseline.dps,
      p1.baseline.ehp,
    );
  }

  const out: ExtremeCandidateInput[] = [];
  const subzeroSpec = shadows.find((s) => s.name === "SHADOW_SUBZERO_RES");
  const bossSpec = shadows.find((s) => s.name === "SHADOW_BOSS");
  const replaceOpt = replaceTarget !== null ? { replace: replaceTarget.gemIndex } : {};

  try {
    const inlineShadows = buildInlineSupportShadowSpecs(worker, subzeroSpec, bossSpec);
    const rawRank = await rankBuildSupports(worker, {
      engineDir: options.engineDir ?? worker.engineDir,
      assetsDir: options.assetsDir,
      group: groupIndex,
      ...replaceOpt,
      rank: "dps",
      top: SUPPORT_TOP_K,
      maxCandidates: SUPPORT_EVAL_POOL_CAP,
      ...(inlineShadows.length > 0 ? { shadowConfigs: inlineShadows } : {}),
      timeoutMs: remainingTimeoutMs(options, 90_000),
    });

    const { byName: subzeroByName, succeeded: subzeroSucceeded } = await resolveSupportShadowDpsMap(
      {
        worker,
        shadowName: "SHADOW_SUBZERO_RES",
        spec: subzeroSpec,
        inlineResult: rawRank.shadowResults?.SHADOW_SUBZERO_RES,
        inlineVerified: rawRank.verified,
        groupIndex,
        replaceOpt,
        options,
        appliedShadowNames,
        warnings,
      },
    );
    const { byName: bossByName } = await resolveSupportShadowDpsMap({
      worker,
      shadowName: "SHADOW_BOSS",
      spec: bossSpec,
      inlineResult: rawRank.shadowResults?.SHADOW_BOSS,
      inlineVerified: rawRank.verified,
      groupIndex,
      replaceOpt,
      options,
      appliedShadowNames,
      warnings,
    });

    for (const row of rawRank.ranked) {
      if (row.dpsPct <= 0 && row.ehpPct <= 0) {
        continue;
      }
      const key = row.name.toLowerCase();
      const shadowSubzero = subzeroByName.get(key);
      const shadowBoss = bossByName.get(key);
      const isLineage = row.isLineage === true;
      const shadowMissingForPen =
        (!subzeroSucceeded || shadowSubzero === undefined) &&
        row.dpsPct > 1.5 &&
        isPenetrationSensitiveName(row.name);
      const modLines: string[] = [row.name];
      if (row.gemFamily !== undefined && row.gemFamily.length > 0) {
        modLines.push(`Family: ${row.gemFamily}`);
      }
      const grantsLuckyOverlap =
        key.includes("esh's prowess") || key.includes("eshs prowess") || key.includes("lucky");
      const disablesCrit = isCritDisablingSupportName(row.name);
      const label =
        replaceTarget !== null
          ? `Support: ${row.name} (replaces ${replaceTarget.name})`
          : `Support: ${row.name}`;
      const mutation =
        replaceTarget !== null
          ? ({
              kind: "support_replace",
              groupIndex: rawRank.groupIndex,
              replaceGemIndex: replaceTarget.gemIndex,
              replaceSupportName: replaceTarget.name,
              gemName: row.name,
              gemId: row.gemId,
              skillId: row.skillId,
              level: row.level,
              quality: row.quality,
            } as const)
          : ({
              kind: "support_add",
              groupIndex: rawRank.groupIndex,
              gemName: row.name,
              gemId: row.gemId,
              skillId: row.skillId,
              level: row.level,
              quality: row.quality,
            } as const);

      out.push({
        id: `support:${key.replace(/[^a-z0-9]+/g, "_")}`,
        label,
        kind: "support",
        tierHint: classifySupportTier(isLineage, row.dpsPct),
        slot: `SkillGroup#${rawRank.groupIndex}`,
        ...(replaceTarget !== null
          ? {
              replaceSupportName: replaceTarget.name,
              targetSupportIndex: replaceTarget.gemIndex,
            }
          : {}),
        gemName: row.name,
        isLineage,
        ...(isLineage ? { estimatedCostDiv: 12 } : {}),
        ...(grantsLuckyOverlap ? { grantsLuckyOverlap: true } : {}),
        ...(disablesCrit ? { disablesCrit: true } : {}),
        deltaDpsPct: roundTo(row.dpsPct, 2),
        deltaEhpPct: roundTo(row.ehpPct, 2),
        ...(shadowSubzero !== undefined ? { shadowSubzeroDpsPct: roundTo(shadowSubzero, 2) } : {}),
        ...(shadowBoss !== undefined ? { shadowBossDpsPct: roundTo(shadowBoss, 2) } : {}),
        ...(shadowMissingForPen ? { shadowUnavailable: true } : {}),
        ...(isAttackSpeedSupportName(row.name) ? { addedAttackSpeedPct: 20 } : {}),
        modLines,
        unverifiedZeroDps: p1.baseline.dps <= 0 && row.dpsPct === 0,
        mutation,
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    warnings.push(`Support mining degraded (${msg.slice(0, 140)}).`);
  }

  return out;
}

export interface InstillSubzeroShadowResult {
  readonly baseDps: number;
  readonly deltas: readonly number[];
}

export function collectVerifiedInstillSubzeroDeltas(
  shadowEval:
    | {
        readonly result: InstillSubzeroShadowResult | null;
        readonly shadowVerified?: boolean | undefined;
        readonly shadowRestoreFallback?: string | undefined;
      }
    | null
    | undefined,
  appliedShadowNames: Set<string>,
  warnings: string[],
): ReadonlyMap<number, number> {
  const out = new Map<number, number>();
  if (shadowEval === null || shadowEval === undefined) {
    return out;
  }
  if (shadowEval.shadowVerified !== true) {
    const fallbackNote =
      shadowEval.shadowRestoreFallback !== undefined
        ? ` (${shadowEval.shadowRestoreFallback})`
        : "";
    warnings.push(
      `SHADOW_SUBZERO_RES instill pass restore verification failed${fallbackNote}; skipped shadowSubzeroDpsPct.`,
    );
    return out;
  }
  if (shadowEval.result === null || shadowEval.result.baseDps <= 0) {
    return out;
  }
  appliedShadowNames.add("SHADOW_SUBZERO_RES");
  for (let i = 0; i < shadowEval.result.deltas.length; i += 1) {
    const d = shadowEval.result.deltas[i];
    if (d !== undefined && Number.isFinite(d)) {
      out.set(i, roundTo((d / shadowEval.result.baseDps) * 100, 2));
    }
  }
  return out;
}

/**
 * Mine live amulet instillation candidates when the equipped Amulet is mutable (uncorrupted,
 * unmirrored), giving non-support upgrade diversity across tiers.
 */
export async function mineInstillCandidatesLive(
  worker: AnalyzerWorker,
  p1: Pick<ExtremeP1Result, "items">,
  shadows: readonly ExtremeShadowConfigSpec[],
  options: SupportMiningTimeBudget,
  appliedShadowNames: Set<string>,
  warnings: string[],
): Promise<readonly ExtremeCandidateInput[]> {
  if (!hasRemainingTime(options, 5)) {
    return [];
  }
  const equipped = resolveEquippedSlotItems(p1.items);
  const amulet = equipped.find((e) => e.slot.toLowerCase() === "amulet");
  if (amulet === undefined || amulet.raw.trim().length === 0) {
    return [];
  }
  const immutableFlag = detectImmutableItemFlag(amulet.raw);
  if (immutableFlag !== null) {
    return [];
  }

  let catalog: ReturnType<typeof loadRuneInstillCatalogFromDir> | null = null;
  try {
    const assets = locatePoe2Assets({ assetsDir: options.assetsDir });
    catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
  } catch {
    return [];
  }

  const out: ExtremeCandidateInput[] = [];
  const divineRateEx = PriceBook.build().divineRateEx;
  const subzeroSpec = shadows.find((s) => s.name === "SHADOW_SUBZERO_RES");
  try {
    const rep = await evaluateInstillsLive(worker, {
      catalog,
      metric: "CombinedDPS",
      topLiveEval: 10,
      limit: 3,
      engineDir: options.engineDir ?? worker.engineDir,
    });
    if (rep.evalMode !== "live_cow") {
      return [];
    }
    const seenNames = new Set<string>();
    const pending: Array<{
      readonly id: string;
      readonly label: string;
      readonly tierHint: "budget" | "balanced" | "endgame";
      readonly deltaDpsPct: number;
      readonly deltaEhpPct: number;
      readonly estimatedCostDiv?: number | undefined;
      readonly modLines?: readonly string[] | undefined;
      readonly rawItemText: string;
    }> = [];
    for (const cand of rep.topCandidates.slice(0, 3)) {
      const nameLow = cand.name.trim().toLowerCase();
      if (
        nameLow.length === 0 ||
        seenNames.has(nameLow) ||
        (cand.gainPct <= 0.1 && (cand.deltaEhpPct ?? 0) <= 0.1)
      ) {
        continue;
      }
      if (
        rep.currentAnoint !== null &&
        rep.currentAnoint !== undefined &&
        rep.currentAnoint.trim().toLowerCase() === nameLow
      ) {
        continue;
      }
      const applied = applyAnointToAmuletRaw(amulet.raw, cand.name);
      if (!applied.ok) {
        continue;
      }
      seenNames.add(nameLow);
      const estimatedCostDiv =
        divineRateEx > 0 && cand.costEx > 0 ? roundTo(cand.costEx / divineRateEx, 3) : undefined;
      const rawStats = cand.details.stats;
      const modLines = Array.isArray(rawStats)
        ? rawStats.filter((m): m is string => typeof m === "string" && m.trim().length > 0)
        : undefined;
      pending.push({
        id: `instill:${nameLow.replace(/[^a-z0-9]+/g, "_")}`,
        label: `Instill Amulet: ${cand.name}`,
        tierHint: cand.costEx > 150 ? "endgame" : cand.costEx > 30 ? "balanced" : "budget",
        deltaDpsPct: roundTo(cand.gainPct, 2),
        deltaEhpPct: roundTo(cand.deltaEhpPct ?? 0, 2),
        ...(estimatedCostDiv !== undefined ? { estimatedCostDiv } : {}),
        ...(modLines !== undefined && modLines.length > 0 ? { modLines } : {}),
        rawItemText: applied.value,
      });
    }

    let subzeroPcts: ReadonlyMap<number, number> = new Map<number, number>();
    if (pending.length > 0 && subzeroSpec !== undefined && hasRemainingTime(options, 3)) {
      const shadowEval = await withShadowConfigOverrides(
        worker,
        subzeroSpec.configOverrides,
        async (w) => {
          const baseDps = await readMetricValue(w, "CombinedDPS");
          if (baseDps <= 0) {
            return null;
          }
          const deltas = await evalItemRawDeltasLive(
            w,
            "Amulet",
            pending.map((p) => p.rawItemText),
            "CombinedDPS",
            baseDps,
          );
          return { baseDps, deltas };
        },
      ).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`SHADOW_SUBZERO_RES instill pass failed (${msg.slice(0, 120)}).`);
        return null;
      });
      subzeroPcts = collectVerifiedInstillSubzeroDeltas(shadowEval, appliedShadowNames, warnings);
    }

    for (let i = 0; i < pending.length; i += 1) {
      const item = pending[i];
      if (item === undefined) {
        continue;
      }
      const shadowSubzero = subzeroPcts.get(i);
      out.push({
        id: item.id,
        label: item.label,
        kind: "instill",
        tierHint: item.tierHint,
        slot: "Amulet",
        baseName: amulet.baseName,
        deltaDpsPct: item.deltaDpsPct,
        deltaEhpPct: item.deltaEhpPct,
        ...(item.estimatedCostDiv !== undefined ? { estimatedCostDiv: item.estimatedCostDiv } : {}),
        ...(item.modLines !== undefined ? { modLines: item.modLines } : {}),
        ...(shadowSubzero !== undefined ? { shadowSubzeroDpsPct: shadowSubzero } : {}),
        mutation: { kind: "equip_item", slot: "Amulet", rawItemText: item.rawItemText },
      });
    }
  } catch {
    warnings.push("Live amulet instillation mining skipped.");
  }
  return out;
}
