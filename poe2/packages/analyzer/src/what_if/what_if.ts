// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type BridgeTransport,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  isRecord,
  readStringOr,
} from "@pob4agents/core";
import { normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import {
  DERIVED_CACHE_STAT_KEYS,
  type DigestDiff,
  type HeadlineDigest,
  withCowSnapshot,
} from "@pob4agents/lua-bridge";
import type { WhatIfMetricDelta, WhatIfOpResult } from "@pob4agents/schema";
import { computeWeaponSetSparePoints, detectEhpMonotonicityAnomaly } from "@pob4agents/solvers";
import { validateConfigVarForWorker } from "../audit/config_var_validation.js";
import {
  DEFAULT_WHAT_IF_VARIANT_DELTAS_CAP,
  slimWhatIfDiff,
  WHAT_IF_SUGGESTED_FIELDS,
} from "../output_slim.js";
import { detectWorkerSquireGuardrailWarning } from "../squire_worker.js";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  fetchBuildInfoOrEmpty,
  makeNoOpError,
  readFiniteNumber,
  readInteger,
  readRecord,
  readRecordArray,
  roundTo,
  workerStampOptions,
} from "../worker_adapter.js";
import {
  type EquipOrderCheckResult,
  type EquipSwapItemSpec,
  MAX_EQUIP_ORDER_SWAPS,
  MIN_EQUIP_ORDER_SWAPS,
  parseItemAttrProfile,
  planSafeEquipOrder,
} from "./equip_order.js";
import { fetchEquippedSlotRaw } from "./helpers.js";
import { applySingleMutationSpec } from "./ops.js";
import { normalizeWhatIfSpec, type WhatIfMutationSpec } from "./spec.js";

export {
  normalizeWhatIfSpec,
  parseConfigValue,
  type WhatIfModEdit,
  type WhatIfMutationSpec,
} from "./spec.js";

const WHAT_IF_HYPOTHETICAL_LABEL = "[用户假设推演，非 PoB2 原生实算]" as const;

export interface WhatIfExecutionOptions {
  readonly apply?: boolean | undefined;
  readonly full?: boolean | undefined;
  readonly target?: string | undefined;
  readonly verifyRestore?: boolean | undefined;
  readonly isolatedDerivedStats?: readonly string[] | undefined;
}

export interface WhatIfExecutionResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly target: string;
  readonly applied: boolean;
  readonly mode: string;
  readonly ops: readonly WhatIfOpResult[];
  readonly delta: Readonly<Record<string, WhatIfMetricDelta>>;
  readonly before: HeadlineDigest;
  readonly after: HeadlineDigest;
  readonly diff: DigestDiff;
  readonly verified: boolean;
  readonly truncatedCount?: number | undefined;
  readonly suggestedFields?: readonly string[] | undefined;
  readonly restoreFallback?: string | undefined;
  readonly hypothetical?: boolean | undefined;
  readonly label?: string | undefined;
  readonly undoDepth?: number | undefined;
  readonly redoDepth?: number | undefined;
  readonly equipOrderCheck?: EquipOrderCheckResult | undefined;
  readonly warnings?: readonly string[] | undefined;
}

const CUSTOM_MODS_KEY_RE = /^custom_?mods$/i;

function isNonEmptyCustomModValue(val: unknown): boolean {
  if (val === undefined || val === null) {
    return false;
  }
  if (typeof val === "string") {
    return val.trim().length > 0;
  }
  return true;
}

function specUsesCustomMods(spec: WhatIfMutationSpec): boolean {
  if (typeof spec.customMods === "string" && spec.customMods.trim().length > 0) {
    return true;
  }
  if (
    typeof spec.configKey === "string" &&
    CUSTOM_MODS_KEY_RE.test(spec.configKey.trim()) &&
    isNonEmptyCustomModValue(spec.configValue)
  ) {
    return true;
  }
  if (
    spec.configVars !== undefined &&
    Object.entries(spec.configVars).some(
      ([k, v]) => CUSTOM_MODS_KEY_RE.test(k.trim()) && isNonEmptyCustomModValue(v),
    )
  ) {
    return true;
  }
  if (spec.modEdits?.some((e) => e.target === "custom_mods" || e.slot === undefined)) {
    return true;
  }
  if (spec.ops !== undefined) {
    return spec.ops.some((sub) => specUsesCustomMods(sub));
  }
  return false;
}

function specUsesTreeReplace(spec: WhatIfMutationSpec): boolean {
  if (spec.treeReplace !== undefined) {
    return true;
  }
  if (spec.ops !== undefined) {
    return spec.ops.some((sub) => specUsesTreeReplace(sub));
  }
  return false;
}

function buildWeaponSetRemovalPointsNote(diff: DigestDiff): string | undefined {
  const before = computeWeaponSetSparePoints(diff.pointsBefore);
  const after = computeWeaponSetSparePoints(diff.pointsAfter);
  if (before === undefined || after === undefined) return undefined;
  const ws1Drop = before.ws1Used - after.ws1Used;
  const ws2Drop = before.ws2Used - after.ws2Used;
  if (ws1Drop <= 0 && ws2Drop <= 0) return undefined;
  const usedBefore = readInteger(diff.pointsBefore, "used", -1);
  const usedAfter = readInteger(diff.pointsAfter, "used", -1);
  const freedTotal = usedBefore >= 0 && usedAfter >= 0 ? Math.max(0, usedBefore - usedAfter) : 0;
  if (ws1Drop > 0) {
    const ws2Part =
      after.ws2Spare < before.ws2Spare
        ? `WS2 paired spare points decreased ${before.ws2Spare}->${after.ws2Spare}`
        : `WS2 paired spare points stayed ${after.ws2Spare}`;
    return `Weapon-set points: removed ${ws1Drop} WS1 node(s) (WS1 ${before.ws1Used}->${after.ws1Used}, WS2 ${after.ws2Used}); freed ${freedTotal} total passive point(s), ${ws2Part} (WS1 spare=${after.ws1Spare}).`;
  }
  const ws1Part =
    after.ws1Spare < before.ws1Spare
      ? `WS1 paired spare points decreased ${before.ws1Spare}->${after.ws1Spare}`
      : `WS1 paired spare points stayed ${after.ws1Spare}`;
  return `Weapon-set points: removed ${ws2Drop} WS2 node(s) (WS1 ${after.ws1Used}, WS2 ${before.ws2Used}->${after.ws2Used}); freed ${freedTotal} total passive point(s), ${ws1Part} (WS2 spare=${after.ws2Spare}).`;
}

function buildDeltaMap(diff: DigestDiff): Record<string, WhatIfMetricDelta> {
  const out: Record<string, WhatIfMetricDelta> = {};
  for (const row of diff.deltas) {
    if (
      typeof row.before === "number" &&
      typeof row.after === "number" &&
      row.delta !== null &&
      Number.isFinite(row.before) &&
      Number.isFinite(row.after)
    ) {
      out[row.stat] = {
        before: roundTo(row.before, 2),
        after: roundTo(row.after, 2),
        delta: roundTo(row.delta, 2),
        deltaPct: row.pct !== null && Number.isFinite(row.pct) ? roundTo(row.pct, 2) : null,
      };
    }
  }
  return out;
}

function normalizeEquipSlotKey(slot: string): string {
  const trimmed = slot.trim();
  if (trimmed.length === 0) return "";
  try {
    return normalizePoe2EquipmentSlot(trimmed, { command: "what-if" }).toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

async function collectNonSwappedAttrReqs(
  worker: AnalyzerWorker,
  listing: Readonly<Record<string, unknown>>,
  swappedSlotKeys: ReadonlySet<string>,
): Promise<{
  readonly otherReqStr: number;
  readonly otherReqDex: number;
  readonly otherReqInt: number;
}> {
  const slots = readRecordArray(listing, "slots");
  const items = readRecordArray(listing, "items");
  const itemById = new Map<number, Readonly<Record<string, unknown>>>();
  for (const it of items) {
    const id = readInteger(it, "id", 0);
    if (id > 0) itemById.set(id, it);
  }
  let otherReqStr = 0;
  let otherReqDex = 0;
  let otherReqInt = 0;
  for (const sl of slots) {
    if (sl.inactive === true || sl.shown === false) continue;
    const slotName = readStringOr(sl, "name").trim();
    if (slotName.length === 0) continue;
    if (
      swappedSlotKeys.has(slotName.toLowerCase()) ||
      swappedSlotKeys.has(normalizeEquipSlotKey(slotName))
    ) {
      continue;
    }
    const selId =
      readInteger(sl, "selItemId", 0) ||
      readInteger(sl, "selectedId", 0) ||
      readInteger(sl, "itemId", 0);
    if (selId <= 0) continue;
    const meta = itemById.get(selId);
    let rStr = meta !== undefined ? readInteger(meta, "reqStr", 0) : 0;
    let rDex = meta !== undefined ? readInteger(meta, "reqDex", 0) : 0;
    let rInt = meta !== undefined ? readInteger(meta, "reqInt", 0) : 0;
    let rawText = meta !== undefined ? readStringOr(meta, "raw") : "";
    if (rawText.length === 0 && rStr === 0 && rDex === 0 && rInt === 0) {
      try {
        const rawRes = await worker.call("item_raw", { id: selId });
        rawText = readStringOr(rawRes, "raw");
      } catch {
        rawText = "";
      }
    }
    if (rawText.length > 0) {
      const prof = parseItemAttrProfile(rawText);
      rStr = Math.max(rStr, prof.reqStr);
      rDex = Math.max(rDex, prof.reqDex);
      rInt = Math.max(rInt, prof.reqInt);
    }
    otherReqStr = Math.max(otherReqStr, rStr);
    otherReqDex = Math.max(otherReqDex, rDex);
    otherReqInt = Math.max(otherReqInt, rInt);
  }
  return { otherReqStr, otherReqDex, otherReqInt };
}

async function evaluateMultiEquipOrderPreCheck(
  worker: AnalyzerWorker,
  spec: WhatIfMutationSpec,
): Promise<EquipOrderCheckResult | undefined> {
  if (spec.ops === undefined || spec.ops.length < MIN_EQUIP_ORDER_SWAPS) {
    return undefined;
  }
  const equipOps: Array<{ readonly slot: string; readonly itemText: string }> = [];
  const seenSlots = new Set<string>();
  for (const sub of spec.ops) {
    if (
      sub.slot !== undefined &&
      sub.slot.trim().length > 0 &&
      sub.itemText !== undefined &&
      sub.itemText.trim().length > 0
    ) {
      const key = normalizeEquipSlotKey(sub.slot);
      if (!seenSlots.has(key)) {
        seenSlots.add(key);
        seenSlots.add(sub.slot.trim().toLowerCase());
        equipOps.push({ slot: sub.slot.trim(), itemText: sub.itemText });
      }
    }
  }
  if (equipOps.length < MIN_EQUIP_ORDER_SWAPS || equipOps.length > MAX_EQUIP_ORDER_SWAPS) {
    return undefined;
  }
  try {
    const [statsRes, listing, buildInfo] = await Promise.all([
      worker.call("get_stats", {}),
      worker.call("list_items", {}),
      fetchBuildInfoOrEmpty(worker),
    ]);
    const st = readRecord(statsRes, "stats");
    const str = readFiniteNumber(st, "Str", Number.NaN);
    const dex = readFiniteNumber(st, "Dex", Number.NaN);
    const intVal = readFiniteNumber(st, "Int", Number.NaN);
    if (!Number.isFinite(str) || !Number.isFinite(dex) || !Number.isFinite(intVal)) {
      return undefined;
    }
    const level = readInteger(buildInfo, "level", 0);
    const swaps: EquipSwapItemSpec[] = [];
    for (const op of equipOps) {
      const prev = await fetchEquippedSlotRaw(worker, op.slot, listing);
      swaps.push({
        slot: op.slot,
        oldItemRaw: prev.raw,
        newItemRaw: op.itemText,
      });
    }
    const otherReqs = await collectNonSwappedAttrReqs(worker, listing, seenSlots);
    return planSafeEquipOrder(swaps, {
      str,
      dex,
      int: intVal,
      ...(level > 0 ? { level } : {}),
      ...(otherReqs.otherReqStr > 0 ? { otherReqStr: otherReqs.otherReqStr } : {}),
      ...(otherReqs.otherReqDex > 0 ? { otherReqDex: otherReqs.otherReqDex } : {}),
      ...(otherReqs.otherReqInt > 0 ? { otherReqInt: otherReqs.otherReqInt } : {}),
    });
  } catch {
    return undefined;
  }
}

async function validateSingleConfigKey(
  worker: AnalyzerWorker,
  rawKey: string,
  val: unknown,
): Promise<void> {
  if (rawKey !== rawKey.trim()) {
    await validateConfigVarForWorker(worker, rawKey, { engineDir: worker.engineDir });
    return;
  }
  if (CUSTOM_MODS_KEY_RE.test(rawKey)) {
    if (typeof val !== "string") {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Config key '${echoArg(rawKey)}' requires a string value.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return;
  }
  await validateConfigVarForWorker(worker, rawKey, { engineDir: worker.engineDir });
}

async function validateSpecConfigVars(
  worker: AnalyzerWorker,
  spec: WhatIfMutationSpec,
): Promise<void> {
  if (spec.ops !== undefined) {
    for (const sub of spec.ops) {
      await validateSpecConfigVars(worker, sub);
    }
  }
  if (spec.configKey !== undefined) {
    await validateSingleConfigKey(worker, spec.configKey, spec.configValue);
  }
  if (spec.configVars !== undefined) {
    for (const [rawK, val] of Object.entries(spec.configVars)) {
      if (rawK.length === 0) continue;
      await validateSingleConfigKey(worker, rawK, val);
    }
  }
}

/**
 * Execute a CoW transactional `what-if` mutation (`equip | tree | skill | config | apply`)
 * with strict `#TG-TS3` `POE2-NO-OP` fail-fast (exit 1), `#34-B4` derived-stat (`Tribute`)
 * isolation + `restoreFallback` passthrough, and undo/redo history protection on `apply: true`.
 */
export async function runWhatIf(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  rawSpec: Readonly<Record<string, unknown>> | WhatIfMutationSpec,
  options: WhatIfExecutionOptions = {},
): Promise<WhatIfExecutionResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const spec = isRecord(rawSpec) ? normalizeWhatIfSpec(rawSpec) : rawSpec;
  const doApply = options.apply ?? spec.apply ?? false;
  const target = options.target ?? worker.slotName;

  if (spec.variants !== undefined && spec.variants.length === 0) {
    throw makeNoOpError("Empty `variants` provided to `what-if` (POE2-NO-OP).");
  }
  if (spec.ops !== undefined && spec.ops.length === 0) {
    throw makeNoOpError("Empty `ops` provided to `what-if` (POE2-NO-OP).");
  }
  await validateSpecConfigVars(worker, spec);

  const beforeCodeForHistory = doApply ? worker.lastGoodCode : null;
  const equipOrderCheck = await evaluateMultiEquipOrderPreCheck(worker, spec);

  const cowRes = await withCowSnapshot(
    worker,
    async (w) => {
      const outcomes = await applySingleMutationSpec(w, spec, doApply);
      if (outcomes.length === 0) {
        throw makeNoOpError(
          "No mutation specified in `what-if`. Provide at least one equip, tree, skill, config, or modEdit mutation (POE2-NO-OP).",
        );
      }
      const anyChanged = outcomes.some((o) => o.changed && o.op.noOp !== true);
      if (!anyChanged) {
        const reasons = outcomes
          .map((o) => o.noOpReason)
          .filter((r): r is string => r !== undefined && r.length > 0);
        throw makeNoOpError(
          reasons.length > 0
            ? reasons.join("; ")
            : "All `what-if` operations resolved to no-op (POE2-NO-OP).",
          { ops: outcomes.map((o) => o.op) },
        );
      }
      return outcomes;
    },
    {
      apply: doApply,
      scope: specUsesTreeReplace(spec) ? "REPLACES_BUILD" : "ACTIVE_SETS",
      verifyRestore: options.verifyRestore ?? true,
      isolatedDerivedStats: options.isolatedDerivedStats ?? DERIVED_CACHE_STAT_KEYS,
    },
  );

  let undoDepth: number | undefined;
  let redoDepth: number | undefined;
  if (doApply && worker.slotHistory !== undefined) {
    worker.slotHistory.recordCommit(beforeCodeForHistory, worker.lastGoodCode);
    const depths = worker.slotHistory.getDepths();
    undoDepth = depths.undoDepth;
    redoDepth = depths.redoDepth;
  }

  const info = await fetchBuildInfoOrEmpty(worker);

  const ops = cowRes.detail.map((o) => o.op);
  const warnings: string[] = [];
  for (const op of ops) {
    if (op.connectivityWarning) warnings.push(op.connectivityWarning);
    if (op.degradedWarning) warnings.push(op.degradedWarning);
  }
  if (cowRes.restoreFallback !== undefined) {
    warnings.push(cowRes.restoreFallback);
  }
  const ehpAnomaly = detectEhpMonotonicityAnomaly(cowRes.beforeStats, cowRes.afterStats);
  if (ehpAnomaly.isAnomalous && ehpAnomaly.warning !== undefined) {
    warnings.push(ehpAnomaly.warning);
  }
  const wsRemovalNote = buildWeaponSetRemovalPointsNote(cowRes.diff);
  if (wsRemovalNote !== undefined) {
    warnings.push(wsRemovalNote);
  }
  if (equipOrderCheck?.warning !== undefined) {
    warnings.push(equipOrderCheck.warning);
  }
  const squireGuardrail = await detectWorkerSquireGuardrailWarning(worker, info);
  if (squireGuardrail !== undefined) warnings.push(squireGuardrail);

  const isHypothetical = specUsesCustomMods(spec);
  const full = options.full !== false;
  const slimmedDiff = slimWhatIfDiff(cowRes.diff, full);
  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      target,
      applied: cowRes.applied,
      mode: cowRes.mode,
      ops,
      delta: buildDeltaMap(cowRes.diff),
      before: cowRes.before,
      after: cowRes.after,
      diff: slimmedDiff.diff,
      verified: cowRes.verified,
      ...(slimmedDiff.truncated > 0 ? { truncatedCount: slimmedDiff.truncated } : {}),
      ...(!full ? { suggestedFields: WHAT_IF_SUGGESTED_FIELDS } : {}),
      ...(cowRes.restoreFallback !== undefined ? { restoreFallback: cowRes.restoreFallback } : {}),
      ...(isHypothetical ? { hypothetical: true, label: WHAT_IF_HYPOTHETICAL_LABEL } : {}),
      ...(undoDepth !== undefined ? { undoDepth } : {}),
      ...(redoDepth !== undefined ? { redoDepth } : {}),
      ...(equipOrderCheck !== undefined && !equipOrderCheck.originalOrderSafe
        ? { equipOrderCheck }
        : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    workerStampOptions(worker, info),
  );
}

export interface SlimWhatIfVariantResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly target: string;
  readonly applied: boolean;
  readonly mode: string;
  readonly ops: readonly WhatIfOpResult[];
  readonly delta: Readonly<Record<string, WhatIfMetricDelta>>;
  readonly after: HeadlineDigest;
  readonly verified: boolean;
  readonly truncatedCount?: number | undefined;
  readonly newWarnings?: readonly string[] | undefined;
  readonly resolvedWarnings?: readonly string[] | undefined;
  readonly restoreFallback?: string | undefined;
  readonly hypothetical?: boolean | undefined;
  readonly label?: string | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export async function runWhatIfVariants(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  variants: readonly (Readonly<Record<string, unknown>> | WhatIfMutationSpec)[],
  options: Omit<WhatIfExecutionOptions, "apply"> = {},
): Promise<{
  readonly ok: true;
  readonly game: "poe2";
  readonly variantCount: number;
  readonly hypothetical?: boolean | undefined;
  readonly label?: string | undefined;
  readonly truncatedCount?: number | undefined;
  readonly suggestedFields?: readonly string[] | undefined;
  readonly results: readonly (WhatIfExecutionResult | SlimWhatIfVariantResult)[];
}> {
  if (variants.length === 0) {
    throw makeNoOpError("Empty `variants` array passed to `what-if` (POE2-NO-OP).");
  }
  const full = options.full !== false;
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const fullResults: WhatIfExecutionResult[] = [];
  for (const v of variants) {
    fullResults.push(await runWhatIf(worker, v, { ...options, apply: false, full: true }));
  }
  const anyHypothetical = fullResults.some((r) => r.hypothetical === true);
  if (full) {
    return {
      ok: true,
      game: GAME_ID,
      variantCount: fullResults.length,
      ...(anyHypothetical ? { hypothetical: true, label: WHAT_IF_HYPOTHETICAL_LABEL } : {}),
      results: fullResults,
    };
  }
  let truncatedTotal = 0;
  const slimResults: SlimWhatIfVariantResult[] = fullResults.map((entry) => {
    const slimDiff = slimWhatIfDiff(entry.diff, false, DEFAULT_WHAT_IF_VARIANT_DELTAS_CAP);
    truncatedTotal += slimDiff.truncated;
    const compactDelta: Record<string, WhatIfMetricDelta> = {};
    for (const row of slimDiff.diff.deltas) {
      const m = entry.delta[row.stat];
      if (m !== undefined) {
        compactDelta[row.stat] = m;
      }
    }
    return {
      ok: entry.ok,
      game: entry.game,
      target: entry.target,
      applied: entry.applied,
      mode: entry.mode,
      ops: entry.ops,
      delta: compactDelta,
      after: entry.after,
      verified: entry.verified,
      ...(slimDiff.truncated > 0 ? { truncatedCount: slimDiff.truncated } : {}),
      ...(slimDiff.diff.newWarnings.length > 0 ? { newWarnings: slimDiff.diff.newWarnings } : {}),
      ...(slimDiff.diff.resolvedWarnings.length > 0
        ? { resolvedWarnings: slimDiff.diff.resolvedWarnings }
        : {}),
      ...(entry.restoreFallback !== undefined ? { restoreFallback: entry.restoreFallback } : {}),
      ...(entry.hypothetical !== undefined ? { hypothetical: entry.hypothetical } : {}),
      ...(entry.label !== undefined ? { label: entry.label } : {}),
      ...(entry.warnings !== undefined ? { warnings: entry.warnings } : {}),
    };
  });
  return {
    ok: true,
    game: GAME_ID,
    variantCount: fullResults.length,
    ...(anyHypothetical ? { hypothetical: true, label: WHAT_IF_HYPOTHETICAL_LABEL } : {}),
    ...(truncatedTotal > 0 ? { truncatedCount: truncatedTotal } : {}),
    suggestedFields: ["variantCount", "results.ops", "results.delta", "results.warnings"],
    results: slimResults,
  };
}

export async function whatIfEquip(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  spec: Pick<WhatIfMutationSpec, "slot" | "itemText" | "unequipSlot" | "weaponSwap" | "modEdits">,
  options: WhatIfExecutionOptions = {},
): Promise<WhatIfExecutionResult> {
  return runWhatIf(workerOrTransport, spec, options);
}

export async function whatIfTree(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  spec: Pick<
    WhatIfMutationSpec,
    | "treeNode"
    | "addNodes"
    | "removeNodes"
    | "treeAction"
    | "allocMode"
    | "anointPreview"
    | "attributeNode"
    | "attribute"
  >,
  options: WhatIfExecutionOptions = {},
): Promise<WhatIfExecutionResult> {
  return runWhatIf(workerOrTransport, spec, options);
}

export async function whatIfSkill(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  spec: Pick<
    WhatIfMutationSpec,
    | "gemGroup"
    | "gemIndex"
    | "gemLevel"
    | "gemQuality"
    | "gemEnabled"
    | "set1"
    | "set2"
    | "set3"
    | "mainSocketGroup"
    | "mainActiveSkill"
  >,
  options: WhatIfExecutionOptions = {},
): Promise<WhatIfExecutionResult> {
  return runWhatIf(workerOrTransport, spec, options);
}

export async function whatIfConfig(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  spec: Pick<
    WhatIfMutationSpec,
    "level" | "configKey" | "configValue" | "configVars" | "customMods" | "modEdits"
  >,
  options: WhatIfExecutionOptions = {},
): Promise<WhatIfExecutionResult> {
  return runWhatIf(workerOrTransport, spec, options);
}

export async function whatIfApply(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  rawSpec: Readonly<Record<string, unknown>> | WhatIfMutationSpec,
  options: WhatIfExecutionOptions = {},
): Promise<WhatIfExecutionResult> {
  return runWhatIf(workerOrTransport, rawSpec, { ...options, apply: options.apply ?? true });
}
