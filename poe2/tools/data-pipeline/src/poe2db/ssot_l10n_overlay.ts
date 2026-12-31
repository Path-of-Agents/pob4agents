// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE } from "@pob4agents/core";
import { sortRecordEntries } from "../assets/zh_pack_merge.js";
import { VERIFIED_CN_TW_BASE_OVERRIDES } from "../common/cn_base_overrides.js";
import { buildHanScriptSets, hasStrictTraditionalHan } from "../common/han_script.js";
import {
  type CraftL10nDoc,
  CraftL10nDocSchema,
  type EnBasesDoc,
  type RuneInstillCatalogDoc,
  RuneInstillCatalogDocSchema,
  type WegameCnStatPatchDoc,
  WegameCnStatPatchDocSchema,
} from "../common/schemas.js";
import { findInjectionHits } from "../cookbook/security.js";
import {
  buildMinimalCnBaseOverlay,
  loadTraditionalHanCharSet,
  mergeUniqueEnToCnSafe,
} from "../trade2/cn_patch_compact.js";
import {
  isValidPoe2dbZhName,
  normalizePoe2dbSlugKey,
  sanitizeDiagnosticText,
} from "./html_parser.js";
import {
  type Poe2ReferenceBundleDoc,
  Poe2ReferenceBundleDocSchema,
  type Poe2ReferenceEntryDoc,
} from "./l10n_overlay.js";

const BASE_CATEGORY_SLUG_MAP: Readonly<Record<string, string>> = {
  Shields_str: "Tower_Shields",
  Shields_str_dex: "Targes",
  Shields_str_int: "Crest_Shields",
};

const NON_CATEGORY_BASE_SLUGS: ReadonlySet<string> = new Set([
  "Transcendent_Limbs",
  "Prospero's_Coins",
]);

/** Maps an internal `poe2_en_bases` category slug to its `poe2db.tw/cn/<Slug>` index page, or `null` if individual pages are needed. */
export function resolvePoe2dbBaseCategorySlug(baseSlug: string): string | null {
  if (NON_CATEGORY_BASE_SLUGS.has(baseSlug)) {
    return null;
  }
  if (Object.hasOwn(BASE_CATEGORY_SLUG_MAP, baseSlug)) {
    return BASE_CATEGORY_SLUG_MAP[baseSlug] ?? null;
  }
  return baseSlug;
}

/** Converts an English entity name into a `poe2db.tw/{cn,tw}/<Slug>` single-page URL segment. */
export function toPoe2dbPageSlug(name: string): string {
  return name
    .trim()
    .replace(/[’']/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function assertCleanCnName(label: string, candidate: string): string {
  const clean = candidate.trim();
  const hits = findInjectionHits(clean);
  if (hits.length > 0) {
    throw new Error(
      `Refusing unsafe PoE2DB CN translation for '${sanitizeDiagnosticText(label, 64)}': tripped security guardrail (${hits.join(", ")}).`,
    );
  }
  return clean;
}

/** Finds English bases in `poe2_en_bases` that currently lack a clean Simplified Chinese name. */
export function findBasesMissingCn(
  enBases: EnBasesDoc,
  craft: CraftL10nDoc,
  patch: WegameCnStatPatchDoc,
  hanFoldMap: ReadonlyMap<string, string>,
): Array<{ readonly base: string; readonly slug: string }> {
  const scriptSets = buildHanScriptSets(hanFoldMap);
  const zhByEn = new Map<string, string[]>();
  for (const [zh, en] of Object.entries(craft.zh_to_base)) {
    const list = zhByEn.get(en);
    if (list === undefined) zhByEn.set(en, [zh]);
    else list.push(zh);
  }
  const missing: Array<{ readonly base: string; readonly slug: string }> = [];
  for (const base of Object.keys(enBases).sort()) {
    const slug = enBases[base];
    if (slug === undefined) continue;
    const patchCn =
      (patch.base_en_to_cn !== undefined && Object.hasOwn(patch.base_en_to_cn, base)
        ? patch.base_en_to_cn[base]
        : undefined) ??
      (patch.static_en_to_cn !== undefined && Object.hasOwn(patch.static_en_to_cn, base)
        ? patch.static_en_to_cn[base]
        : undefined);
    if (patchCn !== undefined && patchCn.trim().length > 0) {
      continue;
    }
    const zhs = zhByEn.get(base) ?? [];
    if (zhs.some((z) => z.trim().length > 0 && !hasStrictTraditionalHan(z, scriptSets))) {
      continue;
    }
    missing.push({ base, slug });
  }
  return missing;
}

export interface CraftAndPatchOverlayStats {
  readonly basesMissingBefore: number;
  readonly basesFilledCn: number;
  readonly basesMissingAfter: number;
  readonly uniquesAddedCn: number;
}

/**
 * Merges official `poe2db.tw/cn` base and unique names into `poe2_craft_l10n.json.gz`
 * (`zh_to_base`) and `wegame_cn_stat_patch.json.gz` (`base_en_to_cn`, `zh_to_unique`),
 * preserving all existing valid entries and maintaining collision safety.
 */
export function applyPoe2dbOverlayToCraftAndPatch(params: {
  readonly enBases: EnBasesDoc;
  readonly craft: CraftL10nDoc;
  readonly patch: WegameCnStatPatchDoc;
  readonly baseCnBySlugKey: ReadonlyMap<string, string>;
  readonly uniqueCnBySlugKey: ReadonlyMap<string, string>;
  readonly hanFoldMap: ReadonlyMap<string, string>;
  readonly absDataDir: string;
}): {
  readonly craft: CraftL10nDoc;
  readonly patch: WegameCnStatPatchDoc;
  readonly stats: CraftAndPatchOverlayStats;
} {
  const scriptSets = buildHanScriptSets(params.hanFoldMap);
  const missingBefore = findBasesMissingCn(
    params.enBases,
    params.craft,
    params.patch,
    params.hanFoldMap,
  );
  const nextZhToBase = new Map<string, string>(Object.entries(params.craft.zh_to_base));
  const alignedBases = new Map<string, string>(Object.entries(params.patch.base_en_to_cn ?? {}));
  let basesFilledCn = 0;

  const missingSet = new Set(missingBefore.map((m) => m.base));
  for (const { base } of missingBefore) {
    const cand = params.baseCnBySlugKey.get(normalizePoe2dbSlugKey(base));
    if (cand === undefined || !isValidPoe2dbZhName(cand)) continue;
    const cleanCn = assertCleanCnName(`base:${base}`, cand);
    if (hasStrictTraditionalHan(cleanCn, scriptSets)) continue;
    if (!nextZhToBase.has(cleanCn)) {
      nextZhToBase.set(cleanCn, base);
    }
    alignedBases.set(base, cleanCn);
    basesFilledCn += 1;
  }

  // Reconcile bases without an explicit CN patch entry when poe2db.tw/cn supplies a distinct
  // clean Simplified CN name (catches TW-only bases containing zero strict-Traditional Han chars).
  for (const base of Object.keys(params.enBases).sort()) {
    if (missingSet.has(base)) continue;
    const hasExplicitCn =
      (params.patch.base_en_to_cn !== undefined &&
        Object.hasOwn(params.patch.base_en_to_cn, base)) ||
      (params.patch.static_en_to_cn !== undefined &&
        Object.hasOwn(params.patch.static_en_to_cn, base));
    if (hasExplicitCn) continue;
    const cand = params.baseCnBySlugKey.get(normalizePoe2dbSlugKey(base));
    if (cand === undefined || !isValidPoe2dbZhName(cand)) continue;
    const cleanCn = assertCleanCnName(`base:${base}`, cand);
    if (hasStrictTraditionalHan(cleanCn, scriptSets)) continue;
    if (!nextZhToBase.has(cleanCn)) {
      nextZhToBase.set(cleanCn, base);
      alignedBases.set(base, cleanCn);
      basesFilledCn += 1;
    }
  }

  // Preserve verified CN/TW base overrides whose TW name lacks strict-Traditional Han chars.
  for (const entry of VERIFIED_CN_TW_BASE_OVERRIDES) {
    if (!Object.hasOwn(params.enBases, entry.canonicalEn)) continue;
    if (!nextZhToBase.has(entry.tw)) {
      nextZhToBase.set(entry.tw, entry.canonicalEn);
    }
    if (!nextZhToBase.has(entry.cn)) {
      nextZhToBase.set(entry.cn, entry.canonicalEn);
      basesFilledCn += 1;
    }
    if (!alignedBases.has(entry.canonicalEn)) {
      alignedBases.set(entry.canonicalEn, entry.cn);
    }
  }

  const sortedZhToBase = sortRecordEntries(nextZhToBase);

  // Fill CN unique names for any unique present in zh_to_unique that currently only has TW keys.
  const enToZhUniques = new Map<string, string[]>();
  for (const [zh, en] of Object.entries(params.patch.zh_to_unique)) {
    const list = enToZhUniques.get(en);
    if (list === undefined) enToZhUniques.set(en, [zh]);
    else list.push(zh);
  }
  const uniqueEnToCn = new Map<string, string>();
  for (const [en, zhs] of enToZhUniques) {
    if (zhs.some((z) => !hasStrictTraditionalHan(z, scriptSets))) continue;
    const cand = params.uniqueCnBySlugKey.get(normalizePoe2dbSlugKey(en));
    if (cand === undefined || !isValidPoe2dbZhName(cand)) continue;
    const cleanCn = assertCleanCnName(`unique:${en}`, cand);
    if (hasStrictTraditionalHan(cleanCn, scriptSets)) continue;
    // Never overwrite an existing CN unique mapping owned by a different English unique
    // (e.g. `阿兹里的蔑视` -> `Atziri's Contempt` vs TW `阿茲里的蔑視` -> `Atziri's Disdain`).
    if (
      Object.hasOwn(params.patch.zh_to_unique, cleanCn) &&
      params.patch.zh_to_unique[cleanCn] !== en
    ) {
      continue;
    }
    uniqueEnToCn.set(en, cleanCn);
  }
  const { zhToUnique, addedCount: uniquesAddedCn } = mergeUniqueEnToCnSafe(
    params.patch.zh_to_unique,
    uniqueEnToCn,
  );
  const sortedZhToUnique = sortRecordEntries(zhToUnique);

  const staticEnToCn = new Map<string, string>(Object.entries(params.patch.static_en_to_cn ?? {}));
  const minimalBaseOverlay = buildMinimalCnBaseOverlay(
    alignedBases,
    new Set<string>(),
    staticEnToCn,
    sortedZhToBase,
    loadTraditionalHanCharSet(params.absDataDir),
    zhToUnique,
  );
  const sortedBaseEnToCn = sortRecordEntries(minimalBaseOverlay);

  const nextCraft = CraftL10nDocSchema.parse({
    ...params.craft,
    zh_to_base: sortedZhToBase,
  });
  const { base_en_to_cn: _staleBaseEnToCn, ...patchWithoutBaseOverlay } = params.patch;
  const nextPatch = WegameCnStatPatchDocSchema.parse({
    ...patchWithoutBaseOverlay,
    zh_to_unique: sortedZhToUnique,
    ...(Object.keys(sortedBaseEnToCn).length > 0 ? { base_en_to_cn: sortedBaseEnToCn } : {}),
  });

  const missingAfter = findBasesMissingCn(
    params.enBases,
    nextCraft,
    nextPatch,
    params.hanFoldMap,
  ).length;

  return {
    craft: nextCraft,
    patch: nextPatch,
    stats: {
      basesMissingBefore: missingBefore.length,
      basesFilledCn,
      basesMissingAfter: missingAfter,
      uniquesAddedCn,
    },
  };
}

export interface InstillOverlayStats {
  readonly instillsMissingBefore: number;
  readonly instillsFilledCn: number;
  readonly instillsMissingAfter: number;
}

/** Fills empty `zh_cn` entries in `rune_instill_catalog.json.gz` from `poe2db.tw/cn`. */
export function applyPoe2dbOverlayToInstillCatalog(
  catalog: RuneInstillCatalogDoc,
  instillCnBySlugKey: ReadonlyMap<string, string>,
  hanFoldMap: ReadonlyMap<string, string>,
): { readonly catalog: RuneInstillCatalogDoc; readonly stats: InstillOverlayStats } {
  const scriptSets = buildHanScriptSets(hanFoldMap);
  let instillsMissingBefore = 0;
  let instillsFilledCn = 0;
  let instillsMissingAfter = 0;

  const nextInstills = catalog.instills.map((ins) => {
    if (ins.zh_cn.trim().length > 0 && !hasStrictTraditionalHan(ins.zh_cn, scriptSets)) {
      return ins;
    }
    instillsMissingBefore += 1;
    const cand = instillCnBySlugKey.get(normalizePoe2dbSlugKey(ins.name));
    if (cand !== undefined && isValidPoe2dbZhName(cand)) {
      const cleanCn = assertCleanCnName(`instill:${ins.name}`, cand);
      if (!hasStrictTraditionalHan(cleanCn, scriptSets)) {
        instillsFilledCn += 1;
        return { ...ins, zh_cn: cleanCn };
      }
    }
    instillsMissingAfter += 1;
    return ins;
  });

  const nextCatalog = RuneInstillCatalogDocSchema.parse({
    ...catalog,
    instills: nextInstills,
  });
  return {
    catalog: nextCatalog,
    stats: { instillsMissingBefore, instillsFilledCn, instillsMissingAfter },
  };
}

interface TreeSpecialNode {
  readonly kind: "ascendancy" | "keystone";
  readonly name: string;
  readonly group?: string | undefined;
  readonly stats: readonly string[];
  readonly isMultipleChoice: boolean;
}

const LUA_STAT_ENTRY_RE = /\[\d+\]="((?:[^"\\]|\\.)*)"/g;

function extractLuaNodeStats(line: string): string[] {
  const statsIdx = line.indexOf("stats={");
  if (statsIdx === -1) return [];
  const closeIdx = line.indexOf("}", statsIdx + 7);
  if (closeIdx === -1) return [];
  const block = line.slice(statsIdx + 7, closeIdx);
  const out: string[] = [];
  LUA_STAT_ENTRY_RE.lastIndex = 0;
  let match = LUA_STAT_ENTRY_RE.exec(block);
  while (match !== null) {
    const raw = match[1];
    if (raw !== undefined) {
      out.push(raw.replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim());
    }
    match = LUA_STAT_ENTRY_RE.exec(block);
  }
  return out;
}

function parseTreeSpecialNodes(treeLuaText: string): TreeSpecialNode[] {
  const nodesIdx = treeLuaText.indexOf("\nnodes={");
  if (nodesIdx === -1) return [];
  const afterNodes = treeLuaText.slice(nodesIdx + 8);
  const endIdx = afterNodes.indexOf("\n},");
  const lines = (endIdx >= 0 ? afterNodes.slice(0, endIdx) : afterNodes).split("\n");

  const seen = new Set<string>();
  const out: TreeSpecialNode[] = [];
  for (const line of lines) {
    if (!/^\[\d+\]=\{/.test(line)) continue;
    if (/\bisAscendancyStart=true\b/.test(line) || /\bisOnlyImage=true\b/.test(line)) continue;
    const nameMatch = /\bname="([^"]+)"/.exec(line);
    const name = nameMatch?.[1]?.trim();
    if (name === undefined || name.length === 0 || name.startsWith("[")) continue;
    const ascMatch = /\bascendancyName="([^"]+)"/.exec(line);
    const isKeystone = /\bisKeystone=true\b/.test(line);
    const isNotable = /\bisNotable=true\b/.test(line);
    const isMultipleChoice = /\bisMultipleChoice=true\b/.test(line);
    if (ascMatch?.[1] !== undefined && isNotable) {
      const key = `ascendancy::${name.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          kind: "ascendancy",
          name,
          group: ascMatch[1],
          stats: extractLuaNodeStats(line),
          isMultipleChoice,
        });
      }
    } else if (ascMatch === null && isKeystone) {
      const key = `keystone::${name.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          kind: "keystone",
          name,
          stats: extractLuaNodeStats(line),
          isMultipleChoice,
        });
      }
    }
  }
  return out;
}

const ENTWINED_REALITIES_SLUG = "asc_entwined_realities";
const VERY_LARGE_RADIUS_TAG = `(${POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE})`;

function normalizeTreeReferenceSummary(node: TreeSpecialNode, summary: string): string {
  if (
    node.kind === "ascendancy" &&
    node.name.toLowerCase() === "entwined realities" &&
    summary.includes("Very Large Radius") &&
    !summary.includes(VERY_LARGE_RADIUS_TAG)
  ) {
    return summary.replace("Very Large Radius", `Very Large Radius ${VERY_LARGE_RADIUS_TAG}`);
  }
  return summary;
}

function buildHygieneSafeNodeSummary(node: TreeSpecialNode): string {
  const joined = node.stats
    .join("; ")
    .replace(/:\s*;\s*/g, ": ")
    .replace(/\s+/g, " ")
    .trim();
  if (joined.length >= 12 && !joined.endsWith(":")) {
    return normalizeTreeReferenceSummary(node, joined);
  }
  if (node.kind === "ascendancy") {
    const groupLabel = node.group ?? "Ascendancy";
    return node.isMultipleChoice
      ? `${groupLabel} multiple-choice ascendancy notable passive.`
      : `${groupLabel} ascendancy notable passive.`;
  }
  return `${node.name} passive skill tree keystone.`;
}

/**
 * Appends any 1.0 `tree_1_0.lua.gz` ascendancy notables or keystones absent from
 * `poe2db_reference.json.gz` whenever `poe2db.tw/cn` supplies a verified CN `nameZh`,
 * and refreshes stale 1.0.0 `Medium Radius` wording on `asc_entwined_realities` from `tree_1_0.lua.gz`.
 */
export function appendMissingTreeNodesToReferenceBundle(
  bundle: Poe2ReferenceBundleDoc,
  absDataDir: string,
  ascendancyCn: ReadonlyMap<string, string>,
  keystoneCn: ReadonlyMap<string, string>,
  hanFoldMap: ReadonlyMap<string, string>,
): { readonly bundle: Poe2ReferenceBundleDoc; readonly addedCount: number } {
  const treePath = path.join(absDataDir, "tree_1_0.lua.gz");
  if (!fs.existsSync(treePath) || !fs.statSync(treePath).isFile()) {
    return { bundle, addedCount: 0 };
  }
  const treeLuaText = gunzipSync(fs.readFileSync(treePath)).toString("utf8");
  const scriptSets = buildHanScriptSets(hanFoldMap);
  const parsedNodes = parseTreeSpecialNodes(treeLuaText);

  const entwinedTreeNode = parsedNodes.find(
    (n) => n.kind === "ascendancy" && n.name.toLowerCase() === "entwined realities",
  );
  let refreshedStale = false;
  const baseEntries: Poe2ReferenceEntryDoc[] = bundle.entries.map((entry) => {
    if (
      entry.slug === ENTWINED_REALITIES_SLUG &&
      entry.source === "pob2_tree_1_0" &&
      entry.summary.includes("Medium Radius") &&
      entwinedTreeNode !== undefined
    ) {
      const nextSummary = buildHygieneSafeNodeSummary(entwinedTreeNode);
      if (nextSummary.includes("Very Large Radius")) {
        refreshedStale = true;
        return { ...entry, summary: nextSummary };
      }
    }
    return entry;
  });

  const existingSlugs = new Set(baseEntries.map((e) => e.slug.toLowerCase()));
  const existingNamesByKind = new Set(baseEntries.map((e) => `${e.kind}::${e.name.toLowerCase()}`));

  const additions: Poe2ReferenceEntryDoc[] = [];
  for (const node of parsedNodes) {
    const kindKey = `${node.kind}::${node.name.toLowerCase()}`;
    if (existingNamesByKind.has(kindKey)) continue;
    const slugKey = normalizePoe2dbSlugKey(node.name);
    const prefix = node.kind === "ascendancy" ? "asc_" : "ks_";
    const slug = `${prefix}${slugKey}`;
    if (existingSlugs.has(slug.toLowerCase())) continue;

    const cand = node.kind === "ascendancy" ? ascendancyCn.get(slugKey) : keystoneCn.get(slugKey);
    if (cand === undefined || !isValidPoe2dbZhName(cand)) continue;
    const cleanZh = assertCleanCnName(`${node.kind}:${node.name}`, cand);
    if (hasStrictTraditionalHan(cleanZh, scriptSets)) continue;

    existingSlugs.add(slug.toLowerCase());
    existingNamesByKind.add(kindKey);
    additions.push({
      kind: node.kind,
      slug,
      name: node.name,
      nameZh: cleanZh,
      ...(node.group !== undefined ? { group: node.group } : {}),
      summary: buildHygieneSafeNodeSummary(node),
      source: "pob2_tree_1_0",
    });
  }

  if (additions.length === 0 && !refreshedStale) {
    return { bundle, addedCount: 0 };
  }
  additions.sort((a, b) => a.slug.localeCompare(b.slug));
  const nextBundle = Poe2ReferenceBundleDocSchema.parse({
    schemaVersion: bundle.schemaVersion,
    patch: bundle.patch,
    entries: [...baseEntries, ...additions],
  });
  return { bundle: nextBundle, addedCount: additions.length };
}
