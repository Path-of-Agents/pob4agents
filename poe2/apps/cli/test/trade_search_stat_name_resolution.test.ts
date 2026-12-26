// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { decodeTrade2Shortlink } from "@pob4agents/market";
import type { CliRunOptions } from "@pob4agents/pob2-cli";
import { captureCli as captureCliWith } from "./support/cli.js";

function captureCli(argv: readonly string[], options: CliRunOptions = {}) {
  return captureCliWith(argv, {
    env: { POB2_NO_CHANGELOG_NOTICE: "1", POB2_OFFLINE: "1", ...(options.env ?? {}) },
    ...options,
  });
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function writeStatMetaFixture(metaDir: string): void {
  fs.mkdirSync(metaDir, { recursive: true });
  const intlLeagues = { result: [{ id: "Conquerors of Wraeclast", realm: "poe2" }] };
  const cnLeagues = { result: [{ id: "瓦尔克拉斯征服者", realm: "poe2" }] };
  const emptyItems = { result: [] };
  const intlStats = {
    result: [
      {
        id: "explicit",
        label: "Explicit",
        entries: [
          { id: "explicit.stat_3299347043", text: "+# to maximum Life", type: "explicit" },
          { id: "explicit.stat_4220027924", text: "#% to Cold Resistance", type: "explicit" },
          {
            id: "explicit.stat_587431675",
            text: "#% increased Critical Hit Chance",
            type: "explicit",
          },
          {
            id: "explicit.stat_2375316951",
            text: "#% increased Critical Hit Chance",
            type: "explicit",
          },
        ],
      },
      {
        id: "implicit",
        label: "Implicit",
        entries: [{ id: "implicit.stat_3299347043", text: "+# to maximum Life", type: "implicit" }],
      },
    ],
  };
  const cnStats = {
    result: [
      {
        id: "explicit",
        label: "Explicit",
        entries: [
          { id: "explicit.stat_3299347043", text: "# 生命上限", type: "explicit" },
          { id: "explicit.stat_4220027924", text: "冰霜抗性 #%", type: "explicit" },
          { id: "explicit.stat_587431675", text: "暴击率提高 #%", type: "explicit" },
          { id: "explicit.stat_2375316951", text: "暴击率提高 #%", type: "explicit" },
        ],
      },
    ],
  };
  fs.writeFileSync(path.join(metaDir, "intl_leagues.json"), JSON.stringify(intlLeagues), "utf8");
  fs.writeFileSync(path.join(metaDir, "cn_leagues.json"), JSON.stringify(cnLeagues), "utf8");
  fs.writeFileSync(path.join(metaDir, "intl_items.json"), JSON.stringify(emptyItems), "utf8");
  fs.writeFileSync(path.join(metaDir, "cn_items.json"), JSON.stringify(emptyItems), "utf8");
  fs.writeFileSync(path.join(metaDir, "intl_stats.json"), JSON.stringify(intlStats), "utf8");
  fs.writeFileSync(path.join(metaDir, "cn_stats.json"), JSON.stringify(cnStats), "utf8");
}

describe("pob2 trade search built-in EN/CN stat-name resolution", () => {
  it("resolves EN and CN human stat names via --stat, passes raw IDs unchanged, and records resolvedStats with securable lock", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-trade-stat-name-"));
    const metaDir = path.join(tmp, "meta");
    writeStatMetaFixture(metaDir);
    try {
      // 1. EN phrase + raw stat ID in one trade search
      const enRes = await captureCli([
        "trade",
        "search",
        "--category",
        "ring",
        "--stat",
        "maximum Life>=80",
        "--stat-filter",
        "explicit.stat_4220027924>=30",
        "--meta-dir",
        metaDir,
        "--offline",
        "--json",
      ]);
      assert.equal(enRes.code, 0, enRes.stderr);
      const enOut = parseJsonObj(enRes.stdout);
      const decodedEn = decodeTrade2Shortlink(String(enOut.tradeUrl));
      assert.equal(decodedEn.query.status.option, "securable");
      assert.deepEqual(decodedEn.query.stats?.[0]?.filters, [
        { id: "explicit.stat_4220027924", value: { min: 30 } },
        { id: "explicit.stat_3299347043", value: { min: 80 } },
      ]);
      assert.ok(Array.isArray(enOut.resolvedStats) && enOut.resolvedStats.length === 2);
      const resolvedLife = enOut.resolvedStats.find(
        (r) => isRecord(r) && r.id === "explicit.stat_3299347043",
      );
      assert.ok(isRecord(resolvedLife));
      assert.equal(resolvedLife.input, "maximum Life>=80");
      assert.equal(resolvedLife.resolution, "synonym");
      const resolvedRaw = enOut.resolvedStats.find(
        (r) => isRecord(r) && r.id === "explicit.stat_4220027924",
      );
      assert.ok(isRecord(resolvedRaw));
      assert.equal(resolvedRaw.resolution, "explicit_id");

      // 2. CN phrases via --stat (both community alias "最大生命" and official "冰霜抗性")
      const cnRes = await captureCli([
        "trade",
        "search",
        "--category",
        "ring",
        "--stat",
        "最大生命>=80",
        "--stat",
        "冰霜抗性>=30",
        "--realm",
        "cn",
        "--meta-dir",
        metaDir,
        "--offline",
        "--json",
      ]);
      assert.equal(cnRes.code, 0, cnRes.stderr);
      const cnOut = parseJsonObj(cnRes.stdout);
      const decodedCn = decodeTrade2Shortlink(String(cnOut.tradeUrl));
      assert.equal(decodedCn.query.status.option, "securable");
      assert.deepEqual(decodedCn.query.stats?.[0]?.filters, [
        { id: "explicit.stat_3299347043", value: { min: 80 } },
        { id: "explicit.stat_4220027924", value: { min: 30 } },
      ]);
      assert.ok(Array.isArray(cnOut.resolvedStats) && cnOut.resolvedStats.length === 2);

      // 3. Offline bundled fixture resolves bundled stats (e.g. Cold Resistance / 冰霜抗性) cleanly
      const bundledCn = await captureCli([
        "trade",
        "search",
        "--category",
        "ring",
        "--stat",
        "冰霜抗性>=30",
        "--realm",
        "cn",
        "--offline",
        "--json",
      ]);
      assert.equal(bundledCn.code, 0, bundledCn.stderr);
      const bundledOut = parseJsonObj(bundledCn.stdout);
      const decodedBundled = decodeTrade2Shortlink(String(bundledOut.tradeUrl));
      assert.equal(decodedBundled.query.status.option, "securable");
      assert.deepEqual(decodedBundled.query.stats?.[0]?.filters, [
        { id: "explicit.stat_4220027924", value: { min: 30 } },
      ]);

      // 4. --slot with PoB2 metric --stat CombinedDPS stays backward-compatible
      const slotMetric = await captureCli([
        "trade",
        "link",
        "--slot",
        "Ring 1",
        "--stat",
        "CombinedDPS",
        "--offline",
        "--json",
      ]);
      assert.equal(slotMetric.code, 0, slotMetric.stderr);
      const slotOut = parseJsonObj(slotMetric.stdout);
      assert.equal(slotOut.stat, "CombinedDPS");
      assert.equal(slotOut.statusOption, "securable");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("fails closed with POE2-INVALID-ARGS and Top-5 structured candidates on ambiguous or unknown stat phrases", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-trade-stat-err-"));
    const metaDir = path.join(tmp, "meta");
    writeStatMetaFixture(metaDir);
    try {
      const ambig = await captureCli([
        "trade",
        "search",
        "--category",
        "ring",
        "--stat",
        "Critical Hit Chance>=20",
        "--meta-dir",
        metaDir,
        "--offline",
        "--json",
      ]);
      assert.equal(ambig.code, 1);
      const ambigOut = parseJsonObj(ambig.stdout);
      assert.equal(ambigOut.ok, false);
      assert.equal(ambigOut.code, "POE2-INVALID-ARGS");
      const details = isRecord(ambigOut.details) ? ambigOut.details : {};
      assert.ok(Array.isArray(details.candidates) && details.candidates.length >= 2);
      assert.ok(Array.isArray(details.candidateEntries) && details.candidateEntries.length >= 2);
      const firstCand = details.candidateEntries[0];
      assert.ok(
        isRecord(firstCand) &&
          typeof firstCand.id === "string" &&
          typeof firstCand.text === "string",
      );

      const unknown = await captureCli([
        "trade",
        "search",
        "--category",
        "ring",
        "--stat",
        "nonexistent_quantum_flux_stat",
        "--meta-dir",
        metaDir,
        "--offline",
        "--json",
      ]);
      assert.equal(unknown.code, 1);
      const unknownOut = parseJsonObj(unknown.stdout);
      assert.equal(unknownOut.code, "POE2-INVALID-ARGS");

      // --status remains strictly forbidden
      const forbiddenStatus = await captureCli([
        "trade",
        "search",
        "--category",
        "ring",
        "--status",
        "online",
        "--json",
      ]);
      assert.equal(forbiddenStatus.code, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
