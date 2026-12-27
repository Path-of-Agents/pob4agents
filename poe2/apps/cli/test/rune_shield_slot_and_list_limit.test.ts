// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { runCli } from "@pob4agents/pob2-cli";
import { resolveDefaultSlotForItemType } from "@pob4agents/solvers";

async function captureCli(
  argv: readonly string[],
  runtimeDir: string,
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    argv,
    {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      readStdin: () => "",
    },
    {
      runtimeDir,
      env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" },
    },
  );
  return { code, stdout: out.join(""), stderr: err.join("") };
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

describe("rune offline-heuristic shield slot mapping and rune list limit", () => {
  it("maps all v0.28.0 shield subtypes, off-hands, weapons, and prototype keys deterministically", () => {
    for (const offhand of [
      "Tower Shield",
      "Tower Shields",
      "tower shield",
      "Crest Shield",
      "Crest Shields",
      "crest shield",
      "Targe",
      "Targes",
      "targe",
      "Buckler",
      "Bucklers",
      "Shield",
      "Shields",
      "Focus",
      "Foci",
      "Quiver",
      "Quivers",
    ]) {
      assert.equal(
        resolveDefaultSlotForItemType(offhand),
        "Weapon 2",
        `Expected '${offhand}' to default to Weapon 2`,
      );
    }

    for (const mainhand of [
      "Wand",
      "Bow",
      "Crossbow",
      "Quarterstaff",
      "One Hand Mace",
      "Two Hand Mace",
      "Sceptre",
      "Staff",
      "Spear",
      "constructor",
      "toString",
      "__proto__",
      "",
    ]) {
      assert.equal(
        resolveDefaultSlotForItemType(mainhand),
        "Weapon 1",
        `Expected '${mainhand}' to default to Weapon 1`,
      );
    }

    assert.equal(resolveDefaultSlotForItemType("Body Armour"), "Body Armour");
    assert.equal(resolveDefaultSlotForItemType("Energy Shield Body Armour"), "Body Armour");
    assert.equal(resolveDefaultSlotForItemType("Helmet"), "Helmet");
    assert.equal(resolveDefaultSlotForItemType("Armour/Energy Shield Helmet"), "Helmet");
    assert.equal(resolveDefaultSlotForItemType("Gloves"), "Gloves");
    assert.equal(resolveDefaultSlotForItemType("Evasion/Energy Shield Gloves"), "Gloves");
    assert.equal(resolveDefaultSlotForItemType("Boots"), "Boots");
    assert.equal(resolveDefaultSlotForItemType("Energy Shield Boots"), "Boots");
    assert.equal(resolveDefaultSlotForItemType("Energy Shield Focus"), "Weapon 2");
    assert.equal(resolveDefaultSlotForItemType("Energy Shield"), "Weapon 1");
    assert.equal(resolveDefaultSlotForItemType("Amulet"), "Amulet");
    assert.equal(resolveDefaultSlotForItemType("Belt"), "Belt");
  });

  it("returns slot=Weapon 2 for Tower Shield, Crest Shield, Targe, Buckler, and Shield in rune rank --offline-heuristic", async () => {
    const rtDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rune-shield-slot-"));
    try {
      for (const shieldType of [
        "Tower Shield",
        "Crest Shield",
        "Targe",
        "Buckler",
        "Shield",
      ] as const) {
        const res = await captureCli(
          [
            "rune",
            "rank",
            "--type",
            shieldType,
            "--offline-heuristic",
            "--limit",
            "1",
            "--offline",
            "--json",
          ],
          rtDir,
        );
        assert.equal(res.code, 0, `${shieldType}: ${res.stdout}${res.stderr}`);
        const obj = parseJsonObject(res.stdout);
        assert.equal(obj.ok, true, shieldType);
        assert.equal(
          obj.slot,
          "Weapon 2",
          `${shieldType}: expected Weapon 2, got ${String(obj.slot)}`,
        );
      }

      // Main-hand weapons still default to Weapon 1.
      const wandRes = await captureCli(
        [
          "rune",
          "rank",
          "--type",
          "Wand",
          "--offline-heuristic",
          "--limit",
          "1",
          "--offline",
          "--json",
        ],
        rtDir,
      );
      assert.equal(wandRes.code, 0, wandRes.stdout + wandRes.stderr);
      assert.equal(parseJsonObject(wandRes.stdout).slot, "Weapon 1");

      // Explicit --slot overrides --type default.
      const explicitSlotRes = await captureCli(
        [
          "rune",
          "rank",
          "--type",
          "Tower Shield",
          "--slot",
          "Weapon 2 Swap",
          "--offline-heuristic",
          "--limit",
          "1",
          "--offline",
          "--json",
        ],
        rtDir,
      );
      assert.equal(explicitSlotRes.code, 0, explicitSlotRes.stdout + explicitSlotRes.stderr);
      assert.equal(parseJsonObject(explicitSlotRes.stdout).slot, "Weapon 2 Swap");
    } finally {
      fs.rmSync(rtDir, { recursive: true, force: true });
    }
  });

  it("allows rune list and data rune --limit up to full catalog size (>= 319) and emits PoE2 1.0+ copy", async () => {
    const rtDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rune-list-limit-"));
    try {
      const listRes = await captureCli(["rune", "list", "--limit", "500", "--json"], rtDir);
      assert.equal(listRes.code, 0, listRes.stdout + listRes.stderr);
      const listObj = parseJsonObject(listRes.stdout);
      assert.equal(listObj.ok, true);
      const total = typeof listObj.totalInCatalog === "number" ? listObj.totalInCatalog : 0;
      const count = typeof listObj.count === "number" ? listObj.count : 0;
      assert.ok(total >= 319, `Expected >= 319 runes in catalog, got ${total}`);
      assert.equal(count, total, "rune list --limit 500 must return the entire rune catalog");

      const dataRuneRes = await captureCli(["data", "rune", "--limit", "500", "--json"], rtDir);
      assert.equal(dataRuneRes.code, 0, dataRuneRes.stdout + dataRuneRes.stderr);
      const dataRuneObj = parseJsonObject(dataRuneRes.stdout);
      assert.equal(dataRuneObj.ok, true);
      assert.equal(
        dataRuneObj.count,
        total,
        "data rune --limit 500 must align with rune list --limit 500 and return the full catalog",
      );

      const batchRuneRes = await captureCli(
        ["data", "--queries", '[{"domain":"rune","query":"","limit":500}]', "--json"],
        rtDir,
      );
      assert.equal(batchRuneRes.code, 0, batchRuneRes.stdout + batchRuneRes.stderr);
      const batchRuneObj = parseJsonObject(batchRuneRes.stdout);
      assert.equal(batchRuneObj.ok, true);
      const batchResults = Array.isArray(batchRuneObj.results) ? batchRuneObj.results : [];
      const firstBatch = batchResults[0];
      assert.ok(isRecord(firstBatch), "expected first batch result record");
      assert.equal(
        firstBatch.count,
        total,
        "data --queries rune limit=500 must return the full catalog",
      );

      const gemOverCap = await captureCli(["data", "gem", "--limit", "101", "--json"], rtDir);
      assert.equal(gemOverCap.code, 1, "non-rune data subcommands keep --limit <= 100");

      for (const cmd of ["rune", "craft", "instill"] as const) {
        const helpRes = await captureCli([cmd, "--help"], rtDir);
        assert.equal(helpRes.code, 0, `${cmd} --help failed: ${helpRes.stderr}`);
        assert.match(helpRes.stdout, /PoE2 1\.0\+/);
        assert.doesNotMatch(helpRes.stdout, /0\.5\.5/);
      }

      const missRes = await captureCli(
        ["instill", "lookup", "nonexistent_notable_xyz_999", "--json"],
        rtDir,
      );
      assert.equal(missRes.code, 0, missRes.stdout + missRes.stderr);
      const missObj = parseJsonObject(missRes.stdout);
      assert.equal(missObj.count, 0);
      assert.match(String(missObj.reason ?? ""), /PoE2 1\.0 amulet instillation/);
      assert.doesNotMatch(String(missObj.reason ?? ""), /0\.5\.5/);
    } finally {
      fs.rmSync(rtDir, { recursive: true, force: true });
    }
  });
});
