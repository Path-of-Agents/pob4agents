#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { echoArg, echoPath } from "@pob4agents/core";
import { appendGithubOutputs, parseCanaryCliFlags, writeFileWithParent } from "./cli_io.js";
import {
  type BuildDiagnoseMetrics,
  type FactCardProbeSnapshot,
  METRIC_KEYS,
  type MetricKey,
  parseTapSummary,
  runSingleEngineCorpus,
  type SuiteGateSnapshot,
} from "./corpus_runner.js";

export {
  type BuildDiagnoseMetrics,
  extractBuildMetricsFromDiagnoseJson,
  extractFactCardProbeSnapshot,
  type FactCardProbeSnapshot,
  type MetricKey,
  parseTapSummary,
  runFactCardProbesCommand,
  type SuiteGateSnapshot,
} from "./corpus_runner.js";

const DEFAULT_DRIFT_THRESHOLD_PCT = 0.5;

export interface MetricDiffEntry {
  readonly metric: MetricKey;
  readonly pinned: number;
  readonly candidate: number;
  readonly delta: number;
  readonly deltaPct: number | null;
  readonly zeroBaselineTransition: boolean;
  readonly exceedsThreshold: boolean;
}

export interface BuildCorpusDiff {
  readonly buildName: string;
  readonly hasDrift: boolean;
  readonly pinnedError?: string | undefined;
  readonly candidateError?: string | undefined;
  readonly newError: boolean;
  readonly metricDiffs: readonly MetricDiffEntry[];
  readonly driftedMetrics: readonly MetricDiffEntry[];
  readonly addedRedText: readonly string[];
  readonly removedRedText: readonly string[];
}

export interface CorpusDiffReport {
  readonly schemaVersion: 1;
  readonly thresholdPct: number;
  readonly builds: readonly BuildCorpusDiff[];
  readonly driftedBuildCount: number;
  readonly errorBuildCount: number;
  readonly redTextChangedCount: number;
  readonly liveRpcGate: {
    readonly pinned: SuiteGateSnapshot | null;
    readonly candidate: SuiteGateSnapshot | null;
    readonly regressed: boolean;
  };
  readonly factCardProbes: {
    readonly pinned: FactCardProbeSnapshot | null;
    readonly candidate: FactCardProbeSnapshot | null;
    readonly newFailures: readonly string[];
  };
  readonly hasRegressions: boolean;
}

export interface CompareCorpusOptions {
  readonly thresholdPct?: number | undefined;
  readonly pinnedLiveRpc?: SuiteGateSnapshot | null | undefined;
  readonly candidateLiveRpc?: SuiteGateSnapshot | null | undefined;
  readonly pinnedFactProbes?: FactCardProbeSnapshot | null | undefined;
  readonly candidateFactProbes?: FactCardProbeSnapshot | null | undefined;
}

/** Compare a single numeric metric with guards for non-finite values and `0 -> >0` transitions. */
export function compareMetricValue(
  metric: MetricKey,
  pinned: number,
  candidate: number,
  thresholdPct = DEFAULT_DRIFT_THRESHOLD_PCT,
): MetricDiffEntry {
  if (!Number.isFinite(pinned) || !Number.isFinite(candidate)) {
    return {
      metric,
      pinned,
      candidate,
      delta: Number.NaN,
      deltaPct: null,
      zeroBaselineTransition: false,
      exceedsThreshold: true,
    };
  }
  const delta = candidate - pinned;
  if (pinned === 0) {
    const zeroBaselineTransition = candidate !== 0;
    return {
      metric,
      pinned,
      candidate,
      delta,
      deltaPct: zeroBaselineTransition ? null : 0,
      zeroBaselineTransition,
      exceedsThreshold: zeroBaselineTransition,
    };
  }
  const deltaPct = (delta / Math.abs(pinned)) * 100;
  return {
    metric,
    pinned,
    candidate,
    delta,
    deltaPct,
    zeroBaselineTransition: false,
    exceedsThreshold: Math.abs(deltaPct) > thresholdPct,
  };
}

/** Pure aggregator comparing pinned vs candidate build metrics, red-text, RPCs, and fact probes. */
export function compareBuildCorpus(
  pinnedBuilds: readonly BuildDiagnoseMetrics[],
  candidateBuilds: readonly BuildDiagnoseMetrics[],
  options: CompareCorpusOptions = {},
): CorpusDiffReport {
  const thresholdPct = options.thresholdPct ?? DEFAULT_DRIFT_THRESHOLD_PCT;
  const pinMap = new Map(pinnedBuilds.map((b) => [b.buildName, b]));
  const candMap = new Map(candidateBuilds.map((b) => [b.buildName, b]));
  const names = [...new Set([...pinMap.keys(), ...candMap.keys()])].sort((a, b) =>
    a.localeCompare(b),
  );

  const builds: BuildCorpusDiff[] = names.map((name) => {
    const [pin, cand] = [pinMap.get(name), candMap.get(name)];
    const pinnedError =
      pin === undefined ? "Missing in pinned" : pin.ok ? undefined : (pin.error ?? "Pinned error");
    const candidateError =
      cand === undefined
        ? "Missing in candidate"
        : cand.ok
          ? undefined
          : (cand.error ?? "Candidate error");
    if (pin === undefined || cand === undefined || !pin.ok || !cand.ok) {
      return {
        buildName: name,
        hasDrift: true,
        ...(pinnedError !== undefined ? { pinnedError } : {}),
        ...(candidateError !== undefined ? { candidateError } : {}),
        newError: candidateError !== undefined && pinnedError === undefined,
        metricDiffs: [],
        driftedMetrics: [],
        addedRedText: [],
        removedRedText: [],
      };
    }
    const metricDiffs = METRIC_KEYS.map((k) =>
      compareMetricValue(k, pin[k], cand[k], thresholdPct),
    );
    const driftedMetrics = metricDiffs.filter((m) => m.exceedsThreshold);
    const [pinRed, candRed] = [new Set(pin.redTextEntries), new Set(cand.redTextEntries)];
    const addedRedText = cand.redTextEntries.filter((e) => !pinRed.has(e));
    const removedRedText = pin.redTextEntries.filter((e) => !candRed.has(e));
    return {
      buildName: name,
      hasDrift: driftedMetrics.length > 0 || addedRedText.length > 0 || removedRedText.length > 0,
      newError: false,
      metricDiffs,
      driftedMetrics,
      addedRedText,
      removedRedText,
    };
  });

  const [pinnedRpc, candidateRpc] = [
    options.pinnedLiveRpc ?? null,
    options.candidateLiveRpc ?? null,
  ];
  const rpcRegressed =
    pinnedRpc?.error !== undefined ||
    candidateRpc?.error !== undefined ||
    (candidateRpc !== null &&
      (!candidateRpc.ok || (pinnedRpc !== null && candidateRpc.failed > pinnedRpc.failed)));
  const [pinnedProbes, candidateProbes] = [
    options.pinnedFactProbes ?? null,
    options.candidateFactProbes ?? null,
  ];
  const pinnedFailedSet = new Set(pinnedProbes?.failedAssertionIds ?? []);
  const newFailures = (candidateProbes?.failedAssertionIds ?? []).filter(
    (id) => !pinnedFailedSet.has(id),
  );
  const driftedBuildCount = builds.filter((b) => b.hasDrift).length;
  const errorBuildCount = builds.filter(
    (b) => b.pinnedError !== undefined || b.candidateError !== undefined,
  ).length;

  return {
    schemaVersion: 1,
    thresholdPct,
    builds,
    driftedBuildCount,
    errorBuildCount,
    redTextChangedCount: builds.filter((b) => b.addedRedText.length + b.removedRedText.length > 0)
      .length,
    liveRpcGate: { pinned: pinnedRpc, candidate: candidateRpc, regressed: rpcRegressed },
    factCardProbes: { pinned: pinnedProbes, candidate: candidateProbes, newFailures },
    hasRegressions:
      driftedBuildCount > 0 ||
      errorBuildCount > 0 ||
      rpcRegressed ||
      newFailures.length > 0 ||
      candidateProbes?.error !== undefined,
  };
}

function fmtNum(val: number): string {
  if (!Number.isFinite(val)) return String(val);
  return Math.abs(val) >= 100 ? Math.round(val).toString() : val.toFixed(1).replace(/\.0$/, "");
}

function fmtPct(e: MetricDiffEntry): string {
  if (!Number.isFinite(e.pinned) || !Number.isFinite(e.candidate)) return "non-finite";
  if (e.zeroBaselineTransition) return "0 -> non-zero";
  return e.deltaPct === null ? "n/a" : `${e.deltaPct > 0 ? "+" : ""}${e.deltaPct.toFixed(2)}%`;
}

export function formatCorpusDiffMarkdown(report: CorpusDiffReport): string {
  const lines = [
    "## Dual-Engine Corpus Diff",
    "",
    `- **Threshold**: \`>${report.thresholdPct}%\` | **Builds**: ${report.builds.length} | **Drifted**: ${report.driftedBuildCount} | **Errors**: ${report.errorBuildCount} | **Red-Text Changed**: ${report.redTextChangedCount}`,
  ];
  if (report.liveRpcGate.pinned !== null || report.liveRpcGate.candidate !== null) {
    const [p, c] = [report.liveRpcGate.pinned, report.liveRpcGate.candidate];
    const fmtGate = (g: SuiteGateSnapshot | null): string =>
      g === null
        ? "n/a"
        : g.error !== undefined
          ? `ERROR (${g.error.replace(/[\r\n\u2028\u2029]+/g, " ").replaceAll("|", "/")})`
          : `${g.passed}p/${g.failed}f/${g.skipped}s`;
    lines.push(
      `- **Live RPC Gate**: pinned (${fmtGate(p)}) -> candidate (${fmtGate(c)}) | regressed=\`${String(report.liveRpcGate.regressed)}\``,
    );
  }
  if (report.factCardProbes.candidate !== null) {
    const [p, c] = [report.factCardProbes.pinned, report.factCardProbes.candidate];
    lines.push(
      `- **Fact Card Probes**: pinned (${p ? `${p.verifiedCount}/${p.totalCards}` : "n/a"}) -> candidate (${c.verifiedCount}/${c.totalCards}) | newFailures=${report.factCardProbes.newFailures.join(", ") || "none"}`,
    );
  }
  lines.push(
    "",
    "| Build | Status | Drifted Metrics | Red-Text Delta |",
    "| --- | --- | --- | --- |",
  );
  for (const b of report.builds) {
    if (b.pinnedError !== undefined || b.candidateError !== undefined) {
      const msg = (b.candidateError ?? b.pinnedError ?? "error").replaceAll("|", "/");
      lines.push(`| \`${b.buildName}\` | ERROR | ${msg} | - |`);
      continue;
    }
    const mTxt =
      b.driftedMetrics
        .map((m) => `${m.metric}: ${fmtNum(m.pinned)} -> ${fmtNum(m.candidate)} (${fmtPct(m)})`)
        .join("; ") || "none";
    const rtTxt =
      b.addedRedText.length + b.removedRedText.length === 0
        ? "none"
        : `+${b.addedRedText.length} / -${b.removedRedText.length}`;
    lines.push(`| \`${b.buildName}\` | ${b.hasDrift ? "DRIFT" : "OK"} | ${mTxt} | ${rtTxt} |`);
  }
  return `${lines.join("\n")}\n`;
}

const VALUE_FLAGS = new Set([
  "--pinned-engine",
  "--candidate-engine",
  "--corpus-dir",
  "--cli-entry",
  "--luajit",
  "--threshold-pct",
  "--pinned-rpc-tap",
  "--candidate-rpc-tap",
  "--json-out",
  "--md-out",
  "--github-output",
]);

export function runCorpusDiffCli(argv: readonly string[]): number {
  let parsed: ReturnType<typeof parseCanaryCliFlags>;
  try {
    parsed = parseCanaryCliFlags(argv, VALUE_FLAGS);
  } catch (err) {
    process.stderr.write(`InvalidArgs: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const { values, printJson } = parsed;
  const [pinnedEngine, candidateEngine, corpusDir] = [
    values.get("--pinned-engine"),
    values.get("--candidate-engine"),
    values.get("--corpus-dir"),
  ];
  if (pinnedEngine === undefined || candidateEngine === undefined || corpusDir === undefined) {
    process.stderr.write(
      "InvalidArgs: --pinned-engine, --candidate-engine, and --corpus-dir are required.\n",
    );
    return 2;
  }
  const rawThresh = values.get("--threshold-pct");
  const thresholdPct = rawThresh !== undefined ? Number(rawThresh) : DEFAULT_DRIFT_THRESHOLD_PCT;
  if (!Number.isFinite(thresholdPct) || thresholdPct < 0) {
    process.stderr.write(`InvalidArgs: Invalid --threshold-pct ${echoArg(rawThresh ?? "")}\n`);
    return 2;
  }
  const cliEntry = values.get("--cli-entry") ?? path.resolve("apps/cli/dist/src/cli/index.js");
  if (!fs.existsSync(cliEntry)) {
    process.stderr.write(`CLI entry not found: ${echoPath(cliEntry)}\n`);
    return 1;
  }
  const luajit = values.get("--luajit");
  const pinRun = runSingleEngineCorpus(pinnedEngine, corpusDir, cliEntry, luajit);
  const candRun = runSingleEngineCorpus(candidateEngine, corpusDir, cliEntry, luajit);
  const readTap = (flag: string): SuiteGateSnapshot | null => {
    const p = values.get(flag);
    if (p === undefined) return null;
    try {
      return parseTapSummary(fs.readFileSync(p, "utf8"));
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err))
        .replace(/[\r\n\u2028\u2029]+/g, " ")
        .slice(0, 180);
      return {
        passed: 0,
        failed: 1,
        skipped: 0,
        ok: false,
        error: `Unreadable ${flag} (${echoPath(p)}): ${msg}`,
      };
    }
  };
  const report = compareBuildCorpus(pinRun.builds, candRun.builds, {
    thresholdPct,
    pinnedLiveRpc: readTap("--pinned-rpc-tap"),
    candidateLiveRpc: readTap("--candidate-rpc-tap"),
    pinnedFactProbes: pinRun.factProbes,
    candidateFactProbes: candRun.factProbes,
  });
  const markdown = formatCorpusDiffMarkdown(report);
  const jsonText = `${JSON.stringify(report, null, 2)}\n`;
  writeFileWithParent(values.get("--json-out"), jsonText);
  writeFileWithParent(values.get("--md-out"), markdown);
  appendGithubOutputs(values.get("--github-output"), {
    has_regressions: String(report.hasRegressions),
    drifted_builds: String(report.driftedBuildCount),
    error_builds: String(report.errorBuildCount),
  });
  process.stdout.write(printJson ? jsonText : markdown);
  return 0;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  process.exitCode = runCorpusDiffCli(process.argv.slice(2));
}
