// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { listBudgetedDataFiles, readGzJsonFile } from "./assets/ssot_staging.js";
import { parseJsonSafely, TOTAL_BUNDLE_BUDGET_BYTES } from "./guards.js";
import { parseWithSchema } from "./schemas.js";
import { isRecord } from "./types.js";

export const LIVE_CURRENCY_CATEGORIES = [
  "basic_orb",
  "omen",
  "bone",
  "temple",
  "flux",
  "essence",
  "perfect_or_corrupted_essence",
  "alloy",
  "liquid_emotion",
  "catalyst",
  "removed",
] as const;

export const LiveCurrencyEntrySchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9_]+$/),
  name: z.string().min(1),
  category: z.enum(LIVE_CURRENCY_CATEGORIES),
  status: z.enum(["live", "retired"]),
  pricing_mode: z.enum(["direct", "category_fallback", "catalyst_refill", "retired_none"]),
  removed_in_patch: z.string().min(1).exactOptional(),
  catalyst_tag: z.string().min(1).exactOptional(),
  note: z.string().min(1).exactOptional(),
});

export const LiveCurrencyCatalogSchema = z.strictObject({
  schema_version: z.literal(1),
  patch: z.string().min(1),
  source: z.string().min(1),
  known_retired_pending_cleanup: z.array(z.string().min(1)),
  entries: z.array(LiveCurrencyEntrySchema).min(1),
});

export type LiveCurrencyEntry = z.infer<typeof LiveCurrencyEntrySchema>;
export type LiveCurrencyCatalog = z.infer<typeof LiveCurrencyCatalogSchema>;

export interface VerifyLiveCurrencyResult {
  readonly ok: boolean;
  readonly entryCount: number;
  readonly liveCount: number;
  readonly retiredCount: number;
  readonly pendingCleanupCount: number;
  readonly budgetedDataBytes: number;
  readonly violations: readonly string[];
}

export interface LiveCurrencyAuditOptions {
  readonly removedLevers?: readonly string[];
  readonly dormantPoe1Currencies?: readonly string[];
  readonly modsviewForcedNames?: ReadonlySet<string>;
  readonly budgetedDataBytes?: number;
  readonly budgetLimitBytes?: number;
}

function collectForcedCurrencyNames(modsviewRaw: unknown): Set<string> {
  const names = new Set<string>();
  if (!isRecord(modsviewRaw) || !isRecord(modsviewRaw.classes)) return names;
  for (const cls of Object.values(modsviewRaw.classes)) {
    if (!isRecord(cls) || !isRecord(cls.pools)) continue;
    for (const poolName of ["essence", "perfect_essence", "liquid"] as const) {
      const rows = cls.pools[poolName];
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        if (isRecord(row) && typeof row.name === "string" && row.name.trim() !== "")
          names.add(row.name.trim());
      }
    }
  }
  return names;
}

const toStrings = (raw: unknown): string[] =>
  Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === "string" && v.trim() !== "")
    : [];

export function verifyLiveCurrencyCatalog(
  catalog: LiveCurrencyCatalog,
  opts?: LiveCurrencyAuditOptions,
): VerifyLiveCurrencyResult {
  const violations: string[] = [];
  const byId = new Map<string, LiveCurrencyEntry>();
  const byName = new Map<string, LiveCurrencyEntry>();
  const seenLower = new Set<string>();
  let liveCount = 0;
  let retiredCount = 0;

  for (const e of catalog.entries) {
    if (byId.has(e.id)) violations.push(`duplicate currency id: '${e.id}'`);
    byId.set(e.id, e);
    const lower = e.name.trim().toLowerCase();
    if (seenLower.has(lower)) violations.push(`duplicate currency name: '${e.name}'`);
    seenLower.add(lower);
    byName.set(e.name, e);

    if (e.status === "live") {
      liveCount += 1;
      if (e.removed_in_patch !== undefined)
        violations.push(`live '${e.id}' must not declare removed_in_patch`);
      if (e.pricing_mode === "retired_none")
        violations.push(`live '${e.id}' must not use pricing_mode 'retired_none'`);
    } else {
      retiredCount += 1;
      if (e.removed_in_patch === undefined)
        violations.push(`retired '${e.id}' must declare removed_in_patch`);
      if (e.pricing_mode !== "retired_none")
        violations.push(`retired '${e.id}' must use pricing_mode 'retired_none'`);
    }

    if (e.category === "catalyst") {
      if (e.catalyst_tag === undefined || e.pricing_mode !== "catalyst_refill")
        violations.push(`catalyst '${e.id}' must declare catalyst_tag and catalyst_refill`);
    } else if (e.catalyst_tag !== undefined) {
      violations.push(`non-catalyst '${e.id}' must not declare catalyst_tag`);
    }
  }

  const seenPending = new Set<string>();
  for (const id of catalog.known_retired_pending_cleanup) {
    if (seenPending.has(id)) violations.push(`duplicate pending cleanup id: '${id}'`);
    seenPending.add(id);
    const e = byId.get(id);
    if (e === undefined) violations.push(`pending cleanup id '${id}' not found in entries`);
    else if (e.status !== "retired") violations.push(`pending cleanup '${id}' must be retired`);
  }

  for (const name of opts?.removedLevers ?? []) {
    const e = byName.get(name);
    if (e === undefined) violations.push(`removed lever '${name}' missing from catalog`);
    else if (e.status === "live") violations.push(`removed lever '${name}' must not be live`);
  }
  for (const name of opts?.dormantPoe1Currencies ?? []) {
    if (byName.get(name)?.status === "live")
      violations.push(`dormant PoE1 currency '${name}' must not be live`);
  }
  for (const name of opts?.modsviewForcedNames ?? []) {
    const e = byName.get(name);
    if (e === undefined) violations.push(`modsview currency '${name}' missing from catalog`);
    else if (e.status !== "live") violations.push(`modsview currency '${name}' must be live`);
  }

  const budgetedDataBytes = opts?.budgetedDataBytes ?? 0;
  const budgetLimitBytes = opts?.budgetLimitBytes ?? TOTAL_BUNDLE_BUDGET_BYTES;
  if (budgetedDataBytes > budgetLimitBytes)
    violations.push(`assets/data size ${budgetedDataBytes} exceeds budget ${budgetLimitBytes}`);

  return {
    ok: violations.length === 0,
    entryCount: catalog.entries.length,
    liveCount,
    retiredCount,
    pendingCleanupCount: catalog.known_retired_pending_cleanup.length,
    budgetedDataBytes,
    violations,
  };
}

export function verifyLiveCurrencyCatalogOffline(
  assetsDataDir: string,
  budgetLimitBytes: number = TOTAL_BUNDLE_BUDGET_BYTES,
): VerifyLiveCurrencyResult {
  const catalogPath = path.join(assetsDataDir, "live_currency_catalog.json");
  const raw = parseJsonSafely(fs.readFileSync(catalogPath, "utf8"), "live_currency_catalog.json");
  const catalog = parseWithSchema(LiveCurrencyCatalogSchema, raw, "live_currency_catalog.json");

  const overridesPath = path.join(assetsDataDir, "weights_overrides.json");
  let removedLevers: string[] = [];
  let dormantPoe1Currencies: string[] = [];
  if (fs.existsSync(overridesPath)) {
    const ov = parseJsonSafely(fs.readFileSync(overridesPath, "utf8"), "weights_overrides.json");
    if (isRecord(ov)) {
      removedLevers = toStrings(ov.removed_levers_in_patch);
      dormantPoe1Currencies = toStrings(ov.dormant_poe1_currencies_blacklist);
    }
  }

  const modsviewPath = path.join(assetsDataDir, "modsview_weights.json.gz");
  const modsviewForcedNames = fs.existsSync(modsviewPath)
    ? collectForcedCurrencyNames(readGzJsonFile(modsviewPath, "modsview_weights.json.gz"))
    : undefined;
  const budgetedDataBytes = listBudgetedDataFiles(assetsDataDir).reduce((s, f) => s + f.size, 0);

  return verifyLiveCurrencyCatalog(catalog, {
    removedLevers,
    dormantPoe1Currencies,
    ...(modsviewForcedNames !== undefined ? { modsviewForcedNames } : {}),
    budgetedDataBytes,
    budgetLimitBytes,
  });
}
