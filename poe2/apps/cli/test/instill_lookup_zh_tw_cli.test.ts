// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { captureCli } from "./support/cli.js";

const InstillLookupSchema = z.object({
  ok: z.literal(true),
  count: z.number().int().nonnegative(),
  instills: z.array(
    z.object({
      nodeId: z.number().int(),
      name: z.string(),
      zhCn: z.string(),
      zhTw: z.string().optional(),
    }),
  ),
});

describe("@pob4agents/pob2-cli instill lookup zh-rTW runtime dictionary support", () => {
  let tmpRoot = "";
  let engineDir = "";
  let runtimeDir = "";
  let fixtureAssetsDir = "";

  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-instill-zhtw-cli-"));
    runtimeDir = path.join(tmpRoot, "runtime");
    engineDir = path.join(tmpRoot, "engine");
    const twDir = path.join(engineDir, "Data", "poe2", "zh-rTW");
    fs.mkdirSync(twDir, { recursive: true });
    fs.writeFileSync(
      path.join(twDir, "passives.json"),
      JSON.stringify({
        entries: {
          "Gigantic Following": "巨大追隨者",
          "Long Distance Relationship": "遠距關係",
          "Mass Hysteria": "群體癲狂",
        },
      }),
      "utf8",
    );
    fixtureAssetsDir = path.join(tmpRoot, "fixture-assets");
    fs.mkdirSync(path.join(fixtureAssetsDir, "lua"), { recursive: true });
    fs.mkdirSync(path.join(fixtureAssetsDir, "data"), { recursive: true });
    fs.writeFileSync(path.join(fixtureAssetsDir, "lua", "headless_runner.lua"), "");
    fs.writeFileSync(path.join(fixtureAssetsDir, "data", "mechanics_facts.json"), "[]");
    fs.writeFileSync(
      path.join(fixtureAssetsDir, "data", "modsview_weights.json.gz"),
      gzipSync("[]"),
    );
    fs.writeFileSync(
      path.join(fixtureAssetsDir, "data", "rune_instill_catalog.json.gz"),
      gzipSync(
        JSON.stringify({
          version: "1.0.0",
          emotions: [
            {
              short: "Guilt",
              live_name: "Diluted Liquid Guilt",
              zh_cn: "内疚",
              zh_tw: "稀釋的液態罪惡",
            },
            { short: "Envy", live_name: "Liquid Envy", zh_cn: "嫉妒", zh_tw: "液態忌妒" },
          ],
          instills: [
            {
              node_id: 1,
              name: "Invalid Fixture",
              zh_cn: "测试",
              recipe: ["Unknown", "Guilt", "Guilt"],
              stats: [],
            },
            {
              node_id: 2,
              name: "Long Distance Relationship",
              zh_cn: "长距离关系",
              zh_tw: "遠距關係",
              recipe: ["Envy", "Guilt", "Envy"],
              stats: [],
            },
          ],
        }),
      ),
    );
  });

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("resolves Traditional Chinese notable names in JSON and renders zh-TW Markdown when engine zh-rTW pack exists", async () => {
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: engineDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
      POB2_LANG: "zh-TW",
    };

    const jsonRes = await captureCli(["instill", "lookup", "巨大追隨者", "--json"], { env });
    assert.equal(jsonRes.code, 0, jsonRes.stderr);
    const parsed = InstillLookupSchema.parse(JSON.parse(jsonRes.stdout));
    assert.equal(parsed.count, 1);
    assert.equal(parsed.instills[0]?.nodeId, 46365);
    assert.equal(parsed.instills[0]?.name, "Gigantic Following");
    assert.equal(parsed.instills[0]?.zhTw, "巨大追隨者");

    const mdRes = await captureCli(["instill", "lookup", "遠距關係"], { env });
    assert.equal(mdRes.code, 0, mdRes.stderr);
    assert.ok(mdRes.stdout.includes("Long Distance Relationship (遠距關係)"), mdRes.stdout);
    assert.ok(mdRes.stdout.includes("稀釋的液態罪惡"), mdRes.stdout);
  });

  it("omits zhTw from JSON when no runtime zh-rTW pack exists (preserves offline golden shape)", async () => {
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: path.join(tmpRoot, "no-engine"),
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    const jsonRes = await captureCli(["instill", "lookup", "Gigantic Following", "--json"], {
      env,
    });
    assert.equal(jsonRes.code, 0, jsonRes.stderr);
    const raw: unknown = JSON.parse(jsonRes.stdout);
    const parsed = InstillLookupSchema.parse(raw);
    assert.equal(parsed.count, 1);
    assert.equal(parsed.instills[0]?.zhTw, undefined);
    assert.equal(jsonRes.stdout.includes('"zhTw"'), false);
  });
  it("accepts zh-TW search in en/zh-CN without leaking zhTw from runtime or catalog", async () => {
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: engineDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
    for (const lang of ["en", "zh-CN", "zh-TW"]) {
      const runtime = await captureCli(["instill", "lookup", "巨大追隨者", "--json"], {
        env: { ...env, POB2_LANG: lang },
      });
      assert.equal(runtime.code, 0, runtime.stderr);
      const parsed = InstillLookupSchema.parse(JSON.parse(runtime.stdout));
      assert.equal(parsed.instills[0]?.nodeId, 46365);
      assert.equal(parsed.instills[0]?.zhTw, lang === "zh-TW" ? "巨大追隨者" : undefined);
      const bundled = await captureCli(["instill", "lookup", "遠距關係", "--json"], {
        env: { ...env, POB2_LANG: lang },
        assetsDir: fixtureAssetsDir,
      });
      assert.equal(bundled.code, 0, bundled.stderr);
      const parsedBundled = InstillLookupSchema.parse(JSON.parse(bundled.stdout));
      assert.equal(parsedBundled.instills[0]?.nodeId, 2);
      assert.equal(parsedBundled.instills[0]?.zhTw, lang === "zh-TW" ? "遠距關係" : undefined);
    }
  });

  it("keeps the successful row paired with its recipe when an earlier price fails", async () => {
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: engineDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
    const markdown = await captureCli(["instill", "lookup", "--limit", "2"], {
      env: { ...env, POB2_LANG: "zh-TW" },
      assetsDir: fixtureAssetsDir,
    });
    assert.equal(markdown.code, 0, markdown.stderr);
    assert.ok(!markdown.stdout.includes("Invalid Fixture"), markdown.stdout);
    assert.ok(markdown.stdout.includes("Long Distance Relationship (遠距關係)"), markdown.stdout);
    assert.ok(
      markdown.stdout.includes(
        "[Slot 1: 液態忌妒 (Liquid Envy) -> Slot 2: 稀釋的液態罪惡 (Diluted Liquid Guilt) -> Slot 3: 液態忌妒 (Liquid Envy)]",
      ),
      markdown.stdout,
    );
  });
});
