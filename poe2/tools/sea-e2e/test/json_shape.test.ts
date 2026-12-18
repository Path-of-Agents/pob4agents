// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { projectJsonShape } from "../src/json_shape.js";

function shapeOf(value: unknown): string {
  const projection = projectJsonShape(JSON.stringify(value));
  assert.ok(projection.ok, projection.ok ? "" : projection.problem);
  return projection.text;
}

describe("projectJsonShape", () => {
  it("lists every key with its type, sorted, and no value", () => {
    assert.equal(
      shapeOf({ ok: true, game: "poe2", count: 2, note: null, nested: { b: 1, a: "x" } }),
      [
        "count: number",
        "game: string",
        "nested: object",
        "nested.a: string",
        "nested.b: number",
        "note: null",
        "ok: boolean",
        "",
      ].join("\n"),
    );
  });

  it("gives array elements one entry, uniting their keys and types", () => {
    const one = { rows: [{ name: "a", price: 1.5 }] };
    const many = {
      rows: [
        { name: "b", price: 2 },
        { name: "c", price: 0 },
      ],
    };
    assert.equal(shapeOf(one), shapeOf(many));
    assert.equal(
      shapeOf({ rows: [{ name: "a", price: 1 }, { name: "b", price: null, tag: ["x"] }, 3] }),
      [
        "rows: array",
        "rows[]: number | object",
        "rows[].name: string",
        "rows[].price: null | number",
        "rows[].tag: array",
        "rows[].tag[]: string",
        "",
      ].join("\n"),
    );
  });

  it("shows an empty array or object as its type alone", () => {
    assert.equal(shapeOf({ warnings: [], extra: {} }), "extra: object\nwarnings: array\n");
  });

  it("quotes a key that is not a plain name", () => {
    assert.equal(
      shapeOf({ stats: { "Fire Resistance": 1, "a.b": 2 } }),
      'stats: object\nstats["Fire Resistance"]: number\nstats["a.b"]: number\n',
    );
  });

  it("is independent of key order", () => {
    assert.equal(shapeOf({ a: 1, b: { d: 1, c: 2 } }), shapeOf({ b: { c: 5, d: 6 }, a: 0 }));
  });

  it("refuses what has no shape to compare", () => {
    assert.deepEqual(projectJsonShape("{}"), {
      ok: false,
      problem: "an object with no keys, so it has no shape",
    });
    assert.deepEqual(projectJsonShape("[1]"), {
      ok: false,
      problem: "not a JSON object, so it has no shape",
    });
    const text = projectJsonShape("plain text");
    assert.ok(!text.ok && /^not JSON, so it has no shape: /.test(text.problem));
  });
});
