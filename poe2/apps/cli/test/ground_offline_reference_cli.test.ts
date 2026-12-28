// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { captureCli } from "./support/cli.js";

const SingleReferenceGroundSchema = z.object({
  ok: z.literal(true),
  query: z.string(),
  count: z.number().int().nonnegative(),
  cards: z.array(z.object({ slug: z.string(), poe2LiveRule: z.string() })),
  referenceCount: z.number().int().nonnegative(),
  referenceEntries: z.array(
    z.object({
      kind: z.enum(["keyword", "ascendancy", "keystone", "unique"]),
      slug: z.string(),
      name: z.string(),
      summary: z.string(),
    }),
  ),
});

describe("@pob4agents/pob2-cli PoE2 1.0 offline reference grounding output", () => {
  let tmpRoot = "";
  let runtimeDir = "";
  let env: Readonly<Record<string, string>> = {};

  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-ref-cli-"));
    runtimeDir = path.join(tmpRoot, "runtime");
    env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
  });

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("renders PoE2 1.0 Offline Reference Matches in Markdown and JSON for single queries", async () => {
    const mdRes = await captureCli(["ground", "Open", "Weakness"], { env, runtimeDir });
    assert.equal(mdRes.code, 0, mdRes.stderr);
    assert.ok(mdRes.stdout.includes("#### PoE2 1.0 Offline Reference Matches"));
    assert.ok(mdRes.stdout.includes("kw_weaknesses"));
    assert.ok(mdRes.stdout.includes("asc_predatory_instinct"));
    assert.equal(mdRes.stdout.includes("No verified mechanics fact card or cookbook entry"), false);

    const magebloodJson = await captureCli(["ground", "Mageblood", "--json"], { env, runtimeDir });
    assert.equal(magebloodJson.code, 0, magebloodJson.stderr);
    const parsed = SingleReferenceGroundSchema.parse(JSON.parse(magebloodJson.stdout));
    assert.equal(parsed.referenceEntries[0]?.slug, "unq_mageblood");
    assert.ok(
      parsed.cards.some(
        (c) =>
          c.slug === "charms_replace_utility_flasks" &&
          c.poe2LiveRule.includes("Legacy of Mage's Legacy"),
      ),
    );

    const runemasteredJson = await captureCli(["ground", "Runemastered", "--json"], {
      env,
      runtimeDir,
    });
    assert.equal(runemasteredJson.code, 0, runemasteredJson.stderr);
    const rmParsed = SingleReferenceGroundSchema.parse(JSON.parse(runemasteredJson.stdout));
    assert.equal(rmParsed.cards[0]?.slug, "crafting_verisium_alloys_and_runeforging_0_5");
  });

  it("surfaces offline reference hits and misses cleanly in batch Markdown", async () => {
    const batchMd = await captureCli(
      [
        "ground",
        "-q",
        "Predatory Instinct",
        "-q",
        "Reverie",
        "-q",
        "Decay",
        "-q",
        "qzxv_missing_1_0",
      ],
      { env, runtimeDir },
    );
    assert.equal(batchMd.code, 0, batchMd.stderr);
    assert.ok(batchMd.stdout.includes("3 hit / 1 miss"));
    assert.ok(batchMd.stdout.includes("#### PoE2 1.0 Offline Reference Matches"));
    assert.ok(batchMd.stdout.includes("asc_predatory_instinct"));
    assert.ok(batchMd.stdout.includes("unq_reverie"));
    assert.ok(batchMd.stdout.includes("kw_decay"));
    assert.ok(batchMd.stdout.includes("qzxv_missing_1_0"));
  });
  it("renders an installed optional reference pack with source and coverage without altering the core bundle", async () => {
    const file = path.join(runtimeDir, "ground-reference-pack.json.gz");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(
      file,
      gzipSync(
        JSON.stringify({
          schemaVersion: 1,
          patch: "1.0.0",
          engineRef: "a".repeat(40),
          entries: [
            {
              kind: "skill",
              slug: "pack_fixture",
              name: "Kalguuran Standard",
              nameZh: "卡爾葛之律",
              entityId: "CulturalBannerKalguurPlayer",
              coverage: "reference",
              source: "poe2db_1_0",
              sourcePatch: "1.0.0",
              sourceUrl: "https://poe2db.tw/tw/Kalguuran_Standard",
              summary: "Reference example; not simulated.",
            },
          ],
        }),
      ),
    );
    try {
      const json = await captureCli(["ground", "-q", "卡爾葛之律", "--json"], { env, runtimeDir });
      assert.equal(json.code, 0, json.stderr);
      assert.ok(json.stdout.includes("CulturalBannerKalguurPlayer"), json.stdout);
      assert.ok(
        json.stdout.includes('"coverage":"reference"') ||
          json.stdout.includes('"coverage": "reference"'),
      );
      const md = await captureCli(["ground", "卡爾葛之律"], { env, runtimeDir });
      assert.equal(md.code, 0, md.stderr);
      assert.ok(md.stdout.includes("Kalguuran Standard"), md.stdout);
      assert.ok(md.stdout.includes("https://poe2db.tw/tw/Kalguuran_Standard"), md.stdout);
      assert.ok(md.stdout.includes("Data coverage: reference"), md.stdout);
    } finally {
      fs.unlinkSync(file);
    }
  });
});
