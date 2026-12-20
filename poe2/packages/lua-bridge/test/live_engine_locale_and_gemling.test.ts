// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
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
  findTreeLua,
  isValidEngineDir,
  loadClassSpecsFromTree,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import { loadOfficialCnOverrideBundle } from "../src/bridge/cn_override_loader.js";
import { readTreeLuaNodes } from "../src/tree/nodes.js";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

const UNTRANSLATED_CN_MARKER = "[无国服译名，保留英文]";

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

  it("verifies zh_translate.lua lazy loading, CN override priority, and abolished zh-CN TW fallback on real LuaJIT", {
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
        JSON.stringify({ entries: { "CN Direct": "简中直出", "Stale Entry": "旧版停更译名" } }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(twDir, "pob_manual.json"),
        JSON.stringify({ entries: { "TW Only Entry": "繁體專屬詞條" } }),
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
-- Missing CN term present only in zh-rTW MUST NOT silently fall back to TW
local tw_only_in_cn = zt.translate_display("TW Only Entry")
local tw_only_status = zt.translate_with_status("TW Only Entry")
local after_miss = zt.set_locale("zh-CN")
-- Inject official CN override: overrides stale zh-rCN and rescues missing entry
local ov_res = zt.set_cn_override({
  gems = { ["New 1.0 Gem"] = "国服新宝石" },
  merged = { ["Stale Entry"] = "官方国服覆盖" },
})
local stale_after_ov = zt.translate_with_status("Stale Entry")
local rescued_gem = _G.PobToolsGemNameZh(nil, "New 1.0 Gem")
-- Transient bridge.lua PobToolsSetDrawOverride(nil) must NEVER clear cn_override
_G.PobToolsSetDrawOverride({ ["Stale Entry"] = "临时绘制覆盖" })
local during_draw_ov = zt.translate_display("Stale Entry")
_G.PobToolsSetDrawOverride(nil)
local after_draw_ov = zt.translate_display("Stale Entry")
-- zh-TW stays pure TW and is completely unaffected by cn_override
local tw_state = zt.set_locale("zh-TW")
local tw_pure = zt.translate_display("TW Only Entry")
local tw_no_cn_leak = zt.translate_display("New 1.0 Gem")
-- en passes through unchanged
local en_state = zt.set_locale("en")
local en_pass = zt.translate_with_status("CN Direct")
io.stdout:write(dkjson.encode({
  loadedAfterInstall = after_install.dictLoaded,
  cnHit = cn_hit,
  loadedAfterCn = after_cn.dictLoaded,
  twFallbackAfterCn = after_cn.twFallback == true,
  twOnlyInCn = tw_only_in_cn,
  twOnlyStatus = tw_only_status,
  twFallbackAfterMiss = after_miss.twFallback == true,
  ovApplied = ov_res.applied,
  staleAfterOv = stale_after_ov,
  rescuedGem = rescued_gem,
  duringDrawOv = during_draw_ov,
  afterDrawOv = after_draw_ov,
  twLang = tw_state.lang,
  twPure = tw_pure,
  twNoCnLeak = tw_no_cn_leak,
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
      assert.equal(ownValue(res, "twOnlyInCn"), "TW Only Entry");
      assert.equal(ownValue(res, "twFallbackAfterMiss"), false);
      const missStatus = ownValue(res, "twOnlyStatus");
      assert.ok(isRecord(missStatus));
      assert.equal(readOptionalBoolean(missStatus, "matched"), false);
      assert.equal(readOptionalBoolean(missStatus, "untranslated"), true);
      assert.equal(readOptionalString(missStatus, "source"), "untranslated");
      assert.equal(readOptionalString(missStatus, "translated"), "TW Only Entry");
      assert.equal(
        readOptionalString(missStatus, "displayText"),
        `TW Only Entry ${UNTRANSLATED_CN_MARKER}`,
      );
      assert.equal(ownValue(res, "ovApplied"), 2);
      const staleStatus = ownValue(res, "staleAfterOv");
      assert.ok(isRecord(staleStatus));
      assert.equal(readOptionalString(staleStatus, "translated"), "官方国服覆盖");
      assert.equal(readOptionalString(staleStatus, "source"), "cn_override");
      assert.equal(readOptionalBoolean(staleStatus, "untranslated"), false);
      assert.equal(ownValue(res, "rescuedGem"), "国服新宝石");
      assert.equal(ownValue(res, "duringDrawOv"), "临时绘制覆盖");
      assert.equal(ownValue(res, "afterDrawOv"), "官方国服覆盖");
      assert.equal(ownValue(res, "twLang"), "zh-TW");
      assert.equal(ownValue(res, "twPure"), "繁體專屬詞條");
      assert.equal(ownValue(res, "twNoCnLeak"), "New 1.0 Gem");
      assert.equal(ownValue(res, "enTranslate"), false);
      const enPass = ownValue(res, "enPass");
      assert.ok(isRecord(enPass));
      assert.equal(readOptionalString(enPass, "translated"), "CN Direct");
      assert.equal(readOptionalBoolean(enPass, "untranslated"), false);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("lifts live zh-CN coverage across 1.0 Gems/Keystones/Notables/Ascendancy and passes official CN support names through support_rank_kernel.lua", {
    skip: !hasRealEngine,
  }, async () => {
    const assets = locatePoe2Assets();
    const cnBundle = loadOfficialCnOverrideBundle({ dataDir: assets.dataDir });
    assert.ok(cnBundle !== null, "expected 4-goldmine CN override bundle");

    // 1. Measure exact before/after zh-CN coverage in real LuaJIT against real engine Data/Gems.lua + tree_1_0.lua.gz
    const gemsLuaPath = path.join(liveEngineDir, "PoE2", "Data", "Gems.lua");
    assert.ok(fs.existsSync(gemsLuaPath), `expected engine Gems.lua at ${gemsLuaPath}`);
    const gemNames = new Set<string>();
    for (const m of fs.readFileSync(gemsLuaPath, "utf8").matchAll(/\bname\s*=\s*"([^"]+)"/g)) {
      if (m[1]) gemNames.add(m[1]);
    }
    const treeLua = zlib
      .gunzipSync(fs.readFileSync(path.join(assets.dataDir, "tree_1_0.lua.gz")))
      .toString("utf8");
    const treeNodes = readTreeLuaNodes(treeLua);
    const keystones = new Set<string>();
    const notables = new Set<string>();
    const ascendancyNotables = new Set<string>();
    for (const node of treeNodes) {
      if (node.isAscendancyStart || node.name.startsWith("[")) continue;
      if (node.ascendancyName && node.isNotable) ascendancyNotables.add(node.name);
      else if (!node.ascendancyName && node.isKeystone) keystones.add(node.name);
      else if (!node.ascendancyName && node.isNotable) notables.add(node.name);
    }

    const covRuntimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-zh-cov-"));
    try {
      const probeInputPath = path.join(covRuntimeDir, "probe_input.json");
      fs.writeFileSync(
        probeInputPath,
        JSON.stringify({
          gems: [...gemNames],
          keystones: [...keystones],
          notables: [...notables],
          ascendancy: [...ascendancyNotables],
          override: cnBundle.payload,
        }),
        "utf8",
      );
      const luaDir = assets.luaDir.replaceAll("\\", "/");
      const engineDataRoot = path.join(liveEngineDir, "Data").replaceAll("\\", "/");
      const posixInput = probeInputPath.replaceAll("\\", "/");
      const body = `
package.loaded.pob_host = dofile(${JSON.stringify(`${luaDir}/pob_host.lua`)})
local zt = dofile(${JSON.stringify(`${luaDir}/zh_translate.lua`)})
local f = assert(io.open(${JSON.stringify(posixInput)}, "rb"))
local input = dkjson.decode(f:read("*a"))
f:close()
zt.install_pre_bridge(${JSON.stringify(engineDataRoot)}, { lang = "zh-CN" })
local function count_hits(list, is_gem)
  local hits = 0
  for i = 1, #list do
    local nm = list[i]
    local zh = is_gem and _G.PobToolsGemNameZh(nil, nm) or zt.translate_display(nm)
    if type(zh) == "string" and zh ~= "" and zh ~= nm then hits = hits + 1 end
  end
  return hits
end
local before = {
  gems = count_hits(input.gems, true),
  keystones = count_hits(input.keystones, false),
  notables = count_hits(input.notables, false),
  ascendancy = count_hits(input.ascendancy, false),
}
zt.set_cn_override(input.override)
local after = {
  gems = count_hits(input.gems, true),
  keystones = count_hits(input.keystones, false),
  notables = count_hits(input.notables, false),
  ascendancy = count_hits(input.ascendancy, false),
}
io.stdout:write(dkjson.encode({
  totals = {
    gems = #input.gems,
    keystones = #input.keystones,
    notables = #input.notables,
    ascendancy = #input.ascendancy,
  },
  before = before,
  after = after,
}), "\\n")
io.stdout:flush()
`;
      const covRes = runLuajitHarness(liveEngineDir, covRuntimeDir, "zh-cov", body);
      const totals = ownValue(covRes, "totals");
      const before = ownValue(covRes, "before");
      const after = ownValue(covRes, "after");
      assert.ok(isRecord(totals) && isRecord(before) && isRecord(after));
      const gTot = readOptionalNumber(totals, "gems") ?? 0;
      const kTot = readOptionalNumber(totals, "keystones") ?? 0;
      const nTot = readOptionalNumber(totals, "notables") ?? 0;
      const aTot = readOptionalNumber(totals, "ascendancy") ?? 0;
      const gAfter = readOptionalNumber(after, "gems") ?? 0;
      const kAfter = readOptionalNumber(after, "keystones") ?? 0;
      const nAfter = readOptionalNumber(after, "notables") ?? 0;
      const aAfter = readOptionalNumber(after, "ascendancy") ?? 0;
      const gBefore = readOptionalNumber(before, "gems") ?? 0;
      const kBefore = readOptionalNumber(before, "keystones") ?? 0;
      const nBefore = readOptionalNumber(before, "notables") ?? 0;
      const aBefore = readOptionalNumber(before, "ascendancy") ?? 0;

      assert.equal(gAfter, gTot, `expected 100% Gem zh-CN coverage, got ${gAfter}/${gTot}`);
      assert.ok(gAfter > gBefore, `expected Gem rescue lift (${gBefore} -> ${gAfter})`);
      assert.equal(kAfter, kTot, `expected 100% Keystone zh-CN coverage, got ${kAfter}/${kTot}`);
      assert.ok(kAfter > kBefore, `expected Keystone rescue lift (${kBefore} -> ${kAfter})`);
      assert.ok(
        nAfter / nTot >= 0.989,
        `expected >=98.9% Notable zh-CN coverage, got ${nAfter}/${nTot}`,
      );
      assert.ok(nAfter > nBefore, `expected Notable rescue lift (${nBefore} -> ${nAfter})`);
      assert.ok(
        aAfter / aTot >= 0.958,
        `expected >=95.8% Ascendancy zh-CN coverage, got ${aAfter}/${aTot}`,
      );
      assert.ok(aAfter > aBefore, `expected Ascendancy rescue lift (${aBefore} -> ${aAfter})`);
    } finally {
      fs.rmSync(covRuntimeDir, { recursive: true, force: true });
    }
  });

  it("injects CN override automatically and passes official CN support names through support_rank_kernel.lua", {
    skip: !hasRealEngine,
  }, async () => {
    const assets = locatePoe2Assets();
    const gemsLuaPath = path.join(liveEngineDir, "PoE2", "Data", "Gems.lua");
    assert.ok(fs.existsSync(gemsLuaPath), `expected engine Gems.lua at ${gemsLuaPath}`);
    const gemNames = new Set<string>();
    for (const m of fs.readFileSync(gemsLuaPath, "utf8").matchAll(/\bname\s*=\s*"([^"]+)"/g)) {
      if (m[1]) gemNames.add(m[1]);
    }
    const cnGemsFile = path.join(liveEngineDir, "Data", "poe2", "zh-rCN", "gems.json");
    const legacyCnGemsRaw: unknown = fs.existsSync(cnGemsFile)
      ? JSON.parse(fs.readFileSync(cnGemsFile, "utf8"))
      : {};
    const legacyCnGems =
      isRecord(legacyCnGemsRaw) && isRecord(legacyCnGemsRaw.entries) ? legacyCnGemsRaw.entries : {};
    const wegameRaw: unknown = JSON.parse(
      zlib
        .gunzipSync(fs.readFileSync(path.join(assets.dataDir, "wegame_runes_gems.json.gz")))
        .toString("utf8"),
    );
    const rescuedSupport =
      isRecord(wegameRaw) && Array.isArray(wegameRaw.gems)
        ? wegameRaw.gems.find(
            (row): row is [string, number, string, string, string, number, string, string] =>
              Array.isArray(row) &&
              row.length >= 8 &&
              row[1] === 1 &&
              typeof row[0] === "string" &&
              typeof row[2] === "string" &&
              typeof row[3] === "string" &&
              typeof row[6] === "string" &&
              typeof row[7] === "string" &&
              gemNames.has(row[0]) &&
              row[6].length > 0 &&
              row[7].length > 0 &&
              row[6] !== row[7] &&
              !Object.hasOwn(legacyCnGems, row[0]) &&
              !Object.hasOwn(legacyCnGems, `${row[0]} Support`),
          )
        : undefined;
    assert.ok(rescuedSupport !== undefined, "expected at least one rescued 1.0 support gem");

    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-support-zh-"));
    const client = new BridgeClient({
      engineDir: liveEngineDir,
      runtimeDir,
      slotName: "live-support-zh",
      lang: "zh-CN",
      env: { ...process.env, POB2_LANG: "zh-CN" },
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      assert.equal(client.getCaps().cnOverride, true);
      assert.equal(client.getCaps().supportRankKernel, true);

      const missTr = await client.call(
        "translate_text",
        { text: "Nonexistent Synthetic PoE2 Term" },
        10_000,
      );
      assert.equal(readOptionalString(missTr, "translated"), "Nonexistent Synthetic PoE2 Term");
      assert.equal(readOptionalBoolean(missTr, "untranslated"), true);
      assert.equal(
        readOptionalString(missTr, "displayText"),
        `Nonexistent Synthetic PoE2 Term ${UNTRANSLATED_CN_MARKER}`,
      );

      await client.call(
        "import_code",
        { code: xmlToShareCode(LIVE_POE2_RANGER_XML), mode: "replace" },
        30_000,
      );

      const candidates = [
        { name: rescuedSupport[0], gemId: rescuedSupport[2], grantedEffectId: rescuedSupport[3] },
      ];
      const rankCn = await client.call(
        "rank_supports",
        { groupIndex: 1, metric: "dps", candidates },
        30_000,
      );
      const cnRows = ownValue(rankCn, "results");
      assert.equal(readOptionalString(rankCn, "lang"), "zh-CN");
      assert.ok(isUnknownArray(cnRows) && cnRows.length === 1 && isRecord(cnRows[0]));
      assert.equal(readOptionalString(cnRows[0], "name"), rescuedSupport[0]);
      assert.equal(readOptionalString(cnRows[0], "nameZh"), rescuedSupport[6]);

      await client.setLocale("zh-TW");
      const rankTw = await client.call(
        "rank_supports",
        { groupIndex: 1, metric: "dps", candidates },
        30_000,
      );
      const twRows = ownValue(rankTw, "results");
      assert.equal(readOptionalString(rankTw, "lang"), "zh-TW");
      assert.ok(isUnknownArray(twRows) && twRows.length === 1 && isRecord(twRows[0]));
      assert.equal(readOptionalString(twRows[0], "name"), rescuedSupport[0]);
      const twNameZh = readOptionalString(twRows[0], "nameZh");
      assert.notEqual(twNameZh, rescuedSupport[6]);

      await client.setLocale("en");
      const rankEn = await client.call(
        "rank_supports",
        { groupIndex: 1, metric: "dps", candidates },
        30_000,
      );
      const enRows = ownValue(rankEn, "results");
      assert.equal(readOptionalString(rankEn, "lang"), "en");
      assert.ok(isUnknownArray(enRows) && enRows.length === 1 && isRecord(enRows[0]));
      assert.equal(readOptionalString(enRows[0], "nameZh"), undefined);
    } finally {
      await client.close();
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
    const treeLoc = findTreeLua(liveEngineDir);
    assert.ok(treeLoc !== null, "expected TreeData tree.lua via engine or 1.0 overlay");
    const treeVer = treeLoc.version;
    const nodes = readTreeLuaNodes(fs.readFileSync(treeLoc.filePath, "utf8"));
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
