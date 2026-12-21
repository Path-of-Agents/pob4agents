// SPDX-License-Identifier: GPL-3.0-only
import { replaceIndexedSlots, type TemplateToken } from "./template_tokens.js";

export type TemplateMode = "indexed" | "hash" | "literal";

export interface StatTemplateEntry {
  readonly enTmpl: string;
  readonly mode: TemplateMode;
  readonly tokens: readonly TemplateToken[];
  readonly literalCount: number;
  readonly priority: number;
  readonly zhPercentCount: number;
  readonly ambiguous: boolean;
  enNorm?: string | undefined;
  qualityScore?: number | undefined;
}

const EN_POE1_DEPRECATED_RE =
  /\b(?:Critical Strike|Abyssal Sockets?|Crucible|Heist|Blighted|Delve|Sulphite|Metamorphs?|Scourge|Betrayal|Labyrinth|Harvest|Synthesised|Elder|Shaper|Maven|Watchstone|Sextant|Cluster Jewels?|Traps?|Mines?|dex|int|str)\b/i;

const CONFLICT_OPPOSITE_PAIRS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/\bgains?\b/, /\bloses?\b/],
  [/\bincreased\b/, /\breduced\b/],
  [/\bmore\b/, /\bless\b/],
  [/\badditional\b/, /\bfewer\b/],
  [/\bdeals?\b/, /\btakes?\b/],
  [/\brecover\b/, /\blose\b/],
  [/\bcannot\b/, /\bcan\b/],
  [/\bmaximum\b/, /\bminimum\b/],
];

const CONFLICT_DOMAIN_GROUPS: ReadonlyArray<readonly RegExp[]> = [
  [/\bfire\b/, /\bcold\b/, /\blightning\b/, /\bchaos\b/, /\bphysical\b/],
  [/\blife\b/, /\bmana\b/, /\benergy shield\b/, /\bspirit\b/],
  [/\bstrength\b/, /\bdexterity\b/, /\bintelligence\b/],
  [/\barmour\b/, /\bevasion\b/],
];

const NEGATION_RE = /\b(?:cannot|never|can't|no)\b/;
const ZH_EXPLICIT_NEG_RE = /不能|无法|不会/;
const NON_ELEMENT_EN_RE = /\bnon-(?:fire|cold|lightning|chaos|physical|elemental)\b/;
const TAKEN_RE = /\btaken\b/;
const NO_NON_RE = /\b(?:no|cannot\s+deal)\s+non-/;
const RES_IS_RE = /\bresistance is \$\d+%/;
const ZH_EXPLICIT_ELEMENT_CHECKS: ReadonlyArray<{
  readonly zhTokens: readonly string[];
  readonly enRe: RegExp;
}> = [
  { zhTokens: ["火焰"], enRe: /\bfire\b/ },
  { zhTokens: ["冰冷", "冰霜"], enRe: /\bcold\b/ },
  { zhTokens: ["闪电"], enRe: /\blightning\b/ },
  { zhTokens: ["混沌"], enRe: /\bchaos\b/ },
  { zhTokens: ["物理"], enRe: /\bphysical\b/ },
];

/**
 * Scores how faithfully an English candidate preserves explicit elemental/damage-type terms
 * named in the Chinese pattern (e.g. `击中时造成火焰曝晒` prefers `Inflict Fire Exposure on Hit`
 * over a generic `Inflict Exposure on Hit` that drops `Fire`).
 */
function scoreElementPreservation(unsignedPat: string, enLower: string): number {
  let score = 0;
  for (const check of ZH_EXPLICIT_ELEMENT_CHECKS) {
    let zhHas = false;
    for (const tok of check.zhTokens) {
      if (unsignedPat.includes(tok)) {
        zhHas = true;
        break;
      }
    }
    if (!zhHas) {
      continue;
    }
    score += check.enRe.test(enLower) ? 10 : -10;
  }
  return score;
}

const STARTING_POINT_CLASS_RE = /\bfrom the ([a-z]+)'s starting point\b/;

export const ZH_STARTING_POINT_CLASSES: ReadonlyArray<readonly [string, string]> = [
  ["圣堂武僧", "Templar"],
  ["圣骑士", "Templar"],
  ["暗影刺客", "Shadow"],
  ["暗影", "Shadow"],
  ["雇佣兵", "Mercenary"],
  ["女猎手", "Huntress"],
  ["女猎人", "Huntress"],
  ["女术士", "Sorceress"],
  ["女术者", "Sorceress"],
  ["德鲁伊", "Druid"],
  ["游侠", "Ranger"],
  ["遊侠", "Ranger"],
  ["战士", "Warrior"],
  ["魔巫", "Sorceress"],
  ["女巫", "Witch"],
  ["佣兵", "Mercenary"],
  ["武僧", "Monk"],
  ["决斗者", "Duelist"],
];

export function countChar(text: string, code: number): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === code) {
      n += 1;
    }
  }
  return n;
}

function canonicalizeEnForCompare(en: string, tokens: readonly TemplateToken[]): string {
  if (tokens.length === 0) {
    return en.replace(/\s+/g, " ").trim().toLowerCase();
  }
  const slotPos = new Map<number, number>();
  let pos = 0;
  for (const t of tokens) {
    if (t.kind === "slot") {
      if (!slotPos.has(t.slotIndex)) {
        slotPos.set(t.slotIndex, pos);
      }
      pos += 1;
    } else if (t.kind === "hash") {
      pos += 1;
    }
  }
  const canonical = replaceIndexedSlots(en, (slotIdx) => {
    const p = slotPos.get(slotIdx);
    return p !== undefined ? `$${p}` : `{${slotIdx}}`;
  });
  return canonical.replace(/\s+/g, " ").trim().toLowerCase();
}

function getEntryEnNorm(entry: StatTemplateEntry): string {
  if (entry.enNorm === undefined) {
    entry.enNorm = canonicalizeEnForCompare(entry.enTmpl, entry.tokens);
  }
  return entry.enNorm;
}

function getEntryQualityScore(entry: StatTemplateEntry): number {
  if (entry.qualityScore === undefined) {
    entry.qualityScore = scoreEnglishTemplate(entry.enTmpl, entry.zhPercentCount, entry.mode);
  }
  return entry.qualityScore;
}

function hasSingularArticleBefore(words: readonly string[], idx: number): boolean {
  for (let k = Math.max(0, idx - 2); k < idx; k += 1) {
    const w = words[k];
    if (w === "a" || w === "an") {
      return true;
    }
  }
  return false;
}

function isPluralVariantPair(a: string, b: string): number {
  const rawA = a.replace(/\$(\d+)|#/g, "{#}").split(" ");
  const rawB = b.replace(/\$(\d+)|#/g, "{#}").split(" ");
  const tokensA = rawA.filter((w) => w !== "a" && w !== "an");
  const tokensB = rawB.filter((w) => w !== "a" && w !== "an");
  if (tokensA.length !== tokensB.length) {
    return 0;
  }
  // Map filtered indices back to original positions so we can detect ungrammatical `a/an ... <plural>`
  const idxMapA: number[] = [];
  for (let i = 0; i < rawA.length; i += 1) {
    if (rawA[i] !== "a" && rawA[i] !== "an") idxMapA.push(i);
  }
  const idxMapB: number[] = [];
  for (let i = 0; i < rawB.length; i += 1) {
    if (rawB[i] !== "a" && rawB[i] !== "an") idxMapB.push(i);
  }

  let dir = 0;
  for (let i = 0; i < tokensA.length; i += 1) {
    const wa = tokensA[i] ?? "";
    const wb = tokensB[i] ?? "";
    if (wa === wb) {
      continue;
    }
    if (wa === `${wb}s` || wa === `${wb}es` || (wb === "is" && wa === "are")) {
      const step = hasSingularArticleBefore(rawA, idxMapA[i] ?? 0) ? -1 : 1;
      if (dir !== 0 && dir !== step) return 0;
      dir = step;
    } else if (wb === `${wa}s` || wb === `${wa}es` || (wa === "is" && wb === "are")) {
      const step = hasSingularArticleBefore(rawB, idxMapB[i] ?? 0) ? 1 : -1;
      if (dir !== 0 && dir !== step) return 0;
      dir = step;
    } else {
      return 0;
    }
  }
  return dir;
}

export function hasStartingPointClassContradiction(unsignedPat: string, enLower: string): boolean {
  const m = STARTING_POINT_CLASS_RE.exec(enLower);
  const enClass = m?.[1];
  if (enClass === undefined) {
    return false;
  }
  for (const [zhClass, mappedEn] of ZH_STARTING_POINT_CLASSES) {
    if (unsignedPat.includes(zhClass)) {
      return mappedEn.toLowerCase() !== enClass;
    }
  }
  return false;
}

/**
 * Guard against upstream CN/TW translation drops where EN says `Non-Cold` / `Non-Fire` etc.
 * while ZH omits `非` / `以外` / `之外` / `除...外` (e.g. `不造成冰霜伤害` mis-mapped to
 * `Deal no Non-Cold damage`, which reverses the true meaning of `Deal no Cold Damage`).
 */
export function hasNonElementContradiction(unsignedPat: string, enLower: string): boolean {
  if (!NON_ELEMENT_EN_RE.test(enLower)) {
    return false;
  }
  if (
    unsignedPat.includes("非") ||
    unsignedPat.includes("以外") ||
    unsignedPat.includes("之外") ||
    (unsignedPat.includes("除") && unsignedPat.includes("外"))
  ) {
    return false;
  }
  return true;
}

function extractSlotSequence(canonicalEn: string): string {
  const seq: string[] = [];
  for (const m of canonicalEn.matchAll(/\$\d+/g)) {
    seq.push(m[0]);
  }
  return seq.join(",");
}

function hasCompetingDomainConflict(a: string, b: string): boolean {
  for (const group of CONFLICT_DOMAIN_GROUPS) {
    let maskA = 0;
    let maskB = 0;
    for (let i = 0; i < group.length; i += 1) {
      const re = group[i];
      if (re === undefined) {
        continue;
      }
      if (re.test(a)) {
        maskA |= 1 << i;
      }
      if (re.test(b)) {
        maskB |= 1 << i;
      }
    }
    if (maskA !== 0 && maskB !== 0 && maskA !== maskB) {
      return true;
    }
  }
  return false;
}

function hasNonNegationConflict(a: string, b: string): boolean {
  if (extractSlotSequence(a) !== extractSlotSequence(b)) {
    return true;
  }
  for (const [r1, r2] of CONFLICT_OPPOSITE_PAIRS) {
    if ((r1.test(a) && r2.test(b)) || (r2.test(a) && r1.test(b))) {
      return true;
    }
  }
  if (TAKEN_RE.test(a) !== TAKEN_RE.test(b)) {
    return true;
  }
  if (NO_NON_RE.test(a) !== NO_NON_RE.test(b)) {
    return true;
  }
  if (RES_IS_RE.test(a) !== RES_IS_RE.test(b)) {
    return true;
  }
  const classA = STARTING_POINT_CLASS_RE.exec(a)?.[1];
  const classB = STARTING_POINT_CLASS_RE.exec(b)?.[1];
  if (classA !== undefined && classB !== undefined && classA !== classB) {
    return true;
  }
  return hasCompetingDomainConflict(a, b);
}

function hasTrueSemanticConflict(a: string, b: string): boolean {
  if (hasNonNegationConflict(a, b)) {
    return true;
  }
  return NEGATION_RE.test(a) !== NEGATION_RE.test(b);
}

function scoreEnglishTemplate(en: string, zhPercentCount: number, mode: TemplateMode): number {
  let score = 0;
  if (mode === "indexed") {
    score += 20;
  } else if (mode === "hash") {
    score += 10;
  }
  const enPercentCount = countChar(en, 37);
  if (zhPercentCount > 0 && enPercentCount === zhPercentCount) {
    score += 10;
  } else if (zhPercentCount > 0 && enPercentCount !== zhPercentCount) {
    score -= 10;
  }
  if (/\bCritical Hit\b/i.test(en)) {
    score += 12;
  }
  if (/\bfrom Allocated Passives in Radius\b/i.test(en)) {
    score += 12;
  }
  if (/\bto (?:Fire|Cold|Lightning|Chaos|all Elemental) Resistances?\b/i.test(en)) {
    score += 8;
  }
  if (/\bto (?:Strength|Dexterity|Intelligence|all Attributes)\b/i.test(en)) {
    score += 8;
  }
  if (/\{\d+\}\s+of\s+(?:Life|Mana|Energy Shield)\b/i.test(en)) {
    score -= 12;
  }
  if (EN_POE1_DEPRECATED_RE.test(en)) {
    score -= 15;
  }
  if (/^\{\d+\}\s+(?:dex|int|str)$/i.test(en.trim())) {
    score -= 25;
  }
  if (/\bResistance is \{\d+\}%/i.test(en)) {
    score -= 6;
  }
  return score;
}

export function shouldReplaceEntry(
  existing: StatTemplateEntry,
  incoming: StatTemplateEntry,
  overwrite: boolean,
  unsignedPat: string,
): "replace" | "keep" | "ambiguous" {
  // Hard invariant: literal templates may NEVER overwrite indexed/hash templates.
  if (incoming.mode === "literal" && existing.mode !== "literal") {
    return "keep";
  }
  if (existing.mode === "literal" && incoming.mode !== "literal") {
    return "replace";
  }
  const incomingSlots = incoming.tokens.length - incoming.literalCount;
  if (incoming.mode === "indexed" && existing.mode === "hash" && incomingSlots >= 2) {
    return "replace";
  }
  if (
    existing.mode === "indexed" &&
    !existing.ambiguous &&
    incoming.mode === "hash" &&
    incomingSlots >= 2
  ) {
    return "keep";
  }
  if (incoming.priority > existing.priority) {
    // Never allow a higher-priority singular `# second`/`# metre` Trade2 template to overwrite
    // a lower-priority plural `{0} seconds`/`{0} metres` template (PoB2 ModParser rejects singular).
    if (
      incoming.mode !== "literal" &&
      existing.mode !== "literal" &&
      !existing.ambiguous &&
      isPluralVariantPair(getEntryEnNorm(incoming), getEntryEnNorm(existing)) < 0
    ) {
      return "keep";
    }
    return "replace";
  }
  if (incoming.priority < existing.priority) {
    return "keep";
  }
  const existingNorm = getEntryEnNorm(existing);
  const incomingNorm = getEntryEnNorm(incoming);
  if (existingNorm === incomingNorm) {
    return "keep";
  }
  if (overwrite) {
    return "replace";
  }
  if (existing.ambiguous) {
    return "keep";
  }
  if (incoming.mode === "indexed" && existing.mode === "hash") {
    return "replace";
  }
  if (existing.mode === "indexed" && incoming.mode === "hash") {
    return "keep";
  }

  // When Chinese explicitly negates (`不能`/`无法`/`不会`) and the only collision difference
  // is a missing English negation (upstream typo like `Supported Attacks cause Bleeding`),
  // prefer the negated English entry instead of dropping to ambiguous null.
  if (!hasNonNegationConflict(existingNorm, incomingNorm)) {
    const existingNeg = NEGATION_RE.test(existingNorm);
    const incomingNeg = NEGATION_RE.test(incomingNorm);
    if (existingNeg !== incomingNeg && ZH_EXPLICIT_NEG_RE.test(unsignedPat)) {
      return incomingNeg ? "replace" : "keep";
    }
  }

  if (hasTrueSemanticConflict(existingNorm, incomingNorm)) {
    return "ambiguous";
  }
  if (incoming.mode !== "literal") {
    const pluralDir = isPluralVariantPair(incomingNorm, existingNorm);
    if (pluralDir > 0) {
      return "replace";
    }
    if (pluralDir < 0) {
      return "keep";
    }
  }
  const incomingElemScore = scoreElementPreservation(unsignedPat, incomingNorm);
  const existingElemScore = scoreElementPreservation(unsignedPat, existingNorm);
  if (incomingElemScore > existingElemScore) {
    return "replace";
  }
  if (incomingElemScore < existingElemScore) {
    return "keep";
  }
  const incomingScore = getEntryQualityScore(incoming);
  const existingScore = getEntryQualityScore(existing);
  if (incomingScore > existingScore) {
    return "replace";
  }
  if (incomingScore < existingScore) {
    return "keep";
  }
  // Equal-priority, equal-quality non-conflict collision: follow upstream stats.json last-wins order.
  return "replace";
}
