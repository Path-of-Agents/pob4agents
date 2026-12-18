// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseUniquesLuaText } from "../src/game_data/lua_parsers.js";

describe("@pob4agents/importers linear parsing and XML comment sanitization", () => {
  it("parses Lua unique [[...]] blocks linearly", () => {
    const uniques = parseUniquesLuaText(
      "return {\n[[Headhunter\nHeavy Belt\nLeague: Nemesis\nImplicits: 1\n+25 to Strength\n+50 to maximum Life\n]]\n}",
      "Belt",
    );
    assert.equal(uniques.length, 1);
    assert.equal(uniques[0]?.name, "Headhunter");
    assert.equal(parseUniquesLuaText(`[[${"[[a".repeat(10_000)}`).length, 0);
  });
});
