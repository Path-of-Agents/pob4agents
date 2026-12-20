// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CrossGameError } from "@pob4agents/core";
import { forEachLuaKeyedBlock, matchingBraceEnd, validateUrl } from "@pob4agents/game-data";

describe("@pob4agents/game-data validateUrl", () => {
  it("redacts URL credentials from the cross-game error it throws", () => {
    // validateUrl must redact URL credentials from message & details.trigger
    const secretUrl = "https://user:supersecret@pathofexile.com/passive-skill-tree/3.25.0/AAAABg==";
    for (const credUrl of [
      secretUrl,
      "https://user:p@ss@pathofexile.com/passive-skill-tree/3.25.0/AAAABg==",
      "https://alice:hunter2@poedb.tw/us/Vaal_Regalia",
    ]) {
      assert.throws(
        () => validateUrl(credUrl),
        (caught: unknown) => {
          assert.ok(caught instanceof CrossGameError);
          assert.equal(caught.code, "POE2-CROSS-GAME-BLOCK");
          for (const leaked of ["supersecret", "hunter2", "p@ss", "@ss"]) {
            assert.equal(caught.message.includes(leaked), false, `leaked '${leaked}' in message`);
            assert.equal(
              String(caught.details?.trigger ?? "").includes(leaked),
              false,
              `leaked '${leaked}' in details.trigger`,
            );
          }
          assert.ok(String(caught.details?.trigger ?? "").includes("://***@"));
          return true;
        },
        credUrl,
      );
    }
  });
});

describe("@pob4agents/game-data matchingBraceEnd", () => {
  it("skips braces inside strings and comments", () => {
    const text = `{ a = "}", b = '{', -- stray } in a comment\n c = { d = 1 } } tail`;
    assert.equal(matchingBraceEnd(text, 0), text.lastIndexOf("}"));
    assert.equal(matchingBraceEnd("{ open", 0), -1);
    const escapedNewline = '{ a = "x\\\n}", b = 1 }';
    assert.equal(matchingBraceEnd(escapedNewline, 0), escapedNewline.length - 1);
    const longBracket = `{ tooltip = [[players' character } still inside]], --[[ comment { ' ]] ok = 1 }`;
    assert.equal(matchingBraceEnd(longBracket, 0), longBracket.length - 1);
  });
});

describe("@pob4agents/game-data forEachLuaKeyedBlock", () => {
  it("visits numeric, bare, double-quoted, and single-quoted top-level entries while ignoring comments, long strings, and nested tables", () => {
    const body = `
      -- { bogus comment brace should not confuse depth
      [1] = { name = "First", nested = { inner = 1, text = [[ } not a close ]] } },
      Duelist = { id = 64678, stats = { [1] = "10% increased Attack Damage" } },
      --[[ } stray close inside long comment ]]
      ["a\\"b"] = { note = "escaped quote key" },
      ['single'] = { note = 'single quoted key', sub = { k = "{ }" } },
      ["Abyssal Lich"] -- inline comment before =
        = { ascendancyName = "Abyssal Lich" }
    `;
    const seen: Array<{ readonly key: string; readonly kind: string; readonly block: string }> = [];
    forEachLuaKeyedBlock(body, (entryKey, block) => {
      if (entryKey.kind === "int") {
        seen.push({ kind: "int", key: String(entryKey.id), block: block.trim() });
      } else {
        seen.push({
          kind: entryKey.quoted ? "quoted" : "bare",
          key: entryKey.rawKey,
          block: block.trim(),
        });
      }
    });
    assert.deepEqual(
      seen.map((e) => [e.kind, e.key]),
      [
        ["int", "1"],
        ["bare", "Duelist"],
        ["quoted", 'a\\"b'],
        ["quoted", "single"],
        ["quoted", "Abyssal Lich"],
      ],
    );
    assert.ok(seen[0]?.block.includes("[[ } not a close ]]"));
    assert.ok(seen[1]?.block.includes("10% increased Attack Damage"));
    assert.equal(seen[2]?.block, 'note = "escaped quote key"');
    assert.ok(seen[3]?.block.includes('sub = { k = "{ }" }'));
    assert.equal(seen[4]?.block, 'ascendancyName = "Abyssal Lich"');
  });
});
