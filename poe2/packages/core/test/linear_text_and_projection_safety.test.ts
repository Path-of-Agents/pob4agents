// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AppError,
  parseAllocatesLine,
  parseColonHeaderValue,
  projectFields,
  projectPayload,
  stripRichLinks,
  trimOuterChars,
  trimTrailingChars,
} from "@pob4agents/core";

describe("@pob4agents/core linear text primitives", () => {
  it("trims trailing and outer characters linearly on normal and adversarial inputs", () => {
    assert.equal(trimTrailingChars("https://example.com///", "/"), "https://example.com");
    assert.equal(trimTrailingChars("mod_id___", "_"), "mod_id");
    assert.equal(trimTrailingChars(`${"/".repeat(20_000)}x`, "/"), `${"/".repeat(20_000)}x`);
    assert.equal(trimTrailingChars("/".repeat(20_000), "/"), "");

    assert.equal(trimOuterChars("\"\"hello''", "\"'"), "hello");
    assert.equal(trimOuterChars("__foo_bar__", "_"), "foo_bar");
    assert.equal(trimOuterChars(`${'"'.repeat(20_000)}a`, "\"'"), "a");
    assert.equal(trimOuterChars(`a${'"'.repeat(20_000)}`, "\"'"), "a");
  });

  it("strips PoE2 rich-link markup in both default and strictPipe modes without backtracking", () => {
    assert.equal(stripRichLinks("[Fire|Fire Damage] and [Shock]"), "Fire Damage and Shock");
    assert.equal(stripRichLinks("[|leading] [trailing|] []"), "|leading trailing| []");
    assert.equal(
      stripRichLinks("[|leading] [trailing|] [|[ok]] [Tag|Label]", { strictPipe: true }),
      "[|leading] [trailing|] [|ok] Label",
    );

    const unclosedBrackets = "[".repeat(20_000);
    assert.equal(stripRichLinks(unclosedBrackets), unclosedBrackets);

    const adversarialPipe = "[\\|".repeat(10_000);
    assert.equal(stripRichLinks(adversarialPipe, { strictPipe: true }), adversarialPipe);
  });

  it("parses colon headers and Allocates lines linearly", () => {
    assert.equal(parseColonHeaderValue("Sockets: S S", "Sockets"), "S S");
    assert.equal(parseColonHeaderValue("  Rune: Iron Rune  ", "Rune"), "Iron Rune");
    assert.equal(parseColonHeaderValue("Sockets:   ", "Sockets"), null);
    assert.equal(parseColonHeaderValue(`Sockets:${" ".repeat(20_000)}a\nb`, "Sockets"), null);

    assert.equal(parseAllocatesLine("{enchant}Allocates Pure Power"), "Pure Power");
    assert.equal(parseAllocatesLine("{a}{b}allocates   Wild Storm"), "Wild Storm");
    assert.equal(parseAllocatesLine("AllocatesPure"), null);
    assert.equal(parseAllocatesLine(`allocates ${"  ".repeat(10_000)}a\nb`), null);
  });
});

describe("@pob4agents/core projection prototype safety", () => {
  it("blocks __proto__, constructor, and prototype segments without polluting Object.prototype", () => {
    const source: Readonly<Record<string, unknown>> = {
      ok: true,
      game: "poe2",
      stats: { dps: 12345, ehp: 54321 },
    };

    for (const dangerous of [
      "__proto__.polluted",
      "constructor.prototype.polluted",
      "stats.__proto__",
      "prototype.polluted",
    ]) {
      assert.throws(
        () => projectFields(source, [dangerous]),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-FIELD",
      );
    }

    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);

    const projected = projectPayload(source, { fieldsRaw: "stats.dps" });
    assert.equal(Object.getPrototypeOf(projected), Object.prototype);
    assert.deepEqual(projected, { ok: true, game: "poe2", stats: { dps: 12345 } });
  });
});
