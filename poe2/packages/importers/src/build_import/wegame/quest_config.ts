// SPDX-License-Identifier: GPL-3.0-only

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
   * When true (used by `auditCampaignQuestRewards` over user `customMods`), every stat key touched
   * by selected quests must match the incoming total exactly (preventing e.g. `125% increased Stun
   * Threshold` or `23% increased Movement Speed` from falsely satisfying 25% / 3% quest rewards).
   */
  readonly requireExactTouchedTotals?: boolean | undefined;
}

export interface QuestStatMatchResult {
  readonly booleanEntries: ReadonlyArray<readonly [string, boolean]>;
  readonly optionEntries: ReadonlyArray<readonly [string, string]>;
  readonly matchedKeys: ReadonlySet<string>;
  readonly remainingCustomMods: readonly string[];
}

interface ParsedStatToken {
  readonly key: string;
  readonly value: number;
  readonly hasNumber: boolean;
}

interface IncomingLineRecord {
  readonly line: string;
  readonly atoms: ReadonlyMap<string, number>;
  readonly isComposite: boolean;
  readonly hasNumber: boolean;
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

const STAT_NUM_RE = /([+-]?)(\d+(?:\.\d+)?)/;
const REDUCED_PCT_RE = /^(\d+(?:\.\d+)?)%\s+reduced\s+(.+)$/i;
const EPS = 1e-6;
const MAX_COMPONENT_NODES = 20_000;
const EMPTY_DELTAS: ReadonlyMap<string, number> = new Map();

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

function normalizeStatText(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function parseQuestStatAtoms(raw: string): {
  readonly tokens: readonly ParsedStatToken[];
  readonly isComposite: boolean;
} {
  const norm = normalizeStatText(raw);
  if (norm.length === 0) {
    return { tokens: [], isComposite: false };
  }
  const red = REDUCED_PCT_RE.exec(norm);
  if (red?.[1] !== undefined && red[2] !== undefined) {
    const absVal = Number.parseFloat(red[1]);
    if (Number.isFinite(absVal) && absVal > EPS) {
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

function parseMultiLineDeltas(text: string): {
  readonly deltas: Map<string, number>;
  readonly tokenCount: number;
} {
  const deltas = new Map<string, number>();
  let tokenCount = 0;
  for (const part of text.split(/\r?\n/)) {
    const { tokens } = parseQuestStatAtoms(part);
    for (const tok of tokens) {
      const next = (deltas.get(tok.key) ?? 0) + tok.value;
      if (Math.abs(next) > EPS) {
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
  if (Math.abs(val - Math.round(val)) < EPS) {
    return String(Math.round(val));
  }
  return String(Number(val.toFixed(4)));
}

function formatRemainderLine(key: string, rem: number, sampleLine: string | undefined): string {
  if (rem < -EPS && key.startsWith("#% increased ")) {
    const rest =
      sampleLine !== undefined
        ? sampleLine.replace(/^\s*\d+(?:\.\d+)?%\s+(?:increased|reduced)\s+/i, "")
        : key.slice("#% increased ".length);
    return `${formatNumberValue(-rem)}% reduced ${rest}`;
  }
  const baseLine = sampleLine ?? ATOMIC_CANONICAL_TEMPLATES.get(key) ?? key;
  const m = STAT_NUM_RE.exec(baseLine);
  if (m === null) {
    return baseLine;
  }
  const origSign = m[1] ?? "";
  const signPrefix = rem < 0 ? "-" : origSign === "+" || baseLine.includes("+#") ? "+" : "";
  const absText = formatNumberValue(Math.abs(rem));
  return `${baseLine.slice(0, m.index)}${signPrefix}${absText}${baseLine.slice(m.index + m[0].length)}`;
}

function buildNormalizedQuests(
  activeQuests: readonly QuestRewardSpecInput[],
  targetTotals: ReadonlyMap<string, number>,
): NormalizedQuest[] {
  const rawQuests: NormalizedQuest[] = [];
  for (let i = 0; i < activeQuests.length; i += 1) {
    const q = activeQuests[i];
    if (q === undefined) {
      continue;
    }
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
      const parsedOpts = options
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

  // Count how many quests can modify each stat key so single-owner irrelevant choices prune upfront.
  const keyOwners = new Map<string, number>();
  for (const q of rawQuests) {
    const seen = new Set<string>();
    for (const ch of q.choices) {
      for (const k of ch.deltas.keys()) {
        seen.add(k);
      }
    }
    for (const k of seen) {
      keyOwners.set(k, (keyOwners.get(k) ?? 0) + 1);
    }
  }

  return rawQuests.map((q) => {
    const filtered = q.choices.filter((ch) => {
      if (!ch.matched) {
        return true;
      }
      for (const [k, delta] of ch.deltas.entries()) {
        if ((keyOwners.get(k) ?? 0) === 1) {
          const tgt = targetTotals.get(k) ?? 0;
          if (Math.abs(tgt) <= EPS) {
            return false;
          }
          if (tgt > EPS && (delta < -EPS || delta > tgt + EPS)) {
            return false;
          }
          if (tgt < -EPS && (delta > EPS || delta < tgt - EPS)) {
            return false;
          }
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
  requireExactTouchedTotals: boolean,
): Map<number, QuestChoice> {
  // MRV order: fewest choices first for rapid pruning; ties preserve QuestRewards.lua order.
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
  for (let ki = 0; ki < kCount; ki += 1) {
    const key = compKeys[ki];
    targets[ki] = key !== undefined ? (targetTotals.get(key) ?? 0) : 0;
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

  // Suffix min/max per key allow negative tradeoffs (e.g. Qimah Option 7) to cancel positive quests.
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
  for (let ki = 0; ki < kCount; ki += 1) {
    bestAbsRes += Math.abs(targets[ki] ?? 0);
  }
  let bestMatched = 0;
  let bestTokens = 0;
  let nodesVisited = 0;

  const isFeasible = (nextStep: number): boolean => {
    const sMin = suffixMin[nextStep];
    const sMax = suffixMax[nextStep];
    if (sMin === undefined || sMax === undefined) return true;
    for (let ki = 0; ki < kCount; ki += 1) {
      const tgt = targets[ki] ?? 0;
      const rem = tgt - (assigned[ki] ?? 0);
      const lo = sMin[ki] ?? 0;
      const hi = sMax[ki] ?? 0;
      if (tgt > EPS) {
        if (hi < rem - tgt - EPS || lo > rem + EPS) return false;
      } else if (tgt < -EPS) {
        if (hi < rem - EPS || lo > rem - tgt + EPS) return false;
      } else if (lo > rem + EPS || hi < rem - EPS) {
        return false;
      }
    }
    return true;
  };

  const dfs = (step: number, matched: number, tokens: number): void => {
    if (nodesVisited >= MAX_COMPONENT_NODES) {
      return;
    }
    nodesVisited += 1;
    if (bestAbsRes <= EPS && matched + (n - step) < bestMatched) {
      return;
    }
    if (step === n) {
      let absRes = 0;
      for (let ki = 0; ki < kCount; ki += 1) {
        const aVal = assigned[ki] ?? 0;
        const diff = Math.abs((targets[ki] ?? 0) - aVal);
        if (requireExactTouchedTotals && Math.abs(aVal) > EPS && diff > EPS) {
          return;
        }
        absRes += diff;
      }
      const better =
        absRes + EPS < bestAbsRes ||
        (Math.abs(absRes - bestAbsRes) <= EPS &&
          (matched > bestMatched || (matched === bestMatched && tokens > bestTokens)));
      if (better) {
        bestAbsRes = absRes;
        bestMatched = matched;
        bestTokens = tokens;
        bestSel = currentSel.slice();
      }
      return;
    }

    const qChoices = compiledChoices[step] ?? [];
    for (const { ch, pairs } of qChoices) {
      for (const [ki, d] of pairs) {
        assigned[ki] = (assigned[ki] ?? 0) + d;
      }
      if (isFeasible(step + 1)) {
        currentSel[step] = ch;
        dfs(step + 1, matched + (ch.matched ? 1 : 0), tokens + ch.tokenCount);
      }
      for (const [ki, d] of pairs) {
        assigned[ki] = (assigned[ki] ?? 0) - d;
      }
    }
  };

  dfs(0, 0, 0);

  const out = new Map<number, QuestChoice>();
  for (let i = 0; i < n; i += 1) {
    const q = ordered[i];
    const sel = bestSel[i];
    if (q !== undefined && sel !== undefined) {
      out.set(q.originalIdx, sel);
    }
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
  const targetTotals = new Map<string, number>();
  const directSampleByKey = new Map<string, string>();
  const atomicOrder: string[] = [];
  const incomingLines: IncomingLineRecord[] = [];

  for (const rawLine of statLines) {
    const norm = normalizeStatText(rawLine);
    if (norm.length === 0) continue;
    const { tokens, isComposite } = parseQuestStatAtoms(norm);
    if (tokens.length === 0) continue;
    const atoms = new Map<string, number>();
    for (const tok of tokens) {
      atoms.set(tok.key, (atoms.get(tok.key) ?? 0) + tok.value);
      if (!targetTotals.has(tok.key)) {
        atomicOrder.push(tok.key);
      }
      targetTotals.set(tok.key, (targetTotals.get(tok.key) ?? 0) + tok.value);
      if (!isComposite && !directSampleByKey.has(tok.key)) {
        directSampleByKey.set(tok.key, norm);
      }
    }
    incomingLines.push({
      line: norm,
      atoms,
      isComposite,
      hasNumber: tokens[0]?.hasNumber === true,
    });
  }

  const activeQuests = questRecords.filter(
    (q) =>
      q.useConfig !== false &&
      q.isPermanent !== false &&
      q.configKey !== null &&
      q.configKey.trim().length > 0,
  );
  const requireExact = options.requireExactTouchedTotals === true;
  const normalized = buildNormalizedQuests(activeQuests, targetTotals);
  const chosenByIdx = new Map<number, QuestChoice>();
  for (const comp of partitionQuestComponents(normalized)) {
    for (const [idx, choice] of solveQuestComponent(comp, targetTotals, requireExact).entries()) {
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

  const remainingCustomMods: string[] = [];
  const emittedKeys = new Set<string>();
  for (const rec of incomingLines) {
    let completelyUntouched = true;
    for (const k of rec.atoms.keys()) {
      if (Math.abs(assignedTotals.get(k) ?? 0) > EPS) {
        completelyUntouched = false;
        break;
      }
    }
    if (completelyUntouched) {
      remainingCustomMods.push(rec.line);
      for (const k of rec.atoms.keys()) emittedKeys.add(k);
      continue;
    }
    for (const k of rec.atoms.keys()) {
      if (emittedKeys.has(k)) continue;
      emittedKeys.add(k);
      const rem = (targetTotals.get(k) ?? 0) - (assignedTotals.get(k) ?? 0);
      if (Math.abs(rem) > EPS) {
        remainingCustomMods.push(formatRemainderLine(k, rem, directSampleByKey.get(k)));
      }
    }
  }

  for (const key of atomicOrder) {
    if (emittedKeys.has(key)) continue;
    const rem = (targetTotals.get(key) ?? 0) - (assignedTotals.get(key) ?? 0);
    if (Math.abs(rem) <= EPS) continue;
    remainingCustomMods.push(formatRemainderLine(key, rem, directSampleByKey.get(key)));
  }

  return { booleanEntries, optionEntries, matchedKeys, remainingCustomMods };
}

export interface ResolvedWeGameQuestConfig {
  readonly questBoolEntries: ReadonlyArray<readonly [string, boolean]>;
  readonly questOptEntries: ReadonlyArray<readonly [string, string]>;
  readonly customMods: readonly string[];
}

export function resolveWeGameQuestConfig(
  questMods: readonly string[],
  options: {
    readonly questRewards?: readonly QuestRewardSpecInput[] | undefined;
    readonly fallbackBoolKeys: readonly string[];
    readonly fallbackOptKeys: readonly string[];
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
      questBoolEntries: matched.booleanEntries,
      questOptEntries: matched.optionEntries,
      customMods: matched.remainingCustomMods,
    };
  }
  return {
    questBoolEntries: options.fallbackBoolKeys.map((k): readonly [string, boolean] => [k, false]),
    questOptEntries: options.fallbackOptKeys.map((k): readonly [string, string] => [k, ""]),
    customMods: questMods,
  };
}
