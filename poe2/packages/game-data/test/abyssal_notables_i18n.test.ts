// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { foldHan } from "@pob4agents/core";
import { POE2_ABYSSAL_NOTABLES_I18N } from "../src/index.js";

describe("@pob4agents/game-data POE2_ABYSSAL_NOTABLES_I18N", () => {
  it("contains all 25 unique Abyssal historic override notables with pure Simplified CN and non-empty TW/EN", () => {
    assert.equal(POE2_ABYSSAL_NOTABLES_I18N.length, 25);

    const ids = new Set<string>();
    const hashes = new Set<number>();
    const enNames = new Set<string>();
    const cnNames = new Set<string>();
    const twNames = new Set<string>();

    for (let i = 0; i < POE2_ABYSSAL_NOTABLES_I18N.length; i += 1) {
      const entry = POE2_ABYSSAL_NOTABLES_I18N[i];
      assert.ok(entry !== undefined);
      assert.equal(entry.id, `AbyssJewelHistoricOverrideNotable_T_T_${i + 1}`);
      assert.ok(Number.isSafeInteger(entry.hash) && entry.hash > 0);
      assert.ok(entry.en.trim().length > 0);
      assert.ok(entry.cn.trim().length > 0);
      assert.ok(entry.tw.trim().length > 0);
      assert.ok(entry.statEn.trim().length > 0);
      assert.ok(entry.statCn.trim().length > 0);

      // Simplified CN purity: folding Traditional -> Simplified must be an identity on `cn` and `statCn`.
      assert.equal(
        foldHan(entry.cn),
        entry.cn,
        `Traditional character leak in cn for ${entry.en}: ${entry.cn}`,
      );
      assert.equal(
        foldHan(entry.statCn),
        entry.statCn,
        `Traditional character leak in statCn for ${entry.en}: ${entry.statCn}`,
      );

      ids.add(entry.id);
      hashes.add(entry.hash);
      enNames.add(entry.en);
      cnNames.add(entry.cn);
      twNames.add(entry.tw);
    }

    assert.equal(ids.size, 25);
    assert.equal(hashes.size, 25);
    assert.equal(enNames.size, 25);
    assert.equal(cnNames.size, 25);
    assert.equal(twNames.size, 25);

    const spiritkeeper = POE2_ABYSSAL_NOTABLES_I18N.find((e) => e.hash === 46501);
    assert.deepEqual(spiritkeeper, {
      id: "AbyssJewelHistoricOverrideNotable_T_T_21",
      hash: 46501,
      en: "Spiritkeeper",
      cn: "守魂者",
      tw: "魂靈守護者",
      statEn: "8% increased Spirit if you have at least 100 Tribute",
      statCn: "至少有 100 个贡品时，精魂提高 8%",
    });
  });
});
