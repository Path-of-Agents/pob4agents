// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import { echoArg, normalizeLookupKey } from "@pob4agents/core";
import {
  POE2_GROUND_PACK_POE2DB_URL_RE,
  Poe2GroundReferencePackSchema,
} from "@pob4agents/core/ground_reference_pack_schema";
import { z } from "zod";
import type { WegameRunesGemsDoc } from "../common/schemas.js";
import { findInjectionHits } from "../common/text_security.js";
import {
  type GroundSkillFacts,
  type GroundUniqueFacts,
  summarizeGroundSkill,
  summarizeGroundUnique,
} from "./ground_pack_engine.js";
import type { Poe2ReferenceBundleDoc } from "./l10n_overlay.js";

const Patch = z.string().regex(/^\d+\.\d+(?:\.\d+)?$/);
const CuratedFactSchema = z
  .object({
    entityId: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(1000),
    sourcePatch: Patch,
    sourceUrl: z.string().max(400).regex(POE2_GROUND_PACK_POE2DB_URL_RE),
  })
  .strict();

export const CuratedGroundFactsSchema = z
  .object({
    schemaVersion: z.literal(1),
    entries: z.array(CuratedFactSchema).max(8000),
  })
  .strict();
export type CuratedGroundFacts = z.infer<typeof CuratedGroundFactsSchema>;

export interface GroundPackEntry {
  readonly kind: "skill" | "support" | "unique";
  readonly slug: string;
  readonly name: string;
  readonly nameZh?: string | undefined;
  readonly group?: string | undefined;
  readonly summary: string;
  readonly aliases?: readonly string[] | undefined;
  readonly source: "poe2db_1_0" | "pob2_catalog_1_0" | "pob2_skills_1_0" | "pob2_uniques_1_0";
  readonly entityId: string;
  readonly coverage: "identity" | "engine_data" | "reference";
  readonly sourcePatch: string;
  readonly sourceUrl?: string | undefined;
}

export interface GroundReferencePack {
  readonly schemaVersion: 1;
  readonly patch: string;
  readonly engineRef: string;
  readonly dictionaryRef?: string | undefined;
  readonly entries: readonly GroundPackEntry[];
}

export interface GroundPackInputs {
  readonly catalog: WegameRunesGemsDoc;
  readonly core: Poe2ReferenceBundleDoc;
  readonly zhToUnique: Readonly<Record<string, string>>;
  readonly twUniques: Readonly<Record<string, string>>;
  readonly skills: ReadonlyMap<string, GroundSkillFacts>;
  readonly uniques: readonly GroundUniqueFacts[];
  readonly engineRef: string;
  readonly dictionaryRef?: string | undefined;
  readonly facts: CuratedGroundFacts;
}

function safeString(raw: string): string {
  const text = raw.trim().replace(/[\r\n]+/g, " ");
  if (findInjectionHits(text).length) throw new Error("Ground pack input contains unsafe content.");
  return text;
}

function uniqAliases(values: readonly string[], name: string, nameZh: string): readonly string[] {
  return [
    ...new Set(
      values
        .map(safeString)
        .filter((v) => v !== "" && v.length <= 200 && v !== name && v !== nameZh),
    ),
  ]
    .sort()
    .slice(0, 64);
}

function sourceUrl(ref: string, file: string): string {
  return `https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/blob/${ref}/src/Data/${file}`;
}

function slug(kind: string, id: string): string {
  // The ID, not a localized name, owns the stable key. Hash only for safe bounded slug syntax.
  return `pack_${kind}_${createHash("sha256").update(id).digest("hex").slice(0, 20)}`;
}

function patchFamily(patch: string): string {
  return patch.split(".").slice(0, 2).join(".");
}

type CuratedFact = CuratedGroundFacts["entries"][number];

function indexCurated(
  facts: CuratedGroundFacts,
  targetPatch: string,
): ReadonlyMap<string, CuratedFact> {
  const targetFamily = patchFamily(targetPatch);
  const entries = new Map<string, CuratedFact>();
  for (const fact of facts.entries) {
    if (entries.has(fact.entityId)) throw new Error("Duplicate curated entity ID.");
    if (patchFamily(fact.sourcePatch) !== targetFamily) {
      throw new Error("Curated fact is from a different game patch family.");
    }
    safeString(fact.summary);
    entries.set(fact.entityId, fact);
  }
  return entries;
}

function buildSkillEntries(
  inputs: GroundPackInputs,
  curated: ReadonlyMap<string, CuratedFact>,
  matchedCurated: Set<string>,
): GroundPackEntry[] {
  const byId = new Map<string, GroundPackEntry>();
  for (const [rawName, support, gemId, skillId, variantId, itemGranted, zhCn, zhTw] of inputs
    .catalog.gems) {
    const entityId = skillId || gemId;
    if (byId.has(entityId))
      throw new Error("Duplicate gem skill identity; refusing ambiguous pack.");
    const name = safeString(rawName);
    const zhCnClean = safeString(zhCn);
    const zhTwClean = safeString(zhTw);
    const nameZh = zhCnClean || zhTwClean;
    const engine = inputs.skills.get(skillId);
    const fact = curated.get(entityId);
    if (fact !== undefined) matchedCurated.add(entityId);
    const kind = support === 1 ? "support" : "skill";
    const group =
      support === 1
        ? "support"
        : engine?.fromTree
          ? "tree-granted"
          : itemGranted === 1
            ? "item-granted"
            : "active";
    const aliases = uniqAliases([zhCn, zhTw, gemId, variantId], name, nameZh);
    const summary =
      fact !== undefined
        ? `PoE2DB reference (not an engine DPS verification). ${safeString(fact.summary)}`
        : engine !== undefined
          ? summarizeGroundSkill(engine)
          : "Catalog identity only. Mechanics and simulation coverage not established.";
    const entry: GroundPackEntry = {
      kind,
      slug: slug(kind, entityId),
      name,
      ...(nameZh ? { nameZh } : {}),
      group,
      summary: safeString(summary),
      ...(aliases.length ? { aliases } : {}),
      source:
        fact !== undefined
          ? "poe2db_1_0"
          : engine !== undefined
            ? "pob2_skills_1_0"
            : "pob2_catalog_1_0",
      entityId,
      coverage:
        fact !== undefined ? "reference" : engine !== undefined ? "engine_data" : "identity",
      sourcePatch: fact?.sourcePatch ?? inputs.catalog.version,
      ...(fact !== undefined
        ? { sourceUrl: fact.sourceUrl }
        : engine !== undefined
          ? { sourceUrl: sourceUrl(inputs.engineRef, engine.file) }
          : {}),
    };
    byId.set(entityId, entry);
  }
  return [...byId.values()];
}

function buildUniqueEntries(
  inputs: GroundPackInputs,
  curated: ReadonlyMap<string, CuratedFact>,
  matchedCurated: Set<string>,
): GroundPackEntry[] {
  const coreNames = new Set(
    inputs.core.entries.filter((e) => e.kind === "unique").map((e) => normalizeLookupKey(e.name)),
  );
  const byName = new Map<string, { name: string; aliases: string[]; tw: string }>();
  function getName(raw: string) {
    const name = safeString(raw);
    const key = normalizeLookupKey(name);
    if (key.length === 0) return undefined;
    if (!byName.has(key)) byName.set(key, { name, aliases: [], tw: "" });
    return byName.get(key);
  }
  for (const [zh, en] of Object.entries(inputs.zhToUnique)) {
    const zhClean = safeString(zh);
    if (zhClean.length > 0) getName(en)?.aliases.push(zhClean);
  }
  const sourceByName = new Map<string, GroundUniqueFacts>();
  const ambiguousNames = new Set<string>();
  for (const facts of inputs.uniques) {
    const name = getName(facts.item.name);
    if (name === undefined) continue;
    const key = normalizeLookupKey(name.name);
    // Same-name definitions with different bases: don't implicitly choose one variant.
    const prior = sourceByName.get(key);
    if (prior === undefined) sourceByName.set(key, facts);
    else if (
      prior.item.baseType !== facts.item.baseType ||
      prior.item.itemClass !== facts.item.itemClass
    ) {
      ambiguousNames.add(key);
    }
  }
  // The translation pack includes historical/flavour/variant strings. Only use aliases
  // for canonical entities already present in the current catalogue or engine.
  for (const [en, zh] of Object.entries(inputs.twUniques)) {
    const name = byName.get(normalizeLookupKey(en));
    if (name !== undefined) name.tw = safeString(zh);
  }
  const result: GroundPackEntry[] = [];
  for (const [key, row] of byName) {
    if (coreNames.has(key)) continue;
    const facts = sourceByName.get(key);
    const sortedAliases = [...row.aliases].sort();
    const nameZh = sortedAliases[0] || row.tw || "";
    const entityId = `unique:${key}`;
    const fact = curated.get(entityId);
    if (fact !== undefined) matchedCurated.add(entityId);
    const aliases = uniqAliases([...row.aliases, row.tw], row.name, nameZh);
    const summary =
      fact !== undefined
        ? `PoE2DB reference (not an engine DPS verification). ${safeString(fact.summary)}`
        : facts === undefined
          ? "Catalog identity only. Item modifiers and simulation coverage not established."
          : ambiguousNames.has(key)
            ? "Multiple engine item definitions share this name; select the exact base and variant before using modifiers. Not a simulation result."
            : summarizeGroundUnique(facts);
    result.push({
      kind: "unique",
      slug: slug("unique", entityId),
      name: row.name,
      ...(nameZh ? { nameZh } : {}),
      ...(aliases.length ? { aliases } : {}),
      summary: safeString(summary),
      source:
        fact !== undefined
          ? "poe2db_1_0"
          : facts === undefined
            ? "pob2_catalog_1_0"
            : "pob2_uniques_1_0",
      entityId,
      coverage: fact !== undefined ? "reference" : facts === undefined ? "identity" : "engine_data",
      sourcePatch: fact?.sourcePatch ?? inputs.catalog.version,
      ...(fact !== undefined
        ? { sourceUrl: fact.sourceUrl }
        : facts !== undefined
          ? { sourceUrl: sourceUrl(inputs.engineRef, facts.file) }
          : {}),
    });
  }
  return result;
}

export function buildGroundReferencePack(inputs: GroundPackInputs): GroundReferencePack {
  if (inputs.dictionaryRef !== undefined && !/^[0-9a-f]{40}$/.test(inputs.dictionaryRef))
    throw new Error("Expected pinned dictionary commit SHA.");
  if (!/^[0-9a-f]{40}$/.test(inputs.engineRef))
    throw new Error("Expected pinned 40-character engine commit.");
  if (
    !Patch.safeParse(inputs.catalog.version).success ||
    inputs.catalog.version !== inputs.core.patch
  )
    throw new Error("Core and catalogue patch mismatch.");
  const curated = indexCurated(inputs.facts, inputs.catalog.version);
  const matchedCurated = new Set<string>();
  const entries = [
    ...buildSkillEntries(inputs, curated, matchedCurated),
    ...buildUniqueEntries(inputs, curated, matchedCurated),
  ].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  for (const id of curated.keys()) {
    if (!matchedCurated.has(id)) {
      throw new Error(`Curated entity not found in pinned catalogue: ${echoArg(id)}`);
    }
  }
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.slug)) throw new Error("Duplicate pack slug.");
    seen.add(entry.slug);
  }
  if (entries.length > 8000) throw new Error("Pack entry budget exceeded.");
  const pack: GroundReferencePack = {
    schemaVersion: 1,
    patch: inputs.catalog.version,
    engineRef: inputs.engineRef,
    ...(inputs.dictionaryRef !== undefined ? { dictionaryRef: inputs.dictionaryRef } : {}),
    entries,
  };
  Poe2GroundReferencePackSchema.parse(pack);
  return pack;
}

export function summarizeGroundPack(pack: GroundReferencePack, core: Poe2ReferenceBundleDoc) {
  const byGroup: Record<string, number> = Object.create(null);
  const byCoverage = { identity: 0, engine_data: 0, reference: 0 };
  for (const entry of pack.entries) {
    const group = entry.group ?? entry.kind;
    byGroup[group] = (byGroup[group] ?? 0) + 1;
    byCoverage[entry.coverage]++;
  }
  const coreNames = new Set(core.entries.map((e) => normalizeLookupKey(e.name)));
  const skillCatalog = pack.entries.filter((e) => e.kind !== "unique");
  return {
    coreReferenceCount: core.entries.length,
    entries: pack.entries.length,
    byGroup,
    byCoverage,
    skillNamePresentInCore: skillCatalog.filter((e) => coreNames.has(normalizeLookupKey(e.name)))
      .length,
    skillNameMissingFromCore: skillCatalog.filter((e) => !coreNames.has(normalizeLookupKey(e.name)))
      .length,
    missingMechanics: pack.entries.filter((e) => e.coverage === "identity").length,
  };
}
