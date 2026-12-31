// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasStrictTraditionalHan } from "@pob4agents/core";
import { GameDataStore, queryGameData } from "../src/index.js";

const ALL_11_QUIVER_BASES_CN_TW: ReadonlyArray<readonly [string, string, string]> = [
  ["Blunt Quiver", "钝矢箭袋", "鈍箭袋"],
  ["Broadhead Quiver", "宽矢箭袋", "寬頭箭袋"],
  ["Fire Quiver", "火灵箭袋", "火焰箭袋"],
  ["Penetrating Quiver", "穿射箭袋", "穿透箭袋"],
  ["Primed Quiver", "精工箭袋", "灌注箭袋"],
  ["Sacral Quiver", "圣骨箭袋", "聖禮箭袋"],
  ["Serrated Quiver", "锯齿箭袋", "鋸齒箭袋"],
  ["Toxic Quiver", "淬毒箭袋", "劇毒箭袋"],
  ["Two-Point Quiver", "双锋箭袋", "雙尖箭袋"],
  ["Visceral Quiver", "贯心箭袋", "內臟箭袋"],
  ["Volant Quiver", "飞矢箭袋", "速射箭袋"],
];

const VERIFIED_NON_TRAD_TW_SIBLING_BASES: ReadonlyArray<readonly [string, string, string]> = [
  ["Amphora Trap", "土罐陷阱", "陶罐陷阱"],
  ["Cultist Tower Shield", "密会塔盾", "教徒塔盾"],
  ["Defiant Tower Shield", "无畏塔盾", "忤逆塔盾"],
  ["Phantom Kris", "幻影匕首", "幻影曲刃"],
  ["Plate Piercer", "破甲刺刃", "穿甲匕首"],
  ["Plumed Cap", "羽饰便帽", "羽毛便帽"],
  ["Primed Quiver", "精工箭袋", "灌注箭袋"],
  ["Reckoner Jacket", "清算外衣", "制裁者外衣"],
  ["Volant Quiver", "飞矢箭袋", "速射箭袋"],
  ["Winged Dagger", "翼形匕首", "羽翼匕首"],
];

describe("offline CN/TW base translation for Primed Quiver and sibling PoE2 1.0 bases", () => {
  const store = new GameDataStore();

  it("resolves both 精工箭袋 and 灌注箭袋 to Primed Quiver across intl/cn/tw realms without NO_CN", () => {
    for (const realm of ["intl", "cn", "tw"] as const) {
      for (const query of ["精工箭袋", "灌注箭袋", "Primed Quiver"]) {
        const res = queryGameData("translate", query, {
          store,
          realm,
          translateDomains: ["base"],
        });
        assert.equal(res.cnStatus, "OK", `expected cnStatus=OK for '${query}' (${realm})`);
        assert.ok(res.count >= 1, `expected >=1 match for '${query}' (${realm})`);
        const hit = res.items.find((item) => item.en === "Primed Quiver");
        assert.ok(
          hit !== undefined,
          `expected Primed Quiver hit for '${query}' (${realm}), got ${JSON.stringify(res.items)}`,
        );
        assert.equal(hit.cn, "精工箭袋");
        assert.equal(hit.cnStatus, "OK");
        if (realm === "cn") {
          assert.equal(hit.targetRealmValue, "精工箭袋");
        } else if (realm === "intl") {
          assert.equal(hit.targetRealmValue, "Primed Quiver");
        }
      }
    }

    for (const query of ["精工箭袋", "灌注箭袋", "Primed Quiver"]) {
      const baseRes = queryGameData("base", query, { store, realm: "cn" });
      const hit = baseRes.items.find((item) => item.name === "Primed Quiver");
      assert.ok(hit !== undefined, `expected data base '${query}' -> Primed Quiver`);
      assert.equal(hit.localizedName, "精工箭袋");
      assert.equal(hit.slug, "Quivers");
    }
  });

  it("resolves all 11 PoE2 1.0 Quiver bases and all 10 verified non-Traditional TW sibling bases offline", () => {
    const allChecks = [...ALL_11_QUIVER_BASES_CN_TW, ...VERIFIED_NON_TRAD_TW_SIBLING_BASES];
    for (const [en, cn, tw] of allChecks) {
      assert.equal(hasStrictTraditionalHan(cn), false, `CN '${cn}' must not contain Traditional`);

      for (const query of [cn, tw, en]) {
        const tr = queryGameData("translate", query, {
          store,
          realm: "cn",
          translateDomains: ["base"],
        });
        assert.equal(tr.cnStatus, "OK", `expected cnStatus=OK for '${query}'`);
        const hit = tr.items.find((item) => item.en === en);
        assert.ok(
          hit !== undefined,
          `expected '${query}' -> '${en}', got ${JSON.stringify(tr.items)}`,
        );
        assert.equal(hit.cn, cn, `expected canonical CN '${cn}' for '${en}' via '${query}'`);
        assert.equal(hit.targetRealmValue, cn);
      }

      const baseCn = queryGameData("base", cn, { store, realm: "cn" });
      assert.ok(
        baseCn.items.some((item) => item.name === en),
        `expected data base '${cn}' -> '${en}'`,
      );
      const baseTw = queryGameData("base", tw, { store, realm: "cn" });
      assert.ok(
        baseTw.items.some((item) => item.name === en),
        `expected data base '${tw}' -> '${en}'`,
      );
    }
  });
});
