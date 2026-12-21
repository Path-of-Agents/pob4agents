// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UniqueOnlyBaseError } from "@pob4agents/craft";
import { basePriceQueryBody } from "../src/cli/commands/craft/base_price.js";

describe("CLI craft base-price Verisium unique-only base guard", () => {
  it("rejects Class-A unique-only bases in basePriceQueryBody and allows Class-B rare bases", () => {
    for (const base of [
      "Runemastered Wooden Club",
      "Runeforged Wooden Club",
      "Runeforged Slim Mace",
      "符文师匠木棒",
    ]) {
      assert.throws(
        () => basePriceQueryBody(base),
        (err: unknown) =>
          err instanceof UniqueOnlyBaseError && err.code === "POE2-UNIQUE-ONLY-BASE",
        `basePriceQueryBody must reject ${base}`,
      );
    }

    const q = basePriceQueryBody("Runeforged Steelmail Gauntlets");
    assert.equal(q.query.status.option, "securable");
    assert.equal(q.query.type, "Runeforged Steelmail Gauntlets");
  });
});
