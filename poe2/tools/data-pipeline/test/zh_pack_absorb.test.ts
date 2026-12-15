// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  absorbPobToolsZhPack,
  CraftL10nDocSchema,
  EnBasesDocSchema,
  parseAbsorbZhPackArgs,
  RuneInstillCatalogDocSchema,
  runAbsorbZhPackCli,
  WegameCnStatPatchDocSchema,
  WegameRunesGemsDocSchema,
} from "../src/index.js";

function writeGz(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8")));
}

function readGz(filePath: string): unknown {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
}

function writeMockZhPackFiles(zhDir: string): void {
  fs.writeFileSync(
    path.join(zhDir, "zh-rCN", "items.json"),
    JSON.stringify({ entries: { "Liquid Ire": "液态怒火" } }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(zhDir, "zh-rCN", "passives.json"),
    JSON.stringify({ entries: { Storm: "风暴" } }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(zhDir, "zh-rCN", "gems.json"),
    JSON.stringify({ entries: { "Cloak of Darkness": "不应覆盖旧简中" } }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(zhDir, "zh-rCN", "stats.json"),
    JSON.stringify({ entries: { "+# to maximum Life": "# 最大生命" } }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(zhDir, "zh-rTW", "items.json"),
    JSON.stringify({
      entries: {
        "Bastard Sword": "半手劍",
        "Prospero's Coin": "普洛斯彼羅之幣",
        "Legacy of Greentusk": "傳承．綠獠牙",
        "Liquid Ire": "液態怒火",
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(zhDir, "zh-rTW", "gems.json"),
    JSON.stringify({
      entries: {
        "Cloak of Darkness": "影蔽防護",
        Decay: "衰敗",
        "Elemental Penetration": "元素穿透輔助",
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(zhDir, "zh-rTW", "uniques.json"),
    JSON.stringify({
      entries: {
        "Blood Price": "血之代價",
        Deathrattle: "死亡之聲",
        "PoE1 Only Unique": "流放1专属",
      },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(zhDir, "zh-rTW", "stats.json"),
    JSON.stringify({
      entries: {
        "+# to existing": "现有模板 #",
        "+# to Armour": "# 護甲",
        "+# to Evasion": "[Tag|標籤] #{0} 閃避",
      },
    }),
    "utf8",
  );
}

function makeMinimalSandbox(): {
  readonly root: string;
  readonly dataDir: string;
  readonly zhDir: string;
  readonly pob2Dir: string;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-zh-absorb-"));
  const assetsDir = path.join(root, "assets");
  const dataDir = path.join(assetsDir, "data");
  const zhDir = path.join(root, "Data", "poe2");
  const pob2Dir = path.join(root, "PoE2");

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(zhDir, "zh-rCN"), { recursive: true });
  fs.mkdirSync(path.join(zhDir, "zh-rTW"), { recursive: true });
  fs.mkdirSync(path.join(pob2Dir, "Data", "Bases"), { recursive: true });
  fs.mkdirSync(path.join(pob2Dir, "Data", "Uniques"), { recursive: true });

  fs.writeFileSync(
    path.join(assetsDir, "manifest.json"),
    `${JSON.stringify({ schemaVersion: 1, game: "poe2", counts: { lua: 0, data: 0, total: 0 }, files: [] }, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(dataDir, "han_fold.json"),
    JSON.stringify({
      source: "test",
      entries: { 敗: "败", 護: "护", 輔: "辅", 貫: "贯", 劍: "剑", 傳: "传" },
    }),
    "utf8",
  );

  writeGz(path.join(dataDir, "poe2_en_bases.json.gz"), {
    "Bastard Sword": "Two_Hand_Swords",
  });
  writeGz(path.join(dataDir, "poe2_craft_l10n.json.gz"), {
    version: "1.0.0",
    source: "test",
    base_to_slug: { "Bastard Sword": "Two_Hand_Swords" },
    zh_to_base: { 混种剑: "Bastard Sword" },
    zh_stat_templates: { "现有模板 #": "+# to existing" },
  });
  writeGz(path.join(dataDir, "rune_instill_catalog.json.gz"), {
    version: "1.0.0",
    source: "test",
    runes: [
      {
        name: "Legacy of Greentusk",
        zh_cn: "",
        zh_tw: "",
        kind: "Rune",
        is_socket_bound: false,
        req_level: 1,
        slots: {
          shield: {
            kind: "Rune",
            req_level: 1,
            is_socket_bound: false,
            stats: ["+10 Armour"],
            bonded: [],
          },
        },
      },
    ],
    emotions: [
      {
        short: "Ire",
        legacy_name: "Distilled Ire",
        live_name: "Liquid Ire",
        metadata_id: "Metadata/Items/LiquidIre",
        tier_level: 1,
        zh_cn: "",
        zh_tw: "",
      },
    ],
    excluded_jewel_emotions: [],
    instills: [
      { node_id: 1001, name: "Storm", zh_cn: "", recipe: ["Ire", "Ire", "Ire"], stats: [] },
    ],
    gold_respec_prices: [10],
    spirit_supports: [
      {
        name: "Puppet Master I",
        skill_id: "SupportPuppetI",
        spirit_cost: 15,
        zh_cn: "",
        downgrade_to: null,
      },
    ],
  });
  writeGz(path.join(dataDir, "wegame_runes_gems.json.gz"), {
    version: "1.0.0",
    source: "test",
    bases: ["Bastard Sword"],
    runes: [["Legacy of Greentusk", "绿獠牙之遗产", "传承．绿獠牙"]],
    gems: [
      [
        "Cloak of Darkness",
        0,
        "GemCoD",
        "CloakOfDarknessPlayer",
        "CloakOfDarkness",
        0,
        "黑暗斗篷",
        "",
      ],
      ["Corrosion", 1, "GemCor", "SupportCorrosionPlayer", "Corrosion", 0, "腐蚀", "衰敗"],
      ["Decay", 1, "GemDec", "SupportDecayPlayer", "Decay", 0, "朽坏", ""],
      ["Elemental Penetration", 1, "GemEP", "SupportElePenPlayer", "ElePen", 0, "元素穿透", ""],
      ["Puppet Master I", 1, "GemPM1", "SupportPuppetI", "PuppetI", 0, "傀儡大师 I", "傀儡大師 I"],
    ],
  });
  writeGz(path.join(dataDir, "wegame_cn_stat_patch.json.gz"), {
    schema_version: 1,
    patch: "1.0.0",
    source: "test",
    max_placeholders: 1,
    stat_count: 1,
    multiline_count: 0,
    rejected_multi_hash_count: 0,
    templates: { "生命上限 +#": "+# to maximum Life" },
    zh_to_unique: { 死亡之聲: "Death Articulated" },
  });

  // Minimal PoB2 Lua files
  fs.writeFileSync(
    path.join(pob2Dir, "Data", "Bases", "coin.lua"),
    `local itemBases = ...\nitemBases["Prospero's Coin"] = {\n\ttype = "Prospero's Coin",\n\ttags = { default = true },\n}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(pob2Dir, "Data", "Uniques", "amulet.lua"),
    `return {\n[[\nBlood Price\nSolar Amulet\n]],\n[[\nDeathrattle\nSolar Amulet\n]],\n}\n`,
    "utf8",
  );

  writeMockZhPackFiles(zhDir);
  return { root, dataDir, zhDir, pob2Dir };
}

describe("PobTools-zh non-regressive SSOT absorption", () => {
  it("absorbs data-30 bases, craft l10n, gems, runes, spirit supports, and uniques while enforcing collision & PoE1 suffix guards", () => {
    const sb = makeMinimalSandbox();
    try {
      const report = absorbPobToolsZhPack({
        assetsDataDir: sb.dataDir,
        zhDir: sb.zhDir,
        pob2Dir: sb.pob2Dir,
        write: true,
      });

      assert.equal(report.wroteFiles, true);
      assert.deepEqual(report.enBases.added, ["Prospero's Coin"]);
      assert.equal(report.craftL10n.addedZhToBase, 2); // 半手劍 + 普洛斯彼羅之幣
      assert.equal(report.craftL10n.addedZhStatTemplates, 2); // # 最大生命 + # 護甲 (rich link rejected)
      assert.equal(report.wegameRunesGems.gemsFilledTw, 1); // Cloak of Darkness
      assert.equal(report.wegameRunesGems.gemsSkippedSuffixOrCollision, 2); // Decay collision + ElePen suffix
      assert.equal(
        report.wegameRunesGems.foldedCollisionsAfter,
        report.wegameRunesGems.foldedCollisionsBefore,
      );
      assert.equal(report.runeInstillCatalog.runesTwAfter, 1);
      assert.equal(report.runeInstillCatalog.runesCnAfter, 1); // back-synced from wegame_runes_gems
      assert.equal(report.runeInstillCatalog.spiritSupportsCnAfter, 1); // back-synced from wegame_runes_gems
      assert.equal(report.runeInstillCatalog.emotionsCnFilled, 1);
      assert.equal(report.runeInstillCatalog.emotionsTwFilled, 1);
      assert.equal(report.runeInstillCatalog.instillsCnFilled, 1);
      assert.equal(report.wegameCnStatPatch.addedTwUniques, 1); // Blood Price only
      assert.equal(report.wegameCnStatPatch.skippedConflictOrAmbiguous, 1); // Deathrattle conflict

      const enBases = EnBasesDocSchema.parse(
        readGz(path.join(sb.dataDir, "poe2_en_bases.json.gz")),
      );
      assert.ok(Object.hasOwn(enBases, "Prospero's Coin"));

      const craft = CraftL10nDocSchema.parse(
        readGz(path.join(sb.dataDir, "poe2_craft_l10n.json.gz")),
      );
      assert.equal(craft.zh_to_base.半手劍, "Bastard Sword");
      assert.equal(craft.zh_to_base.普洛斯彼羅之幣, "Prospero's Coin");
      assert.equal(craft.zh_to_base.混种剑, "Bastard Sword");
      assert.equal(craft.zh_stat_templates["# 護甲"], "+# to Armour");
      assert.equal(Object.hasOwn(craft.zh_stat_templates, "[Tag|標籤] #{0} 閃避"), false);

      const wegame = WegameRunesGemsDocSchema.parse(
        readGz(path.join(sb.dataDir, "wegame_runes_gems.json.gz")),
      );
      assert.deepEqual(wegame.bases, ["Bastard Sword", "Prospero's Coin"]);
      const byGem = new Map(wegame.gems.map((g) => [g[0], g]));
      assert.equal(byGem.get("Cloak of Darkness")?.[6], "黑暗斗篷"); // preserved existing CN
      assert.equal(byGem.get("Cloak of Darkness")?.[7], "影蔽防护"); // filled & folded TW
      assert.equal(byGem.get("Decay")?.[7], ""); // collision skipped
      assert.equal(byGem.get("Elemental Penetration")?.[7], ""); // PoE1 suffix skipped

      const catalog = RuneInstillCatalogDocSchema.parse(
        readGz(path.join(sb.dataDir, "rune_instill_catalog.json.gz")),
      );
      assert.equal(catalog.runes[0]?.zh_tw, "傳承．綠獠牙");
      assert.equal(catalog.runes[0]?.zh_cn, "绿獠牙之遗产");
      assert.deepEqual(Object.keys(catalog.runes[0]?.slots ?? {}), ["shield"]); // slots preserved
      assert.equal(catalog.spirit_supports[0]?.zh_cn, "傀儡大师 I");

      const patch = WegameCnStatPatchDocSchema.parse(
        readGz(path.join(sb.dataDir, "wegame_cn_stat_patch.json.gz")),
      );
      assert.equal(patch.zh_to_unique.血之代價, "Blood Price");
      assert.equal(patch.zh_to_unique.死亡之聲, "Death Articulated"); // existing preserved
      assert.equal(Object.hasOwn(patch.zh_to_unique, "流放1专属"), false); // PoE1 excluded
    } finally {
      fs.rmSync(sb.root, { recursive: true, force: true });
    }
  });

  it("fails closed before writing when total assets/data bytes exceed budget and validates CLI flags strictly", () => {
    const sb = makeMinimalSandbox();
    try {
      assert.throws(
        () =>
          absorbPobToolsZhPack({
            assetsDataDir: sb.dataDir,
            zhDir: sb.zhDir,
            write: true,
            bundleBudgetBytes: 64,
          }),
        /BLOCK_FATAL: Absorbed assets\/data total/,
      );

      assert.throws(
        () => parseAbsorbZhPackArgs(["--zh-dir", sb.zhDir, "--zh-dir", sb.zhDir]),
        /Duplicate flag/,
      );
      assert.throws(
        () => parseAbsorbZhPackArgs(["--zh-dir", sb.zhDir, "extra"]),
        /Unexpected positional/,
      );
      assert.equal(runAbsorbZhPackCli([]), 1);
      assert.equal(
        runAbsorbZhPackCli([
          "--zh-dir",
          sb.zhDir,
          "--assets-dir",
          sb.dataDir,
          "--dry-run",
          "--json",
        ]),
        0,
      );
    } finally {
      fs.rmSync(sb.root, { recursive: true, force: true });
    }
  });
});
