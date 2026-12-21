// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { detectImmutableItemFlag } from "@pob4agents/game-data";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import type { ExtremeShadowConfigSpec } from "@pob4agents/schema";
import {
  buildPoe2ProxyJewelTemplate,
  type ExtremeCandidateInput,
  rankRunesOffline,
  resolveItemAugmentTypes,
} from "@pob4agents/solvers";
import { loadRuneInstillCatalogFromDir } from "../ssot_loaders.js";
import { rankBuildSupports } from "../supports/rank_supports.js";
import { type AnalyzerWorker, roundTo } from "../worker_adapter.js";
import type { ExtremeP0Result } from "./p0_hygiene.js";
import type { ExtremeP1Result } from "./p1_audit.js";

export interface ExtremeMiningOptions {
  readonly engineDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly maxSeconds: number;
  readonly elapsedSecondsFn: () => number;
}

export interface ExtremeMiningResult {
  readonly candidates: readonly ExtremeCandidateInput[];
  readonly warnings: readonly string[];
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

async function mineSupportCandidates(
  worker: AnalyzerWorker,
  p1: ExtremeP1Result,
  shadows: readonly ExtremeShadowConfigSpec[],
  options: ExtremeMiningOptions,
  warnings: string[],
): Promise<readonly ExtremeCandidateInput[]> {
  if (worker.getCaps().supportRankKernel !== true) {
    warnings.push("Support mining skipped: supportRankKernel capability unavailable.");
    return [];
  }
  if (options.elapsedSecondsFn() >= options.maxSeconds) {
    return [];
  }

  const out: ExtremeCandidateInput[] = [];
  const subzeroSpec = shadows.find((s) => s.name === "SHADOW_SUBZERO_RES");
  const bossSpec = shadows.find((s) => s.name === "SHADOW_BOSS");

  try {
    // Strictly serial CoW calls on single daemon (Invariant I3).
    const rawRank = await rankBuildSupports(worker, {
      engineDir: options.engineDir ?? worker.engineDir,
      assetsDir: options.assetsDir,
      rank: "dps",
      top: 10,
      maxCandidates: 60,
    });

    const subzeroByName = new Map<string, number>();
    if (subzeroSpec !== undefined && options.elapsedSecondsFn() < options.maxSeconds) {
      const subRes = await rankBuildSupports(worker, {
        engineDir: options.engineDir ?? worker.engineDir,
        assetsDir: options.assetsDir,
        rank: "dps",
        top: 15,
        maxCandidates: 60,
        configOverrides: subzeroSpec.configOverrides,
      }).catch(() => null);
      if (subRes !== null) {
        for (const row of subRes.ranked) {
          subzeroByName.set(row.name.toLowerCase(), row.dpsPct);
        }
      }
    }

    const bossByName = new Map<string, number>();
    if (bossSpec !== undefined && options.elapsedSecondsFn() < options.maxSeconds) {
      const bossRes = await rankBuildSupports(worker, {
        engineDir: options.engineDir ?? worker.engineDir,
        assetsDir: options.assetsDir,
        rank: "dps",
        top: 15,
        maxCandidates: 60,
        configOverrides: bossSpec.configOverrides,
      }).catch(() => null);
      if (bossRes !== null) {
        for (const row of bossRes.ranked) {
          bossByName.set(row.name.toLowerCase(), row.dpsPct);
        }
      }
    }

    for (const row of rawRank.ranked) {
      const key = row.name.toLowerCase();
      const shadowSubzero = subzeroByName.get(key);
      const shadowBoss = bossByName.get(key);
      const isLineage = row.isLineage === true;
      out.push({
        id: `support:${key.replace(/[^a-z0-9]+/g, "_")}`,
        label: `Support: ${row.name}`,
        kind: "support",
        tierHint: classifySupportTier(isLineage, row.dpsPct),
        slot: `SkillGroup#${rawRank.groupIndex}`,
        gemName: row.name,
        isLineage,
        deltaDpsPct: roundTo(row.dpsPct, 2),
        deltaEhpPct: roundTo(row.ehpPct, 2),
        ...(shadowSubzero !== undefined ? { shadowSubzeroDpsPct: roundTo(shadowSubzero, 2) } : {}),
        ...(shadowBoss !== undefined ? { shadowBossDpsPct: roundTo(shadowBoss, 2) } : {}),
        estimatedCostDiv: isLineage ? 25 : 1,
        unverifiedZeroDps: p1.baseline.dps <= 0 && row.dpsPct === 0,
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    warnings.push(`Support mining degraded (${msg.slice(0, 140)}).`);
  }

  return out;
}

function mineRuneCandidates(
  p1: ExtremeP1Result,
  options: ExtremeMiningOptions,
  warnings: string[],
): readonly ExtremeCandidateInput[] {
  let catalog: ReturnType<typeof loadRuneInstillCatalogFromDir> | null = null;
  try {
    const assets = locatePoe2Assets({ assetsDir: options.assetsDir });
    catalog = loadRuneInstillCatalogFromDir(assets.dataDir);
  } catch {
    warnings.push("Rune catalog unavailable; skipped multi-socket rune mining.");
    return [];
  }

  const out: ExtremeCandidateInput[] = [];
  const isShaman = p1.baseline.ascendClassName.toLowerCase().includes("shaman");

  for (const item of p1.items.items) {
    const slot = readStringOr(item, "slot").trim();
    const rawText = readStringOr(item, "raw");
    const baseName = readStringOr(item, "baseName").trim();
    if (slot.length === 0 || rawText.length === 0) {
      continue;
    }
    const slotLow = slot.toLowerCase();
    if (slotLow.includes("jewel") || slotLow.includes("flask") || slotLow.includes("charm")) {
      continue;
    }
    const parity = resolveItemAugmentTypes({
      itemType: "",
      rawText,
      baseName,
      socketBoundNames: catalog.socketBoundNames,
    });
    if (parity.runeSocketCount <= 0) {
      continue;
    }
    const immutableFlag = detectImmutableItemFlag(rawText) ?? undefined;
    const ranked = rankRunesOffline({
      catalog,
      itemType: parity.specificType,
      rawItemText: rawText,
      baseName,
      charLevel: p1.baseline.level || 90,
      isShaman,
      limit: 2,
    });
    const top = ranked.topCandidates[0];
    if (top === undefined) {
      continue;
    }
    const alreadyEquipped = parity.existingRunes.some(
      (rn) => rn.trim().toLowerCase() === top.name.trim().toLowerCase(),
    );
    if (alreadyEquipped) {
      continue;
    }
    const targetSocketIndex =
      parity.lockedSocketIndices.length > 0 &&
      parity.lockedSocketIndices.length < parity.runeSocketCount
        ? Array.from({ length: parity.runeSocketCount }, (_, idx) => idx).find(
            (idx) => !parity.lockedSocketIndices.includes(idx),
          )
        : 0;
    const rawMods = top.details.mods;
    const modLines = Array.isArray(rawMods)
      ? rawMods.filter((m): m is string => typeof m === "string")
      : undefined;

    out.push({
      id: `rune:${slotLow.replace(/[^a-z0-9]+/g, "_")}:${top.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
      label: `Socket #${(targetSocketIndex ?? 0) + 1} on ${slot}: ${top.name}`,
      kind: "rune",
      tierHint: top.costEx > 200 ? "endgame" : "budget",
      slot,
      baseName,
      deltaDpsPct: roundTo(Math.max(0.5, top.gain * 0.25), 2),
      deltaEhpPct: 0,
      estimatedCostDiv: top.costEx > 0 ? roundTo(top.costEx / 100, 2) : 1,
      targetItemImmutableFlag: immutableFlag,
      overwritesSocketBound:
        parity.lockedSocketIndices.length >= parity.runeSocketCount &&
        parity.lockedSocketIndices.length > 0,
      ...(modLines !== undefined && modLines.length > 0 ? { modLines } : {}),
    });
  }

  return out;
}

function mineJewelCandidates(p1: ExtremeP1Result): readonly ExtremeCandidateInput[] {
  const out: ExtremeCandidateInput[] = [];
  const occ = p1.socketOccupancy;
  if (occ === null || occ.allocatedEmptyIds.length === 0) {
    return out;
  }
  const proxy = buildPoe2ProxyJewelTemplate(p1.buildProfile);
  for (const sockId of occ.allocatedEmptyIds.slice(0, 2)) {
    out.push({
      id: `jewel:socket_${sockId}`,
      label: `Fill Empty Jewel Socket #${sockId}: ${proxy.summary}`,
      kind: "jewel",
      tierHint: "balanced",
      slot: `Jewel ${sockId}`,
      baseName: proxy.jewelBase,
      deltaDpsPct: p1.baseline.dps > 0 ? 4.0 : 0,
      deltaEhpPct: 2.5,
      estimatedCostDiv: 5,
      modLines: proxy.modLines,
      unverifiedZeroDps: p1.baseline.dps <= 0,
    });
  }
  return out;
}

/**
 * Phase P3: Single-daemon serial candidate mining across supports (with shadow re-evaluation),
 * multi-socket runes/soul cores/idols, and occupied-socket-aware jewel opportunities.
 */
export async function mineExtremeCandidates(
  worker: AnalyzerWorker,
  _p0: ExtremeP0Result,
  p1: ExtremeP1Result,
  shadows: readonly ExtremeShadowConfigSpec[],
  options: ExtremeMiningOptions,
): Promise<ExtremeMiningResult> {
  const warnings: string[] = [];
  const supportCandidates = await mineSupportCandidates(worker, p1, shadows, options, warnings);
  const runeCandidates = mineRuneCandidates(p1, options, warnings);
  const jewelCandidates = mineJewelCandidates(p1);

  return {
    candidates: [...supportCandidates, ...runeCandidates, ...jewelCandidates],
    warnings,
  };
}
