// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FactCardSchema, toJsonSchema, VerifiedFactCardSchema } from "../src/index.js";

const BASE_FACT_CARD = {
  slug: "review_date_contract_card",
  title: "Review date contract card",
  category: "combat",
  tags: ["combat"],
  poe1_or_stale_trap: "Old rule",
  poe2_live_rule: "Live PoE2 1.0 rule",
  formula_expr: "1",
  source_ref: "PoB2 v0.26.0 Modules/CalcOffence.lua; PoE2 Patch 1.0.0 Notes",
  patch_verified: "1.0.0",
} as const;

describe("@pob4agents/schema — FactCardSchema review_date validation", () => {
  it("accepts omitted review_date and valid Gregorian ISO dates", () => {
    const omitted = FactCardSchema.parse(BASE_FACT_CARD);
    assert.equal("review_date" in omitted, false);

    for (const validDate of ["2026-12-19", "2024-02-29", "2000-02-29"]) {
      const parsed = VerifiedFactCardSchema.parse({
        ...BASE_FACT_CARD,
        review_date: validDate,
      });
      assert.equal(parsed.review_date, validDate);
    }
  });

  it("rejects impossible calendar dates, non-ISO formats, and explicit undefined", () => {
    for (const invalidDate of [
      "2026-02-30",
      "2025-02-29",
      "2026-99-99",
      "2026-00-10",
      "2026-1-9",
      "12/19/2026",
      "2026-12-19T00:00:00Z",
      "",
    ]) {
      assert.equal(
        FactCardSchema.safeParse({ ...BASE_FACT_CARD, review_date: invalidDate }).success,
        false,
        `expected rejection for review_date=${JSON.stringify(invalidDate)}`,
      );
    }

    assert.equal(
      FactCardSchema.safeParse({ ...BASE_FACT_CARD, review_date: undefined }).success,
      false,
      "exactOptional must reject explicit undefined",
    );
  });

  it("exports review_date as an optional date-formatted JSON Schema property", () => {
    const jsonSchema = toJsonSchema(FactCardSchema);
    const props = Reflect.get(jsonSchema, "properties");
    assert.ok(typeof props === "object" && props !== null && !Array.isArray(props));
    const reviewProp = Reflect.get(props, "review_date");
    assert.ok(typeof reviewProp === "object" && reviewProp !== null && !Array.isArray(reviewProp));
    assert.equal(Reflect.get(reviewProp, "type"), "string");
    assert.equal(Reflect.get(reviewProp, "format"), "date");

    const required = Reflect.get(jsonSchema, "required");
    assert.ok(Array.isArray(required));
    assert.equal(required.includes("review_date"), false);
  });
});
