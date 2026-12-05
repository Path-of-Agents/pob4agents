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

interface TrackedIncomingStat {
  readonly key: string;
  readonly initialTotal: number;
  readonly sampleLine: string;
  readonly originalLines: string[];
  readonly hasNumber: boolean;
}

const STAT_NUM_RE = /([+-]?)(\d+(?:\.\d+)?)/;
const EPS = 1e-6;

const COMPOSITE_STAT_EXPANSIONS: ReadonlyMap<string, readonly string[]> = new Map([
  [
    "+#% to all elemental resistances",
    ["+#% to fire resistance", "+#% to cold resistance", "+#% to lightning resistance"],
  ],
  ["+# to all attributes", ["+# to strength", "+# to dexterity", "+# to intelligence"]],
]);

function normalizeStatText(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function parseQuestStatLine(raw: string): ParsedStatToken | null {
  const norm = normalizeStatText(raw);
  if (norm.length === 0) {
    return null;
  }
  const m = STAT_NUM_RE.exec(norm);
  if (m === null || m[2] === undefined) {
    return { key: norm.toLowerCase(), value: 1, hasNumber: false };
  }
  const value = Number.parseFloat(m[2]);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  const sign = m[1] ?? "";
  const template =
    `${norm.slice(0, m.index)}${sign}#${norm.slice(m.index + m[0].length)}`.toLowerCase();
  return { key: template, value, hasNumber: true };
}

function parseMultiLineSpec(text: string): ParsedStatToken[] {
  const out: ParsedStatToken[] = [];
  for (const part of text.split(/\r?\n/)) {
    const parsed = parseQuestStatLine(part);
    if (parsed !== null) {
      out.push(parsed);
    }
  }
  return out;
}

function formatRemainderValue(rem: number): string {
  if (Math.abs(rem - Math.round(rem)) < EPS) {
    return String(Math.round(rem));
  }
  return String(Number(rem.toFixed(4)));
}

function substituteFirstNumber(line: string, rem: number): string {
  const m = STAT_NUM_RE.exec(line);
  if (m === null) {
    return line;
  }
  const sign = m[1] ?? "";
  return `${line.slice(0, m.index)}${sign}${formatRemainderValue(rem)}${line.slice(m.index + m[0].length)}`;
}

function findExactSubsetIndices(values: readonly number[], target: number): number[] | null {
  if (target <= EPS || values.length === 0 || values.length > 16) {
    return null;
  }
  const chosen: number[] = [];
  const dfs = (idx: number, acc: number): boolean => {
    if (Math.abs(acc - target) < EPS) {
      return true;
    }
    if (acc > target + EPS || idx >= values.length) {
      return false;
    }
    const val = values[idx];
    if (val !== undefined) {
      chosen.push(idx);
      if (dfs(idx + 1, acc + val)) {
        return true;
      }
      chosen.pop();
    }
    return dfs(idx + 1, acc);
  };
  return dfs(0, 0) ? chosen : null;
}

function canConsumeTokens(
  totals: ReadonlyMap<string, number>,
  tokens: readonly ParsedStatToken[],
): boolean {
  if (tokens.length === 0) {
    return false;
  }
  const required = new Map<string, number>();
  for (const tok of tokens) {
    required.set(tok.key, (required.get(tok.key) ?? 0) + tok.value);
  }
  for (const [key, need] of required.entries()) {
    const avail = totals.get(key) ?? 0;
    if (avail + EPS >= need) {
      continue;
    }
    const expanded = COMPOSITE_STAT_EXPANSIONS.get(key);
    if (expanded === undefined) {
      return false;
    }
    const deficit = need - Math.max(avail, 0);
    for (const subKey of expanded) {
      const subNeed = (required.get(subKey) ?? 0) + deficit;
      if ((totals.get(subKey) ?? 0) + EPS < subNeed) {
        return false;
      }
    }
  }
  return true;
}

function consumeTokens(totals: Map<string, number>, tokens: readonly ParsedStatToken[]): void {
  for (const tok of tokens) {
    const avail = totals.get(tok.key) ?? 0;
    if (avail + EPS >= tok.value) {
      const next = avail - tok.value;
      totals.set(tok.key, next > EPS ? next : 0);
      continue;
    }
    const expanded = COMPOSITE_STAT_EXPANSIONS.get(tok.key);
    if (expanded !== undefined) {
      const usedDirect = Math.max(avail, 0);
      if (usedDirect > EPS) {
        totals.set(tok.key, 0);
      }
      const deficit = tok.value - usedDirect;
      for (const subKey of expanded) {
        const next = (totals.get(subKey) ?? 0) - deficit;
        totals.set(subKey, next > EPS ? next : 0);
      }
    }
  }
}

/**
 * Pure, 100% data-driven quest reward matcher modeled on PoB2 `ImportTab:ImportQuestRewardConfig`.
 * Maps aggregated `quest_stats` lines onto `Data/QuestRewards.lua` boolean/option config keys,
 * resolving shared-stat boolean quests via exact subset-sum and preserving any unconsumed stat
 * remainder so zero stats are lost and zero stats are double-counted.
 */
export function matchQuestRewardsFromStats(
  statLines: readonly string[],
  questRecords: readonly QuestRewardSpecInput[],
): QuestStatMatchResult {
  const totals = new Map<string, number>();
  const trackedByKey = new Map<string, TrackedIncomingStat>();
  const incomingOrder: string[] = [];

  for (const rawLine of statLines) {
    const norm = normalizeStatText(rawLine);
    if (norm.length === 0) {
      continue;
    }
    const parsed = parseQuestStatLine(norm);
    if (parsed === null) {
      continue;
    }
    const nextTotal = (totals.get(parsed.key) ?? 0) + parsed.value;
    totals.set(parsed.key, nextTotal);
    const prev = trackedByKey.get(parsed.key);
    if (prev === undefined) {
      incomingOrder.push(parsed.key);
      trackedByKey.set(parsed.key, {
        key: parsed.key,
        initialTotal: parsed.value,
        sampleLine: norm,
        originalLines: [norm],
        hasNumber: parsed.hasNumber,
      });
    } else {
      prev.originalLines.push(norm);
      trackedByKey.set(parsed.key, {
        ...prev,
        initialTotal: nextTotal,
      });
    }
  }

  const activeQuests = questRecords.filter(
    (q) =>
      q.useConfig !== false &&
      q.isPermanent !== false &&
      q.configKey !== null &&
      q.configKey.trim().length > 0,
  );

  // Collect keys referenced by any option quest so subset-sum only claims keys exclusive to boolean quests.
  const optionQuestKeys = new Set<string>();
  const boolGroupsByStatKey = new Map<
    string,
    Array<{ readonly configKey: string; readonly value: number }>
  >();

  for (const q of activeQuests) {
    const configKey = q.configKey?.trim() ?? "";
    const options = q.options ?? [];
    const isOption = options.length > 0 || q.hasOptions === true;
    if (isOption) {
      for (const opt of options) {
        for (const tok of parseMultiLineSpec(opt)) {
          optionQuestKeys.add(tok.key);
        }
      }
      continue;
    }
    const tokens = parseMultiLineSpec(q.stat ?? q.reward ?? "");
    if (tokens.length === 1 && tokens[0] !== undefined) {
      const tok = tokens[0];
      const bucket = boolGroupsByStatKey.get(tok.key) ?? [];
      bucket.push({ configKey, value: tok.value });
      boolGroupsByStatKey.set(tok.key, bucket);
    }
  }

  const subsetResolved = new Set<string>();
  for (const [statKey, entries] of boolGroupsByStatKey.entries()) {
    if (entries.length < 2 || optionQuestKeys.has(statKey)) {
      continue;
    }
    const target = totals.get(statKey) ?? 0;
    const hit = findExactSubsetIndices(
      entries.map((e) => e.value),
      target,
    );
    if (hit !== null) {
      for (const idx of hit) {
        const item = entries[idx];
        if (item !== undefined) {
          subsetResolved.add(item.configKey);
        }
      }
      totals.set(statKey, 0);
    }
  }

  const booleanEntries: Array<readonly [string, boolean]> = [];
  const optionEntries: Array<readonly [string, string]> = [];
  const matchedKeys = new Set<string>();

  for (const q of activeQuests) {
    const configKey = q.configKey?.trim() ?? "";
    const options = q.options ?? [];
    const isOption = options.length > 0 || q.hasOptions === true;

    if (!isOption) {
      let matched = subsetResolved.has(configKey);
      if (!matched) {
        const tokens = parseMultiLineSpec(q.stat ?? q.reward ?? "");
        if (canConsumeTokens(totals, tokens)) {
          consumeTokens(totals, tokens);
          matched = true;
        }
      }
      booleanEntries.push([configKey, matched]);
      if (matched) {
        matchedKeys.add(configKey);
      }
    } else {
      const parsedOptions = options
        .map((opt, idx) => ({ opt, idx, tokens: parseMultiLineSpec(opt) }))
        .sort((a, b) => b.tokens.length - a.tokens.length || a.idx - b.idx);
      let selected = "None";
      for (const cand of parsedOptions) {
        if (canConsumeTokens(totals, cand.tokens)) {
          consumeTokens(totals, cand.tokens);
          selected = cand.opt;
          break;
        }
      }
      optionEntries.push([configKey, selected]);
      if (selected !== "None") {
        matchedKeys.add(configKey);
      }
    }
  }

  const remainingCustomMods: string[] = [];
  for (const key of incomingOrder) {
    const rem = totals.get(key) ?? 0;
    const info = trackedByKey.get(key);
    if (info === undefined || rem <= EPS) {
      continue;
    }
    if (Math.abs(rem - info.initialTotal) < EPS) {
      remainingCustomMods.push(...info.originalLines);
    } else if (info.hasNumber) {
      remainingCustomMods.push(substituteFirstNumber(info.sampleLine, rem));
    } else {
      remainingCustomMods.push(info.sampleLine);
    }
  }

  return {
    booleanEntries,
    optionEntries,
    matchedKeys,
    remainingCustomMods,
  };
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
