// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  BridgeClient,
  buildEngineLaunchSpec,
  detectLatestTreeVersion,
  discoverLatestTreeVersion,
  findTreeLua,
  isValidEngineDir,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import {
  hasNativeTree10,
  materializeTree10Overlay,
  probeTree10OverlayAvailability,
} from "../src/tree/overlay.js";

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

function makeMockEngine(
  root: string,
  opts: { withPassiveTreeLua?: boolean; withNative10?: boolean } = {},
): string {
  const gameDir = path.join(root, "PoE2");
  const td05 = path.join(gameDir, "TreeData", "0_5");
  fs.mkdirSync(td05, { recursive: true });
  fs.mkdirSync(path.join(root, "Data", "bridge"), { recursive: true });
  fs.writeFileSync(path.join(gameDir, "Launch.lua"), "-- mock\n", "utf8");
  fs.writeFileSync(path.join(gameDir, "GameVersions.lua"), "-- mock\n", "utf8");
  fs.writeFileSync(path.join(gameDir, "lua51.dll"), "", "utf8");
  fs.writeFileSync(path.join(gameDir, "zlib1.dll"), "", "utf8");
  fs.writeFileSync(path.join(root, "Data", "bridge", "bridge.lua"), "-- mock\n", "utf8");
  fs.writeFileSync(path.join(td05, "tree.lua"), "return { nodes = {} }\n", "utf8");
  if (opts.withPassiveTreeLua) {
    fs.mkdirSync(path.join(gameDir, "Classes"), { recursive: true });
    fs.writeFileSync(path.join(gameDir, "Classes", "PassiveTree.lua"), "-- mock\n", "utf8");
  }
  if (opts.withNative10) {
    const td10 = path.join(gameDir, "TreeData", "1_0");
    fs.mkdirSync(td10, { recursive: true });
    fs.writeFileSync(path.join(td10, "tree.lua"), "return { nodes = {}, native = true }\n", "utf8");
  }
  return root;
}

describe("@pob4agents/lua-bridge 1.0 passive tree overlay", () => {
  it("materializes tree_1_0.lua atomically into cacheDir, stays idempotent, and leaves engineDir untouched", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-overlay-unit-"));
    try {
      const engDir = makeMockEngine(path.join(tmp, "engine"), { withPassiveTreeLua: true });
      const cacheDir = path.join(tmp, "cache");
      const assets = locatePoe2Assets();

      assert.equal(hasNativeTree10(engDir), false);

      const first = materializeTree10Overlay({
        engineDir: engDir,
        cacheDir,
        assetsDir: assets.assetsRoot,
        env: {},
      });
      assert.ok(first !== null);
      assert.equal(first.version, "1_0");
      assert.equal(first.source, "asset-cache");
      assert.ok(first.sha256 !== null && first.sha256.length === 64);
      assert.equal(fs.existsSync(first.filePath), true);
      assert.ok(first.filePath.startsWith(cacheDir), "must write into cacheDir, never engineDir");
      assert.equal(
        fs.existsSync(path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua")),
        false,
        "engineDir/PoE2 must never be polluted",
      );

      // No leftover staging temp files
      const siblings = fs.readdirSync(path.dirname(first.filePath));
      assert.deepEqual(siblings, [path.basename(first.filePath)]);

      // Idempotent second call reuses existing materialized file without rewriting
      const mtimeBefore = fs.statSync(first.filePath).mtimeMs;
      const second = materializeTree10Overlay({
        engineDir: engDir,
        cacheDir,
        assetsDir: assets.assetsRoot,
        env: {},
      });
      assert.ok(second !== null);
      assert.equal(second.filePath, first.filePath);
      assert.equal(fs.statSync(second.filePath).mtimeMs, mtimeBefore);

      // Disabled via env var
      const disabled = materializeTree10Overlay({
        engineDir: engDir,
        cacheDir,
        assetsDir: assets.assetsRoot,
        env: { POB2_DISABLE_TREE_1_0_OVERLAY: "1" },
      });
      assert.equal(disabled, null);

      // buildEngineLaunchSpec injects POB2_TREE_1_0_LUA_PATH
      const spec = buildEngineLaunchSpec({
        engineDir: engDir,
        runtimeDir: path.join(tmp, "runtime"),
        assetsDir: assets.assetsRoot,
        platform: "win32",
        env: { POB2_CACHE_DIR: cacheDir },
      });
      assert.equal(spec.env.POB2_TREE_1_0_LUA_PATH, first.filePath);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("retires automatically when native upstream TreeData/1_0/tree.lua exists and keeps mock 0_5 dirs isolated", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-overlay-retire-"));
    try {
      const assets = locatePoe2Assets();
      const cacheDir = path.join(tmp, "cache");

      // Native upstream 1_0 engine: overlay retires completely
      const nativeEng = makeMockEngine(path.join(tmp, "native-engine"), {
        withPassiveTreeLua: true,
        withNative10: true,
      });
      assert.equal(hasNativeTree10(nativeEng), true);
      assert.equal(
        materializeTree10Overlay({
          engineDir: nativeEng,
          cacheDir,
          assetsDir: assets.assetsRoot,
          env: {},
        }),
        null,
      );
      const nativeFound = findTreeLua(nativeEng, "1_0", {
        cacheDir,
        assetsDir: assets.assetsRoot,
        env: {},
      });
      assert.equal(
        nativeFound?.filePath,
        path.join(nativeEng, "PoE2", "TreeData", "1_0", "tree.lua"),
      );
      const nativeSpec = buildEngineLaunchSpec({
        engineDir: nativeEng,
        runtimeDir: path.join(tmp, "rt-native"),
        assetsDir: assets.assetsRoot,
        platform: "win32",
        env: { POB2_CACHE_DIR: cacheDir },
      });
      assert.equal(nativeSpec.env.POB2_TREE_1_0_LUA_PATH, undefined);

      // Minimal mock 0_5 engine (without Classes/PassiveTree.lua): implicit discovery stays on 0_5,
      // while explicit treeVersion="1_0" resolves to the overlay.
      const mockEng = makeMockEngine(path.join(tmp, "mock-engine"), { withPassiveTreeLua: false });
      assert.equal(discoverLatestTreeVersion(mockEng, "0_5", { cacheDir, env: {} }), "0_5");
      const explicit10 = findTreeLua(mockEng, "1_0", {
        cacheDir,
        assetsDir: assets.assetsRoot,
        env: {},
      });
      assert.equal(explicit10?.version, "1_0");
      assert.ok(explicit10?.filePath.startsWith(cacheDir));

      // Real engine layout (with Classes/PassiveTree.lua): read-only version detection
      // promotes 1_0 without writing any overlay cache files to disk, while findTreeLua
      // always returns a directly readable .lua file path (never .lua.gz).
      const realLayoutEng = makeMockEngine(path.join(tmp, "real-layout"), {
        withPassiveTreeLua: true,
      });
      const readOnlyCacheDir = path.join(tmp, "readonly-cache");
      assert.equal(
        detectLatestTreeVersion(realLayoutEng, {
          cacheDir: readOnlyCacheDir,
          assetsDir: assets.assetsRoot,
          env: {},
        }),
        "1_0",
      );
      assert.equal(
        discoverLatestTreeVersion(realLayoutEng, "0_5", {
          cacheDir: readOnlyCacheDir,
          assetsDir: assets.assetsRoot,
          env: {},
        }),
        "1_0",
      );
      assert.equal(
        fs.existsSync(readOnlyCacheDir),
        false,
        "detectLatestTreeVersion / discoverLatestTreeVersion must not write overlay cache files",
      );
      const materializedTree = findTreeLua(realLayoutEng, undefined, {
        cacheDir: readOnlyCacheDir,
        assetsDir: assets.assetsRoot,
        env: {},
      });
      assert.equal(materializedTree?.version, "1_0");
      assert.equal(materializedTree?.filePath.endsWith(".lua"), true);
      assert.equal(materializedTree?.filePath.endsWith(".lua.gz"), false);
      assert.ok(
        materializedTree !== null &&
          fs.readFileSync(materializedTree.filePath, "utf8").includes("return"),
      );
      assert.equal(
        discoverLatestTreeVersion(realLayoutEng, "0_5", {
          allowOverlay: false,
          cacheDir,
          assetsDir: assets.assetsRoot,
          env: {},
        }),
        "0_5",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("returns null without TreeData unless allowOverlay is true and rejects non-gzip tree_1_0.lua.gz", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-overlay-negative-"));
    try {
      const assets = locatePoe2Assets();
      const cacheDir = path.join(tmp, "cache");

      // Engine dir with no TreeData directory returns null unless allowOverlay === true.
      const emptyEng = path.join(tmp, "no-treedata-engine");
      fs.mkdirSync(path.join(emptyEng, "PoE2"), { recursive: true });
      assert.equal(
        detectLatestTreeVersion(emptyEng, {
          cacheDir,
          assetsDir: assets.assetsRoot,
          env: {},
        }),
        null,
      );
      assert.equal(
        detectLatestTreeVersion(emptyEng, {
          allowOverlay: false,
          cacheDir,
          assetsDir: assets.assetsRoot,
          env: {},
        }),
        null,
      );
      assert.equal(
        detectLatestTreeVersion(emptyEng, {
          allowOverlay: true,
          cacheDir,
          assetsDir: assets.assetsRoot,
          env: {},
        }),
        "1_0",
      );
      assert.equal(fs.existsSync(cacheDir), false);

      // Corrupt non-gzip tree_1_0.lua.gz is rejected by 2-byte gzip magic probe (0x1f 0x8b)
      // without decompressing or writing cache files, keeping detectLatestTreeVersion aligned with findTreeLua.
      const corruptAssetsRoot = path.join(tmp, "corrupt-assets");
      fs.mkdirSync(path.join(corruptAssetsRoot, "lua"), { recursive: true });
      fs.mkdirSync(path.join(corruptAssetsRoot, "data"), { recursive: true });
      fs.writeFileSync(path.join(corruptAssetsRoot, "lua", "headless_runner.lua"), "-- stub\n");
      fs.writeFileSync(path.join(corruptAssetsRoot, "data", "mechanics_facts.json"), "[]\n");
      fs.writeFileSync(path.join(corruptAssetsRoot, "data", "modsview_weights.json.gz"), "stub");
      const corruptGzPath = path.join(corruptAssetsRoot, "data", "tree_1_0.lua.gz");

      const realLayoutEng = makeMockEngine(path.join(tmp, "real-layout"), {
        withPassiveTreeLua: true,
      });

      for (const payload of [Buffer.from("not-a-gzip-file", "utf8"), Buffer.from([0x1f])]) {
        fs.writeFileSync(corruptGzPath, payload);
        assert.equal(
          probeTree10OverlayAvailability({
            engineDir: realLayoutEng,
            cacheDir,
            assetsDir: corruptAssetsRoot,
            env: {},
          }),
          null,
        );
        assert.equal(
          detectLatestTreeVersion(realLayoutEng, {
            cacheDir,
            assetsDir: corruptAssetsRoot,
            env: {},
          }),
          "0_5",
        );
        assert.equal(
          detectLatestTreeVersion(emptyEng, {
            allowOverlay: true,
            cacheDir,
            assetsDir: corruptAssetsRoot,
            env: {},
          }),
          null,
        );
        assert.equal(
          findTreeLua(realLayoutEng, undefined, {
            cacheDir,
            assetsDir: corruptAssetsRoot,
            env: {},
          })?.version,
          "0_5",
        );
      }

      // Positive control on the same synthetic assets dir: valid gzip header passes read-only probe,
      // while truncated/corrupt gzip payload returns null on materializeTree10Overlay and falls back to 0_5.
      fs.writeFileSync(corruptGzPath, Buffer.from([0x1f, 0x8b, 0x08, 0x00]));
      const probed = probeTree10OverlayAvailability({
        engineDir: realLayoutEng,
        cacheDir,
        assetsDir: corruptAssetsRoot,
        env: {},
      });
      assert.equal(probed?.version, "1_0");
      assert.equal(probed?.source, "asset-cache");
      assert.equal(fs.existsSync(cacheDir), false);
      assert.equal(
        materializeTree10Overlay({
          engineDir: realLayoutEng,
          cacheDir,
          assetsDir: corruptAssetsRoot,
          env: {},
        }),
        null,
      );
      assert.equal(
        findTreeLua(realLayoutEng, undefined, {
          cacheDir,
          assetsDir: corruptAssetsRoot,
          env: {},
        })?.version,
        "0_5",
      );
      assert.equal(fs.existsSync(cacheDir), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("retires Lua overlay shield silently when native TreeData/1_0/tree.lua exists in cwd", {
    skip: !hasRealEngine,
  }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lua-overlay-retire-"));
    try {
      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const workDir = path.join(tmp, "cwd");
      const harnessDir = path.join(tmp, "harness");
      fs.mkdirSync(path.join(workDir, "TreeData", "1_0"), { recursive: true });
      fs.mkdirSync(harnessDir, { recursive: true });
      fs.writeFileSync(
        path.join(workDir, "TreeData", "1_0", "tree.lua"),
        "return { native = true }\n",
        "utf8",
      );
      const dummyOverlay = path.join(tmp, "overlay.lua");
      fs.writeFileSync(dummyOverlay, "return { overlay = true }\n", "utf8");

      const script = `
local game_dir = (arg and arg[1] or "."):gsub("\\\\", "/")
package.path = game_dir .. "/lua/?.lua;" .. game_dir .. "/?.lua;" .. ${JSON.stringify(`${luaDir}/?.lua;`)} .. (package.path or "")
local dkjson = require("dkjson")
local ov = dofile(${JSON.stringify(`${luaDir}/poe2_tree_1_0_overlay_shield.lua`)})
local active = ov.install_pre_launch()
local diag = ov.get_diagnostics()
io.stdout:write(dkjson.encode({ active = active, diag = diag }), "\\n")
io.stdout:flush()
`;
      fs.writeFileSync(path.join(harnessDir, "headless_runner.lua"), script, "utf8");
      const spec = buildEngineLaunchSpec({
        engineDir: liveEngineDir,
        runtimeDir: path.join(tmp, "rt"),
        luaDir: harnessDir,
        slotName: "retire-unit",
        env: { ...process.env, POB2_TREE_1_0_LUA_PATH: dummyOverlay },
      });
      const out = execFileSync(spec.exe, [...spec.args], {
        cwd: workDir,
        env: { ...spec.env, POB2_TREE_1_0_LUA_PATH: dummyOverlay },
        encoding: "utf8",
        timeout: 20_000,
      }).trim();
      const parsed: unknown = JSON.parse(out);
      assert.equal(isRecord(parsed), true);
      if (!isRecord(parsed)) return;
      assert.equal(ownValue(parsed, "active"), false);
      const diag = ownValue(parsed, "diag");
      assert.equal(isRecord(diag), true);
      if (!isRecord(diag)) return;
      assert.equal(ownValue(diag, "retired"), true);
      assert.equal(ownValue(diag, "reason"), "upstream_native_present");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("boots live LuaJIT PoB2 with 1.0 tree (native self-retirement or overlay), validates Duelist/Shadow/radii, and preserves 0.5.5 compat", {
    skip: !hasRealEngine,
  }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-1_0-smoke-"));
    const assets = locatePoe2Assets();
    const native10 = hasNativeTree10(liveEngineDir);
    if (native10) {
      assert.equal(
        materializeTree10Overlay({
          engineDir: liveEngineDir,
          assetsDir: assets.assetsRoot,
          runtimeDir: path.join(tmp, "rt"),
        }),
        null,
        "TS materializeTree10Overlay must return null when upstream TreeData/1_0 is native",
      );
    }
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir: path.join(tmp, "rt"),
      assetsDir: assets.assetsRoot,
      slotName: "live-1_0-smoke",
      env: { ...process.env, POB2_ASSETS_DIR: assets.assetsRoot },
    });
    try {
      const ver = await client.call("version", {});
      const caps = ownValue(ver, "caps");
      assert.equal(isRecord(caps), true);
      if (native10) {
        assert.equal(isRecord(caps) && ownValue(caps, "tree10Overlay"), false);
        assert.equal(isRecord(caps) && ownValue(caps, "tree10OverlayRetired"), true);
        const diag = await client.call("get_engine_diagnostics", {});
        const shield = ownValue(diag, "tree10OverlayShield");
        assert.equal(isRecord(shield) && ownValue(shield, "retired"), true);
        assert.equal(isRecord(shield) && ownValue(shield, "active"), false);
      } else {
        assert.equal(isRecord(caps) && ownValue(caps, "tree10Overlay"), true);
      }

      const topo = await client.call("get_tree_topology", { version: "1_0" });
      assert.equal(readOptionalString(topo, "treeVersion"), "1_0");
      const nodesRaw = ownValue(topo, "nodes");
      assert.equal(isUnknownArray(nodesRaw), true);
      const nodes = isUnknownArray(nodesRaw) ? nodesRaw : [];
      let notables = 0;
      let keystones = 0;
      let ascStarts = 0;
      for (const n of nodes) {
        if (!isRecord(n)) continue;
        if (ownValue(n, "isNotable") === true) notables += 1;
        if (ownValue(n, "isKeystone") === true) keystones += 1;
        if (ownValue(n, "isAscendancyStart") === true) ascStarts += 1;
      }
      if (native10) {
        assert.ok(notables >= 1200, `Expected >=1200 notables on native 1_0 tree, got ${notables}`);
        assert.ok(keystones >= 35, `Expected >=35 keystones on native 1_0 tree, got ${keystones}`);
        assert.ok(ascStarts >= 26, `Expected >=26 ascStarts on native 1_0 tree, got ${ascStarts}`);
      } else {
        assert.equal(notables, 1326);
        assert.equal(keystones, 38);
        assert.equal(ascStarts, 26);
      }

      const radiiRaw = ownValue(topo, "jewelRadii");
      assert.equal(isUnknownArray(radiiRaw) && radiiRaw.length >= 4, true);
      if (isUnknownArray(radiiRaw) && isRecord(radiiRaw[0])) {
        const outer = ownValue(radiiRaw[0], "outer");
        assert.equal(
          native10 ? outer === 1000 || outer === 700 : outer === 700,
          true,
          `unexpected jewelRadii[0].outer=${String(outer)}`,
        );
      }

      // Duelist (Master at Arms) + warband overrides 19007/19993/20051 + Shadow (Assassin)
      const testBuilds = [
        {
          className: "Duelist",
          ascName: "Master at Arms",
          classId: 3,
          ascId: 1,
          nodes: "50986,62386,635,19007,15234",
        },
        {
          className: "Shadow",
          ascName: "Assassin",
          classId: 4,
          ascId: 1,
          nodes: "44683,5162",
        },
      ] as const;

      for (const tb of testBuilds) {
        const xml = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          "<PathOfBuilding2>",
          `  <Build level="90" targetVersion="0_1" className="${tb.className}" ascendClassName="${tb.ascName}" mainSocketGroup="1"/>`,
          `  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="${tb.classId}" ascendClassId="${tb.ascId}" nodes="${tb.nodes}"/></Tree>`,
          '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
          '  <Items activeItemSet="1"><ItemSet id="1"/></Items>',
          '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
          "</PathOfBuilding2>",
        ].join("\n");
        const imp = await client.call(
          "import_code",
          { code: xmlToShareCode(xml), mode: "replace" },
          30_000,
        );
        assert.equal(readOptionalString(imp, "className"), tb.className);
        assert.equal(readOptionalString(imp, "ascendClassName"), tb.ascName);
        const diag = await client.call("get_engine_diagnostics", {});
        const mos = ownValue(diag, "mainOutputShield");
        assert.equal(isRecord(mos) && ownValue(mos, "triggered"), false);
      }

      // Legacy 0_5 build compatibility
      const xml05 = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<PathOfBuilding2>",
        '  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1"/>',
        '  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828"/></Tree>',
        '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
        '  <Items activeItemSet="1"><ItemSet id="1"/></Items>',
        '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
        "</PathOfBuilding2>",
      ].join("\n");
      const imp05 = await client.call(
        "import_code",
        { code: xmlToShareCode(xml05), mode: "replace" },
        30_000,
      );
      assert.equal(readOptionalString(imp05, "className"), "Ranger");
      assert.equal(readOptionalString(imp05, "ascendClassName"), "Deadeye");
      const warns05 = ownValue(imp05, "engineWarnings");
      assert.equal(
        warns05 === undefined || (isUnknownArray(warns05) && warns05.length === 0),
        true,
      );
    } finally {
      await client.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
