// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { decodeTrade2Shortlink } from "@pob4agents/importers";
import { type CliRunOptions, parseJsonOrFile } from "@pob4agents/pob2-cli";
import { type CliCapture, captureCli as captureCliWith } from "./support/cli.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function captureCli(argv: readonly string[], options: CliRunOptions = {}): Promise<CliCapture> {
  return captureCliWith(argv, {
    env: { POB2_NO_CHANGELOG_NOTICE: "1", ...(options.env ?? {}) },
    ...options,
  });
}

describe("pob2 trade search custom sort, tri-realm localization, and UTF-8 BOM @file", () => {
  it("parses UTF-8 BOM JSON files via parseJsonOrFile and --query @file while preserving custom sort and locking securable", async () => {
    const tmp = makeTempDir("pob2-cli-trade-bom-sort-");
    try {
      const bomQueryPath = path.join(tmp, "crossbow_dps.json");
      const rawPayload = {
        query: {
          status: { option: "online" },
          filters: {
            type_filters: { filters: { category: { option: "weapon.crossbow" } } },
            req_filters: { filters: { lvl: { min: 31, max: 45 } } },
            trade_filters: { filters: { price: { option: "exalted", max: 1 } } },
          },
        },
        sort: { "equipment.dps": "desc" },
      };
      // Write with leading UTF-8 BOM (\uFEFF), matching Windows PowerShell 5.1 Set-Content -Encoding UTF8.
      fs.writeFileSync(bomQueryPath, `\uFEFF${JSON.stringify(rawPayload)}`, "utf8");

      const directParsed = parseJsonOrFile(`@${bomQueryPath}`, tmp);
      assert.ok(isRecord(directParsed));
      assert.deepEqual(directParsed.sort, { "equipment.dps": "desc" });

      const inlineBom = parseJsonOrFile(`\uFEFF{"sort":{"dps":"desc"}}`, tmp);
      assert.ok(isRecord(inlineBom));
      assert.deepEqual(inlineBom.sort, { dps: "desc" });

      const searchRes = await captureCli([
        "trade",
        "search",
        "--query",
        `@${bomQueryPath}`,
        "--offline",
        "--json",
        "--fields",
        "queryPayload,tradeUrl,warnings",
      ]);
      assert.equal(searchRes.code, 0, searchRes.stderr);
      const out = parseJsonObj(searchRes.stdout);
      assert.ok(isRecord(out.queryPayload));
      assert.ok(isRecord(out.queryPayload.query));
      assert.ok(isRecord(out.queryPayload.query.status));
      assert.equal(out.queryPayload.query.status.option, "securable");
      assert.deepEqual(out.queryPayload.sort, { "equipment.dps": "desc" });
      assert.equal(typeof out.tradeUrl, "string");
      const decoded = decodeTrade2Shortlink(String(out.tradeUrl));
      assert.equal(decoded.query.status.option, "securable");
      assert.deepEqual(decoded.sort, { "equipment.dps": "desc" });

      // Default sort falls back to {"price":"asc"} when sort is omitted
      const noSortPath = path.join(tmp, "no_sort.json");
      fs.writeFileSync(
        noSortPath,
        `\uFEFF${JSON.stringify({ query: { status: { option: "any" }, filters: {} } })}`,
        "utf8",
      );
      const noSortRes = await captureCli([
        "trade",
        "search",
        "--query",
        `@${noSortPath}`,
        "--offline",
        "--json",
        "--fields",
        "queryPayload",
      ]);
      assert.equal(noSortRes.code, 0, noSortRes.stderr);
      const noSortOut = parseJsonObj(noSortRes.stdout);
      assert.ok(isRecord(noSortOut.queryPayload));
      assert.deepEqual(noSortOut.queryPayload.sort, { price: "asc" });
      assert.ok(isRecord(noSortOut.queryPayload.query));
      assert.ok(isRecord(noSortOut.queryPayload.query.status));
      assert.equal(noSortOut.queryPayload.query.status.option, "securable");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects invalid and prototype-polluting sort payloads in trade search --query", async () => {
    for (const badJson of [
      '{"query":{"status":{"option":"securable"}},"sort":{"price":"invalid"}}',
      '{"query":{"status":{"option":"securable"}},"sort":{}}',
      '{"query":{"status":{"option":"securable"}},"sort":{"__proto__":"desc"}}',
    ]) {
      const res = await captureCli(["trade", "search", "--query", badJson, "--offline", "--json"]);
      assert.notEqual(res.code, 0);
      assert.ok(
        res.stderr.includes("POE2-SCHEMA-INVARIANT") ||
          res.stdout.includes("POE2-SCHEMA-INVARIANT"),
      );
    }
  });

  it("localizes Mist Whisper and base names for tw and cn in trade search and trade link (both --name and --query)", async () => {
    const twSearch = await captureCli([
      "trade",
      "search",
      "--name",
      "Mist Whisper",
      "--realm",
      "tw",
      "--offline",
      "--json",
      "--fields",
      "queryPayload,tradeUrl,league,warnings",
    ]);
    assert.equal(twSearch.code, 0, twSearch.stderr);
    const twOut = parseJsonObj(twSearch.stdout);
    assert.ok(isRecord(twOut.queryPayload) && isRecord(twOut.queryPayload.query));
    assert.equal(twOut.queryPayload.query.name, "迷霧低語者");
    assert.ok(String(twOut.tradeUrl).startsWith("https://pathofexile.tw/trade2/search/poe2/"));
    const twDecoded = decodeTrade2Shortlink(String(twOut.tradeUrl));
    assert.equal(twDecoded.query.name, "迷霧低語者");
    assert.equal(twDecoded.query.status.option, "securable");

    const cnSearch = await captureCli([
      "trade",
      "search",
      "--name",
      "Mist Whisper",
      "--realm",
      "cn",
      "--offline",
      "--json",
      "--fields",
      "queryPayload,tradeUrl,league,warnings",
    ]);
    assert.equal(cnSearch.code, 0, cnSearch.stderr);
    const cnOut = parseJsonObj(cnSearch.stdout);
    assert.ok(isRecord(cnOut.queryPayload) && isRecord(cnOut.queryPayload.query));
    assert.equal(cnOut.queryPayload.query.name, "迷雾低语者");
    assert.ok(String(cnOut.tradeUrl).startsWith("https://poe.game.qq.com/trade2/search/poe2/"));
    const cnDecoded = decodeTrade2Shortlink(String(cnOut.tradeUrl));
    assert.equal(cnDecoded.query.name, "迷雾低语者");
    assert.equal(cnDecoded.query.status.option, "securable");

    // --query JSON carrying English name + base type + custom sort on tw
    const queryCombo = JSON.stringify({
      query: { status: { option: "securable" }, name: "Mist Whisper", type: "Dyad Crossbow" },
      sort: { dps: "desc" },
    });
    const twQueryCombo = await captureCli([
      "trade",
      "search",
      "--query",
      queryCombo,
      "--realm",
      "tw",
      "--offline",
      "--json",
      "--fields",
      "queryPayload,tradeUrl,warnings",
    ]);
    assert.equal(twQueryCombo.code, 0, twQueryCombo.stderr);
    const comboOut = parseJsonObj(twQueryCombo.stdout);
    assert.ok(isRecord(comboOut.queryPayload) && isRecord(comboOut.queryPayload.query));
    assert.equal(comboOut.queryPayload.query.name, "迷霧低語者");
    assert.equal(comboOut.queryPayload.query.type, "雙生十字弓");
    assert.deepEqual(comboOut.queryPayload.sort, { dps: "desc" });
    const comboDecoded = decodeTrade2Shortlink(String(comboOut.tradeUrl));
    assert.equal(comboDecoded.query.name, "迷霧低語者");
    assert.equal(comboDecoded.query.type, "雙生十字弓");
    assert.deepEqual(comboDecoded.sort, { dps: "desc" });

    // trade link also localizes English unique name for cn
    const cnLink = await captureCli([
      "trade",
      "link",
      "--name",
      "Mist Whisper",
      "--realm",
      "cn",
      "--offline",
      "--json",
      "--fields",
      "queryPayload,tradeUrl,warnings",
    ]);
    assert.equal(cnLink.code, 0, cnLink.stderr);
    const cnLinkOut = parseJsonObj(cnLink.stdout);
    assert.equal(decodeTrade2Shortlink(String(cnLinkOut.tradeUrl)).query.name, "迷雾低语者");
    assert.deepEqual(cnLinkOut.warnings, []);

    // Unmapped name retains original value and emits a clear diagnostic warning
    const unknownRes = await captureCli([
      "trade",
      "search",
      "--name",
      "Nonexistent Unique ABC",
      "--realm",
      "tw",
      "--offline",
      "--json",
      "--fields",
      "queryPayload,warnings",
    ]);
    assert.equal(unknownRes.code, 0, unknownRes.stderr);
    const unknownOut = parseJsonObj(unknownRes.stdout);
    assert.ok(isRecord(unknownOut.queryPayload) && isRecord(unknownOut.queryPayload.query));
    assert.equal(unknownOut.queryPayload.query.name, "Nonexistent Unique ABC");
    assert.ok(
      Array.isArray(unknownOut.warnings) &&
        unknownOut.warnings.some((w) => String(w).includes("Could not localize unique name")),
    );
  });

  it("parses UTF-8 BOM item text via trade price --file and localizes unique name for tw", async () => {
    const tmp = makeTempDir("pob2-cli-price-bom-");
    try {
      const bomItemPath = path.join(tmp, "mist_whisper_bom.txt");
      const itemText = [
        "Item Class: Crossbows",
        "Rarity: Unique",
        "Mist Whisper",
        "Dyad Crossbow",
        "--------",
        "Item Level: 45",
      ].join("\r\n");
      fs.writeFileSync(bomItemPath, `\uFEFF${itemText}`, "utf8");

      const priceRes = await captureCli([
        "trade",
        "price",
        "--file",
        bomItemPath,
        "--realm",
        "tw",
        "--offline",
        "--json",
        "--fields",
        "tradeUrl,warnings",
      ]);
      assert.equal(priceRes.code, 0, priceRes.stderr);
      const priceOut = parseJsonObj(priceRes.stdout);
      const decoded = decodeTrade2Shortlink(String(priceOut.tradeUrl));
      assert.equal(decoded.query.status.option, "securable");
      assert.equal(decoded.query.name, "迷霧低語者");
      assert.equal(decoded.query.type, "雙生十字弓");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
