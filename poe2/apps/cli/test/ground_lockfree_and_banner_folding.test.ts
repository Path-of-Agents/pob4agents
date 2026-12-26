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
  applySlotSoftBannerFolding,
  enforceSlotRedTextGate,
  evaluateRedTextGate,
  type RedTextGateSlotState,
  updateSlotRedTextGate,
} from "@pob4agents/analyzer";
import { AppError, isRecord, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import {
  acquireDaemonStartLock,
  getDaemonStatus,
  releaseDaemonStartLock,
  startDaemonServer,
  writeDaemonBootError,
} from "@pob4agents/pob2-cli";
import type { RedTextGateSummary } from "@pob4agents/schema";
import { formatRedTextBanner } from "../src/cli/commands/builds/audit_format.js";
import { captureCli } from "./support/cli.js";

const BUILD_A_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" />
  <Notes>Build A</Notes>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="100,101" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

const BUILD_B_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="93" className="Witch" ascendClassName="Infernalist" />
  <Notes>Build B</Notes>
  <Tree activeSpec="1"><Spec treeVersion="1_0" nodes="100,101,102" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

function createFakeRedTextBridgeFactory(
  tmpDir: string,
  opts?: { readonly failDeepAuditOnce?: boolean | undefined },
): BridgeClientFactory {
  let remainingDeepAuditFails = opts?.failDeepAuditOnce === true ? 1 : 0;
  return (slotName) => {
    let curXml = BUILD_A_XML;
    let curLevel = 92;
    const spawner: BridgeChildSpawner = () => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const ee = new EventEmitter();
      const dec = new StringDecoder("utf8");
      let buf = "";
      let alive = true;
      let killed = false;
      let exitCode: number | null = null;
      const emit = (obj: Record<string, unknown>): void => {
        if (alive) stdout.write(`${JSON.stringify(obj)}\n`);
      };
      stdin.on("data", (chunk: Buffer) => {
        buf += dec.write(chunk);
        while (true) {
          const nl = buf.indexOf("\n");
          if (nl < 0) break;
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const req: unknown = JSON.parse(line);
          if (!isRecord(req)) continue;
          const id = typeof req.id === "number" ? req.id : 0;
          const method = typeof req.method === "string" ? req.method : "";
          const params = isRecord(req.params) ? req.params : {};
          if (method === "load_build") {
            const rawXml = typeof params.xml === "string" ? params.xml : "";
            const rawCode = typeof params.code === "string" ? params.code : "";
            curXml = rawXml || (rawCode ? shareCodeToXml(rawCode) : curXml);
            curLevel = curXml.includes('level="93"') ? 93 : 92;
            emit({
              id,
              ok: true,
              result: {
                loaded: true,
                buildInfo: {
                  level: curLevel,
                  className: "Witch",
                  ascendClassName: "Infernalist",
                  treeVersion: "1_0",
                },
                mainOutput: { CombinedDPS: 10000, TotalEHP: 20000, Life: 2500, Spirit: 200 },
              },
            });
          } else if (method === "export_code") {
            emit({ id, ok: true, result: { code: xmlToShareCode(curXml) } });
          } else if (method === "export_xml") {
            emit({ id, ok: true, result: { xml: curXml } });
          } else if (method === "get_build_info") {
            emit({
              id,
              ok: true,
              result: {
                level: curLevel,
                className: "Witch",
                ascendClassName: "Infernalist",
                treeVersion: "1_0",
              },
            });
          } else if (method === "get_stats") {
            emit({
              id,
              ok: true,
              result: {
                stats: {
                  CombinedDPS: 10000,
                  TotalEHP: 20000,
                  Life: 2500,
                  Spirit: 200,
                  SpiritUnreserved: 100,
                },
              },
            });
          } else if (method === "get_engine_diagnostics") {
            emit({ id, ok: true, result: { pob2Version: "0.28.1", treeVersion: "1_0" } });
          } else if (method === "get_notes") {
            emit({ id, ok: true, result: { notes: "" } });
          } else if (method === "list_items") {
            emit({ id, ok: true, result: { items: [], slots: [] } });
          } else if (method === "list_skills") {
            emit({ id, ok: true, result: { mainSocketGroup: 1, groups: [] } });
          } else if (method === "list_config") {
            emit({ id, ok: true, result: { sections: [], inputs: {} } });
          } else if (method === "get_tree") {
            emit({
              id,
              ok: true,
              result: { treeVersion: "1_0", nodes: [100, 101], classId: 1, ascendClassId: 1 },
            });
          } else if (method === "deep_audit_probe") {
            if (remainingDeepAuditFails > 0) {
              remainingDeepAuditFails -= 1;
              emit({
                id,
                error: { code: "lua_error", message: "simulated deep_audit_probe failure" },
              });
              continue;
            }
            emit({
              id,
              ok: true,
              result: {
                pob2Version: "0.28.1",
                treeVersion: "1_0",
                resists: { fire: 75, cold: 75, lightning: 75, chaos: 0 },
                spirit: { total: 200, unreserved: 100, overloaded: false, reservations: [] },
                weaponSetSwapAudit: {},
              },
            });
          } else if (method === "eval_honest_dehydration") {
            emit({ id, ok: true, result: { baseline: { CombinedDPS: 10000 } } });
          } else if (method === "red_text_probe") {
            emit({
              id,
              ok: true,
              result: {
                game: "poe2",
                activeWeaponSet: 1,
                items: [
                  {
                    slot: "Amulet",
                    itemId: 10,
                    itemName: "Core Trigger Amulet",
                    rarity: "UNIQUE",
                    isJewel: false,
                    isFlaskOrCharm: false,
                    weaponSet: null,
                    inWeaponSetActive: true,
                    line: "Triggers Unmodeled Nova instead of normal cast",
                    extraFragment: "instead of normal cast",
                  },
                ],
                passives: [],
                customMods: [],
              },
            });
          } else {
            emit({ id, ok: true, result: {} });
          }
        }
      });
      queueMicrotask(() => {
        emit({ event: "gate_result", data: { ok: true } });
        emit({ event: "hello", data: { pobVersion: "0.28.1", bridge: "2.0.0" } });
      });
      const child: BridgeChildProcess = Object.assign(ee, {
        pid: 43210,
        stdin,
        stdout,
        stderr,
        get killed() {
          return killed;
        },
        get exitCode() {
          return exitCode;
        },
        kill() {
          if (!alive) return true;
          alive = false;
          killed = true;
          exitCode = 0;
          ee.emit("exit", 0, null);
          return true;
        },
      });
      return child;
    };
    return new BridgeClient({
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
  };
}

describe("offline ground lock-free concurrency and RED-TEXT-GATE soft-banner folding", () => {
  it("runs 8 parallel pure-offline ground invocations with zero lock contention and zero runtimeDir writes", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ground-lockfree-"));
    const runtimeDir = path.join(tmp, "runtime");
    const homeDir = path.join(tmp, "home");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });
    try {
      const queries: readonly (readonly string[])[] = [
        ["ground", "Vampiric Shrine"],
        ["ground", "-q", "Storm Caster", "--json"],
        ["ground", "armour"],
        ["ground", "-q", "Vampiric Shrine", "--json"],
        ["ground", "spirit"],
        ["ground", "吸血神殿", "--json"],
        ["ground", "deflection"],
        ["ground", "-q", "Storm Caster", "-q", "Vampiric Shrine", "--json"],
      ];

      const results = await Promise.all(
        queries.map((argv) =>
          captureCli(argv, {
            runtimeDir,
            homeDir,
            cwd: tmp,
            env: { POB2_RUNTIME_DIR: runtimeDir },
          }),
        ),
      );

      for (let i = 0; i < results.length; i += 1) {
        const r = results[i];
        assert.ok(r !== undefined);
        assert.equal(r.code, 0, `query ${i} (${queries[i]?.join(" ")}) failed: ${r.stderr}`);
        assert.equal(r.stderr, "", `query ${i} emitted unexpected stderr: ${r.stderr}`);
      }

      // Pure offline ground MUST NOT write `.ready-version`, `changelog_seen.txt`, locks, or daemon files.
      assert.deepEqual(fs.readdirSync(runtimeDir), []);

      // Verify Storm Caster JSON result is hit:false with relatedCandidates, and Vampiric Shrine is hit:true.
      const stormJson: unknown = JSON.parse(results[1]?.stdout ?? "{}");
      assert.ok(isRecord(stormJson) && Array.isArray(stormJson.results));
      assert.equal(stormJson.results[0]?.hit, false);
      assert.equal(stormJson.results[0]?.cardCount, 0);

      const shrineJson: unknown = JSON.parse(results[3]?.stdout ?? "{}");
      assert.ok(isRecord(shrineJson) && Array.isArray(shrineJson.results));
      assert.equal(shrineJson.results[0]?.hit, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("folds repeated rc=0 soft banners per (slot, buildHash, gateKey), resets on build/gateKey change, and preserves rc=2 hard blocks", () => {
    const rec: RedTextGateSlotState = { rev: 1 };
    const gateA: RedTextGateSummary = { required: true, coreCount: 2, gateKey: "gate-aaa" };
    updateSlotRedTextGate(rec, gateA);

    // 1st read-only presentation: full banner
    const d1 = evaluateRedTextGate(rec, gateA);
    const s1 = applySlotSoftBannerFolding(rec, d1.summary, "build-xml-v1");
    assert.equal(s1.bannerFolded, undefined);
    const b1 = formatRedTextBanner(s1) ?? "";
    assert.ok(b1.includes("检测到 2 条核心红字/未模拟机制"));
    assert.equal(b1.includes("已折叠"), false);

    // 2nd read-only presentation on SAME build + gateKey: folded 1-line summary
    const d2 = evaluateRedTextGate(rec, gateA);
    const s2 = applySlotSoftBannerFolding(rec, d2.summary, "build-xml-v1");
    assert.equal(s2.bannerFolded, true);
    const b2 = formatRedTextBanner(s2) ?? "";
    assert.ok(b2.includes("已折叠"));
    assert.ok(b2.includes("--red-text-ack gate-aaa"));
    assert.equal(b2.includes("\n"), false);

    // Hard invariant: mutation/ranking command STILL blocks with rc=2!
    assert.throws(
      () => enforceSlotRedTextGate(rec, gateA),
      (err: unknown) =>
        err instanceof AppError && err.code === "RED_TEXT_GATE_REQUIRED" && err.exitCode === 2,
    );

    // Build XML changes -> resets and shows full banner once again
    const d3 = evaluateRedTextGate(rec, gateA);
    const s3 = applySlotSoftBannerFolding(rec, d3.summary, "build-xml-v2");
    assert.equal(s3.bannerFolded, undefined);
    assert.equal((formatRedTextBanner(s3) ?? "").includes("已折叠"), false);

    // GateKey changes -> resets and shows full banner once again
    const gateB: RedTextGateSummary = { required: true, coreCount: 1, gateKey: "gate-bbb" };
    updateSlotRedTextGate(rec, gateB);
    const d4 = evaluateRedTextGate(rec, gateB);
    const s4 = applySlotSoftBannerFolding(rec, d4.summary, "build-xml-v2");
    assert.equal(s4.bannerFolded, undefined);
  });

  it("folds 2nd diagnose Markdown banner in live daemon session while keeping un-acked what-if hard-blocked at exit 2", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-banner-fold-"));
    const runtimeDir = path.join(tmp, "runtime");
    const engineDir = path.join(tmp, "engine");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(engineDir, { recursive: true });
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_ENGINE_DIR: engineDir };

    const daemon = await startDaemonServer({
      runtimeDir,
      engineDir,
      env,
      offline: true,
      disableGlobalIdle: true,
      announceStderr: () => {},
      bridgeClientFactory: createFakeRedTextBridgeFactory(tmp),
    });
    try {
      const run = (argv: readonly string[]) => captureCli(argv, { runtimeDir, cwd: tmp, env });

      const load1 = await run(["load", BUILD_A_XML, "--json"]);
      assert.equal(load1.code, 0, load1.stderr);

      // 1st diagnose -> full banner (not folded)
      const diag1 = await run(["diagnose"]);
      assert.equal(diag1.code, 0, diag1.stderr);
      assert.ok(
        diag1.stdout.includes("检测到 1 条核心红字/未模拟机制"),
        diag1.stdout.slice(0, 300),
      );
      assert.equal(diag1.stdout.includes("已折叠"), false);

      // 2nd diagnose on same slot+build+gateKey -> folded concise 1-line banner
      const diag2 = await run(["diagnose"]);
      assert.equal(diag2.code, 0, diag2.stderr);
      assert.ok(diag2.stdout.includes("已折叠"), diag2.stdout.slice(0, 300));

      // Un-acked mutation command MUST STILL exit 2!
      const blocked = await run(["what-if", "config", "--set", "usePowerCharges=true", "--json"]);
      assert.equal(blocked.code, 2, `expected exit 2, got ${blocked.code}: ${blocked.stdout}`);
      const blockedJson: unknown = JSON.parse(blocked.stdout);
      assert.ok(isRecord(blockedJson) && blockedJson.code === "RED_TEXT_GATE_REQUIRED");

      // Loading a changed build XML resets folding; a JSON read-only call MUST NOT consume
      // the first human-readable full banner, while the following human audit folds to 1 line!
      const load2 = await run(["load", BUILD_B_XML, "--json"]);
      assert.equal(load2.code, 0, load2.stderr);
      const diagJsonFirst = await run(["diagnose", "--json"]);
      assert.equal(diagJsonFirst.code, 0, diagJsonFirst.stderr);
      const diagJsonPayload: unknown = JSON.parse(diagJsonFirst.stdout);
      assert.ok(
        isRecord(diagJsonPayload) &&
          isRecord(diagJsonPayload.redTextGate) &&
          diagJsonPayload.redTextGate.bannerFolded === undefined,
      );
      const diag3 = await run(["diagnose"]);
      assert.equal(diag3.code, 0, diag3.stderr);
      assert.ok(
        diag3.stdout.includes("检测到 1 条核心红字/未模拟机制"),
        diag3.stdout.slice(0, 300),
      );
      assert.equal(diag3.stdout.includes("已折叠"), false);
      const auditAfter = await run(["audit"]);
      assert.equal(auditAfter.code, 0, auditAfter.stderr);
      assert.ok(auditAfter.stdout.includes("已折叠"), auditAfter.stdout.slice(0, 300));
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preserves the first human-readable red-text banner after a degraded load --intake --json call", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-degraded-banner-fold-"));
    const runtimeDir = path.join(tmp, "runtime");
    const engineDir = path.join(tmp, "engine");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(engineDir, { recursive: true });
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_ENGINE_DIR: engineDir };

    const daemon = await startDaemonServer({
      runtimeDir,
      engineDir,
      env,
      offline: true,
      disableGlobalIdle: true,
      announceStderr: () => {},
      bridgeClientFactory: createFakeRedTextBridgeFactory(tmp, { failDeepAuditOnce: true }),
    });
    try {
      const run = (argv: readonly string[]) => captureCli(argv, { runtimeDir, cwd: tmp, env });

      // 1. Degraded load --intake --json MUST NOT consume the first human-readable banner
      const degradedJson = await run(["load", BUILD_A_XML, "--intake", "--json"]);
      assert.equal(degradedJson.code, 0, degradedJson.stderr);
      const degradedParsed: unknown = JSON.parse(degradedJson.stdout);
      assert.ok(isRecord(degradedParsed));
      assert.equal(degradedParsed.intakeDegraded, true);
      assert.ok(
        isRecord(degradedParsed.redTextGate) &&
          degradedParsed.redTextGate.bannerFolded === undefined,
      );

      // 2. First human-readable Markdown diagnose MUST still show the full banner (not folded)
      const firstMd = await run(["diagnose"]);
      assert.equal(firstMd.code, 0, firstMd.stderr);
      assert.ok(
        firstMd.stdout.includes("检测到 1 条核心红字/未模拟机制"),
        firstMd.stdout.slice(0, 300),
      );
      assert.equal(firstMd.stdout.includes("已折叠"), false);

      // 3. Second human-readable Markdown diagnose folds to 1 line
      const secondMd = await run(["diagnose"]);
      assert.equal(secondMd.code, 0, secondMd.stderr);
      assert.ok(secondMd.stdout.includes("已折叠"), secondMd.stdout.slice(0, 300));
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("ignores stale daemon_boot_error.json while waiting on a concurrent startup lock holder", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-stale-boot-err-"));
    const runtimeDir = path.join(tmp, "runtime");
    const engineDir = path.join(tmp, "engine");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(engineDir, { recursive: true });
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_ENGINE_DIR: engineDir };

    const lockToken = acquireDaemonStartLock(runtimeDir);
    assert.ok(lockToken !== null, "expected test harness to hold daemon startup lock");

    let daemon: Awaited<ReturnType<typeof startDaemonServer>> | null = null;
    try {
      // Write a stale boot error from before the waiter starts
      writeDaemonBootError(runtimeDir, {
        game: "poe2",
        code: "POE2-DAEMON-ERROR",
        error: "stale prior boot error before winner cleared it",
        ts: Date.now() - 5_000,
      });

      const waiterPromise = getDaemonStatus({
        runtimeDir,
        engineDir,
        env,
        autoStart: true,
        startupTimeoutMs: 5_000,
      });

      // Give waiter time to poll while lock is held and stale boot error is still on disk
      await new Promise((r) => setTimeout(r, 90));

      // Winner starts daemon cleanly and releases the startup lock
      daemon = await startDaemonServer({
        runtimeDir,
        engineDir,
        env,
        offline: true,
        disableGlobalIdle: true,
        announceStderr: () => {},
        bridgeClientFactory: createFakeRedTextBridgeFactory(tmp),
      });
      releaseDaemonStartLock(runtimeDir, lockToken);

      const status = await waiterPromise;
      assert.equal(status.ok, true);
      assert.equal(status.alive, true);
    } finally {
      releaseDaemonStartLock(runtimeDir, lockToken);
      if (daemon !== null) {
        await daemon.stop();
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
