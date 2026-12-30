// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { HAN_FOLD_MAP, hasCjk } from "@pob4agents/core";

// dist/test/ -> packages/core -> packages -> poe2
const ASSET = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
  "assets/data/han_fold.json",
);

describe("han fold table", () => {
  it("equals poe2/assets/data/han_fold.json, which the Lua side reads", () => {
    const raw: unknown = JSON.parse(fs.readFileSync(ASSET, "utf8"));
    assert.ok(typeof raw === "object" && raw !== null);
    const entries: unknown = Reflect.get(raw, "entries");
    assert.ok(typeof entries === "object" && entries !== null);
    const fromAsset = new Map<string, string>();
    for (const [trad, simp] of Object.entries(entries)) {
      assert.equal(typeof simp, "string", trad);
      fromAsset.set(trad, String(simp));
    }
    assert.ok(fromAsset.size > 2000);
    assert.deepEqual(new Map([...HAN_FOLD_MAP].sort()), new Map([...fromAsset].sort()));
    assert.equal(HAN_FOLD_MAP.get("昇"), "升");
    assert.equal(HAN_FOLD_MAP.get("線"), "线");
  });

  it("hasCjk covers CJK Unified, Ext-A, Compatibility Ideographs, and Kana", () => {
    assert.equal(hasCjk("暴击时触发"), true);
    assert.equal(hasCjk("\u3400 Ext-A"), true);
    assert.equal(hasCjk("\uf900 Compat"), true);
    assert.equal(hasCjk("カタカナ / ひらがな"), true);
    assert.equal(hasCjk("English +50% Damage"), false);
  });
});
