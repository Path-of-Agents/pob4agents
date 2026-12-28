// SPDX-License-Identifier: GPL-3.0-only
import type { ScrubName } from "./normalize.js";

/** What one output stream must hold once it is normalized. */
export type StreamExpectation =
  | { readonly kind: "golden" }
  | { readonly kind: "empty" }
  /** Content that changes by design (release notes): only these patterns are checked. */
  | { readonly kind: "match"; readonly patterns: readonly RegExp[] };

/**
 * For the JSON on stdout: the golden holds its key set and types and none of its values. Meant
 * for an answer made of bundled game data, so that a data refresh changes one golden and not
 * two: the values are pinned by a text-mode case of the same command with a full golden, which
 * the coverage test requires.
 */
export interface ShapeExpectation {
  readonly kind: "shape";
}

export const GOLDEN: StreamExpectation = { kind: "golden" };
export const EMPTY: StreamExpectation = { kind: "empty" };
export const JSON_SHAPE: ShapeExpectation = { kind: "shape" };

export function matching(...patterns: readonly RegExp[]): StreamExpectation {
  return { kind: "match", patterns };
}

/** An exact value at a dot path of the JSON on stdout, or a pattern for a string there. */
export type JsonFact = string | number | boolean | null | RegExp;

/** What a file the command wrote must hold, compared with LF line ends. */
export type FileExpectation =
  | { readonly kind: "text"; readonly text: string }
  /** What an earlier case prints: its stdout golden, with the file normalized like that case. */
  | { readonly kind: "stdout-of"; readonly source: Pick<E2eCase, "id" | "scrub"> };

export function fileText(text: string): FileExpectation {
  return { kind: "text", text };
}

export function stdoutOf(source: Pick<E2eCase, "id" | "scrub">): FileExpectation {
  return { kind: "stdout-of", source };
}

export type KnownDefectId = "craft-emulate-forgets-base-name";

export interface E2eCase {
  /** Unique; also the golden file stem. */
  readonly id: string;
  readonly area: string;
  readonly argv: readonly string[];
  readonly stdin?: string;
  readonly exit: number;
  readonly stdout: StreamExpectation | ShapeExpectation;
  /** Defaults to empty. */
  readonly stderr?: StreamExpectation;
  /**
   * Checked on top of the golden, so a careless golden update cannot drop them. Beside a shape
   * golden they are the only values pinned: keep them to what the command line decides.
   */
  readonly json?: Readonly<Record<string, JsonFact>>;
  /** Volatile fields this output is known to hold; each must occur. */
  readonly scrub?: readonly ScrubName[];
  /**
   * The least any count the `catalogTotal` scrub hides may be, and required with that scrub: the
   * golden no longer shows a catalog that loads fewer records. Set it well under the count of
   * the day, so that a data refresh does not trip it.
   */
  readonly catalogFloor?: number;
  /** Strings that must appear on neither stream. */
  readonly forbid?: readonly string[];
  /** Room-relative files written before the command runs. */
  readonly seed?: Readonly<Record<string, string>>;
  /**
   * Every room-relative path the command is documented to create or change (a trailing `/`
   * names an empty directory, `*` part of a segment that carries a content hash). Anything
   * else it touches fails the case; the default is nothing.
   */
  readonly writes?: readonly string[];
  /** The content of room-relative files the command writes. */
  readonly files?: Readonly<Record<string, FileExpectation>>;
  /** Cases naming the same room run in table order in one room; the default is a room each. */
  readonly room?: string;
  /**
   * Added to the room's environment; `undefined` removes a variable. Only `ONLINE` lifts the
   * suite's `POB2_OFFLINE=1`, for the startup work an offline run skips; the tripwire proxy
   * stays, so a command that dials out still fails its case.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly knownDefect?: KnownDefectId;
}

/**
 * The startup changelog watermark: every successful text-mode command outside its exclusion
 * list saves it, unless it runs offline, as the suite's commands do.
 */
export const SEEN_WATERMARK = "rt/changelog_seen.txt";

/**
 * The version whose startup skill check last finished without errors: the first online
 * text-mode command of a version saves it, found skill folders or not.
 */
export const SKILL_SYNC_STAMP = "rt/skill_synced_version.txt";

/**
 * The single-file fast-path readiness stamp written after startup changelog, skill sync,
 * and SEA asset checks complete cleanly for the current CLI version.
 */
export const READY_STAMP = "rt/.ready-version";

/** Version-keyed `v8.serialize` parsed passive tree cache written under `rt/cache/`. */
export const TREE_V8_CACHE = "rt/cache/tree_1_0.*.v8";

/** Version-keyed `v8.serialize` precompiled crafting catalog cache written under `rt/cache/`. */
export const CRAFT_CATALOG_V8_CACHE = "rt/cache/craft_catalog.*.v8";

/** Last persisted passive-tree visualization scene written by tree plan/prune/jewel-radar/route/steiner. */
export const LAST_TREE_SCENE = "rt/last_tree_scene.json";

/** The `env` of a case that runs online, for the startup notice and the skill check. */
export const ONLINE: Readonly<Record<string, string | undefined>> = { POB2_OFFLINE: undefined };

/** Starts the name of the room a failed case is run in again; no case may name one. */
export const RERUN_ROOM_PREFIX = "rerun-";

export interface CaseGroup {
  readonly room: string;
  readonly cases: readonly E2eCase[];
}

/** Cases grouped by room, in table order. */
export function groupCases(cases: readonly E2eCase[]): CaseGroup[] {
  const groups: Array<{ room: string; cases: E2eCase[] }> = [];
  const byRoom = new Map<string, { room: string; cases: E2eCase[] }>();
  for (const item of cases) {
    const room = item.room ?? item.id;
    const existing = byRoom.get(room);
    if (existing !== undefined) {
      existing.cases.push(item);
      continue;
    }
    const created = { room, cases: [item] };
    byRoom.set(room, created);
    groups.push(created);
  }
  return groups;
}
