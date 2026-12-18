// SPDX-License-Identifier: GPL-3.0-only
/** Pure isomorphic module (0 node:* imports, 0 any). */
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { MAX_ITEM_QUALITY } from "@pob4agents/schema";

function invalidArgs(message: string): AppError {
  return new AppError("POE2-INVALID-ARGS", "InvalidArgs", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

/**
 * An item quality read from a file (a playbook step, a saved emulate session): absent, or an
 * integer in `0..MAX_ITEM_QUALITY`. Anything else is refused in the words the `--quality` flag
 * uses, so a file cannot carry a quality the flag refuses. `field` names where it was read. A
 * value that is not a number is described by its type only: file content is not echoed.
 */
export function readItemQualityField(raw: unknown, field: string): number | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== "number" || !Number.isInteger(raw)) {
    const got = typeof raw === "number" ? String(raw) : typeof raw;
    throw invalidArgs(`${field} requires an integer value (got ${got}).`);
  }
  if (raw < 0) {
    throw invalidArgs(`${field} must be >= 0 (got ${raw}).`);
  }
  if (raw > MAX_ITEM_QUALITY) {
    throw invalidArgs(`${field} must be <= ${MAX_ITEM_QUALITY} (got ${raw}).`);
  }
  return raw;
}
