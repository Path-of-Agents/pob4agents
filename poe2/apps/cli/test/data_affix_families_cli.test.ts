// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "@pob4agents/core";
import { captureCli } from "./support/cli.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AFFIX_FAMILIES_FIXTURE = path.resolve(HERE, "../../../../assets/data/affix_families.json");

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

/** A runtime whose SSOT data directory holds only the affix-family table. */
function makeRuntimeDir(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-affix-families-"));
  const dataDir = path.join(tmpDir, "assets", "data");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(AFFIX_FAMILIES_FIXTURE, path.join(dataDir, "affix_families.json"));
  return tmpDir;
}

describe("CLI pob2 data affix-families", () => {
  it("answers a skill tag with the families that serve it, plus the survival line", async () => {
    const tmpDir = makeRuntimeDir();
    try {
      const { code, stdout, stderr } = await captureCli(
        ["data", "affix-families", "--tag", "physical", "--json"],
        { env: { POB2_RUNTIME_DIR: tmpDir, POB2_ASSETS_DIR: path.join(tmpDir, "assets") } },
      );
      assert.equal(code, 0, stderr);
      const obj = parseJsonObj(stdout);
      assert.equal(obj.ok, true);
      assert.equal(obj.game, "poe2");
      assert.equal(obj.tag, "physical");
      assert.ok(Array.isArray(obj.families) && obj.families.length > 0);
      const ids = obj.families.map((family) =>
        isRecord(family) && typeof family.id === "string" ? family.id : "",
      );
      assert.ok(ids.includes("phys_inc"), "the physical tag must reach phys_inc");
      assert.ok(ids.includes("life"), "the survival line must be included");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("renders Markdown with the family table", async () => {
    const tmpDir = makeRuntimeDir();
    try {
      const { code, stdout, stderr } = await captureCli(
        ["data", "affix-families", "--tag", "fire"],
        { env: { POB2_RUNTIME_DIR: tmpDir, POB2_ASSETS_DIR: path.join(tmpDir, "assets") } },
      );
      assert.equal(code, 0, stderr);
      assert.ok(stdout.includes("phys_inc") || stdout.includes("fire_"), stdout.slice(0, 300));
      assert.ok(stdout.includes("|"), "the Markdown table must render");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses an unknown tag with POE2-INVALID-ARGS and names the known tags", async () => {
    const tmpDir = makeRuntimeDir();
    try {
      const { code, stdout } = await captureCli(
        ["data", "affix-families", "--tag", "not-a-tag", "--json"],
        { env: { POB2_RUNTIME_DIR: tmpDir, POB2_ASSETS_DIR: path.join(tmpDir, "assets") } },
      );
      assert.equal(code, 1);
      const envelope = parseJsonObj(stdout);
      assert.equal(envelope.code, "POE2-INVALID-ARGS");
      assert.ok(String(envelope.error).includes("Known tags"), String(envelope.error));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses an unknown damage profile", async () => {
    const tmpDir = makeRuntimeDir();
    try {
      const { code, stdout } = await captureCli(
        ["data", "affix-families", "--profile", "not-a-profile", "--json"],
        { env: { POB2_RUNTIME_DIR: tmpDir, POB2_ASSETS_DIR: path.join(tmpDir, "assets") } },
      );
      assert.equal(code, 1);
      const envelope = parseJsonObj(stdout);
      assert.equal(envelope.code, "POE2-INVALID-ARGS");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("resolves a damage profile to its tags", async () => {
    const tmpDir = makeRuntimeDir();
    try {
      const { code, stdout, stderr } = await captureCli(
        ["data", "affix-families", "--profile", "physical_attack", "--json"],
        { env: { POB2_RUNTIME_DIR: tmpDir, POB2_ASSETS_DIR: path.join(tmpDir, "assets") } },
      );
      assert.equal(code, 0, stderr);
      const obj = parseJsonObj(stdout);
      assert.deepEqual(obj.tags, ["physical", "attack"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("serves the table from the runtime's own bundled assets", async () => {
    // No POB2_ASSETS_DIR: the store falls back to the checkout's `assets/`, the
    // same place a released binary finds `assets/ssot/data`.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-affix-bundled-"));
    try {
      const { code, stdout, stderr } = await captureCli(
        ["data", "affix-families", "--tag", "physical", "--json"],
        { env: { POB2_RUNTIME_DIR: tmpDir } },
      );
      assert.equal(code, 0, stderr);
      const obj = parseJsonObj(stdout);
      assert.equal(obj.ok, true);
      assert.equal(obj.source, "assets/data/affix_families.json");
      assert.ok(Array.isArray(obj.families) && obj.families.length > 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
