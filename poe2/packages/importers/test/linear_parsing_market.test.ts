// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildGggCxHourUrl } from "../src/prices/cx_fetcher.js";
import { createTrade2AuthProvider } from "../src/trade/live/auth_guard.js";
import { stripTradeMarkup } from "../src/trade/live/listings_valuation.js";
import {
  extractAllocatesNotable,
  stripConsumablesFromItemRaw,
} from "../src/trade/strip_consumables.js";

describe("@pob4agents/importers linear parsing and XML comment sanitization", () => {
  it("trims slashes linearly in CX URLs and CN trade auth base URLs", () => {
    assert.equal(
      buildGggCxHourUrl(1_700_000_000, `https://web.poecdn.com/api${"/".repeat(20_000)}`),
      "https://web.poecdn.com/api/1699999200",
    );

    const auth = createTrade2AuthProvider({
      env: {
        POB2_CN_TRADE_BASE_URL: `https://poe.game.qq.com${"/".repeat(20_000)}`,
        POB2_CN_POESESSID: "test_cn_session_token_value",
      },
      secretsPath: null,
      purgeEnv: true,
    });
    assert.equal(auth.getAuthContext("cn").authTier, "auth");
  });

  it("parses trade markup and Allocates consumables linearly", () => {
    assert.equal(stripTradeMarkup("[Tag|Display] [Simple] [|keep]"), "Display Simple [|keep]");
    const badMarkup = "[\\|".repeat(10_000);
    assert.equal(stripTradeMarkup(badMarkup), badMarkup);

    assert.equal(extractAllocatesNotable("{enchant}Allocates Pure Power"), "Pure Power");
    assert.equal(extractAllocatesNotable(`allocates ${"  ".repeat(10_000)}\n`), null);

    const stripped = stripConsumablesFromItemRaw(
      "Rarity: Rare\nTest Amulet\nSolar Amulet\nImplicits: 1\n{enchant}Allocates Pure Power\n+50 to maximum Life",
    );
    assert.equal(stripped.strippedAnointNotable, "Pure Power");
    assert.equal(stripped.cleanedRawText.includes("Allocates"), false);
  });
});
