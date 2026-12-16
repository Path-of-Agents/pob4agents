// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeAffinityKey, parsePoe2DbAffinityPage } from "../src/assets/affinity_catalog.js";

describe("poe2db Pale Sovereign Affinity HTML parser resilience", () => {
  it("decodes decimal, hex, and named entities while leaving out-of-range numeric entities intact", () => {
    const sampleHtml = [
      '<div class="keyword-body">Affinities&#x20;rule &#99999999; &amp; check.</div></div>',
      '<div class="d-flex border-top rounded">',
      '<div class="flex-grow-1 ms-2">Lesser Molten Affinity',
      '<div><span class="text-secondary">Tag:</span> Fire</div>',
      '<div><span class="text-secondary">1:</span> 10% increased Fire Damage&#x27;s test</div>',
      '<div><span class="text-secondary">2:</span> +12% to Fire Resistance</div>',
      '<div><span class="text-secondary">3:</span> +1% to Maximum Fire Resistance</div>',
      "</div></div>",
    ].join("");

    const parsed = parsePoe2DbAffinityPage(sampleHtml);
    assert.equal(parsed.ruleText, "Affinities rule &#99999999; & check.");
    assert.equal(parsed.cards.length, 1);
    assert.equal(parsed.cards[0]?.name, "Lesser Molten Affinity");
    assert.equal(parsed.cards[0]?.tag, "Fire");
    assert.equal(parsed.cards[0]?.thresholds[0]?.effect, "10% increased Fire Damage's test");
  });

  it("handles pathological whitespace before <div in linear time without backtracking", () => {
    const adversarial =
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">' +
      " ".repeat(25_000) +
      "NoDivTail";
    const startMs = Date.now();
    const parsed = parsePoe2DbAffinityPage(adversarial);
    assert.equal(makeAffinityKey("_".repeat(50_000)), "");
    const elapsedMs = Date.now() - startMs;
    assert.equal(parsed.cards.length, 0);
    assert.ok(elapsedMs < 500, `Expected linear HTML/key parse (<500ms), got ${elapsedMs}ms`);
  });

  it("strips nested angle-bracket fragments like <scr<script>ipt> without leaving raw tags", () => {
    const nestedHtml = [
      '<div class="keyword-body">Rule <scr<script>ipt>Fire<br/>check</div></div>',
      '<div class="d-flex border-top rounded">',
      '<div class="flex-grow-1 ms-2">Lesser Molten Affinity',
      '<div><span class="text-secondary">Tag:</span> <scr<script>ipt>Fire</div>',
      '<div><span class="text-secondary">1:</span> <scr<script>ipt>Fire Damage</div>',
      "</div></div>",
    ].join("");

    const parsed = parsePoe2DbAffinityPage(nestedHtml);
    assert.equal(parsed.ruleText.includes("<"), false);
    assert.equal(parsed.ruleText.includes(">"), false);
    assert.equal(parsed.ruleText.toLowerCase().includes("<script>"), false);
    assert.equal(parsed.ruleText.includes("Fire check"), true);
    assert.equal(parsed.cards.length, 1);
    const card = parsed.cards[0];
    assert.ok(card !== undefined);
    assert.equal(card.tag.includes("<"), false);
    assert.equal(card.tag.includes(">"), false);
    assert.equal(card.tag.includes("Fire"), true);
    const eff = card.thresholds[0]?.effect ?? "";
    assert.equal(eff.includes("<"), false);
    assert.equal(eff.includes(">"), false);
    assert.equal(eff.toLowerCase().includes("<script>"), false);
    assert.equal(eff.includes("Fire Damage"), true);
  });

  it("strips angle brackets decoded from HTML entities like &lt;script&gt;Fire", () => {
    const encodedHtml = [
      '<div class="keyword-body">&lt;script&gt;Fire rule</div></div>',
      '<div class="d-flex border-top rounded">',
      '<div class="flex-grow-1 ms-2">Lesser Molten Affinity',
      '<div><span class="text-secondary">Tag:</span> Fire</div>',
      '<div><span class="text-secondary">1:</span> &lt;script&gt;Fire Damage</div>',
      "</div></div>",
    ].join("");

    const parsed = parsePoe2DbAffinityPage(encodedHtml);
    assert.equal(parsed.ruleText.includes("<"), false);
    assert.equal(parsed.ruleText.includes(">"), false);
    assert.equal(parsed.ruleText.toLowerCase().includes("<script>"), false);
    assert.equal(parsed.ruleText.includes("Fire rule"), true);
    assert.equal(parsed.cards.length, 1);
    const eff = parsed.cards[0]?.thresholds[0]?.effect ?? "";
    assert.equal(eff.includes("<"), false);
    assert.equal(eff.includes(">"), false);
    assert.equal(eff.toLowerCase().includes("<script>"), false);
    assert.equal(eff.includes("Fire Damage"), true);
  });
});
