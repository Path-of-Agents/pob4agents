// SPDX-License-Identifier: GPL-3.0-only
import { GAME_ID, isRecord, ownValue } from "@pob4agents/core";
import { normalizeResponseLimit, sanitizeToolPayload } from "../security.js";
import { truncateUtf8Plain, utf8JsonBytes } from "../tool_result.js";
import { projectInspectForMcp } from "./inspect_projection.js";

export interface OmittedInspectViewEntry {
  readonly view: string;
  readonly reason: string;
}

const PROTECTED_SCALAR_KEYS: ReadonlySet<string> = new Set(["ok", "game", "build_id", "view"]);

function sanitizeRecordForBudget(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const sanitized = sanitizeToolPayload(raw);
  return isRecord(sanitized) ? { ...sanitized } : {};
}

function truncateJsonFieldToFit(
  obj: Record<string, unknown>,
  field: string,
  limit: number,
  flagField: string,
): boolean {
  const val = ownValue(obj, field);
  if (typeof val !== "string" || val.length === 0) {
    return false;
  }
  const baseOverhead = utf8JsonBytes({ ...obj, [field]: "", [flagField]: true });
  const maxStrJsonBytes = Math.max(2, limit - baseOverhead + 2);
  const chars = Array.from(val);
  const suffix = "...";
  if (maxStrJsonBytes < utf8JsonBytes(suffix)) {
    obj[field] = "";
    obj[flagField] = true;
    return true;
  }
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const cand = `${chars.slice(0, mid).join("")}${suffix}`;
    if (utf8JsonBytes(cand) <= maxStrJsonBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  obj[field] = `${chars.slice(0, lo).join("")}${suffix}`;
  obj[flagField] = true;
  return true;
}

function compactHighlightList(raw: unknown, maxStatLines: number, maxStatBytes: number): unknown[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.map((entry) => {
    if (!isRecord(entry)) {
      return entry;
    }
    const copy: Record<string, unknown> = { ...entry };
    if (Array.isArray(copy.stats)) {
      const strs = copy.stats.filter((s): s is string => typeof s === "string");
      copy.stats = strs.slice(0, maxStatLines).map((line) => truncateUtf8Plain(line, maxStatBytes));
    }
    return copy;
  });
}

function trimArrayFieldToFit(
  candidate: Record<string, unknown>,
  field: string,
  omittedField: string,
  limit: number,
  minKeep = 0,
): boolean {
  const raw = ownValue(candidate, field);
  if (!Array.isArray(raw) || raw.length <= minKeep) {
    return utf8JsonBytes(candidate) <= limit;
  }
  const rawPrev = ownValue(candidate, omittedField);
  const prevOmitted =
    typeof rawPrev === "number" && Number.isInteger(rawPrev) && rawPrev > 0 ? rawPrev : 0;
  const totalBeforeAllPasses = prevOmitted + raw.length;
  const arr = [...raw];
  while (arr.length > minKeep && utf8JsonBytes(candidate) > limit) {
    arr.pop();
    candidate[field] = arr;
    candidate[omittedField] = totalBeforeAllPasses - arr.length;
  }
  return utf8JsonBytes(candidate) <= limit;
}

function boundTreeRemainder(candidate: Record<string, unknown>, limit: number): void {
  if (Array.isArray(candidate.specs) && candidate.specs.length > 0) {
    if (trimArrayFieldToFit(candidate, "specs", "specsOmitted", limit, 1)) return;
  }
  if (Array.isArray(candidate.ascendancyNotables)) {
    candidate.ascendancyNotables = compactHighlightList(candidate.ascendancyNotables, 2, 120);
    if (utf8JsonBytes(candidate) <= limit) return;
  }
  if (Array.isArray(candidate.keystones)) {
    candidate.keystones = compactHighlightList(candidate.keystones, 2, 120);
    if (utf8JsonBytes(candidate) <= limit) return;
  }
  if (trimArrayFieldToFit(candidate, "keystones", "keystonesOmitted", limit, 0)) return;
  if (trimArrayFieldToFit(candidate, "ascendancyNotables", "ascendancyNotablesOmitted", limit, 0)) {
    return;
  }
  trimArrayFieldToFit(candidate, "specs", "specsOmitted", limit, 0);
}

function boundSkillsRemainder(candidate: Record<string, unknown>, limit: number): void {
  if (Array.isArray(candidate.activeSkillDetails)) {
    candidate.activeSkillDetails = candidate.activeSkillDetails.map((entry) => {
      if (!isRecord(entry)) return entry;
      const copy: Record<string, unknown> = { ...entry };
      delete copy.externalQualitySources;
      delete copy.availableStatSets;
      return copy;
    });
    if (utf8JsonBytes(candidate) <= limit) return;
  }
  if (trimArrayFieldToFit(candidate, "activeSkillDetails", "activeSkillDetailsOmitted", limit, 1)) {
    return;
  }
  if (trimArrayFieldToFit(candidate, "groups", "groupsOmitted", limit, 1)) return;
  if (trimArrayFieldToFit(candidate, "skillSets", "skillSetsOmitted", limit, 0)) return;
  if (trimArrayFieldToFit(candidate, "activeSkillDetails", "activeSkillDetailsOmitted", limit, 0)) {
    return;
  }
  trimArrayFieldToFit(candidate, "groups", "groupsOmitted", limit, 0);
}

function boundItemsRemainder(candidate: Record<string, unknown>, limit: number): void {
  if (Object.hasOwn(candidate, "squire")) {
    delete candidate.squire;
    candidate.squireOmitted = true;
    if (utf8JsonBytes(candidate) <= limit) return;
  }
  if (trimArrayFieldToFit(candidate, "slots", "slotsOmitted", limit, 0)) return;
  if (trimArrayFieldToFit(candidate, "itemSets", "itemSetsOmitted", limit, 1)) return;
  if (trimArrayFieldToFit(candidate, "items", "itemsOmitted", limit, 0)) return;
  trimArrayFieldToFit(candidate, "itemSets", "itemSetsOmitted", limit, 0);
}

function boundGenericViewRemainder(
  view: string,
  candidate: Record<string, unknown>,
  limit: number,
): void {
  if (view === "notes") {
    if (typeof candidate.preview === "string" && candidate.preview.length > 0) {
      candidate.preview = truncateUtf8Plain(candidate.preview, 200);
      if (utf8JsonBytes(candidate) <= limit) return;
    }
    truncateJsonFieldToFit(candidate, "text", limit, "notesTruncated");
    if (utf8JsonBytes(candidate) <= limit) return;
    delete candidate.preview;
    truncateJsonFieldToFit(candidate, "text", limit, "notesTruncated");
    return;
  }
  if (view === "config") {
    if (Object.hasOwn(candidate, "raw")) {
      delete candidate.raw;
      candidate.rawOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return;
    }
    if (typeof candidate.customMods === "string" && candidate.customMods.length > 0) {
      truncateJsonFieldToFit(candidate, "customMods", limit, "customModsTruncated");
      if (utf8JsonBytes(candidate) <= limit) return;
    }
    if (Object.hasOwn(candidate, "inputs")) {
      delete candidate.inputs;
      candidate.inputsOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return;
    }
    if (Object.hasOwn(candidate, "vars")) {
      delete candidate.vars;
      candidate.varsOmitted = true;
      if (utf8JsonBytes(candidate) <= limit) return;
    }
    return;
  }
  if (view === "sets") {
    for (const [field, omitted] of [
      ["configSets", "configSetsOmitted"],
      ["specs", "specsOmitted"],
      ["skillSets", "skillSetsOmitted"],
      ["itemSets", "itemSetsOmitted"],
    ] as const) {
      if (trimArrayFieldToFit(candidate, field, omitted, limit, 1)) return;
    }
    return;
  }
  for (const [field, omitted] of [
    ["candidates", "candidatesOmitted"],
    ["affixes", "affixesOmitted"],
    ["warnings", "warningsOmitted"],
  ] as const) {
    if (trimArrayFieldToFit(candidate, field, omitted, limit, 0)) return;
  }

  boundOversizedStringFields(candidate, limit);
}

function boundOversizedStringFields(candidate: Record<string, unknown>, limit: number): void {
  if (utf8JsonBytes(candidate) <= limit) {
    return;
  }
  const longTopKeys = Object.entries(candidate)
    .filter(
      (entry): entry is [string, string] =>
        !PROTECTED_SCALAR_KEYS.has(entry[0]) &&
        typeof entry[1] === "string" &&
        Buffer.byteLength(entry[1], "utf8") > 64,
    )
    .sort((a, b) => Buffer.byteLength(b[1], "utf8") - Buffer.byteLength(a[1], "utf8"));

  if (longTopKeys.length > 1) {
    const fairCap = Math.max(64, Math.floor(limit / (longTopKeys.length + 1)));
    for (const [key, val] of longTopKeys) {
      if (Buffer.byteLength(val, "utf8") > fairCap) {
        candidate[key] = truncateUtf8Plain(val, fairCap);
        candidate.fieldsTruncated = true;
      }
    }
    if (utf8JsonBytes(candidate) <= limit) {
      return;
    }
  }

  for (const [key] of longTopKeys) {
    truncateJsonFieldToFit(candidate, key, limit, "fieldsTruncated");
    if (utf8JsonBytes(candidate) <= limit) {
      return;
    }
  }

  // Also cap 1-level nested oversized string values (e.g. synthetic oversized summary sub-objects).
  for (const [key, val] of Object.entries(candidate)) {
    if (PROTECTED_SCALAR_KEYS.has(key) || !isRecord(val)) {
      continue;
    }
    let changed = false;
    const copy: Record<string, unknown> = { ...val };
    for (const [subKey, subVal] of Object.entries(copy)) {
      if (typeof subVal === "string" && Buffer.byteLength(subVal, "utf8") > 128) {
        copy[subKey] = truncateUtf8Plain(subVal, 128);
        changed = true;
      }
    }
    if (changed) {
      candidate[key] = copy;
      candidate.fieldsTruncated = true;
      if (utf8JsonBytes(candidate) <= limit) {
        return;
      }
    }
  }
}

function boundPreSanitizedInspectView(
  view: string,
  sanitizedPayload: Record<string, unknown>,
  limit: number,
): Record<string, unknown> {
  const projected = projectInspectForMcp(view, sanitizedPayload, limit);
  if (utf8JsonBytes(projected) <= limit) {
    return projected;
  }
  const candidate: Record<string, unknown> = { ...projected };
  if (view === "tree") {
    boundTreeRemainder(candidate, limit);
  } else if (view === "skills") {
    boundSkillsRemainder(candidate, limit);
  } else if (view === "items") {
    boundItemsRemainder(candidate, limit);
  } else {
    boundGenericViewRemainder(view, candidate, limit);
  }
  return candidate;
}

/**
 * Bound any single `poe2_inspect_build` view (including `notes`, `tree`, `skills`, `items`,
 * `config`, `sets`, `uniques`, `item_ablate`, `summary`) cleanly under `maxBytes`.
 * Pre-sanitizes the payload idempotently before measuring so path/secret redaction expansion
 * (short drive path -> `<redacted-path>`) can never overflow `formatToolSuccess` later.
 */
export function boundSingleInspectView(
  view: string,
  payload: Record<string, unknown>,
  maxBytes: number,
): Record<string, unknown> {
  const limit = normalizeResponseLimit(maxBytes);
  return boundPreSanitizedInspectView(view, sanitizeRecordForBudget(payload), limit);
}

/**
 * Assemble a multi-view `poe2_inspect_build(views[])` payload strictly within `singleBudget`.
 * Pre-sanitizes all views once so byte measurements match final `formatToolSuccess` output,
 * progressively bounds every requested view, then deterministically omits the largest remaining
 * view(s) into `viewsOmitted` so fitting sibling views stay intact in `results`.
 */
export function projectMultiViewInspectForMcp<TView extends string>(
  buildId: string,
  views: readonly TView[],
  rawByView: ReadonlyMap<TView, Readonly<Record<string, unknown>>>,
  singleBudget: number,
): Record<string, unknown> {
  const limit = normalizeResponseLimit(singleBudget);
  const sanitizedByView = new Map<TView, Record<string, unknown>>();
  for (const v of views) {
    sanitizedByView.set(v, sanitizeRecordForBudget(rawByView.get(v) ?? {}));
  }
  const perViewBudget = Math.max(256, Math.floor((limit - 256) / Math.max(1, views.length)));
  const projectedEntries = new Map<TView, Record<string, unknown>>();
  for (const v of views) {
    const sanitized = sanitizedByView.get(v) ?? {};
    projectedEntries.set(v, boundPreSanitizedInspectView(v, { ...sanitized }, perViewBudget));
  }

  const omittedViews: OmittedInspectViewEntry[] = [];
  const assemble = (): Record<string, unknown> => ({
    ok: true,
    game: GAME_ID,
    build_id: buildId,
    views: [...views],
    results: Object.fromEntries(projectedEntries),
    ...(omittedViews.length > 0 ? { viewsOmitted: [...omittedViews] } : {}),
  });

  let combined = assemble();
  const maxShrinkPasses = Math.max(6, views.length * 4);
  for (let pass = 0; pass < maxShrinkPasses && utf8JsonBytes(combined) > limit; pass += 1) {
    const excess = utf8JsonBytes(combined) - limit;
    let largestView: TView | undefined;
    let largestBytes = 0;
    for (const v of views) {
      const entry = projectedEntries.get(v);
      if (entry === undefined) continue;
      const sz = utf8JsonBytes(entry);
      if (sz > largestBytes) {
        largestBytes = sz;
        largestView = v;
      }
    }
    if (largestView === undefined || largestBytes <= 220) {
      break;
    }
    const nextCap = Math.max(
      180,
      Math.min(largestBytes - excess - 64, Math.floor(largestBytes * 0.75)),
    );
    if (nextCap >= largestBytes) {
      break;
    }
    const sanitized = sanitizedByView.get(largestView) ?? {};
    const shrunk = boundPreSanitizedInspectView(largestView, { ...sanitized }, nextCap);
    const shrunkBytes = utf8JsonBytes(shrunk);
    projectedEntries.set(largestView, shrunk);
    combined = assemble();
    if (shrunkBytes >= largestBytes) {
      break;
    }
  }

  // Deterministic final budget guard: omit largest remaining views (preferring to retain earlier
  // views on ties) until the combined payload strictly fits `singleBudget`.
  while (utf8JsonBytes(combined) > limit && projectedEntries.size > 0) {
    let dropView: TView | undefined;
    let dropBytes = -1;
    for (const v of views) {
      const entry = projectedEntries.get(v);
      if (entry === undefined) continue;
      const sz = utf8JsonBytes(entry);
      if (sz >= dropBytes) {
        dropBytes = sz;
        dropView = v;
      }
    }
    if (dropView === undefined) {
      break;
    }
    projectedEntries.delete(dropView);
    omittedViews.push({
      view: dropView,
      reason: "exceeded_shared_budget",
    });
    combined = assemble();
  }

  if (utf8JsonBytes(combined) > limit && omittedViews.length > 0) {
    for (let i = 0; i < omittedViews.length; i += 1) {
      const entry = omittedViews[i];
      if (entry !== undefined) {
        omittedViews[i] = { view: entry.view, reason: "budget" };
      }
    }
    combined = assemble();
  }

  return combined;
}
