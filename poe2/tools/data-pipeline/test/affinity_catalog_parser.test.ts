// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "@pob4agents/core";
import {
  AFFINITY_CATALOG_FILE,
  makeAffinityKey,
  type PipelineAffinityCatalog,
  PipelineAffinityCatalogSchema,
  parsePoe2DbAffinityPage,
} from "../src/assets/affinity_catalog.js";
import {
  crossCheckAffinityCatalogWithLua,
  parseAffinitiesLua,
  reconcileAffinityCatalogWithLua,
} from "../src/assets/affinity_lua.js";
import { resolveDefaultSsotDataDir } from "../src/assets/emit_ssot.js";
import { readGzJsonFile } from "../src/assets/ssot_staging.js";
import { parseWithSchema } from "../src/schemas.js";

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

  it("enforces sync-affinity-catalog CLI contract for explicit missing path, offline skip, and JSON top-level ok on Lua drift", () => {
    const cliPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "sync_affinity_catalog.js",
    );
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.POB2_ENGINE_DIR;
    delete cleanEnv.POB2_ROOT;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-aff-cli-"));
    try {
      // 1a. Explicit missing file exits 1 with ok=false in JSON.
      const missingPath = path.join(tmp, "does_not_exist.lua");
      const missingRun = spawnSync(
        process.execPath,
        [cliPath, "--check", "--affinities-lua", missingPath, "--json"],
        { env: cleanEnv, encoding: "utf8" },
      );
      assert.equal(missingRun.status, 1);
      const missingJson: unknown = JSON.parse(missingRun.stdout);
      assert.ok(isRecord(missingJson));
      assert.equal(missingJson.ok, false);

      // 1b. Explicit directory path also exits 1 (not a file).
      const dirRun = spawnSync(
        process.execPath,
        [cliPath, "--check", "--affinities-lua", tmp, "--json"],
        { env: cleanEnv, encoding: "utf8" },
      );
      assert.equal(dirRun.status, 1);
      const dirJson: unknown = JSON.parse(dirRun.stdout);
      assert.ok(isRecord(dirJson));
      assert.equal(dirJson.ok, false);

      // 2. Omitted --affinities-lua with no engine env skips Lua check cleanly and exits 0.
      const offlineRun = spawnSync(process.execPath, [cliPath, "--check", "--json"], {
        env: cleanEnv,
        encoding: "utf8",
      });
      assert.equal(offlineRun.status, 0, offlineRun.stderr || offlineRun.stdout);
      const offlineJson: unknown = JSON.parse(offlineRun.stdout);
      assert.ok(isRecord(offlineJson));
      assert.equal(offlineJson.ok, true);
      assert.equal(offlineJson.luaCheck, undefined);

      // 3. Offline check passes, but a single threshold drift in Affinities.lua forces top-level ok=false, luaCheck.ok=false, and exit 1.
      const dataDir = resolveDefaultSsotDataDir();
      const shipped = parseWithSchema(
        PipelineAffinityCatalogSchema,
        readGzJsonFile(path.join(dataDir, AFFINITY_CATALOG_FILE), AFFINITY_CATALOG_FILE),
        AFFINITY_CATALOG_FILE,
      );
      const luaLines = ["return {"];
      shipped.entries.forEach((entry, idx) => {
        const tag = entry.requiredTags[0]?.toLowerCase().replace(/\s+/g, "_") ?? "fire";
        const effs = entry.thresholds.map((t, tIdx) =>
          idx === 0 && tIdx === 0 ? `${t.effectEn} (drifted)` : t.effectEn,
        );
        const effStr = effs.map((e) => JSON.stringify(e)).join(", ");
        luaLines.push(
          `  [${JSON.stringify(entry.nameEn.toLowerCase())}] = { ${effStr}, ["tag"] = ${JSON.stringify(tag)} },`,
        );
      });
      luaLines.push("}");
      const driftedLuaPath = path.join(tmp, "DriftedAffinities.lua");
      fs.writeFileSync(driftedLuaPath, luaLines.join("\n"), "utf8");

      const driftRun = spawnSync(
        process.execPath,
        [cliPath, "--check", "--affinities-lua", driftedLuaPath, "--json"],
        { env: cleanEnv, encoding: "utf8" },
      );
      assert.equal(driftRun.status, 1);
      const driftJson: unknown = JSON.parse(driftRun.stdout);
      assert.ok(isRecord(driftJson));
      assert.equal(driftJson.ok, false);
      assert.ok(isRecord(driftJson.luaCheck));
      assert.equal(driftJson.luaCheck.ok, false);
      assert.ok(Array.isArray(driftJson.luaCheck.drifts) && driftJson.luaCheck.drifts.length === 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
