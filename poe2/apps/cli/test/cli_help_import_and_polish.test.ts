// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray } from "@pob4agents/core";
import { EXTREME_EXPERIMENTAL_WARNING_EN } from "@pob4agents/schema";
import { compactCliffNotesForDefaultJson } from "../src/cli/commands/builds/extreme.js";
import { captureCli } from "./support/cli.js";

describe("CLI help brevity, extreme notice dedup, import filename echo, and item db --full", () => {
  it("deduplicates the English Beta notice in extreme --help and help --json", async () => {
    const helpRes = await captureCli(["extreme", "--help"]);
    assert.equal(helpRes.code, 0, helpRes.stderr);
    const occurrences = helpRes.stdout.split(EXTREME_EXPERIMENTAL_WARNING_EN).length - 1;
    assert.equal(
      occurrences,
      1,
      `Expected EXTREME_EXPERIMENTAL_WARNING_EN exactly once, got ${occurrences}:\n${helpRes.stdout}`,
    );

    const jsonRes = await captureCli(["help", "--json"]);
    assert.equal(jsonRes.code, 0, jsonRes.stderr);
    assert.ok(
      Buffer.byteLength(jsonRes.stdout, "utf8") <= 16_384,
      `help --json exceeded 16 KB (${Buffer.byteLength(jsonRes.stdout, "utf8")} B)`,
    );
    const parsed: unknown = JSON.parse(jsonRes.stdout);
    assert.ok(isRecord(parsed) && isUnknownArray(parsed.commands));
    const extremeCmd = parsed.commands.find((c) => isRecord(c) && c.name === "extreme");
    assert.ok(isRecord(extremeCmd));
    assert.equal(String(extremeCmd.summary ?? "").includes(EXTREME_EXPERIMENTAL_WARNING_EN), false);
  });

  it("keeps help --brief <= 5 KB while listing all 46 visible commands and subcommands", async () => {
    const briefRes = await captureCli(["help", "--brief"]);
    assert.equal(briefRes.code, 0, briefRes.stderr);
    const bytes = Buffer.byteLength(briefRes.stdout, "utf8");
    assert.ok(bytes <= 5_120, `help --brief exceeded 5 KB (${bytes} B)`);
    assert.ok(briefRes.stdout.includes("tablet plan"));
    assert.ok(briefRes.stdout.includes("craft sweetspot"));
    assert.ok(briefRes.stdout.includes("trade shopping-list"));
    assert.ok(briefRes.stdout.includes("data translate"));
    assert.ok(briefRes.stdout.includes("(46 commands)"));
  });

  it("echoes the actual source filename on pob2 import @bad_html.xml --json instead of inline_xml", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-import-html-"));
    try {
      const badFile = path.join(tmpDir, "bad_html.xml");
      fs.writeFileSync(
        badFile,
        "<!DOCTYPE html><html><head><title>404</title></head><body>Not found</body></html>",
        "utf8",
      );
      const res = await captureCli(["import", `@${badFile}`, "--json"], { cwd: tmpDir });
      assert.equal(res.code, 1);
      const parsed: unknown = JSON.parse(res.stdout);
      assert.ok(isRecord(parsed));
      assert.equal(parsed.code, "POE2-INVALID-XML");
      const errMsg = String(parsed.error ?? "");
      assert.ok(errMsg.includes("bad_html.xml"), `Expected bad_html.xml in: ${errMsg}`);
      assert.equal(errMsg.includes("inline_xml"), false, `Unexpected inline_xml in: ${errMsg}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("accepts --full cleanly on pob2 item db", async () => {
    const res = await captureCli([
      "item",
      "db",
      "--search",
      "Tablet",
      "--offline-catalog",
      "--full",
      "--limit",
      "2",
      "--json",
    ]);
    assert.equal(res.code, 0, res.stderr || res.stdout);
    const parsed: unknown = JSON.parse(res.stdout);
    assert.ok(isRecord(parsed));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.count, 2);
  });

  it("compacts cliff notes without duplicating malformed same-prefix entries", () => {
    const malformed = "Cliff detected on 'unterminated without semicolon";
    const valid =
      "Cliff detected on 'Unique Swap (Body Armour): Doryani's Prototype'; prioritize resistance/attribute/spirit headroom before re-attempting.";
    const other = "Round 2: hard floors remain unmet.";

    const single = compactCliffNotesForDefaultJson([malformed, valid, other]);
    assert.deepEqual(single, [valid, malformed, other]);

    const secondValid =
      "Cliff detected on 'Unique Swap (Body Armour): Loreweave'; prioritize resistance/attribute/spirit headroom before re-attempting.";
    const multi = compactCliffNotesForDefaultJson([malformed, valid, secondValid, other]);
    assert.equal(
      multi[0],
      "Cliff detected on 2 candidates (see vetoLedger): Unique Swap (Body Armour): Doryani's Prototype, Unique Swap (Body Armour): Loreweave.",
    );
    assert.deepEqual(multi.slice(1), [malformed, other]);
  });
});
