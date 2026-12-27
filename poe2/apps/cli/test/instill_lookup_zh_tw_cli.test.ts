// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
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
});
