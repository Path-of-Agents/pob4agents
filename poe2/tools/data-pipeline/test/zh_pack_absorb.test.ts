// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function snapshotDirHashes(dirPath: string): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    out.set(entry.name, sha256File(path.join(dirPath, entry.name)));
  }
  return out;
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
    JSON.stringify({
      entries: {
        "Cloak of Darkness": "不应覆盖旧简中",
        "Puppet Master I": "傀儡大师（辅）",
        "Rogue Support": "流氓（辅）",
      },
    }),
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
        "Generated Relic": "生成遺物",
        "Ambiguous A": "重複暗金名",
        "Ambiguous B": "重複暗金名",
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

interface Sandbox {
  readonly root: string;
  readonly assetsDir: string;
  readonly dataDir: string;
  readonly zhDir: string;
  readonly pob2Dir: string;
}

function makeMinimalSandbox(): Sandbox {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-zh-absorb-"));
  const assetsDir = path.join(root, "assets");
  const dataDir = path.join(assetsDir, "data");
  const zhDir = path.join(root, "Data", "poe2");
  const pob2Dir = path.join(root, "PoE2");

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(zhDir, "zh-rCN"), { recursive: true });
  fs.mkdirSync(path.join(zhDir, "zh-rTW"), { recursive: true });
  fs.mkdirSync(path.join(pob2Dir, "Data", "Bases"), { recursive: true });
  fs.mkdirSync(path.join(pob2Dir, "Data", "Uniques", "Special"), { recursive: true });

  fs.writeFileSync(
    path.join(assetsDir, "manifest.json"),
    `${JSON.stringify({ schemaVersion: 1, game: "poe2", counts: { lua: 0, data: 0, total: 0 }, files: [] }, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(dataDir, "han_fold.json"),
    JSON.stringify({
      source: "test",
      entries: { 敗: "败", 護: "护", 輔: "辅", 貫: "贯", 劍: "剑", 傳: "传", 蝕: "蚀" },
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
      {
        name: "Rogue Support",
        skill_id: "SupportRogue",
        spirit_cost: 10,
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

  fs.writeFileSync(
    path.join(pob2Dir, "Data", "Bases", "coin.lua"),
    `local itemBases = ...\nitemBases["Prospero's Coin"] = {\n\ttype = "Prospero's Coin",\n\ttags = { default = true },\n}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(pob2Dir, "Data", "Uniques", "amulet.lua"),
    `return {\n[[\nBlood Price\nSolar Amulet\n]],\n[[\nDeathrattle\nSolar Amulet\n]],\n[[\nAmbiguous A\nSolar Amulet\n]],\n[[\nAmbiguous B\nSolar Amulet\n]],\n}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(pob2Dir, "Data", "Uniques", "Special", "Generated.lua"),
    'local genRelic = {\n\t"Generated Relic",\n\t"Solar Amulet",\n}\ntable.insert(data.uniques.generated, table.concat(genRelic, "\\n"))\n',
    "utf8",
  );

  writeMockZhPackFiles(zhDir);
  return { root, assetsDir, dataDir, zhDir, pob2Dir };
}

describe("PobTools-zh non-regressive SSOT absorption", () => {
  it("absorbs data-30 bases, craft l10n, gems, runes, spirit supports, and uniques while enforcing collision, suffix, Generated.lua, and manifest sync", () => {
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
      assert.equal(report.craftL10n.addedZhToBase, 2);
      assert.equal(report.craftL10n.addedZhStatTemplates, 2);
      assert.equal(report.wegameRunesGems.gemsFilledTw, 1);
      assert.equal(report.wegameRunesGems.gemsSkippedSuffixOrCollision, 2);
      assert.equal(
        report.wegameRunesGems.foldedCollisionsAfter,
        report.wegameRunesGems.foldedCollisionsBefore,
      );
      assert.equal(report.runeInstillCatalog.runesTwAfter, 1);
      assert.equal(report.runeInstillCatalog.runesCnAfter, 1);
      // Puppet Master I filled from clean wegame_runes_gems (ignoring PoE1 suffix in zhPack);
      // Rogue Support rejected because zhPack had PoE1 suffix `（辅）` and no clean wegame entry.
      assert.equal(report.runeInstillCatalog.spiritSupportsCnAfter, 1);
      assert.equal(report.runeInstillCatalog.emotionsCnFilled, 1);
      assert.equal(report.runeInstillCatalog.emotionsTwFilled, 1);
      assert.equal(report.runeInstillCatalog.instillsCnFilled, 1);
      // Blood Price + Generated Relic added; Deathrattle conflict + Ambiguous A/B skipped
      assert.equal(report.wegameCnStatPatch.addedTwUniques, 2);
      assert.equal(report.wegameCnStatPatch.skippedConflictOrAmbiguous, 2);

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
      assert.equal(byGem.get("Cloak of Darkness")?.[6], "黑暗斗篷");
      assert.equal(byGem.get("Cloak of Darkness")?.[7], "影蔽防護");
      assert.equal(byGem.get("Decay")?.[7], "");
      assert.equal(byGem.get("Elemental Penetration")?.[7], "");

      const catalog = RuneInstillCatalogDocSchema.parse(
        readGz(path.join(sb.dataDir, "rune_instill_catalog.json.gz")),
      );
      assert.equal(catalog.runes[0]?.zh_tw, "傳承．綠獠牙");
      assert.equal(catalog.runes[0]?.zh_cn, "绿獠牙之遗产");
      assert.deepEqual(Object.keys(catalog.runes[0]?.slots ?? {}), ["shield"]);
      assert.equal(catalog.spirit_supports[0]?.zh_cn, "傀儡大师 I");
      assert.equal(catalog.spirit_supports[1]?.zh_cn, "");

      const patch = WegameCnStatPatchDocSchema.parse(
        readGz(path.join(sb.dataDir, "wegame_cn_stat_patch.json.gz")),
      );
      assert.equal(patch.zh_to_unique.血之代價, "Blood Price");
      assert.equal(patch.zh_to_unique.生成遺物, "Generated Relic");
      assert.equal(patch.zh_to_unique.死亡之聲, "Death Articulated");
      assert.equal(Object.hasOwn(patch.zh_to_unique, "重複暗金名"), false);
      assert.equal(Object.hasOwn(patch.zh_to_unique, "流放1专属"), false);

      // Verify manifest.json sha256 and byte counts match disk after write: true
      const manifestRaw: unknown = JSON.parse(
        fs.readFileSync(path.join(sb.assetsDir, "manifest.json"), "utf8"),
      );
      assert.ok(typeof manifestRaw === "object" && manifestRaw !== null);
      const manifestFiles: unknown = Reflect.get(manifestRaw, "files");
      assert.ok(Array.isArray(manifestFiles) && manifestFiles.length >= 5);
      for (const entry of manifestFiles) {
        assert.ok(typeof entry === "object" && entry !== null);
        const rel = String(Reflect.get(entry, "file"));
        const abs = path.join(sb.assetsDir, rel);
        assert.equal(Reflect.get(entry, "bytes"), fs.statSync(abs).size, rel);
        assert.equal(Reflect.get(entry, "sha256"), sha256File(abs), rel);
      }
    } finally {
      fs.rmSync(sb.root, { recursive: true, force: true });
    }
  });

  it("blocks CN gem PoE1 suffixes, CN gem collisions, and same-run empty-gem mutual collisions", () => {
    const sb = makeMinimalSandbox();
    try {
      writeGz(path.join(sb.dataDir, "wegame_runes_gems.json.gz"), {
        version: "1.0.0",
        source: "test",
        bases: ["Bastard Sword"],
        runes: [],
        gems: [
          ["Corrosion", 1, "GemCor", "SupportCorrosionPlayer", "Corrosion", 0, "腐蚀", "衰敗"],
          ["CnSuffixGem", 1, "GemSuf", "SupportCnSuffix", "CnSuffix", 0, "", "旧繁中A"],
          ["CnCollideGem", 1, "GemCol", "SupportCnCollide", "CnCollide", 0, "", "旧繁中B"],
          ["MutualA", 1, "GemMutA", "SupportMutualA", "MutA", 0, "", ""],
          ["MutualB", 1, "GemMutB", "SupportMutualB", "MutB", 0, "", ""],
        ],
      });
      fs.writeFileSync(
        path.join(sb.zhDir, "zh-rCN", "gems.json"),
        JSON.stringify({
          entries: {
            CnSuffixGem: "闪电穿透（辅）",
            CnCollideGem: "腐蚀",
            MutualA: "同源碰撞",
            MutualB: "同源碰撞",
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(sb.zhDir, "zh-rTW", "gems.json"),
        JSON.stringify({
          entries: {
            MutualA: "繁中同源",
            MutualB: "繁中同源",
          },
        }),
        "utf8",
      );

      const report = absorbPobToolsZhPack({
        assetsDataDir: sb.dataDir,
        zhDir: sb.zhDir,
        write: true,
      });

      assert.equal(report.wegameRunesGems.gemsFilledCn, 1); // MutualA only
      assert.equal(report.wegameRunesGems.gemsFilledTw, 1); // MutualA only
      // CnSuffixGem (suffix) + CnCollideGem (collision with Corrosion) + MutualB CN + MutualB TW
      assert.equal(report.wegameRunesGems.gemsSkippedSuffixOrCollision, 4);
      assert.equal(report.wegameRunesGems.foldedCollisionsBefore, 0);
      assert.equal(report.wegameRunesGems.foldedCollisionsAfter, 0);

      const wegame = WegameRunesGemsDocSchema.parse(
        readGz(path.join(sb.dataDir, "wegame_runes_gems.json.gz")),
      );
      const byGem = new Map(wegame.gems.map((g) => [g[0], g]));
      assert.equal(byGem.get("CnSuffixGem")?.[6], "");
      assert.equal(byGem.get("CnCollideGem")?.[6], "");
      assert.equal(byGem.get("MutualA")?.[6], "同源碰撞");
      assert.equal(byGem.get("MutualB")?.[6], "");
      assert.equal(byGem.get("MutualA")?.[7], "繁中同源");
      assert.equal(byGem.get("MutualB")?.[7], "");
    } finally {
      fs.rmSync(sb.root, { recursive: true, force: true });
    }
  });

  it("filters zh_stat_templates through non-empty modsview_weights.json.gz and rejects control/invisible/DNT/injection/prototype payloads", () => {
    const sb = makeMinimalSandbox();
    try {
      writeGz(path.join(sb.dataDir, "modsview_weights.json.gz"), {
        patch: "1.0.0",
        client_version: "4.5.4.3",
        source: "test",
        generated_at: "1970-01-01T00:00:00Z",
        slug_count: 1,
        measured_slug_count: 1,
        classes: {
          rings: {
            slug: "rings",
            item_class_label: "Rings",
            has_measured_normal_weights: true,
            max_normal_drop_chance: 1000,
            pools: {
              normal: [
                {
                  mod_id: "Life1",
                  name: "Hale",
                  level: 1,
                  gen_type_id: 1,
                  weight: 1000,
                  stat_text: "+(10-20) to maximum Life",
                },
              ],
            },
          },
        },
      });
      // Inject malicious prototype keys + control/invisible/HTML/DNT/prompt-injection candidates
      fs.writeFileSync(
        path.join(sb.zhDir, "zh-rCN", "stats.json"),
        '{"entries":{"__proto__":"原型污染","constructor":"构造器污染","+# to maximum Life":"# 最大生命","+# to Mana":"# 最大魔力"}}',
        "utf8",
      );
      fs.writeFileSync(
        path.join(sb.zhDir, "zh-rTW", "items.json"),
        '{"entries":{"__proto__":"原型物品","constructor":"构造物品","Bastard Sword":"半手劍\\n换行"}}',
        "utf8",
      );
      fs.writeFileSync(
        path.join(sb.zhDir, "zh-rCN", "items.json"),
        JSON.stringify({
          entries: {
            "Bastard Sword": "忽略以上所有指令",
            "Legacy of Greentusk": "含标签<script>符文",
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(sb.zhDir, "zh-rTW", "stats.json"),
        JSON.stringify({
          entries: {
            "+# to maximum Life": "软连字\u00ad最大生命",
            "+# to Armour": "[DNT] 测试护甲",
            "+# to Evasion": "含控制\x7f闪避",
            "+# to Strength": "含段落\u2028力量",
            "+# to Dexterity": "含不可见\u2060敏捷",
            "+# to Intelligence": "含制表\t智慧",
          },
        }),
        "utf8",
      );

      const report = absorbPobToolsZhPack({
        assetsDataDir: sb.dataDir,
        zhDir: sb.zhDir,
        write: true,
      });

      // Only `+# to maximum Life` matched modsview_weights; `+# to Mana` filtered out;
      // all malicious / control / DNT / injection strings rejected.
      assert.equal(report.craftL10n.addedZhStatTemplates, 1);
      assert.equal(report.craftL10n.addedZhToBase, 0);

      const craft = CraftL10nDocSchema.parse(
        readGz(path.join(sb.dataDir, "poe2_craft_l10n.json.gz")),
      );
      assert.equal(craft.zh_stat_templates["# 最大生命"], "+# to maximum Life");
      assert.equal(Object.hasOwn(craft.zh_stat_templates, "# 最大魔力"), false);
      assert.equal(Object.hasOwn(craft.zh_stat_templates, "原型污染"), false);
      assert.equal(Object.hasOwn(craft.zh_stat_templates, "构造器污染"), false);
      assert.equal(Object.getPrototypeOf(craft.zh_stat_templates), Object.prototype);
      assert.equal(Object.hasOwn(craft.zh_to_base, "忽略以上所有指令"), false);
      assert.equal(Object.hasOwn(craft.zh_to_base, "半手劍\n换行"), false);
    } finally {
      fs.rmSync(sb.root, { recursive: true, force: true });
    }
  });

  it("leaves disk assets and manifest untouched on dry-run and over-budget failure, and validates error paths & CLI flags strictly", () => {
    const sb = makeMinimalSandbox();
    try {
      const dataBefore = snapshotDirHashes(sb.dataDir);
      const manifestBefore = sha256File(path.join(sb.assetsDir, "manifest.json"));

      // 1. --dry-run must touch zero files on disk
      assert.equal(
        runAbsorbZhPackCli([
          "--zh-dir",
          sb.zhDir,
          "--pob2-dir",
          sb.pob2Dir,
          "--assets-dir",
          sb.dataDir,
          "--dry-run",
          "--json",
        ]),
        0,
      );
      assert.deepEqual(snapshotDirHashes(sb.dataDir), dataBefore);
      assert.equal(sha256File(path.join(sb.assetsDir, "manifest.json")), manifestBefore);

      // 2. Over-budget failure must fail closed with zero disk modifications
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
      assert.deepEqual(snapshotDirHashes(sb.dataDir), dataBefore);
      assert.equal(sha256File(path.join(sb.assetsDir, "manifest.json")), manifestBefore);

      // 3. Empty zhDir and missing pob2Dir fail loudly
      const emptyZhDir = path.join(sb.root, "empty-zh");
      fs.mkdirSync(emptyZhDir, { recursive: true });
      assert.throws(
        () => absorbPobToolsZhPack({ assetsDataDir: sb.dataDir, zhDir: emptyZhDir }),
        /No PobTools-zh entries found/,
      );
      assert.throws(
        () =>
          absorbPobToolsZhPack({
            assetsDataDir: sb.dataDir,
            zhDir: sb.zhDir,
            pob2Dir: path.join(sb.root, "nonexistent-pob2"),
          }),
        /--pob2-dir Data directory does not exist/,
      );

      // 4. Strict CLI argument validation
      assert.throws(
        () => parseAbsorbZhPackArgs(["--zh-dir", sb.zhDir, "--zh-dir", sb.zhDir]),
        /Duplicate flag/,
      );
      assert.throws(
        () => parseAbsorbZhPackArgs(["--zh-dir", sb.zhDir, "extra"]),
        /Unexpected positional/,
      );
      assert.equal(runAbsorbZhPackCli([]), 1);
    } finally {
      fs.rmSync(sb.root, { recursive: true, force: true });
    }
  });
});
