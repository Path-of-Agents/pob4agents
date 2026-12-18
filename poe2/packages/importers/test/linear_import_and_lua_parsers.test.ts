// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findActiveSpecAttrs, parseShareUrl } from "../src/build_import/classify.js";
import {
  buildStatSkeleton,
  splitLeadingModTags,
} from "../src/build_import/wegame/template_index.js";
import { parseUniquesLuaText } from "../src/game_data/lua_parsers.js";
import { buildGggCxHourUrl } from "../src/prices/cx_fetcher.js";
import { createTrade2AuthProvider } from "../src/trade/live/auth_guard.js";
import { stripTradeMarkup } from "../src/trade/live/listings_valuation.js";
import {
  extractAllocatesNotable,
  stripConsumablesFromItemRaw,
} from "../src/trade/strip_consumables.js";

describe("@pob4agents/importers linear parsing and XML comment sanitization", () => {
  it("trims slashes linearly in share URIs, CX URLs, and CN trade auth base URLs", () => {
    assert.equal(parseShareUrl("pob2://pobbin/abc123")?.downloadUrl, "https://pobb.in/pob/abc123");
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

  it("strips XML comments linearly including re-formed nested comment boundaries", () => {
    const normal = '<Tree activeSpec="1"><!-- <Spec nodes="1"/> --><Spec nodes="42,99"/></Tree>';
    assert.ok(findActiveSpecAttrs(normal)?.includes('nodes="42,99"'));

    // Malicious nested comment boundaries that re-form `<!-- ... -->` across inner comments.
    const nested =
      '<Tree activeSpec="1"><!<!--x-->--<Spec nodes="999"/>--><Spec nodes="7"/></Tree>';
    const active = findActiveSpecAttrs(nested);
    assert.ok(active?.includes('nodes="7"'));
    assert.equal(active?.includes("999"), false);

    const nestedWithInnerComment =
      '<Tree activeSpec="1"><!<!--x-->--<!--y--><Spec nodes="999"/>--><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(nestedWithInnerComment), ' nodes="1"/');

    const nestedEmptyComment =
      '<Tree activeSpec="1"><!<!---->--><!--x--><Spec nodes="999"/>--><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(nestedEmptyComment), ' nodes="1"/');

    const splicedShortCommentClose =
      '<Tree activeSpec="1"><!<!-->-->--><Spec nodes="999"/><!--><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(splicedShortCommentClose), ' nodes="1"/');

    const threeLevelSplice =
      '<Tree activeSpec="1"><!<!<!--1-->--a-->--<!<!--2-->--b--><Spec nodes="999"/>--><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(threeLevelSplice), ' nodes="1"/');

    const literalInnerOpen =
      '<Tree activeSpec="1"><!-- outer <!-- inner --><Spec nodes="1"/></Tree>';
    assert.equal(findActiveSpecAttrs(literalInnerOpen), ' nodes="1"/');

    const deepSpliced50k = `<Tree activeSpec="1">${"<!".repeat(12_500)}<!--x-->${"--".repeat(12_500)}--><Spec nodes="7"/></Tree>`;
    assert.equal(findActiveSpecAttrs(deepSpliced50k), ' nodes="7"/');

    const deepClosingBomb50k = `<Tree activeSpec="1">${"<!".repeat(10_000)}<!--x-->${"-->".repeat(10_000)}<Spec nodes="7"/></Tree>`;
    assert.equal(findActiveSpecAttrs(deepClosingBomb50k), ' nodes="7"/');

    const unclosed = "<!--".repeat(12_500);
    assert.equal(findActiveSpecAttrs(unclosed), undefined);
  });

  it("parses WeGame tags, rich links, and numeric ranges linearly", () => {
    assert.deepEqual(splitLeadingModTags("{enchant}{rune}+15 to Spirit"), {
      tags: "{enchant}{rune}",
      body: "+15 to Spirit",
    });
    assert.deepEqual(splitLeadingModTags(`{{${" ".repeat(20_000)}`), {
      tags: "",
      body: "{{",
    });

    const skel = buildStatSkeleton("[Fire|附加] 10 - 20 点火焰伤害");
    assert.deepEqual(skel.vals, ["10", "20"]);
    assert.equal(buildStatSkeleton("[".repeat(20_000)).pat, "[".repeat(20_000));
    assert.deepEqual(buildStatSkeleton("0".repeat(20_000)).vals, ["0".repeat(20_000)]);
  });

  it("parses Lua unique [[...]] blocks, trade markup, and Allocates consumables linearly", () => {
    const uniques = parseUniquesLuaText(
      "return {\n[[Headhunter\nHeavy Belt\nLeague: Nemesis\nImplicits: 1\n+25 to Strength\n+50 to maximum Life\n]]\n}",
      "Belt",
    );
    assert.equal(uniques.length, 1);
    assert.equal(uniques[0]?.name, "Headhunter");
    assert.equal(parseUniquesLuaText(`[[${"[[a".repeat(10_000)}`).length, 0);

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
