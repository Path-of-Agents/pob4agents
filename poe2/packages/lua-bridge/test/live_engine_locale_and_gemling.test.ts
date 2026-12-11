// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  BridgeClient,
  discoverLatestTreeVersion,
  isValidEngineDir,
  loadClassSpecsFromTree,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import { resolveGameDir } from "../src/engine_command.js";
import { readTreeLuaNodes } from "../src/tree/nodes.js";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

// Ranger start (50459) plus 4 connected normal passive nodes so points.used === 4 (> 0).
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
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("live headless LuaJIT locale switching and Gemling alt-quality RPCs", () => {
  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("verifies zh_translate.lua lazy dictionary and TW-fallback loading on real LuaJIT", {
    skip: !hasRealEngine,
  }, () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-zh-lazy-"));
    try {
      const dataRoot = path.join(runtimeDir, "data");
      const cnDir = path.join(dataRoot, "poe2", "zh-rCN");
      const twDir = path.join(dataRoot, "poe2", "zh-rTW");
      fs.mkdirSync(cnDir, { recursive: true });
      fs.mkdirSync(twDir, { recursive: true });
      fs.writeFileSync(
        path.join(cnDir, "ui.json"),
        JSON.stringify({ entries: { "CN Direct": "简中直出" } }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(twDir, "pob_manual.json"),
        JSON.stringify({ entries: { "TW Fallback Entry": "繁體後備詞條" } }),
        "utf8",
      );

      const assets = locatePoe2Assets();
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const posixDataRoot = dataRoot.replaceAll("\\", "/");
      const body = `
package.loaded.pob_host = dofile(${JSON.stringify(`${luaDir}/pob_host.lua`)})
local zt = dofile(${JSON.stringify(`${luaDir}/zh_translate.lua`)})
zt.install_pre_bridge(${JSON.stringify(posixDataRoot)}, { lang = "zh-CN" })
local after_install = zt.get_locale()
local cn_hit = zt.translate_display("CN Direct")
local after_cn = zt.set_locale("zh-CN")
local tw_hit = zt.translate_display("TW Fallback Entry")
local after_tw = zt.set_locale("zh-CN")
local en_state = zt.set_locale("en")
local en_pass = zt.translate_display("CN Direct")
io.stdout:write(dkjson.encode({
  loadedAfterInstall = after_install.dictLoaded,
  cnHit = cn_hit,
  loadedAfterCn = after_cn.dictLoaded,
  twFallbackAfterCn = after_cn.twFallback == true,
  twHit = tw_hit,
  twFallbackAfterTw = after_tw.twFallback == true,
  enTranslate = en_state.translate,
  enPass = en_pass,
}), "\\n")
io.stdout:flush()
`;
      const res = runLuajitHarness(liveEngineDir, runtimeDir, "zh-lazy", body);
      assert.equal(ownValue(res, "loadedAfterInstall"), false);
      assert.equal(ownValue(res, "cnHit"), "简中直出");
      assert.equal(ownValue(res, "loadedAfterCn"), true);
      assert.equal(ownValue(res, "twFallbackAfterCn"), false);
      assert.equal(typeof ownValue(res, "twHit"), "string");
      assert.notEqual(ownValue(res, "twHit"), "TW Fallback Entry");
      assert.equal(ownValue(res, "twFallbackAfterTw"), true);
      assert.equal(ownValue(res, "enTranslate"), false);
      assert.equal(ownValue(res, "enPass"), "CN Direct");
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("emits localized *Zh under zh-CN and updates get_tree_topology cache on set_locale zh-TW / en", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-zh-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "live-zh-locale",
      lang: "zh-CN",
      env: { ...process.env, POB2_LANG: "zh-CN" },
    });
    const indexNodes = (topo: Readonly<Record<string, unknown>>) => {
      const out = new Map<number, { readonly name: string; readonly nameZh: string | undefined }>();
      const raw = ownValue(topo, "nodes");
      assert.equal(isUnknownArray(raw), true);
      if (!isUnknownArray(raw)) return out;
      for (const item of raw) {
        if (!isRecord(item)) continue;
        const id = readOptionalNumber(item, "id");
        const name = readOptionalString(item, "name");
        if (id !== undefined && name !== undefined) {
          out.set(id, { name, nameZh: readOptionalString(item, "nameZh") });
        }
      }
      return out;
    };
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      assert.equal(client.getCaps().localeSwitch, true);
      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_POE2_RANGER_XML), mode: "replace" },
        30_000,
      );

      const infoCn = await client.call("get_build_info", {}, 20_000);
      const clsEn = readOptionalString(infoCn, "className");
      const clsCn = readOptionalString(infoCn, "classNameZh");
      assert.ok(clsCn !== undefined && clsCn.length > 0 && clsCn !== clsEn);

      const cnNodes = indexNodes(await client.call("get_tree_topology", {}, 20_000));
      assert.ok(cnNodes.size > 100);

      const twSet = await client.call("set_locale", { lang: "zh-TW" }, 20_000);
      assert.equal(readOptionalString(twSet, "lang"), "zh-TW");
      const twNodes = indexNodes(await client.call("get_tree_topology", {}, 20_000));

      let diffNodeId: number | null = null;
      for (const [id, cn] of cnNodes) {
        const tw = twNodes.get(id);
        if (
          cn.nameZh !== undefined &&
          cn.nameZh.length > 0 &&
          cn.nameZh !== cn.name &&
          tw?.nameZh !== undefined &&
          tw.nameZh.length > 0 &&
          tw.nameZh !== tw.name &&
          tw.nameZh !== cn.nameZh
        ) {
          diffNodeId = id;
          break;
        }
      }
      assert.notEqual(
        diffNodeId,
        null,
        "expected get_tree_topology to return distinct zh-CN vs zh-TW nameZh after set_locale",
      );

      await client.call("set_locale", { lang: "en" }, 20_000);
      const enNodes = indexNodes(await client.call("get_tree_topology", {}, 20_000));
      assert.equal(enNodes.get(diffNodeId ?? -1)?.nameZh, undefined);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("reports useAltGemQualityStats and effectiveQuality on real non-Gemling vs Gemling builds", {
    skip: !hasRealEngine,
  }, async () => {
    const treeVer = discoverLatestTreeVersion(liveEngineDir);
    const treeLuaPath = path.join(resolveGameDir(liveEngineDir), "TreeData", treeVer, "tree.lua");
    const nodes = readTreeLuaNodes(fs.readFileSync(treeLuaPath, "utf8"));
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const gemlingStart = nodes.find(
      (n) => n.isAscendancyStart && n.ascendancyName === "Gemling Legionnaire",
    );
    const advThaum = nodes.find(
      (n) => n.name === "Advanced Thaumaturgy" && n.ascendancyName === "Gemling Legionnaire",
    );
    const gemlingSpec = (loadClassSpecsFromTree(liveEngineDir) ?? []).find(
      (c) => c.ascendancyName === "Gemling Legionnaire",
    );
    assert.ok(gemlingStart !== undefined && advThaum !== undefined && gemlingSpec !== undefined);
    const prev = new Map<number, number | null>([[gemlingStart.id, null]]);
    const queue = [gemlingStart.id];
    while (queue.length > 0 && !prev.has(advThaum.id)) {
      const cur = queue.shift();
      if (cur === undefined) break;
      for (const nxt of byId.get(cur)?.connections ?? []) {
        if (!prev.has(nxt) && byId.get(nxt)?.ascendancyName === "Gemling Legionnaire") {
          prev.set(nxt, cur);
          queue.push(nxt);
        }
      }
    }
    const pathIds: number[] = [];
    for (let c: number | null | undefined = advThaum.id; c != null; c = prev.get(c)) {
      pathIds.push(c);
    }
    pathIds.reverse();
    assert.ok(pathIds.length >= 2 && pathIds[0] === gemlingStart.id);
    const gemlingXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="${gemlingSpec.className}" ascendClassName="Gemling Legionnaire" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="${treeVer}" classId="${gemlingSpec.classId}" ascendClassId="${gemlingSpec.ascendId}" nodes="${pathIds.join(",")}"/>
  </Tree>
  <Skills activeSkillSet="1"><SkillSet id="1">
    <Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Spark" level="20" quality="20" enabled="true"/></Skill>
  </SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-gemling-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "live-gemling",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_POE2_RANGER_XML), mode: "replace" },
        30_000,
      );
      const nonGemlingSkills = await client.call("list_skills", {}, 20_000);
      assert.equal(readOptionalBoolean(nonGemlingSkills, "useAltGemQualityStats"), false);

      await client.call(
        "import_code",
        { code: xmlToShareCode(gemlingXml), mode: "replace" },
        30_000,
      );
      const gemlingSkills = await client.call("list_skills", {}, 20_000);
      assert.equal(readOptionalBoolean(gemlingSkills, "useAltGemQualityStats"), true);
      const groups = ownValue(gemlingSkills, "groups");
      assert.equal(isUnknownArray(groups) && groups.length >= 1, true);
      const firstGroup = isUnknownArray(groups) && isRecord(groups[0]) ? groups[0] : {};
      const gems = ownValue(firstGroup, "gems");
      assert.equal(isUnknownArray(gems) && gems.length >= 1, true);
      const spark = isUnknownArray(gems) && isRecord(gems[0]) ? gems[0] : {};
      const q = readOptionalNumber(spark, "quality") ?? 0;
      const effQ = readOptionalNumber(spark, "effectiveQuality") ?? 0;
      assert.equal(q, 20);
      assert.ok(effQ > q, `expected Gemling effectiveQuality (${effQ}) > quality (${q})`);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
