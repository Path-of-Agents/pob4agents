// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { currentLang, getActiveLang, setActiveLang } from "../src/locale/locale_cfg.js";

describe("@pob4agents/pob2-cli display language config", () => {
  it("persists the locale config", () => {
    const tmpRt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-locale-cl-"));
    try {
      // Locale config persistence
      assert.deepEqual(getActiveLang(tmpRt, {}), { lang: "zh-CN", source: "default" });
      setActiveLang("tw", tmpRt, {});
      assert.deepEqual(getActiveLang(tmpRt, {}), { lang: "zh-TW", source: "config" });
      assert.equal(currentLang(tmpRt, { POB2_LANG: "en" }), "en");
      // An Object.prototype name is not a language alias.
      assert.throws(() => setActiveLang("constructor", tmpRt, {}), /Unsupported language/);
      assert.equal(getActiveLang(tmpRt, {}).lang, "zh-TW");
    } finally {
      fs.rmSync(tmpRt, { recursive: true, force: true });
    }
  });
});
