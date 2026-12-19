// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  type TabletInspectExpected,
  validateEnvelope,
  validateTabletInspectOutput,
} from "../comparator.js";
import { buildTargetEnv, runCommandAsync, runWithConcurrency } from "../oracle/targets.js";
import {
  isRecord,
  type ParityCheckRecord,
  type ParityPaths,
  type ParityTarget,
  type RegisteredCommandsMap,
} from "../types.js";

const ONE_USE_UNIQUES: ReadonlyArray<{ readonly strategy: string; readonly unique: string }> = [
  { strategy: "boss", unique: "Mastered Domain" },
  { strategy: "boss", unique: "The Grand Project" },
  { strategy: "xp", unique: "Visions of Paradise" },
  { strategy: "abyss", unique: "Unforeseen Consequences" },
] as const;

const REALMS = ["intl", "tw", "cn"] as const;

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function readJsonFile(filePath: string): unknown {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return parsed;
}

function readStringField(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" ? val : undefined;
}

function readNumberField(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  return typeof val === "number" ? val : undefined;
}

function readBooleanField(obj: Record<string, unknown>, key: string): boolean | undefined {
  const val = obj[key];
  return typeof val === "boolean" ? val : undefined;
}

function parseExpectedTabletCase(raw: Record<string, unknown>): TabletInspectExpected | null {
  const canonicalBase = readStringField(raw, "canonicalBase");
  const rarity = readStringField(raw, "rarity");
  const usesRemaining = readNumberField(raw, "usesRemaining");
  const maxUses = readNumberField(raw, "maxUses");
  const verdict = readStringField(raw, "verdict");
  if (
    canonicalBase === undefined ||
    rarity === undefined ||
    usesRemaining === undefined ||
    maxUses === undefined ||
    verdict === undefined
  ) {
    return null;
  }
  const uniqueNameVal = raw.uniqueName;
  const baseType = readStringField(raw, "baseType");
  const corrupted = readBooleanField(raw, "corrupted");
  const prefixCount = readNumberField(raw, "prefixCount");
  const suffixCount = readNumberField(raw, "suffixCount");
  const openPrefix = readNumberField(raw, "openPrefix");
  const openSuffix = readNumberField(raw, "openSuffix");
  const synergyContains = readStringField(raw, "synergyContains");
  const reverseRollApplies = readBooleanField(raw, "reverseRollApplies");
  const reverseRollValue = readNumberField(raw, "reverseRollValue");
  const reverseRollAssessment = readStringField(raw, "reverseRollAssessment");
  const requireWeightDisclosure = readBooleanField(raw, "requireWeightDisclosure");

  return {
    canonicalBase,
    rarity,
    usesRemaining,
    maxUses,
    verdict,
    ...(baseType !== undefined ? { baseType } : {}),
    ...(uniqueNameVal === null
      ? { uniqueName: null }
      : typeof uniqueNameVal === "string"
        ? { uniqueName: uniqueNameVal }
        : {}),
    ...(corrupted !== undefined ? { corrupted } : {}),
    ...(prefixCount !== undefined ? { prefixCount } : {}),
    ...(suffixCount !== undefined ? { suffixCount } : {}),
    ...(openPrefix !== undefined ? { openPrefix } : {}),
    ...(openSuffix !== undefined ? { openSuffix } : {}),
    ...(synergyContains !== undefined ? { synergyContains } : {}),
    ...(reverseRollApplies !== undefined ? { reverseRollApplies } : {}),
    ...(reverseRollValue !== undefined ? { reverseRollValue } : {}),
    ...(reverseRollAssessment !== undefined ? { reverseRollAssessment } : {}),
    ...(requireWeightDisclosure !== undefined ? { requireWeightDisclosure } : {}),
  };
}

export function extractExplicitStats(
  statsDoc: unknown,
): Array<{ readonly id: string; readonly text: string }> {
  const out: Array<{ readonly id: string; readonly text: string }> = [];
  if (!isRecord(statsDoc) || !isUnknownArray(statsDoc.result)) {
    return out;
  }
  for (const group of statsDoc.result) {
    if (!isRecord(group) || group.id !== "explicit" || !isUnknownArray(group.entries)) {
      continue;
    }
    for (const entry of group.entries) {
      if (isRecord(entry) && typeof entry.id === "string" && typeof entry.text === "string") {
        out.push({ id: entry.id, text: entry.text });
      }
    }
  }
  return out;
}

function collectQueryFilterIds(queryPayload: unknown): string[] {
  const ids: string[] = [];
  if (!isRecord(queryPayload) || !isRecord(queryPayload.query)) {
    return ids;
  }
  const stats = queryPayload.query.stats;
  if (!isUnknownArray(stats)) {
    return ids;
  }
  for (const group of stats) {
    if (!isRecord(group) || !isUnknownArray(group.filters)) {
      continue;
    }
    for (const f of group.filters) {
      if (isRecord(f) && typeof f.id === "string") {
        ids.push(f.id);
      }
    }
  }
  return ids;
}

function readQueryStatusOption(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.queryPayload)) {
    return null;
  }
  const q = payload.queryPayload.query;
  if (!isRecord(q) || !isRecord(q.status) || typeof q.status.option !== "string") {
    return null;
  }
  return q.status.option;
}

function readMinUsesFilterValue(payload: unknown): number | null {
  if (!isRecord(payload) || !isRecord(payload.queryPayload)) {
    return null;
  }
  const q = payload.queryPayload.query;
  if (!isRecord(q) || !isUnknownArray(q.stats)) {
    return null;
  }
  for (const group of q.stats) {
    if (!isRecord(group) || !isUnknownArray(group.filters)) {
      continue;
    }
    for (const f of group.filters) {
      if (
        isRecord(f) &&
        f.id === "pseudo.pseudo_number_of_uses_remaining" &&
        isRecord(f.value) &&
        typeof f.value.min === "number"
      ) {
        return f.value.min;
      }
    }
  }
  return null;
}

export async function runGate2TabletManifest(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord> {
  const manifest = readJsonFile(paths.tabletsManifestPath);
  const cases = isRecord(manifest) && isUnknownArray(manifest.cases) ? manifest.cases : [];
  const failures: string[] = [];
  let inspectRuns = 0;

  await runWithConcurrency(cases, 4, async (entry) => {
    if (!isRecord(entry) || typeof entry.file !== "string" || !isRecord(entry.expected)) {
      failures.push("malformed manifest entry");
      return;
    }
    const id = readStringField(entry, "id") ?? entry.file;
    const realm = readStringField(entry, "realm") ?? "intl";
    const expected = parseExpectedTabletCase(entry.expected);
    if (expected === null) {
      failures.push(`${id}: invalid expected contract`);
      return;
    }
    const filePath = path.join(paths.tabletsDir, entry.file);
    const res = await runCommandAsync(
      candidate.buildCommand(["tablet", "inspect", "--file", filePath, "--realm", realm, "--json"]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    );
    inspectRuns += 1;
    if (res.exitCode !== 0) {
      failures.push(`${id}: exitCode=${res.exitCode}`);
      return;
    }
    const errs = validateTabletInspectOutput(res.json, expected);
    if (errs.length > 0) {
      failures.push(`${id}: ${errs.join("; ")}`);
    }
    if (readQueryStatusOption(res.json) !== "securable") {
      failures.push(`${id}: queryPayload.query.status.option != "securable"`);
    }
  });

  return {
    name: "gate2.tablet_inspect_manifest",
    passed: failures.length === 0 && inspectRuns === 10,
    skipped: false,
    detail:
      failures.length === 0
        ? "10/10 manifest cases verified (reverseRollAudit, R-10, securable)"
        : failures.slice(0, 4).join(" | "),
  };
}

async function runGate2SecurableAndUniques(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord> {
  const planFailures: string[] = [];
  for (const realm of REALMS) {
    const res = await runCommandAsync(
      candidate.buildCommand([
        "tablet",
        "plan",
        "--strategy",
        "breach",
        "--realm",
        realm,
        "--json",
      ]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    );
    if (res.exitCode !== 0 || !isRecord(res.json)) {
      planFailures.push(`breach/${realm}: exit=${res.exitCode}`);
      continue;
    }
    const envErrs = validateEnvelope(res.json, true);
    if (envErrs.length > 0) {
      planFailures.push(`breach/${realm}: ${envErrs.join(",")}`);
    }
    if (readQueryStatusOption(res.json) !== "securable") {
      planFailures.push(`breach/${realm}: status.option != "securable"`);
    }
    if (res.json.minUsesApplied !== 10 || readMinUsesFilterValue(res.json) !== 10) {
      planFailures.push(`breach/${realm}: expected minUsesApplied=10`);
    }
    if (res.json.unlockedSlots !== 3) {
      planFailures.push(`breach/${realm}: unlockedSlots=${String(res.json.unlockedSlots)} != 3`);
    }
  }

  for (const { strategy, unique } of ONE_USE_UNIQUES) {
    const res = await runCommandAsync(
      candidate.buildCommand([
        "tablet",
        "plan",
        "--strategy",
        strategy,
        "--unique",
        unique,
        "--realm",
        "intl",
        "--json",
      ]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    );
    if (res.exitCode !== 0 || !isRecord(res.json)) {
      planFailures.push(`${unique}: exit=${res.exitCode}`);
      continue;
    }
    if (readQueryStatusOption(res.json) !== "securable") {
      planFailures.push(`${unique}: status.option != "securable"`);
    }
    if (res.json.minUsesApplied !== 1 || readMinUsesFilterValue(res.json) !== 1) {
      planFailures.push(
        `${unique}: minUsesApplied=${String(res.json.minUsesApplied)} filterMin=${String(readMinUsesFilterValue(res.json))} (expected 1)`,
      );
    }
  }

  return {
    name: "gate2.tablet_plan_securable_and_1use_uniques",
    passed: planFailures.length === 0,
    skipped: false,
    detail:
      planFailures.length === 0
        ? "verified securable hard-lock across intl/tw/cn and minUsesApplied=1 on all 4 1-use uniques"
        : planFailures.slice(0, 4).join(" | "),
  };
}

async function runGate2ScenarioC(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord> {
  const scenarioFailures: string[] = [];
  const expectedByStrategy: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["abyss", ["RANDOM_MODS_BRICK_RISK"]],
    ["boss", ["RANDOM_MODS_BRICK_RISK", "BOSS_DOUBLE_MOD_COMBO"]],
    ["breach", ["RANDOM_MODS_BRICK_RISK"]],
    ["xp", ["RANDOM_MODS_BRICK_RISK", "XP_UNSAFE_AMPLIFIERS"]],
  ];
  const observedCodes = new Set<string>();
  for (const [strategy, expectedCodes] of expectedByStrategy) {
    const res = await runCommandAsync(
      candidate.buildCommand([
        "tablet",
        "plan",
        "--strategy",
        strategy,
        "--build-summary",
        paths.riskySummaryPath,
        "--json",
      ]),
      { cwd: paths.repoRoot, env: candidate.env, timeoutMs: 20_000 },
    );
    if (res.exitCode !== 0 || !isRecord(res.json)) {
      scenarioFailures.push(`${strategy}: exit=${res.exitCode}`);
      continue;
    }
    const warnings = isUnknownArray(res.json.buildWarnings) ? res.json.buildWarnings : [];
    const codes = new Set<string>();
    for (const w of warnings) {
      if (isRecord(w) && typeof w.code === "string") {
        codes.add(w.code);
        observedCodes.add(w.code);
      }
    }
    for (const reqCode of expectedCodes) {
      if (!codes.has(reqCode)) {
        scenarioFailures.push(`${strategy}: missing warning '${reqCode}'`);
      }
    }
  }
  return {
    name: "gate2.tablet_plan_scenario_c_amplifiers",
    passed: scenarioFailures.length === 0,
    skipped: false,
    detail:
      scenarioFailures.length === 0
        ? `verified Scenario C amplifier warnings: [${[...observedCodes].sort().join(", ")}]`
        : scenarioFailures.join(" | "),
  };
}

async function runGate2DriftedBreaker(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord> {
  const driftedStats = extractExplicitStats(
    readJsonFile(path.join(paths.driftedMetaDir, "intl_stats.json")),
  );
  const validDriftedIds = new Set<string>([
    "pseudo.pseudo_number_of_uses_remaining",
    ...driftedStats.map((s) => s.id),
  ]);
  const driftedEnv = buildTargetEnv(paths, candidate.runtimeDir, {
    POB2_META_FIXTURE_DIR: paths.driftedMetaDir,
  });
  const driftedRes = await runCommandAsync(
    candidate.buildCommand([
      "tablet",
      "plan",
      "--strategy",
      "breach",
      "--realm",
      "intl",
      "--meta-dir",
      paths.driftedMetaDir,
      "--json",
    ]),
    { cwd: paths.repoRoot, env: driftedEnv, timeoutMs: 20_000 },
  );
  const driftedFailures: string[] = [];
  if (driftedRes.exitCode !== 0 || !isRecord(driftedRes.json)) {
    driftedFailures.push(`exitCode=${driftedRes.exitCode}`);
  } else {
    if (driftedRes.json.fallbackApplied !== true) {
      driftedFailures.push(`fallbackApplied=${String(driftedRes.json.fallbackApplied)} != true`);
    }
    const driftWarnings = isUnknownArray(driftedRes.json.driftWarnings)
      ? driftedRes.json.driftWarnings
      : [];
    if (driftWarnings.length === 0) {
      driftedFailures.push("driftWarnings is empty");
    }
    if (readQueryStatusOption(driftedRes.json) !== "securable") {
      driftedFailures.push("status.option != 'securable'");
    }
    const filterIds = collectQueryFilterIds(driftedRes.json.queryPayload);
    const unresolved = filterIds.filter((fid) => !validDriftedIds.has(fid));
    if (unresolved.length > 0) {
      driftedFailures.push(`unresolved stat_id(s): ${unresolved.join(", ")}`);
    }
  }
  return {
    name: "gate2.tablet_plan_drifted_1_0_breaker",
    passed: driftedFailures.length === 0,
    skipped: false,
    detail:
      driftedFailures.length === 0
        ? "verified drifted_1_0 circuit breaker (fallbackApplied=true, non-empty driftWarnings, 0 unresolved stat_id)"
        : driftedFailures.join(" | "),
  };
}

export async function runGate2TabletPlanChecks(
  paths: ParityPaths,
  candidate: ParityTarget,
): Promise<ParityCheckRecord[]> {
  return [
    await runGate2SecurableAndUniques(paths, candidate),
    await runGate2ScenarioC(paths, candidate),
    await runGate2DriftedBreaker(paths, candidate),
  ];
}

export async function runGate2Cn401ZeroLeak(
  paths: ParityPaths,
  candidate: ParityTarget,
  _registered?: RegisteredCommandsMap,
): Promise<ParityCheckRecord> {
  const secretToken = "PARITY_CN_SECRET_SESSID_DO_NOT_LEAK_948271";
  let requestCount = 0;

  const server = http.createServer((_req, res) => {
    requestCount += 1;
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: { code: 8, message: "Unauthorized" } }));
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  try {
    const addr = server.address();
    if (addr === null || typeof addr === "string") {
      throw new Error("Failed to bind loopback HTTP 401 test server.");
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const env = buildTargetEnv(paths, candidate.runtimeDir, {
      POB2_OFFLINE: undefined,
      POB2_CN_POESESSID: secretToken,
      POB2_CN_TRADE_BASE_URL: baseUrl,
    });
    const cnFile = path.join(paths.tabletsDir, "cn_abyss_drain.txt");
    const res = await runCommandAsync(
      candidate.buildCommand([
        "tablet",
        "inspect",
        "--file",
        cnFile,
        "--realm",
        "cn",
        "--price",
        "--json",
      ]),
      { cwd: paths.repoRoot, env, timeoutMs: 20_000 },
    );

    const leaked = res.stdout.includes(secretToken) || res.stderr.includes(secretToken);
    if (leaked) {
      return {
        name: "gate2.cn_401_l0_fallback_zero_leak",
        passed: false,
        skipped: false,
        detail: "SECURITY FAILURE: POB2_CN_POESESSID leaked into CLI stdout/stderr!",
      };
    }

    if (res.exitCode !== 0 || !isRecord(res.json) || !isRecord(res.json.price)) {
      return {
        name: "gate2.cn_401_l0_fallback_zero_leak",
        passed: false,
        skipped: false,
        detail: `exitCode=${res.exitCode}, missing price payload`,
      };
    }

    const price = res.json.price;

    const tierOk = price.tier === "L0" && price.authFallback === true;
    const reasonOk = price.degradedReason === "cn_session_expired";
    const ok = tierOk && reasonOk && requestCount >= 1;
    return {
      name: "gate2.cn_401_l0_fallback_zero_leak",
      passed: ok,
      skipped: false,
      detail: ok
        ? `loopback HTTP 401 (${requestCount} req) -> tier=L0, authFallback=true, degradedReason="cn_session_expired", ZERO POB2_CN_POESESSID leak`
        : `tier=${String(price.tier)}, authFallback=${String(price.authFallback)}, degradedReason=${String(price.degradedReason)}, requests=${requestCount}`,
    };
  } finally {
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
  }
}
