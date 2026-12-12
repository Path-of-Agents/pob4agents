// SPDX-License-Identifier: GPL-3.0-only
export { roundDecimals as roundTo } from "@pob4agents/core";

import { isUnknownArray } from "@pob4agents/core";

export {
  isRecord,
  isUnknownArray,
  normalizeLookupKey,
  readStringArray,
} from "@pob4agents/core";
export function normalizeCanonicalKey(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replaceAll("'", "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function deepCloneJson(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (isUnknownArray(value)) {
    return value.map((item) => deepCloneJson(item));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    Object.defineProperty(out, k, {
      value: deepCloneJson(v),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}
