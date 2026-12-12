// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, readOptionalNumber, xmlToShareCode } from "@pob4agents/core";
import { isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { captureCli } from "./support/cli.js";

const SPLIT_PERSONALITY_1_0_SOCKETS_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1">',
  '    <Spec title="Default" treeVersion="1_0" classId="9" classInternalId="9" ascendClassId="3" ascendancyInternalId="Mercenary3" nodes="10364,55342,17248,53960,8975,61196,56045,11604,29408,31888,34300,32671">',
  "      <Sockets>",
  '        <Socket nodeId="32671" itemId="1"/>',
  "      </Sockets>",
  "    </Spec>",
  "  </Tree>",
  '  <Items activeItemSet="1">',
  '    <Item id="1">',
  "Rarity: UNIQUE",
  "Split Personality",
  "Ruby",
  "Implicits: 0",
  "Can Allocate Passive Skills from the Shadow&apos;s starting point",
  "    </Item>",
  '    <ItemSet id="1"/>',
  "  </Items>",
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

const SPLIT_PERSONALITY_1_0_SLOT_ONLY_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1">',
  '    <Spec title="Default" treeVersion="1_0" classId="9" classInternalId="9" ascendClassId="3" ascendancyInternalId="Mercenary3" nodes="10364,55342,17248,53960,8975,61196,56045,11604,29408,31888,34300,32671"/>',
  "  </Tree>",
  '  <Items activeItemSet="1">',
  '    <Item id="1">',
  "Rarity: UNIQUE",
  "Split Personality",
  "Ruby",
  "Implicits: 0",
  "Can Allocate Passive Skills from the Shadow&apos;s starting point",
  "    </Item>",
  '    <ItemSet id="1">',
  '      <Slot name="Jewel 32671" itemId="1"/>',
  "    </ItemSet>",
  "  </Items>",
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

const SPLIT_PERSONALITY_1_0_MULTI_ITEMSET_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1">',
  '    <Spec title="Default" treeVersion="1_0" classId="9" classInternalId="9" ascendClassId="3" ascendancyInternalId="Mercenary3" nodes="10364,55342,17248,53960,8975,61196,56045,11604,29408,31888,34300,32671"/>',
  "  </Tree>",
  '  <Items activeItemSet="2">',
  '    <Item id="1">',
  "Rarity: UNIQUE",
  "Split Personality",
  "Ruby",
  "Implicits: 0",
  "Can Allocate Passive Skills from the Warrior&apos;s starting point",
  "    </Item>",
  '    <Item id="2">',
  "Rarity: UNIQUE",
  "Split Personality",
  "Ruby",
  "Implicits: 0",
  "Can Allocate Passive Skills from the Shadow&apos;s starting point",
  "    </Item>",
  '    <ItemSet id="1">',
  '      <Slot name="Jewel 32671" itemId="1"/>',
  "    </ItemSet>",
  '    <ItemSet id="2">',
  '      <Slot name="Jewel 32671" itemId="2"/>',
  "    </ItemSet>",
  "  </Items>",
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

const SPLIT_PERSONALITY_1_0_EXPLICIT_EMPTY_SOCKET_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1">',
  '    <Spec title="Default" treeVersion="1_0" classId="9" classInternalId="9" ascendClassId="3" ascendancyInternalId="Mercenary3" nodes="10364,55342,17248,53960,8975,61196,56045,11604,29408,31888,34300,32671">',
  "      <Sockets>",
  '        <Socket nodeId="32671" itemId="0"/>',
  "      </Sockets>",
  "    </Spec>",
  "  </Tree>",
  '  <Items activeItemSet="1">',
  '    <Item id="1">',
  "Rarity: UNIQUE",
  "Split Personality",
  "Ruby",
  "Implicits: 0",
  "Can Allocate Passive Skills from the Shadow&apos;s starting point",
  "    </Item>",
  '    <ItemSet id="1">',
  '      <Slot name="Jewel 32671" itemId="1"/>',
  "    </ItemSet>",
  "  </Items>",
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

const SPLIT_PERSONALITY_1_0_TREE_ONLY_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1">',
  '    <Spec title="Default" treeVersion="1_0" classId="9" classInternalId="9" ascendClassId="3" ascendancyInternalId="Mercenary3" nodes="10364,55342,17248,53960,8975,61196,56045,11604,29408,31888,34300,32671"/>',
  "  </Tree>",
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

function resolveLiveEngineDir(): string {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  const candidates = [
    process.env.POB2_ENGINE_DIR,
    process.env.POB2_ROOT,
    localAppData ? path.join(localAppData, "pob4agents2", "engine") : undefined,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("1_0 Split Personality disconnected original start (live engine)", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("preserves all 12 Shadow-start nodes and 1 jewel socket with zero false dead-end twigs on live PoB2 1_0 engine", {
    skip: !hasRealEngine,
  }, async () => {
    const assets = locatePoe2Assets();
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-1_0-sp-"));
    const env = {
      ...process.env,
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: liveEngineDir,
      POB2_ASSETS_DIR: assets.assetsRoot,
      POB2_LANG: "zh-CN",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };
    const server = await startDaemonServer({
      runtimeDir,
      engineDir: liveEngineDir,
      env,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });

    try {
      for (const xml of [
        SPLIT_PERSONALITY_1_0_SOCKETS_XML,
        SPLIT_PERSONALITY_1_0_SLOT_ONLY_XML,
        SPLIT_PERSONALITY_1_0_MULTI_ITEMSET_XML,
      ]) {
        const code = xmlToShareCode(xml);
        const loadRes = await captureCli(["load", code, "--json"], { runtimeDir, env });
        assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

        const treeJsonRes = await captureCli(["tree", "inspect", "--json"], { runtimeDir, env });
        assert.equal(treeJsonRes.code, 0, treeJsonRes.stdout + treeJsonRes.stderr);
        const treeJson: unknown = JSON.parse(treeJsonRes.stdout);
        assert.ok(isRecord(treeJson) && isRecord(treeJson.points));
        assert.equal(readOptionalNumber(treeJson.points, "used"), 12);
        assert.equal(readOptionalNumber(treeJson.points, "sockets"), 1);
        assert.deepEqual(treeJson.alternateClassStartNodes, [44683]);
        const hints = isRecord(treeJson.treeHealthHints) ? treeJson.treeHealthHints : null;
        assert.deepEqual(hints?.deadTwigIds ?? [], []);
      }

      // Explicit <Socket nodeId="32671" itemId="0"/> and a subsequent tree-only load (no <Items>)
      // must NOT inherit jewel slots from <ItemSet> or the previously loaded build.
      for (const xml of [
        SPLIT_PERSONALITY_1_0_EXPLICIT_EMPTY_SOCKET_XML,
        SPLIT_PERSONALITY_1_0_TREE_ONLY_XML,
      ]) {
        const code = xmlToShareCode(xml);
        const loadRes = await captureCli(["load", code, "--json"], { runtimeDir, env });
        assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

        const treeJsonRes = await captureCli(["tree", "inspect", "--json"], { runtimeDir, env });
        assert.equal(treeJsonRes.code, 0, treeJsonRes.stdout + treeJsonRes.stderr);
        const treeJson: unknown = JSON.parse(treeJsonRes.stdout);
        assert.ok(isRecord(treeJson) && isRecord(treeJson.points));
        assert.equal(readOptionalNumber(treeJson.points, "sockets"), 0);
        assert.equal(readOptionalNumber(treeJson.points, "used"), 0);
        assert.deepEqual(treeJson.alternateClassStartNodes ?? [], []);
      }
    } finally {
      await server.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
