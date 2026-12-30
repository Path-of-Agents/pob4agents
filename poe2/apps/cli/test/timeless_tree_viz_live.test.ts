// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildTreeScene,
  inspectAllocatedTree,
  loadTreeVizBaseMap,
  renderTreeSceneHtml,
  renderTreeSceneSvg,
  UNDYING_HATE_R01_DISCLAIMER,
} from "@pob4agents/analyzer";
import {
  APP_DIR_NAME,
  type BridgeRequest,
  type BridgeTransport,
  isRecord,
  ownValue,
  xmlToShareCode,
} from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import {
  buildSceneFromJewelRadar,
  extractLiveTreeContext,
} from "../src/cli/commands/builds/tree_viz_scenes.js";
import { toTreeSceneInput } from "../src/cli/commands/builds/tree_viz_store.js";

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

const MONK_61834_NODES = [
  44683, 10364, 55342, 17248, 53960, 8975, 61196, 56045, 11604, 17088, 16387, 51741, 57821, 31765,
  59538, 34912, 4664, 43938, 37688, 34449, 27834, 63659, 61834, 62496, 8644, 27417,
] as const;

function makeUndyingHateMonkXml(): string {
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
    <Item id="3">Rarity: UNIQUE
Undying Hate
Timeless Jewel
Limited to: 1 Historic
Radius: Very Large
Implicits: 0
Glorifying the defilement of 8205 souls in tribute to Amanamu
Passives in radius are Conquered by the Abyssals
One Conquered Notable Passive Skill becomes Grand Tribute
One Conquered Notable Passive Skill becomes Ephemeral Contact
Historic
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Jewel 61834" itemId="3"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

describe("Live get_tree_state -> inspectAllocatedTree -> tree_viz_scenes Timeless Jewel E2E", () => {
  it("flows real Lua get_tree_state overrides (conquerorType, desecrated, originalName) and engineWarnings through inspectAllocatedTree into SVG/HTML", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-viz-live-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "timeless_viz_live",
    });
    await client.start();
    try {
      await client.call(
        "import_code",
        { code: xmlToShareCode(makeUndyingHateMonkXml()), mode: "replace" },
        30_000,
      );

      // 1. Live inspectAllocatedTree calls real Lua get_tree_state (no mocks).
      const liveTree = await inspectAllocatedTree(client, {
        full: true,
        engineDir: LIVE_ENGINE_DIR,
      });
      const ovr63659 = ownValue(liveTree.overrides, "63659");
      const ovr37688 = ownValue(liveTree.overrides, "37688");
      const ovr27417 = ownValue(liveTree.overrides, "27417");
      const ovr61834 = ownValue(liveTree.overrides, "61834");
      assert.ok(isRecord(ovr63659), "get_tree_state must include override 63659");
      assert.equal(ownValue(ovr63659, "name"), "Grand Tribute");
      assert.equal(ownValue(ovr63659, "conquerorType"), "abyss");
      assert.equal(ownValue(ovr63659, "conqueredSocket"), 61834);
      assert.equal(ownValue(ovr63659, "desecrated"), true);
      assert.equal(ownValue(ovr63659, "originalName"), "Clever Construction");
      assert.equal(ownValue(ovr63659, "nodeType"), "Notable");

      assert.ok(isRecord(ovr37688), "get_tree_state must include override 37688");
      assert.equal(ownValue(ovr37688, "name"), "Ephemeral Contact");
      assert.equal(ownValue(ovr37688, "conquerorType"), "abyss");
      assert.equal(ownValue(ovr37688, "conqueredSocket"), 61834);
      assert.equal(ownValue(ovr37688, "desecrated"), true);
      assert.equal(ownValue(ovr37688, "originalName"), "Devastating Devices");

      assert.ok(isRecord(ovr27417), "get_tree_state must include override 27417");
      assert.equal(ownValue(ovr27417, "name"), "Mystic Brew");
      assert.equal(ownValue(ovr27417, "conquerorType"), "abyss");
      assert.equal(ownValue(ovr27417, "conqueredSocket"), 61834);
      assert.equal(ownValue(ovr27417, "desecrated"), undefined);
      assert.equal(ownValue(ovr27417, "originalName"), "Explosives Expert");

      assert.ok(
        isRecord(ovr61834),
        "get_tree_state must include allocated conquering socket 61834",
      );
      assert.equal(ownValue(ovr61834, "conquerorType"), "abyss");
      assert.equal(ownValue(ovr61834, "conqueredSocket"), 61834);
      assert.equal(ownValue(ovr61834, "jewelSeed"), 8205);
      assert.equal(ownValue(ovr61834, "originalName"), undefined);
      assert.equal(ownValue(ovr61834, "nodeType"), "Socket");

      // 2. Real inspectAllocatedTree payload -> extractLiveTreeContext -> buildSceneFromJewelRadar -> SVG & HTML.
      const liveCtx = extractLiveTreeContext({ ...liveTree });
      assert.ok(liveCtx !== null);
      assert.equal(liveCtx.timelessGuardWarning, undefined);
      assert.deepEqual(liveCtx.conqueringSockets, {
        "61834": { conquerorType: "abyss", jewelSeed: 8205 },
      });
      assert.ok(liveCtx.conqueredNodes !== undefined && liveCtx.conqueredNodes.length >= 3);
      assert.ok(
        liveCtx.conqueredNodes.every(
          (n) => n.socketId === 61834 && n.nodeId !== 61834 && n.nodeId !== 59538,
        ),
        "conqueredNodes must carry socketId=61834 and exclude socket 61834 & small attribute node 59538",
      );
      // Desecrated notables sort first so SVG callouts always include them.
      assert.equal(liveCtx.conqueredNodes[0]?.desecrated, true);
      assert.equal(liveCtx.conqueredNodes[1]?.desecrated, true);

      const baseMap = loadTreeVizBaseMap({ className: "Monk" });
      const { sceneInput: dualSceneInput } = buildSceneFromJewelRadar(
        {
          candidates: [
            { jewelFamily: "Undying Hate", socketNodeId: 61834, seed: 8205 },
            { jewelFamily: "Heroic Tragedy", socketNodeId: 58953 },
            { jewelFamily: "Undying Hate", socketNodeId: 61834, seed: 1234 },
          ],
        },
        liveCtx,
        baseMap,
      );
      const dualScene = buildTreeScene(baseMap, toTreeSceneInput(dualSceneInput));
      const uhList = dualScene.jewels.filter((j) => j.kind === "undying_hate");
      assert.equal(uhList.length, 3);
      assert.equal(uhList[0]?.liveSimulated, true);
      assert.equal(uhList[0]?.r01Disclaimer, undefined);
      assert.equal(uhList[1]?.liveSimulated, undefined);
      assert.equal(uhList[1]?.conqueredNotables, undefined);
      assert.ok((uhList[1]?.r01Disclaimer ?? "").includes("R-01"));
      assert.equal(uhList[2]?.liveSimulated, undefined);
      assert.equal(uhList[2]?.conqueredNotables, undefined);
      assert.ok((uhList[2]?.r01Disclaimer ?? "").includes("R-01"));

      const { sceneInput } = buildSceneFromJewelRadar(
        { candidates: [{ jewelFamily: "Undying Hate", socketNodeId: 61834 }] },
        liveCtx,
        baseMap,
      );
      const scene = buildTreeScene(baseMap, toTreeSceneInput(sceneInput));
      const uh = scene.jewels.find((j) => j.kind === "undying_hate");
      assert.ok(uh !== undefined);
      assert.equal(uh.liveSimulated, true);
      assert.equal(uh.r01Disclaimer, undefined);

      const svg = renderTreeSceneSvg(baseMap, scene, { width: 1080, height: 680 }).svg;
      assert.equal(svg.includes("R-01"), false);
      assert.ok(svg.includes("[亵渎]"));
      assert.ok(svg.includes("Grand Tribute"));
      assert.ok(svg.includes("Clever Construction"));
      assert.ok(svg.includes("Ephemeral Contact"));
      assert.ok(svg.includes("Devastating Devices"));
      assert.ok(svg.includes("[征服]"));
      assert.ok(svg.includes("Mystic Brew"));

      const html = renderTreeSceneHtml(baseMap, scene).html;
      assert.ok(html.includes("Grand Tribute"));
      assert.ok(html.includes("Clever Construction"));
      assert.equal(html.includes(UNDYING_HATE_R01_DISCLAIMER), false);

      // 3. Verify engineWarnings propagation from get_tree_state -> inspectAllocatedTree -> extractLiveTreeContext -> R-01 fallback.
      const driftTransport: BridgeTransport = {
        start: () => client.start(),
        health: () => client.health(),
        close: () => client.close(),
        request: async (req: BridgeRequest) => {
          const res = await client.request(req);
          if (res.ok && req.method === "get_tree_state" && isRecord(res.value.result)) {
            return {
              ok: true,
              value: {
                ...res.value,
                result: {
                  ...res.value.result,
                  engineWarnings: [
                    {
                      code: "timeless_tree_fingerprint_mismatch",
                      severity: "warning",
                      expectedTreeVersion: "1_0",
                      actualTreeVersion: "1_1",
                      reason: "tree_version_mismatch",
                      message:
                        "Zero-LUT Timeless Jewel shield failed closed: treeVersion '1_1' != '1_0'",
                    },
                  ],
                },
              },
            };
          }
          return res;
        },
      };
      const driftTree = await inspectAllocatedTree(driftTransport, {
        full: true,
        engineDir: LIVE_ENGINE_DIR,
      });
      assert.ok(
        Array.isArray(driftTree.engineWarnings) && driftTree.engineWarnings.length === 1,
        "inspectAllocatedTree must forward engineWarnings from get_tree_state",
      );
      const driftCtx = extractLiveTreeContext({ ...driftTree });
      assert.ok(
        driftCtx !== null && (driftCtx.timelessGuardWarning ?? "").includes("treeVersion '1_1'"),
      );
      const { sceneInput: driftSceneInput } = buildSceneFromJewelRadar(
        { candidates: [{ jewelFamily: "Undying Hate", socketNodeId: 61834 }] },
        driftCtx,
        baseMap,
      );
      const driftScene = buildTreeScene(baseMap, toTreeSceneInput(driftSceneInput));
      const driftUh = driftScene.jewels.find((j) => j.kind === "undying_hate");
      assert.ok(driftUh !== undefined);
      assert.equal(driftUh.liveSimulated, undefined);
      assert.ok((driftUh.r01Disclaimer ?? "").includes("R-01"));
      const driftSvg = renderTreeSceneSvg(baseMap, driftScene, { width: 1080, height: 680 }).svg;
      assert.ok(driftSvg.includes("R-01"));
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
