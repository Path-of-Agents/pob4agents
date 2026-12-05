// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractNotesFromXmlFallback } from "@pob4agents/analyzer";

describe("@pob4agents/pob2-cli XML notes extraction", () => {
  it("extracts case-insensitive Notes tags with optional whitespace and strips PoB color codes", () => {
    const xml =
      "<PathOfBuilding2><  NOTES  >\n^7Line One\n^xFF0000Line Two\n</  Notes  ></PathOfBuilding2>";
    const res = extractNotesFromXmlFallback(xml);
    assert.equal(res.hasNotes, true);
    assert.equal(res.lineCount, 2);
    assert.equal(res.text, "Line One\nLine Two");
  });

  it("preserves exact UTF-16 slice indices when Unicode characters expand under toLowerCase", () => {
    const beforeNotes =
      '<PathOfBuilding2><Build title="\u0130stanbul"/><Notes>Hello World</Notes></PathOfBuilding2>';
    assert.equal(extractNotesFromXmlFallback(beforeNotes).text, "Hello World");

    const insideNotes = "<PathOfBuilding2><Notes>\u0130\u0130\u0130abc</Notes></PathOfBuilding2>";
    assert.equal(extractNotesFromXmlFallback(insideNotes).text, "\u0130\u0130\u0130abc");
  });

  it("returns empty linearly on adversarial unclosed <notes> inputs", () => {
    const adversarial = `<notes>${"<notes>a".repeat(10_000)}`;
    const res = extractNotesFromXmlFallback(adversarial);
    assert.equal(res.hasNotes, false);
    assert.equal(res.text, "");
    assert.equal(res.lineCount, 0);
  });
});
