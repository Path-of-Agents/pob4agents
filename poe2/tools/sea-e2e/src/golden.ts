// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { toLf } from "./normalize.js";

export type GoldenStream = "stdout" | "stderr";
/** What a golden file holds: a whole stream, or only the shape of the JSON on stdout. */
export type GoldenPart = GoldenStream | "stdout.shape";
export type GoldenMode = "check" | "update";

/**
 * Ends every failure report. A golden is re-recorded; an exit code, a fact or a declared write
 * is part of the case and has to be edited there, which re-recording will not do.
 */
export const ACCEPT_HINT =
  "If the change is intended, run `pnpm sea-e2e:update` in poe2/ and review the golden diff. " +
  "An exit code, JSON fact, catalog floor, declared write or file content is part of the case: " +
  "change it in tools/sea-e2e/src/cases*.ts first.";

export function goldenFileName(id: string, part: GoldenPart): string {
  return `${id}.${part}.txt`;
}

/** Where two texts first differ, with the lines around it; `names` says what `-` and `+` are. */
export function describeFirstDifference(
  expected: string,
  actual: string,
  names: readonly [string, string] = ["golden", "output"],
): string {
  const want = expected.split("\n");
  const got = actual.split("\n");
  const limit = Math.max(want.length, got.length);
  let at = 0;
  while (at < limit && want[at] === got[at]) {
    at += 1;
  }
  const from = Math.max(0, at - 2);
  const lines: string[] = [
    `first difference at line ${at + 1} ` +
      `(- ${names[0]}, ${want.length} lines; + ${names[1]}, ${got.length} lines)`,
  ];
  for (let i = from; i < at; i += 1) {
    lines.push(`    ${want[i] ?? ""}`);
  }
  lines.push(`  - ${want[at] ?? `<end of ${names[0]}>`}`);
  lines.push(`  + ${got[at] ?? `<end of ${names[1]}>`}`);
  return lines.join("\n");
}

/** A renamed parent key changes every line under it; past this many the rest is counted. */
const SHAPE_DIFFERENCE_LIMIT = 40;

/** The `path` of a `path: type` shape line. */
function shapePath(line: string): string {
  const at = line.lastIndexOf(": ");
  return at === -1 ? line : line.slice(0, at);
}

/**
 * Every line only one of two JSON shapes has. A shape is a sorted set of `path: type` lines, so
 * a first difference would hide the other keys that changed. `-` is in the golden only, `+` in
 * the output only; a changed type shows as the `-` and the `+` line of its path.
 */
export function describeShapeDifference(expected: string, actual: string): string {
  const want = new Set(expected.split("\n"));
  const got = new Set(actual.split("\n"));
  const removed = [...want].filter((line) => !got.has(line));
  const added = [...got].filter((line) => !want.has(line));
  if (removed.length + added.length === 0) {
    // The same lines in another order or number, as only a golden edited by hand has them.
    return describeFirstDifference(expected, actual);
  }
  const marked = [
    ...removed.map((line) => ({ line, mark: "-", path: shapePath(line) })),
    ...added.map((line) => ({ line, mark: "+", path: shapePath(line) })),
  ];
  // By path, the golden's line first: the array above already has `-` before `+`, and the sort
  // is stable.
  marked.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const lines = [
    `${removed.length} removed, ${added.length} added (- golden, + output)`,
    ...marked.slice(0, SHAPE_DIFFERENCE_LIMIT).map((entry) => `  ${entry.mark} ${entry.line}`),
  ];
  if (marked.length > SHAPE_DIFFERENCE_LIMIT) {
    lines.push(`  ... and ${marked.length - SHAPE_DIFFERENCE_LIMIT} more`);
  }
  return lines.join("\n");
}

/** Deletes the goldens nothing reads any more and returns their names. */
export function pruneGoldens(dir: string, expected: ReadonlySet<string>): string[] {
  let present: string[];
  try {
    present = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const orphans = present.filter((name) => !expected.has(name)).sort();
  for (const name of orphans) {
    fs.rmSync(path.join(dir, name));
  }
  return orphans;
}

export interface GoldenCheck {
  readonly dir: string;
  readonly id: string;
  readonly part: GoldenPart;
  /** Already normalized. */
  readonly actual: string;
  readonly mode: GoldenMode;
}

/** A golden as the suite compares it, or `null` when there is none. */
export function readGolden(dir: string, id: string, part: GoldenPart): string | null {
  try {
    // A Windows checkout may hand the golden back with CRLF line ends.
    return toLf(fs.readFileSync(path.join(dir, goldenFileName(id, part)), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Returns a problem to report, or `null`. Update mode writes the file instead, and only when it
 * differs, so an update that changes nothing leaves the checkout clean.
 */
export function checkGolden(check: GoldenCheck): string | null {
  const name = goldenFileName(check.id, check.part);
  const expected = readGolden(check.dir, check.id, check.part);
  if (expected === check.actual) {
    return null;
  }
  if (check.mode === "update") {
    fs.mkdirSync(check.dir, { recursive: true });
    fs.writeFileSync(path.join(check.dir, name), check.actual, "utf8");
    return null;
  }
  if (expected === null) {
    return `${check.part}: golden ${name} is missing`;
  }
  const difference =
    check.part === "stdout.shape"
      ? describeShapeDifference(expected, check.actual)
      : describeFirstDifference(expected, check.actual);
  return `${check.part} differs from golden ${name}: ${difference}`;
}
