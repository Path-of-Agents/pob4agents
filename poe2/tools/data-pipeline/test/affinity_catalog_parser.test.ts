// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { isRecord } from "@pob4agents/core";
import {
  AFFINITY_CATALOG_FILE,
  buildAffinityCatalogFromSources,
  makeAffinityKey,
  type PipelineAffinityCatalog,
  PipelineAffinityCatalogSchema,
  parsePoe2DbAffinityPage,
  verifyAffinityCatalogOffline,
} from "../src/assets/affinity_catalog.js";
import {
  crossCheckAffinityCatalogWithLua,
  parseAffinitiesLua,
  reconcileAffinityCatalogWithLua,
} from "../src/assets/affinity_lua.js";
import { resolveDefaultSsotDataDir } from "../src/assets/emit_ssot.js";
import { readGzJsonFile } from "../src/assets/ssot_staging.js";
import { resolveDefaultTrade2MetaDir } from "../src/assets/trade2_meta_dirs.js";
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

  it("keeps all 97 shipped affinity entries aligned across nameCn, grantTextCn, and wegame_cn_stat_patch", () => {
    const dataDir = resolveDefaultSsotDataDir();
    const trade2MetaDir = resolveDefaultTrade2MetaDir();
    const offline = verifyAffinityCatalogOffline(dataDir, trade2MetaDir);
    assert.equal(offline.ok, true, offline.violations.join("; "));
    assert.equal(offline.entryCount, 97);
    assert.equal(offline.intlMatchedCount, 97);
    assert.equal(offline.cnMatchedCount, 97);

    const shipped = parseWithSchema(
      PipelineAffinityCatalogSchema,
      readGzJsonFile(path.join(dataDir, AFFINITY_CATALOG_FILE), AFFINITY_CATALOG_FILE),
      AFFINITY_CATALOG_FILE,
    );
    const statPatchRaw = readGzJsonFile(
      path.join(dataDir, "wegame_cn_stat_patch.json.gz"),
      "wegame_cn_stat_patch.json.gz",
    );
    assert.ok(isRecord(statPatchRaw) && isRecord(statPatchRaw.templates));
    const templates = statPatchRaw.templates;

    for (const entry of shipped.entries) {
      assert.match(entry.nameCn, /[\u4e00-\u9fff]/, `${entry.statId} nameCn must contain CJK`);
      assert.equal(
        entry.grantTextCn,
        `获得 ${entry.nameCn}`,
        `${entry.statId} grantTextCn must match canonical Chinese nameCn`,
      );
      assert.equal(
        templates[entry.grantTextCn],
        entry.grantTextEn,
        `${entry.statId} grantTextCn '${entry.grantTextCn}' must map to '${entry.grantTextEn}' in wegame_cn_stat_patch`,
      );
    }
  });

  it("rebuilds identical Chinese nameCn and grantTextCn from both Chinese and legacy mixed Trade2 CN stats", () => {
    const intlStatsDoc = {
      result: [
        {
          id: "explicit",
          entries: [
            {
              id: "explicit.stat_1867001943|1",
              text: "Grants Lesser Molten Affinity",
              type: "explicit",
            },
          ],
        },
      ],
    };
    const twStatsDoc = {
      result: [
        {
          id: "explicit",
          entries: [
            {
              id: "explicit.stat_1867001943|1",
              text: "賦予低階熔火親和",
              type: "explicit",
            },
          ],
        },
      ],
    };
    const poe2dbUsHtml = [
      '<div class="keyword-body">Rule EN</div></div>',
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">Lesser Molten Affinity',
      '<div><span class="text-secondary">Tag:</span> Fire</div>',
      '<div><span class="text-secondary">1:</span> +15% to Fire Resistance</div>',
      '<div><span class="text-secondary">2:</span> 25% reduced Ignite Duration on you</div>',
      '<div><span class="text-secondary">3:</span> +1% to Maximum Fire Resistance</div>',
      "</div></div>",
    ].join("");
    const poe2dbCnHtml = [
      '<div class="keyword-body">规则 CN</div></div>',
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低阶熔火亲和',
      '<div><span class="text-secondary">Tag:</span> 火焰</div>',
      '<div><span class="text-secondary">1:</span> +15% 火焰抗性</div>',
      '<div><span class="text-secondary">2:</span> 你身上的点燃持续时间缩短 25%</div>',
      '<div><span class="text-secondary">3:</span> +1% 最大火焰抗性</div>',
      "</div></div>",
    ].join("");
    const poe2dbTwHtml = [
      '<div class="keyword-body">規則 TW</div></div>',
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低階熔火親和',
      '<div><span class="text-secondary">Tag:</span> 火焰</div>',
      '<div><span class="text-secondary">1:</span> +15% 火焰抗性</div>',
      '<div><span class="text-secondary">2:</span> 你身上的點燃持續時間縮短 25%</div>',
      '<div><span class="text-secondary">3:</span> +1% 最大火焰抗性</div>',
      "</div></div>",
    ].join("");

    const cnOfficial = buildAffinityCatalogFromSources({
      patch: "1.0.0",
      intlStatsDoc,
      cnStatsDoc: {
        result: [
          {
            id: "explicit",
            entries: [
              {
                id: "explicit.stat_1867001943|1",
                text: "获得 低阶熔火亲和",
                type: "explicit",
              },
            ],
          },
        ],
      },
      twStatsDoc,
      poe2dbUsHtml,
      poe2dbCnHtml,
      poe2dbTwHtml,
    });
    const cnLegacyMixed = buildAffinityCatalogFromSources({
      patch: "1.0.0",
      intlStatsDoc,
      cnStatsDoc: {
        result: [
          {
            id: "explicit",
            entries: [
              {
                id: "explicit.stat_1867001943|1",
                text: "获得 Lesser Molten Affinity",
                type: "explicit",
              },
            ],
          },
        ],
      },
      twStatsDoc,
      poe2dbUsHtml,
      poe2dbCnHtml,
      poe2dbTwHtml,
    });

    assert.equal(cnOfficial.catalog.entries[0]?.nameCn, "低阶熔火亲和");
    assert.equal(cnOfficial.catalog.entries[0]?.grantTextCn, "获得 低阶熔火亲和");
    assert.equal(cnLegacyMixed.catalog.entries[0]?.nameCn, "低阶熔火亲和");
    assert.equal(cnLegacyMixed.catalog.entries[0]?.grantTextCn, "获得 低阶熔火亲和");
    assert.deepEqual(cnLegacyMixed.catalog.entries[0], cnOfficial.catalog.entries[0]);
  });

  it("pairs reversed same-tier CN poe2db cards via wegame_cn_stat_patch.templates and refuses unverifiable positional fallback", () => {
    const intlStatsDoc = {
      result: [
        {
          id: "explicit",
          entries: [
            {
              id: "explicit.stat_1867001943|1",
              text: "Grants Lesser Molten Affinity",
              type: "explicit",
            },
            {
              id: "explicit.stat_1867001943|2",
              text: "Grants Lesser Glacial Affinity",
              type: "explicit",
            },
          ],
        },
      ],
    };
    const cnLegacyMixedStatsDoc = {
      result: [
        {
          id: "explicit",
          entries: [
            {
              id: "explicit.stat_1867001943|1",
              text: "获得 Lesser Molten Affinity",
              type: "explicit",
            },
            {
              id: "explicit.stat_1867001943|2",
              text: "获得 Lesser Glacial Affinity",
              type: "explicit",
            },
          ],
        },
      ],
    };
    const twStatsDoc = {
      result: [
        {
          id: "explicit",
          entries: [
            {
              id: "explicit.stat_1867001943|1",
              text: "賦予低階熔火親和",
              type: "explicit",
            },
            {
              id: "explicit.stat_1867001943|2",
              text: "賦予低階冰川親和",
              type: "explicit",
            },
          ],
        },
      ],
    };
    const poe2dbUsHtml = [
      '<div class="keyword-body">Rule EN</div></div>',
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">Lesser Molten Affinity',
      '<div><span class="text-secondary">Tag:</span> Fire</div>',
      '<div><span class="text-secondary">1:</span> +15% to Fire Resistance</div>',
      '<div><span class="text-secondary">2:</span> 25% reduced Ignite Duration on you</div>',
      '<div><span class="text-secondary">3:</span> +1% to Maximum Fire Resistance</div>',
      "</div></div>",
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">Lesser Glacial Affinity',
      '<div><span class="text-secondary">Tag:</span> Cold</div>',
      '<div><span class="text-secondary">1:</span> +15% to Cold Resistance</div>',
      '<div><span class="text-secondary">2:</span> 25% reduced Freeze Duration on you</div>',
      '<div><span class="text-secondary">3:</span> +1% to Maximum Cold Resistance</div>',
      "</div></div>",
    ].join("");
    const poe2dbCnReversedHtml = [
      '<div class="keyword-body">规则 CN</div></div>',
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低阶冰川亲和',
      '<div><span class="text-secondary">Tag:</span> 冰霜</div>',
      '<div><span class="text-secondary">1:</span> +15% 冰霜抗性</div>',
      '<div><span class="text-secondary">2:</span> 你身上的冰冻持续时间缩短 25%</div>',
      '<div><span class="text-secondary">3:</span> +1% 最大冰霜抗性</div>',
      "</div></div>",
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低阶熔火亲和',
      '<div><span class="text-secondary">Tag:</span> 火焰</div>',
      '<div><span class="text-secondary">1:</span> +15% 火焰抗性</div>',
      '<div><span class="text-secondary">2:</span> 你身上的点燃持续时间缩短 25%</div>',
      '<div><span class="text-secondary">3:</span> +1% 最大火焰抗性</div>',
      "</div></div>",
    ].join("");
    const poe2dbTwReversedHtml = [
      '<div class="keyword-body">規則 TW</div></div>',
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低階冰川親和',
      '<div><span class="text-secondary">Tag:</span> 冰霜</div>',
      '<div><span class="text-secondary">1:</span> +15% 冰霜抗性</div>',
      '<div><span class="text-secondary">2:</span> 你身上的冰凍持續時間縮短 25%</div>',
      '<div><span class="text-secondary">3:</span> +1% 最大冰霜抗性</div>',
      "</div></div>",
      '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低階熔火親和',
      '<div><span class="text-secondary">Tag:</span> 火焰</div>',
      '<div><span class="text-secondary">1:</span> +15% 火焰抗性</div>',
      '<div><span class="text-secondary">2:</span> 你身上的點燃持續時間縮短 25%</div>',
      '<div><span class="text-secondary">3:</span> +1% 最大火焰抗性</div>',
      "</div></div>",
    ].join("");

    const verified = buildAffinityCatalogFromSources({
      patch: "1.0.0",
      intlStatsDoc,
      cnStatsDoc: cnLegacyMixedStatsDoc,
      twStatsDoc,
      poe2dbUsHtml,
      poe2dbCnHtml: poe2dbCnReversedHtml,
      poe2dbTwHtml: poe2dbTwReversedHtml,
      cnStatPatchTemplates: {
        "获得 低阶熔火亲和": "Grants Lesser Molten Affinity",
        "获得 Lesser Molten Affinity": "Grants Lesser Molten Affinity",
        "获得 低阶冰川亲和": "Grants Lesser Glacial Affinity",
        "获得 Lesser Glacial Affinity": "Grants Lesser Glacial Affinity",
      },
    });
    const molten = verified.catalog.entries.find((e) => e.statId === "explicit.stat_1867001943|1");
    const glacial = verified.catalog.entries.find((e) => e.statId === "explicit.stat_1867001943|2");
    assert.ok(molten !== undefined && glacial !== undefined);
    assert.equal(molten.nameCn, "低阶熔火亲和");
    assert.equal(molten.grantTextCn, "获得 低阶熔火亲和");
    assert.equal(molten.thresholds[0]?.effectCn, "+15% 火焰抗性");
    assert.equal(glacial.nameCn, "低阶冰川亲和");
    assert.equal(glacial.grantTextCn, "获得 低阶冰川亲和");
    assert.equal(glacial.thresholds[0]?.effectCn, "+15% 冰霜抗性");

    assert.throws(
      () =>
        buildAffinityCatalogFromSources({
          patch: "1.0.0",
          intlStatsDoc,
          cnStatsDoc: cnLegacyMixedStatsDoc,
          twStatsDoc,
          poe2dbUsHtml,
          poe2dbCnHtml: poe2dbCnReversedHtml,
          poe2dbTwHtml: poe2dbTwReversedHtml,
          cnStatPatchTemplates: {},
        }),
      /refusing positional pairing/i,
    );
  });

  it("passes --assets-dir through sync-affinity-catalog CLI when pairing reversed same-tier CN cards with custom templates", () => {
    const cliPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "sync_affinity_catalog.js",
    );
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-aff-cli-assets-dir-"));
    try {
      const srcDir = path.join(tmp, "src");
      const assetsDataDir = path.join(tmp, "assets-data");
      const metaDir = path.join(tmp, "meta");
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(assetsDataDir, { recursive: true });
      fs.mkdirSync(metaDir, { recursive: true });

      const intlStatsDoc = {
        result: [
          {
            id: "explicit",
            entries: [
              {
                id: "explicit.stat_1867001943|1",
                text: "Grants Lesser Cinder Affinity",
                type: "explicit",
              },
              {
                id: "explicit.stat_1867001943|2",
                text: "Grants Lesser Rime Affinity",
                type: "explicit",
              },
            ],
          },
        ],
      };
      const cnLegacyMixedStatsDoc = {
        result: [
          {
            id: "explicit",
            entries: [
              {
                id: "explicit.stat_1867001943|1",
                text: "获得 Lesser Cinder Affinity",
                type: "explicit",
              },
              {
                id: "explicit.stat_1867001943|2",
                text: "获得 Lesser Rime Affinity",
                type: "explicit",
              },
            ],
          },
        ],
      };
      const twStatsDoc = {
        result: [
          {
            id: "explicit",
            entries: [
              {
                id: "explicit.stat_1867001943|1",
                text: "賦予低階餘燼親和",
                type: "explicit",
              },
              {
                id: "explicit.stat_1867001943|2",
                text: "賦予低階霜結親和",
                type: "explicit",
              },
            ],
          },
        ],
      };
      const poe2dbUsHtml = [
        '<div class="keyword-body">Rule EN</div></div>',
        '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">Lesser Cinder Affinity',
        '<div><span class="text-secondary">Tag:</span> Fire</div>',
        '<div><span class="text-secondary">1:</span> +15% to Fire Resistance</div>',
        '<div><span class="text-secondary">2:</span> 25% reduced Ignite Duration on you</div>',
        '<div><span class="text-secondary">3:</span> +1% to Maximum Fire Resistance</div>',
        "</div></div>",
        '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">Lesser Rime Affinity',
        '<div><span class="text-secondary">Tag:</span> Cold</div>',
        '<div><span class="text-secondary">1:</span> +15% to Cold Resistance</div>',
        '<div><span class="text-secondary">2:</span> 25% reduced Freeze Duration on you</div>',
        '<div><span class="text-secondary">3:</span> +1% to Maximum Cold Resistance</div>',
        "</div></div>",
      ].join("");
      const poe2dbCnReversedHtml = [
        '<div class="keyword-body">规则 CN</div></div>',
        '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低阶霜结亲和',
        '<div><span class="text-secondary">Tag:</span> 冰霜</div>',
        '<div><span class="text-secondary">1:</span> +15% 冰霜抗性</div>',
        '<div><span class="text-secondary">2:</span> 你身上的冰冻持续时间缩短 25%</div>',
        '<div><span class="text-secondary">3:</span> +1% 最大冰霜抗性</div>',
        "</div></div>",
        '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低阶余烬亲和',
        '<div><span class="text-secondary">Tag:</span> 火焰</div>',
        '<div><span class="text-secondary">1:</span> +15% 火焰抗性</div>',
        '<div><span class="text-secondary">2:</span> 你身上的点燃持续时间缩短 25%</div>',
        '<div><span class="text-secondary">3:</span> +1% 最大火焰抗性</div>',
        "</div></div>",
      ].join("");
      const poe2dbTwReversedHtml = [
        '<div class="keyword-body">規則 TW</div></div>',
        '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低階霜結親和',
        '<div><span class="text-secondary">Tag:</span> 冰霜</div>',
        '<div><span class="text-secondary">1:</span> +15% 冰霜抗性</div>',
        '<div><span class="text-secondary">2:</span> 你身上的冰凍持續時間縮短 25%</div>',
        '<div><span class="text-secondary">3:</span> +1% 最大冰霜抗性</div>',
        "</div></div>",
        '<div class="d-flex border-top rounded"><div class="flex-grow-1 ms-2">低階餘燼親和',
        '<div><span class="text-secondary">Tag:</span> 火焰</div>',
        '<div><span class="text-secondary">1:</span> +15% 火焰抗性</div>',
        '<div><span class="text-secondary">2:</span> 你身上的點燃持續時間縮短 25%</div>',
        '<div><span class="text-secondary">3:</span> +1% 最大火焰抗性</div>',
        "</div></div>",
      ].join("");

      for (const dir of [srcDir, metaDir]) {
        fs.writeFileSync(path.join(dir, "intl_stats.json"), JSON.stringify(intlStatsDoc), "utf8");
        fs.writeFileSync(
          path.join(dir, "cn_stats.json"),
          JSON.stringify(cnLegacyMixedStatsDoc),
          "utf8",
        );
        fs.writeFileSync(path.join(dir, "tw_stats.json"), JSON.stringify(twStatsDoc), "utf8");
      }
      fs.writeFileSync(path.join(srcDir, "poe2db_us_psd.html"), poe2dbUsHtml, "utf8");
      fs.writeFileSync(path.join(srcDir, "poe2db_cn_psd.html"), poe2dbCnReversedHtml, "utf8");
      fs.writeFileSync(path.join(srcDir, "poe2db_tw_psd.html"), poe2dbTwReversedHtml, "utf8");
      fs.writeFileSync(
        path.join(assetsDataDir, "wegame_cn_stat_patch.json.gz"),
        zlib.gzipSync(
          Buffer.from(
            JSON.stringify({
              templates: {
                "获得 低阶余烬亲和": "Grants Lesser Cinder Affinity",
                "获得 低阶霜结亲和": "Grants Lesser Rime Affinity",
              },
            }),
            "utf8",
          ),
        ),
      );

      const run = spawnSync(
        process.execPath,
        [
          cliPath,
          "--from-dir",
          srcDir,
          "--assets-dir",
          assetsDataDir,
          "--meta-dir",
          metaDir,
          "--write",
          "--json",
        ],
        { encoding: "utf8" },
      );
      assert.equal(run.status, 0, run.stderr || run.stdout);
      const written = parseWithSchema(
        PipelineAffinityCatalogSchema,
        readGzJsonFile(path.join(assetsDataDir, AFFINITY_CATALOG_FILE), AFFINITY_CATALOG_FILE),
        AFFINITY_CATALOG_FILE,
      );
      const cinder = written.entries.find((e) => e.statId === "explicit.stat_1867001943|1");
      const rime = written.entries.find((e) => e.statId === "explicit.stat_1867001943|2");
      assert.ok(cinder !== undefined && rime !== undefined);
      assert.equal(cinder.nameCn, "低阶余烬亲和");
      assert.equal(cinder.grantTextCn, "获得 低阶余烬亲和");
      assert.equal(cinder.thresholds[0]?.effectCn, "+15% 火焰抗性");
      assert.equal(rime.nameCn, "低阶霜结亲和");
      assert.equal(rime.grantTextCn, "获得 低阶霜结亲和");
      assert.equal(rime.thresholds[0]?.effectCn, "+15% 冰霜抗性");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
