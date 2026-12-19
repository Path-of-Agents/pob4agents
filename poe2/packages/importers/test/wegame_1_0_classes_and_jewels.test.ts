// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { validateBuildXml } from "@pob4agents/game-data";
import { locatePoe2Assets, parseJewelSlotsFromLua } from "@pob4agents/lua-bridge";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { buildWeGameConvertOptionsFromEngine } from "../src/build_import/wegame/engine_options.js";
import { PASSIVE_JEWEL_SLOTS_1_0 } from "../src/build_import/wegame/jewel_slots_1_0.js";
import {
  CLASS_SPECS,
  CLASS_ZH_TO_EN,
  PASSIVE_JEWEL_SLOTS,
  resolveClassSpecPure,
} from "../src/build_import/wegame/tables.js";

const WEGAME_1_0_CLASS_CASES: ReadonlyArray<{
  readonly raw: string;
  readonly className: string;
  readonly ascendancyName: string;
  readonly classId: number;
  readonly ascendId: number;
  readonly internalId: string;
}> = [
  {
    raw: "决斗者",
    className: "Duelist",
    ascendancyName: "",
    classId: 3,
    ascendId: 0,
    internalId: "",
  },
  {
    raw: "决斗",
    className: "Duelist",
    ascendancyName: "",
    classId: 3,
    ascendId: 0,
    internalId: "",
  },
  {
    raw: "武器大师",
    className: "Duelist",
    ascendancyName: "Master at Arms",
    classId: 3,
    ascendId: 1,
    internalId: "Duelist1",
  },
  {
    raw: "武器大師",
    className: "Duelist",
    ascendancyName: "Master at Arms",
    classId: 3,
    ascendId: 1,
    internalId: "Duelist1",
  },
  {
    raw: "万兵之主",
    className: "Duelist",
    ascendancyName: "Master at Arms",
    classId: 3,
    ascendId: 1,
    internalId: "Duelist1",
  },
  {
    raw: "骑士",
    className: "Duelist",
    ascendancyName: "Knight",
    classId: 3,
    ascendId: 2,
    internalId: "Duelist2",
  },
  {
    raw: "騎士",
    className: "Duelist",
    ascendancyName: "Knight",
    classId: 3,
    ascendId: 2,
    internalId: "Duelist2",
  },
  { raw: "暗影", className: "Shadow", ascendancyName: "", classId: 4, ascendId: 0, internalId: "" },
  {
    raw: "暗影刺客",
    className: "Shadow",
    ascendancyName: "",
    classId: 4,
    ascendId: 0,
    internalId: "",
  },
  {
    raw: "刺客",
    className: "Shadow",
    ascendancyName: "Assassin",
    classId: 4,
    ascendId: 1,
    internalId: "Shadow1",
  },
  {
    raw: "潜行者",
    className: "Shadow",
    ascendancyName: "Infiltrator",
    classId: 4,
    ascendId: 2,
    internalId: "Shadow2",
  },
  {
    raw: "潛行者",
    className: "Shadow",
    ascendancyName: "Infiltrator",
    classId: 4,
    ascendId: 2,
    internalId: "Shadow2",
  },
  {
    raw: "驱炎使",
    className: "Witch",
    ascendancyName: "Infernalist",
    classId: 1,
    ascendId: 1,
    internalId: "Witch1",
  },
  {
    raw: "命源法师",
    className: "Witch",
    ascendancyName: "Blood Mage",
    classId: 1,
    ascendId: 2,
    internalId: "Witch2",
  },
  {
    raw: "奇塔弗匠师",
    className: "Warrior",
    ascendancyName: "Smith of Kitava",
    classId: 6,
    ascendId: 3,
    internalId: "Warrior3",
  },
  {
    raw: "古灵使徒",
    className: "Mercenary",
    ascendancyName: "Gemling Legionnaire",
    classId: 9,
    ascendId: 3,
    internalId: "Mercenary3",
  },
  {
    raw: "武圣",
    className: "Monk",
    ascendancyName: "Martial Artist",
    classId: 10,
    ascendId: 1,
    internalId: "Monk1",
  },
  {
    raw: "灵魂行者",
    className: "Huntress",
    ascendancyName: "Spirit Walker",
    classId: 8,
    ascendId: 2,
    internalId: "Huntress2",
  },
  {
    raw: "夏乌拉追随者",
    className: "Monk",
    ascendancyName: "Acolyte of Chayula",
    classId: 10,
    ascendId: 3,
    internalId: "Monk3",
  },
  {
    raw: "古靈軍團",
    className: "Mercenary",
    ascendancyName: "Gemling Legionnaire",
    classId: 9,
    ascendId: 3,
    internalId: "Mercenary3",
  },
];

function makeWeGameBundle(
  className: string,
  extra: {
    readonly nodes?: readonly number[];
    readonly jewelData?: readonly Record<string, unknown>[];
    readonly treeVersion?: string;
  } = {},
): Record<string, unknown> {
  return {
    format: "wegame",
    version: 1,
    role: {
      level: 92,
      class_name: className,
    },
    talent_tree: {
      hashes: extra.nodes ?? [50986, 62386],
      specialisations: {},
      skill_overrides: {},
      quest_stats: [],
      ...(extra.treeVersion !== undefined ? { tree_version: extra.treeVersion } : {}),
    },
    equipments: [],
    skills: [],
    jewel_data: extra.jewelData !== undefined ? JSON.stringify(extra.jewelData) : "[]",
  };
}

function createMockOverlayEngine(root: string): string {
  const gameDir = path.join(root, "PoE2");
  const td05 = path.join(gameDir, "TreeData", "0_5");
  fs.mkdirSync(td05, { recursive: true });
  fs.mkdirSync(path.join(gameDir, "Classes"), { recursive: true });
  fs.mkdirSync(path.join(root, "Data", "bridge"), { recursive: true });
  fs.writeFileSync(path.join(gameDir, "Launch.lua"), "-- mock\n", "utf8");
  fs.writeFileSync(path.join(gameDir, "GameVersions.lua"), "-- mock\n", "utf8");
  fs.writeFileSync(path.join(gameDir, "Classes", "PassiveTree.lua"), "-- mock\n", "utf8");
  fs.writeFileSync(path.join(td05, "tree.lua"), "return { nodes = {} }\n", "utf8");
  return root;
}

describe("WeGame 1.0 class specs, CN/TW aliases, and 68-slot passive tree jewels", () => {
  it("resolves all 1.0 Duelist/Shadow and CN/TW official class/ascendancy names offline", () => {
    assert.equal(CLASS_SPECS.length, 37);

    for (const tc of WEGAME_1_0_CLASS_CASES) {
      const spec = resolveClassSpecPure(tc.raw);
      assert.ok(spec !== null, `expected class spec for '${tc.raw}'`);
      assert.equal(spec.className, tc.className, tc.raw);
      assert.equal(spec.ascendancyName, tc.ascendancyName, tc.raw);
      assert.equal(spec.classId, tc.classId, tc.raw);
      assert.equal(spec.ascendId, tc.ascendId, tc.raw);
      assert.equal(spec.ascendancyInternalId, tc.internalId, tc.raw);
    }

    // Prototype-chain defense
    assert.equal(resolveClassSpecPure("toString"), null);
    assert.equal(resolveClassSpecPure("__proto__"), null);
    assert.equal(resolveClassSpecPure("constructor"), null);

    // Offline XML conversion defaults Duelist/Shadow to treeVersion="1_0" and passes validation
    for (const sample of [
      { raw: "武器大师", classId: 3, ascendId: 1, className: "Duelist", asc: "Master at Arms" },
      { raw: "万兵之主", classId: 3, ascendId: 1, className: "Duelist", asc: "Master at Arms" },
      { raw: "骑士", classId: 3, ascendId: 2, className: "Duelist", asc: "Knight" },
      { raw: "刺客", classId: 4, ascendId: 1, className: "Shadow", asc: "Assassin" },
      { raw: "潜行者", classId: 4, ascendId: 2, className: "Shadow", asc: "Infiltrator" },
    ]) {
      const res = convertWeGameBundleToPob2Xml(makeWeGameBundle(sample.raw));
      validateBuildXml(res.xml, { expectedGame: "poe2" });
      assert.equal(res.className, sample.className);
      assert.equal(res.ascendancyName, sample.asc);
      assert.ok(res.xml.includes('treeVersion="1_0"'), sample.raw);
      assert.ok(res.xml.includes(`classId="${sample.classId}"`), sample.raw);
      assert.ok(res.xml.includes(`ascendClassId="${sample.ascendId}"`), sample.raw);
    }

    // CLASS_ZH_TO_EN derived from L0 dictionary includes all 10 classes / 27 ascendancies CN/TW names & aliases
    assert.equal(CLASS_ZH_TO_EN.驱炎使, "Infernalist");
    assert.equal(CLASS_ZH_TO_EN.命源法师, "Blood Mage");
    assert.equal(CLASS_ZH_TO_EN.奇塔弗匠师, "Smith of Kitava");
    assert.equal(CLASS_ZH_TO_EN.古灵使徒, "Gemling Legionnaire");
    assert.equal(CLASS_ZH_TO_EN.武圣, "Martial Artist");
    assert.equal(CLASS_ZH_TO_EN.灵魂行者, "Spirit Walker");
    assert.equal(CLASS_ZH_TO_EN.塑时术师, "Chronomancer");
    assert.equal(CLASS_ZH_TO_EN.瓦拉煞的门徒, "Disciple of Varashta");
    assert.equal(CLASS_ZH_TO_EN.武器大师, "Master at Arms");
    assert.equal(CLASS_ZH_TO_EN.万兵之主, "Master at Arms");
    assert.equal(CLASS_ZH_TO_EN.骑士, "Knight");
    assert.equal(CLASS_ZH_TO_EN.刺客, "Assassin");
    assert.equal(CLASS_ZH_TO_EN.潜行者, "Infiltrator");
    assert.equal(CLASS_ZH_TO_EN.古靈軍團, "Gemling Legionnaire");

    // Offline (zero engineDir) 1.0 bundle resolves PassiveJewel_45 via bundled 68-slot 1.0 jewel table
    const offline10Bundle = makeWeGameBundle("武器大师", {
      nodes: [50986, 62386, 42747],
      jewelData: [
        {
          socket_id: "PassiveJewel_45",
          jewel: {
            id: "Metadata/Items/Jewels/JewelStr",
            name: "红玉",
            display_name: "Offline Ruby",
            rarity: 2,
            explicitMods: ["+10 to Strength"],
          },
        },
      ],
    });
    const offline10Res = convertWeGameBundleToPob2Xml(offline10Bundle);
    validateBuildXml(offline10Res.xml, { expectedGame: "poe2" });
    assert.equal(offline10Res.stats.jewels, 1);
    assert.ok(offline10Res.xml.includes('treeVersion="1_0"'));
    assert.ok(offline10Res.xml.includes('<Socket nodeId="42747" itemId="1"/>'));
    assert.equal(
      offline10Res.warnings.some((w) => w.includes("Unknown jewel socket: PassiveJewel_45")),
      false,
    );

    const offlineOpts10 = buildWeGameConvertOptionsFromEngine({ treeVersion: "1_0" });
    assert.equal(offlineOpts10.jewelSlots?.[45], 42747);
  });

  it("discovers 1_0 overlay tree specs and all 68 jewelSlots (incl. PassiveJewel_45) dynamically", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-wegame-1_0-"));
    try {
      const mockEngineDir = createMockOverlayEngine(path.join(tmp, "engine"));
      const cacheDir = path.join(tmp, "cache");
      const assets = locatePoe2Assets();
      const opts = buildWeGameConvertOptionsFromEngine({
        engineDir: mockEngineDir,
        env: {
          ...process.env,
          POB2_ASSETS_DIR: assets.assetsRoot,
          POB2_CACHE_DIR: cacheDir,
        },
      });

      assert.equal(opts.treeVersion, "1_0");
      assert.ok(opts.extraClassSpecs !== undefined && opts.extraClassSpecs.length >= 37);
      const jewelSlots = opts.jewelSlots;
      assert.ok(jewelSlots !== undefined);
      const slotIndices = Object.keys(jewelSlots)
        .map((k) => Number.parseInt(k, 10))
        .sort((a, b) => a - b);
      assert.equal(slotIndices.length, 68);
      assert.equal(slotIndices[0], 0);
      assert.equal(slotIndices[slotIndices.length - 1], 67);
      const slot45NodeId = jewelSlots[45];
      assert.ok(typeof slot45NodeId === "number" && slot45NodeId > 0);

      const bundle = makeWeGameBundle("武器大师", {
        nodes: [50986, 62386, slot45NodeId],
        jewelData: [
          {
            socket_id: "PassiveJewel_45",
            jewel: {
              id: "Metadata/Items/Jewels/JewelStr",
              name: "红玉",
              display_name: "Test Ruby",
              rarity: 2,
              explicitMods: ["+10 to Strength"],
            },
          },
        ],
      });

      const converted = convertWeGameBundleToPob2Xml(bundle, opts);
      validateBuildXml(converted.xml, { expectedGame: "poe2" });
      assert.equal(converted.className, "Duelist");
      assert.equal(converted.ascendancyName, "Master at Arms");
      assert.equal(converted.stats.jewels, 1);
      assert.ok(converted.xml.includes('treeVersion="1_0"'));
      assert.ok(converted.xml.includes('classId="3"'));
      assert.ok(converted.xml.includes('ascendClassId="1"'));
      assert.ok(converted.xml.includes(`<Socket nodeId="${slot45NodeId}" itemId="1"/>`));
      assert.equal(
        converted.warnings.some((w) => w.includes("Unknown jewel socket: PassiveJewel_45")),
        false,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps static 68-slot PASSIVE_JEWEL_SLOTS_1_0 aligned with tree_1_0.lua.gz and warns on explicit 0_5 + 1.0 class", () => {
    const assets = locatePoe2Assets();
    const luaText = zlib
      .gunzipSync(fs.readFileSync(path.join(assets.dataDir, "tree_1_0.lua.gz")))
      .toString("utf8");
    const parsedSlots = parseJewelSlotsFromLua(luaText);
    assert.equal(parsedSlots.size, 68);
    const fromLua: Record<number, number> = {};
    for (const [idx, nodeId] of parsedSlots.entries()) {
      fromLua[idx] = nodeId;
    }
    const mergedStatic: Record<number, number> = {
      ...PASSIVE_JEWEL_SLOTS,
      ...PASSIVE_JEWEL_SLOTS_1_0,
    };
    assert.deepEqual(mergedStatic, fromLua);
    assert.deepEqual(PASSIVE_JEWEL_SLOTS_1_0, fromLua);

    // Explicit treeVersion: "0_5" with 1.0 classes (Duelist=3, Shadow=4) emits conflict warning without throwing
    for (const [rawClass, expectedClass] of [
      ["武器大师", "Duelist"],
      ["刺客", "Shadow"],
    ] as const) {
      const explicit05 = convertWeGameBundleToPob2Xml(makeWeGameBundle(rawClass), {
        treeVersion: "0_5",
      });
      assert.equal(explicit05.className, expectedClass);
      assert.ok(explicit05.xml.includes('treeVersion="0_5"'));
      assert.ok(
        explicit05.warnings.some(
          (w) => w.includes("Explicit treeVersion '0_5'") && w.includes(expectedClass),
        ),
        `Expected explicit 0_5 conflict warning for ${expectedClass}`,
      );

      // Auto-derived 1_0 does NOT emit the explicit 0_5 conflict warning
      const auto10 = convertWeGameBundleToPob2Xml(makeWeGameBundle(rawClass));
      assert.equal(
        auto10.warnings.some((w) => w.includes("Explicit treeVersion '0_5'")),
        false,
      );
    }
  });
});
