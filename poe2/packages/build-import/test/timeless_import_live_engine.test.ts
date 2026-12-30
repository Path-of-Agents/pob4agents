// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import {
  createEmptyD2CoreEngineTables,
  loadD2CoreEngineTables,
} from "../src/build_import/d2core/engine_tables.js";
import { renderD2CoreItem } from "../src/build_import/d2core/items.js";
import { parseStatDescriptionsLua } from "../src/build_import/d2core/stat_describer.js";
import { renderWeGameItemText } from "../src/build_import/wegame/item_render.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

function resolveLiveEngineDir(): string {
  const envCandidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  const defaultCandidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      defaultCandidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    defaultCandidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME?.trim() ?? "";
    if (xdgData.length > 0) {
      defaultCandidates.push(path.join(xdgData, APP_DIR_NAME, "engine"));
    }
    defaultCandidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of [...envCandidates, ...defaultCandidates]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

// Connected 1_0 Monk path through attr 59538, 37688, 63659, socket 61834, and branch to 27417
const MONK_61834_NODES = [
  44683, 10364, 55342, 17248, 53960, 8975, 61196, 56045, 11604, 17088, 16387, 51741, 57821, 31765,
  59538, 34912, 4664, 43938, 37688, 34449, 27834, 63659, 61834, 62496, 8644, 27417,
] as const;

function wrapJewelInMonkXml(jewelText: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="10" ascendClassId="0" nodes="${MONK_61834_NODES.join(",")}">
      <Overrides>
        <AttributeOverride strNodes="59538" dexNodes="" intNodes=""/>
      </Overrides>
      <Sockets>
        <Socket nodeId="61834" itemId="3"/>
      </Sockets>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Quarterstaff Strike" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Staff
Wrapped Quarterstaff
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <Item id="3">${jewelText}
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Jewel 61834" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

function findTopologyNode(
  topo: Readonly<Record<string, unknown>>,
  nodeId: number,
): Readonly<Record<string, unknown>> | null {
  const nodes = ownValue(topo, "nodes");
  if (!Array.isArray(nodes)) return null;
  for (const item of nodes) {
    if (isRecord(item) && ownValue(item, "id") === nodeId) {
      return item;
    }
  }
  return null;
}

function readStatNum(res: Readonly<Record<string, unknown>>, key: string): number {
  const bag = isRecord(res.stats) ? res.stats : res;
  const v = ownValue(bag, key);
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

describe("WeGame CN and d2core Timeless Jewel end-to-end live PoB2 engine evaluation", () => {
  it("imports WeGame CN 被抑制 + rich links and d2core historic hashes into live PoB2 v0.28.1 with exact conquest, desecratedNodes, and Tribute", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    // 1. WeGame CN item (被抑制 + rich link + plain CN override name) -> translated PoB2 text
    const tr = new WeGameTranslator({
      zhToUnique: { 永生之恨: "Undying Hate" },
      zhToBase: { 永恒珠宝: "Timeless Jewel" },
    });
    const wgWarnings = new Set<string>();
    const wegameJewelText = renderWeGameItemText(
      {
        frameType: 3,
        name: "永生之恨",
        baseType: "永恒珠宝",
        jewelRadiusLabel: "Very Large",
        explicitMods: [
          "Limited to: 1 Historic",
          "Glorifying the defilement of 8205 souls in tribute to Amanamu",
          "Passives in radius are Conquered by the Abyssals",
          "{desecrated}一个被抑制的核心天赋技能变为 [AbyssJewelHistoricOverrideNotable_T_T_11|宏伟贡品]",
          "{desecrated}一个被抑制的核心天赋技能变为 短暂接触",
        ],
      },
      tr,
      wgWarnings,
      false,
    );
    assert.ok(
      wegameJewelText.includes(
        "{desecrated}One Conquered Notable Passive Skill becomes Grand Tribute",
      ),
    );
    assert.ok(
      wegameJewelText.includes(
        "{desecrated}One Conquered Notable Passive Skill becomes Ephemeral Contact",
      ),
    );

    // 2. d2core item (passive hash 57206 -> Grand Tribute + rich link Ephemeral Contact) -> PoB2 text
    const defaultTables = loadD2CoreEngineTables();
    const statDescIndex = parseStatDescriptionsLua(`return {
\t[8311]={
\t\t[1]={
\t\t\t[1]={
\t\t\t\t[1]={ k="passive_hash", v=1 },
\t\t\t\tlimit={ [1]={ [1]="#", [2]="#" } },
\t\t\t\ttext="One Conquered Notable Passive Skill becomes {0}"
\t\t\t}
\t\t},
\t\tstats={ [1]="local_historic_jewel_override_1_conquored_notable_to_passive_hash_1" }
\t},
}`);
    const d2Tables = createEmptyD2CoreEngineTables({
      baseByMetadata: new Map([
        ["metadata/items/jewels/jeweltimeless", { name: "Timeless Jewel", type: "Jewel" }],
      ]),
      uniqueNameById: new Map([["FourUniqueJewelUndyingHate", "Undying Hate"]]),
      statDescIndex,
      nodeNameByHash: defaultTables.nodeNameByHash,
    });
    const d2Warnings = new Set<string>();
    const d2Rendered = renderD2CoreItem(
      {
        base: "Metadata/Items/Jewels/JewelTimeless",
        unique: "FourUniqueJewelUndyingHate",
        rarity: "unique",
        mods: [
          {
            group: "desecrated",
            id: "HistoricNotable1",
            values: {
              local_historic_jewel_override_1_conquored_notable_to_passive_hash_1: 57206,
            },
          },
        ],
        sourceImport: {
          unparsedMods: [
            "Limited to: 1 Historic",
            "Radius: Very Large",
            "Glorifying the defilement of 8205 souls in tribute to Amanamu",
            "Passives in radius are Conquered by the Abyssals",
            "{desecrated}One Conquered Notable Passive Skill becomes [AbyssJewelHistoricOverrideNotable_T_T_1|Ephemeral Contact]",
            "Historic",
          ],
        },
      },
      d2Tables,
      d2Warnings,
    );
    assert.ok(d2Rendered !== null);
    assert.ok(
      d2Rendered.text.includes(
        "{desecrated}One Conquered Notable Passive Skill becomes Grand Tribute",
      ),
    );
    assert.ok(
      d2Rendered.text.includes(
        "{desecrated}One Conquered Notable Passive Skill becomes Ephemeral Contact",
      ),
    );

    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-import-live-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "timeless_import_live",
    });
    await client.start();
    try {
      for (const [label, itemText] of [
        ["wegame_cn", wegameJewelText],
        ["d2core", d2Rendered.text],
      ] as const) {
        await client.call(
          "import_code",
          { code: xmlToShareCode(wrapJewelInMonkXml(itemText)), mode: "replace" },
          30_000,
        );
        const topo = await client.call("get_tree_topology", { version: "1_0" }, 30_000);
        const n63659 = findTopologyNode(topo, 63659);
        const n37688 = findTopologyNode(topo, 37688);
        const n27417 = findTopologyNode(topo, 27417);
        const sock61834 = findTopologyNode(topo, 61834);

        assert.ok(n63659 !== null, `${label}: missing 63659`);
        assert.equal(ownValue(n63659, "name"), "Grand Tribute", `${label}: 63659 name`);
        assert.equal(
          ownValue(n63659, "originalName"),
          "Clever Construction",
          `${label}: 63659 orig`,
        );
        assert.equal(ownValue(n63659, "desecrated"), true, `${label}: 63659 desecrated`);
        assert.equal(ownValue(n63659, "conquerorType"), "abyss", `${label}: 63659 conquerorType`);

        assert.ok(n37688 !== null, `${label}: missing 37688`);
        assert.equal(ownValue(n37688, "name"), "Ephemeral Contact", `${label}: 37688 name`);
        assert.equal(
          ownValue(n37688, "originalName"),
          "Devastating Devices",
          `${label}: 37688 orig`,
        );
        assert.equal(ownValue(n37688, "desecrated"), true, `${label}: 37688 desecrated`);

        assert.ok(n27417 !== null, `${label}: missing 27417`);
        assert.equal(ownValue(n27417, "name"), "Mystic Brew", `${label}: 27417 name`);
        assert.equal(ownValue(n27417, "originalName"), "Explosives Expert", `${label}: 27417 orig`);
        assert.equal(ownValue(n27417, "desecrated"), undefined, `${label}: 27417 not desecrated`);

        assert.ok(sock61834 !== null && ownValue(sock61834, "conquerorType") === "abyss");

        const stats = await client.call("get_stats", {}, 15_000);
        assert.equal(readStatNum(stats, "Tribute"), 38, `${label}: exact Tribute`);
      }
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
