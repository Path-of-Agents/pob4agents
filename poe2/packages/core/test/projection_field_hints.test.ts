// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError, EXIT_CODES, projectFields, projectPayload } from "@pob4agents/core";

describe("@pob4agents/core projection POE2-INVALID-FIELD availableFields hints", () => {
  it("attaches 1st/2nd-level availableFields in details, hint, and error message on unknown top-level path", () => {
    const payload = {
      ok: true,
      game: "poe2",
      stats: { dps: 120000, ehp: 45000, life: 3200 },
      items: [{ name: "Wand", baseType: "Siphoning Wand" }],
      warnings: ["sample"],
    };

    let caught: unknown;
    try {
      projectPayload(payload, { fieldsRaw: "nonexistent.path" });
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof AppError);
    assert.equal(caught.code, "POE2-INVALID-FIELD");
    assert.equal(caught.exitCode, EXIT_CODES.INVALID_ARGS);
    assert.ok(caught.message.includes("Available 1st/2nd-level fields:"));
    assert.ok(caught.hint?.includes("stats.dps"));
    const available = caught.details?.availableFields;
    assert.ok(Array.isArray(available));
    assert.ok(available.includes("stats"));
    assert.ok(available.includes("stats.dps"));
    assert.ok(available.includes("stats.ehp"));
    assert.ok(available.includes("items"));
    assert.ok(available.includes("items.name"));
    assert.ok(available.includes("items.baseType"));
    assert.equal(available.includes("ok"), false);
    assert.equal(available.includes("game"), false);
  });

  it("prioritizes sibling and prefix-matching paths first for nested unknown fields", () => {
    const payload = {
      ok: true,
      game: "poe2",
      alpha: { one: 1, two: 2 },
      stats: { combinedDps: 50000, totalEhp: 20000 },
      zebra: { last: true },
    };

    let caught: unknown;
    try {
      projectFields(payload, ["stats.unknownMetric"]);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof AppError);
    assert.equal(caught.code, "POE2-INVALID-FIELD");
    const available = caught.details?.availableFields;
    assert.ok(Array.isArray(available));
    assert.equal(available[0], "stats.combinedDps");
    assert.equal(available[1], "stats.totalEhp");
  });

  it("attaches availableFields on list-item misses, primitive traversal, and prototype pollution segments while bounding to <=40", () => {
    const large: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      items: [{ name: "Ring", rarity: "RARE" }],
      scalar: 42,
    };
    for (let i = 0; i < 30; i += 1) {
      large[`section_${String(i).padStart(2, "0")}`] = { a: i, b: i + 1 };
    }

    for (const badPath of ["items.missingKey", "scalar.nested", "__proto__.polluted"]) {
      let caught: unknown;
      try {
        projectFields(large, [badPath]);
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof AppError);
      assert.equal(caught.code, "POE2-INVALID-FIELD");
      const available = caught.details?.availableFields;
      assert.ok(Array.isArray(available));
      assert.ok(available.length > 0 && available.length <= 40);
      assert.equal(available.includes("__proto__"), false);
      assert.equal(available.includes("constructor"), false);
      if (badPath === "items.missingKey") {
        assert.equal(available[0], "items.name");
        assert.equal(available[1], "items.rarity");
      }
    }
  });
});
