// SPDX-License-Identifier: GPL-3.0-only

export interface ParsedStatToken {
  readonly key: string;
  readonly value: number;
  readonly hasNumber: boolean;
}

export interface QuestChoiceLike {
  readonly deltas: ReadonlyMap<string, number>;
}

export interface NormalizedQuestLike {
  readonly choices: readonly QuestChoiceLike[];
}

export const QUEST_STAT_EPS = 1e-6;

const STAT_NUM_RE = /([+-]?)(\d+(?:\.\d+)?)/;
const STAT_PLACEHOLDER_RE = /([+-]?)#/;
const REDUCED_PCT_RE = /^(\d+(?:\.\d+)?)%\s+reduced\s+(.+)$/i;
const PCT_INC_RED_PREFIX_RE = /^\s*[+-]?\d+(?:\.\d+)?%\s+(?:increased|reduced)\s+/i;
const MAX_ACHIEVABLE_SUMS_PER_KEY = 512;

const COMPOSITE_STAT_EXPANSIONS: ReadonlyMap<string, readonly string[]> = new Map([
  [
    "#% to all elemental resistances",
    ["#% to fire resistance", "#% to cold resistance", "#% to lightning resistance"],
  ],
  ["# to all attributes", ["# to strength", "# to dexterity", "# to intelligence"]],
]);

const ATOMIC_CANONICAL_TEMPLATES: ReadonlyMap<string, string> = new Map([
  ["#% to fire resistance", "+#% to Fire Resistance"],
  ["#% to cold resistance", "+#% to Cold Resistance"],
  ["#% to lightning resistance", "+#% to Lightning Resistance"],
  ["# to strength", "+# to Strength"],
  ["# to dexterity", "+# to Dexterity"],
  ["# to intelligence", "+# to Intelligence"],
]);

export function normalizeQuestStatText(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function quantizeSum(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

export function parseQuestStatAtoms(raw: string): {
  readonly tokens: readonly ParsedStatToken[];
  readonly isComposite: boolean;
} {
  const norm = normalizeQuestStatText(raw);
  if (norm.length === 0) {
    return { tokens: [], isComposite: false };
  }
  const red = REDUCED_PCT_RE.exec(norm);
  if (red?.[1] !== undefined && red[2] !== undefined) {
    const absVal = Number.parseFloat(red[1]);
    if (Number.isFinite(absVal) && absVal > QUEST_STAT_EPS) {
      return {
        tokens: [{ key: `#% increased ${red[2].toLowerCase()}`, value: -absVal, hasNumber: true }],
        isComposite: false,
      };
    }
    return { tokens: [], isComposite: false };
  }
  const m = STAT_NUM_RE.exec(norm);
  if (m === null || m[2] === undefined) {
    return {
      tokens: [{ key: norm.toLowerCase(), value: 1, hasNumber: false }],
      isComposite: false,
    };
  }
  const absVal = Number.parseFloat(m[2]);
  if (!Number.isFinite(absVal)) {
    return { tokens: [], isComposite: false };
  }
  const signedVal = m[1] === "-" ? -absVal : absVal;
  const template = `${norm.slice(0, m.index)}#${norm.slice(m.index + m[0].length)}`.toLowerCase();
  const expanded = COMPOSITE_STAT_EXPANSIONS.get(template);
  if (expanded !== undefined) {
    return {
      tokens: expanded.map((subKey) => ({ key: subKey, value: signedVal, hasNumber: true })),
      isComposite: true,
    };
  }
  return {
    tokens: [{ key: template, value: signedVal, hasNumber: true }],
    isComposite: false,
  };
}

export function parseMultiLineDeltas(text: string): {
  readonly deltas: Map<string, number>;
  readonly tokenCount: number;
} {
  const deltas = new Map<string, number>();
  let tokenCount = 0;
  for (const part of text.split(/\r?\n/)) {
    const { tokens } = parseQuestStatAtoms(part);
    for (const tok of tokens) {
      const next = (deltas.get(tok.key) ?? 0) + tok.value;
      if (Math.abs(next) > QUEST_STAT_EPS) {
        deltas.set(tok.key, next);
      } else {
        deltas.delete(tok.key);
      }
      tokenCount += 1;
    }
  }
  return { deltas, tokenCount };
}

function formatNumberValue(val: number): string {
  if (Math.abs(val - Math.round(val)) < QUEST_STAT_EPS) {
    return String(Math.round(val));
  }
  return String(Number(val.toFixed(4)));
}

export function formatRemainderLine(
  key: string,
  rem: number,
  posSample: string | undefined,
  negSample: string | undefined,
): string {
  if (key.startsWith("#% increased ")) {
    const preferred = rem < 0 ? (negSample ?? posSample) : (posSample ?? negSample);
    const rest =
      preferred !== undefined
        ? preferred.replace(PCT_INC_RED_PREFIX_RE, "")
        : key.slice("#% increased ".length);
    return rem < -QUEST_STAT_EPS
      ? `${formatNumberValue(-rem)}% reduced ${rest}`
      : `${formatNumberValue(rem)}% increased ${rest}`;
  }
  const sample = rem < 0 ? (negSample ?? posSample) : (posSample ?? negSample);
  const baseLine = sample ?? ATOMIC_CANONICAL_TEMPLATES.get(key) ?? key;
  const placeholder = STAT_PLACEHOLDER_RE.exec(baseLine);
  if (placeholder !== null) {
    const origSign = placeholder[1] ?? "";
    const signPrefix = rem < 0 ? "-" : origSign === "+" || origSign === "-" ? "+" : "";
    const absText = formatNumberValue(Math.abs(rem));
    return `${baseLine.slice(0, placeholder.index)}${signPrefix}${absText}${baseLine.slice(placeholder.index + placeholder[0].length)}`;
  }
  const m = STAT_NUM_RE.exec(baseLine);
  if (m === null) {
    return baseLine;
  }
  const origSign = m[1] ?? "";
  const signPrefix = rem < 0 ? "-" : origSign === "+" || origSign === "-" ? "+" : "";
  const absText = formatNumberValue(Math.abs(rem));
  return `${baseLine.slice(0, m.index)}${signPrefix}${absText}${baseLine.slice(m.index + m[0].length)}`;
}

/**
 * Compute per atomic stat key the exact set of non-zero subset sums achievable by `quests`.
 * Used to filter arbitrary user `customMods` lines before campaign quest attribution so
 * non-quest values (e.g. `125% increased Stun Threshold`, `+20 to Spirit`) never poison quests.
 */
export function computeAchievableQuestSums(
  quests: readonly NormalizedQuestLike[],
): Map<string, ReadonlySet<number>> {
  const perKeyQuestDeltas = new Map<string, Array<readonly number[]>>();
  for (const q of quests) {
    const keyMap = new Map<string, Set<number>>();
    for (const ch of q.choices) {
      for (const [k, d] of ch.deltas.entries()) {
        const set = keyMap.get(k) ?? new Set<number>([0]);
        set.add(quantizeSum(d));
        keyMap.set(k, set);
      }
    }
    for (const [k, set] of keyMap.entries()) {
      const list = perKeyQuestDeltas.get(k) ?? [];
      list.push([...set]);
      perKeyQuestDeltas.set(k, list);
    }
  }

  const out = new Map<string, ReadonlySet<number>>();
  for (const [k, questLists] of perKeyQuestDeltas.entries()) {
    let sums = new Set<number>([0]);
    for (const deltas of questLists) {
      const next = new Set<number>();
      for (const s of sums) {
        for (const d of deltas) {
          next.add(quantizeSum(s + d));
          if (next.size >= MAX_ACHIEVABLE_SUMS_PER_KEY) break;
        }
        if (next.size >= MAX_ACHIEVABLE_SUMS_PER_KEY) break;
      }
      sums = next;
    }
    sums.delete(0);
    if (sums.size > 0) {
      out.set(k, sums);
    }
  }
  return out;
}

export function isLineAttributableToQuests(
  atoms: ReadonlyMap<string, number>,
  achievableSumsByKey: ReadonlyMap<string, ReadonlySet<number>>,
): boolean {
  if (atoms.size === 0) {
    return false;
  }
  for (const [k, val] of atoms.entries()) {
    const allowed = achievableSumsByKey.get(k);
    if (allowed === undefined || !allowed.has(quantizeSum(val))) {
      return false;
    }
  }
  return true;
}
