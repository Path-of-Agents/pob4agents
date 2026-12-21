// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UniqueOnlyBaseError } from "@pob4agents/craft";
import { basePriceQueryBody } from "../src/cli/commands/craft/base_price.js";
import { captureCli } from "./support/cli.js";

describe("CLI craft base-price and trade price Verisium unique-only base guard", () => {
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

  it("refuses trade price --text on non-Unique Class-A items with zero HTTP requests while allowing Unique and Class-B items", async () => {
    let httpCalls = 0;
    const spyTransport = async () => {
      httpCalls += 1;
      return { status: 500, headers: {}, body: Buffer.from("", "utf8") };
    };

    const rejected = await captureCli(
      [
        "trade",
        "price",
        "--text",
        "Rarity: Rare\nGale Song\nRunemastered Wooden Club\n--------",
        "--json",
      ],
      {
        env: { POB2_NO_CHANGELOG_NOTICE: "1" },
        httpTransport: spyTransport,
      },
    );
    assert.equal(rejected.code, 1);
    assert.equal(httpCalls, 0);
    assert.match(rejected.stdout + rejected.stderr, /POE2-UNIQUE-ONLY-BASE/);

    const uniqueOk = await captureCli(
      [
        "trade",
        "price",
        "--text",
        "Rarity: Unique\nBrynhand's Mark\nRunemastered Wooden Club\n--------",
        "--offline",
        "--json",
      ],
      { env: { POB2_NO_CHANGELOG_NOTICE: "1" } },
    );
    assert.equal(uniqueOk.code, 0);
    assert.match(uniqueOk.stdout, /"ok": true/);

    const classBOk = await captureCli(
      [
        "trade",
        "price",
        "--text",
        "Rarity: Rare\nGale Grip\nRuneforged Steelmail Gauntlets\n--------",
        "--offline",
        "--json",
      ],
      { env: { POB2_NO_CHANGELOG_NOTICE: "1" } },
    );
    assert.equal(classBOk.code, 0);
    assert.match(classBOk.stdout, /"ok": true/);
  });
});
