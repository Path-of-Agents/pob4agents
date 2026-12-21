// SPDX-License-Identifier: GPL-3.0-only
/**
 * Self-retiring PoE2 Pale Sovereign's Demand Affinity engine-settlement interpreter &
 * unified red-text `[CORE]` gate promoter (zero double-counting against PoB2 v0.27.0+).
 */

import { readBooleanOr, readNumberOr, readOptionalBoolean, readStringOr } from "@pob4agents/core";
import {
  type AffinityCatalogIndex,
  formatAffinityIgnoreResMutualExclusionNote,
  isPaleSovereignItem,
  looksLikeAffinityGrantLine,
  normalizeAffinityLookupText,
  PALE_SOVEREIGN_OFFICIAL_NAMES,
} from "@pob4agents/game-data";
import { loadAffinityCatalog } from "@pob4agents/game-store";
import type {
  AffinityAuditResult,
  AffinityConflictFlag,
  AffinityEngineSettlement,
  AffinityEvaluatedEntry,
} from "@pob4agents/schema";
import { readRecordArray } from "../worker_adapter.js";
import { selectActiveAffinityEquippedItems } from "./affinity_tags.js";
import type { EquippedItemDetail } from "./flask_synergy.js";
import { isCoreMechanicLine, makeRedTextEntry } from "./red_text_rules.js";

export interface AffinityEngineThresholdProbe {
  readonly minItems: number;
  readonly parsed: boolean;
  readonly engineActive: boolean;
  readonly line: string;
}

export interface AffinityEngineStatusProbe {
  readonly slot: string;
  readonly itemName: string;
  readonly itemNameZh?: string | undefined;
  readonly affinityKey: string;
  readonly line: string;
  readonly engineHasAffinities: boolean;
  readonly engineTag?: string | undefined;
  readonly engineTagCount: number;
  readonly thresholds: readonly AffinityEngineThresholdProbe[];
}

const AFFINITY_CORE_EFFECT_PATTERNS: readonly RegExp[] = [
  /\bignore\s+enemy\s+(?:fire|cold|lightning|elemental)\s+resistance\b/i,
  /\bchaos\s+resistance\s+of\s+enemies\b[^\n]{0,30}\bis\s+0\b/i,
  /\bis\s+lucky\b/i,
  /\+\d+\s+to\s+level\s+of\s+all\b/i,
  /\bcover\s+enemies\s+in\s+ash\b/i,
  /\bpenetrat(?:e|es|ion)\b/i,
  /\bculling\s+strike\b/i,
  /\bmaximum\s+number\s+of\s+summoned\b/i,
  /\bspell\s+mana\s+cost\s+converted\s+to\s+life\s+cost\b/i,
  /\bwhen\s+you\s+reach\s+low\s+life\b/i,
  /\bwhile\s+you\s+are\s+on\s+low\s+life\b/i,
];

/** Parse `red_text_probe.affinityEngineStatus` into a map keyed by normalized affinity name. */
export function parseAffinityEngineStatusMap(
  probe: Readonly<Record<string, unknown>> | undefined,
): ReadonlyMap<string, AffinityEngineStatusProbe> {
  const map = new Map<string, AffinityEngineStatusProbe>();
  if (probe === undefined) {
    return map;
  }
  for (const row of readRecordArray(probe, "affinityEngineStatus")) {
    const rawKey = readStringOr(row, "affinityKey") || readStringOr(row, "line");
    const normKey = normalizeAffinityLookupText(rawKey);
    if (normKey.length === 0) {
      continue;
    }
    const thresholds: AffinityEngineThresholdProbe[] = readRecordArray(row, "thresholds")
      .map((t) => ({
        minItems: Math.trunc(readNumberOr(t, "minItems", 0)),
        parsed: readBooleanOr(t, "parsed", false),
        engineActive: readBooleanOr(t, "engineActive", false),
        line: readStringOr(t, "line"),
      }))
      .filter((t) => t.minItems >= 1 && t.minItems <= 7);
    const itemNameZh = readStringOr(row, "itemNameZh").trim() || undefined;
    const engineTag = readStringOr(row, "engineTag").trim() || undefined;
    map.set(normKey, {
      slot: readStringOr(row, "slot"),
      itemName: readStringOr(row, "itemName") || PALE_SOVEREIGN_OFFICIAL_NAMES.en,
      ...(itemNameZh !== undefined ? { itemNameZh } : {}),
      affinityKey: normKey,
      line: readStringOr(row, "line"),
      engineHasAffinities: readBooleanOr(row, "engineHasAffinities", false),
      ...(engineTag !== undefined ? { engineTag } : {}),
      engineTagCount: Math.max(0, Math.trunc(readNumberOr(row, "engineTagCount", 0))),
      thresholds,
    });
  }
  return map;
}

function tryLoadAffinityCatalog(
  affinityCatalog?: AffinityCatalogIndex | undefined,
  assetsDir?: string | undefined,
): AffinityCatalogIndex | undefined {
  if (affinityCatalog !== undefined) {
    return affinityCatalog;
  }
  try {
    return loadAffinityCatalog({ assetsDir });
  } catch {
    return undefined;
  }
}

function collectAffinityLookupKeys(
  aff: Pick<AffinityEvaluatedEntry, "nameEn"> &
    Partial<Pick<AffinityEvaluatedEntry, "statId" | "nameCn">>,
  catalog?: AffinityCatalogIndex | undefined,
): readonly string[] {
  const keys = new Set<string>();
  const add = (raw: string | undefined): void => {
    if (raw === undefined) {
      return;
    }
    const norm = normalizeAffinityLookupText(raw);
    if (norm.length > 0) {
      keys.add(norm);
    }
  };
  add(aff.nameEn);
  add(aff.nameCn);
  const catEntry =
    aff.statId !== undefined
      ? (catalog?.lookupByStatId(aff.statId) ?? null)
      : (catalog?.lookupByText(aff.nameEn) ?? null);
  if (catEntry !== null) {
    add(catEntry.nameEn);
    add(catEntry.nameCn);
    add(catEntry.nameTw);
    add(catEntry.grantTextEn);
    add(catEntry.grantTextCn);
    add(catEntry.grantTextTw);
    add(`获得 ${catEntry.nameEn}`);
  }
  return [...keys];
}

function findAffinityEngineStatus(
  lookupKeys: readonly string[],
  statusMap: ReadonlyMap<string, AffinityEngineStatusProbe>,
): AffinityEngineStatusProbe | undefined {
  for (const key of lookupKeys) {
    const status = statusMap.get(key);
    if (status !== undefined) {
      return status;
    }
  }
  return undefined;
}

/** Collect lowercased affinity names explicitly reported as unparsed `extra` in `probe.items`. */
export function collectUnparsedAffinityNamesFromProbeItems(
  probe: Readonly<Record<string, unknown>> | undefined,
): ReadonlySet<string> {
  const out = new Set<string>();
  if (probe === undefined) {
    return out;
  }
  for (const item of readRecordArray(probe, "items")) {
    if (readOptionalBoolean(item, "inWeaponSetActive") === false) {
      continue;
    }
    const line = readStringOr(item, "line");
    if (looksLikeAffinityGrantLine(line)) {
      const norm = normalizeAffinityLookupText(line);
      if (norm.length > 0) {
        out.add(norm);
      }
    }
  }
  return out;
}

/**
 * Compute per-affinity engine native-settlement status without ever double-counting.
 * Returns `undefined` when neither `affinityEngineStatus` nor unparsed `probe.items` carries
 * live engine evidence for this affinity.
 */
export function computeAffinityEngineSettlement(
  entry: Pick<AffinityEvaluatedEntry, "nameEn" | "unlockedEffects"> &
    Partial<Pick<AffinityEvaluatedEntry, "statId" | "nameCn">>,
  statusMap: ReadonlyMap<string, AffinityEngineStatusProbe>,
  unparsedAffinityNames: ReadonlySet<string>,
  catalog?: AffinityCatalogIndex | undefined,
): AffinityEngineSettlement | undefined {
  const lookupKeys = collectAffinityLookupKeys(entry, catalog);
  const unlockedNums = entry.unlockedEffects.map((t) => t.minItems);
  const status = findAffinityEngineStatus(lookupKeys, statusMap);
  if (status !== undefined) {
    if (!status.engineHasAffinities) {
      return {
        engineHasAffinities: false,
        engineTagCount: 0,
        settledThresholds: [],
        unsettledThresholds: unlockedNums,
        needsInGameCheckThresholds: unlockedNums,
      };
    }
    const byMin = new Map(status.thresholds.map((t) => [t.minItems, t]));
    const settledThresholds: number[] = [];
    const unsettledThresholds: number[] = [];
    for (const n of unlockedNums) {
      if (byMin.get(n)?.engineActive === true) {
        settledThresholds.push(n);
      } else {
        unsettledThresholds.push(n);
      }
    }
    return {
      engineHasAffinities: true,
      engineTagCount: status.engineTagCount,
      settledThresholds,
      unsettledThresholds,
      needsInGameCheckThresholds: unsettledThresholds,
    };
  }
  if (lookupKeys.some((key) => unparsedAffinityNames.has(key))) {
    return {
      engineHasAffinities: false,
      engineTagCount: 0,
      settledThresholds: [],
      unsettledThresholds: unlockedNums,
      needsInGameCheckThresholds: unlockedNums,
    };
  }
  return undefined;
}

/** True when an unlocked Affinity threshold materially changes build mechanics / DPS / EHP. */
export function isCoreAffinityThresholdEffect(
  effectEn: string,
  conflictFlags: readonly AffinityConflictFlag[],
  minItems: number,
): boolean {
  if (
    minItems === 5 &&
    (conflictFlags.includes("ignore_fire_res_at_5") ||
      conflictFlags.includes("ignore_cold_res_at_5") ||
      conflictFlags.includes("ignore_lightning_res_at_5") ||
      conflictFlags.includes("low_life_trigger_at_5"))
  ) {
    return true;
  }
  if (
    minItems === 6 &&
    (conflictFlags.includes("zero_chaos_res_at_6") ||
      conflictFlags.includes("low_life_trigger_at_6"))
  ) {
    return true;
  }
  if (minItems === 1 && conflictFlags.includes("spell_life_cost_at_1")) {
    return true;
  }
  if (isCoreMechanicLine(effectEn)) {
    return true;
  }
  return AFFINITY_CORE_EFFECT_PATTERNS.some((re) => re.test(effectEn));
}

export interface UnsettledAffinityCoreBuildResult {
  readonly entries: readonly ReturnType<typeof makeRedTextEntry>[];
  readonly handledAffinityNames: ReadonlySet<string>;
}

/**
 * Promote unsettled, build-altering unlocked Pale Sovereign Affinity tiers to `[CORE]` in the
 * unified PR #422 red-text gate. Self-retires automatically for every threshold where PoB2
 * `v0.27.0+` reports `engineActive === true` (zero double-counting and zero false red cards).
 */
export function buildUnsettledAffinityCoreEntries(params: {
  readonly probe: Readonly<Record<string, unknown>>;
  readonly affinityAudit: AffinityAuditResult | null;
  readonly affinityCatalog?: AffinityCatalogIndex | undefined;
  readonly assetsDir?: string | undefined;
}): UnsettledAffinityCoreBuildResult {
  const { probe, affinityAudit } = params;
  const handledAffinityNames = new Set<string>();
  if (affinityAudit === null || !affinityAudit.hasPaleSovereign) {
    return { entries: [], handledAffinityNames };
  }
  const statusMap = parseAffinityEngineStatusMap(probe);
  const unparsedNames = collectUnparsedAffinityNamesFromProbeItems(probe);
  if (statusMap.size === 0 && unparsedNames.size === 0) {
    return { entries: [], handledAffinityNames };
  }

  const catalog = tryLoadAffinityCatalog(params.affinityCatalog, params.assetsDir);

  const entries: ReturnType<typeof makeRedTextEntry>[] = [];
  for (const aff of affinityAudit.affinities) {
    const lookupKeys = collectAffinityLookupKeys(aff, catalog);
    const settlement =
      aff.engineSettlement ??
      computeAffinityEngineSettlement(aff, statusMap, unparsedNames, catalog);
    if (settlement === undefined) {
      continue;
    }
    if (settlement.unsettledThresholds.length === 0) {
      if (settlement.engineHasAffinities) {
        for (const key of lookupKeys) {
          handledAffinityNames.add(key);
        }
      }
      continue;
    }
    const catEntry = catalog?.lookupByStatId(aff.statId) ?? null;
    const conflictFlags = catEntry?.conflictFlags ?? [];
    const unsettledSet = new Set(settlement.unsettledThresholds);
    const coreUnsettled = aff.unlockedEffects.filter(
      (thr) =>
        unsettledSet.has(thr.minItems) &&
        isCoreAffinityThresholdEffect(thr.effectEn, conflictFlags, thr.minItems),
    );
    if (coreUnsettled.length === 0) {
      continue;
    }

    for (const key of lookupKeys) {
      handledAffinityNames.add(key);
    }

    const status = findAffinityEngineStatus(lookupKeys, statusMap);
    const tierDescriptions = coreUnsettled.map(
      (t) => `[${t.minItems}/${aff.maxThreshold}] ${t.effectEn}`,
    );
    const reasonText = !settlement.engineHasAffinities
      ? "当前 PoB2 引擎尚未内置 Data/Affinities.lua（v0.26.0），亲和档位均未原生结算"
      : settlement.engineTagCount < aff.unlockedThreshold
        ? `PoB2 v0.27.0 引擎仅识别到 ${settlement.engineTagCount}/${aff.matchedSlotCount} 件带 {tags:...} 标记装备（常见于 WeGame 导入无 tag 文本），对应档位未原生结算`
        : "PoB2 v0.27.0 ModParser 暂未解析该亲和档位词条";
    const mutexNotes = coreUnsettled
      .map((t) => formatAffinityIgnoreResMutualExclusionNote(t.effectEn))
      .filter((note): note is string => note !== null);
    const mutexSuffix = mutexNotes.length > 0 ? `；${mutexNotes.join("；")}` : "";
    const displayAff = aff.nameCn !== aff.nameEn ? `${aff.nameCn} (${aff.nameEn})` : aff.nameEn;

    entries.push(
      makeRedTextEntry({
        kind: "unsimulated_mechanic",
        tier: "core_suspect",
        sourceKind: "jewel",
        slot: aff.sourceSlot,
        sourceName: aff.sourceItemName || PALE_SOVEREIGN_OFFICIAL_NAMES.en,
        sourceNameZh: status?.itemNameZh ?? PALE_SOVEREIGN_OFFICIAL_NAMES.cn,
        weaponSet: null,
        inWeaponSetActive: true,
        line: `${aff.nameEn} (${aff.unlockedThreshold}/${aff.maxThreshold}): ${tierDescriptions.join("; ")} [NEEDS-IN-GAME-CHECK]`,
        parseFailure: "unsimulated",
        directionHintOverride: "likely_understated",
        impactSummaryOverride: `${displayAff} 有 ${coreUnsettled.length} 条已解锁核心亲和档位未计入面板（${reasonText}；NEEDS-IN-GAME-CHECK）${mutexSuffix}。`,
        gateQuestionZh: `请确认「${PALE_SOVEREIGN_OFFICIAL_NAMES.cn} / ${displayAff}」已解锁核心档位（${coreUnsettled.map((t) => `${t.minItems}档`).join("、")}）及凑齐 Tag 的关键装备槽位在优化/换装时是否需要锁死保护？`,
      }),
    );
  }

  return { entries, handledAffinityNames };
}

/**
 * True when every Affinity signaled by `probe.affinityEngineStatus` or unparsed `probe.items`
 * was reconstructed into `affinityAudit` without unresolved affinity lines or missing raw text.
 */
export function isAffinityProbeReconstructed(
  probe: Readonly<Record<string, unknown>>,
  affinityAudit: AffinityAuditResult | null,
  equippedItems?: readonly EquippedItemDetail[] | undefined,
  options?: {
    readonly affinityCatalog?: AffinityCatalogIndex | undefined;
    readonly assetsDir?: string | undefined;
  },
): boolean {
  if (affinityAudit !== null && affinityAudit.unresolvedAffinityLines.length > 0) {
    return false;
  }
  const expectedKeys = new Set<string>([
    ...parseAffinityEngineStatusMap(probe).keys(),
    ...collectUnparsedAffinityNamesFromProbeItems(probe),
  ]);
  if (expectedKeys.size === 0) {
    return true;
  }
  if (affinityAudit === null || !affinityAudit.hasPaleSovereign) {
    return false;
  }
  if (
    equippedItems !== undefined &&
    selectActiveAffinityEquippedItems(equippedItems).some(
      (item) => item.rawText.trim().length === 0,
    )
  ) {
    return false;
  }
  const catalog = tryLoadAffinityCatalog(options?.affinityCatalog, options?.assetsDir);
  const auditedKeys = new Set<string>();
  for (const aff of affinityAudit.affinities) {
    for (const key of collectAffinityLookupKeys(aff, catalog)) {
      auditedKeys.add(key);
    }
  }
  for (const key of expectedKeys) {
    if (!auditedKeys.has(key)) {
      return false;
    }
  }
  return true;
}

/** Fast check used before loading affinity catalog inside red-text triage. */
export function hasAffinityRedTextSignal(
  probe: Readonly<Record<string, unknown>>,
  equippedItems: readonly EquippedItemDetail[] | undefined,
): boolean {
  if (readRecordArray(probe, "affinityEngineStatus").length > 0) {
    return true;
  }
  if (collectUnparsedAffinityNamesFromProbeItems(probe).size > 0) {
    return true;
  }
  if (equippedItems !== undefined) {
    return equippedItems.some(
      (it) =>
        it.inactive !== true &&
        it.shown !== false &&
        isPaleSovereignItem(it.rawText, it.itemName, it.nameZh),
    );
  }
  return false;
}
