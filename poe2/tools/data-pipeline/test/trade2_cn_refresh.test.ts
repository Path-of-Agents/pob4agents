// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  applyCnTrade2L10nRefresh,
  fetchJson,
  fetchLiveCnDualSourceSnapshots,
  loadRawDualSourceTrade2Dir,
  MAX_REPORT_SINGLETON_ALIGNED_PAIRS,
  runRefreshCnTrade2Cli,
  runRegeneratePipeline,
} from "../src/index.js";

function seedBaselineAssets(dataDir: string, assetsDir: string): void {
  const writeGz = (name: string, obj: unknown): void => {
    fs.writeFileSync(path.join(dataDir, name), zlib.gzipSync(Buffer.from(JSON.stringify(obj))));
  };
  writeGz("poe2_craft_l10n.json.gz", {
    version: "1.0.0",
    source: "test",
    base_to_slug: {
      "Ornate Wombgift": "Ornate_Wombgift",
      "Alloy Crossbow": "Alloy_Crossbow",
      "Gold Circlet": "Gold_Circlet",
      "Pronged Spear": "Pronged_Spear",
    },
    zh_to_base: {
      合金十字弓: "Alloy Crossbow",
      合金战弩: "Alloy Crossbow",
      烁金头冠: "Gold Circlet",
      叉尖战矛: "Pronged Spear",
    },
    zh_stat_templates: {},
  });
  writeGz("rune_instill_catalog.json.gz", {
    version: "1.0.0",
    source: "test",
    runes: [
      {
        name: "Ancient Rune of Blades",
        zh_cn: "",
        zh_tw: "",
        kind: "Rune",
        is_socket_bound: false,
        req_level: 1,
        slots: {},
      },
    ],
    emotions: [],
    excluded_jewel_emotions: [],
    instills: [
      {
        node_id: 28963,
        name: "Chakra of Rhythm",
        zh_cn: "",
        recipe: ["A", "B", "C"],
        stats: [],
      },
    ],
    gold_respec_prices: [],
    spirit_supports: [],
  });
  writeGz("wegame_runes_gems.json.gz", {
    version: "1.0.0",
    source: "test",
    bases: ["Alloy Crossbow", "Ornate Wombgift"],
    runes: [["Ancient Rune of Blades", "", ""]],
    gems: [],
  });
  writeGz("wegame_cn_stat_patch.json.gz", {
    schema_version: 1,
    patch: "1.0.0",
    source: "test",
    max_placeholders: 1,
    stat_count: 1,
    multiline_count: 0,
    rejected_multi_hash_count: 0,
    templates: { "旧版词缀提高 #%": "#% increased Legacy Stat" },
    zh_to_unique: { 阿兹里的蔑视: "Atziri's Contempt" },
  });
  fs.writeFileSync(
    path.join(assetsDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      game: "poe2",
      counts: { lua: 0, data: 0, total: 0 },
      files: [],
    }),
    "utf8",
  );
}

function buildDualSourceFixtures(): ReadonlyMap<string, unknown> {
  return new Map<string, unknown>([
    ["intl_leagues", { result: [{ id: "Conquerors of Wraeclast", realm: "poe2" }] }],
    [
      "cn_leagues",
      {
        result: [
          { id: "瓦尔克拉斯征服者", realm: "poe2" },
          { id: "永久", realm: "poe2" },
        ],
      },
    ],
    [
      "intl_static",
      {
        result: [
          {
            id: "Forgemarks",
            entries: [
              { id: "crimson-iron", text: "Crimson Iron" },
              { id: "verisium", text: "Verisium" },
              { id: "ornate-wombgift", text: "Ornate Wombgift" },
              { id: "ancient-rune-of-blades", text: "Ancient Rune of Blades" },
            ],
          },
        ],
      },
    ],
    [
      "cn_static",
      {
        result: [
          {
            id: "Forgemarks",
            entries: [
              { id: "crimson-iron", text: "赤红之铁" },
              { id: "verisium", text: "维金" },
              { id: "ornate-wombgift", text: "华丽孕育赠礼" },
              { id: "ancient-rune-of-blades", text: "利刃之远古符文" },
            ],
          },
        ],
      },
    ],
    [
      "intl_items",
      {
        result: [
          { id: "wombgift", label: "Wombgifts", entries: [{ type: "Ornate Wombgift" }] },
          {
            id: "armour",
            label: "Armour",
            entries: [
              { type: "Gold Circlet" },
              { type: "Gold Circlet", name: "Atziri's Disdain", flags: { unique: true } },
            ],
          },
          {
            id: "weapon",
            label: "Weapons",
            entries: [
              { type: "Alloy Crossbow" },
              { type: "Alloy Crossbow", name: "Test Singleton Unique", flags: { unique: true } },
              { type: "Pronged Spear" },
              { type: "Pronged Spear", name: "Atziri's Contempt", flags: { unique: true } },
            ],
          },
        ],
      },
    ],
    [
      "cn_items",
      {
        result: [
          { id: "wombgift", label: "孕育赠礼", entries: [{ type: "华丽孕育赠礼" }] },
          {
            id: "armour",
            label: "护甲",
            entries: [
              { type: "烁金头冠" },
              { type: "烁金头冠", name: "阿兹里的蔑视", flags: { unique: true } },
            ],
          },
          {
            id: "weapon",
            label: "武器",
            entries: [
              { type: "合金战弩" },
              { type: "合金战弩", name: "测试唯一暗金", flags: { unique: true } },
              { type: "叉尖战矛" },
              { type: "叉尖战矛", name: "阿兹里的蔑视", flags: { unique: true } },
            ],
          },
        ],
      },
    ],
    [
      "intl_stats",
      {
        result: [
          {
            id: "explicit",
            label: "Explicit",
            entries: [
              {
                id: "explicit.stat_774059442",
                text: "# to maximum Runic Ward",
                type: "explicit",
              },
              {
                id: "explicit.stat_2954116742|28963",
                text: "Allocates Chakra of Rhythm",
                type: "explicit",
              },
            ],
          },
        ],
      },
    ],
    [
      "cn_stats",
      {
        result: [
          {
            id: "explicit",
            label: "词缀",
            entries: [
              { id: "explicit.stat_774059442", text: "# 符文结界上限", type: "explicit" },
              { id: "explicit.stat_2954116742|28963", text: "配置 韵律脉轮", type: "explicit" },
            ],
          },
        ],
      },
    ],
  ]);
}

function seedCnRefreshSandbox(tmpRoot: string): {
  readonly dataDir: string;
  readonly rawDir: string;
  readonly fixtures: ReadonlyMap<string, unknown>;
} {
  const assetsDir = path.join(tmpRoot, "assets");
  const dataDir = path.join(assetsDir, "data");
  const rawDir = path.join(tmpRoot, "raw");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(rawDir, { recursive: true });
  seedBaselineAssets(dataDir, assetsDir);
  return { dataDir, rawDir, fixtures: buildDualSourceFixtures() };
}

describe("CN Trade2 1.0 dual-source refresh pipeline", () => {
  it("runs deterministic offline CN 1.0 dual-source refresh with byte-for-byte idempotency and mock live fetch", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cn-refresh-test-"));
    try {
      const { dataDir, rawDir, fixtures } = seedCnRefreshSandbox(tmpRoot);

      const fetchedDocs = await fetchLiveCnDualSourceSnapshots({
        saveRawDir: rawDir,
        fetcher: async (url) => {
          const realm = url.includes("qq.com") ? "cn" : "intl";
          const ep = url.split("/").pop() ?? "";
          return {
            ok: true,
            status: 200,
            bytes: 10,
            data: fixtures.get(`${realm}_${ep}`),
            error: null,
          };
        },
      });
      assert.deepEqual(
        fetchedDocs.cnLeagues.result.map((l) => l.id),
        ["瓦尔克拉斯征服者", "永久"],
      );

      const loadedDocs = loadRawDualSourceTrade2Dir(rawDir);
      const rep1 = applyCnTrade2L10nRefresh({
        docs: loadedDocs,
        assetsDataDir: dataDir,
        write: true,
      });
      assert.equal(rep1.static.alignedCount, 4);
      assert.equal(rep1.static.prunedCatalogCount, 1);
      assert.equal(rep1.stats.addedTemplatesVsBaseline, 1);
      assert.equal(rep1.stats.preservedLegacyTemplates, 1);
      assert.equal(rep1.instills.addedVsBaseline, 1);
      assert.equal(rep1.runes.addedVsBaseline, 1);
      assert.equal(rep1.budgetBytes, 2_097_152);
      assert.deepEqual(rep1.items.singletonAlignedPairs, [
        { en: "Test Singleton Unique", cn: "测试唯一暗金", base: "Alloy Crossbow" },
      ]);
      assert.equal(rep1.items.singletonAlignedPairsTruncated, false);

      const bytesAfter1 = fs.readFileSync(path.join(dataDir, "wegame_cn_stat_patch.json.gz"));
      const exitCode = await runRefreshCnTrade2Cli([
        "--from-dir",
        rawDir,
        "--assets-dir",
        dataDir,
        "--no-meta",
        "--write",
        "--json",
      ]);
      assert.equal(exitCode, 0);
      const bytesAfter2 = fs.readFileSync(path.join(dataDir, "wegame_cn_stat_patch.json.gz"));
      assert.equal(Buffer.compare(bytesAfter1, bytesAfter2), 0);

      const parsedPatch: unknown = JSON.parse(zlib.gunzipSync(bytesAfter2).toString("utf8"));
      assert.ok(typeof parsedPatch === "object" && parsedPatch !== null);
      assert.equal(
        Reflect.get(Reflect.get(parsedPatch, "static_en_to_cn"), "Crimson Iron"),
        "赤红之铁",
      );
      assert.equal(Reflect.get(Reflect.get(parsedPatch, "static_en_to_cn"), "Verisium"), "维金");
      // Rune already stored in rune_instill_catalog + wegame_runes_gems is pruned from static_en_to_cn
      assert.equal(
        Reflect.get(Reflect.get(parsedPatch, "static_en_to_cn"), "Ancient Rune of Blades"),
        undefined,
      );
      assert.equal(
        Reflect.get(Reflect.get(parsedPatch, "base_en_to_cn"), "Alloy Crossbow"),
        "合金战弩",
      );
      assert.equal(
        Reflect.get(Reflect.get(parsedPatch, "templates"), "# 符文结界上限"),
        "# to maximum Runic Ward",
      );
      assert.equal(
        Reflect.get(Reflect.get(parsedPatch, "zh_to_unique"), "测试唯一暗金"),
        "Test Singleton Unique",
      );
      // Colliding CN unique name shared by Atziri's Contempt + Atziri's Disdain must not clobber curated baseline
      assert.equal(
        Reflect.get(Reflect.get(parsedPatch, "zh_to_unique"), "阿兹里的蔑视"),
        "Atziri's Contempt",
      );
      // Diagnostic audit list must never be persisted to runtime assets/data/*.json.gz
      assert.equal(Reflect.get(parsedPatch, "singletonAlignedPairs"), undefined);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("fails immediately on non-retryable HTTP 4xx, retries 429/503 with backoff spy, and preserves HTTP 200 invalid JSON status", async () => {
    let calls403 = 0;
    const sleep403: number[] = [];
    await assert.rejects(
      fetchLiveCnDualSourceSnapshots({
        retries: 3,
        backoffMs: 100,
        sleep: async (ms) => {
          sleep403.push(ms);
        },
        fetcher: async () => {
          calls403 += 1;
          return { ok: false, status: 403, bytes: 0, data: null, error: "HTTP 403" };
        },
      }),
      /non-retryable HTTP 403/,
    );
    assert.equal(calls403, 1);
    assert.deepEqual(sleep403, []);

    const fixtures = buildDualSourceFixtures();
    const attemptCounts = new Map<string, number>();
    const sleepRetry: number[] = [];
    const recovered = await fetchLiveCnDualSourceSnapshots({
      retries: 2,
      backoffMs: 50,
      sleep: async (ms) => {
        sleepRetry.push(ms);
      },
      fetcher: async (url) => {
        const realm = url.includes("qq.com") ? "cn" : "intl";
        const ep = url.split("/").pop() ?? "";
        const key = `${realm}_${ep}`;
        const n = (attemptCounts.get(key) ?? 0) + 1;
        attemptCounts.set(key, n);
        if (key === "intl_leagues" && n === 1) {
          return { ok: false, status: 429, bytes: 0, data: null, error: "HTTP 429" };
        }
        if (key === "cn_stats" && n === 1) {
          return { ok: false, status: 503, bytes: 0, data: null, error: "HTTP 503" };
        }
        return { ok: true, status: 200, bytes: 10, data: fixtures.get(key), error: null };
      },
    });
    assert.equal(recovered.cnLeagues.result[0]?.id, "瓦尔克拉斯征服者");
    assert.deepEqual(sleepRetry, [50, 50]);

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><body>WAF challenge</body></html>");
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    try {
      const addr = server.address();
      assert.ok(addr !== null && typeof addr === "object");
      const res = await fetchJson(`http://127.0.0.1:${addr.port}/api/trade2/data/stats`, 5_000);
      assert.equal(res.ok, false);
      assert.equal(res.status, 200);
      assert.match(res.error ?? "", /HTTP 200 invalid JSON/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("throws BLOCK_FATAL and writes zero files when refreshed bundle exceeds TOTAL_BUNDLE_BUDGET_BYTES", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cn-budget-test-"));
    try {
      const { dataDir, rawDir, fixtures } = seedCnRefreshSandbox(tmpRoot);
      for (const [k, v] of fixtures) {
        fs.writeFileSync(path.join(rawDir, `${k}.json`), JSON.stringify(v), "utf8");
      }
      const patchPath = path.join(dataDir, "wegame_cn_stat_patch.json.gz");
      const beforeBytes = fs.readFileSync(patchPath);
      const docs = loadRawDualSourceTrade2Dir(rawDir);

      assert.throws(
        () =>
          applyCnTrade2L10nRefresh({
            docs,
            assetsDataDir: dataDir,
            write: true,
            bundleBudgetBytes: 64,
          }),
        /BLOCK_FATAL:.*exceeds 2\.00 MiB SEA budget/,
      );
      assert.equal(Buffer.compare(beforeBytes, fs.readFileSync(patchPath)), 0);

      // Default TOTAL_BUNDLE_BUDGET_BYTES (2.00 MiB) fail-closed check with zero writes on overflow
      const fillerPath = path.join(dataDir, "budget_filler.bin");
      fs.writeFileSync(fillerPath, Buffer.alloc(2_097_152, 0x41));
      try {
        assert.throws(
          () => applyCnTrade2L10nRefresh({ docs, assetsDataDir: dataDir, write: true }),
          /BLOCK_FATAL:.*exceeds 2\.00 MiB SEA budget \(2097152 B\)/,
        );
        assert.equal(Buffer.compare(beforeBytes, fs.readFileSync(patchPath)), 0);
      } finally {
        fs.unlinkSync(fillerPath);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("caps diagnostic singletonAlignedPairs in the refresh report while preserving full zh_to_unique persistence", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cn-singleton-cap-"));
    try {
      const { dataDir, rawDir, fixtures } = seedCnRefreshSandbox(tmpRoot);
      const totalPairs = MAX_REPORT_SINGLETON_ALIGNED_PAIRS + 5;
      const intlEntries: Array<{
        type: string;
        name?: string;
        flags?: { unique: true };
      }> = [];
      const cnEntries: Array<{
        type: string;
        name?: string;
        flags?: { unique: true };
      }> = [];
      const staticIntl: Array<{ id: string; text: string }> = [];
      const staticCn: Array<{ id: string; text: string }> = [];

      for (let i = 0; i < totalPairs; i += 1) {
        const tag = String(i).padStart(3, "0");
        const enBase = `Audit Base ${tag}`;
        const cnBase = `审计底材${tag}`;
        const enUnique = `Audit Unique ${tag}`;
        const cnUnique = `审计暗金${tag}`;
        staticIntl.push({ id: `audit-base-${tag}`, text: enBase });
        staticCn.push({ id: `audit-base-${tag}`, text: cnBase });
        intlEntries.push(
          { type: enBase },
          { type: enBase, name: enUnique, flags: { unique: true } },
        );
        cnEntries.push({ type: cnBase }, { type: cnBase, name: cnUnique, flags: { unique: true } });
      }

      const customFixtures = new Map<string, unknown>(fixtures);
      customFixtures.set("intl_static", { result: [{ id: "AuditBases", entries: staticIntl }] });
      customFixtures.set("cn_static", { result: [{ id: "AuditBases", entries: staticCn }] });
      customFixtures.set("intl_items", {
        result: [{ id: "weapon", label: "Weapons", entries: intlEntries }],
      });
      customFixtures.set("cn_items", {
        result: [{ id: "weapon", label: "武器", entries: cnEntries }],
      });
      for (const [k, v] of customFixtures) {
        fs.writeFileSync(path.join(rawDir, `${k}.json`), JSON.stringify(v), "utf8");
      }

      const docs = loadRawDualSourceTrade2Dir(rawDir);
      const report = applyCnTrade2L10nRefresh({ docs, assetsDataDir: dataDir, write: true });
      assert.equal(report.items.singletonUniqueAligned, totalPairs);
      assert.equal(report.items.singletonAlignedPairs.length, MAX_REPORT_SINGLETON_ALIGNED_PAIRS);
      assert.equal(report.items.singletonAlignedPairsTruncated, true);
      assert.equal(report.items.singletonAlignedPairs[0]?.en, "Audit Unique 000");

      const patchBytes = fs.readFileSync(path.join(dataDir, "wegame_cn_stat_patch.json.gz"));
      const parsedPatch: unknown = JSON.parse(zlib.gunzipSync(patchBytes).toString("utf8"));
      assert.ok(typeof parsedPatch === "object" && parsedPatch !== null);
      assert.equal(Reflect.get(parsedPatch, "singletonAlignedPairs"), undefined);
      const zhToUnique: unknown = Reflect.get(parsedPatch, "zh_to_unique");
      assert.ok(typeof zhToUnique === "object" && zhToUnique !== null);
      assert.equal(
        Reflect.get(zhToUnique, `审计暗金${String(totalPairs - 1).padStart(3, "0")}`),
        `Audit Unique ${String(totalPairs - 1).padStart(3, "0")}`,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("heals R1 poisoned instill catalog (27417/9609) through applyCnTrade2L10nRefresh with or without 27417 in cnStats and stays 0-diff on repeat", () => {
    const readInstills = (
      dataDir: string,
    ): ReadonlyArray<{
      readonly node_id: number;
      readonly name: string;
      readonly zh_cn: string;
    }> => {
      const doc: unknown = JSON.parse(
        zlib
          .gunzipSync(fs.readFileSync(path.join(dataDir, "rune_instill_catalog.json.gz")))
          .toString("utf8"),
      );
      assert.ok(typeof doc === "object" && doc !== null);
      const rawInstills: unknown = Reflect.get(doc, "instills");
      assert.ok(Array.isArray(rawInstills));
      return rawInstills;
    };

    const runCase = (
      intlEntries: readonly { readonly id: string; readonly text: string; readonly type: string }[],
      cnEntries: readonly { readonly id: string; readonly text: string; readonly type: string }[],
    ): void => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cn-r1-heal-"));
      try {
        const { dataDir, rawDir, fixtures } = seedCnRefreshSandbox(tmpRoot);
        const poisonedCatalog = {
          version: "1.0.0",
          source: "test",
          runes: [],
          emotions: [],
          excluded_jewel_emotions: [],
          instills: [
            {
              node_id: 27417,
              name: "Explosives Expert",
              zh_cn: "普洛斯彼罗契约",
              recipe: ["Isolation", "Envy", "Envy"],
              stats: ["15% increased Area of Effect"],
            },
            {
              node_id: 9609,
              name: "Prospero's Pact",
              zh_cn: "",
              recipe: ["Disgust", "Disgust", "Guilt"],
              stats: ["Traps Triggered by breaking Stealth grant 10% of Maximum Life"],
            },
          ],
          gold_respec_prices: [],
          spirit_supports: [],
        };
        fs.writeFileSync(
          path.join(dataDir, "rune_instill_catalog.json.gz"),
          zlib.gzipSync(Buffer.from(JSON.stringify(poisonedCatalog), "utf8")),
        );

        const custom = new Map<string, unknown>(fixtures);
        custom.set("intl_stats", {
          result: [{ id: "enchant", label: "Enchant", entries: intlEntries }],
        });
        custom.set("cn_stats", {
          result: [{ id: "enchant", label: "附魔", entries: cnEntries }],
        });
        for (const [k, v] of custom) {
          fs.writeFileSync(path.join(rawDir, `${k}.json`), JSON.stringify(v), "utf8");
        }
        const docs = loadRawDualSourceTrade2Dir(rawDir);

        applyCnTrade2L10nRefresh({ docs, assetsDataDir: dataDir, write: true });
        const after1 = fs.readFileSync(path.join(dataDir, "rune_instill_catalog.json.gz"));
        const inst1 = readInstills(dataDir);
        assert.equal(inst1.find((i) => i.node_id === 27417)?.zh_cn, "");
        assert.equal(inst1.find((i) => i.node_id === 9609)?.zh_cn, "普洛斯彼罗契约");
        assert.deepEqual(
          inst1.filter((i) => i.zh_cn === "普洛斯彼罗契约").map((i) => i.node_id),
          [9609],
        );

        // Repeat refresh must be byte-for-byte 0 diff
        applyCnTrade2L10nRefresh({ docs, assetsDataDir: dataDir, write: true });
        const after2 = fs.readFileSync(path.join(dataDir, "rune_instill_catalog.json.gz"));
        assert.equal(Buffer.compare(after1, after2), 0);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    };

    // Case 1: cnStats still has stale 27417
    runCase(
      [{ id: "enchant.stat_2954116742|27417", text: "Allocates Prospero's Pact", type: "enchant" }],
      [{ id: "enchant.stat_2954116742|27417", text: "配置 普洛斯彼罗契约", type: "enchant" }],
    );
    // Case 2: cnStats omits 27417 while intlStats still has 27417=Prospero's Pact
    runCase(
      [{ id: "enchant.stat_2954116742|27417", text: "Allocates Prospero's Pact", type: "enchant" }],
      [{ id: "enchant.stat_2954116742|9609", text: "配置 普洛斯彼罗契约", type: "enchant" }],
    );
    // Case 3: both intlStats & cnStats omit 27417 and only have 9609=Prospero's Pact
    runCase(
      [{ id: "enchant.stat_2954116742|9609", text: "Allocates Prospero's Pact", type: "enchant" }],
      [{ id: "enchant.stat_2954116742|9609", text: "配置 普洛斯彼罗契约", type: "enchant" }],
    );
  });

  it("blocks INTL-ahead / CN-lagging stale reuse in applyCnTrade2L10nRefresh and accepts independent CN once both realms sync", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cn-lag-sync-"));
    try {
      const { dataDir, rawDir, fixtures } = seedCnRefreshSandbox(tmpRoot);
      const cleanR2Catalog = {
        version: "1.0.0",
        source: "test",
        runes: [],
        emotions: [],
        excluded_jewel_emotions: [],
        instills: [
          {
            node_id: 27417,
            name: "Explosives Expert",
            zh_cn: "",
            recipe: ["Isolation", "Envy", "Envy"],
            stats: [],
          },
          {
            node_id: 9609,
            name: "Prospero's Pact",
            zh_cn: "普洛斯彼罗契约",
            recipe: ["Disgust", "Disgust", "Guilt"],
            stats: [],
          },
        ],
        gold_respec_prices: [],
        spirit_supports: [],
      };
      fs.writeFileSync(
        path.join(dataDir, "rune_instill_catalog.json.gz"),
        zlib.gzipSync(Buffer.from(JSON.stringify(cleanR2Catalog), "utf8")),
      );

      // Step 1: INTL already updated (27417=Explosives Expert, 9609=Prospero's Pact), CN lags (27417=普洛斯彼罗契约)
      const lagFixtures = new Map<string, unknown>(fixtures);
      lagFixtures.set("intl_stats", {
        result: [
          {
            id: "enchant",
            label: "Enchant",
            entries: [
              {
                id: "enchant.stat_2954116742|27417",
                text: "Allocates Explosives Expert",
                type: "enchant",
              },
              {
                id: "enchant.stat_2954116742|9609",
                text: "Allocates Prospero's Pact",
                type: "enchant",
              },
            ],
          },
        ],
      });
      lagFixtures.set("cn_stats", {
        result: [
          {
            id: "enchant",
            label: "附魔",
            entries: [
              { id: "enchant.stat_2954116742|27417", text: "配置 普洛斯彼罗契约", type: "enchant" },
            ],
          },
        ],
      });
      for (const [k, v] of lagFixtures) {
        fs.writeFileSync(path.join(rawDir, `${k}.json`), JSON.stringify(v), "utf8");
      }
      applyCnTrade2L10nRefresh({
        docs: loadRawDualSourceTrade2Dir(rawDir),
        assetsDataDir: dataDir,
        write: true,
      });
      const afterLag: unknown = JSON.parse(
        zlib
          .gunzipSync(fs.readFileSync(path.join(dataDir, "rune_instill_catalog.json.gz")))
          .toString("utf8"),
      );
      assert.ok(typeof afterLag === "object" && afterLag !== null);
      const lagInstills: unknown = Reflect.get(afterLag, "instills");
      assert.ok(Array.isArray(lagInstills));
      assert.equal(lagInstills.find((i) => i.node_id === 27417)?.zh_cn, "");
      assert.equal(lagInstills.find((i) => i.node_id === 9609)?.zh_cn, "普洛斯彼罗契约");

      // Step 2: Positive case — CN catches up with independent translation for 27417 Explosives Expert
      lagFixtures.set("cn_stats", {
        result: [
          {
            id: "enchant",
            label: "附魔",
            entries: [
              { id: "enchant.stat_2954116742|27417", text: "配置 爆破专家", type: "enchant" },
              { id: "enchant.stat_2954116742|9609", text: "配置 普洛斯彼罗契约", type: "enchant" },
            ],
          },
        ],
      });
      for (const [k, v] of lagFixtures) {
        fs.writeFileSync(path.join(rawDir, `${k}.json`), JSON.stringify(v), "utf8");
      }
      applyCnTrade2L10nRefresh({
        docs: loadRawDualSourceTrade2Dir(rawDir),
        assetsDataDir: dataDir,
        write: true,
      });
      const afterSync: unknown = JSON.parse(
        zlib
          .gunzipSync(fs.readFileSync(path.join(dataDir, "rune_instill_catalog.json.gz")))
          .toString("utf8"),
      );
      assert.ok(typeof afterSync === "object" && afterSync !== null);
      const syncInstills: unknown = Reflect.get(afterSync, "instills");
      assert.ok(Array.isArray(syncInstills));
      assert.equal(syncInstills.find((i) => i.node_id === 27417)?.zh_cn, "爆破专家");
      assert.equal(syncInstills.find((i) => i.node_id === 9609)?.zh_cn, "普洛斯彼罗契约");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("wires previousInstills from outDir/rune_instill_catalog.json.gz through production runRegeneratePipeline", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-regen-prev-instills-"));
    try {
      const metaDir = path.resolve(
        import.meta.dirname,
        "..",
        "..",
        "..",
        "..",
        "assets",
        "data",
        "trade2_meta",
      );
      const poe2Root = path.join(tmpRoot, "PoE2");
      const luaDataDir = path.join(poe2Root, "Data");
      const outDir = path.join(tmpRoot, "out");
      fs.mkdirSync(path.join(poe2Root, "TreeData", "1_0"), { recursive: true });
      fs.mkdirSync(luaDataDir, { recursive: true });
      fs.mkdirSync(outDir, { recursive: true });

      fs.writeFileSync(
        path.join(poe2Root, "TreeData", "1_0", "tree.json"),
        JSON.stringify({
          classes: [],
          jewelSlots: [],
          nodes: {
            "27417": {
              skill: 27417,
              name: "Explosives Expert",
              isNotable: true,
              recipe: ["Isolation", "Envy", "Envy"],
              stats: ["15% increased Area of Effect"],
            },
            "9609": {
              skill: 9609,
              name: "Prospero's Pact",
              isNotable: true,
              recipe: ["Disgust", "Disgust", "Guilt"],
              stats: ["Traps Triggered by breaking Stealth grant 10% of Maximum Life"],
            },
          },
        }),
        "utf8",
      );

      // Seed prior catalog in outDir where 27417 held Prospero's Pact
      const priorCatalog = {
        version: "1.0.0",
        source: "test",
        runes: [],
        emotions: [],
        excluded_jewel_emotions: [],
        instills: [
          {
            node_id: 27417,
            name: "Prospero's Pact",
            zh_cn: "普洛斯彼罗契约",
            recipe: ["Disgust", "Disgust", "Guilt"],
            stats: [],
          },
        ],
        gold_respec_prices: [],
        spirit_supports: [],
      };
      fs.writeFileSync(
        path.join(outDir, "rune_instill_catalog.json.gz"),
        zlib.gzipSync(Buffer.from(JSON.stringify(priorCatalog), "utf8")),
      );

      const res = runRegeneratePipeline({
        metaDir,
        luaDataDir,
        poe2RootDir: poe2Root,
        outDir,
        profile: "engine-only",
        emitSsot: false,
        previousInstillsTrusted: true,
      });
      assert.equal(res.ok, true);
      const out27417 = res.ssotArtifacts.runeInstillCatalog.instills.find(
        (i) => i.node_id === 27417,
      );
      const out9609 = res.ssotArtifacts.runeInstillCatalog.instills.find((i) => i.node_id === 9609);
      assert.equal(out27417?.name, "Explosives Expert");
      assert.equal(out27417?.zh_cn, "");
      assert.equal(out9609?.name, "Prospero's Pact");
      assert.equal(out9609?.zh_cn, "普洛斯彼罗契约");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
