// SPDX-License-Identifier: GPL-3.0-only

// The order a union lists its members in, so the same value set always prints the same way.
const TYPE_ORDER = ["null", "boolean", "number", "string", "array", "object"] as const;
type TypeName = (typeof TYPE_ORDER)[number];

interface ShapeNode {
  readonly types: Set<TypeName>;
  /** Every element of every array seen here, merged: how many there are is data. */
  element: ShapeNode | null;
  readonly fields: Map<string, ShapeNode>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function newNode(): ShapeNode {
  return { types: new Set(), element: null, fields: new Map() };
}

function merge(node: ShapeNode, value: unknown): void {
  if (Array.isArray(value)) {
    node.types.add("array");
    const items: readonly unknown[] = value;
    for (const item of items) {
      node.element ??= newNode();
      merge(node.element, item);
    }
  } else if (isRecord(value)) {
    node.types.add("object");
    for (const [key, child] of Object.entries(value)) {
      let field = node.fields.get(key);
      if (field === undefined) {
        field = newNode();
        node.fields.set(key, field);
      }
      merge(field, child);
    }
  } else if (value === null) {
    node.types.add("null");
  } else if (typeof value === "boolean") {
    node.types.add("boolean");
  } else if (typeof value === "number") {
    node.types.add("number");
  } else if (typeof value === "string") {
    node.types.add("string");
  }
}

function fieldPath(parent: string, key: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    return `${parent}[${JSON.stringify(key)}]`;
  }
  return parent.length > 0 ? `${parent}.${key}` : key;
}

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function render(node: ShapeNode, at: string, lines: string[]): void {
  if (at.length > 0) {
    lines.push(`${at}: ${TYPE_ORDER.filter((name) => node.types.has(name)).join(" | ")}`);
  }
  if (node.element !== null) {
    render(node.element, `${at}[]`, lines);
  }
  for (const key of [...node.fields.keys()].sort(byCodeUnit)) {
    const field = node.fields.get(key);
    if (field !== undefined) {
      render(field, fieldPath(at, key), lines);
    }
  }
}

export type ShapeProjection =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly problem: string };

/**
 * The shape of a JSON answer: one `path: type` line for every key, sorted, and no value. Array
 * elements share one `path[]` entry whose keys and types are united, so neither the number of
 * records nor the numbers inside them reach the golden. Fails on anything but an object with
 * keys, which would leave nothing to compare.
 */
export function projectJsonShape(stdout: string): ShapeProjection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    return {
      ok: false,
      problem: `not JSON, so it has no shape: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!isRecord(parsed)) {
    return { ok: false, problem: "not a JSON object, so it has no shape" };
  }
  const root = newNode();
  merge(root, parsed);
  const lines: string[] = [];
  render(root, "", lines);
  if (lines.length === 0) {
    return { ok: false, problem: "an object with no keys, so it has no shape" };
  }
  return { ok: true, text: `${lines.join("\n")}\n` };
}
