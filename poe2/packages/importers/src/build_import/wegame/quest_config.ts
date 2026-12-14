// SPDX-License-Identifier: GPL-3.0-only
import {
  computeAchievableQuestSums,
  formatRemainderLine,
  isLineAttributableToQuests,
  normalizeQuestStatText,
  parseMultiLineDeltas,
  parseQuestStatAtoms,
  QUEST_STAT_EPS,
} from "./quest_atoms.js";

export interface QuestRewardSpecInput {
  readonly configKey: string | null;
  readonly useConfig?: boolean | undefined;
  readonly isPermanent?: boolean | undefined;
  readonly stat?: string | undefined;
  readonly reward?: string | undefined;
  readonly options?: readonly string[] | undefined;
  readonly hasOptions?: boolean | undefined;
}

export interface QuestStatMatchOptions {
  /**
   * Optional candidate lines from user `customMods`. Each line is checked against exact achievable
   * campaign quest subset sums before entering the solver pool; unattributable lines are preserved
   * in `remainingCustomMods` without poisoning valid quest matches.
   */
  readonly filteredCustomModLines?: readonly string[] | undefined;
}

export interface QuestStatMatchResult {
  readonly booleanEntries: ReadonlyArray<readonly [string, boolean]>;
  readonly optionEntries: ReadonlyArray<readonly [string, string]>;
  readonly matchedKeys: ReadonlySet<string>;
  readonly remainingCustomMods: readonly string[];
}

interface IncomingLineRecord {
  readonly line: string;
  readonly atoms: ReadonlyMap<string, number>;
  readonly pooled: boolean;
}

interface QuestChoice {
  readonly choiceValue: boolean | string;
  readonly matched: boolean;
  readonly tokenCount: number;
  readonly deltas: ReadonlyMap<string, number>;
}

interface NormalizedQuest {
  readonly originalIdx: number;
  readonly configKey: string;
  readonly isOption: boolean;
  readonly choices: readonly QuestChoice[];
}

const EPS = QUEST_STAT_EPS;
const MAX_COMPONENT_NODES = 20_000;
const EMPTY_DELTAS: ReadonlyMap<string, number> = new Map();

function buildRawNormalizedQuests(
  activeQuests: readonly QuestRewardSpecInput[],
): NormalizedQuest[] {
  const rawQuests: NormalizedQuest[] = [];
  for (let i = 0; i < activeQuests.length; i += 1) {
    const q = activeQuests[i];
    if (q === undefined) continue;
    const configKey = q.configKey?.trim() ?? "";
    const options = q.options ?? [];
    const isOption = options.length > 0 || q.hasOptions === true;
    const choices: QuestChoice[] = [];
    if (!isOption) {
      const { deltas, tokenCount } = parseMultiLineDeltas(q.stat ?? q.reward ?? "");
      if (deltas.size > 0) {
        choices.push({ choiceValue: true, matched: true, tokenCount, deltas });
      }
      choices.push({ choiceValue: false, matched: false, tokenCount: 0, deltas: EMPTY_DELTAS });
    } else {
      const fallbackStat = (q.stat ?? q.reward ?? "").trim();
      const effectiveOptions =
        options.length > 0 ? options : fallbackStat.length > 0 ? [fallbackStat] : [];
      const parsedOpts = effectiveOptions
        .map((opt, idx) => ({ opt, idx, ...parseMultiLineDeltas(opt) }))
        .filter((e) => e.deltas.size > 0)
        .sort((a, b) => b.tokenCount - a.tokenCount || a.idx - b.idx);
      for (const cand of parsedOpts) {
        choices.push({
          choiceValue: cand.opt,
          matched: true,
          tokenCount: cand.tokenCount,
          deltas: cand.deltas,
        });
      }
      choices.push({ choiceValue: "None", matched: false, tokenCount: 0, deltas: EMPTY_DELTAS });
    }
    rawQuests.push({ originalIdx: i, configKey, isOption, choices });
  }
  return rawQuests;
}

function resolveFinalAssignedBounds(
  tgt: number,
  posCap: number,
  negCap: number,
  allowCancellation: boolean,
): readonly [number, number] {
  if (allowCancellation) {
    return [Math.max(negCap, tgt - posCap), Math.min(posCap, tgt - negCap)];
  }
  if (tgt > EPS) {
    return [0, tgt];
  }
  if (tgt < -EPS) {
    return [tgt, 0];
  }
  return [0, 0];
}

function pruneSingleOwnerChoices(
  rawQuests: readonly NormalizedQuest[],
  targetTotals: ReadonlyMap<string, number>,
  posBudgetByKey: ReadonlyMap<string, number>,
  negBudgetByKey: ReadonlyMap<string, number>,
  allowCancellation: boolean,
): NormalizedQuest[] {
  const keyOwners = new Map<string, number>();
  for (const q of rawQuests) {
    const seen = new Set<string>();
    for (const ch of q.choices) {
      for (const k of ch.deltas.keys()) seen.add(k);
    }
    for (const k of seen) {
      keyOwners.set(k, (keyOwners.get(k) ?? 0) + 1);
    }
  }

  return rawQuests.map((q) => {
    const filtered = q.choices.filter((ch) => {
      if (!ch.matched) return true;
      for (const [k, delta] of ch.deltas.entries()) {
        if ((keyOwners.get(k) ?? 0) === 1) {
          const tgt = targetTotals.get(k) ?? 0;
          const [loBound, hiBound] = resolveFinalAssignedBounds(
            tgt,
            posBudgetByKey.get(k) ?? Math.max(tgt, 0),
            negBudgetByKey.get(k) ?? Math.min(tgt, 0),
            allowCancellation,
          );
          if (delta < loBound - EPS || delta > hiBound + EPS) return false;
        }
      }
      return true;
    });
    return { ...q, choices: filtered };
  });
}

function partitionQuestComponents(quests: readonly NormalizedQuest[]): NormalizedQuest[][] {
  const keyToQuests = new Map<string, number[]>();
  for (let i = 0; i < quests.length; i += 1) {
    const q = quests[i];
    if (q === undefined) continue;
    const keys = new Set<string>();
    for (const ch of q.choices) {
      for (const k of ch.deltas.keys()) keys.add(k);
    }
    for (const k of keys) {
      const list = keyToQuests.get(k) ?? [];
      list.push(i);
      keyToQuests.set(k, list);
    }
  }

  const visited = new Uint8Array(quests.length);
  const components: NormalizedQuest[][] = [];
  for (let i = 0; i < quests.length; i += 1) {
    if (visited[i] === 1) continue;
    const comp: NormalizedQuest[] = [];
    const queue: number[] = [i];
    visited[i] = 1;
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined) break;
      const q = quests[cur];
      if (q === undefined) continue;
      comp.push(q);
      for (const ch of q.choices) {
        for (const k of ch.deltas.keys()) {
          for (const nb of keyToQuests.get(k) ?? []) {
            if (visited[nb] === 0) {
              visited[nb] = 1;
              queue.push(nb);
            }
          }
        }
      }
    }
    components.push(comp);
  }
  return components;
}

function solveQuestComponent(
  component: readonly NormalizedQuest[],
  targetTotals: ReadonlyMap<string, number>,
  posBudgetByKey: ReadonlyMap<string, number>,
  negBudgetByKey: ReadonlyMap<string, number>,
  allowCancellation: boolean,
): Map<number, QuestChoice> {
  const ordered = [...component].sort(
    (a, b) => a.choices.length - b.choices.length || a.originalIdx - b.originalIdx,
  );
  const compKeys: string[] = [];
  const keyIndex = new Map<string, number>();
  for (const q of ordered) {
    for (const ch of q.choices) {
      for (const k of ch.deltas.keys()) {
        if (!keyIndex.has(k)) {
          keyIndex.set(k, compKeys.length);
          compKeys.push(k);
        }
      }
    }
  }

  const n = ordered.length;
  const kCount = compKeys.length;
  const targets = new Float64Array(kCount);
  const minFinal = new Float64Array(kCount);
  const maxFinal = new Float64Array(kCount);
  for (let ki = 0; ki < kCount; ki += 1) {
    const key = compKeys[ki];
    const tgt = key !== undefined ? (targetTotals.get(key) ?? 0) : 0;
    targets[ki] = tgt;
    const [loB, hiB] = resolveFinalAssignedBounds(
      tgt,
      key !== undefined ? (posBudgetByKey.get(key) ?? Math.max(tgt, 0)) : 0,
      key !== undefined ? (negBudgetByKey.get(key) ?? Math.min(tgt, 0)) : 0,
      allowCancellation,
    );
    minFinal[ki] = loB;
    maxFinal[ki] = hiB;
  }

  const compiledChoices = ordered.map((q) =>
    q.choices.map((ch) => {
      const pairs: Array<readonly [number, number]> = [];
      for (const [k, d] of ch.deltas.entries()) {
        const ki = keyIndex.get(k);
        if (ki !== undefined) pairs.push([ki, d]);
      }
      return { ch, pairs };
    }),
  );

  const suffixMin: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(kCount));
  const suffixMax: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(kCount));
  for (let i = n - 1; i >= 0; i -= 1) {
    const qChoices = compiledChoices[i] ?? [];
    const curMin = suffixMin[i];
    const curMax = suffixMax[i];
    const nextMin = suffixMin[i + 1];
    const nextMax = suffixMax[i + 1];
    if (
      curMin === undefined ||
      curMax === undefined ||
      nextMin === undefined ||
      nextMax === undefined
    ) {
      continue;
    }
    for (let ki = 0; ki < kCount; ki += 1) {
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (const entry of qChoices) {
        let d = 0;
        for (const [idx, val] of entry.pairs) {
          if (idx === ki) {
            d = val;
            break;
          }
        }
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
      curMin[ki] = (nextMin[ki] ?? 0) + (Number.isFinite(lo) ? lo : 0);
      curMax[ki] = (nextMax[ki] ?? 0) + (Number.isFinite(hi) ? hi : 0);
    }
  }

  const assigned = new Float64Array(kCount);
  const currentSel: QuestChoice[] = new Array<QuestChoice>(n);
  let bestSel: QuestChoice[] = ordered.map(
    (q) =>
      q.choices[q.choices.length - 1] ?? {
        choiceValue: q.isOption ? "None" : false,
        matched: false,
        tokenCount: 0,
        deltas: EMPTY_DELTAS,
      },
  );
  let bestAbsRes = 0;
  let bestExactZero = 0;
  for (let ki = 0; ki < kCount; ki += 1) {
    const t = Math.abs(targets[ki] ?? 0);
    bestAbsRes += t;
    if (t <= EPS) bestExactZero += 1;
  }
  let bestMatched = 0;
  let bestTokens = 0;
  let nodesVisited = 0;

  const isFeasible = (nextStep: number): boolean => {
    const sMin = suffixMin[nextStep];
    const sMax = suffixMax[nextStep];
    if (sMin === undefined || sMax === undefined) return true;
    for (let ki = 0; ki < kCount; ki += 1) {
      const cur = assigned[ki] ?? 0;
      const lo = sMin[ki] ?? 0;
      const hi = sMax[ki] ?? 0;
      if (cur + hi < (minFinal[ki] ?? 0) - EPS || cur + lo > (maxFinal[ki] ?? 0) + EPS) {
        return false;
      }
    }
    return true;
  };

  const dfs = (step: number, matched: number, tokens: number): void => {
    if (nodesVisited >= MAX_COMPONENT_NODES) return;
    nodesVisited += 1;
    if (bestAbsRes <= EPS && matched + (n - step) < bestMatched) return;
    if (step === n) {
      let absRes = 0;
      let exactZero = 0;
      for (let ki = 0; ki < kCount; ki += 1) {
        const diff = Math.abs((targets[ki] ?? 0) - (assigned[ki] ?? 0));
        absRes += diff;
        if (diff <= EPS) exactZero += 1;
      }
      const better =
        absRes + EPS < bestAbsRes ||
        (Math.abs(absRes - bestAbsRes) <= EPS &&
          (matched > bestMatched ||
            (matched === bestMatched &&
              (exactZero > bestExactZero ||
                (exactZero === bestExactZero && tokens > bestTokens)))));
      if (better) {
        bestAbsRes = absRes;
        bestMatched = matched;
        bestExactZero = exactZero;
        bestTokens = tokens;
        bestSel = currentSel.slice();
      }
      return;
    }

    const qChoices = compiledChoices[step] ?? [];
    for (const { ch, pairs } of qChoices) {
      for (const [ki, d] of pairs) assigned[ki] = (assigned[ki] ?? 0) + d;
      if (isFeasible(step + 1)) {
        currentSel[step] = ch;
        dfs(step + 1, matched + (ch.matched ? 1 : 0), tokens + ch.tokenCount);
      }
      for (const [ki, d] of pairs) assigned[ki] = (assigned[ki] ?? 0) - d;
    }
  };

  dfs(0, 0, 0);

  const out = new Map<number, QuestChoice>();
  for (let i = 0; i < n; i += 1) {
    const q = ordered[i];
    const sel = bestSel[i];
    if (q !== undefined && sel !== undefined) out.set(q.originalIdx, sel);
  }
  return out;
}

/**
 * Pure, 100% data-driven quest reward matcher modeled on PoB2 `ImportTab:ImportQuestRewardConfig`.
 * Uses signed atomic stat vectors and bounded joint backtracking over connected quest components
 * so multi-option competition (Act 4 Tests vs Qimah) and negative tradeoff options (Qimah Option 7)
 * solve cleanly with zero double-counting and exact remainder preservation.
 */
export function matchQuestRewardsFromStats(
  statLines: readonly string[],
  questRecords: readonly QuestRewardSpecInput[],
  options: QuestStatMatchOptions = {},
): QuestStatMatchResult {
  const activeQuests = questRecords.filter(
    (q) =>
      q.useConfig !== false &&
      q.isPermanent !== false &&
      q.configKey !== null &&
      q.configKey.trim().length > 0,
  );
  const rawQuests = buildRawNormalizedQuests(activeQuests);
  const filteredExtras = options.filteredCustomModLines ?? [];
  const achievableSums = filteredExtras.length > 0 ? computeAchievableQuestSums(rawQuests) : null;

  let pooledFilteredCount = 0;
  const targetTotals = new Map<string, number>();
  const posBudgetByKey = new Map<string, number>();
  const negBudgetByKey = new Map<string, number>();
  const posSampleByKey = new Map<string, string>();
  const negSampleByKey = new Map<string, string>();
  const atomicOrder: string[] = [];
  const incomingLines: IncomingLineRecord[] = [];

  const ingestLine = (rawLine: string, requireAttributable: boolean): void => {
    const norm = normalizeQuestStatText(rawLine);
    if (norm.length === 0) return;
    const { tokens, isComposite } = parseQuestStatAtoms(norm);
    if (tokens.length === 0) return;
    const atoms = new Map<string, number>();
    for (const tok of tokens) {
      atoms.set(tok.key, (atoms.get(tok.key) ?? 0) + tok.value);
    }
    if (
      requireAttributable &&
      achievableSums !== null &&
      !isLineAttributableToQuests(atoms, achievableSums, isComposite ? rawQuests : undefined)
    ) {
      incomingLines.push({ line: norm, atoms, pooled: false });
      return;
    }
    if (requireAttributable) {
      pooledFilteredCount += 1;
    }
    for (const [k, v] of atoms.entries()) {
      if (!targetTotals.has(k)) atomicOrder.push(k);
      targetTotals.set(k, (targetTotals.get(k) ?? 0) + v);
      if (v > EPS) {
        posBudgetByKey.set(k, (posBudgetByKey.get(k) ?? 0) + v);
      } else if (v < -EPS) {
        negBudgetByKey.set(k, (negBudgetByKey.get(k) ?? 0) + v);
      }
      if (!isComposite) {
        if (v < -EPS && !negSampleByKey.has(k)) negSampleByKey.set(k, norm);
        if (v >= -EPS && !posSampleByKey.has(k)) posSampleByKey.set(k, norm);
      }
    }
    incomingLines.push({ line: norm, atoms, pooled: true });
  };

  for (const rawEntry of statLines) {
    for (const part of rawEntry.split(/\r?\n/)) {
      ingestLine(part, false);
    }
  }
  for (const rawEntry of filteredExtras) {
    for (const part of rawEntry.split(/\r?\n/)) {
      ingestLine(part, true);
    }
  }

  const allowCancellation = pooledFilteredCount > 0;

  const normalized = pruneSingleOwnerChoices(
    rawQuests,
    targetTotals,
    posBudgetByKey,
    negBudgetByKey,
    allowCancellation,
  );
  const chosenByIdx = new Map<number, QuestChoice>();
  for (const comp of partitionQuestComponents(normalized)) {
    for (const [idx, choice] of solveQuestComponent(
      comp,
      targetTotals,
      posBudgetByKey,
      negBudgetByKey,
      allowCancellation,
    ).entries()) {
      chosenByIdx.set(idx, choice);
    }
  }

  const booleanEntries: Array<readonly [string, boolean]> = [];
  const optionEntries: Array<readonly [string, string]> = [];
  const matchedKeys = new Set<string>();
  const assignedTotals = new Map<string, number>();

  for (let i = 0; i < normalized.length; i += 1) {
    const q = normalized[i];
    if (q === undefined) continue;
    const sel = chosenByIdx.get(i);
    if (!q.isOption) {
      const matched = sel?.matched === true;
      booleanEntries.push([q.configKey, matched]);
      if (matched) matchedKeys.add(q.configKey);
    } else {
      const val = typeof sel?.choiceValue === "string" ? sel.choiceValue : "None";
      optionEntries.push([q.configKey, val]);
      if (val !== "None") matchedKeys.add(q.configKey);
    }
    if (sel !== undefined) {
      for (const [k, d] of sel.deltas.entries()) {
        assignedTotals.set(k, (assignedTotals.get(k) ?? 0) + d);
      }
    }
  }

  const remainingByKey = new Map<string, number>();
  for (const key of atomicOrder) {
    remainingByKey.set(key, (targetTotals.get(key) ?? 0) - (assignedTotals.get(key) ?? 0));
  }

  const remainingCustomMods: string[] = [];
  const emittedKeys = new Set<string>();
  for (const rec of incomingLines) {
    if (!rec.pooled) {
      remainingCustomMods.push(rec.line);
      continue;
    }
    let soleUntouched = true;
    for (const [k, v] of rec.atoms.entries()) {
      if (
        emittedKeys.has(k) ||
        Math.abs(assignedTotals.get(k) ?? 0) > EPS ||
        Math.abs((remainingByKey.get(k) ?? 0) - v) > EPS
      ) {
        soleUntouched = false;
        break;
      }
    }
    if (soleUntouched) {
      remainingCustomMods.push(rec.line);
      for (const k of rec.atoms.keys()) emittedKeys.add(k);
      continue;
    }
    for (const k of rec.atoms.keys()) {
      if (emittedKeys.has(k)) continue;
      emittedKeys.add(k);
      const rem = remainingByKey.get(k) ?? 0;
      if (Math.abs(rem) > EPS) {
        remainingCustomMods.push(
          formatRemainderLine(k, rem, posSampleByKey.get(k), negSampleByKey.get(k)),
        );
      }
    }
  }

  for (const key of atomicOrder) {
    if (emittedKeys.has(key)) continue;
    const rem = remainingByKey.get(key) ?? 0;
    if (Math.abs(rem) <= EPS) continue;
    remainingCustomMods.push(
      formatRemainderLine(key, rem, posSampleByKey.get(key), negSampleByKey.get(key)),
    );
  }

  return { booleanEntries, optionEntries, matchedKeys, remainingCustomMods };
}

export interface ResolvedWeGameQuestConfig {
  readonly questBoolEntries: ReadonlyArray<readonly [string, boolean]>;
  readonly questOptEntries: ReadonlyArray<readonly [string, string]>;
  readonly customMods: readonly string[];
}

function mergeConfirmedBooleanQuestKeys(
  entries: ReadonlyArray<readonly [string, boolean]>,
  confirmedKeys?: ReadonlySet<string>,
): ReadonlyArray<readonly [string, boolean]> {
  if (confirmedKeys === undefined || confirmedKeys.size === 0) {
    return entries;
  }
  const seen = new Set<string>();
  const out: Array<readonly [string, boolean]> = entries.map(([k, v]) => {
    seen.add(k);
    return [k, v || confirmedKeys.has(k)] as const;
  });
  for (const key of confirmedKeys) {
    if (!seen.has(key)) {
      out.push([key, true]);
    }
  }
  return out;
}

export function resolveWeGameQuestConfig(
  questMods: readonly string[],
  options: {
    readonly questRewards?: readonly QuestRewardSpecInput[] | undefined;
    readonly fallbackBoolKeys: readonly string[];
    readonly fallbackOptKeys: readonly string[];
    readonly confirmedBooleanKeys?: ReadonlySet<string> | undefined;
  },
): ResolvedWeGameQuestConfig {
  const rewards = options.questRewards;
  const hasMetadata =
    rewards?.some(
      (q) =>
        q.useConfig !== false &&
        q.isPermanent !== false &&
        q.configKey !== null &&
        q.configKey.trim().length > 0,
    ) === true;
  if (hasMetadata && rewards !== undefined) {
    const matched = matchQuestRewardsFromStats(questMods, rewards);
    return {
      questBoolEntries: mergeConfirmedBooleanQuestKeys(
        matched.booleanEntries,
        options.confirmedBooleanKeys,
      ),
      questOptEntries: matched.optionEntries,
      customMods: matched.remainingCustomMods,
    };
  }
  const fallbackBoolEntries = options.fallbackBoolKeys.map((k): readonly [string, boolean] => [
    k,
    false,
  ]);
  return {
    questBoolEntries: mergeConfirmedBooleanQuestKeys(
      fallbackBoolEntries,
      options.confirmedBooleanKeys,
    ),
    questOptEntries: options.fallbackOptKeys.map((k): readonly [string, string] => [k, ""]),
    customMods: questMods,
  };
}
