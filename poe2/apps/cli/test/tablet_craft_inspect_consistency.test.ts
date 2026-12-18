// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { TabletInspectOutputSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

const CN_WEGAME_RARE_RITUAL_TABLET = [
  "物 品 类 别: 碑牌",
  "稀 有 度: 稀有",
  "Ritual Tablet",
  "驱灵仪式石板",
  "--------",
  "物品等级: 82",
  "--------",
  "地图包含 2 个额外的稀有宝箱",
  "地图包含精华的几率提高 85%",
  "地图拥有 2 个额外的随机词缀",
].join("\n");

const TW_RARE_RITUAL_TABLET = [
  "物 品 類 別: 碑牌",
  "稀 有 度: 稀有",
  "Ritual Tablet",
  "祭祀碑牌",
  "--------",
  "物品等級: 82",
  "--------",
  "地圖內含有額外的2個稀有箱子",
  "增加 85% 地圖內含有精髓的機率",
  "地圖有2個額外詞綴",
].join("\n");

const EN_RARE_BREACH_TABLET = [
  "Item Class: Tablet",
  "Rarity: Rare",
  "Rift Slate",
  "Breach Tablet",
  "--------",
  "Item Level: 82",
  "--------",
  "Monsters have 15% increased Effectiveness",
  "Map has 18% increased Monster Rarity",
  "Breaches in Map have 15% increased Pack Size",
  "Map has 2 additional random Modifiers",
].join("\n");

const CN_LOOKALIKE_RARE_RITUAL_TABLET = [
  "物品类别: 石板",
  "稀 有 度: 稀有",
  "驱灵仪式石板",
  "--------",
  "物品等级: 82",
  "--------",
  "怪物的强度提高 14%",
  "地图内魔法怪物数量提高 35%",
  "地图内驱灵祭坛再生怪物为魔法怪物的几率提高 50%",
  "地图拥有 2 个额外的随机词缀",
].join("\n");

describe("CLI tablet inspect, item inspect, and craft inspect P/S consistency", () => {
  it("produces identical prefix/suffix counts and open slots across tablet inspect, item inspect, and craft inspect for EN/TW/CN tablets", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tablet-craft-parity-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const cases = [
        {
          label: "CN WeGame Rare Ritual Tablet",
          text: CN_WEGAME_RARE_RITUAL_TABLET,
          expectedRealm: "cn",
          expectedP: 1,
          expectedS: 2,
          expectedOpenP: 1,
          expectedOpenS: 0,
        },
        {
          label: "TW Rare Ritual Tablet",
          text: TW_RARE_RITUAL_TABLET,
          expectedRealm: "tw",
          expectedP: 1,
          expectedS: 2,
          expectedOpenP: 1,
          expectedOpenS: 0,
        },
        {
          label: "EN Rare Breach Tablet with Breach Pack Size suffix",
          text: EN_RARE_BREACH_TABLET,
          expectedRealm: "intl",
          expectedP: 2,
          expectedS: 2,
          expectedOpenP: 0,
          expectedOpenS: 0,
        },
        {
          label: "CN Rare Ritual Tablet with Effectiveness + Magic Chance lookalike",
          text: CN_LOOKALIKE_RARE_RITUAL_TABLET,
          expectedRealm: "cn",
          expectedP: 2,
          expectedS: 2,
          expectedOpenP: 0,
          expectedOpenS: 0,
        },
      ] as const;

      for (const tc of cases) {
        const tabletRes = await captureCli(["tablet", "inspect", "--text", tc.text, "--json"], {
          env,
        });
        assert.equal(tabletRes.code, 0, `${tc.label} tablet inspect failed: ${tabletRes.stderr}`);
        const tabletObj = parseJsonObj(tabletRes.stdout);
        const parsedTablet = TabletInspectOutputSchema.parse(tabletObj);

        const craftRes = await captureCli(["craft", "inspect", "--text", tc.text, "--json"], {
          env,
        });
        assert.equal(craftRes.code, 0, `${tc.label} craft inspect failed: ${craftRes.stderr}`);
        const craftObj = parseJsonObj(craftRes.stdout);

        const itemRes = await captureCli(["item", "inspect", "--text", tc.text, "--json"], {
          env,
        });
        assert.equal(itemRes.code, 0, `${tc.label} item inspect failed: ${itemRes.stderr}`);
        const itemObj = parseJsonObj(itemRes.stdout);

        const craftPrefixes = Array.isArray(craftObj.prefixes) ? craftObj.prefixes : [];
        const craftSuffixes = Array.isArray(craftObj.suffixes) ? craftObj.suffixes : [];

        assert.equal(parsedTablet.realm, tc.expectedRealm, `${tc.label}: realm`);
        assert.equal(parsedTablet.prefixCount, tc.expectedP, `${tc.label}: tablet prefixCount`);
        assert.equal(parsedTablet.suffixCount, tc.expectedS, `${tc.label}: tablet suffixCount`);
        assert.equal(
          parsedTablet.openSlots.openPrefix,
          tc.expectedOpenP,
          `${tc.label}: tablet openPrefix`,
        );
        assert.equal(
          parsedTablet.openSlots.openSuffix,
          tc.expectedOpenS,
          `${tc.label}: tablet openSuffix`,
        );

        // Cross-command P/S and open-slot parity: tablet inspect === craft inspect === item inspect
        assert.equal(
          parsedTablet.prefixCount,
          craftPrefixes.length,
          `${tc.label}: tablet vs craft prefixCount`,
        );
        assert.equal(
          parsedTablet.suffixCount,
          craftSuffixes.length,
          `${tc.label}: tablet vs craft suffixCount`,
        );
        assert.equal(
          parsedTablet.openSlots.openPrefix,
          craftObj.openPrefixes,
          `${tc.label}: tablet vs craft openPrefixes`,
        );
        assert.equal(
          parsedTablet.openSlots.openSuffix,
          craftObj.openSuffixes,
          `${tc.label}: tablet vs craft openSuffixes`,
        );

        assert.equal(itemObj.delegatedTo, "tablet inspect", `${tc.label}: item inspect delegates`);
        assert.equal(
          itemObj.prefixCount,
          parsedTablet.prefixCount,
          `${tc.label}: item vs tablet P`,
        );
        assert.equal(
          itemObj.suffixCount,
          parsedTablet.suffixCount,
          `${tc.label}: item vs tablet S`,
        );

        // Slot-cap invariants on raw openSlots payload
        const openSlots = isRecord(tabletObj.openSlots) ? tabletObj.openSlots : null;
        assert.ok(openSlots !== null);
        const maxPrefix = typeof openSlots.maxPrefix === "number" ? openSlots.maxPrefix : -1;
        const maxSuffix = typeof openSlots.maxSuffix === "number" ? openSlots.maxSuffix : -1;
        assert.equal(maxPrefix, craftObj.maxPrefixes, `${tc.label}: maxPrefix matches craft`);
        assert.equal(maxSuffix, craftObj.maxSuffixes, `${tc.label}: maxSuffix matches craft`);
        assert.equal(
          parsedTablet.prefixCount + parsedTablet.openSlots.openPrefix,
          maxPrefix,
          `${tc.label}: prefixCount + openPrefix === maxPrefix`,
        );
        assert.equal(
          parsedTablet.suffixCount + parsedTablet.openSlots.openSuffix,
          maxSuffix,
          `${tc.label}: suffixCount + openSuffix === maxSuffix`,
        );
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("merges multi-line hybrid tablet mods into single slots and caps unclassified overflow with warnings", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tablet-hybrid-overflow-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      // Multi-line 2-line hybrid prefix (TowerAdditionalAzmeriWisp1) occupies 1 prefix slot identically in both commands.
      const enMagicHybridAzmeri = [
        "Item Class: Tablet",
        "Rarity: Magic",
        "Breach Tablet",
        "--------",
        "Item Level: 82",
        "--------",
        "% increased Quantity of Waystones found in Map",
        "Map contains 1 additional Azmeri Spirits",
      ].join("\n");
      const hybridTab = TabletInspectOutputSchema.parse(
        parseJsonObj(
          (
            await captureCli(["tablet", "inspect", "--text", enMagicHybridAzmeri, "--json"], {
              env,
            })
          ).stdout,
        ),
      );
      const hybridCraft = parseJsonObj(
        (await captureCli(["craft", "inspect", "--text", enMagicHybridAzmeri, "--json"], { env }))
          .stdout,
      );
      const hybridCraftP = Array.isArray(hybridCraft.prefixes) ? hybridCraft.prefixes : [];
      const hybridCraftS = Array.isArray(hybridCraft.suffixes) ? hybridCraft.suffixes : [];
      assert.equal(hybridTab.prefixCount, 1);
      assert.equal(hybridTab.suffixCount, 0);
      assert.equal(hybridTab.prefixCount, hybridCraftP.length);
      assert.equal(hybridTab.suffixCount, hybridCraftS.length);
      assert.equal(hybridTab.openSlots.openPrefix, 0);
      assert.equal(hybridTab.openSlots.openSuffix, 1);

      // 3-line hybrid suffix (TowerAdditionalShrine1) occupies strictly 1 suffix slot on a Magic tablet.
      const cnMagicShrine = [
        "物品类别: 石板",
        "稀有度: 魔法",
        "驱灵仪式石板",
        "--------",
        "物品等级: 82",
        "--------",
        "地图内怪物群规模降低 10%",
        "地图内找到的引路石数量提高 10%",
        "地图包含 1 个额外的神龛",
      ].join("\n");
      const shrineTab = TabletInspectOutputSchema.parse(
        parseJsonObj(
          (await captureCli(["tablet", "inspect", "--text", cnMagicShrine, "--json"], { env }))
            .stdout,
        ),
      );
      assert.equal(shrineTab.prefixCount, 0);
      assert.equal(shrineTab.suffixCount, 1);
      assert.equal(shrineTab.openSlots.openPrefix, 1);
      assert.equal(shrineTab.openSlots.openSuffix, 0);

      // 5 unclassified lines on a Rare tablet stay capped at 2P+2S and emit explicit overflow/unclassified warnings.
      const overflowRare = [
        "Item Class: Tablet",
        "Rarity: Rare",
        "Overflow Slate",
        "Ritual Tablet",
        "--------",
        "Unrecognized Future Mod A",
        "Unrecognized Future Mod B",
        "Unrecognized Future Mod C",
        "Unrecognized Future Mod D",
        "Unrecognized Future Mod E",
      ].join("\n");
      const overflowTab = TabletInspectOutputSchema.parse(
        parseJsonObj(
          (await captureCli(["tablet", "inspect", "--text", overflowRare, "--json"], { env }))
            .stdout,
        ),
      );
      assert.equal(overflowTab.prefixCount, 2);
      assert.equal(overflowTab.suffixCount, 2);
      assert.equal(overflowTab.openSlots.openPrefix, 0);
      assert.equal(overflowTab.openSlots.openSuffix, 0);
      assert.equal(overflowTab.unclassifiedModCount, 5);
      assert.equal(overflowTab.overflowModCount, 1);
      assert.ok(
        Array.isArray(overflowTab.warnings) &&
          overflowTab.warnings.some((w) => w.includes("[tablet-slot-overflow]")),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects PoE1 items/maps/scarabs in tablet inspect via --text, --file, and --clipboard with POE2-CROSS-GAME-BLOCK", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tablet-cross-game-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const poe1BodyArmour = [
        "Item Class: Body Armours",
        "Rarity: Rare",
        "SecretNameDoom Shroud",
        "Vaal Regalia",
        "--------",
        "Sockets: B-B-B-B-G-R",
        "--------",
        "Item Level: 86",
        "--------",
        "+14% chance to Suppress Spell Damage",
        "Shaper Item",
      ].join("\n");
      const poe1Map = [
        "Item Class: Maps",
        "Rarity: Rare",
        "Ruinous Trail",
        "Dunes Map",
        "--------",
        "Map Tier: 16",
        "Item Quantity: +95%",
        "--------",
        "Players have 60% less Recovery Rate of Life and Energy Shield",
      ].join("\n");
      const poe1Scarab = [
        "Item Class: Map Fragments",
        "Rarity: Normal",
        "Ambush Scarab of Containment",
        "--------",
        "Area contains many additional Strongboxes",
      ].join("\n");

      // --text rejects PoE1 gear, PoE1 map, and PoE1 scarab with rc=1 + POE2-CROSS-GAME-BLOCK.
      for (const [label, sample] of [
        ["PoE1 Vaal Regalia", poe1BodyArmour],
        ["PoE1 T16 Map", poe1Map],
        ["PoE1 Scarab", poe1Scarab],
      ] as const) {
        const res = await captureCli(["tablet", "inspect", "--text", sample, "--json"], { env });
        assert.equal(res.code, 1, `${label}: expected rc=1, got ${res.code} (${res.stdout})`);
        const body = parseJsonObj(res.stdout);
        assert.equal(body.ok, false, `${label}: ok`);
        assert.equal(body.code, "POE2-CROSS-GAME-BLOCK", `${label}: code`);
        assert.ok(isRecord(body.details) && body.details.detectedGame === "poe1", `${label}: game`);
      }

      // --file rejects PoE1 item text with rc=1 + POE2-CROSS-GAME-BLOCK.
      const poe1File = path.join(tmpDir, "poe1_item.txt");
      fs.writeFileSync(poe1File, poe1BodyArmour, "utf8");
      const fileRes = await captureCli(["tablet", "inspect", "--file", poe1File, "--json"], {
        env,
      });
      assert.equal(fileRes.code, 1, fileRes.stdout + fileRes.stderr);
      const fileBody = parseJsonObj(fileRes.stdout);
      assert.equal(fileBody.ok, false);
      assert.equal(fileBody.code, "POE2-CROSS-GAME-BLOCK");

      // --clipboard rejects PoE1 item & scarab text with rc=1 + POE2-CROSS-GAME-BLOCK and zero plaintext echo.
      for (const [label, sample, leakedTokens] of [
        ["PoE1 Vaal Regalia", poe1BodyArmour, ["SecretNameDoom Shroud", "Vaal Regalia"]],
        ["PoE1 Scarab", poe1Scarab, ["Ambush Scarab", "Map Fragments"]],
      ] as const) {
        const clipRes = await captureCli(["tablet", "inspect", "--clipboard", "--json"], {
          env,
          clipboardRunner: () => ({ status: 0, stdout: sample, stderr: "" }),
        });
        assert.equal(clipRes.code, 1, `${label}: ${clipRes.stdout}${clipRes.stderr}`);
        const clipBody = parseJsonObj(clipRes.stdout);
        assert.equal(clipBody.ok, false, `${label}: ok`);
        assert.equal(clipBody.code, "POE2-CROSS-GAME-BLOCK", `${label}: code`);
        assert.ok(
          isRecord(clipBody.details) && clipBody.details.trigger === "clipboard item",
          `${label}: expected details.trigger === 'clipboard item', got ${JSON.stringify(clipBody.details)}`,
        );
        const combined = `${clipRes.stdout}\n${clipRes.stderr}`;
        for (const tok of leakedTokens) {
          assert.equal(
            combined.includes(tok),
            false,
            `${label}: clipboard plaintext '${tok}' must never be echoed in cross-game errors`,
          );
        }
      }

      // Valid PoE2 tablet via --file and --clipboard still succeeds cleanly.
      const poe2File = path.join(tmpDir, "poe2_tablet.txt");
      fs.writeFileSync(poe2File, EN_RARE_BREACH_TABLET, "utf8");
      const okFile = await captureCli(["tablet", "inspect", "--file", poe2File, "--json"], { env });
      assert.equal(okFile.code, 0, okFile.stdout + okFile.stderr);
      assert.equal(parseJsonObj(okFile.stdout).canonicalBase, "Breach Tablet");

      const okClip = await captureCli(["tablet", "inspect", "--clipboard", "--json"], {
        env,
        clipboardRunner: () => ({ status: 0, stdout: EN_RARE_BREACH_TABLET, stderr: "" }),
      });
      assert.equal(okClip.code, 0, okClip.stdout + okClip.stderr);
      assert.equal(parseJsonObj(okClip.stdout).canonicalBase, "Breach Tablet");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
