#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord, isUnknownArray, ownValue, readStringOr } from "@pob4agents/core";
import { z } from "zod";
import { parseJsonSafely } from "../guards.js";
import { extractPoe2dbEntityMap, sanitizeDiagnosticText } from "../poe2db/html_parser.js";
import { fetchHtmlWithProxy } from "../poe2db/http_client.js";
import { appendGithubOutputs, parseCanaryCliFlags, writeFileWithParent } from "./cli_io.js";

export type ProbeAlertLevel = "green" | "yellow" | "red";
export type ExternalProbeId = "d2core" | "poe2db" | "trade2_meta_intl";

const ProbeStrikeEntrySchema = z
  .object({
    consecutiveFailures: z.number().int().nonnegative(),
    status: z.enum(["green", "yellow", "red"]),
    lastCheckedAt: z.string().min(1),
    lastError: z.string().exactOptional(),
  })
  .strict();

export type ProbeStrikeEntry = z.infer<typeof ProbeStrikeEntrySchema>;

const ProbeStateFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    updatedAt: z.string().min(1),
    targets: z.record(z.string(), ProbeStrikeEntrySchema),
  })
  .strict();

export type ProbeStateFile = z.infer<typeof ProbeStateFileSchema>;

export interface ProbeFetchResponse {
  readonly status: number;
  readonly body: string;
}

export type ProbeFetchFn = (url: string) => Promise<ProbeFetchResponse>;

export interface ExternalProbeTarget {
  readonly id: ExternalProbeId;
  readonly label: string;
  readonly url: string;
  readonly validate: (res: ProbeFetchResponse) => { readonly ok: boolean; readonly detail: string };
}

export interface ExternalProbeObservation {
  readonly id: ExternalProbeId;
  readonly label: string;
  readonly url: string;
  readonly ok: boolean;
  readonly httpStatus: number | null;
  readonly detail: string;
}

export interface ExternalProbeTargetReport extends ExternalProbeObservation {
  readonly consecutiveFailures: number;
  readonly status: ProbeAlertLevel;
}

export interface ExternalProbesReport {
  readonly schemaVersion: 1;
  readonly checkedAt: string;
  readonly overallStatus: ProbeAlertLevel;
  readonly targets: readonly ExternalProbeTargetReport[];
  readonly nextState: ProbeStateFile;
}

const CF_CHALLENGE_RE =
  /(?:<title>\s*Just a moment\.\.\.\s*<\/title>|cf-browser-verification|_cf_chl_opt|challenge-platform)/i;

const DEFAULT_EXTERNAL_PROBE_TARGETS: readonly ExternalProbeTarget[] = [
  {
    id: "d2core",
    label: "d2core PoE2",
    url: "https://www.d2core.com/",
    validate(res) {
      if (res.status !== 200) return { ok: false, detail: `HTTP ${res.status}` };
      if (CF_CHALLENGE_RE.test(res.body)) return { ok: false, detail: "Cloudflare challenge page" };
      if (res.body.length < 512)
        return { ok: false, detail: `Short HTML body (${res.body.length}B)` };
      if (!/d2core|poe2/i.test(res.body)) {
        return { ok: false, detail: "Missing expected d2core/poe2 page markers" };
      }
      return { ok: true, detail: `HTTP 200 (${res.body.length}B)` };
    },
  },
  {
    id: "poe2db",
    label: "poe2db CN Skill Gems",
    url: "https://poe2db.tw/cn/Skill_Gems",
    validate(res) {
      if (res.status !== 200) return { ok: false, detail: `HTTP ${res.status}` };
      if (CF_CHALLENGE_RE.test(res.body)) return { ok: false, detail: "Cloudflare challenge page" };
      const entities = extractPoe2dbEntityMap(res.body, "gem");
      if (entities.size < 100) {
        return { ok: false, detail: `Parsed only ${entities.size} gem links (expected >= 100)` };
      }
      return { ok: true, detail: `HTTP 200 (${entities.size} gem links parsed)` };
    },
  },
  {
    id: "trade2_meta_intl",
    label: "Trade2 Official Meta Stats (INTL)",
    url: "https://www.pathofexile.com/api/trade2/data/stats",
    validate(res) {
      if (res.status !== 200) return { ok: false, detail: `HTTP ${res.status}` };
      if (CF_CHALLENGE_RE.test(res.body)) return { ok: false, detail: "Cloudflare challenge page" };
      let parsed: unknown;
      try {
        parsed = parseJsonSafely(res.body, "trade2_meta_intl");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, detail: `Invalid JSON: ${sanitizeDiagnosticText(msg, 120)}` };
      }
      const result = isRecord(parsed) ? ownValue(parsed, "result") : undefined;
      if (!isUnknownArray(result)) return { ok: false, detail: "Missing top-level 'result' array" };
      const groupIds = new Set<string>();
      let entryCount = 0;
      for (const group of result) {
        if (!isRecord(group)) continue;
        const id = readStringOr(group, "id", "");
        if (id.length > 0) groupIds.add(id);
        const entries = ownValue(group, "entries");
        if (isUnknownArray(entries)) entryCount += entries.length;
      }
      for (const reqGroup of ["pseudo", "explicit", "implicit"]) {
        if (!groupIds.has(reqGroup)) {
          return { ok: false, detail: `Missing required stat group '${reqGroup}'` };
        }
      }
      if (entryCount < 500) {
        return { ok: false, detail: `Too few stat entries (${entryCount}, expected >= 500)` };
      }
      return { ok: true, detail: `HTTP 200 (${groupIds.size} groups, ${entryCount} stats)` };
    },
  },
];

export const EMPTY_PROBE_STATE: ProbeStateFile = {
  schemaVersion: 1,
  updatedAt: "1970-01-01T00:00:00.000Z",
  targets: {},
};

/** Apply 2-Strike transitions: 1 failure -> yellow, >=2 consecutive failures -> red, pass -> green (reset 0). */
function advanceProbeStrikeState(
  prevState: ProbeStateFile | null,
  observations: readonly ExternalProbeObservation[],
  checkedAt: string,
): ExternalProbesReport {
  const nextMap = new Map<string, ProbeStrikeEntry>(Object.entries(prevState?.targets ?? {}));
  const targetReports: ExternalProbeTargetReport[] = [];
  let [hasRed, hasYellow] = [false, false];

  for (const obs of observations) {
    const prev = nextMap.get(obs.id);
    const consecutiveFailures = obs.ok ? 0 : (prev?.consecutiveFailures ?? 0) + 1;
    const status: ProbeAlertLevel =
      consecutiveFailures >= 2 ? "red" : consecutiveFailures === 1 ? "yellow" : "green";
    if (status === "red") hasRed = true;
    else if (status === "yellow") hasYellow = true;
    nextMap.set(obs.id, {
      consecutiveFailures,
      status,
      lastCheckedAt: checkedAt,
      ...(obs.ok ? {} : { lastError: sanitizeDiagnosticText(obs.detail, 180) }),
    });
    targetReports.push({ ...obs, consecutiveFailures, status });
  }

  const nextTargets: Record<string, ProbeStrikeEntry> = Object.fromEntries(
    [...nextMap.entries()].sort((a, b) => a[0].localeCompare(b[0])),
  );
  return {
    schemaVersion: 1,
    checkedAt,
    overallStatus: hasRed ? "red" : hasYellow ? "yellow" : "green",
    targets: targetReports,
    nextState: { schemaVersion: 1, updatedAt: checkedAt, targets: nextTargets },
  };
}

export interface RunExternalProbesOptions {
  readonly prevState?: ProbeStateFile | null | undefined;
  readonly targets?: readonly ExternalProbeTarget[] | undefined;
  readonly fetchFn?: ProbeFetchFn | undefined;
  readonly proxyUrl?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly nowIso?: string | undefined;
}

export async function runExternalProbes(
  options: RunExternalProbesOptions = {},
): Promise<ExternalProbesReport> {
  const targets = options.targets ?? DEFAULT_EXTERNAL_PROBE_TARGETS;
  const checkedAt = options.nowIso ?? new Date().toISOString();
  const fetchFn: ProbeFetchFn =
    options.fetchFn ??
    (async (url: string): Promise<ProbeFetchResponse> => {
      const res = await fetchHtmlWithProxy(url, {
        connectTimeoutMs: 12_000,
        bodyTimeoutMs: 20_000,
        ...(options.proxyUrl !== undefined ? { proxyUrl: options.proxyUrl } : {}),
        ...(options.env !== undefined ? { env: options.env } : {}),
      });
      return { status: res.status, body: res.html };
    });

  const observations: ExternalProbeObservation[] = [];
  for (const target of targets) {
    try {
      const res = await fetchFn(target.url);
      const verdict = target.validate(res);
      observations.push({
        id: target.id,
        label: target.label,
        url: target.url,
        ok: verdict.ok,
        httpStatus: res.status,
        detail: verdict.detail,
      });
    } catch (err) {
      observations.push({
        id: target.id,
        label: target.label,
        url: target.url,
        ok: false,
        httpStatus: null,
        detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 180),
      });
    }
  }
  return advanceProbeStrikeState(options.prevState ?? null, observations, checkedAt);
}

const PROBE_STATE_MARKER_KEY = "pob2-canary-probe-state:";

/** Strictly linear O(n) parser returning the last valid `<!-- pob2-canary-probe-state:{...} -->` marker. */
export function extractProbeStateFromMarkdown(markdown: string): ProbeStateFile | null {
  let cursor = 0;
  let lastValid: ProbeStateFile | null = null;
  while (cursor < markdown.length) {
    const openIdx = markdown.indexOf("<!--", cursor);
    if (openIdx === -1) break;
    const closeIdx = markdown.indexOf("-->", openIdx + 4);
    if (closeIdx === -1) break;
    cursor = closeIdx + 3;
    const inner = markdown.slice(openIdx + 4, closeIdx).trim();
    if (!inner.startsWith(PROBE_STATE_MARKER_KEY)) continue;
    const jsonPart = inner.slice(PROBE_STATE_MARKER_KEY.length).trim();
    if (!jsonPart.startsWith("{") || !jsonPart.endsWith("}")) continue;
    try {
      lastValid = ProbeStateFileSchema.parse(JSON.parse(jsonPart));
    } catch {
      // Ignore malformed markers and continue scanning for the last valid payload.
    }
  }
  return lastValid;
}

export function formatExternalProbesMarkdown(report: ExternalProbesReport): string {
  const lines = [
    "## External Live-Site Drift Probes (2-Strike Gate)",
    "",
    `- **Checked At**: \`${report.checkedAt}\` | **Overall Status**: \`${report.overallStatus.toUpperCase()}\``,
    "",
    "| Target | Status | Strikes | HTTP | Detail |",
    "| --- | --- | --- | --- | --- |",
    ...report.targets.map(
      (t) =>
        `| \`${t.id}\` (${t.label}) | **${t.status.toUpperCase()}** | ${t.consecutiveFailures}/2 | ${t.httpStatus ?? "err"} | ${sanitizeDiagnosticText(t.detail, 140).replaceAll("|", "/")} |`,
    ),
    "",
    `<!-- pob2-canary-probe-state:${JSON.stringify(report.nextState)} -->`,
  ];
  return `${lines.join("\n")}\n`;
}

const VALUE_FLAGS = new Set([
  "--state-file",
  "--state-out",
  "--json-out",
  "--md-out",
  "--github-output",
  "--proxy",
]);

export async function runExternalProbesCli(argv: readonly string[]): Promise<number> {
  let parsed: ReturnType<typeof parseCanaryCliFlags>;
  try {
    parsed = parseCanaryCliFlags(argv, VALUE_FLAGS);
  } catch (err) {
    process.stderr.write(`InvalidArgs: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const { values, printJson } = parsed;
  let prevState: ProbeStateFile | null = null;
  const stateIn = values.get("--state-file");
  if (stateIn !== undefined && fs.existsSync(stateIn)) {
    try {
      const raw = fs.readFileSync(stateIn, "utf8");
      prevState = extractProbeStateFromMarkdown(raw) ?? ProbeStateFileSchema.parse(JSON.parse(raw));
    } catch (err) {
      process.stderr.write(
        `Warning: ignoring corrupt probe state file: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }
  const report = await runExternalProbes({ prevState, proxyUrl: values.get("--proxy") });
  const markdown = formatExternalProbesMarkdown(report);
  const jsonText = `${JSON.stringify(report, null, 2)}\n`;
  writeFileWithParent(
    values.get("--state-out") ?? stateIn,
    `${JSON.stringify(report.nextState, null, 2)}\n`,
  );
  writeFileWithParent(values.get("--json-out"), jsonText);
  writeFileWithParent(values.get("--md-out"), markdown);
  appendGithubOutputs(values.get("--github-output"), { overall_status: report.overallStatus });
  process.stdout.write(printJson ? jsonText : markdown);
  return 0;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  runExternalProbesCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(
        `External probes error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exitCode = 1;
    },
  );
}
