// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseBuildInfoFromXml, runBridgeLoadWithFixups } from "@pob4agents/analyzer";
import { extractActiveSpecNodeIds } from "@pob4agents/build-import";
import { isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { loadRuneInstillCatalog } from "../src/assets/data_loader.js";
import { extractOfflineFixGapsFromXml } from "../src/cli/commands/builds/rebalance_xml.js";
import { captureCli } from "./support/cli.js";

function buildWitchSpecXml(specTitle: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    '  <Build level="85" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>',
    '  <Tree activeSpec="1">',
    `    <Spec title="${specTitle}" treeVersion="1_0" classId="1" ascendClassId="0" nodes="54447,42771,12337"/>`,
    "  </Tree>",
    '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
    '  <Items activeItemSet="1"><ItemSet id="1"/></Items>',
    '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
    "</PathOfBuilding2>",
  ].join("\n");
}

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function extractSortedNodes(treeState: unknown): number[] {
  if (!isRecord(treeState) || !isUnknownArray(treeState.allocatedNodes)) {
    return [];
  }
  return treeState.allocatedNodes
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    .map((v) => Math.trunc(v))
    .sort((a, b) => a - b);
}

describe("quoted '>' inside XML attributes", () => {
  it("keeps quote-aware scanning intact across bridge_adapter, build-import, and rebalance_xml", () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Build level="90" note="Act 1 -> Endgame" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="1">',
      '    <PlayerStat note="a -> b" stat="FireResist" value="75"/>',
      '    <PlayerStat value="75" note="c -> d" stat="ColdResist"/>',
      '    <PlayerStat stat="LightningResist" value="75"/>',
      "  </Build>",
      '  <Tree activeSpec="1">',
      '    <Spec title="Act 1 -> Endgame" treeVersion="1_0" classId="1" ascendClassId="1" nodes="54447,42771"/>',
      "  </Tree>",
      '  <Items activeItemSet="1" note="gear -> final">',
      '    <Item id="1" note="old -> new">Rarity: RARE',
      "Storm Rod",
      "Withered Wand",
      "Implicits: 0",
      "+20% to Fire Resistance",
      "</Item>",
      '    <ItemSet id="1">',
      '      <Slot name="Weapon 1" note="slot -> main" itemId="1"/>',
      "    </ItemSet>",
      "  </Items>",
      "</PathOfBuilding2>",
    ].join("\n");

    const info = parseBuildInfoFromXml(xml);
    assert.equal(info.className, "Witch");
    assert.equal(info.classId, 1);
    assert.equal(info.treeVersion, "1_0");
    assert.equal(info.level, 90);
    assert.deepEqual(extractActiveSpecNodeIds(xml), [42771, 54447]);

    const catalog = loadRuneInstillCatalog({ assetsDir: locatePoe2Assets().assetsRoot });
    const rebal = extractOfflineFixGapsFromXml(xml, catalog);
    assert.equal(rebal.baselineSource, "xml_player_stats");
    assert.equal(rebal.snap.fireTotal, 75);
    assert.equal(rebal.snap.coldTotal, 75);
    assert.equal(rebal.slots.length, 1);
    assert.equal(rebal.slots[0]?.slotName, "Weapon 1");
  });

  const liveEngineDir = resolveLiveEngineDir();
  it("A/B live PoB2 load yields identical Witch/1_0/nodes for 'Act 1 -> Endgame' vs 'Act 1 to Endgame' via bridge, CLI load, and direct Lua load_xml", {
    skip: liveEngineDir.length === 0 ? "POB2_ENGINE_DIR not configured" : false,
  }, async () => {
    const xmlWithGt = buildWitchSpecXml("Act 1 -> Endgame");
    const xmlSafe = buildWitchSpecXml("Act 1 to Endgame");
    const codeWithGt = xmlToShareCode(xmlWithGt);
    const codeSafe = xmlToShareCode(xmlSafe);
    const assets = locatePoe2Assets();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-xml-quote-gt-"));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      POB2_RUNTIME_DIR: tmpDir,
      POB2_ENGINE_DIR: liveEngineDir,
      POB2_ASSETS_DIR: assets.assetsRoot,
      POB2_LANG: "en",
      POB2_NO_CHANGELOG_NOTICE: "1",
    };

    try {
      // 1. Direct bridge (`runBridgeLoadWithFixups`) + direct Lua `load_xml`
      const bridge = new BridgeClient({
        slotName: "quote_gt_bridge",
        engineDir: liveEngineDir,
        runtimeDir: tmpDir,
        env,
        startupTimeoutMs: 60_000,
      });
      try {
        const started = await bridge.start();
        assert.equal(started.ok, true, started.ok ? "" : started.error.message);

        const resSafe = await runBridgeLoadWithFixups(bridge, codeSafe, xmlSafe);
        const nodesSafe = extractSortedNodes(await bridge.call("get_tree_state", {}));
        assert.equal(resSafe.buildInfo.className, "Witch");
        assert.equal(resSafe.buildInfo.treeVersion, "1_0");
        assert.ok(nodesSafe.includes(54447), `Expected node 54447 in ${JSON.stringify(nodesSafe)}`);

        const resGt = await runBridgeLoadWithFixups(bridge, codeWithGt, xmlWithGt);
        const nodesGt = extractSortedNodes(await bridge.call("get_tree_state", {}));
        assert.equal(resGt.buildInfo.className, resSafe.buildInfo.className);
        assert.equal(resGt.buildInfo.treeVersion, resSafe.buildInfo.treeVersion);
        assert.deepEqual(nodesGt, nodesSafe);

        // Direct Lua RPC `import_code` with raw unescaped `codeWithGt` verifies Lua defense-in-depth shield
        await bridge.call("import_code", { code: codeWithGt, mode: "replace" });
        const directInfo = await bridge.call("get_build_info", {});
        const directNodes = extractSortedNodes(await bridge.call("get_tree_state", {}));
        const diag = await bridge.call("get_engine_diagnostics", {});
        assert.equal(directInfo.className, "Witch");
        assert.equal(directInfo.treeVersion, "1_0");
        assert.deepEqual(directNodes, nodesSafe);
        assert.ok(isRecord(diag.xmlQuoteGtShield));
        assert.equal(diag.xmlQuoteGtShield.installed, true);
        assert.ok(
          typeof diag.xmlQuoteGtShield.escapedCount === "number" &&
            diag.xmlQuoteGtShield.escapedCount >= 1,
        );
      } finally {
        await bridge.close().catch(() => undefined);
      }

      // 2. CLI/daemon `pob2 load` A/B verification
      const runtimeDir = path.join(tmpDir, "runtime");
      fs.mkdirSync(runtimeDir, { recursive: true });
      const cliEnv: NodeJS.ProcessEnv = { ...env, POB2_RUNTIME_DIR: runtimeDir };
      const fileSafe = path.join(tmpDir, "safe.xml");
      const fileGt = path.join(tmpDir, "gt.xml");
      fs.writeFileSync(fileSafe, xmlSafe, "utf8");
      fs.writeFileSync(fileGt, xmlWithGt, "utf8");

      const daemon = await startDaemonServer({
        runtimeDir,
        engineDir: liveEngineDir,
        env: cliEnv,
        disableGlobalIdle: true,
        offline: true,
        announceStderr: () => {},
      });
      try {
        const runLoadAndTree = async (xmlPath: string) => {
          const loadRes = await captureCli(["load", `@${xmlPath}`, "--force", "--json"], {
            env: cliEnv,
            runtimeDir,
            cwd: tmpDir,
          });
          assert.equal(loadRes.code, 0, loadRes.stderr || loadRes.stdout);
          const loadJson: unknown = JSON.parse(loadRes.stdout);
          assert.ok(isRecord(loadJson) && isRecord(loadJson.buildInfo));

          const treeRes = await captureCli(["tree", "inspect", "--full", "--json"], {
            env: cliEnv,
            runtimeDir,
            cwd: tmpDir,
          });
          assert.equal(treeRes.code, 0, treeRes.stderr || treeRes.stdout);
          const treeJson: unknown = JSON.parse(treeRes.stdout);
          assert.ok(isRecord(treeJson));
          const nodes = extractSortedNodes(isRecord(treeJson.tree) ? treeJson.tree : treeJson);
          return {
            className: loadJson.buildInfo.className,
            treeVersion: loadJson.buildInfo.treeVersion,
            nodes,
          };
        };

        const cliSafe = await runLoadAndTree(fileSafe);
        const cliGt = await runLoadAndTree(fileGt);
        assert.equal(cliSafe.className, "Witch");
        assert.equal(cliSafe.treeVersion, "1_0");
        assert.equal(cliGt.className, cliSafe.className);
        assert.equal(cliGt.treeVersion, cliSafe.treeVersion);
        assert.deepEqual(cliGt.nodes, cliSafe.nodes);
      } finally {
        await daemon.stop().catch(() => undefined);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
