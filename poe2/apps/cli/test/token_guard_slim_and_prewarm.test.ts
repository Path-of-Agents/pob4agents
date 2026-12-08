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
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import {
  createDefaultCommandRegistry,
  emitCommandOutput,
  runCli,
  startDaemonServer,
} from "@pob4agents/pob2-cli";
import { formatSummaryMarkdown } from "../src/cli/commands/builds/inspect_format.js";
import { captureCli } from "./support/cli.js";

const SAMPLE_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="92" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1" />',
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="9" nodes="1,2,3" /></Tree>',
  '  <Config activeConfigSet="1"><ConfigSet id="1"><Input name="enemyIsBoss" string="Pinnacle" /></ConfigSet></Config>',
  '  <Items activeItemSet="1"><Item id="1">Rarity: RARE\nDoom Bow\nWarmonger Bow\nImplicits: 0\n+50 to maximum Life</Item><ItemSet id="1"><Slot name="Weapon 1" itemId="1" /></ItemSet></Items>',
  "</PathOfBuilding2>",
].join("\n");

const SAMPLE_CODE = xmlToShareCode(SAMPLE_XML);

function makeMockBridgeSpawner(options: {
  readonly startupDelayMs?: number | undefined;
  readonly onSpawn?: (() => void) | undefined;
  readonly overrideReply?: ((method: string) => Record<string, unknown> | undefined) | undefined;
}): BridgeChildSpawner {
  return () => {
    options.onSpawn?.();
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    stdin.on("data", (chunk: Buffer | string) => {
      buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (
            isRecord(parsed) &&
            typeof parsed.id === "number" &&
            typeof parsed.method === "string"
          ) {
            const result = options.overrideReply?.(parsed.method) ?? mockRpcReply(parsed.method);
            stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    const emitHandshake = (): void => {
      if (killed) return;
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.23.1", bridge: "2.0.0" } })}\n`,
      );
    };
    const timer =
      options.startupDelayMs !== undefined && options.startupDelayMs > 0
        ? setTimeout(emitHandshake, options.startupDelayMs)
        : null;
    if (timer === null) {
      queueMicrotask(emitHandshake);
    }

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99991,
      get exitCode() {
        return exitCode;
      },
      get killed() {
        return killed;
      },
      kill: () => {
        if (timer !== null) {
          clearTimeout(timer);
        }
        if (!killed) {
          killed = true;
          exitCode = 0;
          emitter.emit("exit", 0, null);
        }
        return true;
      },
    });
    return child;
  };
}

function mockRpcReply(method: string): Record<string, unknown> {
  switch (method) {
    case "import_code":
      return { ok: true };
    case "export_code":
      return { code: SAMPLE_CODE };
    case "save_xml":
      return { xml: SAMPLE_XML };
    case "get_build_info":
      return {
        level: 92,
        classId: 9,
        className: "Mercenary",
        ascendClassName: "Gemling Legionnaire",
        treeVersion: "0_5",
      };
    case "get_stats":
      return {
        stats: {
          CombinedDPS: 100000,
          TotalEHP: 12000,
          Life: 2500,
          Spirit: 160,
          FireResist: 75,
          ColdResist: 75,
          LightningResist: 75,
          ChaosResist: 50,
        },
      };
    case "get_engine_diagnostics":
      return {
        ok: true,
        game: "poe2",
        mainOutputShield: { installed: true, triggered: false, triggerCount: 0 },
        missingBaseDetector: { installed: true, droppedCount: 0, droppedItems: [] },
        engineWarnings: [],
      };
    case "get_weapon_set_state":
      return {
        useSecondWeaponSet: false,
        skillWeaponSets: [],
        hashOverrides: { "10": 1 },
        nodeModes: { "20": 2 },
      };
    case "list_items":
      return {
        activeItemSetId: "1",
        slots: [
          { name: "Weapon 1", selItemId: 1, shown: true, valid: [1, 2] },
          { name: "Jewel 1", selItemId: 0, shown: false, valid: [3, 4] },
        ],
        items: [{ id: 1, name: "Doom Bow", baseName: "Warmonger Bow" }],
      };
    case "list_skills":
      return {
        mainSocketGroup: 1,
        groups: [
          {
            label: "Main",
            enabled: true,
            gems: [
              {
                name: "Spark",
                nameSpec: "Spark",
                nameZh: "Spark",
                level: 20,
                enabled: true,
                matchesSocket: true,
                color: 3,
              },
            ],
          },
        ],
      };
    case "list_config":
      return {
        rev: 1,
        activeConfigSetId: "1",
        configSets: [{ id: "1", title: "Default" }],
        sections: [{ name: "General", items: [{ var: "enemyIsBoss", value: "Pinnacle" }] }],
        customMods: "",
      };
    case "get_notes":
      return { text: "" };
    case "get_tree_state":
      return { allocatedNodes: [1, 2, 3], overrides: {} };
    case "deep_audit_probe":
      return {
        pob2Version: "0.23.1",
        treeVersion: "0_5",
        resists: {
          Fire: { final: 75, total: 95, cap: 75 },
          Cold: { final: 75, total: 95, cap: 75 },
          Lightning: { final: 50, total: 50, cap: 75 },
          Chaos: { final: 50, total: 50, cap: 75 },
        },
        weaponSetSwapAudit: { ws2Populated: false },
      };
    case "eval_honest_dehydration":
      return { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0, scenarios: {} };
    case "red_text_probe":
      return { activeWeaponSet: 1, canUseBonded: false };
    default:
      return { ok: true };
  }
}

describe("CLI/daemon slim inspection (--full), >16KB JSON stderr hint, load dedup & async prewarm", () => {
  it("emits a 1-line stderr hint for >16KB unprojected --json without altering stdout and suppresses it on --fields/--section/--quiet/--out", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-json-hint-"));
    try {
      const registry = createDefaultCommandRegistry();
      const bigBlob = "x".repeat(20_000);
      registry.register({
        name: "_test-big-json",
        summary: "Test >16KB JSON hint",
        usage: "",
        hidden: true,
        handler: (ctx) => emitCommandOutput(ctx, { bigBlob, small: "ok" }, "short md"),
      });
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      const run = async (argv: readonly string[]) => {
        let stdout = "";
        let stderr = "";
        const code = await runCli(
          argv,
          {
            stdout: (s) => {
              stdout += s;
            },
            stderr: (s) => {
              stderr += s;
            },
          },
          { env },
          registry,
        );
        return { code, stdout, stderr };
      };

      const unproj = await run(["_test-big-json", "--json"]);
      assert.equal(unproj.code, 0);
      const parsed: unknown = JSON.parse(unproj.stdout);
      assert.ok(isRecord(parsed) && parsed.bigBlob === bigBlob);
      const stderrLines = unproj.stderr.trim().split(/\r?\n/).filter(Boolean);
      assert.equal(stderrLines.length, 1);
      assert.match(
        stderrLines[0] ?? "",
        /^\[pob2-hint\] Unprojected JSON output is \d+KB; use --fields <paths> or --section <names> to reduce tokens\.$/,
      );
      assert.equal((stderrLines[0] ?? "").includes("--compact"), false);

      const projected = await run(["_test-big-json", "--json", "--fields", "bigBlob"]);
      assert.equal(projected.code, 0);
      assert.equal(projected.stderr, "");

      const sectioned = await run(["_test-big-json", "--json", "--section", "bigBlob"]);
      assert.equal(sectioned.code, 0);
      assert.equal(sectioned.stderr, "");

      const quieted = await run(["_test-big-json", "--json", "--quiet"]);
      assert.equal(quieted.code, 0);
      assert.equal(quieted.stderr, "");

      const outFile = path.join(tmpDir, "big.json");
      const toFile = await run(["_test-big-json", "--json", "--out", outFile]);
      assert.equal(toFile.code, 0);
      assert.equal(toFile.stdout, "");
      assert.equal(toFile.stderr.includes("[pob2-hint]"), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("routes --full through CLI/daemon for config/items/skills/summary/diagnose and keeps diagnose Markdown findings intact", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-full-flag-"));
    const spawner = makeMockBridgeSpawner({});
    const factory: BridgeClientFactory = (slotName) =>
      new BridgeClient({
        slotName,
        engineDir: tmpDir,
        runtimeDir: tmpDir,
        spawnChild: spawner,
        launchSpecOverride: {
          exe: "mock",
          args: [],
          cwd: tmpDir,
          env: {},
          gameDir: tmpDir,
          dataRoot: tmpDir,
          bridgeLua: path.join(tmpDir, "bridge.lua"),
          runnerLua: path.join(tmpDir, "runner.lua"),
          backend: "custom-cmd",
        },
        skipVersionProbe: true,
      });
    const server = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const loadRes = await captureCli(["load", SAMPLE_CODE, "--json"], {
        runtimeDir: tmpDir,
        env,
      });
      assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

      const cfgSlim: unknown = JSON.parse(
        (await captureCli(["config", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(cfgSlim));
      assert.equal(Object.hasOwn(cfgSlim, "sections"), false);
      assert.equal(Object.hasOwn(cfgSlim, "raw"), false);
      assert.equal(cfgSlim.rev, 1);

      const cfgFull: unknown = JSON.parse(
        (await captureCli(["config", "--full", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(cfgFull) && Array.isArray(cfgFull.sections) && isRecord(cfgFull.raw));

      const itemsSlim: unknown = JSON.parse(
        (await captureCli(["items", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(itemsSlim) && Array.isArray(itemsSlim.slots));
      assert.equal(itemsSlim.slots.length, 1);

      const itemsFull: unknown = JSON.parse(
        (await captureCli(["items", "--full", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(itemsFull) && Array.isArray(itemsFull.slots));
      assert.equal(itemsFull.slots.length, 2);

      const skillsSlim: unknown = JSON.parse(
        (await captureCli(["skills", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(skillsSlim) && Array.isArray(skillsSlim.groups));
      const firstGrp = skillsSlim.groups[0];
      assert.ok(isRecord(firstGrp) && Array.isArray(firstGrp.gems) && isRecord(firstGrp.gems[0]));
      assert.equal(Object.hasOwn(firstGrp.gems[0], "matchesSocket"), false);

      const skillsFull: unknown = JSON.parse(
        (await captureCli(["skills", "--full", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(skillsFull) && Array.isArray(skillsFull.groups));
      const fullGrp = skillsFull.groups[0];
      assert.ok(isRecord(fullGrp) && Array.isArray(fullGrp.gems) && isRecord(fullGrp.gems[0]));
      assert.equal(fullGrp.gems[0].matchesSocket, true);

      const sumSlim: unknown = JSON.parse(
        (await captureCli(["summary", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(sumSlim) && isRecord(sumSlim.weaponSetState));
      assert.equal(Object.hasOwn(sumSlim, "engineDiagnostics"), false);
      assert.equal(Object.hasOwn(sumSlim.weaponSetState, "hashOverrides"), false);

      const sumFull: unknown = JSON.parse(
        (await captureCli(["summary", "--full", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(sumFull) && isRecord(sumFull.engineDiagnostics));
      assert.ok(isRecord(sumFull.weaponSetState) && isRecord(sumFull.weaponSetState.hashOverrides));

      const diagSlim: unknown = JSON.parse(
        (await captureCli(["diagnose", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(diagSlim) && isRecord(diagSlim.audit));
      assert.equal(Object.hasOwn(diagSlim.audit, "findings"), false);
      assert.equal(Object.hasOwn(diagSlim.audit, "engineDiagnostics"), false);
      assert.ok(Array.isArray(diagSlim.findings) && diagSlim.findings.length > 0);

      // Diagnose Markdown still renders findings even when audit.findings is omitted in slim mode.
      const diagMd = await captureCli(["diagnose"], { runtimeDir: tmpDir, env });
      assert.equal(diagMd.code, 0);
      assert.match(diagMd.stdout, /Findings: [1-9]/);

      const diagFull: unknown = JSON.parse(
        (await captureCli(["diagnose", "--full", "--json"], { runtimeDir: tmpDir, env })).stdout,
      );
      assert.ok(isRecord(diagFull) && isRecord(diagFull.audit));
      assert.ok(Array.isArray(diagFull.audit.findings) && diagFull.audit.findings.length > 0);
      assert.ok(isRecord(diagFull.audit.engineDiagnostics));
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("deduplicates save_xml and get_build_info in runBridgeLoadWithFixups", async () => {
    const counts = new Map<string, number>();
    const mockClient = {
      async call(method: string) {
        counts.set(method, (counts.get(method) ?? 0) + 1);
        return mockRpcReply(method);
      },
      getCaps() {
        return {};
      },
      recordLoadedBuild() {},
    };

    const res = await runBridgeLoadWithFixups(mockClient, SAMPLE_CODE, SAMPLE_XML);
    assert.equal(res.buildInfo.className, "Mercenary");
    assert.equal(counts.get("save_xml"), 1, "save_xml must be called only once");
    assert.equal(counts.get("get_build_info"), 1, "get_build_info must be called only once");
  });

  it("prewarms main worker asynchronously after HTTP bind, deduplicates concurrent start, and shuts down cleanly mid-prewarm", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-prewarm-"));
    let spawnCount = 0;
    const spawner = makeMockBridgeSpawner({
      startupDelayMs: 120,
      onSpawn: () => {
        spawnCount += 1;
      },
    });
    const factory: BridgeClientFactory = (slotName) =>
      new BridgeClient({
        slotName,
        engineDir: tmpDir,
        runtimeDir: tmpDir,
        spawnChild: spawner,
        launchSpecOverride: {
          exe: "mock",
          args: [],
          cwd: tmpDir,
          env: {},
          gameDir: tmpDir,
          dataRoot: tmpDir,
          bridgeLua: path.join(tmpDir, "bridge.lua"),
          runnerLua: path.join(tmpDir, "runner.lua"),
          backend: "custom-cmd",
        },
        skipVersionProbe: true,
      });

    // 1. Concurrent BridgeClient.start() spawns only 1 child process.
    const singleClient = factory("dedup-test");
    const [r1, r2] = await Promise.all([singleClient.start(), singleClient.start()]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(spawnCount, 1);
    await singleClient.close();

    // 2. startDaemonServer with prewarmMainWorker returns immediately and stops cleanly mid-prewarm.
    const server = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      prewarmMainWorker: true,
      announceStderr: () => {},
    });
    try {
      assert.equal(spawnCount, 2, "main prewarm should have started in background");
    } finally {
      await server.stop();
    }

    // 3. POB2_NO_PREWARM=1 disables both background prewarm and eager warmMainWorker startup.
    const noPrewarmDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-no-prewarm-"));
    const countBefore = spawnCount;
    const quietServer = await startDaemonServer({
      runtimeDir: noPrewarmDir,
      engineDir: noPrewarmDir,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      prewarmMainWorker: true,
      warmMainWorker: true,
      env: { POB2_NO_PREWARM: "1" },
      announceStderr: () => {},
    });
    try {
      assert.equal(
        spawnCount,
        countBefore,
        "POB2_NO_PREWARM=1 must suppress both prewarmMainWorker and warmMainWorker",
      );
    } finally {
      await quietServer.stop();
      fs.rmSync(noPrewarmDir, { recursive: true, force: true });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("renders Runic Ward legacy and unknown engine warnings in CLI summary/diagnose text without duplicating summary.warnings in JSON", async () => {
    const legacyMsg = "This engine consumes Runic Ward before Life.";
    const unknownMsg = "Unable to verify PoE2 Runic Ward hit model (#2146).";

    const legacyMd = formatSummaryMarkdown({
      build: { className: "Mercenary", ascendClassName: "Witchhunter", level: 90 },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 1000,
      totalEhp: 5000,
      life: 2000,
      spirit: 100,
      defence: { FireResist: 75, ColdResist: 75, LightningResist: 75, ChaosResist: 0 },
      warnings: [],
      engineDiagnostics: {
        runicWardModel: { active: true, status: "legacy", method: "probe" },
        engineWarnings: [
          { code: "legacy_runic_ward", severity: "warning", status: "legacy", message: legacyMsg },
        ],
      },
    });
    assert.ok(legacyMd.includes(`- [engine] ${legacyMsg}`));

    const unknownMd = formatSummaryMarkdown({
      build: { className: "Mercenary", ascendClassName: "Witchhunter", level: 90 },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 1000,
      totalEhp: 5000,
      life: 2000,
      spirit: 100,
      defence: { FireResist: 75, ColdResist: 75, LightningResist: 75, ChaosResist: 0 },
      warnings: [],
      engineDiagnostics: {
        runicWardModel: { active: true, status: "unknown", method: "inconclusive" },
        engineWarnings: [
          {
            code: "runic_ward_model_unknown",
            severity: "warning",
            status: "unknown",
            message: unknownMsg,
          },
        ],
      },
    });
    assert.ok(unknownMd.includes(`- [engine] ${unknownMsg}`));

    const statusOnlyUnknownMd = formatSummaryMarkdown({
      build: { className: "Mercenary", ascendClassName: "Witchhunter", level: 90 },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 1000,
      totalEhp: 5000,
      life: 2000,
      spirit: 100,
      defence: { FireResist: 75, ColdResist: 75, LightningResist: 75, ChaosResist: 0 },
      warnings: [],
      engineDiagnostics: {
        runicWardModel: { active: true, status: "unknown", method: "inconclusive" },
        engineWarnings: [],
      },
    });
    assert.ok(
      statusOnlyUnknownMd.includes("- [engine] Unable to verify PoE2 Runic Ward hit model"),
    );

    const cleanCurrentMd = formatSummaryMarkdown({
      build: { className: "Mercenary", ascendClassName: "Witchhunter", level: 90 },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 1000,
      totalEhp: 5000,
      life: 2000,
      spirit: 100,
      defence: { FireResist: 75, ColdResist: 75, LightningResist: 75, ChaosResist: 0 },
      warnings: [],
      engineDiagnostics: {
        runicWardModel: { active: true, status: "current", method: "probe" },
        engineWarnings: [],
      },
    });
    assert.equal(cleanCurrentMd.includes("[engine]"), false);

    // End-to-end daemon CLI check: diagnose --json keeps the warning once in engineDiagnostics (not duplicated in summary.warnings)
    // while diagnose text renders it clearly.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ward-cli-"));
    const customSpawner = makeMockBridgeSpawner({
      overrideReply: (method) =>
        method === "get_engine_diagnostics"
          ? {
              ok: true,
              game: "poe2",
              mainOutputShield: { installed: true, triggered: false, status: "healthy" },
              missingBaseDetector: { installed: true, droppedCount: 0, droppedItems: [] },
              runicWardModel: { active: true, status: "unknown", method: "inconclusive" },
              engineWarnings: [
                {
                  issue: "#2146",
                  code: "runic_ward_model_unknown",
                  severity: "warning",
                  status: "unknown",
                  message: unknownMsg,
                },
              ],
            }
          : undefined,
    });
    const factory: BridgeClientFactory = (slotName) =>
      new BridgeClient({
        slotName,
        engineDir: tmpDir,
        runtimeDir: tmpDir,
        spawnChild: customSpawner,
        launchSpecOverride: {
          exe: "mock",
          args: [],
          cwd: tmpDir,
          env: {},
          gameDir: tmpDir,
          dataRoot: tmpDir,
          bridgeLua: path.join(tmpDir, "bridge.lua"),
          runnerLua: path.join(tmpDir, "runner.lua"),
          backend: "custom-cmd",
        },
        skipVersionProbe: true,
      });
    const server = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      prewarmMainWorker: false,
      announceStderr: () => {},
    });
    const env = { ...process.env, POB2_RUNTIME_DIR: tmpDir, POB2_OFFLINE: "1" };
    try {
      const loaded = await captureCli(["load", SAMPLE_CODE, "--json"], { runtimeDir: tmpDir, env });
      assert.equal(loaded.code, 0);

      const diagJsonRes = await captureCli(["diagnose", "--json"], { runtimeDir: tmpDir, env });
      assert.equal(diagJsonRes.code, 0);
      const diagJson: unknown = JSON.parse(diagJsonRes.stdout);
      assert.ok(isRecord(diagJson) && isRecord(diagJson.summary));
      const sumWarnings = Array.isArray(diagJson.summary.warnings) ? diagJson.summary.warnings : [];
      assert.equal(sumWarnings.includes(unknownMsg), false);
      assert.ok(isRecord(diagJson.summary.engineDiagnostics));
      assert.ok(isRecord(diagJson.summary.engineDiagnostics.runicWardModel));
      assert.equal(diagJson.summary.engineDiagnostics.runicWardModel.status, "unknown");
      assert.equal(diagJsonRes.stdout.split(unknownMsg).length - 1, 1);

      const diagTextRes = await captureCli(["diagnose"], { runtimeDir: tmpDir, env });
      assert.equal(diagTextRes.code, 0);
      assert.ok(diagTextRes.stdout.includes(`- [engine] ${unknownMsg}`));
      assert.equal(diagTextRes.stdout.split(unknownMsg).length - 1, 1);
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
