// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createBridgeClientWorkerAdapter, whatIfApply, whatIfTree } from "@pob4agents/analyzer";
import { APP_DIR_NAME, isRecord, readOptionalNumber, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";

const LIVE_POE2_RANGER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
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

function mirrorEngineWithoutLaunchServer(
  srcEngineDir: string,
  destEngineDir: string,
  customBridgeLua?: string,
): void {
  const poe2Dest = path.join(destEngineDir, "PoE2");
  fs.mkdirSync(poe2Dest, { recursive: true });
  const linkType = process.platform === "win32" ? "junction" : "dir";
  if (customBridgeLua !== undefined) {
    const dataDest = path.join(destEngineDir, "Data");
    const bridgeDest = path.join(dataDest, "bridge");
    fs.mkdirSync(bridgeDest, { recursive: true });
    for (const ent of fs.readdirSync(path.join(srcEngineDir, "Data"), { withFileTypes: true })) {
      if (ent.name === "bridge") continue;
      const from = path.join(srcEngineDir, "Data", ent.name);
      const to = path.join(dataDest, ent.name);
      if (ent.isDirectory()) fs.symlinkSync(from, to, linkType);
      else fs.copyFileSync(from, to);
    }
    fs.writeFileSync(path.join(bridgeDest, "bridge.lua"), customBridgeLua, "utf8");
  } else {
    fs.symlinkSync(path.join(srcEngineDir, "Data"), path.join(destEngineDir, "Data"), linkType);
  }
  for (const ent of fs.readdirSync(path.join(srcEngineDir, "PoE2"), { withFileTypes: true })) {
    if (ent.name.toLowerCase() === "launchserver.lua") continue;
    const from = path.join(srcEngineDir, "PoE2", ent.name);
    const to = path.join(poe2Dest, ent.name);
    if (ent.isDirectory()) fs.symlinkSync(from, to, linkType);
    else fs.copyFileSync(from, to);
  }
}

function removeTmpDirSafe(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows may briefly hold a junction handle after child exit; best-effort cleanup.
  }
}

async function readCanonicalTreeFingerprint(client: BridgeClient): Promise<{
  readonly allocatedNodes: readonly number[];
  readonly allocMode: number;
  readonly nodeModes: Readonly<Record<string, number>>;
  readonly combinedDps: number;
}> {
  const [ts, ws, st] = await Promise.all([
    client.call("get_tree_state", {}),
    client.call("get_weapon_set_state", {}),
    client.call("get_stats", {}),
  ]);
  const allocatedNodes = Array.isArray(ts.allocatedNodes)
    ? ts.allocatedNodes
        .filter((n): n is number => typeof n === "number")
        .map((n) => Math.trunc(n))
        .sort((a, b) => a - b)
    : [];
  const rawModes = isRecord(ws.nodeModes) ? ws.nodeModes : {};
  const nodeModes: Record<string, number> = {};
  for (const id of allocatedNodes) {
    nodeModes[String(id)] = Math.trunc(readOptionalNumber(rawModes, String(id)) ?? 0);
  }
  const statsRec = isRecord(st.stats) ? st.stats : st;
  return {
    allocatedNodes,
    allocMode: Math.trunc(readOptionalNumber(ws, "allocMode") ?? 0),
    nodeModes,
    combinedDps: Number((readOptionalNumber(statsRec, "CombinedDPS") ?? 0).toFixed(2)),
  };
}

function assertNoOpError(err: unknown): boolean {
  return (
    err instanceof Error &&
    "code" in err &&
    err.code === "POE2-NO-OP" &&
    "exitCode" in err &&
    err.exitCode === 1
  );
}

describe("live PoB2 LuaJIT LaunchServer.lua gate downgrade & what-if --alloc-mode contracts", () => {
  it("boots real PoB2 LuaJIT cleanly without LaunchServer.lua and still fails when a required gate probe fails", async (t) => {
    const engineDir = resolveLiveEngineDir();
    if (engineDir.length === 0) {
      t.skip("live PoB2 engine not installed");
      return;
    }
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-gate-"));
    const mirrorNoLs = path.join(tmpRoot, "eng-no-ls");
    const runtimeNoLs = path.join(tmpRoot, "rt-no-ls");
    const mirrorBadProbe = path.join(tmpRoot, "eng-bad-probe");
    const runtimeBadProbe = path.join(tmpRoot, "rt-bad-probe");
    fs.mkdirSync(runtimeNoLs, { recursive: true });
    fs.mkdirSync(runtimeBadProbe, { recursive: true });
    mirrorEngineWithoutLaunchServer(engineDir, mirrorNoLs);
    assert.equal(fs.existsSync(path.join(mirrorNoLs, "PoE2", "LaunchServer.lua")), false);

    const clientOk = new BridgeClient({ engineDir: mirrorNoLs, runtimeDir: runtimeNoLs });
    const failingBridgeLua = [
      "PobToolsBridgeSetDispatcher(function() return { ok = true } end)",
      'PobToolsBridgeEmit("gate_result", { ok = false, failed = { "LaunchServer.lua present (OAuth loopback)", "main.modes.BUILD" }, optional = {} })',
      'PobToolsBridgeEmit("hello", { protocol = 1, bridge = "0.2.0", pobVersion = "1.0.0" })',
    ].join("\n");
    mirrorEngineWithoutLaunchServer(engineDir, mirrorBadProbe, failingBridgeLua);
    const clientFail = new BridgeClient({
      engineDir: mirrorBadProbe,
      runtimeDir: runtimeBadProbe,
      skipVersionProbe: true,
    });
    try {
      const startOk = await clientOk.start();
      assert.equal(startOk.ok, true, startOk.ok ? "" : startOk.error.message);
      await clientOk.call("import_code", {
        code: xmlToShareCode(LIVE_POE2_RANGER_XML),
        mode: "replace",
      });
      const statsRes = await clientOk.call("get_stats", {});
      assert.ok(isRecord(statsRes.stats));

      const startFail = await clientFail.start();
      assert.equal(startFail.ok, false);
      if (!startFail.ok) {
        assert.equal(startFail.error.code, "POE2-LUA-LOAD-ERROR");
        assert.match(startFail.error.message, /main\.modes\.BUILD/);
        assert.doesNotMatch(startFail.error.message, /LaunchServer\.lua/);
      }
    } finally {
      await clientOk.close();
      await clientFail.close();
      removeTmpDirSafe(tmpRoot);
    }
  });

  it("enforces live LuaJIT whatIfTree --alloc-mode NO-OP, WS1->WS2 switch, failed attribute batch rollback & compound --apply allocMode restore", async (t) => {
    const engineDir = resolveLiveEngineDir();
    if (engineDir.length === 0) {
      t.skip("live PoB2 engine not installed");
      return;
    }
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-allocmode-"));
    const client = new BridgeClient({ engineDir, runtimeDir });
    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true, startRes.ok ? "" : startRes.error.message);
      await client.call("import_code", {
        code: xmlToShareCode(LIVE_POE2_RANGER_XML),
        mode: "replace",
      });
      const worker = createBridgeClientWorkerAdapter(client, { engineDir });

      const treeState = await client.call("get_tree_state", {});
      const allocated = new Set(
        Array.isArray(treeState.allocatedNodes)
          ? treeState.allocatedNodes
              .filter((n): n is number => typeof n === "number")
              .map((n) => Math.trunc(n))
          : [],
      );
      assert.ok(allocated.has(38143));

      const topo = await client.call("get_tree_topology", {});
      const rawNodes = Array.isArray(topo.nodes) ? topo.nodes : [];
      let reachableNormalId: number | undefined;
      let reachableAttrId: number | undefined;
      for (const raw of rawNodes) {
        if (!isRecord(raw)) continue;
        const id = readOptionalNumber(raw, "id");
        if (id === undefined || allocated.has(Math.trunc(id))) continue;
        if (raw.isAscendancy === true || raw.isKeystone === true || raw.isJewelSocket === true) {
          continue;
        }
        const nbs = Array.isArray(raw.neighbors)
          ? raw.neighbors.filter((n): n is number => typeof n === "number")
          : [];
        if (!nbs.some((nb) => allocated.has(Math.trunc(nb)))) continue;
        const name = typeof raw.name === "string" ? raw.name : "";
        if (name === "Attribute" && reachableAttrId === undefined) {
          reachableAttrId = Math.trunc(id);
        } else if (name !== "Attribute" && reachableNormalId === undefined) {
          reachableNormalId = Math.trunc(id);
        }
      }
      assert.ok(
        reachableNormalId !== undefined,
        "expected reachable unallocated non-attribute node",
      );

      const baselineFp = await readCanonicalTreeFingerprint(client);

      // 1. Main-tree allocated node + allocMode=1 MUST reject with POE2-NO-OP & zero residue.
      await assert.rejects(
        () => whatIfTree(worker, { treeNode: 38143, allocMode: 1 }),
        assertNoOpError,
      );
      await assert.rejects(
        () => whatIfTree(worker, { addNodes: [38143], allocMode: 1 }),
        assertNoOpError,
      );

      // 2. Unallocated reachable node + allocMode=1 succeeds in CoW with zero residue.
      const ws1Preview = await whatIfTree(worker, { treeNode: reachableNormalId, allocMode: 1 });
      assert.equal(ws1Preview.applied, false);
      assert.equal(
        ws1Preview.ops.some((o) => o.op === "tree_click" && o.noOp === false),
        true,
      );
      assert.deepEqual(await readCanonicalTreeFingerprint(client), baselineFp);

      // 3. Compound --apply with valid level change + no-op tree allocMode restores spec.allocMode=0!
      const compoundRes = await whatIfApply(worker, {
        config: { level: 91 },
        tree: { tree_node: 38143, alloc_mode: 1 },
      });
      assert.equal(compoundRes.applied, true);
      const wsAfterCompound = await client.call("get_weapon_set_state", {});
      assert.equal(readOptionalNumber(wsAfterCompound, "allocMode"), 0);

      // 4. Commit node in WS1, then verify WS1->WS1 NO-OP and WS1->WS2 switch (single & batch).
      await whatIfTree(worker, { treeNode: reachableNormalId, allocMode: 1 }, { apply: true });
      const ws1Fp = await readCanonicalTreeFingerprint(client);
      assert.equal(ws1Fp.nodeModes[String(reachableNormalId)], 1);
      await assert.rejects(
        () => whatIfTree(worker, { treeNode: reachableNormalId, allocMode: 1 }),
        assertNoOpError,
      );
      const switchSingle = await whatIfTree(worker, { treeNode: reachableNormalId, allocMode: 2 });
      assert.equal(switchSingle.applied, false);
      assert.equal(
        switchSingle.ops.some((o) => o.op === "tree_click" && o.noOp === false),
        true,
      );
      const switchBatch = await whatIfTree(worker, { addNodes: [reachableNormalId], allocMode: 2 });
      assert.equal(switchBatch.applied, false);
      assert.equal(
        switchBatch.ops.some((o) => o.op === "tree_add_nodes" && o.noOp === false),
        true,
      );
      assert.deepEqual(await readCanonicalTreeFingerprint(client), ws1Fp);

      // 5. If a reachable +5 Attribute node exists, test WS1 allocation + blocked batch WS switch
      // rollback (if click #2 requests attribute choice, CoW must preserve the WS1 allocation).
      if (reachableAttrId !== undefined) {
        await client.call("set_alloc_mode", { mode: 1 });
        await client.call("tree_attribute", { id: reachableAttrId, attribute: 2 });
        const wsStateBefore = await client.call("get_weapon_set_state", {});
        const preModes = isRecord(wsStateBefore.nodeModes) ? wsStateBefore.nodeModes : {};
        if (readOptionalNumber(preModes, String(reachableAttrId)) === 1) {
          const attrFp = await readCanonicalTreeFingerprint(client);
          await assert.rejects(
            () => whatIfTree(worker, { addNodes: [reachableAttrId], allocMode: 2 }),
            assertNoOpError,
          );
          assert.deepEqual(await readCanonicalTreeFingerprint(client), attrFp);

          // 6. Compound --apply combining a valid level change with the inevitably failing +5 Attribute
          // WS1->WS2 switch MUST self-heal the attribute node back to WS1 with zero silent deletion!
          const compoundAttrApply = await whatIfApply(worker, {
            ops: [
              { config: { level: 92 } },
              { tree: { add_nodes: [reachableAttrId], alloc_mode: 2 } },
            ],
          });
          assert.equal(compoundAttrApply.applied, true);
          const afterCompoundAttr = await readCanonicalTreeFingerprint(client);
          assert.equal(afterCompoundAttr.allocatedNodes.includes(reachableAttrId), true);
          assert.equal(afterCompoundAttr.nodeModes[String(reachableAttrId)], 1);
          const infoAfter = await client.call("get_build_info", {});
          assert.equal(readOptionalNumber(infoAfter, "level"), 92);
        }
      }
    } finally {
      await client.close();
      removeTmpDirSafe(runtimeDir);
    }
  });
});
