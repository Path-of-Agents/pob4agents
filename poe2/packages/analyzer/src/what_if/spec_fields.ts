// SPDX-License-Identifier: GPL-3.0-only
/** Readers for the scalar fields of a what-if spec, shared by `normalizeWhatIfSpec`. */
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";

export function invalidArgs(message: string): AppError {
  return new AppError("POE2-INVALID-ARGS", "InvalidArgs", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

export function readOptNum(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  const v = rec[key];
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "string" && /^[+-]?\d+$/.test(v.trim())) return Number.parseInt(v.trim(), 10);
  return undefined;
}

/**
 * `readOptNum`, refused outside `min..max` in the words `parseIntFlag` uses for the flag of the
 * same field, so one edit is bounded alike however it is spelled.
 */
export function readBoundedInt(
  rec: Readonly<Record<string, unknown>>,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const value = readOptNum(rec, key);
  if (value === undefined || (value >= min && value <= max)) {
    return value;
  }
  // The value as given, not its truncation: `gemLevel: 0.5` is refused as 0.5, not as 0.
  const raw = rec[key];
  const given = echoArg(typeof raw === "string" ? raw.trim() : String(raw));
  if (value < min) {
    throw invalidArgs(`\`${key}\` must be >= ${min} (got ${given}).`);
  }
  throw invalidArgs(`\`${key}\` must be <= ${max} (got ${given}).`);
}

export function readPositiveIntField(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  const v = rec[key];
  if (v === undefined || v === null) {
    return undefined;
  }
  let parsed: number | undefined;
  if (typeof v === "number" && Number.isSafeInteger(v)) {
    parsed = v;
  } else if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    if (Number.isSafeInteger(n)) {
      parsed = n;
    }
  }
  if (parsed === undefined || parsed < 1) {
    throw invalidArgs(
      `Invalid \`${key}\` ${JSON.stringify(v)}; expected a positive 1-based integer (>= 1).`,
    );
  }
  return parsed;
}

export function readOptBool(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): boolean | undefined {
  const v = rec[key];
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const low = v.trim().toLowerCase();
    if (low === "true") return true;
    if (low === "false") return false;
  }
  return undefined;
}

export function readStrictOptBool(
  rec: Readonly<Record<string, unknown>>,
  key: string,
): boolean | undefined {
  const v = rec[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const low = v.trim().toLowerCase();
    if (low === "true" || low === "1" || low === "yes") return true;
    if (low === "false" || low === "0" || low === "no") return false;
  }
  throw invalidArgs(
    `Invalid \`${key}\` ${JSON.stringify(v)}; expected true|false (or 1|0|yes|no).`,
  );
}
