// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import type {
  RedTextAffectedDimension,
  RedTextDirectionHint,
  RedTextModEntry,
  RedTextNativeConfigHint,
  RedTextParseFailure,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import {
  matchRedTextToNativeConfigHints,
  type NativeConfigOptionMeta,
  resolveEffectiveConfigCatalog,
} from "./config_options.js";
import {
  buildConfirmPrompts,
  describeImpactSummary,
  normalizeRedTextLine,
  RED_TEXT_CORE_CAP,
  RED_TEXT_GUARDRAIL_NOTICE,
} from "./red_text_rules.js";

export interface CoreCandidateRecord {
  readonly entry: RedTextModEntry;
  readonly corePriority: number;
}

const CANONICAL_DIMENSION_ORDER: readonly RedTextAffectedDimension[] = [
  "dps",
  "ehp",
  "sustain",
  "mechanics",
  "config_error",
];

function mergeAffectedDimensions(
  entries: readonly RedTextModEntry[],
): readonly RedTextAffectedDimension[] {
  const set = new Set<RedTextAffectedDimension>();
  for (const e of entries) {
    for (const d of e.affectedDimensions) {
      set.add(d);
    }
  }
  const ordered = CANONICAL_DIMENSION_ORDER.filter((d) => set.has(d));
  return ordered.length > 0 ? ordered : ["mechanics"];
}

function mergeDirectionHints(entries: readonly RedTextModEntry[]): RedTextDirectionHint {
  let hasUnder = false;
  let hasOver = false;
  let hasUncertain = false;
  for (const e of entries) {
    if (e.directionHint === "likely_understated") hasUnder = true;
    else if (e.directionHint === "likely_overstated") hasOver = true;
    else hasUncertain = true;
  }
  if (hasUncertain || (hasUnder && hasOver)) {
    return "uncertain";
  }
  if (hasUnder) return "likely_understated";
  if (hasOver) return "likely_overstated";
  return "uncertain";
}

function mergeNativeConfigHints(
  entries: readonly RedTextModEntry[],
): readonly RedTextNativeConfigHint[] | undefined {
  const byVar = new Map<string, RedTextNativeConfigHint>();
  for (const e of entries) {
    for (const hint of e.nativeConfigHints ?? []) {
      if (!byVar.has(hint.var)) {
        byVar.set(hint.var, hint);
      }
    }
  }
  if (byVar.size === 0) {
    return undefined;
  }
  return [...byVar.values()].sort((a, b) => a.var.localeCompare(b.var)).slice(0, 3);
}

function mergeParseFailure(entries: readonly RedTextModEntry[]): RedTextParseFailure | undefined {
  for (const e of entries) {
    if (e.parseFailure === "radius_inner_dropped") {
      return "radius_inner_dropped";
    }
  }
  return entries[0]?.parseFailure;
}

function mergeCoreGroup(
  first: CoreCandidateRecord,
  group: readonly CoreCandidateRecord[],
): CoreCandidateRecord {
  if (group.length <= 1) {
    return first;
  }

  const entries = group.map((g) => g.entry);
  const corePriority = Math.min(...group.map((g) => g.corePriority));

  const seenLineNorm = new Set<string>();
  const uniqueLines: string[] = [];
  for (const e of entries) {
    const rawLines = e.lines !== undefined && e.lines.length > 0 ? e.lines : [e.line];
    for (const ln of rawLines) {
      const trimmed = ln.trim();
      const norm = normalizeRedTextLine(trimmed);
      if (norm.length > 0 && !seenLineNorm.has(norm)) {
        seenLineNorm.add(norm);
        uniqueLines.push(trimmed);
      }
    }
  }
  uniqueLines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const seenFrag = new Set<string>();
  const uniqueFragments: string[] = [];
  for (const e of entries) {
    const frag = e.extraFragment?.trim();
    if (frag && frag.length > 0) {
      const norm = normalizeRedTextLine(frag);
      if (!seenFrag.has(norm)) {
        seenFrag.add(norm);
        uniqueFragments.push(frag);
      }
    }
  }
  uniqueFragments.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const affectedDimensions = mergeAffectedDimensions(entries);
  const directionHint = mergeDirectionHints(entries);
  const baseSummary = describeImpactSummary(
    first.entry.kind,
    first.entry.sourceKind,
    affectedDimensions,
    directionHint,
  );
  const impactSummary = `该来源共 ${uniqueLines.length} 条未解析词条已按来源聚合：${baseSummary}`;

  const sourceNameZh = entries.find((e) => e.sourceNameZh !== undefined)?.sourceNameZh;
  const distinctWs = new Set(entries.map((e) => e.weaponSet ?? null));
  const weaponSet = distinctWs.size === 1 ? (entries[0]?.weaponSet ?? null) : null;
  const parseFailure = mergeParseFailure(entries);
  const nativeConfigHints = mergeNativeConfigHints(entries);

  const merged: RedTextModEntry = {
    kind: first.entry.kind,
    tier: first.entry.tier,
    sourceKind: first.entry.sourceKind,
    ...(first.entry.slot !== undefined ? { slot: first.entry.slot } : {}),
    sourceName: first.entry.sourceName,
    ...(sourceNameZh !== undefined ? { sourceNameZh } : {}),
    ...(first.entry.weaponSet !== undefined ? { weaponSet } : {}),
    ...(first.entry.inWeaponSetActive !== undefined
      ? { inWeaponSetActive: first.entry.inWeaponSetActive }
      : {}),
    line: uniqueLines.join("; "),
    ...(uniqueLines.length > 1 ? { lines: uniqueLines } : {}),
    ...(parseFailure !== undefined ? { parseFailure } : {}),
    ...(uniqueFragments.length > 0 ? { extraFragment: uniqueFragments.join("; ") } : {}),
    affectedDimensions,
    directionHint,
    impactSummary,
    ...(nativeConfigHints !== undefined ? { nativeConfigHints } : {}),
  };

  return { entry: merged, corePriority };
}

/**
 * Aggregate multi-line `unparsed_red_text` core candidates from the same source
 * (`sourceKind + sourceName + slot`) into a single core candidate BEFORE `RED_TEXT_CORE_CAP`
 * (Top-3) filtering so one multi-line Ascendancy Notable or Unique Item cannot crowd out
 * other core mechanics.
 */
export function aggregateCoreCandidates(
  candidates: readonly CoreCandidateRecord[],
): CoreCandidateRecord[] {
  const grouped = new Map<string, CoreCandidateRecord[]>();
  const passthrough: CoreCandidateRecord[] = [];

  for (const cand of candidates) {
    const e = cand.entry;
    if (e.kind !== "unparsed_red_text") {
      passthrough.push(cand);
      continue;
    }
    const key = `${e.sourceKind}\0${e.sourceName.toLowerCase()}\0${(e.slot ?? "").toLowerCase()}`;
    const bucket = grouped.get(key);
    if (bucket !== undefined) {
      bucket.push(cand);
    } else {
      grouped.set(key, [cand]);
    }
  }

  const out: CoreCandidateRecord[] = [...passthrough];
  for (const bucket of grouped.values()) {
    const first = bucket[0];
    if (first === undefined) {
      continue;
    }
    if (bucket.length === 1) {
      out.push(first);
    } else {
      out.push(mergeCoreGroup(first, bucket));
    }
  }
  return out;
}

export function attachNativeConfigHints(
  entries: readonly RedTextModEntry[],
  catalog: readonly NativeConfigOptionMeta[],
  visibleByVar?: ReadonlyMap<string, boolean>,
): RedTextModEntry[] {
  if (catalog.length === 0) {
    return [...entries];
  }
  return entries.map((entry) => {
    const hints = matchRedTextToNativeConfigHints(entry, catalog, visibleByVar);
    if (hints.length === 0) {
      return entry;
    }
    return { ...entry, nativeConfigHints: hints };
  });
}

function compareEntries(a: RedTextModEntry, b: RedTextModEntry): number {
  const demotedDiff = (b.demotedFromCore ? 1 : 0) - (a.demotedFromCore ? 1 : 0);
  if (demotedDiff !== 0) {
    return demotedDiff;
  }
  return (
    a.sourceKind.localeCompare(b.sourceKind) ||
    a.sourceName.localeCompare(b.sourceName) ||
    a.line.localeCompare(b.line)
  );
}

export interface FinalizeRedTextInput {
  readonly totalRawCount: number;
  readonly qol: number;
  readonly comment: number;
  readonly zero: number;
  readonly duplicate: number;
  readonly comboConsumed: number;
  readonly coreCandidates: readonly CoreCandidateRecord[];
  readonly impactful: readonly RedTextModEntry[];
  readonly lowRelevance: readonly RedTextModEntry[];
}

export interface FinalizeRedTextOptions {
  readonly allRed?: boolean | undefined;
  readonly engineDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly configOptions?: readonly NativeConfigOptionMeta[] | undefined;
  readonly configSections?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly lang?: string | undefined;
}

export function finalizeRedTextAudit(
  input: FinalizeRedTextInput,
  options: FinalizeRedTextOptions = {},
): UnsupportedModsAudit {
  const aggregatedCore = aggregateCoreCandidates(input.coreCandidates);
  aggregatedCore.sort(
    (a, b) => a.corePriority - b.corePriority || compareEntries(a.entry, b.entry),
  );

  const rawCoreSuspects: RedTextModEntry[] = [];
  const rawImpactful: RedTextModEntry[] = [...input.impactful];
  for (let i = 0; i < aggregatedCore.length; i += 1) {
    const cand = aggregatedCore[i];
    if (!cand) {
      continue;
    }
    if (i < RED_TEXT_CORE_CAP) {
      rawCoreSuspects.push(cand.entry);
    } else {
      rawImpactful.push({ ...cand.entry, tier: "impactful", demotedFromCore: true });
    }
  }

  rawImpactful.sort(compareEntries);
  const rawLowRelevance = [...input.lowRelevance].sort(compareEntries);

  const { catalog, visibleByVar } = resolveEffectiveConfigCatalog(options);
  const coreSuspects = attachNativeConfigHints(rawCoreSuspects, catalog, visibleByVar);
  const impactful = attachNativeConfigHints(rawImpactful, catalog, visibleByVar);
  const lowRelevance = attachNativeConfigHints(rawLowRelevance, catalog, visibleByVar);

  const gateKey =
    coreSuspects.length > 0
      ? createHash("sha256")
          .update(
            coreSuspects
              .map(
                (e) =>
                  `${e.sourceKind}|${e.slot ?? ""}|${e.weaponSet ?? ""}|${e.sourceName}|${normalizeRedTextLine(e.line)}`,
              )
              .sort()
              .join("\n"),
          )
          .digest("hex")
          .slice(0, 12)
      : null;

  const gate = {
    required: coreSuspects.length > 0,
    coreCount: coreSuspects.length,
    gateKey,
  } as const;

  return {
    totalRawCount: input.totalRawCount,
    filteredLowNoiseCount:
      input.qol + input.comment + input.zero + input.duplicate + input.comboConsumed,
    filteredByRule: {
      qol: input.qol,
      comment: input.comment,
      zero: input.zero,
      duplicate: input.duplicate,
      comboConsumed: input.comboConsumed,
    },
    lowRelevanceCount: lowRelevance.length,
    coreSuspects,
    impactful,
    ...(options.allRed === true ? { lowRelevance } : {}),
    gate,
    confirmPrompts: buildConfirmPrompts(coreSuspects, options.lang),
    guardrailNotice: RED_TEXT_GUARDRAIL_NOTICE,
  };
}
