// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { type CommandRunResult, isRecord } from "../types.js";

export const REQUIRED_ORACLE_SNAPSHOT_KEYS = [
  "smoke.cli_help",
  "smoke.cli_version",
  "oracle.version",
  "oracle.about",
  "oracle.craft_inspect",
  "oracle.craft_odds",
  "oracle.craft_plan",
  "oracle.spirit",
  "oracle.fix_gaps_help",
  "oracle.ground",
  "oracle.trade_link_status",
  "oracle.trade_link_help",
] as const;

export type OracleSnapshotKey = (typeof REQUIRED_ORACLE_SNAPSHOT_KEYS)[number];

export interface OracleSnapshotEntry {
  readonly label: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly json: unknown;
}

export interface OracleSnapshotsFile {
  readonly schemaVersion: 1;
  readonly source: string;
  readonly recordedAt: string;
  readonly entries: Readonly<Record<string, OracleSnapshotEntry>>;
}

function parseSnapshotEntry(raw: unknown): OracleSnapshotEntry | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.label !== "string" ||
    typeof raw.exitCode !== "number" ||
    typeof raw.stdout !== "string" ||
    typeof raw.stderr !== "string"
  ) {
    return null;
  }
  return {
    label: raw.label,
    exitCode: raw.exitCode,
    stdout: raw.stdout,
    stderr: raw.stderr,
    json: Object.hasOwn(raw, "json") ? raw.json : null,
  };
}

export function loadOracleSnapshots(snapshotPath: string): OracleSnapshotsFile | null {
  if (!fs.existsSync(snapshotPath)) {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
    if (
      !isRecord(raw) ||
      raw.schemaVersion !== 1 ||
      typeof raw.source !== "string" ||
      typeof raw.recordedAt !== "string" ||
      !isRecord(raw.entries)
    ) {
      return null;
    }
    const entries: Record<string, OracleSnapshotEntry> = {};
    for (const [key, value] of Object.entries(raw.entries)) {
      const parsed = parseSnapshotEntry(value);
      if (parsed === null) {
        return null;
      }
      entries[key] = parsed;
    }
    return {
      schemaVersion: 1,
      source: raw.source,
      recordedAt: raw.recordedAt,
      entries,
    };
  } catch {
    return null;
  }
}

export function missingOracleSnapshotKeys(doc: OracleSnapshotsFile | null): string[] {
  if (doc === null) {
    return [...REQUIRED_ORACLE_SNAPSHOT_KEYS];
  }
  return REQUIRED_ORACLE_SNAPSHOT_KEYS.filter((key) => !Object.hasOwn(doc.entries, key));
}

export function snapshotEntryToRunResult(entry: OracleSnapshotEntry): CommandRunResult {
  return {
    exitCode: entry.exitCode,
    stdout: entry.stdout,
    stderr: entry.stderr,
    elapsedMs: 0,
    json: entry.json,
    jsonError: entry.json === null ? "Non-JSON oracle snapshot" : null,
    spawnError: null,
  };
}

export function getOracleSnapshotResult(
  doc: OracleSnapshotsFile | null,
  key: OracleSnapshotKey,
): CommandRunResult {
  const entry = doc?.entries[key];
  if (entry === undefined) {
    return {
      exitCode: -1,
      stdout: "",
      stderr: `Missing golden oracle snapshot entry '${key}'`,
      elapsedMs: 0,
      json: null,
      jsonError: `Missing golden oracle snapshot entry '${key}'`,
      spawnError: `Missing golden oracle snapshot entry '${key}'`,
    };
  }
  return snapshotEntryToRunResult(entry);
}

const LOCAL_PATH_SCRUB_RE =
  /(?:(?<![A-Za-z0-9_])[A-Za-z]:[/\\][^\s"'`<>|]+|(?<![A-Za-z0-9_.-])\/(?:Users|home|tmp|var\/folders)\/[^\s"'`<>|]+)/g;

function sanitizeSnapshotText(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").replace(LOCAL_PATH_SCRUB_RE, "<redacted-path>");
  if (normalized.length > 4_000) {
    return `${normalized.slice(0, 4_000)}\n...<truncated>`;
  }
  return normalized;
}

function sanitizeSnapshotJson(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(LOCAL_PATH_SCRUB_RE, "<redacted-path>");
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeSnapshotJson(item));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeSnapshotJson(v);
    }
    return out;
  }
  return value;
}

export function createSnapshotEntryFromResult(
  label: string,
  res: CommandRunResult,
): OracleSnapshotEntry {
  const cleanJson = res.json !== null ? sanitizeSnapshotJson(res.json) : null;
  const cleanStdout =
    cleanJson !== null ? JSON.stringify(cleanJson) : sanitizeSnapshotText(res.stdout);
  return {
    label,
    exitCode: res.exitCode,
    stdout: cleanStdout,
    stderr: sanitizeSnapshotText(res.stderr),
    json: cleanJson,
  };
}

export function writeOracleSnapshots(snapshotPath: string, doc: OracleSnapshotsFile): void {
  const sortedEntries: Record<string, OracleSnapshotEntry> = {};
  for (const key of Object.keys(doc.entries).sort()) {
    const entry = doc.entries[key];
    if (entry !== undefined) {
      sortedEntries[key] = entry;
    }
  }
  const canonical: OracleSnapshotsFile = {
    schemaVersion: 1,
    source: doc.source,
    recordedAt: doc.recordedAt,
    entries: sortedEntries,
  };
  fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
  fs.writeFileSync(snapshotPath, `${JSON.stringify(canonical, null, 2)}\n`, "utf8");
}
