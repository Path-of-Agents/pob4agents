// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadL10nDict } from "../src/inspect_details.js";

describe("inspect_details loadL10nDict strict CN/TW realm isolation", () => {
  it("never silently folds zh-rTW entries into zh-CN and filters strict-Traditional leaks", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-l10n-iso-"));
    try {
      const cnDir = path.join(tmp, "Data", "poe2", "zh-rCN");
      const twDir = path.join(tmp, "Data", "poe2", "zh-rTW");
      fs.mkdirSync(cnDir, { recursive: true });
      fs.mkdirSync(twDir, { recursive: true });

      fs.writeFileSync(
        path.join(cnDir, "passives.json"),
        JSON.stringify({
          entries: {
            "Chaos Inoculation": "异灵之体",
            "Leaked Trad Node": "物理傷害",
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(twDir, "passives.json"),
        JSON.stringify({
          entries: {
            "Chaos Inoculation": "異靈之體",
            "TW Only Node": "專屬於台服的節點",
          },
        }),
        "utf8",
      );

      const cnDict = loadL10nDict("passives", { engineDir: tmp, lang: "zh-CN" });
      assert.equal(cnDict.get("Chaos Inoculation"), "异灵之体");
      assert.equal(cnDict.get("TW Only Node"), undefined, "zh-CN must never fold zh-rTW fallback");
      assert.equal(
        cnDict.get("Leaked Trad Node"),
        undefined,
        "zh-CN must filter strict-Traditional leaks",
      );

      const twDict = loadL10nDict("passives", { engineDir: tmp, lang: "zh-TW" });
      assert.equal(twDict.get("TW Only Node"), "專屬於台服的節點");

      const enDict = loadL10nDict("passives", { engineDir: tmp, lang: "en" });
      assert.equal(enDict.size, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
