// SPDX-License-Identifier: GPL-3.0-only
import {
  isPrototypePollutionKey,
  isRecord,
  isUnknownArray,
  readOptionalString,
} from "@pob4agents/core";

export const MOD_KINDS = [
  "implicit",
  "explicit",
  "fractured",
  "desecrated",
  "rune",
  "enchant",
  "crafted",
] as const;

const STAT_HASH = /^(?:stat\.)?(?:(\w+)\.)?(stat_\d+(?:\|[a-zA-Z0-9_-]+)?)$/;
const OPTION_SEGMENT_RE = /^[a-zA-Z0-9_-]+$/;
const ADDED_DAMAGE =
  /^Adds (\d+) to (\d+) (?:Physical|Fire|Cold|Lightning|Chaos) Damage(?: to Attacks)?$/i;

function rolledValue(text: string, mods: unknown): number | undefined {
  // Trade2 weights added damage by the mean of the two rolled endpoints.
  const damage = ADDED_DAMAGE.exec(text);
  if (damage) {
    const low = Number(damage[1]);
    const high = Number(damage[2]);
    return low <= high ? (low + high) / 2 : undefined;
  }
  const numbers = text.match(/[+-]?(?:\d+(?:\.\d+)?|\.\d+)/g);
  if (numbers) {
    return numbers.length === 1 ? Number(numbers[0]) : undefined;
  }
  // "Skills fire an additional Projectile" can carry a fixed 1..1 magnitude.
  if (!isUnknownArray(mods) || mods.length !== 1 || !isRecord(mods[0])) {
    return undefined;
  }
  const ranges = mods[0].magnitudes;
  if (!isUnknownArray(ranges) || ranges.length !== 1 || !isRecord(ranges[0])) {
    return undefined;
  }
  const { min, max } = ranges[0];
  return min === max && (typeof min === "number" || (typeof min === "string" && min.trim() !== ""))
    ? Number(min)
    : undefined;
}

export type StatRolls = Map<string, number[]>;

function readStructuredModOption(mod: Readonly<Record<string, unknown>>): string | undefined {
  const raw = mod.option;
  if (typeof raw === "number" && Number.isSafeInteger(raw)) {
    return String(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (
      trimmed.length > 0 &&
      OPTION_SEGMENT_RE.test(trimmed) &&
      !isPrototypePollutionKey(trimmed)
    ) {
      return trimmed;
    }
  }
  return undefined;
}

export function recordStructuredRoll(
  rolls: StatRolls,
  mod: unknown,
  section: string,
  text: string,
): void {
  if (!isRecord(mod) || typeof mod.hash !== "string") {
    return;
  }
  const match = STAT_HASH.exec(mod.hash);
  if (!match) {
    return;
  }
  // explicitMods can also contain fractured, desecrated and crafted modifiers.
  const domain = readOptionalString(mod, "domain") ?? match[1] ?? section;
  if (!MOD_KINDS.some((kind) => kind === domain) || (match[1] && match[1] !== domain)) {
    return;
  }
  const statToken = match[2] ?? "";
  const optionSeg = statToken.includes("|") ? undefined : readStructuredModOption(mod);
  const id =
    optionSeg !== undefined ? `${domain}.${statToken}|${optionSeg}` : `${domain}.${statToken}`;
  const values = rolls.get(id) ?? [];
  const value = rolledValue(text, mod.mods);
  if (value !== undefined && Number.isFinite(value)) {
    values.push(value);
  }
  // An ambiguous description still owns this ID. Its tier is not an observed roll.
  rolls.set(id, values);
}

function extendedRolls(extended: unknown): StatRolls {
  const rolls: StatRolls = new Map();
  if (!isRecord(extended) || !isRecord(extended.hashes) || !isRecord(extended.mods)) {
    return rolls;
  }
  for (const domain of MOD_KINDS) {
    const hashes = extended.hashes[domain];
    const mods = extended.mods[domain];
    if (!isUnknownArray(hashes) || !isUnknownArray(mods)) {
      continue;
    }
    for (const pair of hashes) {
      if (!isUnknownArray(pair) || typeof pair[0] !== "string" || !isUnknownArray(pair[1])) {
        continue;
      }
      const [id, indices] = pair;
      if (isPrototypePollutionKey(id)) {
        continue;
      }
      let sum = 0;
      for (const index of indices) {
        const mod = typeof index === "number" ? mods[index] : undefined;
        if (!isRecord(mod) || !isUnknownArray(mod.magnitudes)) {
          continue;
        }
        for (const range of mod.magnitudes) {
          if (!isRecord(range)) {
            continue;
          }
          const low = Number(range.min ?? 0);
          const high = Number(range.max ?? low);
          if (Number.isFinite(low) && Number.isFinite(high)) {
            sum += (low + high) / 2;
          }
        }
      }
      if (sum !== 0) {
        const values = rolls.get(id) ?? [];
        values.push(sum);
        rolls.set(id, values);
      }
    }
  }
  return rolls;
}

export function statValuesById(observed: StatRolls, extended: unknown): Record<string, number> {
  const legacy = extendedRolls(extended);
  const rolls = legacy.size === 0 ? observed : new Map([...legacy, ...observed]);
  const totals = new Map<string, number>();
  for (const [id, values] of rolls) {
    // Compare echoes within the same representation first. A legacy midpoint and
    // its observed roll may differ even when they refer to the same modifier.
    let echoes: Set<number> | undefined;
    if (id.startsWith("explicit.")) {
      const fractured = `fractured.${id.slice("explicit.".length)}`;
      const source = observed.has(id) ? observed : legacy;
      echoes = new Set(source.get(fractured) ?? rolls.get(fractured));
    }
    for (const value of id.startsWith("fractured.") ? new Set(values) : values) {
      if (echoes?.delete(value)) {
        continue;
      }
      totals.set(id, (totals.get(id) ?? 0) + value);
    }
  }
  return Object.fromEntries(totals);
}
