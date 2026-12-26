// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { runBridgeLoadWithFixups } from "@pob4agents/analyzer";
import { isRecord, isUnknownArray, readOptionalString, xmlToShareCode } from "@pob4agents/core";
import { resolvePoe2ClassOrAscendancyEn } from "@pob4agents/game-data";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
  isValidEngineDir,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { formatLoadMarkdown } from "../src/cli/commands/builds/build_io.js";
import { formatCompareMarkdown } from "../src/cli/commands/builds/compare_diff.js";
import { localizeClassName } from "../src/cli/commands/builds/import_cmd.js";
import { formatSummaryMarkdown } from "../src/cli/commands/builds/inspect_format.js";
import { formatTreeInspectMarkdown } from "../src/cli/commands/builds/tree_format.js";
import { captureCli } from "./support/cli.js";

const DUELIST_1_0_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="3" ascendClassId="1" nodes="50986,62386,635,19007,15234"/></Tree>',
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Items activeItemSet="1"><ItemSet id="1"/></Items>',
  '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>',
  "</PathOfBuilding2>",
].join("\n");

const SHADOW_1_0_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="91" targetVersion="0_1" className="Shadow" ascendClassName="Infiltrator" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="4" ascendClassId="2" nodes="44683,5162"/></Tree>',
  '  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>',
  '  <Items activeItemSet="1"><ItemSet id="1"/></Items>',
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

function buildMock10Info(
  isShadow: boolean,
  lang: "zh-CN" | "zh-TW" | "en",
): Record<string, unknown> {
  if (isShadow) {
    return {
      level: 91,
      classId: 4,
      className: "Shadow",
      classNameZh: lang === "en" ? "Shadow" : "暗影刺客",
      ascendClassName: "Infiltrator",
      ascendClassNameZh: "Infiltrator",
      treeVersion: "1_0",
      points: { used: 2, usedMax: 122, ascUsed: 2, ascMax: 8 },
    };
  }
  return {
    level: 90,
    classId: 3,
    className: "Duelist",
    classNameZh: lang === "en" ? "Duelist" : lang === "zh-TW" ? "決鬥者" : "决斗者",
    ascendClassName: "Master at Arms",
    ascendClassNameZh: "Master at Arms",
    treeVersion: "1_0",
    points: { used: 5, usedMax: 122, ascUsed: 2, ascMax: 8 },
  };
}

function handleMock10Rpc(
  method: string,
  params: Readonly<Record<string, unknown>>,
  state: { activeXml: string },
  lang: "zh-CN" | "zh-TW" | "en",
): Record<string, unknown> {
  const isShadow = state.activeXml.includes('className="Shadow"');
  const info = buildMock10Info(isShadow, lang);
  switch (method) {
    case "import_code": {
      const code = readOptionalString(params, "code") ?? "";
      if (code === xmlToShareCode(SHADOW_1_0_XML)) {
        state.activeXml = SHADOW_1_0_XML;
      } else if (code === xmlToShareCode(DUELIST_1_0_XML)) {
        state.activeXml = DUELIST_1_0_XML;
      }
      return { ok: true };
    }
    case "export_code":
      return { code: xmlToShareCode(state.activeXml) };
    case "save_xml":
      return { xml: state.activeXml };
    case "get_build_info":
      return info;
    case "get_stats":
      return {
        stats: {
          CombinedDPS: isShadow ? 64000 : 52000,
          TotalEHP: 22000,
          Life: 2400,
          Spirit: 100,
          FireResist: 75,
          ColdResist: 75,
          LightningResist: 75,
          ChaosResist: 0,
        },
      };
    case "get_tree_state":
      return { allocatedNodes: isShadow ? [44683, 5162] : [50986, 62386], overrides: {} };
    case "list_specs":
      return {
        activeSpec: 1,
        specs: [
          {
            index: 1,
            title: "Default",
            treeVersion: "1_0",
            className: info.className,
            classNameZh: info.classNameZh,
            ascendClassName: info.ascendClassName,
            ascendClassNameZh: info.ascendClassNameZh,
            points: 5,
            active: true,
          },
        ],
      };
    case "deep_audit_probe":
      return {
        game: "poe2",
        pob2Version: "0.23.1",
        treeVersion: "1_0",
        resists: {
          Fire: { final: 75, total: 90, cap: 75, overcapBuffer: 15, capped: true },
          Cold: { final: 75, total: 90, cap: 75, overcapBuffer: 15, capped: true },
          Lightning: { final: 75, total: 90, cap: 75, overcapBuffer: 15, capped: true },
          Chaos: { final: 0, total: 0, cap: 75, overcapBuffer: -75, capped: false },
        },
        spirit: { total: 100, unreserved: 100, overloaded: false, reservations: [] },
        weaponSetSwapAudit: { checked: false },
      };
    case "eval_honest_dehydration":
      return { scenarios: {}, dpsInflationRatio: 1, ehpInflationRatio: 1 };
    case "red_text_probe":
      return {
        activeWeaponSet: 1,
        ascendClassName: info.ascendClassName,
        ascendClassNameZh: info.ascendClassNameZh,
        items: [],
        passives: [],
        customMods: [],
        unsimulatedSkills: [],
        foxIdolUnsimulated: [],
      };
    case "get_build_header":
    case "get_sidebar":
    case "get_notes":
    case "get_engine_diagnostics":
    case "get_weapon_set_state":
      return {};
    default:
      return { ok: true };
  }
}

async function startUntranslated10MockDaemon(runtimeDir: string, lang: "zh-CN" | "zh-TW" | "en") {
  const state = { activeXml: DUELIST_1_0_XML };

  const spawner: BridgeChildSpawner = () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const emitter = new EventEmitter();
    const decoder = new StringDecoder("utf8");
    let buf = "";
    let killed = false;
    let exitCode: number | null = null;

    const proc: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 9422,
      get killed() {
        return killed;
      },
      get exitCode() {
        return exitCode;
      },
      kill() {
        if (!killed) {
          killed = true;
          exitCode = 0;
          stdin.end();
          stdout.end();
          stderr.end();
          emitter.emit("exit", 0, null);
        }
        return true;
      },
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({
          event: "hello",
          data: { pobVersion: "0.23.1", bridge: "2.0.0", caps: { cowSnapshot: true } },
        })}\n`,
      );
    });

    stdin.on("data", (chunk: Buffer) => {
      buf += decoder.write(chunk);
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed) && typeof parsed.method === "string") {
            const params = isRecord(parsed.params) ? parsed.params : {};
            const result = handleMock10Rpc(parsed.method, params, state, lang);
            stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    return proc;
  };

  const clientFactory: BridgeClientFactory = (slotName) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      lang,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock",
        args: [],
        cwd: runtimeDir,
        env: {},
        gameDir: runtimeDir,
        dataRoot: runtimeDir,
        bridgeLua: path.join(runtimeDir, "bridge.lua"),
        runnerLua: path.join(runtimeDir, "runner.lua"),
        backend: "custom-cmd",
      },
    });

  return startDaemonServer({
    runtimeDir,
    engineDir: runtimeDir,
    bridgeClientFactory: clientFactory,
    disableGlobalIdle: true,
    offline: true,
    announceStderr: () => {},
  });
}

describe("PoE2 1.0 class/ascendancy localization fallback across CLI and live engine", () => {
  it("falls back untranslated 1.0 ascendancies in formatters, tree specs, and mock daemon across zh-CN/zh-TW/en", async () => {
    // Pure formatter checks including zh-HK / cht / zh_TW locale aliases
    assert.equal(localizeClassName("Master at Arms", "zh-CN", "Master at Arms"), "武器大师");
    assert.equal(localizeClassName("Master at Arms", "zh-TW", "Master at Arms"), "武器大師");
    assert.equal(localizeClassName("Master at Arms", "zh-HK", "武器大师"), "武器大師");
    assert.equal(localizeClassName("Master at Arms", "cht", "Master at Arms"), "武器大師");
    assert.equal(localizeClassName("Infiltrator", "zh-CN", "Infiltrator"), "潜行者");
    assert.equal(localizeClassName("Infiltrator", "zh_TW", "Infiltrator"), "潛行者");
    assert.equal(localizeClassName("Shadow", "zh-TW", "暗影刺客"), "暗影");
    assert.equal(localizeClassName("Knight", "en", "骑士"), "Knight");

    const raw10Info = {
      className: "Duelist",
      classNameZh: "决斗者",
      ascendClassName: "Master at Arms",
      ascendClassNameZh: "Master at Arms",
      level: 90,
    };
    assert.ok(
      formatLoadMarkdown({ buildInfo: raw10Info }, "main", "zh-CN").includes("决斗者 / 武器大师"),
    );
    assert.ok(
      formatLoadMarkdown({ buildInfo: raw10Info }, "main", "zh-TW").includes("決鬥者 / 武器大師"),
    );
    assert.ok(
      formatLoadMarkdown({ buildInfo: raw10Info }, "main", "en").includes(
        "Duelist / Master at Arms",
      ),
    );
    assert.ok(
      formatSummaryMarkdown({ build: raw10Info }, undefined, "zh-CN").includes("决斗者 (武器大师)"),
    );
    assert.ok(
      formatSummaryMarkdown({ build: raw10Info }, undefined, "zh-TW").includes("決鬥者 (武器大師)"),
    );
    assert.ok(formatTreeInspectMarkdown(raw10Info, "zh-CN").includes("决斗者 / 武器大师"));
    assert.ok(formatTreeInspectMarkdown(raw10Info, "zh-TW").includes("決鬥者 / 武器大師"));
    assert.ok(
      formatCompareMarkdown(
        {
          reference: "ref",
          main: { className: "Duelist", classNameZh: "Duelist", level: 90 },
          ref: { className: "Shadow", classNameZh: "Shadow", level: 91 },
          gap: { deltaDpsPct: 0, deltaEhpPct: 0 },
          dimensions: [],
        },
        "zh-TW",
      ).includes("Main: 決鬥者 Lv90"),
    );

    // End-to-end mock daemon across zh-CN / zh-TW / en for load, import, summary, diagnose, tree, compare
    for (const lang of ["zh-CN", "zh-TW", "en"] as const) {
      const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), `pob2-1_0-i18n-${lang}-`));
      const server = await startUntranslated10MockDaemon(runtimeDir, lang);
      try {
        const env = {
          POB2_RUNTIME_DIR: runtimeDir,
          POB2_LANG: lang,
          POB2_NO_CHANGELOG_NOTICE: "1",
        };
        const duelistCode = xmlToShareCode(DUELIST_1_0_XML);
        const shadowCode = xmlToShareCode(SHADOW_1_0_XML);

        const loadJsonRes = await captureCli(["load", duelistCode, "--json"], { runtimeDir, env });
        assert.equal(loadJsonRes.code, 0, loadJsonRes.stdout + loadJsonRes.stderr);
        const loadJson: unknown = JSON.parse(loadJsonRes.stdout);
        assert.ok(isRecord(loadJson) && isRecord(loadJson.buildInfo));

        const importMdRes = await captureCli(["import", duelistCode, "--load"], {
          runtimeDir,
          env,
        });
        assert.equal(importMdRes.code, 0, importMdRes.stdout + importMdRes.stderr);

        const sumJsonRes = await captureCli(["summary", "--json"], { runtimeDir, env });
        assert.equal(sumJsonRes.code, 0, sumJsonRes.stdout + sumJsonRes.stderr);
        const sumJson: unknown = JSON.parse(sumJsonRes.stdout);
        assert.ok(isRecord(sumJson) && isRecord(sumJson.build));

        const treeJsonRes = await captureCli(["tree", "--json"], { runtimeDir, env });
        assert.equal(treeJsonRes.code, 0, treeJsonRes.stdout + treeJsonRes.stderr);
        const treeJson: unknown = JSON.parse(treeJsonRes.stdout);
        assert.ok(isRecord(treeJson));

        const cmpJsonRes = await captureCli(["compare", shadowCode, "--json"], { runtimeDir, env });
        assert.equal(cmpJsonRes.code, 0, cmpJsonRes.stdout + cmpJsonRes.stderr);
        const cmpJson: unknown = JSON.parse(cmpJsonRes.stdout);
        assert.ok(isRecord(cmpJson) && isRecord(cmpJson.main) && isRecord(cmpJson.ref));

        const firstSpec =
          isUnknownArray(treeJson.specs) && isRecord(treeJson.specs[0])
            ? treeJson.specs[0]
            : undefined;
        if (lang === "zh-CN") {
          assert.equal(loadJson.buildInfo.classNameZh, "决斗者");
          assert.equal(loadJson.buildInfo.ascendClassNameZh, "武器大师");
          assert.ok(importMdRes.stdout.includes("决斗者 / 武器大师"));
          assert.equal(sumJson.build.ascendClassNameZh, "武器大师");
          assert.equal(treeJson.classNameZh, "决斗者");
          assert.equal(treeJson.ascendClassNameZh, "武器大师");
          assert.equal(firstSpec?.ascendClassNameZh, "武器大师");
          assert.equal(cmpJson.main.ascendClassNameZh, "武器大师");
          assert.equal(cmpJson.ref.classNameZh, "暗影刺客");
          assert.equal(cmpJson.ref.ascendClassNameZh, "潜行者");
        } else if (lang === "zh-TW") {
          assert.equal(loadJson.buildInfo.classNameZh, "決鬥者");
          assert.equal(loadJson.buildInfo.ascendClassNameZh, "武器大師");
          assert.ok(importMdRes.stdout.includes("決鬥者 / 武器大師"));
          assert.equal(sumJson.build.ascendClassNameZh, "武器大師");
          assert.equal(treeJson.classNameZh, "決鬥者");
          assert.equal(treeJson.ascendClassNameZh, "武器大師");
          assert.equal(firstSpec?.ascendClassNameZh, "武器大師");
          assert.equal(cmpJson.main.classNameZh, "決鬥者");
          assert.equal(cmpJson.main.ascendClassNameZh, "武器大師");
          assert.equal(cmpJson.ref.classNameZh, "暗影");
          assert.equal(cmpJson.ref.ascendClassNameZh, "潛行者");

          // Loading Shadow in zh-TW must also normalize CN alias "暗影刺客" -> TW "暗影"
          const shadowLoadRes = await captureCli(["load", shadowCode, "--json"], {
            runtimeDir,
            env,
          });
          assert.equal(shadowLoadRes.code, 0);
          const shadowTreeRes = await captureCli(["tree", "--json"], { runtimeDir, env });
          assert.equal(shadowTreeRes.code, 0);
          const shadowTree: unknown = JSON.parse(shadowTreeRes.stdout);
          assert.ok(isRecord(shadowTree));
          assert.equal(shadowTree.classNameZh, "暗影");
          assert.equal(shadowTree.ascendClassNameZh, "潛行者");
        } else {
          assert.ok(importMdRes.stdout.includes("Duelist / Master at Arms"));
          assert.equal(sumJson.build.className, "Duelist");
          assert.equal(sumJson.build.ascendClassName, "Master at Arms");
          assert.equal(sumJson.build.classNameZh, "Duelist");
          assert.equal(sumJson.build.ascendClassNameZh, "Master at Arms");
          assert.equal(treeJson.ascendClassNameZh, "Master at Arms");
          assert.equal(cmpJson.ref.classNameZh, "Shadow");
          assert.equal(cmpJson.ref.ascendClassNameZh, "Infiltrator");
        }
      } finally {
        await server.stop();
        fs.rmSync(runtimeDir, { recursive: true, force: true });
      }
    }
  });

  const liveEngineDir = resolveLiveEngineDir();
  const hasRealEngine = liveEngineDir.length > 0;

  it("returns localized 武器大师 / 潜行者 (never raw English) on live PoB2 engine across load, summary, diagnose, and tree", {
    skip: !hasRealEngine,
  }, async () => {
    const assets = locatePoe2Assets();
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-1_0-i18n-"));
    const server = await startDaemonServer({
      runtimeDir,
      engineDir: liveEngineDir,
      env: {
        ...process.env,
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_ENGINE_DIR: liveEngineDir,
        POB2_ASSETS_DIR: assets.assetsRoot,
        POB2_LANG: "zh-CN",
        POB2_NO_CHANGELOG_NOTICE: "1",
      },
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });

    try {
      const env = {
        ...process.env,
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_ENGINE_DIR: liveEngineDir,
        POB2_ASSETS_DIR: assets.assetsRoot,
        POB2_LANG: "zh-CN",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      for (const tc of [
        {
          xml: DUELIST_1_0_XML,
          allowedAscZh: new Set(["武器大师", "万兵之主"]),
          rawAscEn: "Master at Arms",
        },
        {
          xml: SHADOW_1_0_XML,
          allowedAscZh: new Set(["潜行者", "潜伏者"]),
          rawAscEn: "Infiltrator",
        },
      ]) {
        const code = xmlToShareCode(tc.xml);

        const loadJsonRes = await captureCli(["load", code, "--json"], { runtimeDir, env });
        assert.equal(loadJsonRes.code, 0, loadJsonRes.stdout + loadJsonRes.stderr);
        const loadJson: unknown = JSON.parse(loadJsonRes.stdout);
        assert.ok(isRecord(loadJson) && isRecord(loadJson.buildInfo));
        const actualAscZh = readOptionalString(loadJson.buildInfo, "ascendClassNameZh") ?? "";
        assert.ok(
          tc.allowedAscZh.has(actualAscZh),
          `Unexpected localized ascendancy '${actualAscZh}' for ${tc.rawAscEn}`,
        );
        assert.equal(resolvePoe2ClassOrAscendancyEn(actualAscZh), tc.rawAscEn);

        const loadMdRes = await captureCli(["load", code], { runtimeDir, env });
        assert.equal(loadMdRes.code, 0, loadMdRes.stdout + loadMdRes.stderr);
        assert.ok(loadMdRes.stdout.includes(actualAscZh), loadMdRes.stdout);
        assert.equal(loadMdRes.stdout.includes(tc.rawAscEn), false, loadMdRes.stdout);

        const sumJsonRes = await captureCli(["summary", "--json"], { runtimeDir, env });
        assert.equal(sumJsonRes.code, 0, sumJsonRes.stdout + sumJsonRes.stderr);
        const sumJson: unknown = JSON.parse(sumJsonRes.stdout);
        assert.ok(isRecord(sumJson) && isRecord(sumJson.build));
        assert.equal(sumJson.build.ascendClassNameZh, actualAscZh);

        const diagMdRes = await captureCli(["diagnose"], { runtimeDir, env });
        assert.equal(diagMdRes.code, 0, diagMdRes.stdout + diagMdRes.stderr);
        assert.ok(diagMdRes.stdout.includes(actualAscZh), diagMdRes.stdout);
        assert.equal(diagMdRes.stdout.includes(tc.rawAscEn), false, diagMdRes.stdout);

        const treeJsonRes = await captureCli(["tree", "--json"], { runtimeDir, env });
        assert.equal(treeJsonRes.code, 0, treeJsonRes.stdout + treeJsonRes.stderr);
        const treeJson: unknown = JSON.parse(treeJsonRes.stdout);
        assert.ok(isRecord(treeJson));
        assert.equal(treeJson.ascendClassNameZh, actualAscZh);

        const treeMdRes = await captureCli(["tree"], { runtimeDir, env });
        assert.equal(treeMdRes.code, 0, treeMdRes.stdout + treeMdRes.stderr);
        assert.ok(treeMdRes.stdout.includes(actualAscZh), treeMdRes.stdout);
        assert.equal(treeMdRes.stdout.includes(tc.rawAscEn), false, treeMdRes.stdout);
      }
    } finally {
      await server.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("preserves Blood Mage ascendancy on minimal <PathOfBuilding2> XML in live PoB2 engine across daemon load and runBridgeLoadWithFixups", {
    skip: !hasRealEngine,
  }, async () => {
    const minimalBloodMageXml =
      '<PathOfBuilding2><Build level="90" className="Witch" ascendClassName="Blood Mage"/></PathOfBuilding2>';
    const assets = locatePoe2Assets();
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-min-asc-"));
    const env = {
      ...process.env,
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_ENGINE_DIR: liveEngineDir,
      POB2_ASSETS_DIR: assets.assetsRoot,
      POB2_LANG: "en",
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
    const client = new BridgeClient({
      slotName: "mcp_min_asc",
      engineDir: liveEngineDir,
      runtimeDir,
      env,
    });
    try {
      // Path 1: Daemon CLI load
      const loadRes = await captureCli(["load", minimalBloodMageXml, "--json"], {
        runtimeDir,
        cwd: runtimeDir,
        env,
      });
      assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);
      const loadJson: unknown = JSON.parse(loadRes.stdout);
      assert.ok(isRecord(loadJson) && isRecord(loadJson.buildInfo));
      assert.equal(loadJson.buildInfo.className, "Witch");
      assert.equal(loadJson.buildInfo.ascendClassName, "Blood Mage");

      // Path 2: Direct runBridgeLoadWithFixups (MCP load path)
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? "" : started.error.message);
      const mcpRes = await runBridgeLoadWithFixups(
        client,
        xmlToShareCode(minimalBloodMageXml),
        minimalBloodMageXml,
      );
      assert.equal(mcpRes.buildInfo.className, "Witch");
      assert.equal(mcpRes.buildInfo.ascendClassName, "Blood Mage");
    } finally {
      await client.close();
      await server.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
