// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey, isRecord } from "@pob4agents/core";
/**
 * Pure structural parsers for CraftingDataCatalog JSON payloads.
 * Zero `any`, zero `as <Type>`, zero `node:*` imports.
 */

export interface RawModEntry {
  readonly mod_id: string | null;
  readonly name: string | null;
  readonly level: number | null;
  readonly gen_type_id: number | null;
  readonly families: readonly string[];
  readonly tags: readonly string[];
  readonly drop_chance: number | null;
  readonly boss_tag: string | null;
  readonly is_alloy: boolean;
  readonly removes_mod: boolean;
  readonly stat_text: string;
}

export interface RawClassPools {
  readonly normal: readonly RawModEntry[];
  readonly desecrated: readonly RawModEntry[];
  readonly essence: readonly RawModEntry[];
  readonly perfect_essence: readonly RawModEntry[];
  readonly liquid: readonly RawModEntry[];
}

export interface RawClassEntry {
  readonly has_measured_normal_weights: boolean;
  readonly pools: RawClassPools;
}

export interface RawModsViewData {
  readonly patch: string;
  readonly classes: Readonly<Record<string, RawClassEntry>>;
}

export interface ModWeightOverride {
  readonly weight: number;
  readonly confidence?: string;
  readonly note?: string;
}

export interface WeightsOverridesData {
  readonly patch: string;
  readonly defaults: {
    readonly desecrated_unomen_weight: number;
    readonly unmeasured_normal_pool_weight: number;
  };
  readonly removed_levers_in_patch: readonly string[];
  readonly dormant_poe1_currencies_blacklist: readonly string[];
  readonly mod_weight_overrides: Readonly<Record<string, ModWeightOverride>>;
}

export interface CraftL10nRawData {
  readonly version: string;
  readonly base_to_slug: Readonly<Record<string, string>>;
  readonly zh_to_base: Readonly<Record<string, string>>;
  readonly zh_stat_templates: Readonly<Record<string, string>>;
}

export interface CraftCnPatchRawData {
  readonly base_en_to_cn: Readonly<Record<string, string>>;
  readonly static_en_to_cn: Readonly<Record<string, string>>;
}

export interface CraftingDataCatalog {
  readonly modsView: RawModsViewData;
  readonly overrides: WeightsOverridesData;
  readonly enBases?: Readonly<Record<string, string>>;
  readonly l10n?: CraftL10nRawData;
  readonly cnPatch?: CraftCnPatchRawData;
}

export interface WorkloadCraftTarget {
  readonly id: string;
  readonly label?: string;
  readonly side: "prefix" | "suffix";
  readonly family: string;
  readonly matchingModIds: readonly string[];
}

export interface WorkloadSolveResult {
  readonly caseId: string;
  readonly slug: string;
  readonly ilvl: number;
  readonly targetsCount: number;
  readonly stateCount: number;
  readonly policyIters: number;
  readonly expectedEx: number;
  readonly p50Ex: number;
  readonly p80Ex: number;
  readonly p95Ex: number;
  readonly restartRate: number;
}

export interface WorkloadCraftCase {
  readonly caseId: string;
  readonly baseName?: string;
  readonly slug: string;
  readonly ilvl: number;
  readonly maxPrefixes: number;
  readonly maxSuffixes: number;
  readonly boneFamily: string | null;
  readonly baseCostEx: number;
  readonly targets: readonly WorkloadCraftTarget[];
  readonly golden?: WorkloadSolveResult;
}

export interface WorkloadCraftCasesDoc {
  readonly pricesEx: Readonly<Record<string, number>>;
  readonly categoryFallbackPricesEx: Readonly<Record<string, number>>;
  readonly cases: readonly WorkloadCraftCase[];
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) {
      out.push(item);
    }
  }
  return out;
}

function parseRawModList(value: unknown): RawModEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: RawModEntry[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    out.push({
      mod_id: asStringOrNull(item.mod_id),
      name: asStringOrNull(item.name),
      level: asNumberOrNull(item.level),
      gen_type_id: asNumberOrNull(item.gen_type_id),
      families: asStringArray(item.families),
      tags: asStringArray(item.tags),
      drop_chance: asNumberOrNull(item.drop_chance),
      boss_tag: asStringOrNull(item.boss_tag),
      is_alloy: item.is_alloy === true,
      removes_mod: item.removes_mod === true,
      stat_text: typeof item.stat_text === "string" ? item.stat_text : "",
    });
  }
  return out;
}

export function parseModsViewData(raw: unknown): RawModsViewData {
  if (!isRecord(raw) || !isRecord(raw.classes)) {
    throw new Error("Invalid modsview_weights JSON: expected object with 'classes' map.");
  }
  const patch = typeof raw.patch === "string" && raw.patch.length > 0 ? raw.patch : "unknown";
  const classes: Record<string, RawClassEntry> = {};
  for (const [slug, clsRaw] of Object.entries(raw.classes)) {
    if (!isRecord(clsRaw)) {
      continue;
    }
    const poolsRaw = isRecord(clsRaw.pools) ? clsRaw.pools : {};
    classes[slug] = {
      has_measured_normal_weights: clsRaw.has_measured_normal_weights === true,
      pools: {
        normal: parseRawModList(poolsRaw.normal),
        desecrated: parseRawModList(poolsRaw.desecrated),
        essence: parseRawModList(poolsRaw.essence),
        perfect_essence: parseRawModList(poolsRaw.perfect_essence),
        liquid: parseRawModList(poolsRaw.liquid),
      },
    };
  }
  return { patch, classes };
}

export function parseWeightsOverrides(raw: unknown): WeightsOverridesData {
  const obj = isRecord(raw) ? raw : {};
  const defaultsRaw = isRecord(obj.defaults) ? obj.defaults : {};
  const desecDefault = asNumberOrNull(defaultsRaw.desecrated_unomen_weight) ?? 2500;
  const unmeasuredDefault = asNumberOrNull(defaultsRaw.unmeasured_normal_pool_weight) ?? 1000;
  const overridesMap: Record<string, ModWeightOverride> = {};
  if (isRecord(obj.mod_weight_overrides)) {
    for (const [k, v] of Object.entries(obj.mod_weight_overrides)) {
      if (!isRecord(v)) {
        continue;
      }
      const w = asNumberOrNull(v.weight) ?? unmeasuredDefault;
      const entry: ModWeightOverride =
        typeof v.confidence === "string" && typeof v.note === "string"
          ? { weight: w, confidence: v.confidence, note: v.note }
          : typeof v.confidence === "string"
            ? { weight: w, confidence: v.confidence }
            : typeof v.note === "string"
              ? { weight: w, note: v.note }
              : { weight: w };
      overridesMap[k] = entry;
    }
  }
  return {
    patch: typeof obj.patch === "string" ? obj.patch : "1.0.0",
    defaults: {
      desecrated_unomen_weight: Math.trunc(desecDefault),
      unmeasured_normal_pool_weight: Math.trunc(unmeasuredDefault),
    },
    removed_levers_in_patch: asStringArray(obj.removed_levers_in_patch),
    dormant_poe1_currencies_blacklist: asStringArray(obj.dormant_poe1_currencies_blacklist),
    mod_weight_overrides: overridesMap,
  };
}

function parseStringRecord(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" && !isPrototypePollutionKey(k)) {
      out[k] = v;
    }
  }
  return out;
}

function parseNumberRecord(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) {
    return {};
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return out;
}

export function parseEnBasesData(raw: unknown): Readonly<Record<string, string>> {
  return parseStringRecord(raw);
}

export function parseCraftL10nData(raw: unknown): CraftL10nRawData {
  const obj = isRecord(raw) ? raw : {};
  return {
    version: typeof obj.version === "string" ? obj.version : "1.0.0",
    base_to_slug: parseStringRecord(obj.base_to_slug),
    zh_to_base: parseStringRecord(obj.zh_to_base),
    zh_stat_templates: parseStringRecord(obj.zh_stat_templates),
  };
}

export function parseCraftCnPatchData(raw: unknown): CraftCnPatchRawData {
  const obj = isRecord(raw) ? raw : {};
  return {
    base_en_to_cn: parseStringRecord(obj.base_en_to_cn),
    static_en_to_cn: parseStringRecord(obj.static_en_to_cn),
  };
}

export function parseCraftingDataCatalog(input: {
  readonly modsView: unknown;
  readonly overrides?: unknown;
  readonly enBases?: unknown;
  readonly l10n?: unknown;
  readonly cnPatch?: unknown;
}): CraftingDataCatalog {
  const modsView = parseModsViewData(input.modsView);
  const overrides = parseWeightsOverrides(input.overrides ?? {});
  const enBases = input.enBases !== undefined ? parseEnBasesData(input.enBases) : undefined;
  const l10n = input.l10n !== undefined ? parseCraftL10nData(input.l10n) : undefined;
  const cnPatch = input.cnPatch !== undefined ? parseCraftCnPatchData(input.cnPatch) : undefined;
  return {
    modsView,
    overrides,
    ...(enBases !== undefined ? { enBases } : {}),
    ...(l10n !== undefined ? { l10n } : {}),
    ...(cnPatch !== undefined ? { cnPatch } : {}),
  };
}

function parseGoldenResult(raw: unknown): WorkloadSolveResult | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  if (
    typeof raw.caseId !== "string" ||
    typeof raw.slug !== "string" ||
    typeof raw.ilvl !== "number" ||
    typeof raw.targetsCount !== "number" ||
    typeof raw.stateCount !== "number" ||
    typeof raw.policyIters !== "number" ||
    typeof raw.expectedEx !== "number" ||
    typeof raw.p50Ex !== "number" ||
    typeof raw.p80Ex !== "number" ||
    typeof raw.p95Ex !== "number" ||
    typeof raw.restartRate !== "number"
  ) {
    return undefined;
  }
  return {
    caseId: raw.caseId,
    slug: raw.slug,
    ilvl: Math.trunc(raw.ilvl),
    targetsCount: Math.trunc(raw.targetsCount),
    stateCount: Math.trunc(raw.stateCount),
    policyIters: Math.trunc(raw.policyIters),
    expectedEx: raw.expectedEx,
    p50Ex: raw.p50Ex,
    p80Ex: raw.p80Ex,
    p95Ex: raw.p95Ex,
    restartRate: raw.restartRate,
  };
}

export function parseWorkloadCraftCasesDoc(raw: unknown): WorkloadCraftCasesDoc {
  if (!isRecord(raw) || !Array.isArray(raw.cases)) {
    throw new Error("Invalid craft_cases.json: expected object with 'cases' array.");
  }
  const cases: WorkloadCraftCase[] = [];
  for (const item of raw.cases) {
    if (
      !isRecord(item) ||
      typeof item.caseId !== "string" ||
      typeof item.slug !== "string" ||
      typeof item.ilvl !== "number" ||
      typeof item.baseCostEx !== "number" ||
      !Array.isArray(item.targets)
    ) {
      continue;
    }
    const targets: WorkloadCraftTarget[] = [];
    for (const t of item.targets) {
      if (
        !isRecord(t) ||
        typeof t.id !== "string" ||
        (t.side !== "prefix" && t.side !== "suffix") ||
        typeof t.family !== "string"
      ) {
        continue;
      }
      const target: WorkloadCraftTarget =
        typeof t.label === "string"
          ? {
              id: t.id,
              label: t.label,
              side: t.side,
              family: t.family,
              matchingModIds: asStringArray(t.matchingModIds),
            }
          : {
              id: t.id,
              side: t.side,
              family: t.family,
              matchingModIds: asStringArray(t.matchingModIds),
            };
      targets.push(target);
    }
    const golden = parseGoldenResult(item.golden);
    const maxP = typeof item.maxPrefixes === "number" ? Math.trunc(item.maxPrefixes) : 3;
    const maxS = typeof item.maxSuffixes === "number" ? Math.trunc(item.maxSuffixes) : 3;
    const boneFamily = typeof item.boneFamily === "string" ? item.boneFamily : null;
    const baseName = typeof item.baseName === "string" ? item.baseName : undefined;
    const entry: WorkloadCraftCase = {
      caseId: item.caseId,
      slug: item.slug,
      ilvl: Math.trunc(item.ilvl),
      maxPrefixes: maxP,
      maxSuffixes: maxS,
      boneFamily,
      baseCostEx: item.baseCostEx,
      targets,
      ...(baseName !== undefined ? { baseName } : {}),
      ...(golden !== undefined ? { golden } : {}),
    };
    cases.push(entry);
  }
  return {
    pricesEx: parseNumberRecord(raw.pricesEx),
    categoryFallbackPricesEx: parseNumberRecord(raw.categoryFallbackPricesEx),
    cases,
  };
}
