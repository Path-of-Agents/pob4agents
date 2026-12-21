// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  makeAffinityKey,
  type PipelineAffinityCatalog,
  parsePoe2DbAffinityPage,
} from "../src/assets/affinity_catalog.js";
import {
  crossCheckAffinityCatalogWithLua,
  parseAffinitiesLua,
  reconcileAffinityCatalogWithLua,
} from "../src/assets/affinity_lua.js";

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

  it("parses Data/Affinities.lua, preserves non-empty effects on blank Lua slots, and detects/reconciles text drift", () => {
    const sampleLua = `return {
  ["lesser impact affinity"] = {
    "12% increased Global Physical Damage",
    "+15% to Fire Resistance",
    "",
    ["tag"] = "physical",
  },
}`;
    const parsed = parseAffinitiesLua(sampleLua);
    const ent = parsed.get("lesser impact affinity");
    assert.ok(ent !== undefined);
    assert.equal(ent.tag, "Physical");
    assert.deepEqual(ent.effects, [
      "12% increased Global Physical Damage",
      "+15% to Fire Resistance",
      "",
    ]);

    const catalog: PipelineAffinityCatalog = {
      version: "1.0.0",
      source: "test",
      equippedRuleEn: "rule",
      equippedRuleCn: "规则",
      entries: [
        {
          statId: "explicit.stat_1867001943|1",
          tier: "lesser",
          key: "lesser_impact",
          nameEn: "Lesser Impact Affinity",
          nameCn: "次级冲击亲和",
          nameTw: "次級衝擊親和",
          grantTextEn: "Grants Lesser Impact Affinity",
          grantTextCn: "获得 次级冲击亲和",
          grantTextTw: "賦予次級衝擊親和",
          requiredTags: ["Physical"],
          thresholds: [
            {
              minItems: 1,
              effectEn: "12% increased Physical Damage",
              effectCn: "物理伤害提高 12%",
            },
            { minItems: 2, effectEn: "+15% to Fire Resistance", effectCn: "火焰抗性 +15%" },
            { minItems: 3, effectEn: "Preserved non-empty effect", effectCn: "保留效果" },
          ],
          conflictFlags: [],
        },
      ],
    };

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-aff-lua-"));
    try {
      const luaPath = path.join(tmp, "Affinities.lua");
      fs.writeFileSync(luaPath, sampleLua, "utf8");
      const before = crossCheckAffinityCatalogWithLua(catalog, luaPath);
      assert.equal(before.ok, false);
      assert.equal(before.blankLuaSlotCount, 1);
      assert.equal(before.drifts.length, 1);
      assert.equal(before.drifts[0]?.kind, "effect_text_mismatch");

      const rec = reconcileAffinityCatalogWithLua(catalog, sampleLua);
      assert.equal(rec.updatedEffectsCount, 1);
      assert.equal(rec.skippedBlankLuaCount, 1);
      assert.equal(
        rec.catalog.entries[0]?.thresholds[0]?.effectEn,
        "12% increased Global Physical Damage",
      );
      assert.equal(rec.catalog.entries[0]?.thresholds[2]?.effectEn, "Preserved non-empty effect");

      const after = crossCheckAffinityCatalogWithLua(rec.catalog, luaPath);
      assert.equal(after.ok, true);
      assert.equal(after.blankLuaSlotCount, 1);
      assert.equal(after.drifts.length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
