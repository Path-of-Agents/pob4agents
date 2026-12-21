// SPDX-License-Identifier: GPL-3.0-only
import type { E2eCase } from "./case_types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function namesOf(list: unknown): string[] {
  if (!Array.isArray(list)) {
    return [];
  }
  const entries: readonly unknown[] = list;
  return entries.flatMap((entry) =>
    isRecord(entry) && typeof entry.name === "string" ? [entry.name] : [],
  );
}

/**
 * What `pob2 help --json` registers, as the units a case can cover: `command` for a command
 * without subcommands, `command subcommand` otherwise, and also the bare `command` where the
 * usage makes the subcommand optional (`tree`, `skills`).
 */
export function listCommandUnits(helpJson: unknown): string[] {
  if (!isRecord(helpJson) || !Array.isArray(helpJson.commands)) {
    throw new Error("help --json lists no commands");
  }
  const commands: readonly unknown[] = helpJson.commands;
  const units: string[] = [];
  for (const command of commands) {
    if (!isRecord(command) || typeof command.name !== "string") {
      throw new Error(`help --json holds a command without a name: ${JSON.stringify(command)}`);
    }
    const subcommands = namesOf(command.subcommands);
    const usage = typeof command.usage === "string" ? command.usage : "";
    if (subcommands.length === 0 || usage.startsWith("[")) {
      units.push(command.name);
    }
    for (const subcommand of subcommands) {
      units.push(`${command.name} ${subcommand}`);
    }
  }
  return units;
}

/** The unit a command line starts with: its command and subcommand, or its command alone. */
function unitOf(argv: readonly string[], units: readonly string[]): string | undefined {
  const [first, second] = argv;
  if (first === undefined) {
    return undefined;
  }
  const withSubcommand = second === undefined ? first : `${first} ${second}`;
  if (units.includes(withSubcommand)) {
    return withSubcommand;
  }
  const bare = units.includes(first) && !units.some((unit) => unit.startsWith(`${first} `));
  return bare ? first : undefined;
}

/**
 * The units the table sees answer: a case that exits 0 counts for the command, or command and
 * subcommand, it starts with. A case that pins a refusal does not.
 */
export function answeredUnits(cases: readonly E2eCase[], units: readonly string[]): Set<string> {
  const answered = new Set<string>();
  for (const item of cases) {
    const unit = item.exit === 0 ? unitOf(item.argv, units) : undefined;
    if (unit !== undefined) {
      answered.add(unit);
    }
  }
  return answered;
}

/**
 * The units whose answers the table compares by shape and nowhere in full. A shape golden holds
 * no value, so a text-mode case of the same unit has to pin what the command answers; without
 * one a changed recommendation or cost would pass.
 */
export function shapeOnlyUnits(cases: readonly E2eCase[], units: readonly string[]): string[] {
  const shaped = new Set<string>();
  const pinned = new Set<string>();
  for (const item of cases) {
    const unit = item.exit === 0 ? unitOf(item.argv, units) : undefined;
    if (unit === undefined) {
      continue;
    }
    if (item.stdout.kind === "shape") {
      shaped.add(unit);
    } else if (item.stdout.kind === "golden" && !item.argv.includes("--json")) {
      pinned.add(unit);
    }
  }
  return [...shaped].filter((unit) => !pinned.has(unit)).sort();
}

/** Commands the e2e tests see answer outside the case table. */
export const ANSWERED_OUTSIDE_TABLE: readonly string[] = ["setup"];

const NEEDS_BUILD = "works on a build loaded in the daemon, which needs an engine";
const NEEDS_BUILD_NO_OP = `${NEEDS_BUILD}; only its no-op refusal runs`;

/**
 * Every registered command the suite never sees answer, and why. The e2e run fails when a
 * command is registered that has neither a case exiting 0 nor an entry here, and when an entry
 * goes stale.
 */
export const NO_ANSWER: Readonly<Record<string, string>> = {
  ablate: NEEDS_BUILD,
  audit: NEEDS_BUILD,
  compare: NEEDS_BUILD,
  config: NEEDS_BUILD,
  diagnose: NEEDS_BUILD,
  diff: NEEDS_BUILD,
  export: NEEDS_BUILD,
  extreme: NEEDS_BUILD,
  items: NEEDS_BUILD,
  redo: NEEDS_BUILD,
  skills: NEEDS_BUILD,
  "skills supports": NEEDS_BUILD,
  summary: NEEDS_BUILD,
  tree: NEEDS_BUILD,
  "tree inspect": NEEDS_BUILD,
  "tree jewel-radar": NEEDS_BUILD,
  "tree plan": NEEDS_BUILD,
  undo: NEEDS_BUILD,
  "verify config": NEEDS_BUILD,
  "verify gem": NEEDS_BUILD,
  "verify item": NEEDS_BUILD,
  "verify tree": NEEDS_BUILD,
  "what-if apply": NEEDS_BUILD_NO_OP,
  "what-if config": NEEDS_BUILD_NO_OP,
  "what-if equip": NEEDS_BUILD_NO_OP,
  "what-if set": NEEDS_BUILD_NO_OP,
  "what-if skill": NEEDS_BUILD_NO_OP,
  "what-if tree": NEEDS_BUILD_NO_OP,
  load: "loads a build into the daemon; only its refusals of missing, PoE1 and oversized input run",
  notes: "reads the loaded build from the daemon or a guide from the network; only refusals run",
  status: "starts the daemon unless told not to; only `--no-start` with none running (exit 5) runs",
  "data supports": "reads the engine's own gem data; only the answer without an engine runs",
  "knowledge forget": "needs the id `remember` made from the date; only an unknown id runs",
  "knowledge promote": "needs evidence from a loaded build; only the refusal runs",
  bootstrap: "downloads the engine, and dials out even with POB2_OFFLINE=1",
  serve: "runs the daemon in the foreground until it is stopped",
};
