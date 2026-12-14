// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";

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

function makeBuildXml(opts: {
  readonly className: string;
  readonly ascendClassName: string;
  readonly classId: number;
  readonly ascendClassId: number;
  readonly nodes: readonly number[];
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="88" targetVersion="0_1" className="${opts.className}" ascendClassName="${opts.ascendClassName}" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="${opts.classId}" ascendClassId="${opts.ascendClassId}" nodes="${opts.nodes.join(",")}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Mace Strike" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Test Mace
Spiked Club
Quality: 20
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

describe("live PoB2 1.0 Lua kernels unlockConstraint enforcement", () => {
  it("enforces Oracle hidden (45422) and multi-prereq (60267) unlockConstraint across topology, node_power, isolated eval/toggle, and eval_node_paths", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-unlock-constraint-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "unlock_constraint_live",
    });
    await client.start();
    try {
      // 1. Load Duelist / Master at Arms (non-Oracle).
      const duelistXml = makeBuildXml({
        className: "Duelist",
        ascendClassName: "Master at Arms",
        classId: 3,
        ascendClassId: 1,
        nodes: [50986, 7120],
      });
      await client.call(
        "import_code",
        { code: xmlToShareCode(duelistXml), mode: "replace" },
        30_000,
      );

      const topo = await client.call("get_tree_topology", { version: "1_0" }, 30_000);
      const topoNodes = Array.isArray(topo.nodes) ? topo.nodes : [];
      const node45422 = topoNodes.find((n) => isRecord(n) && ownValue(n, "id") === 45422);
      const node60267 = topoNodes.find((n) => isRecord(n) && ownValue(n, "id") === 60267);
      const node15234 = topoNodes.find((n) => isRecord(n) && ownValue(n, "id") === 15234);
      assert.ok(isRecord(node45422), "get_tree_topology must include node 45422");
      assert.ok(isRecord(node60267), "get_tree_topology must include node 60267");
      assert.ok(isRecord(node15234), "get_tree_topology must include node 15234");
      const uc45422 = ownValue(node45422, "unlockConstraint");
      const uc60267 = ownValue(node60267, "unlockConstraint");
      const uc15234 = ownValue(node15234, "unlockConstraint");
      assert.ok(isRecord(uc45422));
      assert.equal(ownValue(uc45422, "ascendancy"), "Oracle");
      assert.deepEqual(ownValue(uc45422, "nodes"), [5571]);
      assert.ok(isRecord(uc60267));
      assert.deepEqual(ownValue(uc60267, "nodes"), [19195, 4914, 56156]);
      // On overlay 1_0 tree_1_0.lua.gz, 15234 uses unlockConstraint.nodes=[19007];
      // on native upstream 1_0 tree.lua, 15234 uses variantRequirement={nodeId=635,effectId=19007}.
      assert.ok(isRecord(uc15234), "node 15234 (Molten Offering) must expose unlockConstraint");
      const vr15234 = ownValue(uc15234, "variantRequirement");
      const nodes15234 = ownValue(uc15234, "nodes");
      assert.ok(
        (isRecord(vr15234) &&
          ownValue(vr15234, "nodeId") === 635 &&
          ownValue(vr15234, "effectId") === 19007) ||
          (Array.isArray(nodes15234) && nodes15234.includes(19007)),
        "node 15234 must expose variantRequirement {635,19007} or nodes [19007]",
      );

      // Subset node_power excludes locked 45422, 60267, and 15234.
      const npSub = await client.call("node_power", { nodeIds: [45422, 60267, 15234] }, 30_000);
      const subReport = Array.isArray(npSub.report) ? npSub.report : [];
      assert.equal(subReport.length, 0);
      const lockedIds = Array.isArray(npSub.lockedNodeIds) ? npSub.lockedNodeIds : [];
      assert.equal(lockedIds.includes(45422), true);
      assert.equal(lockedIds.includes(60267), true);
      assert.equal(lockedIds.includes(15234), true);

      // eval_isolated_node & toggle_isolated_node reject locked 45422 and 15234 on non-Oracle / unconfigured Master at Arms.
      await assert.rejects(
        () => client.call("eval_isolated_node", { id: 45422 }, 15_000),
        /unlockConstraint/i,
      );
      await assert.rejects(
        () => client.call("eval_isolated_node", { id: 15234 }, 15_000),
        /unlockConstraint/i,
      );
      await assert.rejects(
        () => client.call("toggle_isolated_node", { id: 45422 }, 15_000),
        /unlockConstraint/i,
      );

      // eval_node_paths rejects locked [45422] and [60267] alone, but allows [19195, 4914, 56156, 60267] together!
      const evalRes = await client.call(
        "eval_node_paths",
        {
          candidates: [
            { key: "oracle_locked", mode: "add", nodeIds: [45422] },
            { key: "chalice_locked", mode: "add", nodeIds: [60267] },
            { key: "chalice_bundle", mode: "add", nodeIds: [19195, 4914, 56156, 60267] },
          ],
        },
        30_000,
      );
      const evalRows = Array.isArray(evalRes.results) ? evalRes.results : [];
      const byKey = new Map<string, Record<string, unknown>>();
      for (const r of evalRows) {
        if (isRecord(r)) {
          byKey.set(String(ownValue(r, "key") ?? ""), r);
        }
      }
      assert.match(
        String(ownValue(byKey.get("oracle_locked") ?? {}, "error") ?? ""),
        /unlockConstraint/i,
      );
      assert.match(
        String(ownValue(byKey.get("chalice_locked") ?? {}, "error") ?? ""),
        /unlockConstraint/i,
      );
      assert.equal(ownValue(byKey.get("chalice_bundle") ?? {}, "error"), undefined);

      // 2. Oracle WITHOUT 5571 -> 45422 still rejected.
      const oracleNo5571Xml = makeBuildXml({
        className: "Druid",
        ascendClassName: "Oracle",
        classId: 11,
        ascendClassId: 1,
        nodes: [61525, 42761],
      });
      await client.call(
        "import_code",
        { code: xmlToShareCode(oracleNo5571Xml), mode: "replace" },
        30_000,
      );
      await assert.rejects(
        () => client.call("eval_isolated_node", { id: 45422 }, 15_000),
        /unlockConstraint/i,
      );

      // 3. Oracle WITH 5571 (The Unseen Path) -> 45422 succeeds!
      const oracleWith5571Xml = makeBuildXml({
        className: "Druid",
        ascendClassName: "Oracle",
        classId: 11,
        ascendClassId: 1,
        nodes: [61525, 42761, 11335, 5571],
      });
      await client.call(
        "import_code",
        { code: xmlToShareCode(oracleWith5571Xml), mode: "replace" },
        30_000,
      );
      const isoOk = await client.call("eval_isolated_node", { id: 45422 }, 15_000);
      assert.equal(ownValue(isoOk, "nodeId"), 45422);
      const npOk = await client.call("node_power", { nodeIds: [45422] }, 30_000);
      const npOkReport = Array.isArray(npOk.report) ? npOk.report : [];
      assert.equal(npOkReport.length, 1);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
