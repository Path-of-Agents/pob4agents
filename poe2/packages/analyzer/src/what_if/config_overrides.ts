// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isPrototypePollutionKey,
  isRecord,
  readOptionalString,
} from "@pob4agents/core";
import { checkInput } from "@pob4agents/game-data";
import { DERIVED_CACHE_STAT_KEYS, withCowSnapshot } from "@pob4agents/lua-bridge";
import { validateConfigVarForWorker } from "../audit/config_var_validation.js";
import type { AnalyzerWorker } from "../worker_adapter.js";
import { parseConfigValue } from "./spec.js";

export type ShadowConfigOverrideValue = boolean | number | string;
export type ShadowConfigOverrides = Readonly<Record<string, ShadowConfigOverrideValue>>;

const CONFIG_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
const CUSTOM_MODS_KEY_RE = /^custom_?mods$/i;
const CONTROL_CHAR_RE = /[\r\n\u2028\u2029\0]/;

export interface ParseConfigOverridesOptions {
  readonly allowCustomMods?: boolean | undefined;
}

function validateAndCoerceConfigEntry(
  rawKey: string,
  rawVal: unknown,
  flagName: string,
  options: ParseConfigOverridesOptions = {},
): readonly [string, ShadowConfigOverrideValue] {
  const trimmed = rawKey.trim();
  if (rawKey !== trimmed) {
    const suggestions =
      trimmed.length > 0 &&
      trimmed.length <= 128 &&
      CONFIG_KEY_RE.test(trimmed) &&
      !isPrototypePollutionKey(trimmed)
        ? [trimmed]
        : [];
    throw new AppError(
      "POE2-INVALID-FIELD",
      "InvalidArgs",
      `Config key '${echoArg(rawKey)}' in ${flagName} must not contain leading or trailing whitespace.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { field: echoArg(rawKey), suggestions },
      },
    );
  }
  const key = trimmed;
  if (key.length === 0 || key.length > 128 || !CONFIG_KEY_RE.test(key)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid config key '${echoArg(rawKey)}' in ${flagName}; expected an alphanumeric PoB2 config variable name (e.g. enemyDistance, enemyLightningResist).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (isPrototypePollutionKey(key)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Forbidden prototype key '${echoArg(key)}' in ${flagName}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (options.allowCustomMods !== true && CUSTOM_MODS_KEY_RE.test(key)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Shadow ${flagName} override cannot set '${key}' (R-06: never inject customMods via shadow config overrides).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  checkInput(key, "config_var");

  if (typeof rawVal === "boolean") {
    return [key, rawVal];
  }
  if (typeof rawVal === "number") {
    if (!Number.isFinite(rawVal)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option ${flagName} key '${key}' requires a finite numeric, boolean, or string value.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return [key, rawVal];
  }
  if (typeof rawVal !== "string") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option ${flagName} key '${key}' requires a boolean, number, or string value.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (CONTROL_CHAR_RE.test(rawVal) || rawVal.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option ${flagName} key '${key}' requires a non-empty single-line value (got '${echoArg(rawVal)}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const coerced = parseConfigValue(rawVal.trim());
  if (typeof coerced === "boolean") {
    return [key, coerced];
  }
  if (typeof coerced === "number") {
    if (!Number.isFinite(coerced)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option ${flagName} key '${key}' has non-finite numeric value '${echoArg(rawVal)}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return [key, coerced];
  }
  return [key, String(coerced)];
}

/**
 * Parse repeatable CLI `key=val` config overrides (`--set key=val`, `--config key=val`).
 */
export function parseKeyValueConfigOverrides(
  entries: readonly string[],
  flagName: string,
  options: ParseConfigOverridesOptions = {},
): ShadowConfigOverrides {
  const out: Record<string, ShadowConfigOverrideValue> = Object.create(null);
  for (const rawEntry of entries) {
    const eqIdx = rawEntry.indexOf("=");
    if (eqIdx <= 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option ${flagName} expects 'key=val' format (got '${echoArg(rawEntry)}').`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: `Example: ${flagName} enemyDistance=1 ${flagName} enemyLightningResist=0`,
        },
      );
    }
    const rawKey = rawEntry.slice(0, eqIdx);
    const rawVal = rawEntry.slice(eqIdx + 1);
    const [key, val] = validateAndCoerceConfigEntry(rawKey, rawVal, flagName, options);
    out[key] = val;
  }
  return Object.fromEntries(Object.entries(out));
}

/**
 * Validate a JSON record of shadow config overrides (e.g. daemon RPC `config_overrides`).
 */
export function validateConfigOverridesRecord(
  raw: unknown,
  flagName = "--config",
  options: ParseConfigOverridesOptions = {},
): ShadowConfigOverrides | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!isRecord(raw)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Parameter 'config_overrides' must be a key/value object.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const entries = Object.entries(raw);
  if (entries.length === 0) {
    return undefined;
  }
  const out: Record<string, ShadowConfigOverrideValue> = Object.create(null);
  for (const [k, v] of entries) {
    const [key, val] = validateAndCoerceConfigEntry(k, v, flagName, options);
    out[key] = val;
  }
  return Object.fromEntries(Object.entries(out));
}

export interface ShadowConfigRunResult<T> {
  readonly result: T;
  readonly shadowVerified: boolean;
  readonly shadowRestoreFallback?: string | undefined;
}

/**
 * Execute `fn` inside a zero-residue CoW snapshot with temporary `set_config` overrides.
 * The source build slot is always restored and drift-verified on exit (including errors).
 */
export async function withShadowConfigOverrides<T>(
  worker: AnalyzerWorker,
  overrides: ShadowConfigOverrides | undefined,
  fn: (worker: AnalyzerWorker) => Promise<T>,
): Promise<ShadowConfigRunResult<T>> {
  const entries = overrides !== undefined ? Object.entries(overrides) : [];
  if (entries.length === 0) {
    return { result: await fn(worker), shadowVerified: true };
  }
  for (const [rawKey] of entries) {
    if (rawKey !== rawKey.trim()) {
      await validateConfigVarForWorker(worker, rawKey, { engineDir: worker.engineDir });
    }
  }
  const validated = validateConfigOverridesRecord(overrides, "--config", {
    allowCustomMods: false,
  });
  const validatedEntries = validated !== undefined ? Object.entries(validated) : [];
  if (validatedEntries.length === 0) {
    return { result: await fn(worker), shadowVerified: true };
  }

  for (const [key] of validatedEntries) {
    await validateConfigVarForWorker(worker, key, { engineDir: worker.engineDir });
  }

  const cowRes = await withCowSnapshot(
    worker,
    async (w) => {
      for (const [key, value] of validatedEntries) {
        await w.call("set_config", { var: key, value });
      }
      const origLastGoodCode = worker.lastGoodCode;
      try {
        // Capture shadowed code once so any nested CoW fallback stays on the shadowed config.
        const exported = await w.call("export_code", {}).catch(() => null);
        const shadowedCode = exported !== null ? readOptionalString(exported, "code") : undefined;
        if (shadowedCode !== undefined && shadowedCode.length > 0) {
          worker.lastGoodCode = shadowedCode;
        }
        return await fn(worker);
      } finally {
        worker.lastGoodCode = origLastGoodCode;
      }
    },
    {
      apply: false,
      scope: "ACTIVE_SETS",
      verifyRestore: true,
      isolatedDerivedStats: DERIVED_CACHE_STAT_KEYS,
    },
  );

  return {
    result: cowRes.detail,
    shadowVerified: cowRes.verified,
    ...(cowRes.restoreFallback !== undefined
      ? { shadowRestoreFallback: cowRes.restoreFallback }
      : {}),
  };
}
