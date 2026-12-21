// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyPostLoadFixups, extractEquippedItemsFromXml } from "@pob4agents/build-import";
import { findDisconnectedPassiveNodes, parseTreeGraphFromLua } from "@pob4agents/lua-bridge";
import {
  analyzeBuildXmlPostLoadWarnings,
  scanNonShamanBondedInXml,
} from "../src/build_import/fixups/scan.js";

const MINI_TREE_LUA = `
return {
	classes={
		[1]={
			integerId=9,
			name="Mercenary",
			ascendancies={
				[1]={ id="Mercenary1", internalId="Mercenary1", name="Tactician" },
				[2]={ id="Mercenary2", internalId="Mercenary2", name="Witchhunter" },
			},
		},
	},
	nodes={
		[50986]={
			classesStart={ [1]="Mercenary", [2]="Duelist" },
			connections={ [1]={ id=101, orbit=0 } },
			name="Mercenary Start",
		},
		[101]={
			connections={ [1]={ id=102, orbit=0 } },
			name="Small Passive A",
		},
		[102]={
			connections={ [1]={ id=103, orbit=0 } },
			name="Small Passive B",
		},
		[103]={
			connections={},
			isNotable=true,
			name="Connected Notable",
		},
		[7120]={
			ascendancyName="Witchhunter",
			isAscendancyStart=true,
			connections={ [1]={ id=7121, orbit=0 } },
			name="Witchhunter Start",
		},
		[7121]={
			ascendancyName="Witchhunter",
			connections={},
			name="Zealous Inquisition",
		},
		[4959]={
			connections={ [1]={ id=12166, orbit=0 } },
			isNotable=true,
			name="Heavy Frost",
		},
		[19722]={
			connections={},
			isNotable=true,
			name="Thin Ice",
		},
		[55149]={
			connections={},
			isNotable=true,
			name="Pure Chaos",
		},
		[63400]={
			connections={ [1]={ id=22851, orbit=0 } },
			isNotable=true,
			name="Chakra of Elements",
		},
	},
}
`;

const MULTI_CAVEAT_WEGAME_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="96" targetVersion="0_1" mainSocketGroup="1" className="Mercenary" ascendClassName="Witchhunter"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="9" ascendClassId="2" nodes="101,102,103,7121,4959,19722,55149,63400"/>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: UNIQUE
Sine Aequo
Grand Manchettes
Sockets: S
Rune: Greater Glacial Rune
Implicits: 3
{enchant}{rune}+18% to Cold Resistance
{enchant}{rune}Bonded: +20 to maximum Life
{enchant}{rune}Bonded: +20 to maximum Mana
    </Item>
    <Item id="3">
Rarity: UNIQUE
Trampletoe
Trimmed Greaves
Sockets: S
Rune: Greater Glacial Rune
Implicits: 3
{enchant}{rune}+18% to Cold Resistance
{enchant}{rune}Bonded: +20 to maximum Life
{enchant}{rune}Bonded: +20 to maximum Mana
    </Item>
    <Item id="10">
Rarity: UNIQUE
Myris Uxor
Covert Hood
Sockets: S
Rune: Greater Glacial Rune
Implicits: 3
{enchant}{rune}+18% to Cold Resistance
{enchant}{rune}Bonded: +20 to maximum Life
{enchant}{rune}Bonded: +20 to maximum Mana
    </Item>
    <ItemSet id="1" title="Default">
      <Slot name="Gloves" itemId="1"/>
      <Slot name="Boots" itemId="3"/>
      <Slot name="Helmet" itemId="10"/>
    </ItemSet>
  </Items>
  <Notes>WeGame PoE2 CN Import</Notes>
</PathOfBuilding2>`;

describe("@pob4agents/build-import P1-3 full post-load fixup warnings (tree-disconnected, #2536, bonded-non-shaman)", () => {
  it("detects all 3 warnings + disconnectedNodesDropped + droppedNodeIds via live worker save_xml & get_tree_state", async () => {
    const mockWorker = {
      caps: { deepAuditProbe: true },
      async call(method: string): Promise<Record<string, unknown>> {
        if (method === "get_stats") {
          return { stats: { Spirit: 160, SpiritUnreserved: 40 } };
        }
        if (method === "get_weapon_set_state") {
          return { useSecondWeaponSet: false, skillWeaponSets: [] };
        }
        if (method === "list_skills") {
          return { groups: [] };
        }
        if (method === "select_best_main_skill") {
          return {
            ok: true,
            changed: true,
            recommended: true,
            applied: true,
            beforeGroup: 1,
            afterGroup: 8,
            beforeStatSet: 1,
            afterStatSet: 2,
            skillName: "Glacial Lance",
            statSetLabel: "Explosion",
            beforeDps: 0,
            afterDps: 14650,
          };
        }
        if (method === "get_build_info") {
          return {
            className: "Mercenary",
            classId: 9,
            ascendClassName: "Witchhunter",
            treeVersion: "0_5",
          };
        }
        if (method === "save_xml") {
          // Real PoB2 Lua engine expands Rune: headers into Bonded: lines inside save_xml while list_items omits raw!
          return { xml: MULTI_CAVEAT_WEGAME_XML };
        }
        if (method === "list_items") {
          return {
            slots: [
              { name: "Gloves", selItemId: 1 },
              { name: "Boots", selItemId: 3 },
              { name: "Helmet", selItemId: 10 },
            ],
            items: [
              { id: 1, name: "Sine Aequo" },
              { id: 3, name: "Trampletoe" },
              { id: 10, name: "Myris Uxor" },
            ],
          };
        }
        if (method === "get_tree_state") {
          // 4 connected requested nodes + 2 auto-allocated starts = 6 allocated; 4 disconnected dropped!
          return { allocatedNodes: [50986, 101, 102, 103, 7120, 7121] };
        }
        if (method === "get_notes") {
          return { text: "WeGame PoE2 CN Import" };
        }
        return { ok: true };
      },
    };

    const res = await applyPostLoadFixups(mockWorker, {
      autoFix: true,
      inputXml: MULTI_CAVEAT_WEGAME_XML,
    });

    assert.equal(res.disconnectedNodesDropped, 4);
    assert.equal(res.requestedNodeCount, 8);
    assert.equal(res.loadedNodeCount, 6);
    assert.deepEqual(res.droppedNodeIds, [4959, 19722, 55149, 63400]);

    assert.ok(
      res.warnings.some(
        (w) => w.includes("[tree-disconnected]") && w.includes("4 passive node(s)"),
      ),
      `Missing [tree-disconnected] warning: ${JSON.stringify(res.warnings)}`,
    );
    assert.ok(
      res.warnings.some((w) => w.includes("[#2536]") && w.includes("Glacial Lance")),
      `Missing [#2536] warning: ${JSON.stringify(res.warnings)}`,
    );
    assert.ok(
      !res.warnings.some((w) => w.includes("[bonded-non-shaman]")),
      `Non-Shaman without Fox Idol must silence [bonded-non-shaman]: ${JSON.stringify(res.warnings)}`,
    );
    assert.equal(res.fixups.length, 2);
  });

  it("analyzes raw PoE2 build XML offline using TreeData graph connectivity without a Lua worker", () => {
    const graph = parseTreeGraphFromLua(MINI_TREE_LUA);
    const disc = findDisconnectedPassiveNodes(
      [101, 102, 103, 7121, 4959, 19722, 55149, 63400],
      graph,
      {
        className: "Mercenary",
        classId: 9,
        ascendClassName: "Witchhunter",
      },
    );
    assert.equal(disc.disconnectedNodesDropped, 4);
    assert.equal(disc.connectedNodeCount, 6);
    assert.deepEqual(disc.droppedNodeIds, [4959, 19722, 55149, 63400]);

    const equipped = extractEquippedItemsFromXml(MULTI_CAVEAT_WEGAME_XML);
    assert.equal(equipped.length, 3);

    const staticAnalysis = analyzeBuildXmlPostLoadWarnings(MULTI_CAVEAT_WEGAME_XML, {
      treeGraph: graph,
    });
    assert.equal(staticAnalysis.disconnectedNodesDropped, 4);
    assert.equal(staticAnalysis.requestedNodeCount, 8);
    assert.equal(staticAnalysis.loadedNodeCount, 6);
    assert.deepEqual(staticAnalysis.droppedNodeIds, [4959, 19722, 55149, 63400]);
    assert.ok(staticAnalysis.warnings.some((w) => w.includes("[tree-disconnected]")));
    assert.ok(!staticAnalysis.warnings.some((w) => w.includes("[bonded-non-shaman]")));

    // Non-Shaman WITH Fox Idol Body Armour keeps Fox Idol local warning AND other-slot [bonded-non-shaman].
    const foxXml = MULTI_CAVEAT_WEGAME_XML.replace(
      '<ItemSet id="1" title="Default">',
      `<Item id="4">Rarity: RARE\nFox Plate\nExpert Plate\nRune: Fox Idol\nBonded: +5% to Quality of all Skills\n</Item>\n    <ItemSet id="1" title="Default">\n      <Slot name="Body Armour" itemId="4"/>`,
    );
    const foxScan = scanNonShamanBondedInXml(foxXml);
    assert.ok(foxScan.warnings.some((w) => w.includes("[fox-idol-bonded-unsimulated]")));
    assert.ok(
      foxScan.warnings.some(
        (w) => w.includes("[bonded-non-shaman]") && w.includes("3 equipped item(s)"),
      ),
    );

    // Shaman ascendancy must NOT trigger bonded-non-shaman warning
    const shamanXml = MULTI_CAVEAT_WEGAME_XML.replace(
      'ascendClassName="Witchhunter"',
      'ascendClassName="Shaman"',
    );
    const shamanScan = scanNonShamanBondedInXml(shamanXml);
    assert.equal(shamanScan.warnings.length, 0);
    assert.equal(shamanScan.affectedItems.length, 0);
  });

  it("falls back to TreeData graph connectivity inside applyPostLoadFixups when worker omits get_tree_state", async () => {
    const graph = parseTreeGraphFromLua(MINI_TREE_LUA);
    const strippedSlots: string[] = [];
    const explicitBondedXml = MULTI_CAVEAT_WEGAME_XML.replaceAll(
      "Rune: Greater Glacial Rune\n",
      "",
    );

    const minimalWorker = {
      caps: { deepAuditProbe: true },
      async call(
        method: string,
        params?: Record<string, unknown>,
      ): Promise<Record<string, unknown>> {
        if (method === "get_build_info") {
          return { className: "Mercenary", classId: 9, ascendClassName: "Witchhunter" };
        }
        if (method === "select_best_main_skill") {
          return {
            changed: true,
            applied: true,
            afterGroup: 8,
            afterStatSet: 2,
            skillName: "Glacial Lance",
            beforeDps: 0,
            afterDps: 14650,
          };
        }
        if (method === "save_xml") {
          return { xml: explicitBondedXml };
        }
        if (method === "add_item" && typeof params?.slotName === "string") {
          strippedSlots.push(params.slotName);
          return { ok: true };
        }
        return { ok: true };
      },
    };

    const res = await applyPostLoadFixups(minimalWorker, {
      autoFix: true,
      inputXml: explicitBondedXml,
      treeGraph: graph,
    });
    assert.equal(res.disconnectedNodesDropped, 4);
    assert.deepEqual(res.droppedNodeIds, [4959, 19722, 55149, 63400]);
    // Without Fox Idol, PoB2 natively gates Bonded: lines — zero silent add_item mutations!
    assert.deepEqual(strippedSlots, []);
    assert.ok(res.warnings.some((w) => w.includes("[tree-disconnected]")));
    assert.ok(res.warnings.some((w) => w.includes("[#2536]")));
    assert.ok(!res.warnings.some((w) => w.includes("[bonded-non-shaman]")));

    // With Fox Idol on Body Armour, explicit non-rune-header Bonded: lines on other slots are stripped AND recorded in fixups.
    const foxExplicitXml = explicitBondedXml.replace(
      '<ItemSet id="1" title="Default">',
      `<Item id="4">Rarity: RARE\nFox Plate\nExpert Plate\nRune: Fox Idol\nBonded: +5% to Quality of all Skills\n</Item>\n    <ItemSet id="1" title="Default">\n      <Slot name="Body Armour" itemId="4"/>`,
    );
    const foxStrippedSlots: string[] = [];
    const foxWorker = {
      caps: { deepAuditProbe: true },
      async call(
        method: string,
        params?: Record<string, unknown>,
      ): Promise<Record<string, unknown>> {
        if (method === "get_build_info") {
          return { className: "Mercenary", classId: 9, ascendClassName: "Witchhunter" };
        }
        if (method === "select_best_main_skill") {
          return { changed: false, applied: false };
        }
        if (method === "save_xml") {
          return { xml: foxExplicitXml };
        }
        if (method === "add_item" && typeof params?.slotName === "string") {
          foxStrippedSlots.push(params.slotName);
          return { ok: true };
        }
        return { ok: true };
      },
    };
    const foxRes = await applyPostLoadFixups(foxWorker, {
      autoFix: true,
      inputXml: foxExplicitXml,
      treeGraph: graph,
    });
    assert.deepEqual(foxStrippedSlots, ["Gloves", "Boots", "Helmet"]);
    const bondedFixup = foxRes.fixups.find((f) => f.issue === "non_shaman_bonded_runes");
    assert.ok(bondedFixup !== undefined);
    assert.deepEqual(bondedFixup.strippedSlots, ["Gloves", "Boots", "Helmet"]);
    assert.ok(foxRes.warnings.some((w) => w.includes("[fox-idol-bonded-unsimulated]")));
    assert.ok(foxRes.warnings.some((w) => w.includes("[bonded-non-shaman]")));
  });
});
