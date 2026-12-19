// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import type { E2eCase, JsonFact, StreamExpectation } from "./case_types.js";
import {
  buildRoomEnv,
  diffTrees,
  type Room,
  type RunResult,
  rootMappings,
  runInRoom,
  type Stage,
  seedRoom,
  snapshotTree,
  type TreeDiff,
} from "./clean_room.js";
import {
  ACCEPT_HINT,
  checkGolden,
  describeFirstDifference,
  type GoldenMode,
  type GoldenStream,
  goldenFileName,
  readGolden,
} from "./golden.js";
import { projectJsonShape } from "./json_shape.js";
import {
  blankPerRunValues,
  blankWarningPids,
  escapeRegExp,
  type NormalizeContext,
  normalizeOutput,
  type ScrubName,
  toLf,
} from "./normalize.js";
import { proxyEnv } from "./tripwire.js";

export interface CaseContext {
  readonly stage: Stage;
  readonly goldenDir: string;
  readonly mode: GoldenMode;
  /** The version the binary reports, for the `version` scrub. */
  readonly version: string;
  readonly platform: NodeJS.Platform;
  readonly timeoutMs?: number;
  /** Laid over the room environment of every command; `undefined` removes a variable. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** What a command answered, normalized the way its goldens are. */
export interface RunView {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CaseOutcome {
  readonly problems: readonly string[];
  readonly result: RunResult;
  readonly view: RunView;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value at a dot path; a numeric segment indexes an array. */
export function readJsonPath(value: unknown, dotPath: string): unknown {
  let cursor: unknown = value;
  for (const segment of dotPath.split(".")) {
    if (Array.isArray(cursor)) {
      const items: readonly unknown[] = cursor;
      cursor = /^\d+$/.test(segment) ? items[Number(segment)] : undefined;
    } else if (isRecord(cursor)) {
      cursor = Object.hasOwn(cursor, segment) ? cursor[segment] : undefined;
    } else {
      return undefined;
    }
  }
  return cursor;
}

export function checkJsonFact(value: unknown, dotPath: string, fact: JsonFact): string | null {
  const actual = readJsonPath(value, dotPath);
  if (fact instanceof RegExp) {
    return typeof actual === "string" && fact.test(actual)
      ? null
      : `json ${dotPath}: expected a string matching ${String(fact)}, got ${JSON.stringify(actual)}`;
  }
  return actual === fact
    ? null
    : `json ${dotPath}: expected ${JSON.stringify(fact)}, got ${JSON.stringify(actual)}`;
}

/** Every `--json` answer is one JSON object carrying the PoE2 envelope. */
export function checkJsonOutput(
  stdout: string,
  facts: Readonly<Record<string, JsonFact>>,
): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    return [`stdout is not JSON: ${err instanceof Error ? err.message : String(err)}`];
  }
  if (!isRecord(parsed)) {
    return ["stdout JSON is not an object"];
  }
  const problems: string[] = [];
  if (parsed.game !== "poe2") {
    problems.push(`json game: expected "poe2", got ${JSON.stringify(parsed.game)}`);
  }
  if (typeof parsed.ok !== "boolean") {
    problems.push(`json ok: expected a boolean, got ${JSON.stringify(parsed.ok)}`);
  }
  for (const [dotPath, fact] of Object.entries(facts)) {
    const problem = checkJsonFact(parsed, dotPath, fact);
    if (problem !== null) {
      problems.push(problem);
    }
  }
  return problems;
}

/**
 * Holds the counts the `catalogTotal` scrub took out of the output over the floor of the case:
 * the golden cannot show a catalog that loads short any more.
 */
export function checkCatalogFloor(floor: number, counts: readonly number[]): string[] {
  if (counts.length === 0) {
    return ["catalogFloor is declared, but the catalogTotal scrub hid no count"];
  }
  return counts
    .filter((count) => count < floor)
    .map((count) => `catalog count ${count} is under the floor of ${floor} the case declares`);
}

/** `*` in a declared path stands for part of one segment whose name is not stable. */
function declaredPathPattern(entry: string): RegExp {
  return new RegExp(`^${entry.split("*").map(escapeRegExp).join("[^/]*")}$`);
}

/**
 * Compares what a command touched in its room with what its case declares. A directory created
 * on the way to a declared path is implied; everything else has to be listed.
 */
export function checkWrites(diff: TreeDiff, declared: readonly string[]): string[] {
  const problems: string[] = [];
  const patterns = declared.map((entry) => ({ entry, pattern: declaredPathPattern(entry) }));
  const touched = [...diff.added, ...diff.changed];
  const expected = touched.filter((rel) => patterns.some(({ pattern }) => pattern.test(rel)));
  for (const rel of touched) {
    const implied = rel.endsWith("/") && expected.some((file) => file.startsWith(rel));
    if (!expected.includes(rel) && !implied) {
      problems.push(`wrote '${rel}', which the case does not declare`);
    }
  }
  for (const { entry, pattern } of patterns) {
    if (!touched.some((rel) => pattern.test(rel))) {
      problems.push(`declared write '${entry}' did not happen`);
    }
  }
  for (const rel of diff.removed) {
    problems.push(`removed '${rel}'`);
  }
  return problems;
}

function checkStream(
  item: E2eCase,
  stream: GoldenStream,
  expectation: StreamExpectation,
  text: string,
  ctx: CaseContext,
): string[] {
  if (expectation.kind === "empty") {
    return text.length === 0 ? [] : [`${stream}: expected nothing, got: ${text.slice(0, 400)}`];
  }
  if (expectation.kind === "match") {
    return expectation.patterns
      .filter((pattern) => !pattern.test(text))
      .map((pattern) => `${stream}: no match for ${String(pattern)} in: ${text.slice(0, 400)}`);
  }
  const problem = checkGolden({
    dir: ctx.goldenDir,
    id: item.id,
    part: stream,
    actual: text,
    mode: ctx.mode,
  });
  return problem === null ? [] : [problem];
}

/** Taken from the raw stdout: a scrub would turn a number into its placeholder string. */
function checkShape(item: E2eCase, rawStdout: string, ctx: CaseContext): string[] {
  const shape = projectJsonShape(rawStdout);
  if (!shape.ok) {
    return [`stdout.shape: stdout is ${shape.problem}: ${rawStdout.slice(0, 400)}`];
  }
  const problem = checkGolden({
    dir: ctx.goldenDir,
    id: item.id,
    part: "stdout.shape",
    actual: shape.text,
    mode: ctx.mode,
  });
  return problem === null ? [] : [problem];
}

/** Compares the files a case names with what it says they hold. */
function checkFiles(
  item: E2eCase,
  room: Room,
  ctx: CaseContext,
  normCtx: NormalizeContext,
): string[] {
  const problems: string[] = [];
  for (const [rel, expectation] of Object.entries(item.files ?? {})) {
    let raw: string;
    try {
      raw = fs.readFileSync(path.join(room.dir, ...rel.split("/")), "utf8");
    } catch {
      problems.push(`file '${rel}' was not written`);
      continue;
    }
    if (expectation.kind === "text") {
      const expected = toLf(expectation.text);
      if (toLf(raw) !== expected) {
        problems.push(
          `file '${rel}' differs from the text the case expects: ` +
            describeFirstDifference(expected, toLf(raw), ["expected", "file"]),
        );
      }
      continue;
    }
    const source = expectation.source;
    const name = goldenFileName(source.id, "stdout");
    const expected = readGolden(ctx.goldenDir, source.id, "stdout");
    const actual = normalizeOutput(raw, source.scrub ?? [], normCtx).text;
    if (expected === null) {
      problems.push(`file '${rel}': golden ${name}, which it must equal, is missing`);
    } else if (actual !== expected) {
      problems.push(
        `file '${rel}' differs from golden ${name} (what case ${source.id} prints): ` +
          describeFirstDifference(expected, actual, ["golden", "file"]),
      );
    }
  }
  return problems;
}

export function normalizeContext(ctx: CaseContext, room: Room): NormalizeContext {
  return { roots: rootMappings(ctx.stage, room), platform: ctx.platform, version: ctx.version };
}

/** Seeds the room and runs the command of a case. */
export function runCaseCommand(item: E2eCase, room: Room, ctx: CaseContext): Promise<RunResult> {
  seedRoom(room, item.seed ?? {});
  return runInRoom(ctx.stage.exe, item.argv, room, {
    stdin: item.stdin,
    // The run's overlay goes last, so no case takes the tripwire away from its command.
    env: buildRoomEnv(room, {
      platform: ctx.platform,
      overlay: { ...(item.env ?? {}), ...(ctx.env ?? {}) },
    }),
    ...(ctx.timeoutMs !== undefined ? { timeoutMs: ctx.timeoutMs } : {}),
  });
}

function viewRun(item: E2eCase, room: Room, ctx: CaseContext, result: RunResult): RunView {
  const scrubs = item.scrub ?? [];
  const normCtx = normalizeContext(ctx, room);
  return {
    exitCode: result.exitCode,
    stdout: normalizeOutput(result.stdout, scrubs, normCtx).text,
    stderr: normalizeOutput(result.stderr, scrubs, normCtx).text,
  };
}

/** A failure report for one command: every miss, then how an intended change is accepted. */
export function describeFailure(title: string, problems: readonly string[]): string {
  return `${title}:\n${problems.join("\n")}\n${ACCEPT_HINT}`;
}

/** A view without what differs between any two runs of one command, to compare two runs by. */
function comparableView(view: RunView): RunView {
  return {
    exitCode: view.exitCode,
    stdout: blankPerRunValues(view.stdout),
    stderr: blankWarningPids(blankPerRunValues(view.stderr)),
  };
}

/**
 * How a command behaved with the tripwire as its proxy and, run again, with a closed port as
 * its proxy. One extra run cannot tell the listener from a value that changes on every run, so
 * a difference is shown, not blamed. The values the suite knows to change on every run (a
 * timing, the pid Node heads its own warnings with) are blanked on both sides first.
 */
export function describeProxyEffect(tripwired: RunView, refused: RunView): string {
  const first = comparableView(tripwired);
  const again = comparableView(refused);
  const differences: string[] = [];
  if (first.exitCode !== again.exitCode) {
    differences.push(
      `exit code ${String(again.exitCode)} with the closed port, ` +
        `${String(first.exitCode)} with the tripwire`,
    );
  }
  for (const stream of ["stdout", "stderr"] as const) {
    if (first[stream] !== again[stream]) {
      const sides = ["closed port", "tripwire"] as const;
      const where = describeFirstDifference(again[stream], first[stream], sides);
      differences.push(`${stream} differs, ${where}`);
    }
  }
  if (differences.length === 0) {
    return (
      "Run again with the proxy variables pointing at a closed port, the command gives the " +
      "same exit code, stdout and stderr: what the tripwire listener answers is not the cause."
    );
  }
  return (
    "Run again with the proxy variables pointing at a closed port, the command differs " +
    "(because of what the tripwire listener answers, or in a value that changes on every " +
    `run): ${differences.join("; ")}`
  );
}

/**
 * Runs the cases of one room again, up to `failed`, in `rerunRoom` and with `closedProxyUrl` in
 * place of the tripwire, and reports how `failed` then differs from the run that had it.
 * Compares outputs only, so it never writes a golden. The proxy variables stay set, which hides
 * a command that answers differently because a proxy is configured at all; taking them away
 * would let a command that does dial out reach a real host.
 */
export async function explainProxyEffect(
  cases: readonly E2eCase[],
  failed: E2eCase,
  tripwired: RunView,
  rerunRoom: Room,
  ctx: CaseContext,
  closedProxyUrl: string,
): Promise<string> {
  const rerunCtx = { ...ctx, env: { ...ctx.env, ...proxyEnv(closedProxyUrl) } };
  for (const item of cases) {
    const result = await runCaseCommand(item, rerunRoom, rerunCtx);
    if (item === failed) {
      return describeProxyEffect(tripwired, viewRun(item, rerunRoom, rerunCtx, result));
    }
  }
  return `case ${failed.id} is not among the cases of its room`;
}

/**
 * The line a re-run adds to a failure report. A re-run that fails itself, because the binary
 * no longer starts for one, must not take the place of the problems it was meant to explain.
 */
export async function reportRerun(rerun: () => Promise<string>): Promise<string> {
  try {
    return await rerun();
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return `The run with a closed port as its proxy failed itself, so it explains nothing: ${why}`;
  }
}

/** Runs one case in its room and returns every way it missed its expectations. */
export async function runCase(item: E2eCase, room: Room, ctx: CaseContext): Promise<CaseOutcome> {
  seedRoom(room, item.seed ?? {});
  const before = snapshotTree(room.dir);
  const result = await runCaseCommand(item, room, ctx);
  const diff = diffTrees(before, snapshotTree(room.dir));

  const problems: string[] = [];
  if (result.timedOut) {
    problems.push(`timed out after ${Math.round(result.durationMs)} ms`);
  }
  if (result.exitCode !== item.exit) {
    problems.push(
      `exit code: expected ${item.exit}, got ${String(result.exitCode)}` +
        (result.signal !== null ? ` (signal ${result.signal})` : "") +
        (result.stderr.length > 0 ? `; stderr: ${result.stderr.slice(0, 400)}` : ""),
    );
  }

  const scrubs = item.scrub ?? [];
  const normCtx = normalizeContext(ctx, room);
  const stdout = normalizeOutput(result.stdout, scrubs, normCtx);
  const stderr = normalizeOutput(result.stderr, scrubs, normCtx);
  problems.push(
    ...(item.stdout.kind === "shape"
      ? checkShape(item, result.stdout, ctx)
      : checkStream(item, "stdout", item.stdout, stdout.text, ctx)),
  );
  problems.push(...checkStream(item, "stderr", item.stderr ?? { kind: "empty" }, stderr.text, ctx));
  problems.push(...checkFiles(item, room, ctx, normCtx));

  const unused: ScrubName[] = scrubs.filter(
    (name) => (stdout.hits.get(name) ?? 0) + (stderr.hits.get(name) ?? 0) === 0,
  );
  if (unused.length > 0) {
    problems.push(`scrub ${unused.join(", ")} matched nothing; drop it from the case`);
  }
  if (item.catalogFloor !== undefined) {
    const hidden = [stdout, stderr].flatMap((part) => part.counts.get("catalogTotal") ?? []);
    problems.push(...checkCatalogFloor(item.catalogFloor, hidden));
  }

  if (item.argv.includes("--json") && result.stdout.length > 0) {
    problems.push(...checkJsonOutput(result.stdout, item.json ?? {}));
  } else if (item.json !== undefined) {
    problems.push("json facts are declared, but the command printed no --json answer");
  }

  for (const needle of item.forbid ?? []) {
    if (result.stdout.includes(needle) || result.stderr.includes(needle)) {
      problems.push(`output echoes forbidden text '${needle.slice(0, 40)}'`);
    }
  }

  problems.push(...checkWrites(diff, item.writes ?? []));
  const view = { exitCode: result.exitCode, stdout: stdout.text, stderr: stderr.text };
  return { problems, result, view };
}
