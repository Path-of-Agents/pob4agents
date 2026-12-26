// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import {
  classifyInvalidItemBaseError,
  extractItemBaseLineFromRaw,
  suggestClosestItemBases,
} from "../src/item_base_guard.js";

describe("lua-bridge item base guard (EN + CN/TW extraction, suggestions, and classification)", () => {
  it("extracts the actual base line for EN and CN/TW clipboard items instead of Item Class or custom Name", () => {
    const enRare = [
      "Item Class: Helmets",
      "Rarity: RARE",
      "Fake",
      "Nonexistent Base XYZ",
      "Item Level: 82",
      "Implicits: 0",
      "+50 to maximum Life",
    ].join("\n");
    assert.equal(extractItemBaseLineFromRaw(enRare), "Nonexistent Base XYZ");

    const cnRare = [
      "物品类别: 咒符",
      "稀 有 度: 稀有",
      "不存在名字",
      "不存在底材",
      "Item Level: 82",
    ].join("\n");
    assert.equal(extractItemBaseLineFromRaw(cnRare), "不存在底材");

    const twUnique = ["物品種類：护符", "稀有度：傳奇", "自定义名称", "蓝玉咒符"].join("\n");
    assert.equal(extractItemBaseLineFromRaw(twUnique), "蓝玉咒符");

    const cnNormal = ["物品类别: 戒指", "稀有度: 普通", "红玉戒指"].join("\n");
    assert.equal(extractItemBaseLineFromRaw(cnNormal), "红玉戒指");
  });

  it("suggests Top-3 closest valid bases and reclassifies Lua item base errors cleanly", () => {
    const suggestions = suggestClosestItemBases("Saphire Charm", [
      "Sapphire Charm",
      "Ruby Charm",
      "Topaz Charm",
      "Amethyst Charm",
      "Withered Wand",
    ]);
    assert.equal(suggestions[0], "Sapphire Charm");
    assert.equal(suggestions.length, 3);

    const luaErr = new AppError(
      "POE2-LUA-RUNTIME-ERROR",
      "LuaError",
      "RPC 'add_item' failed: item base not recognised: 不存在名字",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
    const cnRare = ["物品类别: 咒符", "稀 有 度: 稀有", "不存在名字", "不存在底材"].join("\n");
    const classified = classifyInvalidItemBaseError(luaErr, cnRare, {
      knownBases: ["Sapphire Charm", "Ruby Ring", "Kamasan Tiara", "Withered Wand"],
    });
    assert.ok(classified !== null);
    assert.equal(classified.code, "POE2-INVALID-ITEM-BASE");
    assert.equal(classified.exitCode, EXIT_CODES.INVALID_ARGS);
    assert.ok(classified.message.includes("不存在底材"));
    assert.equal(classified.message.includes("物品类别"), false);
    assert.equal(classified.message.includes("不存在名字"), false);
  });
});
