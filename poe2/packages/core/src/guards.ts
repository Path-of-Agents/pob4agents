// SPDX-License-Identifier: GPL-3.0-only

/** A plain object (not null, not an array), for narrowing parsed JSON and RPC payloads. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An array of unknown items, without widening to `any[]` as `Array.isArray` does. */
export function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

type Fields = Readonly<Record<string, unknown>>;

/** `obj[key]` if it is a string. */
export function readOptionalString(obj: Fields, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" ? val : undefined;
}

/** `obj[key]` if it is a string, else `fallback`. */
export function readStringOr(obj: Fields, key: string, fallback = ""): string {
  const val = obj[key];
  return typeof val === "string" ? val : fallback;
}

/** `value` (untrimmed) if it is a string with non-whitespace content. */
export function nonBlankString(value: string | null | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/** `obj[key]` (untrimmed) if it is a string with non-whitespace content. */
export function readNonBlankString(obj: Fields, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" && val.trim().length > 0 ? val : undefined;
}

/** `obj[key]` if it is a finite number. */
export function readOptionalNumber(obj: Fields, key: string): number | undefined {
  const val = obj[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

/** `obj[key]` if it is a finite number, else `fallback`. */
export function readNumberOr(obj: Fields, key: string, fallback = 0): number {
  const val = obj[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

/** `obj[key]` if it is a boolean. */
export function readOptionalBoolean(obj: Fields, key: string): boolean | undefined {
  const val = obj[key];
  return typeof val === "boolean" ? val : undefined;
}

/** `obj[key]` if it is a boolean, else `fallback`. */
export function readBooleanOr(obj: Fields, key: string, fallback = false): boolean {
  const val = obj[key];
  return typeof val === "boolean" ? val : fallback;
}

/**
 * `table[key]` only if `key` is the table's own property, so text such as
 * "constructor" or "__proto__" never reaches `Object.prototype`.
 */
export function ownValue<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** The strings in the array at `obj[key]`; empty when it is not an array. */
export function readStringArray(obj: Fields, key: string): readonly string[] {
  const value = obj[key];
  if (!isUnknownArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      out.push(item);
    }
  }
  return out;
}

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * True for `__proto__`, `constructor` and `prototype`: a key that, written onto or read through a
 * plain object, can reach or replace its prototype.
 */
export function isPrototypePollutionKey(key: string): boolean {
  return FORBIDDEN_PROTO_KEYS.has(key);
}

/**
 * Define an enumerable own property on `out`, silently skipping prototype-pollution keys
 * (`__proto__`, `constructor`, `prototype`).
 */
export function setOwnProperty(out: Record<string, unknown>, key: string, value: unknown): void {
  if (FORBIDDEN_PROTO_KEYS.has(key)) {
    return;
  }
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function hasPrototypePollutionKey(value: unknown, depth = 0): boolean {
  if (depth > 24) {
    return true;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasPrototypePollutionKey(item, depth + 1)) {
        return true;
      }
    }
    return false;
  }
  if (typeof value !== "object" || value === null) {
    return false;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (isPrototypePollutionKey(key)) {
      return true;
    }
    if (isRecord(value)) {
      const child = ownValue(value, key);
      if (hasPrototypePollutionKey(child, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}
