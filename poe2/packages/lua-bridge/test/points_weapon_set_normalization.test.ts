// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, cleanPointsRecord, isValidEngineDir } from "../src/index.js";

describe("cleanPointsRecord 2-WS and 3-WS pointDisplay normalization", () => {
  it("preserves standard 4-pair (2 weapon set) pointDisplay payloads", () => {
    const cleaned = cleanPointsRecord({
      display: "^7115 / 124  24 / 24  24 / 24  8 / 8",
      used: 115,
      usedMax: 124,
      weaponSets: [
        { used: 24, max: 24 },
        { used: 24, max: 24 },
      ],
      ascUsed: 8,
      ascMax: 8,
      sockets: 3,
    });
    assert.ok(cleaned !== null);
    assert.equal(cleaned.used, 115);
    assert.equal(cleaned.usedMax, 124);
    assert.equal(cleaned.ascUsed, 8);
    assert.equal(cleaned.ascMax, 8);
    assert.equal(cleaned.sockets, 3);
    assert.deepEqual(cleaned.weaponSets, [
      { used: 24, max: 24 },
      { used: 24, max: 24 },
    ]);
  });

  it("repairs 5-pair Master at Arms pointDisplay where upstream bridge.lua mapped WS3 (24/30) onto ascUsed/ascMax", () => {
    const cleaned = cleanPointsRecord({
      display: "117 / 124 | 30 / 30 | 29 / 30 | 24 / 30 | 8 / 8",
      used: 117,
      usedMax: 124,
      weaponSets: [
        { used: 30, max: 30 },
        { used: 29, max: 30 },
      ],
      ascUsed: 24,
      ascMax: 30,
      sockets: 3,
    });
    assert.ok(cleaned !== null);
    assert.equal(cleaned.used, 117);
    assert.equal(cleaned.usedMax, 124);
    assert.equal(cleaned.ascUsed, 8);
    assert.equal(cleaned.ascMax, 8);
    assert.deepEqual(cleaned.weaponSets, [
      { used: 30, max: 30 },
      { used: 29, max: 30 },
      { used: 24, max: 30 },
    ]);
  });

  it("repairs 5-pair Master at Arms pointDisplay after clearing WS3 (0/30) so Ascendancy stays 8/8 instead of 0/30", () => {
    const cleaned = cleanPointsRecord({
      display: "117 / 124  30 / 30  29 / 30  0 / 30  8 / 8",
      used: 117,
      usedMax: 124,
      weaponSets: [
        { used: 30, max: 30 },
        { used: 29, max: 30 },
      ],
      ascUsed: 0,
      ascMax: 30,
      sockets: 3,
    });
    assert.ok(cleaned !== null);
    assert.equal(cleaned.ascUsed, 8);
    assert.equal(cleaned.ascMax, 8);
    assert.deepEqual(cleaned.weaponSets, [
      { used: 30, max: 30 },
      { used: 29, max: 30 },
      { used: 0, max: 30 },
    ]);
  });

  it("handles pathological long repeated digit/space strings linearly without ReDoS backtracking", () => {
    const adversarial = `${"0".repeat(50_000)} ${"0   ".repeat(10_000)} 0 / x  117 / 124  30/30  29 / 30  24 / 30  8 / 8`;
    const cleaned = cleanPointsRecord({
      display: adversarial,
      used: 117,
      usedMax: 124,
      ascUsed: 24,
      ascMax: 30,
    });
    assert.ok(cleaned !== null);
    assert.equal(cleaned.ascUsed, 8);
    assert.equal(cleaned.ascMax, 8);
    assert.deepEqual(cleaned.weaponSets, [
      { used: 30, max: 30 },
      { used: 29, max: 30 },
      { used: 24, max: 30 },
    ]);
  });
});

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

function buildMasterAtArmsThreeWsXml(includeWs3: boolean): string {
  // 50986 (Duelist start) -> 59779 (shared normal) -> 42350 (WS1), 97 (WS2), 11311 (WS3)
  // 62386 (MAA start) -> 34463 (small asc) -> 50042 (Manifold Master) -> 13437 (WS1 free), 18262 (WS2 free)
  const baseNodes = [50986, 59779, 42350, 97, 62386, 34463, 50042, 13437, 18262];
  if (includeWs3) {
    baseNodes.push(11311);
  }
  const ws3Tag = includeWs3 ? '\n      <WeaponSet3 nodes="11311"/>' : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="93" targetVersion="0_1" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="3" ascendClassId="1" nodes="${baseNodes.join(",")}">
      <WeaponSet1 nodes="42350,13437"/>
      <WeaponSet2 nodes="97,18262"/>${ws3Tag}
    </Spec>
  </Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

describe("live PoB2 1.0 poe2_points_shield Master at Arms regression", () => {
  it("excludes free Weapon Mastery nodes (13437/18262) from WS1/WS2 caps and keeps Ascendancy 2/8 across 3-WS and cleared-WS3 specs", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-points-shield-live-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "points_shield_live",
    });
    await client.start();
    try {
      await client.call(
        "import_code",
        { code: xmlToShareCode(buildMasterAtArmsThreeWsXml(true)), mode: "replace" },
        35_000,
      );
      const infoWithWs3 = await client.call("get_build_info", {});
      const diag = await client.call("get_engine_diagnostics", {});
      assert.ok(isRecord(diag.pointsShield));
      assert.ok(
        diag.pointsShield.installed === true || diag.pointsShield.upstreamFixed === true,
        `Expected pointsShield installed or upstreamFixed, got: ${JSON.stringify(diag.pointsShield)}`,
      );

      assert.ok(isRecord(infoWithWs3.points));
      const pts1 = infoWithWs3.points;
      assert.equal(pts1.ascUsed, 2, `Expected ascUsed=2, got ${JSON.stringify(pts1)}`);
      assert.equal(pts1.ascMax, 8, `Expected ascMax=8, got ${JSON.stringify(pts1)}`);
      assert.ok(isUnknownArray(pts1.weaponSets) && pts1.weaponSets.length === 3);
      const ws1a = isRecord(pts1.weaponSets[0]) ? pts1.weaponSets[0] : {};
      const ws2a = isRecord(pts1.weaponSets[1]) ? pts1.weaponSets[1] : {};
      const ws3a = isRecord(pts1.weaponSets[2]) ? pts1.weaponSets[2] : {};
      // Free Weapon Mastery nodes 13437/18262 must NOT increment WS1/WS2 beyond 1.
      assert.equal(ws1a.used, 1, `Free Mastery 13437 leaked into WS1: ${JSON.stringify(pts1)}`);
      assert.equal(ws2a.used, 1, `Free Mastery 18262 leaked into WS2: ${JSON.stringify(pts1)}`);
      assert.equal(ws3a.used, 1, `Expected WS3=1, got ${JSON.stringify(pts1)}`);

      // With WS3 cleared, 5-pair pointDisplay still emits 0/30 for WS3 — ascUsed/ascMax must stay 2/8 (not 0/30).
      await client.call(
        "import_code",
        { code: xmlToShareCode(buildMasterAtArmsThreeWsXml(false)), mode: "replace" },
        35_000,
      );
      const infoNoWs3 = await client.call("get_build_info", {});
      assert.ok(isRecord(infoNoWs3.points));
      assert.equal(infoNoWs3.points.ascUsed, 2);
      assert.equal(infoNoWs3.points.ascMax, 8);
      assert.ok(isUnknownArray(infoNoWs3.points.weaponSets));
      const ws3b = isRecord(infoNoWs3.points.weaponSets[2]) ? infoNoWs3.points.weaponSets[2] : {};
      assert.equal(ws3b.used, 0);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
