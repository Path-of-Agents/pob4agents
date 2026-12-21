// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { MAX_GROUND_BATCH_QUERIES } from "@pob4agents/game-store";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { z } from "zod";
import { captureCli } from "./support/cli.js";

const GroundSingleJsonSchema = z.object({
  ok: z.literal(true),
  game: z.literal("poe2"),
  query: z.string(),
  activeEnginePatch: z.string().nullable(),
  count: z.number().int().nonnegative(),
  cards: z.array(z.object({ slug: z.string() })),
  cookbookCount: z.number().int().nonnegative(),
  cookbookEntries: z.array(z.object({ slug: z.string() })),
});

const GroundBatchJsonSchema = z.object({
  ok: z.literal(true),
  game: z.literal("poe2"),
  batch: z.literal(true),
  activeEnginePatch: z.string().nullable(),
  queries: z.array(z.string()),
  inputQueryCount: z.number().int().positive(),
  queryCount: z.number().int().positive(),
  hitQueryCount: z.number().int().nonnegative(),
  missQueryCount: z.number().int().nonnegative(),
  missedQueries: z.array(z.string()),
  limitPerQuery: z.number().int().positive(),
  results: z.array(
    z.object({
      query: z.string(),
      hit: z.boolean(),
      cardCount: z.number().int().nonnegative(),
      cookbookCount: z.number().int().nonnegative(),
      cardSlugs: z.array(z.string()),
      cookbookSlugs: z.array(z.string()),
    }),
  ),
  count: z.number().int().nonnegative(),
  totalUniqueCards: z.number().int().nonnegative(),
  cards: z.array(z.object({ slug: z.string() })),
  cookbookCount: z.number().int().nonnegative(),
  totalUniqueCookbookEntries: z.number().int().nonnegative(),
  cookbookEntries: z.array(z.object({ slug: z.string() })),
  truncated: z.boolean(),
});

describe("@pob4agents/pob2-cli ground batch queries, validation, and skill guardrails", () => {
  let tmpRoot = "";
  let runtimeDir = "";
  let mockEngineDir = "";
  let env: Readonly<Record<string, string>> = {};

  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-batch-cli-"));
    runtimeDir = path.join(tmpRoot, "runtime");
    mockEngineDir = path.join(tmpRoot, "engine");
    fs.mkdirSync(path.join(mockEngineDir, "PoE2", "TreeData", "0_5"), { recursive: true });
    fs.writeFileSync(
      path.join(mockEngineDir, "PoE2", "TreeData", "0_5", "tree.lua"),
      "return { classes = {} }\n",
      "utf8",
    );
    env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: mockEngineDir,
      POB2_OFFLINE: "1",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
  });

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("preserves single positional ground backward compatibility and global -q before ground", async () => {
    const singleJson = await captureCli(["ground", "armour", "break", "--json"], {
      env,
      runtimeDir,
    });
    assert.equal(singleJson.code, 0, singleJson.stderr);
    const parsedUnknown: unknown = JSON.parse(singleJson.stdout);
    assert.ok(isRecord(parsedUnknown));
    assert.equal("batch" in parsedUnknown, false);
    const parsed = GroundSingleJsonSchema.parse(parsedUnknown);
    assert.equal(parsed.query, "armour break");
    assert.equal(parsed.activeEnginePatch, "0.5");
    assert.ok(parsed.count >= 1);

    const singleMd = await captureCli(["ground", "armour"], { env, runtimeDir });
    assert.equal(singleMd.code, 0, singleMd.stderr);
    assert.ok(singleMd.stdout.includes("enginePatch=0.5"));
    assert.ok(!singleMd.stdout.includes("Mechanics Grounding Batch"));

    // Global -q placed before `ground` continues to act as --quiet.
    const leadingQuiet = await captureCli(["-q", "ground", "armour", "--json"], {
      env,
      runtimeDir,
    });
    assert.equal(leadingQuiet.code, 0, leadingQuiet.stderr);
    assert.equal(GroundSingleJsonSchema.parse(JSON.parse(leadingQuiet.stdout)).query, "armour");
  });

  it("supports repeatable -q and --query batch grounding with deduplication, partial misses, and enginePatch", async () => {
    const jsonRes = await captureCli(
      [
        "ground",
        "-q",
        "armour",
        "--query",
        "Armour",
        "-q=glacial bolt",
        "--query=护甲",
        "-q",
        "qzxv_unmodeled_topic",
        "--limit",
        "3",
        "--json",
      ],
      { env, runtimeDir },
    );
    assert.equal(jsonRes.code, 0, jsonRes.stderr);
    const parsed = GroundBatchJsonSchema.parse(JSON.parse(jsonRes.stdout));
    assert.equal(parsed.activeEnginePatch, "0.5");
    assert.equal(parsed.inputQueryCount, 5);
    assert.equal(parsed.queryCount, 4);
    assert.deepEqual(parsed.queries, ["armour", "glacial bolt", "护甲", "qzxv_unmodeled_topic"]);
    assert.equal(parsed.hitQueryCount, 3);
    assert.equal(parsed.missQueryCount, 1);
    assert.deepEqual(parsed.missedQueries, ["qzxv_unmodeled_topic"]);
    assert.equal(parsed.limitPerQuery, 3);

    const uniqueCardSlugs = new Set(parsed.cards.map((c) => c.slug));
    assert.equal(uniqueCardSlugs.size, parsed.cards.length);
    assert.ok(uniqueCardSlugs.has("armour_formula_and_before_resistances"));

    const uniqueCookbookSlugs = new Set(parsed.cookbookEntries.map((e) => e.slug));
    assert.equal(uniqueCookbookSlugs.size, parsed.cookbookEntries.length);
    assert.ok(uniqueCookbookSlugs.has("glacial-bolt-crystal-overlap-500ms"));

    // Markdown batch output surfaces enginePatch, per-query status, missed queries, and --out compatibility.
    const outFile = path.join(tmpRoot, "batch-ground.md");
    const mdRes = await captureCli(
      [
        "ground",
        "-q",
        "armour",
        "-q",
        "glacial bolt",
        "-q",
        "qzxv_unmodeled_topic",
        "--quiet",
        "--out",
        outFile,
      ],
      { env, runtimeDir },
    );
    assert.equal(mdRes.code, 0, mdRes.stderr);
    assert.equal(mdRes.stdout, "");
    const mdText = fs.readFileSync(outFile, "utf8");
    assert.ok(mdText.includes("Mechanics Grounding Batch"));
    assert.ok(mdText.includes("enginePatch=0.5"));
    assert.ok(mdText.includes("2 hit / 1 miss"));
    assert.ok(mdText.includes("**0 hits**"));
    assert.ok(mdText.includes("**Missed Queries (0 hits)**"));
    assert.ok(mdText.includes("qzxv_unmodeled_topic"));
    assert.ok(mdText.includes("armour_formula_and_before_resistances"));
    assert.ok(mdText.includes("glacial-bolt-crystal-overlap-500ms"));
    assert.ok(mdText.includes("https://cookbook.moulei.win"));
    assert.ok(mdText.includes("pob2 cookbook draft"));
    assert.equal(jsonRes.stdout.includes("cookbook.moulei.win"), false);
  });

  it("handles single and batch zero-hit queries with Cookbook guidance in Markdown while keeping JSON unchanged", async () => {
    const singleMissJson = await captureCli(["ground", "zzz_nonexistent_single", "--json"], {
      env,
      runtimeDir,
    });
    assert.equal(singleMissJson.code, 0, singleMissJson.stderr);
    const singleMissParsed = GroundSingleJsonSchema.parse(JSON.parse(singleMissJson.stdout));
    assert.equal(singleMissParsed.count, 0);
    assert.equal(singleMissParsed.cookbookCount, 0);
    assert.equal(singleMissJson.stdout.includes("cookbook.moulei.win"), false);

    const singleMissMd = await captureCli(["ground", "zzz_nonexistent_single"], {
      env,
      runtimeDir,
    });
    assert.equal(singleMissMd.code, 0, singleMissMd.stderr);
    assert.ok(singleMissMd.stdout.includes("No verified mechanics fact card or cookbook entry"));
    assert.ok(singleMissMd.stdout.includes("https://cookbook.moulei.win"));
    assert.ok(singleMissMd.stdout.includes("pob2 cookbook draft"));

    const jsonRes = await captureCli(
      ["ground", "-q", "zzz_nonexistent_alpha", "-q", "zzz_nonexistent_beta", "--json"],
      { env, runtimeDir },
    );
    assert.equal(jsonRes.code, 0, jsonRes.stderr);
    assert.equal(jsonRes.stdout.includes("cookbook.moulei.win"), false);
    const parsed = GroundBatchJsonSchema.parse(JSON.parse(jsonRes.stdout));
    assert.equal(parsed.hitQueryCount, 0);
    assert.equal(parsed.missQueryCount, 2);
    assert.equal(parsed.count, 0);
    assert.equal(parsed.cookbookCount, 0);
    assert.deepEqual(parsed.missedQueries, ["zzz_nonexistent_alpha", "zzz_nonexistent_beta"]);

    const mdRes = await captureCli(
      ["ground", "-q", "zzz_nonexistent_alpha", "-q", "zzz_nonexistent_beta"],
      { env, runtimeDir },
    );
    assert.equal(mdRes.code, 0, mdRes.stderr);
    assert.ok(mdRes.stdout.includes("0 hit / 2 miss"));
    assert.ok(mdRes.stdout.includes("enginePatch=0.5"));
    assert.ok(mdRes.stdout.includes("No verified mechanics fact card or cookbook entry matched"));
    assert.ok(mdRes.stdout.includes("https://cookbook.moulei.win"));
    assert.ok(mdRes.stdout.includes("pob2 cookbook draft"));
    assert.equal(mdRes.stdout.split("https://cookbook.moulei.win").length - 1, 1);
  });

  it("rejects mixed positional + -q, empty queries, >10 queries, and --verify with -q/--query", async () => {
    // 1. Mixed positional and -q (includes --quiet guidance)
    const mixed = await captureCli(["ground", "armour", "-q", "spirit", "--json"], {
      env,
      runtimeDir,
    });
    assert.equal(mixed.code, 1);
    const mixedErr = CliErrorEnvelopeSchema.parse(JSON.parse(mixed.stdout));
    assert.equal(mixedErr.code, "POE2-INVALID-ARGS");
    assert.match(mixedErr.error, /mix positional/i);
    assert.match(mixedErr.hint ?? "", /--quiet/);

    // 2. Trailing -q without value (`ground spirit -q` / `ground -q`) explains --quiet migration
    for (const trailingQArgv of [
      ["ground", "spirit", "-q", "--json"],
      ["ground", "-q", "--json"],
    ]) {
      const res = await captureCli(trailingQArgv, { env, runtimeDir });
      assert.equal(res.code, 1, `Expected exit 1 for ${trailingQArgv.join(" ")}`);
      const err = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
      assert.equal(err.code, "POE2-INVALID-ARGS");
      assert.match(err.hint ?? "", /--quiet/);
      assert.match(err.hint ?? "", /before 'ground'/);
    }

    // 3. Empty and whitespace-only query
    for (const badArgv of [
      ["ground", "-q", "", "--json"],
      ["ground", "--query", "   ", "--json"],
      ["ground", "-q", "armour", "-q", "   ", "--json"],
    ]) {
      const res = await captureCli(badArgv, { env, runtimeDir });
      assert.equal(res.code, 1, `Expected exit 1 for ${badArgv.join(" ")}`);
      const err = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
      assert.equal(err.code, "POE2-INVALID-ARGS");
    }

    // 4. Exceeding MAX_GROUND_BATCH_QUERIES (11 terms)
    const tooManyArgv: string[] = ["ground"];
    for (let i = 0; i < MAX_GROUND_BATCH_QUERIES + 1; i += 1) {
      tooManyArgv.push("-q", `term_${i}`);
    }
    tooManyArgv.push("--json");
    const overRes = await captureCli(tooManyArgv, { env, runtimeDir });
    assert.equal(overRes.code, 1);
    const overErr = CliErrorEnvelopeSchema.parse(JSON.parse(overRes.stdout));
    assert.equal(overErr.code, "POE2-INVALID-ARGS");
    assert.match(overErr.error, /at most 10/i);

    // 5. --verify rejected for both multi -q and single -q
    for (const verifyArgv of [
      ["ground", "-q", "armour", "-q", "spirit", "--verify", "--json"],
      ["ground", "--query", "armour", "--verify", "--json"],
    ]) {
      const res = await captureCli(verifyArgv, { env, runtimeDir });
      assert.equal(res.code, 1, `Expected exit 1 for ${verifyArgv.join(" ")}`);
      const err = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
      assert.equal(err.code, "POE2-INVALID-ARGS");
      assert.match(err.error, /--verify/i);
      assert.match(err.hint ?? "", /pob2 ground "<term>" --verify/);
    }
  });

  it("supports --fields and --section projection on batch ground output", async () => {
    const projectedFields = await captureCli(
      [
        "ground",
        "-q",
        "armour",
        "-q",
        "qzxv_unmodeled_topic",
        "--fields",
        "activeEnginePatch,missedQueries,results.query,results.hit",
        "--json",
      ],
      { env, runtimeDir },
    );
    assert.equal(projectedFields.code, 0, projectedFields.stderr);
    const fieldsObj: unknown = JSON.parse(projectedFields.stdout);
    assert.ok(isRecord(fieldsObj));
    assert.equal(fieldsObj.ok, true);
    assert.equal(fieldsObj.game, "poe2");
    assert.equal(fieldsObj.activeEnginePatch, "0.5");
    assert.deepEqual(fieldsObj.missedQueries, ["qzxv_unmodeled_topic"]);
    assert.equal("cards" in fieldsObj, false);
    assert.ok(isRecord(fieldsObj.results));
    assert.deepEqual(fieldsObj.results.query, ["armour", "qzxv_unmodeled_topic"]);
    assert.deepEqual(fieldsObj.results.hit, [true, false]);

    const invalidField = await captureCli(
      ["ground", "-q", "armour", "--fields", "nonexistent_batch_field", "--json"],
      { env, runtimeDir },
    );
    assert.equal(invalidField.code, 1);
    assert.equal(
      CliErrorEnvelopeSchema.parse(JSON.parse(invalidField.stdout)).code,
      "POE2-INVALID-FIELD",
    );

    const projectedSection = await captureCli(
      [
        "ground",
        "-q",
        "armour",
        "-q",
        "qzxv_unmodeled_topic",
        "--section",
        "results,missedQueries",
        "--json",
      ],
      { env, runtimeDir },
    );
    assert.equal(projectedSection.code, 0, projectedSection.stderr);
    const sectionObj: unknown = JSON.parse(projectedSection.stdout);
    assert.ok(isRecord(sectionObj));
    assert.equal(sectionObj.ok, true);
    assert.equal("cards" in sectionObj, false);
    assert.deepEqual(sectionObj.missedQueries, ["qzxv_unmodeled_topic"]);
    assert.ok(Array.isArray(sectionObj.results) && sectionObj.results.length === 2);
  });

  it("keeps read-only ground/data exemption and enginePatch stop-loss synced in skill docs", () => {
    const poe2Root = path.resolve(import.meta.dirname, "..", "..", "..", "..");
    const skillText = fs.readFileSync(path.join(poe2Root, "skill", "SKILL.md"), "utf8");
    assert.ok(skillText.includes("只读豁免"));
    assert.ok(skillText.includes('pob2 ground -q "a" -q "b"'));
    assert.ok(skillText.includes("enginePatch"));
    assert.ok(skillText.includes("版本落差止损"));

    const refText = fs.readFileSync(
      path.join(poe2Root, "skill", "references", "audit-and-whatif.md"),
      "utf8",
    );
    assert.ok(refText.includes("Read-only exemption"));
    assert.ok(refText.includes('pob2 ground -q "<k1>" -q "<k2>"'));
    assert.ok(refText.includes("Version-Gap Cross-Topic Stop-Loss"));
    assert.equal(refText.includes("&& pob2"), false);
  });
});
