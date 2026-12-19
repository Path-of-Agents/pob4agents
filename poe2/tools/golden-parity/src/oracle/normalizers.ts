// SPDX-License-Identifier: GPL-3.0-only
import { isRecord } from "../types.js";

const PRODUCT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
export const PRODUCT_VERSION_PLACEHOLDER = "<version>";

/**
 * The product's own version changes with every release, so parity pins its shape and not its
 * value: a well-formed version becomes the placeholder on both sides, anything else is kept and
 * fails the comparison.
 */
export function maskProductVersion(version: unknown): unknown {
  return typeof version === "string" && PRODUCT_VERSION_RE.test(version)
    ? PRODUCT_VERSION_PLACEHOLDER
    : version;
}

/** `json` with its top-level `version` masked; any other value is returned as it is. */
export function maskProductVersionField(json: unknown): unknown {
  return isRecord(json) && Object.hasOwn(json, "version")
    ? { ...json, version: maskProductVersion(json.version) }
    : json;
}

export function normalizeVersionOutput(stdout: string, json: unknown): Record<string, unknown> {
  // A JSON answer is judged by its `version` field alone: falling back to the text here would
  // let a renamed or nested version pass on any version-shaped number in the output.
  if (isRecord(json)) {
    return {
      name: typeof json.name === "string" ? json.name : "pob2",
      version: maskProductVersion(json.version),
    };
  }
  const match = /\b(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)\b/.exec(stdout);
  return {
    name: stdout.toLowerCase().includes("pob2") ? "pob2" : "unknown",
    version: maskProductVersion(match?.[1] ?? stdout.trim()),
  };
}
