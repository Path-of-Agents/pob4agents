// SPDX-License-Identifier: GPL-3.0-only
import { isRecord } from "@pob4agents/core";

/**
 * The affix-family knowledge base: `assets/data/affix_families.json`.
 *
 * It answers one question an agent cannot answer from a build alone: **for
 * this skill, which item mods matter?** A skill tag maps to the affix families
 * that serve it, each family carries the English mod text PoB2 parses, and
 * every family is flagged with whether PoB2 can compute its effect.
 *
 * The table is a hand-maintained SSOT bundle (like `mechanics_facts.json`):
 * the parser is pure and takes the raw JSON, so it stays isomorphic and
 * testable without a filesystem.
 */

/** A skill tag, e.g. `physical` or `crit`. */
export interface AffixTag {
  readonly nameCn: string;
  readonly aliases: readonly string[];
}

/** One affix family, e.g. `phys_inc` ("物理增伤"). */
export interface AffixFamily {
  readonly id: string;
  readonly nameCn: string;
  /** `output` for damage families, `survival` for the always-valid line. */
  readonly line: string;
  /** `[lang, text]` pairs; the text is the English mod line PoB2 parses. */
  readonly match: readonly (readonly [string, string])[];
  /** `computable` when PoB2 models the effect, `declared_not_modeled` when it does not. */
  readonly pob2: string;
}

/** How strongly a family serves a tag. */
export type AffixFamilyWeight = "core" | "secondary";

export interface AffixFamilyRef {
  readonly family: string;
  readonly weight: AffixFamilyWeight;
}

/** A damage profile, e.g. `physical_attack`: the tags it covers and its affixes. */
export interface AffixDamageProfile {
  readonly id: string;
  readonly nameCn: string;
  readonly tags: readonly string[];
  readonly prefix: readonly string[];
  readonly suffix: readonly string[];
}

/** A rule that derives one tag from others, with the PoB2 source it rests on. */
export interface AffixTagDerivation {
  readonly tag: string;
  readonly from: readonly string[];
  readonly reason: string;
}

export interface AffixFamilyTable {
  readonly version: string;
  readonly notes: readonly string[];
  readonly tags: Readonly<Record<string, AffixTag>>;
  readonly derive: readonly AffixTagDerivation[];
  readonly families: Readonly<Record<string, AffixFamily>>;
  readonly tagMap: Readonly<Record<string, readonly AffixFamilyRef[]>>;
  readonly survivalLine: {
    readonly note: string;
    readonly families: readonly AffixFamilyRef[];
  };
  readonly damageProfiles: Readonly<Record<string, AffixDamageProfile>>;
  readonly affixKind: Readonly<Record<string, string>>;
  readonly familyElement: Readonly<Record<string, string>>;
}

function fail(message: string): never {
  throw new Error(`affix_families.json: ${message}`);
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    fail(`'${path}' must be an object`);
  }
  return value;
}

function asString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    fail(`'${path}' must be a non-empty string`);
  }
  return value;
}

function asStringArray(value: unknown, path: string): readonly string[] {
  if (!Array.isArray(value)) {
    fail(`'${path}' must be an array`);
  }
  return value.map((entry, index) => asString(entry, `${path}[${index}]`));
}

function parseMatchPairs(value: unknown, path: string): readonly (readonly [string, string])[] {
  if (!Array.isArray(value)) {
    fail(`'${path}' must be an array`);
  }
  return value.map((entry, index) => {
    if (!Array.isArray(entry) || entry.length !== 2) {
      fail(`'${path}[${index}]' must be a [lang, text] pair`);
    }
    const lang = asString(entry[0], `${path}[${index}][0]`);
    const text = asString(entry[1], `${path}[${index}][1]`);
    return [lang, text] as const;
  });
}

function parseWeight(value: unknown, path: string): AffixFamilyWeight {
  const raw = asString(value, path);
  if (raw !== "core" && raw !== "secondary") {
    fail(`'${path}' must be 'core' or 'secondary'`);
  }
  return raw;
}

function parseFamilyRefs(value: unknown, path: string): readonly AffixFamilyRef[] {
  if (!Array.isArray(value)) {
    fail(`'${path}' must be an array`);
  }
  return value.map((entry, index) => {
    const record = asRecord(entry, `${path}[${index}]`);
    return {
      family: asString(record.family, `${path}[${index}].family`),
      weight: parseWeight(record.weight, `${path}[${index}].weight`),
    };
  });
}

function parseTags(value: unknown): Record<string, AffixTag> {
  const record = asRecord(value, "tags");
  const out: Record<string, AffixTag> = {};
  for (const [id, raw] of Object.entries(record)) {
    const entry = asRecord(raw, `tags.${id}`);
    out[id] = {
      nameCn: asString(entry.name_cn, `tags.${id}.name_cn`),
      aliases: asStringArray(entry.aliases, `tags.${id}.aliases`),
    };
  }
  return out;
}

function parseFamilies(value: unknown): Record<string, AffixFamily> {
  const record = asRecord(value, "families");
  const out: Record<string, AffixFamily> = {};
  for (const [id, raw] of Object.entries(record)) {
    const entry = asRecord(raw, `families.${id}`);
    out[id] = {
      id,
      nameCn: asString(entry.name_cn, `families.${id}.name_cn`),
      line: asString(entry.line, `families.${id}.line`),
      match: parseMatchPairs(entry.match, `families.${id}.match`),
      pob2: asString(entry.pob2, `families.${id}.pob2`),
    };
  }
  return out;
}

function parseTagMap(value: unknown): Record<string, readonly AffixFamilyRef[]> {
  const record = asRecord(value, "tag_map");
  const out: Record<string, readonly AffixFamilyRef[]> = {};
  for (const [id, raw] of Object.entries(record)) {
    out[id] = parseFamilyRefs(raw, `tag_map.${id}`);
  }
  return out;
}

function parseDamageProfiles(value: unknown): Record<string, AffixDamageProfile> {
  const record = asRecord(value, "damage_profiles");
  const out: Record<string, AffixDamageProfile> = {};
  for (const [id, raw] of Object.entries(record)) {
    const entry = asRecord(raw, `damage_profiles.${id}`);
    out[id] = {
      id,
      nameCn: asString(entry.name_cn, `damage_profiles.${id}.name_cn`),
      tags: asStringArray(entry.tags, `damage_profiles.${id}.tags`),
      prefix: asStringArray(entry.prefix, `damage_profiles.${id}.prefix`),
      suffix: asStringArray(entry.suffix, `damage_profiles.${id}.suffix`),
    };
  }
  return out;
}

function parseStringMap(value: unknown, path: string): Record<string, string> {
  const record = asRecord(value, path);
  const out: Record<string, string> = {};
  for (const [id, raw] of Object.entries(record)) {
    out[id] = asString(raw, `${path}.${id}`);
  }
  return out;
}

/**
 * Parse the affix-family table.
 *
 * @param raw - the file's JSON text, or an already-parsed value.
 * @returns the validated table.
 */
export function parseAffixFamilies(raw: string | unknown): AffixFamilyTable {
  const value: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  const root = asRecord(value, "<root>");
  const version = asString(root.version, "version");
  const survival = asRecord(root.survival_line, "survival_line");
  const deriveRaw = root.derive;
  const derive: AffixTagDerivation[] = Array.isArray(deriveRaw)
    ? deriveRaw.map((entry, index) => {
        const record = asRecord(entry, `derive[${index}]`);
        return {
          tag: asString(record.tag, `derive[${index}].tag`),
          from: asStringArray(record.from, `derive[${index}].from`),
          reason: asString(record.reason, `derive[${index}].reason`),
        };
      })
    : [];

  const table: AffixFamilyTable = {
    version,
    notes: Array.isArray(root.notes) ? asStringArray(root.notes, "notes") : [],
    tags: parseTags(root.tags),
    derive,
    families: parseFamilies(root.families),
    tagMap: parseTagMap(root.tag_map),
    survivalLine: {
      note: asString(survival.note, "survival_line.note"),
      families: parseFamilyRefs(survival.families, "survival_line.families"),
    },
    damageProfiles: parseDamageProfiles(root.damage_profiles),
    affixKind: parseStringMap(root.affix_kind, "affix_kind"),
    familyElement: parseStringMap(root.family_element, "family_element"),
  };

  // Every referenced family must exist, or a query would answer with a dangling id.
  const referenced = new Set<string>();
  for (const refs of Object.values(table.tagMap)) {
    for (const ref of refs) referenced.add(ref.family);
  }
  for (const ref of table.survivalLine.families) referenced.add(ref.family);
  for (const profile of Object.values(table.damageProfiles)) {
    for (const id of [...profile.prefix, ...profile.suffix]) referenced.add(id);
  }
  for (const id of referenced) {
    if (table.families[id] === undefined) {
      fail(`references unknown family '${id}'`);
    }
  }
  for (const id of Object.keys(table.affixKind)) {
    if (table.families[id] === undefined) {
      fail(`affix_kind names unknown family '${id}'`);
    }
  }
  for (const id of Object.keys(table.familyElement)) {
    if (table.families[id] === undefined) {
      fail(`family_element names unknown family '${id}'`);
    }
  }
  for (const tag of Object.keys(table.tagMap)) {
    if (table.tags[tag] === undefined) {
      fail(`tag_map names unknown tag '${tag}'`);
    }
  }
  return table;
}

/** The table used when the bundle is absent, so a query answers "nothing" instead of throwing. */
export const EMPTY_AFFIX_FAMILY_TABLE: AffixFamilyTable = {
  version: "0",
  notes: [],
  tags: {},
  derive: [],
  families: {},
  tagMap: {},
  survivalLine: { note: "", families: [] },
  damageProfiles: {},
  affixKind: {},
  familyElement: {},
};

/** Every skill tag, sorted by id. */
export function listAffixTags(table: AffixFamilyTable): readonly AffixTag[] {
  return Object.keys(table.tags)
    .sort((a, b) => a.localeCompare(b))
    .map((id) => {
      const tag = table.tags[id];
      if (tag === undefined) {
        fail(`unknown tag '${id}'`);
      }
      return tag;
    });
}

/** Every affix family, sorted by id. */
export function listAffixFamilies(table: AffixFamilyTable): readonly AffixFamily[] {
  return Object.keys(table.families)
    .sort((a, b) => a.localeCompare(b))
    .map((id) => {
      const family = table.families[id];
      if (family === undefined) {
        fail(`unknown family '${id}'`);
      }
      return family;
    });
}

/** The families that serve a tag, in the table's own order. */
export function getAffixFamiliesForTag(
  table: AffixFamilyTable,
  tag: string,
): readonly AffixFamilyRef[] {
  return table.tagMap[tag] ?? [];
}

/** The families that hold for every build, whatever the skill. */
export function getAffixSurvivalLine(table: AffixFamilyTable): readonly AffixFamilyRef[] {
  return table.survivalLine.families;
}

/** The damage profile with this id, or null. */
export function getAffixDamageProfileById(
  table: AffixFamilyTable,
  id: string,
): AffixDamageProfile | null {
  return table.damageProfiles[id] ?? null;
}

/** The damage profile whose tags cover the requested ones, or null. */
export function findAffixDamageProfile(
  table: AffixFamilyTable,
  tags: readonly string[],
): AffixDamageProfile | null {
  const wanted = new Set(tags);
  for (const profile of Object.values(table.damageProfiles)) {
    if (profile.tags.every((tag) => wanted.has(tag))) {
      return profile;
    }
  }
  return null;
}

/** The affix kind of a family (`pref`, `suf`, ...), or null. */
export function getAffixKind(table: AffixFamilyTable, family: string): string | null {
  return table.affixKind[family] ?? null;
}

/** The damage element a family belongs to, or null. */
export function getAffixFamilyElement(table: AffixFamilyTable, family: string): string | null {
  return table.familyElement[family] ?? null;
}

/** True when PoB2 models the family's effect. */
export function isAffixFamilyComputable(table: AffixFamilyTable, family: string): boolean {
  return table.families[family]?.pob2 === "computable";
}
