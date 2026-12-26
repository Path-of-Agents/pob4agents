// SPDX-License-Identifier: GPL-3.0-only
import { splitLeadingModTags } from "./stat_patterns.js";

/**
 * Normalize numeric values and PoB2 `(min-max)` ranges inside an item mod line into `#`
 * for exact static template lookup on fixed-tag PoE2 uniques (NEVER used to guess rare rolls).
 */
export function normalizeUniqueModTemplate(line: string): string {
  const { body } = splitLeadingModTags(line.trim());
  return body
    .replace(/[+-]?\([+-]?\d+(?:\.\d+)?-[+-]?\d+(?:\.\d+)?\)/g, "#")
    .replace(/[+-]?\d+(?:\.\d+)?/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Curated 100% deterministic PoB2 v0.28.1 static `{tags:...}` mappings for high-frequency fixed
 * uniques (`Data/Uniques/*.lua`) so WeGame imports preserve Affinity-eligible `{tags:...}`
 * without ever guessing random rare/magic rolls.
 */
const BUILTIN_FIXED_UNIQUE_TAGS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  [
    "blueflame bracers",
    new Map([
      ["#% increased armour and energy shield", "{tags:defences,armour,energy_shield}"],
      ["# to maximum energy shield", "{tags:defences,energy_shield}"],
      [
        "#% to fire resistance",
        "{tags:elemental_resistance,fire_resistance,elemental,fire,resistance}",
      ],
      ["# to intelligence", "{tags:attribute}"],
      [
        "cold damage from hits also contributes to flammability and ignite magnitudes",
        "{tags:elemental,fire,ailment}",
      ],
    ]),
  ],
  [
    "foxshade",
    new Map([
      ["# to evasion rating", "{tags:defences,evasion}"],
      ["# to dexterity", "{tags:attribute}"],
      ["#% increased movement speed when on full life", "{tags:speed}"],
      ["#% increased evasion rating when on full life", "{tags:defences,evasion}"],
    ]),
  ],
  [
    "atziri's disdain",
    new Map([
      ["#% to maximum mana", "{tags:resource,mana}"],
      ["# to maximum mana", "{tags:resource,mana}"],
      ["# to intelligence", "{tags:attribute}"],
      ["#% increased rarity of items found", "{tags:drop}"],
      [
        "gain #% of maximum life as extra maximum energy shield",
        "{tags:defences,energy_shield,resource,life}",
      ],
    ]),
  ],
  [
    "hand of wisdom and action",
    new Map([
      ["# to dexterity", "{tags:attribute}"],
      ["# to intelligence", "{tags:attribute}"],
      [
        "adds # to # lightning damage to attacks per # intelligence",
        "{tags:elemental_damage,damage,elemental,lightning,attack}",
      ],
      ["#% increased attack speed per # dexterity", "{tags:attack,speed}"],
    ]),
  ],
  [
    "astramentis",
    new Map([
      ["# to all attributes", "{tags:attribute}"],
      ["# physical damage taken from attack hits", "{tags:physical,attack}"],
    ]),
  ],
  ["ingenuity", new Map([["#% increased bonuses gained from equipped rings", "{tags:jewellery}"]])],
  [
    "meginord's girdle",
    new Map([
      ["# to strength", "{tags:attribute}"],
      [
        "#% to cold resistance",
        "{tags:elemental_resistance,cold_resistance,elemental,cold,resistance}",
      ],
      ["#% increased flask life recovery rate", "{tags:resource,life,flask}"],
    ]),
  ],
]);

export type FixedUniqueTagMap = ReadonlyMap<string, ReadonlyMap<string, string | null>>;

const TAG_DIRECTIVE_RE = /\{tags:([a-z0-9_,]+)\}/i;

/**
 * Parse deterministic `{tags:...}` lines per unique title from PoB2 `Data/Uniques/*.lua` texts.
 * If a unique has two conflicting `{tags:...}` for the same normalized mod template, that key
 * is preserved with an explicit `null` conflict sentinel (fail-closed; never guess or fall back
 * to built-ins when engine data itself conflicts).
 */
export function parseFixedUniqueTagsFromLuaTexts(luaTexts: readonly string[]): FixedUniqueTagMap {
  const result = new Map<string, Map<string, string | null>>();
  for (const text of luaTexts) {
    let pos = 0;
    while (pos < text.length) {
      const start = text.indexOf("[[", pos);
      if (start < 0) break;
      const end = text.indexOf("]]", start + 2);
      if (end < 0) break;
      const block = text.slice(start + 2, end);
      pos = end + 2;

      const lines = block
        .split(/\r?\n/)
        .map((ln) => ln.trim())
        .filter((ln) => ln.length > 0);
      const title = lines[0]?.trim().toLowerCase();
      if (title === undefined || title.length === 0) continue;

      for (let i = 2; i < lines.length; i += 1) {
        const ln = lines[i];
        if (ln === undefined || !ln.includes("{tags:")) continue;
        const m = TAG_DIRECTIVE_RE.exec(ln);
        if (m?.[1] === undefined) continue;
        const tagToken = `{tags:${m[1]}}`;
        const tmpl = normalizeUniqueModTemplate(ln);
        if (tmpl.length === 0) continue;

        let uMap = result.get(title);
        if (uMap === undefined) {
          uMap = new Map<string, string | null>();
          result.set(title, uMap);
        }
        const existing = uMap.get(tmpl);
        if (existing === undefined) {
          uMap.set(tmpl, tagToken);
        } else if (existing !== tagToken) {
          // Ambiguous across variants -> preserve explicit null sentinel so we never guess or fall back.
          uMap.set(tmpl, null);
        }
      }
    }
  }

  return result;
}

/**
 * Deterministically restore a PoB2 `{tags:...}` prefix on a translated UNIQUE item's mod line
 * when an unambiguous static mapping exists for that unique title + normalized mod template.
 * Never touches rare/magic items, never overwrites existing `{tags:...}`, and never guesses rolls.
 */
export function restoreDeterministicFixedUniqueTags(
  uniqueTitleEn: string,
  renderedModLine: string,
  engineTagMap?: FixedUniqueTagMap | undefined,
): { readonly line: string; readonly restored: boolean } {
  const titleKey = uniqueTitleEn.trim().toLowerCase();
  if (titleKey.length === 0 || renderedModLine.includes("{tags:")) {
    return { line: renderedModLine, restored: false };
  }
  const tmpl = normalizeUniqueModTemplate(renderedModLine);
  if (tmpl.length === 0) {
    return { line: renderedModLine, restored: false };
  }
  const engineTitleMap = engineTagMap?.get(titleKey);
  let tagToken: string | null | undefined;
  if (engineTitleMap?.has(tmpl)) {
    tagToken = engineTitleMap.get(tmpl);
    if (tagToken === null) {
      return { line: renderedModLine, restored: false };
    }
  } else {
    tagToken = BUILTIN_FIXED_UNIQUE_TAGS.get(titleKey)?.get(tmpl);
  }
  if (tagToken === undefined || tagToken === null) {
    return { line: renderedModLine, restored: false };
  }
  const { tags, body } = splitLeadingModTags(renderedModLine);
  return { line: `${tags}${tagToken}${body}`, restored: true };
}
