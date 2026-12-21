// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { UniqueOnlyBaseError } from "@pob4agents/craft";
import { decodeTrade2Shortlink } from "@pob4agents/market";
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

    for (const blockedItemText of [
      "Rarity: Rare\nGale Song\nRunemastered Wooden Club\n--------",
      "Rarity: Magic\nFlaming Runemastered Wooden Club of the Fox\n--------",
      "Rarity: Magic\nFlaming Runeforged Wooden Club of the Fox\n--------",
      "稀有度: 魔法\n烈焰的 符文师匠饰装大衣\n--------",
      "Rarity: Magic\n烈焰的 符煉吸血長劍\n--------",
    ]) {
      const rejected = await captureCli(["trade", "price", "--text", blockedItemText, "--json"], {
        env: { POB2_NO_CHANGELOG_NOTICE: "1" },
        httpTransport: spyTransport,
      });
      assert.equal(rejected.code, 1, `must reject: ${blockedItemText}`);
      assert.equal(httpCalls, 0, `must issue zero HTTP requests: ${blockedItemText}`);
      assert.match(rejected.stdout + rejected.stderr, /POE2-UNIQUE-ONLY-BASE/);
    }

    const magicGraspingOk = await captureCli(
      [
        "trade",
        "price",
        "--text",
        "Rarity: Magic\nFlaming Runemastered Grasping Mail of the Fox\n--------",
        "--offline",
        "--json",
      ],
      { env: { POB2_NO_CHANGELOG_NOTICE: "1" } },
    );
    assert.equal(magicGraspingOk.code, 0, magicGraspingOk.stderr);
    const parsedMagicGrasping: unknown = JSON.parse(magicGraspingOk.stdout);
    assert.ok(isRecord(parsedMagicGrasping) && typeof parsedMagicGrasping.tradeUrl === "string");
    const decodedMagicGrasping = decodeTrade2Shortlink(parsedMagicGrasping.tradeUrl);
    assert.equal(decodedMagicGrasping.query.status.option, "securable");
    assert.equal(decodedMagicGrasping.query.type, "Runemastered Grasping Mail");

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
