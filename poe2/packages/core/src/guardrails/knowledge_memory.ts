// SPDX-License-Identifier: GPL-3.0-only
/**
 * The locally-learned memory: verified observations an agent decided to keep.
 *
 * A memory entry is **never** a source of build numbers. It records what a
 * `verify` or `ablate` run measured, together with the evidence needed to
 * invalidate it later (patch, tree version, engine revision, digest). Entries
 * start `unverified`; only an evidence payload produced by the engine promotes
 * one to `verified`, and an entry whose patch or tree no longer matches is
 * reported stale instead of being quoted.
 *
 * The store itself lives outside the shipped assets (see the CLI memory store);
 * this module is pure so both the CLI and the tests can validate entries
 * without touching the filesystem.
 */
import { AppError, EXIT_CODES } from "../errors.js";
import { isRecord } from "../guards.js";

export type MemoryTrust = "unverified" | "verified";

export type MemorySourceKind = "command" | "url" | "doc";

/** The engine measurement behind an entry, when it has one. */
export interface MemoryEvidence {
  readonly command: "verify" | "ablate";
  readonly metric: string;
  readonly before: number;
  readonly after: number;
  readonly delta: number;
  readonly rev: number;
  readonly statsDigest: string;
  readonly patch: string;
  readonly treeVersion: string;
}

export interface MemorySource {
  readonly kind: MemorySourceKind;
  /** A CLI command line, a URL, or a repository document path. */
  readonly ref: string;
  /** The sentence the fact was taken from, for `url` and `doc` sources. */
  readonly quotedText?: string | undefined;
}

export interface MemoryEntry {
  readonly id: string;
  readonly createdAt: string;
  readonly topic: string;
  readonly text: string;
  readonly trust: MemoryTrust;
  readonly source: MemorySource;
  readonly evidence?: MemoryEvidence | undefined;
  readonly patch?: string | undefined;
  readonly treeVersion?: string | undefined;
  readonly expiresAt?: string | undefined;
}

export interface MemoryContext {
  /** The patch the current engine reports, or the bundled target patch. */
  readonly patch: string;
  /** The tree version the current engine loaded. */
  readonly treeVersion: string;
  /** ISO date used to expire entries; defaults to today for the caller. */
  readonly today: string;
}

export interface MemoryAudit {
  readonly total: number;
  readonly byTrust: Readonly<Record<MemoryTrust, number>>;
  readonly bySourceKind: Readonly<Record<MemorySourceKind, number>>;
  /** Entries whose recorded patch/tree no longer matches the engine. */
  readonly stale: readonly string[];
  /** Entries past their own `expiresAt`. */
  readonly expired: readonly string[];
  /** Entries without engine evidence that claim `verified`. */
  readonly unbacked: readonly string[];
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TRUSTS: readonly MemoryTrust[] = ["unverified", "verified"];
const SOURCE_KINDS: readonly MemorySourceKind[] = ["command", "url", "doc"];
const EVIDENCE_COMMANDS: readonly MemoryEvidence["command"][] = ["verify", "ablate"];

function isMemoryTrust(value: string): value is MemoryTrust {
  return TRUSTS.some((trust) => trust === value);
}

function isMemorySourceKind(value: string): value is MemorySourceKind {
  return SOURCE_KINDS.some((kind) => kind === value);
}

function isEvidenceCommand(value: string): value is MemoryEvidence["command"] {
  return EVIDENCE_COMMANDS.some((command) => command === value);
}

/** `YYYY-MM-DD`, zero-padded, and a real calendar day. */
function isIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function invalid(message: string, details?: Readonly<Record<string, unknown>>): AppError {
  return new AppError("POE2-MEMORY-INVALID", "SchemaValidationError", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
    ...(details === undefined ? {} : { details }),
  });
}

function readString(raw: Readonly<Record<string, unknown>>, key: string): string {
  const value = raw[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalid(`Memory entry field '${key}' must be a non-empty string.`, { field: key });
  }
  return value.trim();
}

function readOptionalString(
  raw: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = raw[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw invalid(`Memory entry field '${key}' must be a string when present.`, { field: key });
  }
  return value.trim();
}

function readNumber(raw: Readonly<Record<string, unknown>>, key: string): number {
  const value = raw[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalid(`Memory evidence field '${key}' must be a finite number.`, { field: key });
  }
  return value;
}

function parseEvidence(raw: unknown, id: string): MemoryEvidence {
  if (!isRecord(raw)) {
    throw invalid(`Memory entry '${id}' evidence must be an object.`, { id });
  }
  const command = readString(raw, "command");
  if (!isEvidenceCommand(command)) {
    throw invalid(
      `Memory entry '${id}' evidence.command must be one of ${EVIDENCE_COMMANDS.join(", ")}.`,
      { id, command },
    );
  }
  return {
    command,
    metric: readString(raw, "metric"),
    before: readNumber(raw, "before"),
    after: readNumber(raw, "after"),
    delta: readNumber(raw, "delta"),
    rev: readNumber(raw, "rev"),
    statsDigest: readString(raw, "statsDigest"),
    patch: readString(raw, "patch"),
    treeVersion: readString(raw, "treeVersion"),
  };
}

function parseSource(raw: unknown, id: string): MemorySource {
  if (!isRecord(raw)) {
    throw invalid(`Memory entry '${id}' source must be an object.`, { id });
  }
  const kind = readString(raw, "kind");
  if (!isMemorySourceKind(kind)) {
    throw invalid(`Memory entry '${id}' source.kind must be one of ${SOURCE_KINDS.join(", ")}.`, {
      id,
      kind,
    });
  }
  const quotedText = readOptionalString(raw, "quotedText");
  return {
    kind,
    ref: readString(raw, "ref"),
    ...(quotedText === undefined ? {} : { quotedText }),
  };
}

/** Validate one entry read from the store; throws `POE2-MEMORY-INVALID`. */
export function validateMemoryEntry(raw: unknown): MemoryEntry {
  if (!isRecord(raw)) {
    throw invalid("Memory entry must be an object.");
  }
  const id = readString(raw, "id");
  if (!ID_RE.test(id)) {
    throw invalid(
      `Memory entry id '${id}' must be 1-80 characters of letters, digits, '.', '_', ':' or '-'.`,
      { id },
    );
  }
  const trust = readString(raw, "trust");
  if (!isMemoryTrust(trust)) {
    throw invalid(`Memory entry '${id}' trust must be one of ${TRUSTS.join(", ")}.`, {
      id,
      trust,
    });
  }
  const source = parseSource(raw.source, id);
  const evidence = raw.evidence === undefined ? undefined : parseEvidence(raw.evidence, id);
  if (trust === "verified" && evidence === undefined) {
    throw invalid(
      `Memory entry '${id}' claims trust 'verified' without engine evidence; promote it with 'knowledge promote'.`,
      { id },
    );
  }
  if (source.kind !== "command" && (source.quotedText ?? "").length === 0) {
    throw invalid(
      `Memory entry '${id}' uses a '${source.kind}' source and must quote the text it relies on.`,
      { id, kind: source.kind },
    );
  }
  const createdAt = readString(raw, "createdAt");
  if (!ISO_DATE_RE.test(createdAt.slice(0, 10))) {
    throw invalid(`Memory entry '${id}' createdAt must start with an ISO date.`, { id, createdAt });
  }
  const patch = readOptionalString(raw, "patch");
  const treeVersion = readOptionalString(raw, "treeVersion");
  const expiresAt = readOptionalString(raw, "expiresAt");
  if (expiresAt !== undefined && !isIsoCalendarDate(expiresAt)) {
    // A non-padded date compares wrongly as a string and would keep an expired
    // entry quotable.
    throw invalid(`Memory entry '${id}' expiresAt must be a real YYYY-MM-DD date.`, {
      id,
      expiresAt,
    });
  }
  return {
    id,
    createdAt,
    topic: readString(raw, "topic"),
    text: readString(raw, "text"),
    trust,
    source,
    ...(evidence === undefined ? {} : { evidence }),
    ...(patch === undefined ? {} : { patch }),
    ...(treeVersion === undefined ? {} : { treeVersion }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
}

/** Parse a whole store payload; a payload without `entries` is refused. */
export function parseMemoryStore(raw: unknown): MemoryEntry[] {
  if (!isRecord(raw)) {
    throw invalid("Memory store must be a JSON object.");
  }
  const schema = raw.schema;
  if (typeof schema !== "number" || !Number.isInteger(schema) || schema < 1) {
    throw invalid("Memory store must carry an integer 'schema' of at least 1.", { schema });
  }
  const entries = raw.entries;
  if (!Array.isArray(entries)) {
    throw invalid("Memory store must carry an 'entries' array.");
  }
  const seen = new Set<string>();
  const out: MemoryEntry[] = [];
  for (const item of entries) {
    const entry = validateMemoryEntry(item);
    if (seen.has(entry.id)) {
      throw invalid(`Memory store has a duplicate entry id '${entry.id}'.`, { id: entry.id });
    }
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}

/** Why an entry can no longer be quoted, if it cannot. */
export function memoryStaleness(entry: MemoryEntry, context: MemoryContext): string | null {
  if (entry.expiresAt !== undefined && entry.expiresAt < context.today) {
    return `expired on ${entry.expiresAt}`;
  }
  // A verified entry may carry its versions only inside `evidence`; compare
  // those rather than treating it as version-free.
  const patch = entry.patch ?? entry.evidence?.patch;
  const tree = entry.treeVersion ?? entry.evidence?.treeVersion;
  if (patch !== undefined && patch !== context.patch) {
    return `recorded patch ${patch}, engine is ${context.patch}`;
  }
  if (
    tree !== undefined &&
    tree.length > 0 &&
    context.treeVersion.length > 0 &&
    tree !== context.treeVersion
  ) {
    return `recorded tree ${tree}, engine is ${context.treeVersion}`;
  }
  return null;
}

export function isMemoryStale(entry: MemoryEntry, context: MemoryContext): boolean {
  return memoryStaleness(entry, context) !== null;
}

export function auditMemory(entries: readonly MemoryEntry[], context: MemoryContext): MemoryAudit {
  const byTrust: Record<MemoryTrust, number> = { unverified: 0, verified: 0 };
  const bySourceKind: Record<MemorySourceKind, number> = { command: 0, url: 0, doc: 0 };
  const stale: string[] = [];
  const expired: string[] = [];
  const unbacked: string[] = [];

  for (const entry of entries) {
    byTrust[entry.trust] += 1;
    bySourceKind[entry.source.kind] += 1;
    const reason = memoryStaleness(entry, context);
    if (reason !== null) {
      stale.push(entry.id);
      if (reason.startsWith("expired")) {
        expired.push(entry.id);
      }
    }
    if (entry.trust === "verified" && entry.evidence === undefined) {
      unbacked.push(entry.id);
    }
  }

  return { total: entries.length, byTrust, bySourceKind, stale, expired, unbacked };
}

/** Entries worth showing for a topic: exact topic first, then a text match. */
export function selectMemoryForTopic(
  entries: readonly MemoryEntry[],
  topic: string,
): readonly MemoryEntry[] {
  const wanted = topic.trim().toLowerCase();
  if (wanted.length === 0) {
    return [];
  }
  // An exact id wins outright: `knowledge show m-...` must find that entry even
  // when neither its topic nor its text mentions the id.
  const byId = entries.filter((entry) => entry.id.toLowerCase() === wanted);
  if (byId.length > 0) {
    return byId;
  }
  const exact = entries.filter((entry) => entry.topic.toLowerCase() === wanted);
  if (exact.length > 0) {
    return exact;
  }
  return entries.filter(
    (entry) =>
      entry.topic.toLowerCase().includes(wanted) || entry.text.toLowerCase().includes(wanted),
  );
}

/**
 * Whether a memory entry may be quoted as settled fact for the current engine.
 * `verified` alone is not enough: the recorded patch and tree must still match.
 */
export function isQuotable(entry: MemoryEntry, context: MemoryContext): boolean {
  return entry.trust === "verified" && !isMemoryStale(entry, context);
}

/** Build the evidence object a `promote` must supply, validating the shape. */
export function parsePromotionEvidence(raw: unknown): MemoryEvidence {
  if (!isRecord(raw)) {
    throw invalid("Promotion evidence must be a JSON object.");
  }
  const required = [
    "command",
    "metric",
    "before",
    "after",
    "delta",
    "rev",
    "statsDigest",
    "patch",
    "treeVersion",
  ];
  const missing = required.filter((key) => raw[key] === undefined || raw[key] === null);
  if (missing.length > 0) {
    throw invalid(`Promotion evidence is missing ${missing.join(", ")}.`, { missing });
  }
  return parseEvidence(raw, "promotion");
}
