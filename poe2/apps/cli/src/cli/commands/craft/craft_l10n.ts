// SPDX-License-Identifier: GPL-3.0-only
import type { ModPoolEngine } from "@pob4agents/craft";

export interface CraftDisplayContext {
  readonly engine?: ModPoolEngine | undefined;
  readonly lang?: string | undefined;
}

const PROSE_PAIRS_CACHE = new WeakMap<ModPoolEngine, readonly (readonly [string, string])[]>();

export function isCnCraftDisplay(lang: string | undefined): boolean {
  return lang === "zh-CN";
}

function isAsciiWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 39
  );
}

function getSortedStaticPairs(engine: ModPoolEngine): readonly (readonly [string, string])[] {
  const cached = PROSE_PAIRS_CACHE.get(engine);
  if (cached !== undefined) {
    return cached;
  }
  const pairs: Array<readonly [string, string]> = [];
  for (const [en, cn] of engine.store.l10n.cnTerms.staticEnToCn) {
    if (en.length >= 6 && cn.length > 0 && cn !== en) {
      pairs.push([en, cn]);
    }
  }
  pairs.sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
  PROSE_PAIRS_CACHE.set(engine, pairs);
  return pairs;
}

export function formatCraftBaseDisplay(baseName: string, display?: CraftDisplayContext): string {
  if (display?.engine === undefined || !isCnCraftDisplay(display.lang)) {
    return baseName;
  }
  return display.engine.store.l10n.lookupBaseCn(baseName) ?? baseName;
}

export function formatCraftTermDisplay(termName: string, display?: CraftDisplayContext): string {
  if (display?.engine === undefined || !isCnCraftDisplay(display.lang)) {
    return termName;
  }
  const engine = display.engine;
  const direct = engine.store.l10n.lookupTermCn(termName);
  if (direct !== undefined) {
    return direct;
  }
  if (termName.includes(" + ")) {
    return termName
      .split(" + ")
      .map((part) => engine.store.l10n.lookupTermCn(part.trim()) ?? part.trim())
      .join(" + ");
  }
  return termName;
}

export function formatCraftActionProse(text: string, display?: CraftDisplayContext): string {
  if (display?.engine === undefined || !isCnCraftDisplay(display.lang) || text.length === 0) {
    return text;
  }
  let out = text;
  for (const [en, cn] of getSortedStaticPairs(display.engine)) {
    let idx = out.indexOf(en);
    while (idx !== -1) {
      const beforeOk = idx === 0 || !isAsciiWordChar(out.charCodeAt(idx - 1));
      const afterIdx = idx + en.length;
      const afterOk = afterIdx === out.length || !isAsciiWordChar(out.charCodeAt(afterIdx));
      if (beforeOk && afterOk) {
        out = `${out.slice(0, idx)}${cn}${out.slice(afterIdx)}`;
        idx = out.indexOf(en, idx + cn.length);
      } else {
        idx = out.indexOf(en, idx + 1);
      }
    }
  }
  return out;
}
