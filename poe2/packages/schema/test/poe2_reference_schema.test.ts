// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import {
  isBudgetedDataFile,
  Poe2ReferenceBundleSchema,
  TOTAL_DATA_BUNDLE_BUDGET_BYTES,
  TRADE2_META_DATA_SUBDIR,
  TRADE2_META_SNAPSHOT_FILES,
} from "../src/index.js";
import { Poe2ReferenceEntrySchema } from "../src/poe2_reference.js";

// The bytes the data budget counts: every file under the data directory that `isBudgetedDataFile`
// accepts. The data pipeline enforces the same rule on its side (tools/data-pipeline/src/guards.ts).
function budgetedDataBytes(dataDir: string): number {
  let total = 0;
  for (const entry of fs.readdirSync(dataDir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) {
      continue;
    }
    const abs = path.join(entry.parentPath, entry.name);
    if (isBudgetedDataFile(path.relative(dataDir, abs).split(path.sep).join("/"))) {
      total += fs.statSync(abs).size;
    }
  }
  return total;
}

describe("@pob4agents/schema — PoE2 1.0 offline reference bundle strict contract", () => {
  it("validates strict Poe2ReferenceEntrySchema and rejects unknown keys, pollution, and duplicate slugs", () => {
    const validEntry = {
      kind: "keyword",
      slug: "kw_weaknesses",
      name: "Weaknesses",
      nameZh: "弱點",
      summary: "Enemies with an Open Weakness take 20% more damage from you.",
      aliases: ["Open Weakness"],
      source: "poe2db_1_0",
    };
    const parsedEntry = Poe2ReferenceEntrySchema.parse(validEntry);
    assert.equal(parsedEntry.slug, "kw_weaknesses");
    assert.equal(parsedEntry.group, undefined);
    assert.deepEqual(parsedEntry.aliases, ["Open Weakness"]);

    assert.equal(
      Poe2ReferenceEntrySchema.safeParse({ ...validEntry, extraField: true }).success,
      false,
    );
    assert.equal(
      Poe2ReferenceEntrySchema.safeParse({ ...validEntry, kind: "skill" }).success,
      false,
    );
    assert.equal(Poe2ReferenceEntrySchema.safeParse({ ...validEntry, aliases: [] }).success, false);

    const polluted: unknown = JSON.parse(
      '{"schemaVersion":1,"patch":"1.0.0","entries":[],"__proto__":{"polluted":true}}',
    );
    assert.equal(Poe2ReferenceBundleSchema.safeParse(polluted).success, false);

    // Reject case-insensitive duplicate slugs within the same bundle.
    const dupBundle = {
      schemaVersion: 1,
      patch: "1.0.0",
      entries: [
        validEntry,
        {
          kind: "keystone",
          slug: "KW_WEAKNESSES",
          name: "Duplicate",
          summary: "Duplicate slug must fail.",
          source: "pob2_tree_1_0",
        },
      ],
    };
    assert.equal(Poe2ReferenceBundleSchema.safeParse(dupBundle).success, false);
  });

  it("round-trips the shipped assets/data/poe2db_reference.json.gz within the 2.00 MiB asset budget", () => {
    const poe2Root = path.resolve(import.meta.dirname, "..", "..", "..", "..");
    const dataDir = path.join(poe2Root, "assets", "data");
    const gzPath = path.join(dataDir, "poe2db_reference.json.gz");
    assert.ok(fs.existsSync(gzPath), `Expected shipped reference bundle at ${gzPath}`);

    const raw: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8"));
    const bundle = Poe2ReferenceBundleSchema.parse(raw);
    assert.equal(bundle.schemaVersion, 1);
    assert.equal(bundle.patch, "1.0.0");
    assert.ok(
      bundle.entries.length >= 1_200,
      `Expected >= 1200 entries, got ${bundle.entries.length}`,
    );

    const kinds = new Set(bundle.entries.map((e) => e.kind));
    assert.deepEqual(kinds, new Set(["keyword", "ascendancy", "keystone", "unique"]));

    const totalDataBytes = budgetedDataBytes(dataDir);
    assert.ok(
      totalDataBytes <= TOTAL_DATA_BUNDLE_BUDGET_BYTES,
      `assets/data total bytes (${totalDataBytes}, every file at any depth except the Trade2 snapshots in ${TRADE2_META_DATA_SUBDIR}/) exceeds 2.00 MiB budget (${TOTAL_DATA_BUNDLE_BUDGET_BYTES})`,
    );
  });

  it("budgets every data file except the nine Trade2 snapshots, wherever else a file sits", () => {
    assert.equal(TRADE2_META_SNAPSHOT_FILES.length, 9);
    for (const name of TRADE2_META_SNAPSHOT_FILES) {
      assert.equal(isBudgetedDataFile(`${TRADE2_META_DATA_SUBDIR}/${name}`), false, name);
      // The same name anywhere else is an ordinary data file.
      assert.equal(isBudgetedDataFile(name), true, name);
      assert.equal(isBudgetedDataFile(`future/${TRADE2_META_DATA_SUBDIR}/${name}`), true, name);
      assert.equal(isBudgetedDataFile(`${TRADE2_META_DATA_SUBDIR}/nested/${name}`), true, name);
    }
    // An extra file beside the snapshots is counted: the directory is not a way around the budget.
    assert.equal(isBudgetedDataFile(`${TRADE2_META_DATA_SUBDIR}/extra.json`), true);
    assert.equal(isBudgetedDataFile(`${TRADE2_META_DATA_SUBDIR}/intl_stats.json.gz`), true);
    assert.equal(isBudgetedDataFile("mechanics_facts.json"), true);
    assert.equal(isBudgetedDataFile("future/extra.json"), true);
  });

  it("keeps TOTAL_DATA_BUNDLE_BUDGET_BYTES equal to data-pipeline TOTAL_BUNDLE_BUDGET_BYTES", async () => {
    const poe2Root = path.resolve(import.meta.dirname, "..", "..", "..", "..");
    const guardsPath = path.join(poe2Root, "tools", "data-pipeline", "src", "guards.ts");
    assert.ok(fs.existsSync(guardsPath), `Expected data-pipeline guards at ${guardsPath}`);

    const guardsMod: unknown = await import(pathToFileURL(guardsPath).href);
    assert.ok(typeof guardsMod === "object" && guardsMod !== null);
    const pipelineBudget: unknown = Reflect.get(guardsMod, "TOTAL_BUNDLE_BUDGET_BYTES");
    assert.equal(typeof pipelineBudget, "number");
    assert.equal(pipelineBudget, TOTAL_DATA_BUNDLE_BUDGET_BYTES);

    // The budget is one rule only if both sides also leave the same files out of it.
    assert.equal(Reflect.get(guardsMod, "TRADE2_META_DATA_SUBDIR"), TRADE2_META_DATA_SUBDIR);
    assert.deepEqual(Reflect.get(guardsMod, "TRADE2_META_SNAPSHOT_FILES"), [
      ...TRADE2_META_SNAPSHOT_FILES,
    ]);
  });
});
