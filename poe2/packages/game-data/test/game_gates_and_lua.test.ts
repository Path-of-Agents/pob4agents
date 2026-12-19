// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CrossGameError } from "@pob4agents/core";
import { matchingBraceEnd, validateUrl } from "@pob4agents/game-data";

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
