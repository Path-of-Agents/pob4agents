// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadTrade2MetaBundle } from "../src/trade/meta_store.js";
import { resolveStatFilterSpec } from "../src/trade/stat_filter_spec.js";

describe("offline bundled Trade2 stats snapshot core high-frequency stats", () => {
  it("resolves core CN and EN stat filters offline without network access", async () => {
    const cnBundle = await loadTrade2MetaBundle("cn", { offline: true });
    assert.equal(cnBundle.source, "fixture");

    const cnCases: ReadonlyArray<readonly [string, string, number]> = [
      ["最大生命>=80", "explicit.stat_3299347043", 80],
      ["Maximum Life>=80", "explicit.stat_3299347043", 80],
      ["to maximum Life>=80", "explicit.stat_3299347043", 80],
      ["最大精魂>=30", "explicit.stat_3981240776", 30],
      ["火焰抗性>=30", "explicit.stat_3372524247", 30],
      ["移动速度>=20", "explicit.stat_2250533757", 20],
      ["最大魔力>=50", "explicit.stat_1050105434", 50],
      ["最大能量护盾>=50", "explicit.stat_3489782002", 50],
      ["力量>=30", "explicit.stat_4080418644", 30],
      ["敏捷>=30", "explicit.stat_3261801346", 30],
      ["智慧>=30", "explicit.stat_328541901", 30],
      ["攻击速度>=10", "explicit.stat_681332047", 10],
      ["施法速度>=10", "explicit.stat_2891184298", 10],
    ];

    for (const [spec, expectedId, expectedMin] of cnCases) {
      const resolved = resolveStatFilterSpec(spec, cnBundle.statCatalog);
      assert.equal(resolved.matchedId, expectedId, `CN spec '${spec}'`);
      assert.equal(resolved.filter.id, expectedId, `CN spec '${spec}'`);
      assert.equal(resolved.filter.value?.min, expectedMin, `CN spec '${spec}'`);
    }

    const intlBundle = await loadTrade2MetaBundle("intl", { offline: true });
    assert.equal(intlBundle.source, "fixture");

    const intlCases: ReadonlyArray<readonly [string, string, number]> = [
      ["Maximum Life>=80", "explicit.stat_3299347043", 80],
      ["to maximum Life>=80", "explicit.stat_3299347043", 80],
      ["Spirit>=30", "explicit.stat_3981240776", 30],
      ["Fire Resistance>=30", "explicit.stat_3372524247", 30],
      ["Movement Speed>=20", "explicit.stat_2250533757", 20],
      ["Maximum Energy Shield>=50", "explicit.stat_3489782002", 50],
      ["Strength>=30", "explicit.stat_4080418644", 30],
      ["Dexterity>=30", "explicit.stat_3261801346", 30],
      ["Intelligence>=30", "explicit.stat_328541901", 30],
      ["# to Level of all Spell Skills>=2", "explicit.stat_124131830", 2],
      ["# to Level of all Melee Skills>=2", "explicit.stat_9187492", 2],
      ["# to Level of all Minion Skills>=2", "explicit.stat_2162097452", 2],
      ["# to Level of all Projectile Skills>=2", "explicit.stat_1202301673", 2],
    ];

    for (const [spec, expectedId, expectedMin] of intlCases) {
      const resolved = resolveStatFilterSpec(spec, intlBundle.statCatalog);
      assert.equal(resolved.matchedId, expectedId, `INTL spec '${spec}'`);
      assert.equal(resolved.filter.id, expectedId, `INTL spec '${spec}'`);
      assert.equal(resolved.filter.value?.min, expectedMin, `INTL spec '${spec}'`);
    }

    const twBundle = await loadTrade2MetaBundle("tw", { offline: true });
    assert.equal(twBundle.source, "fixture");

    const twCases: ReadonlyArray<readonly [string, string, number]> = [
      ["最大生命>=80", "explicit.stat_3299347043", 80],
      ["精魂>=30", "explicit.stat_3981240776", 30],
      ["火焰抗性>=30", "explicit.stat_3372524247", 30],
      ["移動速度>=20", "explicit.stat_2250533757", 20],
      ["最大能量護盾>=50", "explicit.stat_3489782002", 50],
      ["點力量>=30", "explicit.stat_4080418644", 30],
      ["點敏捷>=30", "explicit.stat_3261801346", 30],
      ["點智慧>=30", "explicit.stat_328541901", 30],
    ];

    for (const [spec, expectedId, expectedMin] of twCases) {
      const resolved = resolveStatFilterSpec(spec, twBundle.statCatalog);
      assert.equal(resolved.matchedId, expectedId, `TW spec '${spec}'`);
      assert.equal(resolved.filter.id, expectedId, `TW spec '${spec}'`);
      assert.equal(resolved.filter.value?.min, expectedMin, `TW spec '${spec}'`);
    }
  });
});
