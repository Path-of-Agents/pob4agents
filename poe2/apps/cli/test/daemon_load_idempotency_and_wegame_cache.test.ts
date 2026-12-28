// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import {
  isRecord,
  POB2_ENV_KEYS,
  readOptionalString,
  shareCodeToXml,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  type BridgeChildProcess,
  BridgeClient,
  type BridgeClientFactory,
  isValidEngineDir,
  locatePoe2Assets,
} from "@pob4agents/lua-bridge";
import { DaemonManager, startDaemonServer } from "@pob4agents/pob2-cli";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import { captureCli } from "./support/cli.js";

function makeSampleBuildXml(level: number, notes = "Baseline"): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    `  <Build level="${level}" targetVersion="0_1" mainSocketGroup="1" className="Witch" ascendClassName="Infernalist" />`,
    '  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="1" ascendClassId="1" nodes="1,2" /></Tree>',
    '  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>',
    '  <Items activeItemSet="1"><ItemSet id="1" /></Items>',
    '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default" /></Config>',
    `  <Notes>${notes}</Notes>`,
    "</PathOfBuilding2>",
  ].join("\n");
}

interface MockLoadTelemetry {
  importCalls: number;
  redTextCalls: number;
  spawnCount: number;
}

function createCountingBridgeFactory(
  runtimeDir: string,
  telemetry: MockLoadTelemetry,
): BridgeClientFactory {
  let pidSeq = 55000;
  return (slotName: string) =>
    new BridgeClient({
      engineDir: runtimeDir,
      runtimeDir,
      slotName,
      skipVersionProbe: true,
      launchSpecOverride: {
        exe: "mock-luajit",
        args: [],
        cwd: runtimeDir,
        env: {},
        gameDir: runtimeDir,
        dataRoot: runtimeDir,
        bridgeLua: path.join(runtimeDir, "bridge.lua"),
        runnerLua: path.join(runtimeDir, "runner.lua"),
        backend: "custom-cmd",
      },
      spawnChild: (): BridgeChildProcess => {
        telemetry.spawnCount += 1;
        const emitter = new EventEmitter();
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        let killed = false;
        let exitCode: number | null = null;
        let loadedCode = "";
        let loadedXml = "";
        let buf = "";
        const dec = new StringDecoder("utf8");

        const send = (obj: Record<string, unknown>): void => {
          if (!killed) {
            stdout.write(`${JSON.stringify(obj)}\n`);
          }
        };

        stdin.on("data", (chunk: Buffer) => {
          buf += dec.write(chunk);
          let nl = buf.indexOf("\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line.length > 0) {
              const parsed: unknown = JSON.parse(line);
              if (isRecord(parsed) && typeof parsed.id === "number") {
                const id = parsed.id;
                const method = readOptionalString(parsed, "method") ?? "";
                const params = isRecord(parsed.params) ? parsed.params : {};
                if (method === "import_code") {
                  telemetry.importCalls += 1;
                  loadedCode = readOptionalString(params, "code") ?? "";
                  loadedXml = loadedCode.length > 0 ? shareCodeToXml(loadedCode) : "";
                  send({ id, result: { ok: true } });
                } else if (method === "get_build_info") {
                  const lvlMatch = /level="(\d+)"/.exec(loadedXml);
                  send({
                    id,
                    result: {
                      level: lvlMatch?.[1] !== undefined ? Number.parseInt(lvlMatch[1], 10) : 90,
                      classId: 1,
                      className: "Witch",
                      ascendClassName: "Infernalist",
                      treeVersion: "0_5",
                    },
                  });
                } else if (method === "save_xml") {
                  send({ id, result: { xml: loadedXml } });
                } else if (method === "export_code") {
                  send({ id, result: { code: loadedCode } });
                } else if (method === "get_notes") {
                  send({
                    id,
                    result: { text: loadedXml.includes("Updated") ? "Updated" : "Baseline" },
                  });
                } else if (method === "get_tree_state") {
                  send({ id, result: { allocatedNodes: [1, 2], overrides: {} } });
                } else if (method === "get_weapon_set_state") {
                  send({ id, result: { activeWeaponSet: 1, skillWeaponSets: [] } });
                } else if (method === "list_skills") {
                  send({ id, result: { groups: [] } });
                } else if (method === "set_config") {
                  loadedXml = loadedXml.replace(/<Notes>[^<]*<\/Notes>/, "<Notes>Mutated</Notes>");
                  loadedCode = xmlToShareCode(loadedXml);
                  send({ id, result: { ok: true } });
                } else if (method === "get_stats") {
                  send({
                    id,
                    result: {
                      stats: {
                        CombinedDPS: 100_000,
                        TotalEHP: 40_000,
                        Life: 2500,
                        Spirit: 100,
                        SpiritUnreserved: 50,
                      },
                    },
                  });
                } else if (method === "red_text_probe") {
                  telemetry.redTextCalls += 1;
                  send({ id, result: { items: [], passives: [], customMods: [] } });
                } else if (method === "set_locale") {
                  send({
                    id,
                    result: { ok: true, lang: readOptionalString(params, "lang") ?? "en" },
                  });
                } else {
                  send({ id, result: { ok: true } });
                }
              }
            }
            nl = buf.indexOf("\n");
          }
        });

        queueMicrotask(() => {
          send({ event: "gate_result", data: { ok: true } });
          send({ event: "hello", data: { pobVersion: "0.26.0" } });
        });

        const child: BridgeChildProcess = Object.assign(emitter, {
          pid: pidSeq++,
          stdin,
          stdout,
          stderr,
          get exitCode() {
            return exitCode;
          },
          get killed() {
            return killed;
          },
          kill(): boolean {
            if (!killed) {
              killed = true;
              exitCode = 0;
              emitter.emit("exit", 0, null);
            }
            return true;
          },
        });
        return child;
      },
    });
}

function resolveLiveEngineDir(): string {
  const candidates = [
    (process.env.POB2_ENGINE_DIR ?? "").trim(),
    path.join(process.env.LOCALAPPDATA ?? "", "pob4agents2", "engine"),
  ].filter((d) => d.length > 0);
  for (const dir of candidates) {
    if (isValidEngineDir(dir)) {
      return dir;
    }
  }
  return "";
}

describe("Daemon slot load idempotency, WeGame resident cache, and diagnose Markdown slimming", () => {
  it("reuses active live slot on repeated load of identical XML and invalidates on diff, force, what-if apply, lang change, and LRU eviction", async () => {
    const rtDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-idemp-load-"));
    const telemetry: MockLoadTelemetry = { importCalls: 0, redTextCalls: 0, spawnCount: 0 };
    const manager = new DaemonManager({
      runtimeDir: rtDir,
      token: "test-token",
      env: { ...process.env, [POB2_ENV_KEYS.MAX_LIVE_SLOTS]: "1" },
      bridgeClientFactory: createCountingBridgeFactory(rtDir, telemetry),
    });

    try {
      const xmlA = makeSampleBuildXml(91, "Baseline");
      const xmlB = makeSampleBuildXml(92, "Updated");

      // 1st load: full Lua load + red-text gate refresh.
      const first = await manager.dispatch("load", { target: "main", source: xmlA });
      assert.equal(first.ok, true);
      assert.equal(first.reused, undefined);
      assert.equal(first.rev, 1);
      assert.equal(telemetry.importCalls, 1);
      assert.equal(telemetry.redTextCalls, 1);

      // 2nd load of identical XML: idempotent fast-path (0 import_code, 0 red_text_probe).
      const second = await manager.dispatch("load", { target: "main", source: xmlA });
      assert.equal(second.ok, true);
      assert.equal(second.reused, true);
      assert.equal(second.rev, 1);
      assert.equal(telemetry.importCalls, 1);
      assert.equal(telemetry.redTextCalls, 1);
      assert.deepEqual(second.buildInfo, first.buildInfo);

      // force: true must bypass fast-path and perform full reload.
      const forced = await manager.dispatch("load", { target: "main", source: xmlA, force: true });
      assert.equal(forced.reused, undefined);
      assert.equal(forced.rev, 2);
      assert.equal(telemetry.importCalls, 2);
      assert.equal(telemetry.redTextCalls, 2);

      // Different XML must invalidate fast-path.
      const changed = await manager.dispatch("load", { target: "main", source: xmlB });
      assert.equal(changed.reused, undefined);
      assert.equal(changed.rev, 3);
      assert.equal(telemetry.importCalls, 3);
      assert.equal(telemetry.redTextCalls, 3);

      // Language switch must invalidate fast-path.
      await manager.dispatch("lang", { lang: "zh-CN" });
      const afterLang = await manager.dispatch("load", { target: "main", source: xmlB });
      assert.equal(afterLang.reused, undefined);
      assert.equal(afterLang.rev, 4);
      assert.equal(telemetry.importCalls, 4);

      // what-if --apply mutates committedCode/rev -> reloading xmlB must NOT take fast-path.
      const revBeforeWhatIf = afterLang.rev;
      const applied = await manager.dispatch("what_if", {
        target: "main",
        apply: true,
        config: { enemyIsBoss: "Pinnacle" },
      });
      assert.equal(applied.ok, true);
      assert.notEqual(applied.rev, revBeforeWhatIf);
      const importsBeforeReload = telemetry.importCalls;
      const afterWhatIf = await manager.dispatch("load", { target: "main", source: xmlB });
      assert.equal(afterWhatIf.reused, undefined);
      assert.ok(telemetry.importCalls > importsBeforeReload);

      // LRU eviction (MAX_LIVE_SLOTS=1: loading 'compare' evicts 'main') must invalidate fast-path.
      await manager.dispatch("load", { target: "compare", source: xmlA });
      const importsBeforeEvictReload = telemetry.importCalls;
      const afterEvict = await manager.dispatch("load", { target: "main", source: xmlB });
      assert.equal(afterEvict.reused, undefined);
      assert.equal(telemetry.importCalls, importsBeforeEvictReload + 1);

      // Mutating bridge_rpc (set_config) bypasses high-level handlers -> must invalidate fast-path!
      const revBeforeReadOnlyRpcs = afterEvict.rev;
      for (const roMethod of ["get_stats", "eval_unallocated_notables", "eval_compare_slots"]) {
        const readOnlyRes = await manager.dispatch("bridge_rpc", {
          target: "main",
          method: roMethod,
          params: {},
        });
        assert.equal(readOnlyRes.ok, true);
      }
      const importsBeforeReadOnlyReload = telemetry.importCalls;
      const stillReusedAfterReadOnly = await manager.dispatch("load", {
        target: "main",
        source: xmlB,
      });
      assert.equal(stillReusedAfterReadOnly.reused, true);
      assert.equal(stillReusedAfterReadOnly.rev, revBeforeReadOnlyRpcs);
      assert.equal(telemetry.importCalls, importsBeforeReadOnlyReload);

      const mutRpc = await manager.dispatch("bridge_rpc", {
        target: "main",
        method: "set_config",
        params: { var: "enemyIsBoss", value: "Pinnacle" },
      });
      assert.equal(mutRpc.ok, true);
      const importsBeforeMutReload = telemetry.importCalls;
      const afterMutBridgeRpc = await manager.dispatch("load", { target: "main", source: xmlB });
      assert.equal(afterMutBridgeRpc.reused, undefined);
      assert.equal(telemetry.importCalls, importsBeforeMutReload + 1);

      // Build-replacing bridge_rpc (import_code) must clear committedCode + snapshot so reloading xmlB never reuses stale state!
      const replaceRpc = await manager.dispatch("bridge_rpc", {
        target: "main",
        method: "import_code",
        params: { code: xmlToShareCode(xmlA), mode: "replace" },
      });
      assert.equal(replaceRpc.ok, true);
      const importsBeforeReplaceReload = telemetry.importCalls;
      const afterReplaceBridgeRpc = await manager.dispatch("load", {
        target: "main",
        source: xmlB,
      });
      assert.equal(afterReplaceBridgeRpc.reused, undefined);
      assert.equal(telemetry.importCalls, importsBeforeReplaceReload + 1);
      const restoredNotes = await manager.dispatch("notes", { target: "main" });
      assert.equal(restoredNotes.text, "Updated");
    } finally {
      await manager.shutdownAll();
      fs.rmSync(rtDir, { recursive: true, force: true });
    }
  });

  it("forwards CLI load --force to bypass daemon idempotent fast-path while keeping default reload reused", async () => {
    const rtDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-load-force-"));
    const telemetry: MockLoadTelemetry = { importCalls: 0, redTextCalls: 0, spawnCount: 0 };
    const server = await startDaemonServer({
      runtimeDir: rtDir,
      engineDir: rtDir,
      bridgeClientFactory: createCountingBridgeFactory(rtDir, telemetry),
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    try {
      const env = {
        ...process.env,
        POB2_RUNTIME_DIR: rtDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const code = xmlToShareCode(makeSampleBuildXml(91, "Baseline"));

      const load1 = await captureCli(["load", code, "--json"], { runtimeDir: rtDir, env });
      assert.equal(load1.code, 0, load1.stderr);
      const parsed1: unknown = JSON.parse(load1.stdout);
      assert.ok(isRecord(parsed1));
      assert.equal(parsed1.reused, undefined);
      assert.equal(telemetry.importCalls, 1);

      const load2 = await captureCli(["load", code, "--json"], { runtimeDir: rtDir, env });
      assert.equal(load2.code, 0, load2.stderr);
      const parsed2: unknown = JSON.parse(load2.stdout);
      assert.ok(isRecord(parsed2));
      assert.equal(parsed2.reused, true);
      assert.equal(telemetry.importCalls, 1);

      const loadForce = await captureCli(["load", code, "--force", "--json"], {
        runtimeDir: rtDir,
        env,
      });
      assert.equal(loadForce.code, 0, loadForce.stderr);
      const parsedForce: unknown = JSON.parse(loadForce.stdout);
      assert.ok(isRecord(parsedForce));
      assert.equal(parsedForce.reused, undefined);
      assert.equal(telemetry.importCalls, 2);
    } finally {
      await server.stop();
      fs.rmSync(rtDir, { recursive: true, force: true });
    }
  });

  it("slims default diagnose/audit Markdown without losing core red-text, critical/warning findings, or affinity summary", () => {
    const payload = {
      redTextGate: { required: true, coreCount: 1, gateKey: "abc123def456" },
      resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
      unsupportedMods: {
        coreSuspects: [
          {
            sourceName: "Primal Hunger",
            line: "Double your Maximum Rage",
            impactSummary: "PoB2 未解析该词条，涉及输出、机制联动，面板偏差方向取决于实战条件。",
          },
        ],
        impactful: Array.from({ length: 12 }, (_, idx) => ({
          slot: `Ring ${(idx % 2) + 1}`,
          sourceName: `Test Mod #${idx + 1}`,
          line: `Unparsed secondary modifier line #${idx + 1}`,
          impactSummary: "PoB2 未解析该词条，涉及输出、机制联动，面板偏差方向取决于实战条件。",
        })),
        lowRelevanceCount: 2,
        filteredLowNoiseCount: 4,
        confirmPrompts: ["请确认 Primal Hunger 的实战触发条件。"],
        guardrailNotice: "以上红字/未模拟词条未计入 PoB2 面板数值。",
      },
      cookbookNotes: Array.from({ length: 5 }, (_, idx) => ({
        slug: `note-${idx + 1}`,
        title: `Mechanic ${idx + 1}`,
        titleZh: `机制 ${idx + 1}`,
        summary: `Summary ${idx + 1}`,
        summaryZh: `说明 ${idx + 1}`,
        category: "mechanic",
        patchVerified: "1.0",
      })),
      findings: [
        ...Array.from({ length: 10 }, (_, idx) => ({
          category: `advisory_${idx + 1}`,
          severity: "advisory",
          message: `Advisory detail number ${idx + 1} with extra diagnostic explanation text.`,
        })),
        {
          category: "campaign_quest_rewards",
          severity: "warning",
          message: "Missing 2 campaign quest rewards.",
        },
        {
          category: "mana_oom_level_redline",
          severity: "warning",
          message: "Main skill hits OOM at +1 gem level.",
        },
        {
          category: "resistance_audit",
          severity: "critical",
          message: "Fire resistance uncapped (52% / 75%).",
        },
        {
          category: "red_text_summary",
          severity: "warning",
          message: "Detected 1 core suspect and 12 impactful red-text modifiers.",
        },
      ],
      questRewards: { missedRewards: [{ id: "q1" }, { id: "q2" }] },
      manaSustainability: { firstOomLevelDelta: 1 },
    };

    const compactMd = formatAuditMarkdown(payload, { lang: "zh-CN" });
    const verboseMd = formatAuditMarkdown(payload, { lang: "zh-CN", verbose: true });

    assert.equal(compactMd.includes("\n\n\n"), false, "Must not emit triple newlines");
    assert.ok(compactMd.includes("[CORE] Primal Hunger"));
    assert.ok(compactMd.includes("[CRITICAL resistance_audit]"));
    assert.ok(compactMd.includes("[WARNING red_text_summary]"));
    assert.ok(compactMd.includes("其余 7 条中度红字"));
    assert.ok(compactMd.includes("其余 2 条发现已折叠"));
    assert.ok(compactMd.includes("其余 2 条 Cookbook 备注已折叠"));
    // Redundant trailing lines already represented by findings must not duplicate.
    assert.equal(compactMd.includes("Missed campaign quest rewards:"), false);
    assert.equal(compactMd.includes("Mana OOM curve:"), false);
    assert.ok(
      compactMd.length < verboseMd.length * 0.75,
      `Expected compact Markdown (${compactMd.length} chars) to be meaningfully smaller than verbose (${verboseMd.length} chars)`,
    );
  });

  const liveEngineDir = resolveLiveEngineDir();
  it("reuses live PoB2 v0.26.0 slot via idempotent fast-path on repeated identical load", {
    skip: liveEngineDir.length === 0,
  }, async () => {
    const rtDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-live-idemp-"));
    const assets = locatePoe2Assets();
    const manager = new DaemonManager({
      runtimeDir: rtDir,
      engineDir: liveEngineDir,
      assetsDir: assets.assetsRoot,
      token: "live-test-token",
      env: { ...process.env, POB2_ASSETS_DIR: assets.assetsRoot },
    });

    try {
      const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<PathOfBuilding2>",
        '  <Build level="90" targetVersion="0_1" mainSocketGroup="1" className="Witch" ascendClassName="Infernalist" />',
        '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="54447" /></Tree>',
        '  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>',
        '  <Items activeItemSet="1"><ItemSet id="1" /></Items>',
        '  <Config activeConfigSet="1"><ConfigSet id="1" title="Default" /></Config>',
        "</PathOfBuilding2>",
      ].join("\n");

      const first = await manager.dispatch("load", { target: "main", source: xml });
      assert.equal(first.ok, true);
      assert.equal(first.reused, undefined);
      assert.equal(first.rev, 1);
      const reqCountAfterFirst = manager.getBridgePool()?.getSlot("main").getRequestCount() ?? -1;
      assert.ok(reqCountAfterFirst > 0);

      const second = await manager.dispatch("load", { target: "main", source: xml });
      const reqCountAfterSecond = manager.getBridgePool()?.getSlot("main").getRequestCount() ?? -1;
      assert.equal(second.ok, true);
      assert.equal(second.reused, true);
      assert.equal(second.rev, 1);
      assert.deepEqual(second.buildInfo, first.buildInfo);
      assert.equal(
        reqCountAfterSecond,
        reqCountAfterFirst,
        "Idempotent fast-path must dispatch zero Lua bridge RPCs",
      );
    } finally {
      await manager.shutdownAll();
      fs.rmSync(rtDir, { recursive: true, force: true });
    }
  });
});
