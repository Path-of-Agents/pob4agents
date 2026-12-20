// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFactCards } from "@pob4agents/game-data";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DATA_DIR = path.resolve(HERE, "../../../../assets/data");
const MECHANICS_FACTS_PATH = path.join(ASSETS_DATA_DIR, "mechanics_facts.json");

const PLACEHOLDER_RE = /\b(?:tbd|todo|fixme|unknown|placeholder|n\/a)\b/i;
const AUTHORITATIVE_SOURCE_RE =
  /(?:PoB2|RePoE|PoE2\s+Patch|PoE2\s+1\.0|poe2db|poe2wiki|pathofexile2\.com|GGG\s+Patch|TreeData\/|Data\/|Modules\/|Classes\/|EE2\b)/i;
const LUA_LINE_REF_RE = /\b(?:Modules|Data|Classes|TreeData)\/[\w/.-]+\.lua:(\d+)(?:-(\d+))?/g;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

describe("SSOT mechanics_facts.json source_ref contract integrity", () => {
  it("enforces non-empty authoritative source_ref, valid Lua line citations, and unique slugs across all cards", () => {
    const raw = fs.readFileSync(MECHANICS_FACTS_PATH, "utf8");
    const cards = parseFactCards(raw);
    assert.ok(cards.length >= 57, `expected >= 57 SSOT fact cards, got ${cards.length}`);

    const slugs = new Set<string>();
    let luaLineCitationCount = 0;

    for (const card of cards) {
      assert.equal(
        slugs.has(card.slug),
        false,
        `duplicate slug in mechanics_facts.json: ${card.slug}`,
      );
      slugs.add(card.slug);

      const ref = card.sourceRef.trim();
      assert.ok(
        ref.length >= 10,
        `card '${card.slug}' has overly short source_ref: ${JSON.stringify(ref)}`,
      );
      assert.equal(
        PLACEHOLDER_RE.test(ref),
        false,
        `card '${card.slug}' source_ref contains placeholder token: ${ref}`,
      );
      assert.equal(
        AUTHORITATIVE_SOURCE_RE.test(ref),
        true,
        `card '${card.slug}' source_ref lacks an authoritative source reference: ${ref}`,
      );

      // Validate any Lua file:line or file:start-end citation syntax.
      LUA_LINE_REF_RE.lastIndex = 0;
      let match = LUA_LINE_REF_RE.exec(ref);
      while (match !== null) {
        luaLineCitationCount += 1;
        const startLine = Number(match[1]);
        assert.ok(
          Number.isInteger(startLine) && startLine >= 1,
          `card '${card.slug}' has invalid Lua start line in source_ref: ${match[0]}`,
        );
        if (match[2] !== undefined) {
          const endLine = Number(match[2]);
          assert.ok(
            Number.isInteger(endLine) && endLine >= startLine,
            `card '${card.slug}' has inverted Lua line range in source_ref: ${match[0]}`,
          );
        }
        match = LUA_LINE_REF_RE.exec(ref);
      }

      assert.ok(card.patchVerified.trim().length > 0, `card '${card.slug}' missing patch_verified`);
      if (card.reviewDate !== undefined) {
        assert.match(
          card.reviewDate,
          ISO_DATE_RE,
          `card '${card.slug}' has invalid review_date: ${card.reviewDate}`,
        );
      }
    }

    assert.ok(
      luaLineCitationCount >= 15,
      `expected >= 15 Lua file:line citations across SSOT cards, got ${luaLineCitationCount}`,
    );
  });

  it("keeps mechanics_facts.json as the single SSOT table with no shadow copy under assets/data", () => {
    const entries = fs.readdirSync(ASSETS_DATA_DIR);
    const factLikeFiles = entries.filter(
      (name) =>
        name.toLowerCase().includes("mechanics_fact") || name.toLowerCase().includes("source_ref"),
    );
    assert.deepEqual(factLikeFiles, ["mechanics_facts.json"]);
  });
});
