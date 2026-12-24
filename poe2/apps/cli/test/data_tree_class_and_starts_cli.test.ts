// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, ownValue } from "@pob4agents/core";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

describe("CLI data tree --class, switchVariants, and shared class_start rendering", () => {
  it("renders switchVariants by default and resolves Duelist/Mercenary/CN/ascendancy --class on --id and text queries", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-tree-class-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      // 1. --id 59915 without --class: base Mercenary text + switchVariants in JSON and Markdown.
      const defaultMd = await captureCli(["data", "tree", "--id", "59915"], { env });
      assert.equal(defaultMd.code, 0, defaultMd.stderr);
      assert.ok(defaultMd.stdout.includes("**Projectile Damage** (#59915)"));
      assert.ok(defaultMd.stdout.includes("Switch variants:"));
      assert.ok(defaultMd.stdout.includes("Duelist -> **Attack Damage**"));

      // 2. --id 59915,2455,44605,41210 --class Duelist & --class 决斗者.
      const duelistJson = await captureCli(
        ["data", "tree", "--id", "59915,2455,44605,41210", "--class", "Duelist", "--json"],
        { env },
      );
      assert.equal(duelistJson.code, 0, duelistJson.stderr);
      const duelistObj = parseJsonObj(duelistJson.stdout);
      assert.equal(duelistObj.resolvedClass, "Duelist");
      assert.ok(Array.isArray(duelistObj.items) && duelistObj.items.length === 4);
      assert.equal(isRecord(duelistObj.items[0]) && duelistObj.items[0].name, "Attack Damage");
      assert.equal(isRecord(duelistObj.items[2]) && duelistObj.items[2].name, "Guts and Glory");
      assert.equal(isRecord(duelistObj.items[3]) && duelistObj.items[3].name, "Armed to the Teeth");

      const duelistZhMd = await captureCli(["data", "tree", "--id", "59915", "--class", "决斗者"], {
        env,
      });
      assert.equal(duelistZhMd.code, 0, duelistZhMd.stderr);
      assert.ok(duelistZhMd.stdout.includes("class=Duelist"));
      assert.ok(duelistZhMd.stdout.includes("**Attack Damage** (#59915)"));
      assert.ok(duelistZhMd.stdout.includes("[Class: Duelist]"));
      assert.ok(duelistZhMd.stdout.includes("10% increased Attack Damage"));
      assert.ok(duelistZhMd.stdout.includes("default -> **Projectile Damage**"));

      // 3. Keyword searches: "Guts and Glory", "Armed to the Teeth", and "Attack Damage" --class Duelist.
      const gutsMd = await captureCli(["data", "tree", "Guts and Glory"], { env });
      assert.equal(gutsMd.code, 0, gutsMd.stderr);
      assert.ok(gutsMd.stdout.includes("(#44605)"));
      assert.ok(gutsMd.stdout.includes("[matched variant: Duelist]"));
      assert.ok(gutsMd.stdout.includes("Duelist -> **Guts and Glory**"));

      const attackDuelistJson = await captureCli(
        ["data", "tree", "Attack Damage", "--class", "Duelist", "--json"],
        { env },
      );
      assert.equal(attackDuelistJson.code, 0, attackDuelistJson.stderr);
      const attackObj = parseJsonObj(attackDuelistJson.stdout);
      assert.equal(attackObj.resolvedClass, "Duelist");
      const hitIds = Array.isArray(attackObj.items)
        ? attackObj.items
            .filter((it): it is Record<string, unknown> => isRecord(it))
            .map((it) => Number(it.nodeId))
        : [];
      assert.ok(hitIds.includes(59915), `expected #59915 in ${JSON.stringify(hitIds)}`);
      assert.ok(hitIds.includes(2455), `expected #2455 in ${JSON.stringify(hitIds)}`);
      assert.ok(hitIds.includes(44605), `expected #44605 in ${JSON.stringify(hitIds)}`);

      // 4. Shared ClassStart nodes (#50986, #44683, #61525) in JSON & Markdown.
      const startsJson = await captureCli(["data", "tree", "--id", "50986,44683,61525", "--json"], {
        env,
      });
      assert.equal(startsJson.code, 0, startsJson.stderr);
      const startsObj = parseJsonObj(startsJson.stdout);
      assert.ok(Array.isArray(startsObj.items) && startsObj.items.length === 3);
      assert.deepEqual(
        isRecord(startsObj.items[0]) ? ownValue(startsObj.items[0], "classesStart") : undefined,
        ["Duelist", "Mercenary"],
      );
      assert.deepEqual(
        isRecord(startsObj.items[1]) ? ownValue(startsObj.items[1], "classesStart") : undefined,
        ["Shadow", "Monk"],
      );
      assert.deepEqual(
        isRecord(startsObj.items[2]) ? ownValue(startsObj.items[2], "classesStart") : undefined,
        ["Templar", "Druid"],
      );

      const startsMd = await captureCli(["data", "tree", "--id", "50986,44683,61525"], { env });
      assert.equal(startsMd.code, 0, startsMd.stderr);
      assert.ok(
        startsMd.stdout.includes("[Class Start (shared: Duelist / Mercenary)]"),
        startsMd.stdout,
      );
      assert.ok(startsMd.stdout.includes("[Class Start (shared: Shadow / Monk)]"), startsMd.stdout);
      assert.ok(
        startsMd.stdout.includes("[Class Start (shared: Templar / Druid)]"),
        startsMd.stdout,
      );

      // 5. Invalid --class, prototype keys, and --class on non-tree subcommands fail cleanly with exit 1.
      for (const argv of [
        ["data", "tree", "--id", "59915", "--class", "InvalidClass", "--json"],
        ["data", "tree", "--id", "59915", "--class", "__proto__", "--json"],
        ["data", "tree", "--id", "59915", "--class", "constructor", "--json"],
        ["data", "gem", "Spark", "--class", "Duelist", "--json"],
      ]) {
        const res = await captureCli(argv, { env });
        assert.equal(res.code, 1, `expected exit 1 for ${argv.join(" ")}, got ${res.code}`);
        const errObj = parseJsonObj(res.stdout);
        assert.equal(errObj.ok, false);
        assert.equal(errObj.code, "POE2-INVALID-ARGS");
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
