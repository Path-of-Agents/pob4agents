// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, isPrototypePollutionKey } from "@pob4agents/core";
import type { SnapshotWorker } from "@pob4agents/lua-bridge";
import {
  extractConfigOptionsFromSections,
  isConfigSectionArray,
  type LoadConfigOptionsParams,
  loadConfigOptionsFromEngine,
  type NativeConfigOptionMeta,
} from "./config_options.js";

const catalogVarSetCache = new WeakMap<readonly NativeConfigOptionMeta[], ReadonlySet<string>>();
const workerVarSetCache = new WeakMap<object, ReadonlySet<string>>();

function splitCamelTokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

/** Case-insensitive Levenshtein edit distance in O(min(m, n)) space. */
export function levenshteinDistance(aRaw: string, bRaw: string): number {
  const a = aRaw.toLowerCase();
  const b = bRaw.toLowerCase();
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const shortStr = a.length <= b.length ? a : b;
  const longStr = a.length <= b.length ? b : a;
  let prev = new Array<number>(shortStr.length + 1);
  let curr = new Array<number>(shortStr.length + 1);
  for (let j = 0; j <= shortStr.length; j += 1) {
    prev[j] = j;
  }
  for (let i = 1; i <= longStr.length; i += 1) {
    curr[0] = i;
    const chL = longStr.charCodeAt(i - 1);
    for (let j = 1; j <= shortStr.length; j += 1) {
      const cost = chL === shortStr.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[shortStr.length] ?? longStr.length;
}

/**
 * Rank the Top-N closest valid PoB2 config variable names for an unknown key,
 * combining case-insensitive Levenshtein edit distance with prefix/substring
 * and camelCase token overlap bonuses so suggestions stay actionable.
 */
export function rankClosestConfigVars(
  input: string,
  validVars: Iterable<string>,
  limit = 3,
): string[] {
  const target = input.trim();
  const targetLow = target.toLowerCase();
  const targetTokens = new Set(splitCamelTokens(target));

  interface ScoredCandidate {
    readonly name: string;
    readonly score: number;
    readonly editDist: number;
  }

  const scored: ScoredCandidate[] = [];
  for (const name of validVars) {
    const nameLow = name.toLowerCase();
    const editDist = levenshteinDistance(targetLow, nameLow);
    let score = editDist * 10;

    if (nameLow.startsWith(targetLow) || targetLow.startsWith(nameLow)) {
      score -= 35;
    } else if (
      targetLow.length >= 3 &&
      (nameLow.includes(targetLow) || targetLow.includes(nameLow))
    ) {
      score -= 22;
    }

    if (targetTokens.size > 0) {
      const candTokens = splitCamelTokens(name);
      let shared = 0;
      for (const tok of candTokens) {
        if (tok.length >= 3 && targetTokens.has(tok)) {
          shared += 1;
        }
      }
      if (shared > 0) {
        score -= shared * 18;
      }
    }

    scored.push({ name, score, editDist });
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.editDist !== b.editDist) return a.editDist - b.editDist;
    return a.name.localeCompare(b.name);
  });
  return scored.slice(0, Math.max(0, limit)).map((c) => c.name);
}

/**
 * Dynamically extract the valid PoB2 config variable set from the loaded engine's
 * `Modules/ConfigOptions.lua` (cached per file stat). Never relies on a static whitelist.
 */
export function resolveValidConfigVarsFromEngine(
  options: LoadConfigOptionsParams = {},
): ReadonlySet<string> {
  const catalog = loadConfigOptionsFromEngine(options);
  if (catalog.length === 0) {
    return new Set<string>();
  }
  const cached = catalogVarSetCache.get(catalog);
  if (cached !== undefined) {
    return cached;
  }
  const set = new Set<string>();
  for (const entry of catalog) {
    if (entry.var.length > 0) {
      set.add(entry.var);
    }
  }
  catalogVarSetCache.set(catalog, set);
  return set;
}

/**
 * Resolve valid PoB2 config variable names for a live or mocked worker:
 * 1. Dynamic parse of `<engineDir>/PoE2/Modules/ConfigOptions.lua` (0 RPCs, mtime-cached).
 * 2. Fallback to `list_config` RPC sections when no engine disk path is present (cached per worker).
 */
export async function resolveValidConfigVarsForWorker(
  worker: SnapshotWorker,
  options: LoadConfigOptionsParams = {},
): Promise<ReadonlySet<string>> {
  const fromDisk = resolveValidConfigVarsFromEngine(options);
  if (fromDisk.size > 0) {
    return fromDisk;
  }
  const cached = workerVarSetCache.get(worker);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const res = await worker.call("list_config", {});
    const rawSections = res.sections;
    if (isConfigSectionArray(rawSections) && rawSections.length > 0) {
      const { options: extracted } = extractConfigOptionsFromSections(rawSections);
      if (extracted.length > 0) {
        const set = new Set(extracted.map((o) => o.var));
        workerVarSetCache.set(worker, set);
        return set;
      }
    }
  } catch {
    // Non-fatal fallback for synthetic test doubles without list_config support.
  }
  return new Set<string>();
}

const MAX_CONFIG_VAR_KEY_LENGTH = 128;

export function assertValidConfigVar(key: string, validVars: ReadonlySet<string>): void {
  const trimmed = key.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_CONFIG_VAR_KEY_LENGTH ||
    isPrototypePollutionKey(trimmed)
  ) {
    throw new AppError(
      "POE2-INVALID-FIELD",
      "InvalidArgs",
      `Invalid PoB2 config variable '${echoArg(key)}'.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { field: echoArg(key), suggestions: [] },
      },
    );
  }
  if (key !== trimmed) {
    const suggestions =
      validVars.size === 0 || validVars.has(trimmed)
        ? [trimmed]
        : rankClosestConfigVars(trimmed, validVars, 3);
    const suggestTail =
      suggestions.length > 0 ? ` Closest valid config keys: ${suggestions.join(", ")}.` : "";
    throw new AppError(
      "POE2-INVALID-FIELD",
      "InvalidArgs",
      `PoB2 config variable '${echoArg(key)}' must not contain leading or trailing whitespace.${suggestTail}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint:
          suggestions.length > 0
            ? `Did you mean: ${suggestions.join(", ")}? Remove leading/trailing whitespace from the config key.`
            : "Remove leading/trailing whitespace from the config key.",
        details: {
          field: echoArg(key),
          suggestions,
        },
      },
    );
  }
  if (validVars.size === 0 || validVars.has(trimmed)) {
    return;
  }
  const suggestions = rankClosestConfigVars(trimmed, validVars, 3);
  const suggestTail =
    suggestions.length > 0 ? ` Closest valid config keys: ${suggestions.join(", ")}.` : "";
  throw new AppError(
    "POE2-INVALID-FIELD",
    "InvalidArgs",
    `Unknown PoB2 config variable '${echoArg(trimmed)}'.${suggestTail}`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint:
        suggestions.length > 0
          ? `Did you mean: ${suggestions.join(", ")}? Run 'pob2 config --full' to inspect valid PoB2 config variables.`
          : "Run 'pob2 config --full' to inspect valid PoB2 config variables.",
      details: {
        field: echoArg(trimmed),
        suggestions,
      },
    },
  );
}

export function validateConfigVarFromEngine(
  key: string,
  options: LoadConfigOptionsParams = {},
): void {
  const validVars = resolveValidConfigVarsFromEngine(options);
  assertValidConfigVar(key, validVars);
}

export async function validateConfigVarForWorker(
  worker: SnapshotWorker,
  key: string,
  options: LoadConfigOptionsParams = {},
): Promise<void> {
  const validVars = await resolveValidConfigVarsForWorker(worker, options);
  assertValidConfigVar(key, validVars);
}
