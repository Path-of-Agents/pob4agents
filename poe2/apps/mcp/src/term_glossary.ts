// SPDX-License-Identifier: GPL-3.0-only
import { hasStrictTraditionalHan, isPrototypePollutionKey, isRecord } from "@pob4agents/core";
import {
  exportTranslateCatalog,
  type GameDataStore,
  getGameDataStore,
  type TranslateDomain,
} from "@pob4agents/game-store";
import { z } from "zod";

export const MCP_LANG_VALUES = ["zh-CN", "zh-TW", "en"] as const;
export type McpLang = (typeof MCP_LANG_VALUES)[number];
export const MCP_LANG_SCHEMA = z.enum(MCP_LANG_VALUES);

export const MCP_LANG_DESCRIPTION =
  "Optional response language ('zh-CN', 'zh-TW', or 'en'; defaults to existing server behavior without silently converting zh-TW to simplified Chinese)." as const;

export const MAX_MCP_TERM_GLOSSARY_ENTRIES = 12 as const;

const MAX_SCAN_DEPTH = 8;
const MAX_SCANNED_STRINGS = 1_000;
const MAX_SCANNED_CHARS = 32_000;

export interface TermGlossaryEntry {
  readonly en: string;
  readonly cn: string;
}

interface GlossaryTrieEntry {
  readonly en: string;
  readonly cn: string;
  readonly priority: number;
}

interface GlossaryTrieNode {
  readonly children: Map<string, GlossaryTrieNode>;
  entry?: GlossaryTrieEntry | undefined;
}

interface CompiledMcpGlossaryTrie {
  readonly root: GlossaryTrieNode;
}

const DOMAIN_GLOSSARY_PRIORITY: Readonly<Record<TranslateDomain, number>> = {
  omen: 1,
  currency: 2,
  unique: 2,
  passive: 4,
  gem: 5,
  rune: 6,
  affinity: 7,
  base: 8,
  keyword: 9,
  stat: 10,
};

const SINGLE_WORD_ALLOWED_DOMAINS: ReadonlySet<TranslateDomain> = new Set([
  "gem",
  "unique",
  "passive",
]);

/**
 * Targeted payload game-text field names scanned for residual untranslated English proper nouns.
 * Deliberately excludes raw XML/codes, file paths, URLs, error codes, and generic metadata keys.
 */
const GAME_TEXT_FIELD_KEYS: ReadonlySet<string> = new Set([
  "line",
  "lines",
  "rawText",
  "mods",
  "stats",
  "implicits",
  "explicitMods",
  "implicitMods",
  "craftedMods",
  "fracturedMods",
  "enchantMods",
  "runeMods",
  "poe2LiveRule",
  "action",
  "omens",
  "onMiss",
  "recoveryAction",
  "lever",
  "effect",
  "summary",
  "description",
  "redText",
  "redTextLines",
  "unverifiedLines",
  "flaggedLines",
  "affixLine",
  "statText",
  "sourceName",
  "baseType",
  "baseName",
  "itemName",
  "name",
  "base",
]);

/** Generic English game words that must never be emitted as glossary footnotes. */
const GENERIC_SKIP_TERMS: ReadonlySet<string> = new Set(
  [
    "Active|Ailment|Amulet|Area Damage|Armour|Attack|Attack Damage|Attack Speed",
    "Attribute|Attributes|Aura|Base|Belt|Bleed|Bleeding|Blind|Block|Block Chance",
    "Body Armour|Boots|Bow|Buff|Cast Speed|Catalyst|Chaos|Chaos Damage|Chaos Resistance",
    "Charge|Charm|Chill|Chilled|Claw|Cold|Cold Damage|Cold Resistance|Companion",
    "Corrupted|Crafted|Critical|Critical Damage|Critical Hit|Critical Strike|Curse",
    "Dagger|Damage|Debuff|Desecrated|Dexterity|Dodge|Duration|Elemental",
    "Elemental Damage|Elemental Resistance|Endurance|Energy Shield|Essence|Evasion",
    "Explicit|Fire|Fire Damage|Fire Resistance|Flail|Flask|Focus|Fractured|Freeze",
    "Frenzy|Frozen|Gloves|Helmet|Herald|Hit|Ignite|Ignited|Implicit|Intelligence",
    "Item|Jewel|Keystone|Leech|Level|Life|Life Leech|Light|Lightning|Lightning Damage",
    "Lightning Resistance|Mace|Magic|Mana|Mana Leech|Mark|Maximum Life|Maximum Mana",
    "Melee|Melee Damage|Mine|Minion|Mirrored|Modifier|Movement Speed|Normal|Notable",
    "Omen|Passive|Physical|Physical Damage|Poison|Poisoned|Power|Prefix|Presence",
    "Projectile|Projectile Damage|Quality|Quarterstaff|Quiver|Radius|Rage|Rare|Relic",
    "Resistance|Ring|Rune|Sanctified|Sceptre|Shield|Shock|Shocked|Skill|Socket|Spear",
    "Spectre|Spell|Spell Damage|Spirit|Staff|Strength|Stun|Stunned|Suffix|Support",
    "Sword|Tablet|Tier|Totem|Trap|Trigger|Unique|Wand|Warcry|Waystone|Weapon",
  ]
    .join("|")
    .split("|"),
);

const TRIE_BY_STORE = new WeakMap<GameDataStore, CompiledMcpGlossaryTrie>();

export function isChineseTermGlossaryEnabled(lang?: McpLang | undefined): boolean {
  return lang === undefined || lang === "zh-CN";
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTokenChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 39 || code === 45;
}

/** O(n) zero-regex ASCII word tokenizer preserving exact case for word-boundary trie lookup. */
function tokenizeAsciiWords(text: string): string[] {
  const tokens: string[] = [];
  let start = -1;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (isTokenChar(code)) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      tokens.push(text.slice(start, i));
      start = -1;
    }
  }
  if (start !== -1) {
    tokens.push(text.slice(start));
  }
  return tokens;
}

function insertGlossaryTerm(
  root: GlossaryTrieNode,
  enRaw: string,
  cnRaw: string,
  priority: number,
  allowSingleWord: boolean,
): void {
  const en = enRaw.trim();
  const cn = cnRaw.trim();
  if (
    en.length < 6 ||
    cn.length === 0 ||
    cn === en ||
    isPrototypePollutionKey(en) ||
    GENERIC_SKIP_TERMS.has(en) ||
    hasStrictTraditionalHan(cn)
  ) {
    return;
  }
  const tokens = tokenizeAsciiWords(en);
  if (tokens.length === 0 || tokens.length > 6) {
    return;
  }
  const first = tokens[0];
  if (first === undefined) {
    return;
  }
  const firstCode = first.charCodeAt(0);
  if (firstCode < 65 || firstCode > 90) {
    return;
  }
  if (tokens.length === 1 && (!allowSingleWord || first.length < 7)) {
    return;
  }
  let node = root;
  for (const tok of tokens) {
    let next = node.children.get(tok);
    if (next === undefined) {
      next = { children: new Map() };
      node.children.set(tok, next);
    }
    node = next;
  }
  if (node.entry === undefined || priority < node.entry.priority) {
    node.entry = { en, cn, priority };
  }
}

function getCompiledGlossaryTrie(assetsDir?: string | undefined): CompiledMcpGlossaryTrie | null {
  let store: GameDataStore;
  try {
    store = getGameDataStore(assetsDir !== undefined ? { assetsDir } : {});
  } catch {
    return null;
  }
  const cached = TRIE_BY_STORE.get(store);
  if (cached !== undefined) {
    return cached;
  }

  const root: GlossaryTrieNode = { children: new Map() };
  try {
    const exported = exportTranslateCatalog(store, {
      includeUnobtainable: false,
      includeStats: false,
    });
    for (const entry of Object.values(exported.entries)) {
      if (entry.cn === null || entry.cn.length === 0) {
        continue;
      }
      const priority = DOMAIN_GLOSSARY_PRIORITY[entry.domain];
      const allowSingleWord = SINGLE_WORD_ALLOWED_DOMAINS.has(entry.domain);
      insertGlossaryTerm(root, entry.en, entry.cn, priority, allowSingleWord);
    }
  } catch {
    return null;
  }

  const compiled: CompiledMcpGlossaryTrie = { root };
  TRIE_BY_STORE.set(store, compiled);
  return compiled;
}

function collectTargetedGameTexts(payload: Readonly<Record<string, unknown>>): string[] {
  const collected: string[] = [];
  let totalChars = 0;

  const pushString = (val: string): void => {
    if (
      val.length === 0 ||
      collected.length >= MAX_SCANNED_STRINGS ||
      totalChars >= MAX_SCANNED_CHARS
    ) {
      return;
    }
    collected.push(val);
    totalChars += val.length;
  };

  const walk = (value: unknown, depth: number, inTargetedField: boolean): void => {
    if (
      depth > MAX_SCAN_DEPTH ||
      collected.length >= MAX_SCANNED_STRINGS ||
      totalChars >= MAX_SCANNED_CHARS
    ) {
      return;
    }
    if (typeof value === "string") {
      if (inTargetedField) {
        pushString(value);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (collected.length >= MAX_SCANNED_STRINGS || totalChars >= MAX_SCANNED_CHARS) {
          break;
        }
        walk(item, depth + 1, inTargetedField);
      }
      return;
    }
    if (isRecord(value)) {
      for (const [key, val] of Object.entries(value)) {
        if (collected.length >= MAX_SCANNED_STRINGS || totalChars >= MAX_SCANNED_CHARS) {
          break;
        }
        if (key === "termGlossary" || key === "agent_rules") {
          continue;
        }
        const targeted = inTargetedField || GAME_TEXT_FIELD_KEYS.has(key);
        walk(val, depth + 1, targeted);
      }
    }
  };

  walk(payload, 0, false);
  return collected;
}

export interface ExtractMcpTermGlossaryOptions {
  readonly lang?: McpLang | undefined;
  readonly assetsDir?: string | undefined;
  readonly maxEntries?: number | undefined;
  readonly serializedPayload?: string | undefined;
}

/**
 * Scan targeted game-text fields of an MCP response payload for residual untranslated English
 * proper nouns using the official `@pob4agents/game-store` CN catalog, returning a deduplicated
 * bounded list (`<= 12`) in `zh-CN` / default mode. Returns `[]` in `en` and `zh-TW` modes.
 */
export function extractMcpTermGlossary(
  payload: Readonly<Record<string, unknown>>,
  options: ExtractMcpTermGlossaryOptions = {},
): readonly TermGlossaryEntry[] {
  if (!isChineseTermGlossaryEnabled(options.lang)) {
    return [];
  }
  if (payload.kind === "translate") {
    return [];
  }
  const maxEntries = Math.max(
    0,
    Math.min(MAX_MCP_TERM_GLOSSARY_ENTRIES, options.maxEntries ?? MAX_MCP_TERM_GLOSSARY_ENTRIES),
  );
  if (maxEntries === 0) {
    return [];
  }

  const texts = collectTargetedGameTexts(payload);
  if (texts.length === 0) {
    return [];
  }

  const trie = getCompiledGlossaryTrie(options.assetsDir);
  if (trie === null || trie.root.children.size === 0) {
    return [];
  }

  const existingPayloadText = options.serializedPayload ?? JSON.stringify(payload);
  const hits: TermGlossaryEntry[] = [];
  const seenEn = new Set<string>();

  for (const text of texts) {
    const tokens = tokenizeAsciiWords(text);
    for (let i = 0; i < tokens.length; i += 1) {
      const firstTok = tokens[i];
      if (firstTok === undefined) continue;
      const firstNode = trie.root.children.get(firstTok);
      if (firstNode === undefined) continue;
      let node: GlossaryTrieNode = firstNode;

      let bestMatch: GlossaryTrieEntry | undefined = node.entry;
      let bestEnd = i;
      for (let j = i + 1; j < tokens.length && j - i < 6; j += 1) {
        const nextTok = tokens[j];
        if (nextTok === undefined) break;
        const nextNode: GlossaryTrieNode | undefined = node.children.get(nextTok);
        if (nextNode === undefined) break;
        node = nextNode;
        if (node.entry !== undefined) {
          bestMatch = node.entry;
          bestEnd = j;
        }
      }

      if (bestMatch !== undefined) {
        if (!seenEn.has(bestMatch.en) && !existingPayloadText.includes(bestMatch.cn)) {
          seenEn.add(bestMatch.en);
          hits.push({ en: bestMatch.en, cn: bestMatch.cn });
          if (hits.length >= maxEntries) {
            return hits;
          }
        }
        i = bestEnd;
      }
    }
  }
  return hits;
}
