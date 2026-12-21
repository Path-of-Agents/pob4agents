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
// Input to both regexes is pre-normalized via normalizeQuestStatText (trimmed, single spaces),
// eliminating overlapping whitespace quantifiers (CodeQL polynomial ReDoS guard).
const REDUCED_PCT_RE = /^(\d+(?:\.\d+)?)% reduced (\S.*)$/i;
const PCT_INC_RED_PREFIX_RE = /^[+-]?\d+(?:\.\d+)?% (?:increased|reduced) /i;
const MAX_ACHIEVABLE_SUMS_PER_KEY = 512;
const MAX_COMPOSITE_WITNESS_NODES = 2_000;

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
        ? normalizeQuestStatText(preferred).replace(PCT_INC_RED_PREFIX_RE, "")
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

function hasJointQuestWitness(
  atoms: ReadonlyMap<string, number>,
  quests: readonly NormalizedQuestLike[],
): boolean {
  const keys = [...atoms.keys()];
  const kCount = keys.length;
  const targets = new Float64Array(kCount);
  const keyIdx = new Map<string, number>();
  for (let i = 0; i < kCount; i += 1) {
    const k = keys[i];
    if (k !== undefined) {
      keyIdx.set(k, i);
      targets[i] = atoms.get(k) ?? 0;
    }
  }

  // Keep only quests that can alter at least one target atom key.
  const relevant: Array<Array<ReadonlyArray<readonly [number, number]>>> = [];
  for (const q of quests) {
    const seen = new Set<string>();
    const options: Array<ReadonlyArray<readonly [number, number]>> = [];
    let touchesTarget = false;
    for (const ch of q.choices) {
      const pairs: Array<readonly [number, number]> = [];
      for (const [k, d] of ch.deltas.entries()) {
        const ki = keyIdx.get(k);
        if (ki !== undefined && Math.abs(d) > QUEST_STAT_EPS) {
          pairs.push([ki, d]);
          touchesTarget = true;
        }
      }
      const sig = pairs.map(([i, v]) => `${i}:${quantizeSum(v)}`).join(",");
      if (!seen.has(sig)) {
        seen.add(sig);
        options.push(pairs);
      }
    }
    if (touchesTarget) {
      relevant.push(options);
    }
  }

  const n = relevant.length;
  const suffixMin: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(kCount));
  const suffixMax: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(kCount));
  for (let i = n - 1; i >= 0; i -= 1) {
    const opts = relevant[i] ?? [];
    const cMin = suffixMin[i];
    const cMax = suffixMax[i];
    const nMin = suffixMin[i + 1];
    const nMax = suffixMax[i + 1];
    if (!cMin || !cMax || !nMin || !nMax) continue;
    for (let ki = 0; ki < kCount; ki += 1) {
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (const pairs of opts) {
        let d = 0;
        for (const [idx, val] of pairs) {
          if (idx === ki) {
            d = val;
            break;
          }
        }
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
      cMin[ki] = (nMin[ki] ?? 0) + (Number.isFinite(lo) ? lo : 0);
      cMax[ki] = (nMax[ki] ?? 0) + (Number.isFinite(hi) ? hi : 0);
    }
  }

  const acc = new Float64Array(kCount);
  let visited = 0;
  const dfs = (step: number): boolean => {
    if (visited >= MAX_COMPOSITE_WITNESS_NODES) return false;
    visited += 1;
    if (step === n) {
      for (let ki = 0; ki < kCount; ki += 1) {
        if (Math.abs((targets[ki] ?? 0) - (acc[ki] ?? 0)) > QUEST_STAT_EPS) return false;
      }
      return true;
    }
    const opts = relevant[step] ?? [];
    const sMin = suffixMin[step + 1];
    const sMax = suffixMax[step + 1];
    for (const pairs of opts) {
      for (const [ki, d] of pairs) acc[ki] = (acc[ki] ?? 0) + d;
      let feasible = true;
      if (sMin !== undefined && sMax !== undefined) {
        for (let ki = 0; ki < kCount; ki += 1) {
          const need = (targets[ki] ?? 0) - (acc[ki] ?? 0);
          if (need < (sMin[ki] ?? 0) - QUEST_STAT_EPS || need > (sMax[ki] ?? 0) + QUEST_STAT_EPS) {
            feasible = false;
            break;
          }
        }
      }
      if (feasible && dfs(step + 1)) {
        return true;
      }
      for (const [ki, d] of pairs) acc[ki] = (acc[ki] ?? 0) - d;
    }
    return false;
  };

  return dfs(0);
}

export function isLineAttributableToQuests(
  atoms: ReadonlyMap<string, number>,
  achievableSumsByKey: ReadonlyMap<string, ReadonlySet<number>>,
  jointWitnessQuests?: readonly NormalizedQuestLike[] | undefined,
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
  if (jointWitnessQuests !== undefined && atoms.size > 1) {
    return hasJointQuestWitness(atoms, jointWitnessQuests);
  }
  return true;
}

export function canCoverQuestDeltas(
  deltas: ReadonlyMap<string, number>,
  remainingTarget: ReadonlyMap<string, number>,
): boolean {
  if (deltas.size === 0) return false;
  for (const [k, d] of deltas.entries()) {
    const avail = remainingTarget.get(k) ?? 0;
    if (d > QUEST_STAT_EPS && avail < d - QUEST_STAT_EPS) return false;
    if (d < -QUEST_STAT_EPS && avail > d + QUEST_STAT_EPS) return false;
  }
  return true;
}

export function deductQuestDeltas(
  deltas: ReadonlyMap<string, number>,
  targetTotals: Map<string, number>,
  posBudgetByKey: Map<string, number>,
  negBudgetByKey: Map<string, number>,
): void {
  for (const [k, d] of deltas.entries()) {
    targetTotals.set(k, (targetTotals.get(k) ?? 0) - d);
    if (d > QUEST_STAT_EPS) {
      posBudgetByKey.set(k, Math.max(0, (posBudgetByKey.get(k) ?? 0) - d));
    } else if (d < -QUEST_STAT_EPS) {
      negBudgetByKey.set(k, Math.min(0, (negBudgetByKey.get(k) ?? 0) - d));
    }
  }
}
