// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { listBudgetedDataFiles } from "../src/assets/ssot_staging.js";
import { buildCxCatalogAsset } from "../src/atlas/build_cx_catalog.js";
import {
  buildAtlasMastersAsset,
  buildAtlasTreeAsset,
  buildGenesisTreeAsset,
} from "../src/atlas/build_trees.js";
import {
  cleanPoe2dbStatText,
  extractPoe2dbCnTitle,
  hasAtlasTwBlacklist,
} from "../src/atlas/clean_text.js";
import {
  AtlasMastersAssetDocSchema,
  AtlasTreeAssetDocSchema,
  CxCatalogAssetDocSchema,
  GenesisTreeAssetDocSchema,
} from "../src/atlas/types.js";
import { buildHanScriptSets, findStrictTraditionalChars } from "../src/common/han_script.js";
import { loadHanFoldMap } from "../src/common/pobtools_zh.js";
import { TOTAL_BUNDLE_BUDGET_BYTES } from "../src/guards.js";

const POE2_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");
const DATA_DIR = path.join(POE2_ROOT, "assets", "data");
const ATLAS_COMBINED_BUDGET_BYTES = 70 * 1024;

function readGz(fileName: string): unknown {
  return JSON.parse(
    zlib.gunzipSync(fs.readFileSync(path.join(DATA_DIR, fileName))).toString("utf8"),
  );
}

describe("Atlas data-pipeline pure offline transforms", () => {
  const scriptSets = buildHanScriptSets(loadHanFoldMap(DATA_DIR));

  it("cleans poe2db stat HTML/keywords, strips nested/malformed tags, and preserves math comparisons", () => {
    const cleaned = cleanPoe2dbStatText(
      "Explosives wait for <span class='mod-value'>50</span>% of [Runic|Runic Monsters]<br>and drop &amp; [Waystone] &#99999999;",
    );
    assert.equal(
      cleaned,
      "Explosives wait for 50% of Runic Monsters / and drop & Waystone &#99999999;",
    );

    // Nested & malformed tags leave zero `<script` or residual tag openers
    const nested = cleanPoe2dbStatText("<scr<script>ipt>alert(1)</script><<script>script>ok");
    assert.ok(!nested.toLowerCase().includes("<script"));
    assert.ok(nested.includes("ok"));

    const unclosed = cleanPoe2dbStatText("Safe text <script src='evil'");
    assert.equal(unclosed, "Safe text");

    const encodedTag = cleanPoe2dbStatText("&lt;script&gt;bad&lt;/script&gt; &amp; &lt; 50%");
    assert.ok(!encodedTag.toLowerCase().includes("<script"));
    assert.ok(encodedTag.includes("& < 50%"));

    // Legitimate math comparisons must stay intact
    assert.equal(
      cleanPoe2dbStatText("Hits against Enemies with < 50% Life<br/>deal +20% Damage"),
      "Hits against Enemies with < 50% Life / deal +20% Damage",
    );
  });

  it("extracts official CN title from poe2db HTML and rejects Traditional/TW-blacklisted titles", () => {
    const okHtml = "<title>沼泽专精 - 流亡2编年史, Path of Exile Wiki cn</title>";
    assert.equal(extractPoe2dbCnTitle(okHtml, "Swamp Mastery", scriptSets), "沼泽专精");

    const tradHtml = "<title>沼澤專精 - 流亡2編年史</title>";
    assert.equal(extractPoe2dbCnTitle(tradHtml, "Swamp Mastery", scriptSets), "");

    const blHtml = "<title>裂痕精髓专精 - 流亡2编年史</title>";
    assert.equal(extractPoe2dbCnTitle(blHtml, "Breach Mastery", scriptSets), "");

    const enHtml = "<title>Swamp Mastery - PoE2DB</title>";
    assert.equal(extractPoe2dbCnTitle(enHtml, "Swamp Mastery", scriptSets), "");
  });

  it("builds Atlas, Genesis, Masters, and CX catalog deterministically from offline fixtures", () => {
    const atlasUs = {
      nodes: {
        root: { id: "root", connections: [] },
        "25703": {
          id: "AtlasGenericStart",
          name: "AtlasGenericStart",
          connections: [{ id: "100" }],
        },
        "100": {
          id: "TestMainNode",
          name: "Swamp Mastery",
          isKeystone: true,
          stats: ["Choose a bonus"],
          connections: [],
          variantEffects: [
            { effect: 12379, stats: ["30% chance Chaos Orbs drop as Exalted Orbs"] },
          ],
        },
        "18887": { id: "AtlasRitualStart", name: "AtlasRitualStart", connections: [] },
        "5477": { id: "AtlasBreachStart", name: "AtlasBreachStart", connections: [] },
        "30679": { id: "AtlasDeliriumStart", name: "AtlasDeliriumStart", connections: [] },
        "63227": { id: "AtlasAbyssStart", name: "AtlasAbyssStart", connections: [] },
        "14255": { id: "AtlasIncursionStart_", name: "AtlasIncursionStart_", connections: [] },
        "25844": { id: "AtlasExpeditionStart", name: "AtlasExpeditionStart", connections: [] },
      },
    };
    const atlasCn = {
      nodes: {
        "100": {
          id: "TestMainNode",
          name: "Swamp Mastery", // untranslated in raw JSON -> filled by extraCnNamesByEn
          stats: ["选择一个增益"],
          variantEffects: [{ effect: 12379, stats: ["30%几率混沌石掉落为崇高石"] }],
        },
      },
    };
    const builtAtlas = buildAtlasTreeAsset({
      usRaw: atlasUs,
      cnRaw: atlasCn,
      scriptSets,
      extraCnNamesByEn: new Map([["Swamp Mastery", "沼泽专精"]]),
    });
    assert.equal(builtAtlas.nodes.length, 8);
    const n100 = builtAtlas.nodes.find((n) => n.id === 100);
    assert.equal(n100?.nameCn, "沼泽专精");
    assert.equal(n100?.subtree, "main");
    assert.equal(n100?.variants?.[0]?.effectId, 12379);

    const genesisUs = {
      nodes: {
        "36599": {
          id: "BrequelTreeCurrencyStartNode",
          name: "Start",
          connections: [{ id: "11051" }],
        },
        "11051": { id: "BrequelTreeCurrencySlot", name: "Currency Womb", connections: [] },
        "57086": {
          id: "BrequelTreeAmuletsStartNode",
          name: "Start",
          connections: [{ id: "32459" }],
        },
        "32459": { id: "BrequelTreeAmuletsSlot", name: "Amulet Womb", connections: [] },
        "18050": { id: "BrequelTreeRingsStartNode", name: "Start", connections: [{ id: "37651" }] },
        "37651": { id: "BrequelTreeRingsSlot", name: "Ring Womb", connections: [] },
        "45302": { id: "BrequelTreeBeltsStartNode", name: "Start", connections: [{ id: "57610" }] },
        "57610": { id: "BrequelTreeBeltsSlot", name: "Belt Womb", connections: [] },
        "56403": {
          id: "BrequelTreeBreachstonesStartNode_",
          name: "Start",
          connections: [{ id: "51285" }],
        },
        "51285": { id: "BrequelTreeBreachstonesSlot", name: "Breachstone Womb", connections: [] },
      },
    };
    const builtGenesis = buildGenesisTreeAsset({
      usRaw: genesisUs,
      cnRaw: { nodes: {} },
      scriptSets,
    });
    assert.equal(builtGenesis.nodes.length, 10);

    const usMasterHtml =
      '<img src="https://cdn.poe2db.tw/image/Art/2DArt/SkillIcons/passives/AtlasMasters/JadoKeystone1.webp" /></div><div class="flex-grow-1 ms-2"><div class="d-flex justify-content-between">Trove Seekers <span>Jado\'s Spycraft T1</span></div><div class="magicitem">100% increased Rare Chests</div></div>';
    const cnMasterHtml =
      '<img src="https://cdn.poe2db.tw/image/Art/2DArt/SkillIcons/passives/AtlasMasters/JadoKeystone1.webp" /></div><div class="flex-grow-1 ms-2"><div class="d-flex justify-content-between">宝藏寻猎者 <span>贾多的间谍之道 T1</span></div><div class="magicitem">稀有宝箱数量提高 100%</div></div>';
    const builtMasters = buildAtlasMastersAsset({
      usHtml: usMasterHtml,
      cnHtml: cnMasterHtml,
      scriptSets,
    });
    assert.equal(builtMasters.nodes.length, 1);
    assert.equal(builtMasters.nodes[0]?.nameCn, "宝藏寻猎者");

    const builtCx = buildCxCatalogAsset({
      cxSnapshot: {
        markets: [
          {
            league: "Conquerors of Wraeclast",
            market_id:
              "Metadata/Items/Currency/CurrencyAddModToRare|Metadata/Items/Currency/CurrencyModValues",
          },
        ],
      },
      repoeBaseItems: {
        "Metadata/Items/Currency/CurrencyAddModToRare": { name: "Exalted Orb" },
        "Metadata/Items/Currency/CurrencyModValues": { name: "Divine Orb" },
      },
      intlStatic: {
        result: [
          {
            id: "Currency",
            entries: [
              { id: "exalted", text: "Exalted Orb" },
              { id: "divine", text: "Divine Orb" },
            ],
          },
        ],
      },
      cnStatic: {
        result: [
          {
            id: "Currency",
            entries: [
              { id: "exalted", text: "崇高石" },
              { id: "divine", text: "神圣石" },
            ],
          },
        ],
      },
      scriptSets,
    });
    assert.equal(builtCx.items.length, 2);
    assert.equal(builtCx.items.find((i) => i.key === "divine_orb")?.cn, "神圣石");
  });
});

describe("Shipped PoE2 1.0 Atlas assets integrity, size budget, and CN purity", () => {
  const scriptSets = buildHanScriptSets(loadHanFoldMap(DATA_DIR));

  it("satisfies <= 70 KB combined Atlas asset budget and < 2 MiB SEA assets/data budget", () => {
    const files = [
      "atlas_1_0.json.gz",
      "genesis_1_0.json.gz",
      "atlas_masters_1_0.json.gz",
      "cx_catalog_1_0.json.gz",
    ] as const;
    let combined = 0;
    for (const f of files) {
      const st = fs.statSync(path.join(DATA_DIR, f));
      assert.ok(st.size > 0, `Expected non-empty ${f}`);
      combined += st.size;
    }
    assert.ok(
      combined <= ATLAS_COMBINED_BUDGET_BYTES,
      `Combined 4 Atlas assets (${combined} B) exceed 70 KB (${ATLAS_COMBINED_BUDGET_BYTES} B)`,
    );

    const totalBudgeted = listBudgetedDataFiles(DATA_DIR).reduce((acc, f) => acc + f.size, 0);
    assert.ok(
      totalBudgeted < TOTAL_BUNDLE_BUDGET_BYTES,
      `Total assets/data (${totalBudgeted} B) exceeds SEA 2 MiB budget (${TOTAL_BUNDLE_BUDGET_BYTES} B)`,
    );
  });

  it("contains all 565 nodes (281 Atlas + 248 Genesis + 36 Masters), 47 variants, >= 671 CX items, and zero CN pollution", () => {
    const atlas = AtlasTreeAssetDocSchema.parse(readGz("atlas_1_0.json.gz"));
    const genesis = GenesisTreeAssetDocSchema.parse(readGz("genesis_1_0.json.gz"));
    const masters = AtlasMastersAssetDocSchema.parse(readGz("atlas_masters_1_0.json.gz"));
    const cx = CxCatalogAssetDocSchema.parse(readGz("cx_catalog_1_0.json.gz"));

    assert.equal(atlas.nodes.length, 281);
    assert.equal(atlas.subtrees.length, 7);
    assert.equal(atlas.nodes.filter((n) => (n.variants?.length ?? 0) > 0).length, 47);
    assert.equal(genesis.nodes.length, 248);
    assert.equal(genesis.branches.length, 5);
    assert.equal(masters.nodes.length, 36);
    assert.equal(atlas.nodes.length + genesis.nodes.length + masters.nodes.length, 565);
    assert.ok(cx.items.length >= 671, `Expected >= 671 CX items, got ${cx.items.length}`);

    const violations: string[] = [];
    const checkCn = (label: string, text: string): void => {
      if (text.length === 0) return;
      const trad = findStrictTraditionalChars(text, scriptSets);
      if (trad.length > 0) {
        violations.push(`${label} has Traditional Han [${trad.join("")}]: ${text}`);
      }
      if (hasAtlasTwBlacklist(text)) {
        violations.push(`${label} hits TW blacklist: ${text}`);
      }
    };

    for (const n of atlas.nodes) {
      checkCn(`atlas[${n.id}].nameCn`, n.nameCn);
      for (const s of n.statsCn) checkCn(`atlas[${n.id}].statsCn`, s);
      for (const v of n.variants ?? []) {
        for (const s of v.statsCn) checkCn(`atlas[${n.id}].var[${v.effectId}]`, s);
      }
    }
    for (const n of genesis.nodes) {
      checkCn(`genesis[${n.id}].nameCn`, n.nameCn);
      for (const s of n.statsCn) checkCn(`genesis[${n.id}].statsCn`, s);
    }
    for (const n of masters.nodes) {
      checkCn(`masters[${n.id}].nameCn`, n.nameCn);
      for (const s of n.statsCn) checkCn(`masters[${n.id}].statsCn`, s);
    }
    for (const item of cx.items) {
      checkCn(`cx[${item.key}].cn`, item.cn);
    }
    assert.deepEqual(violations, []);
  });
});
