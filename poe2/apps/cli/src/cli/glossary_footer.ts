// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  buildUniqueTitleLookupList,
  hasStrictTraditionalHan,
  indexUniqueZhCandidates,
  isPrototypePollutionKey,
  isRecord,
  readOptionalString,
  resolveCanonicalUniqueTitle,
  selectCanonicalUniqueCn,
} from "@pob4agents/core";
import { readCachedJsonFileSync } from "@pob4agents/game-store/gz-cache";
import { currentLang } from "../locale/locale_cfg.js";
import { GAME_TEXT_FIELD_KEYS, GENERIC_SKIP_TERMS } from "./glossary_stopwords.js";
import type { CliCommandContext } from "./types.js";

const MAX_TERMS_PER_LINE = 4;
const MAX_TOTAL_TERMS = 8;
const MAX_SCAN_DEPTH = 8;
const MAX_SCANNED_STRINGS = 1_000;
const MAX_SCANNED_CHARS = 32_000;

interface GlossaryEntry {
  readonly en: string;
  readonly cn: string;
  readonly priority: number;
}

interface TrieNode {
  readonly children: Map<string, TrieNode>;
  entry?: GlossaryEntry | undefined;
}

interface CompiledGlossaryTrie {
  readonly root: TrieNode;
}

const TRIE_CACHE = new Map<string, CompiledGlossaryTrie>();
const DATA_DIR_CACHE = new Map<string, string | null>();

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
  root: TrieNode,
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
  if (first === undefined) return;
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

function readOptionalGzJson(filePath: string): unknown {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    return readCachedJsonFileSync(filePath);
  } catch {
    return undefined;
  }
}

function hasDataMarker(dir: string): boolean {
  return fs.existsSync(path.join(dir, "wegame_cn_stat_patch.json.gz"));
}

function resolveGlossaryDataDir(options?: {
  readonly assetsDir?: string | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}): string | undefined {
  const explicit = options?.assetsDir?.trim() ?? "";
  const envDir = (options?.env ?? process.env).POB2_ASSETS_DIR?.trim() ?? "";
  const cwd = options?.cwd ?? "";
  const cacheKey = `${explicit}\0${envDir}\0${cwd}`;
  const cached = DATA_DIR_CACHE.get(cacheKey);
  if (cached !== undefined) {
    return cached ?? undefined;
  }

  let found: string | undefined;
  if (explicit.length > 0) {
    const resolved = path.resolve(cwd || process.cwd(), explicit);
    const dataSub = path.join(resolved, "data");
    if (hasDataMarker(dataSub)) found = dataSub;
    else if (hasDataMarker(resolved)) found = resolved;
  }
  if (found === undefined && envDir.length > 0) {
    const resolved = path.resolve(envDir);
    const dataSub = path.join(resolved, "data");
    if (hasDataMarker(dataSub)) found = dataSub;
    else if (hasDataMarker(resolved)) found = resolved;
  }
  if (found === undefined) {
    try {
      const realExec = fs.realpathSync(process.execPath);
      const execDir = path.dirname(realExec);
      for (const cand of [
        path.join(execDir, "assets", "ssot", "data"),
        path.resolve(execDir, "..", "assets", "ssot", "data"),
      ]) {
        if (hasDataMarker(cand)) {
          found = cand;
          break;
        }
      }
    } catch {
      // Ignore execPath resolution issues in minimal sandboxes.
    }
  }
  if (found === undefined) {
    const argvDir =
      typeof process.argv[1] === "string" && process.argv[1].length > 0
        ? path.dirname(process.argv[1])
        : "";
    const searchRoots = [cwd || process.cwd(), argvDir].filter((s) => s.length > 0);
    for (const start of searchRoots) {
      let cur = path.resolve(start);
      for (let i = 0; i < 8; i += 1) {
        const direct = path.join(cur, "assets", "data");
        if (hasDataMarker(direct)) {
          found = direct;
          break;
        }
        const poe2Sub = path.join(cur, "poe2", "assets", "data");
        if (hasDataMarker(poe2Sub)) {
          found = poe2Sub;
          break;
        }
        const parent = path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
      if (found !== undefined) break;
    }
  }
  DATA_DIR_CACHE.set(cacheKey, found ?? null);
  return found;
}

function readStringRecord(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.assign(Object.create(null), {});
  if (!isRecord(raw)) {
    return out;
  }
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" && !isPrototypePollutionKey(k)) {
      out[k] = v;
    }
  }
  return out;
}

function populateTrieFromDataDir(root: TrieNode, dataDir: string): void {
  const patch = readOptionalGzJson(path.join(dataDir, "wegame_cn_stat_patch.json.gz"));
  const zhToUnique = isRecord(patch) ? readStringRecord(patch.zh_to_unique) : {};
  const uniqueZhBuckets = indexUniqueZhCandidates(zhToUnique);
  const knownUniqueTitlesByLength = buildUniqueTitleLookupList(zhToUnique);

  if (isRecord(patch)) {
    if (isRecord(patch.static_en_to_cn)) {
      for (const [en, cn] of Object.entries(patch.static_en_to_cn)) {
        if (typeof cn === "string") {
          insertGlossaryTerm(root, en, cn, en.startsWith("Omen of ") ? 1 : 2, false);
        }
      }
    }
    if (isRecord(patch.base_en_to_cn)) {
      for (const [en, cn] of Object.entries(patch.base_en_to_cn)) {
        if (typeof cn === "string") {
          insertGlossaryTerm(root, en, cn, 8, false);
        }
      }
    }
  }

  const wegame = readOptionalGzJson(path.join(dataDir, "wegame_runes_gems.json.gz"));
  if (isRecord(wegame)) {
    if (Array.isArray(wegame.gems)) {
      for (const row of wegame.gems) {
        if (Array.isArray(row) && typeof row[0] === "string" && typeof row[6] === "string") {
          insertGlossaryTerm(root, row[0], row[6], 5, true);
        }
      }
    }
    if (Array.isArray(wegame.runes)) {
      for (const row of wegame.runes) {
        if (Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string") {
          insertGlossaryTerm(root, row[0], row[1], 6, false);
        }
      }
    }
  }

  const ri = readOptionalGzJson(path.join(dataDir, "rune_instill_catalog.json.gz"));
  if (isRecord(ri)) {
    if (Array.isArray(ri.instills)) {
      for (const item of ri.instills) {
        if (isRecord(item)) {
          insertGlossaryTerm(
            root,
            readOptionalString(item, "name") ?? "",
            readOptionalString(item, "zh_cn") ?? "",
            4,
            true,
          );
        }
      }
    }
    if (Array.isArray(ri.runes)) {
      for (const item of ri.runes) {
        if (isRecord(item)) {
          insertGlossaryTerm(
            root,
            readOptionalString(item, "name") ?? "",
            readOptionalString(item, "zh_cn") ?? "",
            6,
            false,
          );
        }
      }
    }
  }

  const refUniqueCnByLow = new Map<string, string>();
  const ref = readOptionalGzJson(path.join(dataDir, "poe2db_reference.json.gz"));
  if (isRecord(ref) && Array.isArray(ref.entries)) {
    for (const item of ref.entries) {
      if (!isRecord(item)) continue;
      const kind = readOptionalString(item, "kind") ?? "";
      const name = readOptionalString(item, "name") ?? "";
      const nameZh = readOptionalString(item, "nameZh") ?? "";
      if (kind === "unique") {
        const title = resolveCanonicalUniqueTitle(name, knownUniqueTitlesByLength);
        const { cn } = selectCanonicalUniqueCn(nameZh, uniqueZhBuckets.get(title.toLowerCase()));
        if (cn !== null) {
          refUniqueCnByLow.set(title.toLowerCase(), cn);
          insertGlossaryTerm(root, title, cn, 2, true);
          if (title !== name) {
            insertGlossaryTerm(root, name, cn, 2, true);
          }
        }
      } else if (kind === "keystone" || kind === "ascendancy") {
        insertGlossaryTerm(root, name, nameZh, 4, true);
      } else if (kind === "keyword") {
        insertGlossaryTerm(root, name, nameZh, 9, false);
      }
    }
  }

  // Deterministic unique fallback from zh_to_unique (never depends on Object.entries key order)
  for (const [low, bucket] of uniqueZhBuckets) {
    const { cn } = selectCanonicalUniqueCn(refUniqueCnByLow.get(low), bucket);
    if (cn !== null) {
      insertGlossaryTerm(root, bucket.en, cn, 3, true);
    }
  }

  const aff = readOptionalGzJson(path.join(dataDir, "affinity_catalog.json.gz"));
  if (isRecord(aff) && Array.isArray(aff.entries)) {
    for (const item of aff.entries) {
      if (!isRecord(item)) continue;
      insertGlossaryTerm(
        root,
        readOptionalString(item, "nameEn") ?? "",
        readOptionalString(item, "nameCn") ?? "",
        7,
        false,
      );
    }
  }
}

function getCompiledGlossaryTrie(dataDir: string): CompiledGlossaryTrie {
  const cached = TRIE_CACHE.get(dataDir);
  if (cached !== undefined) {
    return cached;
  }
  const root: TrieNode = { children: new Map() };
  populateTrieFromDataDir(root, dataDir);
  const compiled: CompiledGlossaryTrie = { root };
  TRIE_CACHE.set(dataDir, compiled);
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
      if (inTargetedField) pushString(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (collected.length >= MAX_SCANNED_STRINGS || totalChars >= MAX_SCANNED_CHARS) break;
        walk(item, depth + 1, inTargetedField);
      }
      return;
    }
    if (isRecord(value)) {
      for (const [k, v] of Object.entries(value)) {
        if (collected.length >= MAX_SCANNED_STRINGS || totalChars >= MAX_SCANNED_CHARS) break;
        const targeted = inTargetedField || GAME_TEXT_FIELD_KEYS.has(k);
        walk(v, depth + 1, targeted);
      }
    }
  };

  walk(payload, 0, false);
  return collected;
}

export function extractContextualGlossaryTerms(
  payload: Readonly<Record<string, unknown>>,
  markdownText: string,
  assetsDir?: string | undefined,
): readonly GlossaryEntry[] {
  if (payload.kind === "translate") {
    return [];
  }
  const texts = collectTargetedGameTexts(payload);
  if (texts.length === 0) {
    return [];
  }
  const dataDir = resolveGlossaryDataDir({ assetsDir });
  if (dataDir === undefined) {
    return [];
  }
  const trie = getCompiledGlossaryTrie(dataDir);
  if (trie.root.children.size === 0) {
    return [];
  }

  const hits: GlossaryEntry[] = [];
  const seenEn = new Set<string>();

  for (const text of texts) {
    const tokens = tokenizeAsciiWords(text);
    for (let i = 0; i < tokens.length; i += 1) {
      const firstTok = tokens[i];
      if (firstTok === undefined) continue;
      const firstNode = trie.root.children.get(firstTok);
      if (firstNode === undefined) continue;
      let node: TrieNode = firstNode;

      let bestMatch: GlossaryEntry | undefined = node.entry;
      let bestEnd = i;
      for (let j = i + 1; j < tokens.length && j - i < 6; j += 1) {
        const nextTok = tokens[j];
        if (nextTok === undefined) break;
        const nextNode: TrieNode | undefined = node.children.get(nextTok);
        if (nextNode === undefined) break;
        node = nextNode;
        if (node.entry !== undefined) {
          bestMatch = node.entry;
          bestEnd = j;
        }
      }

      if (bestMatch !== undefined) {
        if (
          !seenEn.has(bestMatch.en) &&
          markdownText.includes(bestMatch.en) &&
          !markdownText.includes(bestMatch.cn)
        ) {
          seenEn.add(bestMatch.en);
          hits.push(bestMatch);
          if (hits.length >= MAX_TOTAL_TERMS) {
            return hits;
          }
        }
        i = bestEnd;
      }
    }
  }
  return hits;
}

export function formatContextualGlossaryFooter(hits: readonly GlossaryEntry[]): string {
  if (hits.length === 0) {
    return "";
  }
  const capped = hits.slice(0, MAX_TOTAL_TERMS);
  const lines: string[] = [];
  for (let i = 0; i < capped.length; i += MAX_TERMS_PER_LINE) {
    const chunk = capped
      .slice(i, i + MAX_TERMS_PER_LINE)
      .map((h) => `${h.en}=${h.cn}`)
      .join(" · ");
    lines.push(`[国服官译锚定] ${chunk}`);
  }
  return lines.join("\n");
}

/**
 * Append a 1-2 line `[国服官译锚定]` contextual glossary footer to human-readable Markdown output
 * in `zh-CN` mode when targeted game-text payload fields contain residual untranslated English
 * proper nouns that still appear in the rendered Markdown without their official CN name.
 * Never alters `--json`, `en`, or `zh-TW` outputs, and never mutates original red-text/unique text.
 */
export function maybeAppendGlossaryFooter(
  ctx: CliCommandContext,
  payload: Readonly<Record<string, unknown>>,
  markdownText: string,
): string {
  if (ctx.flags.json || markdownText.trim().length === 0) {
    return markdownText;
  }
  let lang = "en";
  try {
    lang = currentLang(ctx.runtimeDir, ctx.env);
  } catch {
    return markdownText;
  }
  if (lang !== "zh-CN") {
    return markdownText;
  }
  const dataDir = resolveGlossaryDataDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  if (dataDir === undefined) {
    return markdownText;
  }
  const hits = extractContextualGlossaryTerms(payload, markdownText, dataDir);
  if (hits.length === 0) {
    return markdownText;
  }
  const footer = formatContextualGlossaryFooter(hits);
  const body = markdownText.endsWith("\n") ? markdownText.slice(0, -1) : markdownText;
  return `${body}\n${footer}`;
}
