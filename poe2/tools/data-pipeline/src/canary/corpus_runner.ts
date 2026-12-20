// SPDX-License-Identifier: GPL-3.0-only
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isRecord, isUnknownArray, ownValue, readNumberOr, readStringOr } from "@pob4agents/core";

export const METRIC_KEYS = [
  "combinedDps",
  "totalDps",
  "totalEhp",
  "life",
  "spirit",
  "fireRes",
  "coldRes",
  "lightningRes",
  "chaosRes",
] as const;

export type MetricKey = (typeof METRIC_KEYS)[number];

export interface BuildDiagnoseMetrics {
  readonly buildName: string;
  readonly ok: boolean;
  readonly error?: string | undefined;
  readonly combinedDps: number;
  readonly totalDps: number;
  readonly totalEhp: number;
  readonly life: number;
  readonly spirit: number;
  readonly fireRes: number;
  readonly coldRes: number;
  readonly lightningRes: number;
  readonly chaosRes: number;
  readonly redTextEntries: readonly string[];
}

export interface SuiteGateSnapshot {
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly ok: boolean;
}

export interface FactCardProbeSnapshot {
  readonly totalCards: number;
  readonly verifiedCount: number;
  readonly needsReviewCount: number;
  readonly failedAssertionIds: readonly string[];
}

function nestedRecord(obj: unknown, key: string): Record<string, unknown> | null {
  if (!isRecord(obj)) return null;
  const val = ownValue(obj, key);
  return isRecord(val) ? val : null;
}

function makeErrorMetrics(buildName: string, error: string): BuildDiagnoseMetrics {
  return {
    buildName,
    ok: false,
    error,
    combinedDps: 0,
    totalDps: 0,
    totalEhp: 0,
    life: 0,
    spirit: 0,
    fireRes: 0,
    coldRes: 0,
    lightningRes: 0,
    chaosRes: 0,
    redTextEntries: [],
  };
}

function collectRedText(bucket: unknown, out: Set<string>): void {
  if (!isUnknownArray(bucket)) return;
  for (const item of bucket) {
    if (!isRecord(item)) continue;
    const line = readStringOr(item, "line", "").replace(/\s+/g, " ").trim();
    const src = readStringOr(item, "sourceName", "");
    if (line.length > 0 || src.length > 0) {
      out.add(
        `${readStringOr(item, "tier", "unknown")}|${readStringOr(item, "sourceKind", "unknown")}|${src}|${line}`,
      );
    }
  }
}

/** Narrow a `pob2 diagnose --json` payload into deterministic numeric & red-text metrics. */
export function extractBuildMetricsFromDiagnoseJson(
  buildName: string,
  payload: unknown,
): BuildDiagnoseMetrics {
  const summary = nestedRecord(payload, "summary");
  const audit = nestedRecord(payload, "audit");
  if (summary === null || audit === null) {
    return makeErrorMetrics(buildName, "Invalid diagnose JSON payload: missing summary or audit");
  }
  const offence = nestedRecord(summary, "offence");
  const primaryDps = readNumberOr(summary, "primaryDps", 0);
  const resists = nestedRecord(nestedRecord(audit, "resistances"), "elements");
  const readRes = (el: string): number => readNumberOr(nestedRecord(resists, el) ?? {}, "final", 0);
  const redSet = new Set<string>();
  const unsupported = nestedRecord(audit, "unsupportedMods");
  if (unsupported !== null) {
    for (const k of ["coreSuspects", "impactful", "lowRelevance"] as const) {
      collectRedText(ownValue(unsupported, k), redSet);
    }
  }
  return {
    buildName,
    ok: true,
    combinedDps: offence !== null ? readNumberOr(offence, "CombinedDPS", primaryDps) : primaryDps,
    totalDps: offence !== null ? readNumberOr(offence, "TotalDPS", primaryDps) : primaryDps,
    totalEhp: readNumberOr(summary, "totalEhp", 0),
    life: readNumberOr(summary, "life", 0),
    spirit: readNumberOr(summary, "spirit", 0),
    fireRes: readRes("Fire"),
    coldRes: readRes("Cold"),
    lightningRes: readRes("Lightning"),
    chaosRes: readRes("Chaos"),
    redTextEntries: [...redSet].sort((a, b) => a.localeCompare(b)),
  };
}

/** Narrow a `pob2 ground --verify --json` payload into a deterministic probe summary. */
export function extractFactCardProbeSnapshot(payload: unknown): FactCardProbeSnapshot {
  if (!isRecord(payload)) {
    return { totalCards: 0, verifiedCount: 0, needsReviewCount: 0, failedAssertionIds: [] };
  }
  const failed = new Set<string>();
  const entries = ownValue(payload, "entries");
  if (isUnknownArray(entries)) {
    for (const entry of entries) {
      const results = isRecord(entry) ? ownValue(entry, "results") : undefined;
      if (!isUnknownArray(results)) continue;
      for (const r of results) {
        if (!isRecord(r)) continue;
        const id = readStringOr(r, "assertionId", "");
        if (ownValue(r, "passed") !== true && ownValue(r, "skipped") !== true && id.length > 0) {
          failed.add(id);
        }
      }
    }
  }
  return {
    totalCards: readNumberOr(payload, "totalCards", 0),
    verifiedCount: readNumberOr(payload, "verifiedCount", 0),
    needsReviewCount: readNumberOr(payload, "needsReviewCount", 0),
    failedAssertionIds: [...failed].sort((a, b) => a.localeCompare(b)),
  };
}

/** Parse Node.js `--test-reporter=tap` summary counts into a gate snapshot. */
export function parseTapSummary(tapText: string): SuiteGateSnapshot {
  const count = (label: string): number => {
    const m = new RegExp(`^# ${label} (\\d+)$`, "m").exec(tapText);
    return m?.[1] !== undefined ? Number.parseInt(m[1], 10) : 0;
  };
  const [passed, failed, skipped] = [count("pass"), count("fail"), count("skipped")];
  return { passed, failed, skipped, ok: passed >= 1 && failed === 0 && skipped === 0 };
}

/** Run every `.xml` build in `corpusDir` + `ground --verify` against an isolated PoB2 engine dir. */
export function runSingleEngineCorpus(
  engineDir: string,
  corpusDir: string,
  cliEntry: string,
  luajitBin?: string,
): {
  readonly builds: readonly BuildDiagnoseMetrics[];
  readonly factProbes: FactCardProbeSnapshot;
} {
  const absCorpus = path.resolve(corpusDir);
  const xmlFiles = fs
    .readdirSync(absCorpus)
    .filter((f) => f.endsWith(".xml"))
    .sort((a, b) => a.localeCompare(b));
  const tmpRt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-canary-corpus-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    POB2_RUNTIME_DIR: tmpRt,
    POB2_ENGINE_DIR: path.resolve(engineDir),
    POB2_OFFLINE: "1",
    ...(luajitBin !== undefined ? { POB2_LUAJIT: path.resolve(luajitBin) } : {}),
  };
  const builds: BuildDiagnoseMetrics[] = [];
  let factProbes: FactCardProbeSnapshot = {
    totalCards: 0,
    verifiedCount: 0,
    needsReviewCount: 0,
    failedAssertionIds: [],
  };
  try {
    for (const file of xmlFiles) {
      try {
        execFileSync(process.execPath, [cliEntry, "load", path.join(absCorpus, file), "--json"], {
          env,
          encoding: "utf8",
          timeout: 45_000,
        });
        const diagRaw = execFileSync(process.execPath, [cliEntry, "diagnose", "--json"], {
          env,
          encoding: "utf8",
          timeout: 45_000,
        });
        builds.push(extractBuildMetricsFromDiagnoseJson(file, JSON.parse(diagRaw)));
      } catch (err) {
        const msg =
          err instanceof Error ? (err.message.split(/\r?\n/)[0] ?? err.message) : String(err);
        builds.push(makeErrorMetrics(file, msg.slice(0, 180)));
      }
    }
    try {
      const groundRaw = execFileSync(process.execPath, [cliEntry, "ground", "--verify", "--json"], {
        env,
        encoding: "utf8",
        timeout: 30_000,
      });
      factProbes = extractFactCardProbeSnapshot(JSON.parse(groundRaw));
    } catch {
      // Leave default empty probe snapshot if ground --verify fails.
    }
  } finally {
    try {
      execFileSync(process.execPath, [cliEntry, "stop"], { env, stdio: "ignore", timeout: 10_000 });
    } catch {}
    try {
      fs.rmSync(tmpRt, { recursive: true, force: true });
    } catch {}
  }
  return { builds, factProbes };
}
