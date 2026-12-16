// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CrossGameError, checkInput, countCodepoints } from "@pob4agents/core";
import {
  GameDataStore,
  groundBatchQuery,
  indexTrade2StatCatalog,
  queryGameData,
  searchTrade2StatCatalog,
} from "@pob4agents/importers";
import { parseD2CorePlanDetailPayload } from "../src/build_import/d2core/client.js";
import { extractD2CoreNotesDocument } from "../src/build_import/d2core/notes.js";
import { renderD2CoreNotesMarkdown } from "../src/build_import/d2core/notes_render.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("data unique recall, poe2db_reference merge, and missing-mod guidance", () => {
  it("resolves zhToUnique names, searches u.mods body, merges poe2db_reference, and warns on engine-missing 1.0 uniques", () => {
    const tmp = makeTempDir("pob2-unique-recall-");
    try {
      const uniquesDir = path.join(tmp, "PoE2", "Data", "Uniques");
      fs.mkdirSync(uniquesDir, { recursive: true });

      const syntheticBlocks: string[] = [
        `[[
The Three Dragons
Solid Mask
Implicits: 0
Your Fire Damage can Shock but not Ignite
Your Cold Damage can Ignite but not Freeze or Chill
Your Lightning Damage can Freeze but not Shock
]]`,
        `[[
Undying Hate
Timeless Jewel
Implicits: 0
Historic
Passives in radius are Conquered by the Abyssal
]]`,
      ];
      // Add 24 more synthetic uniques sharing a distinct mod phrase so we verify >20 recall.
      for (let i = 1; i <= 24; i += 1) {
        syntheticBlocks.push(`[[
Astral Relic ${i}
Gold Ring
Implicits: 1
+15% to all Elemental Resistances
Grants Zenith Surge Tier ${i}
]]`);
      }
      fs.writeFileSync(
        path.join(uniquesDir, "ring.lua"),
        `return {\n${syntheticBlocks.join(",\n")}\n}\n`,
        "utf8",
      );

      const store = new GameDataStore({ engineDir: tmp });

      // 1. Simplified and Traditional zhToUnique lookup resolves engine unique + localizedName
      const zhSimple = queryGameData("unique", "三龙战纪", { store });
      assert.equal(zhSimple.ok, true);
      assert.equal(zhSimple.items[0]?.name, "The Three Dragons");
      assert.equal(zhSimple.items[0]?.localizedName, "三龙战纪");

      const zhTrad = queryGameData("unique", "三龍戰紀", { store });
      assert.equal(zhTrad.items[0]?.name, "The Three Dragons");

      // 2. u.mods正文 search matches engine unique by mod line even when name/base differ
      const modSearch = queryGameData("unique", "Fire Damage can Shock", { store });
      assert.ok(modSearch.items.some((i) => i.name === "The Three Dragons"));

      // 3. >20 matches respected when limit > 20, and totalMatched reported when capped
      const over20 = queryGameData("unique", "Zenith Surge", { store, limit: 30 });
      assert.equal(over20.count, 24);
      const capped10 = queryGameData("unique", "Zenith Surge", { store, limit: 10 });
      assert.equal(capped10.count, 10);
      assert.equal(capped10.totalMatched, 24);

      // 4. poe2db_reference 31-unique merge resolves 1.0 uniques absent from engine Uniques/*.lua
      const mageblood = queryGameData("unique", "魔血", { store });
      assert.ok(mageblood.count >= 1);
      assert.equal(mageblood.items[0]?.name, "Mageblood Utility Belt");
      assert.equal(mageblood.items[0]?.localizedName, "法师之血");
      assert.equal(mageblood.items[0]?.modsMissingInEngine, true);
      assert.ok(mageblood.warnings.some((w) => w.includes("pob2 trade search")));

      // 5. zhToUnique 1.0 unique absent from both engine & poe2db_reference never silently returns count=0
      const unindexed = queryGameData("unique", "为了乌托邦", { store });
      assert.equal(unindexed.count, 1);
      assert.equal(unindexed.items[0]?.name, "For Utopia");
      assert.equal(unindexed.items[0]?.localizedName, "为了乌托邦");
      assert.equal(unindexed.items[0]?.modsMissingInEngine, true);
      assert.ok(
        unindexed.warnings.some(
          (w) =>
            w.includes("For Utopia") &&
            w.includes("pob2 trade search") &&
            w.includes("pob2 trade link"),
        ),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("data tree Chinese mechanics expansion and runtime PobTools-zh passives lookup", () => {
  it("recalls full Rage passive nodes for '怒火' without Barrage/Mirage false positives and reads optional passives.json", () => {
    const store = new GameDataStore();

    const rageZh = queryGameData("tree", "怒火", { store, limit: 100 });
    assert.equal(rageZh.ok, true);
    assert.ok(rageZh.count >= 30, `Expected >= 30 Rage tree nodes for '怒火', got ${rageZh.count}`);
    const names = rageZh.items.map((i) => String(i.name ?? ""));
    // Must not falsely match unrelated English words containing substring "rage"
    for (const bad of ["Barrage", "Mirage", "Forager", "Encouragement"]) {
      assert.equal(
        names.some((n) => n.toLowerCase().includes(bad.toLowerCase())),
        false,
        `Unexpected false positive matching '${bad}' for '怒火'`,
      );
    }

    // Other core Chinese terms expand accurately
    const chaosRes = queryGameData("tree", "混沌抗性", { store, limit: 30 });
    assert.ok(chaosRes.count >= 10, `Expected >= 10 Chaos Resistance nodes, got ${chaosRes.count}`);
    const aftershock = queryGameData("tree", "余震", { store, limit: 30 });
    assert.ok(aftershock.count >= 5, `Expected >= 5 Aftershock nodes, got ${aftershock.count}`);

    // Mixed ZH + EN query narrows by intersection
    const rageMelee = queryGameData("tree", "怒火 melee", { store, limit: 50 });
    assert.ok(rageMelee.count >= 1 && rageMelee.count < rageZh.count);

    // Optional runtime PobTools-zh passives.json lookup
    const tmp = makeTempDir("pob2-tree-pobtools-zh-");
    try {
      const zhCnDir = path.join(tmp, "PoE2", "Data", "poe2", "zh-rCN");
      fs.mkdirSync(zhCnDir, { recursive: true });
      fs.writeFileSync(
        path.join(zhCnDir, "passives.json"),
        JSON.stringify({
          entries: {
            "Embrace the Night": "拥抱永夜测试译名",
          },
        }),
        "utf8",
      );
      const l10nStore = new GameDataStore({ engineDir: tmp });
      const byZhPack = queryGameData("tree", "拥抱永夜测试译名", { store: l10nStore });
      assert.equal(byZhPack.count, 1);
      assert.equal(byZhPack.items[0]?.name, "Embrace the Night");
      assert.equal(byZhPack.items[0]?.zhCn, "拥抱永夜测试译名");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("ground batch single-item trap isolation for Haste and cross-game traps", () => {
  it("distinguishes PoE1 Haste aura vs PoE2 Haste concepts and isolates Haste inside a 10-query batch", () => {
    assert.throws(
      () => checkInput("Haste", "data_query", { expectedGame: "poe2" }),
      (err: unknown) =>
        err instanceof CrossGameError &&
        err.ruleId === "POE1_HASTE_AURA_VS_POE2_HASTE" &&
        err.message.includes("monster/shrine/modifier"),
    );
    // Legitimate PoE2 compounds remain allowed
    assert.deepEqual(checkInput("Essence of Haste", "data_query", { expectedGame: "poe2" }), []);
    assert.deepEqual(checkInput("迅捷合金", "data_query", { expectedGame: "poe2" }), []);

    const store = new GameDataStore();
    const batch = groundBatchQuery(
      [
        "armour",
        "Haste",
        "spirit",
        "block",
        "evasion",
        "deflection",
        "charms",
        "runes",
        "leech",
        "crit",
      ],
      { store, limit: 3 },
    );
    assert.equal(batch.ok, true);
    assert.equal(batch.queryCount, 10);
    assert.equal(batch.blockedQueryCount, 1);
    assert.deepEqual(batch.blockedQueries, ["Haste"]);
    assert.equal(batch.hitQueryCount, 9);
    assert.equal(batch.missQueryCount, 0);
    assert.deepEqual(batch.missedQueries, []);
    const hasteItem = batch.results.find((r) => r.query === "Haste");
    assert.equal(hasteItem?.blocked, true);
    assert.equal(hasteItem?.blockRuleId, "POE1_HASTE_AURA_VS_POE2_HASTE");
    assert.ok(
      batch.cards.length >= 9,
      `Expected valid PoE2 cards from sibling 9 queries, got ${batch.cards.length}`,
    );
  });
});

describe("d2core notes default volume governance and --full mode", () => {
  it("bounds oversized guides under 12,000 codepoints with safe section TOC while preserving full mode", () => {
    const bigBody = "装备核心词缀与机制详解，包含武器组切换与天赋优先级。".repeat(320);
    const plan = parseD2CorePlanDetailPayload(
      {
        data: {
          _id: "BIG1",
          game: "poe2",
          season: "poe2-conquerors",
          title: "超大测试攻略",
          owner: "uid_author",
          owner_nick: "作者大佬",
          char: "Warrior",
          ascendancy: "Titan",
          buildGuide: {
            mode: "sections",
            sections: [
              {
                id: "overview",
                scope: "build",
                title: "构筑|总览\\测试",
                content: `<p>${bigBody}</p>`,
              },
              {
                id: "equipment",
                scope: "build",
                title: "装备与配装",
                content: `<p>${bigBody}</p>`,
              },
              { id: "skills", scope: "build", title: "技能与连法", content: `<p>${bigBody}</p>` },
            ],
          },
          variants: [
            {
              name: "终局版",
              level: 95,
              guideSections: [{ id: "variantOverview", content: `<p>${bigBody}</p>` }],
            },
          ],
          comment_count: 15,
        },
      },
      "BIG1",
    );
    const comments = {
      comments: [
        {
          id: "c_pin",
          top: 1,
          fromUid: "uid_user",
          fromNick: "置顶提问",
          likeCount: 50,
          createdAt: 1796800100000,
          content: "置顶关键问答：武器组2必须绑定战吼。",
          picList: [],
          replyCount: 1,
          replies: [
            {
              id: "r_auth",
              fromUid: "uid_author",
              fromNick: "作者大佬",
              toNick: "置顶提问",
              likeCount: 30,
              createdAt: 1796800200000,
              content: "是的，这样触发余震最稳。",
              picList: [],
            },
          ],
        },
        ...Array.from({ length: 14 }, (_, idx) => ({
          id: `c_fill_${idx}`,
          top: 0,
          fromUid: `uid_${idx}`,
          fromNick: `路人${idx}`,
          likeCount: idx,
          createdAt: 1796800300000 + idx * 1000,
          content: `这是一条较长的普通水评内容编号${idx}，用来测试评论区裁剪策略。`.repeat(8),
          picList: [],
          replyCount: 0,
          replies: [],
        })),
      ],
      total: 15,
      fetchedPages: 1,
      hasMore: false,
    };

    const doc = extractD2CoreNotesDocument(plan, comments);
    const compactMd = renderD2CoreNotesMarkdown(doc);
    const fullMd = renderD2CoreNotesMarkdown(doc, { full: true });

    assert.ok(
      countCodepoints(fullMd) > 20_000,
      `Expected fullMd > 20000 chars, got ${countCodepoints(fullMd)}`,
    );
    assert.ok(
      countCodepoints(compactMd) < 12_000,
      `Expected compactMd < 12000 chars, got ${countCodepoints(compactMd)}`,
    );
    assert.ok(compactMd.includes("## 章节目录"));
    // Verify Markdown table cell escaping: backslash escaped BEFORE pipe
    assert.ok(compactMd.includes("构筑\\|总览\\\\测试"));
    assert.ok(compactMd.includes("--section"));
    assert.ok(compactMd.includes("--full"));
    assert.ok(compactMd.includes("[置顶] **置顶提问**"));
    assert.ok(compactMd.includes("[作者] **作者大佬**"));
  });
});

describe("CN trade stats variant folding and CN/EN synonym alignment", () => {
  it("maps '最大生命' to CN '# 生命上限' (explicit.stat_3299347043), folds 6 prefix variants, and honors foldVariants=false & explicit prefix", () => {
    const prefixes = ["explicit", "crafted", "desecrated", "enchant", "fractured", "rune"] as const;
    const cnDoc = {
      result: [
        ...prefixes.map((pfx) => ({
          id: pfx,
          entries: [
            { id: `${pfx}.stat_3299347043`, text: "# 生命上限", type: pfx },
            { id: `${pfx}.stat_1050105434`, text: "# 魔力上限", type: pfx },
          ],
        })),
        {
          id: "explicit",
          entries: [
            {
              id: "explicit.stat_2887760183",
              text: "怪物将生命上限的 #% 转化为额外能量护盾上限",
              type: "explicit",
            },
            { id: "explicit.stat_2901986750", text: "所有元素抗性 #%", type: "explicit" },
            { id: "explicit.stat_2250533757", text: "移动速度提高 #%", type: "explicit" },
            { id: "explicit.stat_518292764", text: "暴击几率 #%", type: "explicit" },
            { id: "explicit.stat_3556824919", text: "暴击伤害加成提高 #%", type: "explicit" },
          ],
        },
      ],
    };
    const intlDoc = {
      result: [
        ...prefixes.map((pfx) => ({
          id: pfx,
          entries: [
            { id: `${pfx}.stat_3299347043`, text: "# to maximum Life", type: pfx },
            { id: `${pfx}.stat_1050105434`, text: "# to maximum Mana", type: pfx },
          ],
        })),
        {
          id: "explicit",
          entries: [
            {
              id: "explicit.stat_2887760183",
              text: "Monsters gain #% of maximum Life as Extra maximum Energy Shield",
              type: "explicit",
            },
            {
              id: "explicit.stat_2901986750",
              text: "#% to all Elemental Resistances",
              type: "explicit",
            },
            {
              id: "explicit.stat_2250533757",
              text: "#% increased Movement Speed",
              type: "explicit",
            },
            { id: "explicit.stat_518292764", text: "#% to Critical Hit Chance", type: "explicit" },
            {
              id: "explicit.stat_3556824919",
              text: "#% increased Critical Damage Bonus",
              type: "explicit",
            },
          ],
        },
      ],
    };

    const catalog = indexTrade2StatCatalog(cnDoc, intlDoc);

    // 1. Default folded search for "最大生命" ranks explicit.stat_3299347043 #1 with all 6 variants folded into 1 row
    const foldedLife = searchTrade2StatCatalog(catalog, "最大生命", { limit: 10 });
    assert.equal(foldedLife[0]?.id, "explicit.stat_3299347043");
    assert.deepEqual(foldedLife[0]?.variantTypes, [
      "explicit",
      "crafted",
      "fractured",
      "desecrated",
      "enchant",
      "rune",
    ]);
    assert.equal(
      foldedLife.filter((e) => e.id.endsWith(".stat_3299347043")).length,
      1,
      "All 6 stat_3299347043 variants should fold into 1 primary row",
    );
    // Secondary stat is not crowded out by 6 duplicate prefixes
    assert.ok(foldedLife.some((e) => e.id === "explicit.stat_2887760183"));

    // 2. foldVariants: false (--all-types) expands all 6 variants
    const unfoldedLife = searchTrade2StatCatalog(catalog, "最大生命", {
      limit: 10,
      foldVariants: false,
    });
    assert.equal(unfoldedLife.filter((e) => e.id.endsWith(".stat_3299347043")).length, 6);

    // 3. Explicit prefixed ID query bypasses folding and resolves exact prefix
    const exactCrafted = searchTrade2StatCatalog(catalog, "crafted.stat_3299347043");
    assert.equal(exactCrafted.length, 1);
    assert.equal(exactCrafted[0]?.id, "crafted.stat_3299347043");

    // 4. Other CN community synonym alignments
    assert.equal(searchTrade2StatCatalog(catalog, "最大魔力")[0]?.id, "explicit.stat_1050105434");
    assert.equal(searchTrade2StatCatalog(catalog, "全抗")[0]?.id, "explicit.stat_2901986750");
    assert.equal(searchTrade2StatCatalog(catalog, "移速")[0]?.id, "explicit.stat_2250533757");
    assert.equal(searchTrade2StatCatalog(catalog, "暴击率")[0]?.id, "explicit.stat_518292764");
    assert.equal(searchTrade2StatCatalog(catalog, "爆伤")[0]?.id, "explicit.stat_3556824919");
  });
});
