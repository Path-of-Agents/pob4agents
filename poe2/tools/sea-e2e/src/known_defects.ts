// SPDX-License-Identifier: GPL-3.0-only
import type { KnownDefectId } from "./case_types.js";

export interface KnownDefect {
  readonly id: KnownDefectId;
  readonly behaviour: string;
  /** The case id or the e2e test that pins it. */
  readonly pinnedBy: string;
}

/**
 * KNOWN DEFECTS, PINNED SO WE NOTICE WHEN THEY CHANGE.
 *
 * Each entry is behaviour of the shipped binary that the suite expects on purpose although it
 * is wrong. A fix makes the pinning case fail: update the case and delete the entry in the same
 * change. Nothing here says the behaviour is wanted.
 */
export const KNOWN_DEFECTS: readonly KnownDefect[] = [
  {
    id: "craft-emulate-forgets-base-name",
    behaviour:
      "`pob2 craft emulate` forgets the base once its session is read back: `inspect` shows the " +
      "item class slug (`Rings`) where `start` was given `Amethyst Ring`, and the first `apply` " +
      "saves the slug into the session file as `baseName`.",
    pinnedBy: "craft-emulate-inspect-text",
  },
];
