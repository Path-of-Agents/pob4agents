// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { AppError, isRecord, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { DaemonManager } from "@pob4agents/pob2-cli";

function buildSentinelXml(level: number, className: string, skillName: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="${level}" targetVersion="0_1" mainSocketGroup="1" className="${className}" ascendClassName="None"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="0" nodes="54447"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1" label="${skillName}"><Gem nameSpec="${skillName}" level="20" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1"/></Config>
</PathOfBuilding2>`;
}

interface MockEngineControl {
  failExtremeStatsOnSlotPrefix: string | null;
  readonly children: BridgeChildProcess[];
  readonly loadedSlots: string[];
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function createSlotMockSpawner(slotName: string, control: MockEngineControl): BridgeChildSpawner {
  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const decoder = new StringDecoder("utf8");
    let buf = "";
    let killed = false;
    let exitCode: number | null = null;
    let currentXml = buildSentinelXml(70, "Witch", "Spark");
    let currentCode = xmlToShareCode(currentXml);
    let snapSeq = 0;

    const replyFor = (method: string, params: Record<string, unknown>): Record<string, unknown> => {
      switch (method) {
        case "version":
          return { pobVersion: "0.28.1-test", bridge: "2.0.0", caps: {} };
        case "import_code": {
          const incomingCode = typeof params.code === "string" ? params.code : "";
          if (incomingCode.length > 0) {
            currentCode = incomingCode;
            currentXml = shareCodeToXml(incomingCode);
          }
          control.loadedSlots.push(slotName);
          return { ok: true };
        }
        case "export_code":
          return { code: currentCode };
        case "save_xml":
          return { xml: currentXml };
        case "get_build_info":
          return {
            level: currentXml.includes('level="90"') ? 90 : 70,
            classId: 1,
            className: currentXml.includes('className="Ranger"') ? "Ranger" : "Witch",
            ascendClassName: "None",
            treeVersion: "1_0",
          };
        case "get_stats":
          return {
            stats: {
              CombinedDPS: 10000,
              TotalDPS: 10000,
              TotalEHP: 20000,
              Life: 2000,
              EnergyShield: 500,
              Mana: 400,
              Spirit: 100,
              SpiritReserved: 0,
              SpiritUnreserved: 100,
              FireResist: 75,
              FireResistOverCap: 15,
              FireResistMax: 75,
              ColdResist: 75,
              ColdResistOverCap: 15,
              ColdResistMax: 75,
              LightningResist: 75,
              LightningResistOverCap: 15,
              LightningResistMax: 75,
              ChaosResist: 75,
              ChaosResistMax: 75,
            },
          };
        case "list_skills":
          return {
            activeSkillSetId: 1,
            mainSocketGroup: 1,
            groups: [
              {
                enabled: true,
                includeInFullDPS: true,
                mainActiveSkill: 1,
                label: "Main",
                gems: [{ name: "Spark", nameSpec: "Spark", level: 20, enabled: true }],
              },
            ],
            skillWeaponSets: [],
            skillSets: [],
            activeSkillDetails: [],
          };
        case "list_items":
          return { activeItemSetId: 1, slots: [], items: [], itemSets: [] };
        case "get_tree_state":
          return { allocatedNodes: [54447], classId: 1, ascendClassId: 0, treeVersion: "1_0" };
        case "get_config":
          return { inputs: {}, customMods: "" };
        case "state_digest":
          return { sha256: sha256(currentXml), stats: { CombinedDPS: 10000, TotalEHP: 20000 } };
        case "snapshot_save":
          snapSeq += 1;
          return { snapshotId: `snap-${snapSeq}` };
        case "snapshot_restore":
        case "snapshot_discard":
          return { ok: true };
        case "deep_audit_probe":
          return {
            ok: true,
            redText: [],
            unsimulated: [],
            spirit: { total: 100, reserved: 0, unreserved: 100, reservations: [] },
          };
        default:
          return { ok: true };
      }
    };

    stdin.on("data", (chunk: Buffer | string) => {
      buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        const parsed: unknown = line.length > 0 ? JSON.parse(line) : null;
        if (
          isRecord(parsed) &&
          typeof parsed.id === "number" &&
          typeof parsed.method === "string"
        ) {
          const params = isRecord(parsed.params) ? parsed.params : {};
          const shouldFail =
            control.failExtremeStatsOnSlotPrefix !== null &&
            slotName.startsWith(control.failExtremeStatsOnSlotPrefix) &&
            parsed.method === "get_stats";
          const reply = shouldFail
            ? { id: parsed.id, ok: false, error: "injected ephemeral extreme failure" }
            : { id: parsed.id, ok: true, result: replyFor(parsed.method, params) };
          stdout.write(`${JSON.stringify(reply)}\n`);
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.28.1-test", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99997,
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
    control.children.push(child);
    return child;
  };
}

function createFactory(runtimeDir: string, control: MockEngineControl): BridgeClientFactory {
  return (slotName: string) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      spawnChild: createSlotMockSpawner(slotName, control),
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
    });
}

describe("daemon extreme RPC unconditional ephemeral slot isolation", () => {
  it("always isolates direct source without target/apply into an ephemeral slot even when ephemeral_slot is omitted or false, handles injected errors cleanly, and rejects target + ephemeral_slot=true", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-extreme-eph-"));
    const control: MockEngineControl = {
      failExtremeStatsOnSlotPrefix: null,
      children: [],
      loadedSlots: [],
    };
    const manager = new DaemonManager({
      runtimeDir,
      token: "t".repeat(64),
      offline: true,
      disableGlobalIdle: true,
      env: { POB2_RUNTIME_DIR: runtimeDir },
      bridgeClientFactory: createFactory(runtimeDir, control),
    });

    try {
      const sentinelA = path.join(runtimeDir, "sentinelA.xml");
      const sentinelB = path.join(runtimeDir, "sentinelB.xml");
      const directFile = path.join(runtimeDir, "direct.xml");
      fs.writeFileSync(sentinelA, buildSentinelXml(70, "Witch", "Spark"), "utf8");
      fs.writeFileSync(sentinelB, buildSentinelXml(82, "Witch", "Arc"), "utf8");
      fs.writeFileSync(directFile, buildSentinelXml(90, "Ranger", "Lightning Arrow"), "utf8");

      await manager.dispatch("load", { source: sentinelA });
      const loadedB = await manager.dispatch("load", { source: sentinelB });
      const initialRev = isRecord(loadedB) ? loadedB.rev : undefined;
      const initialUndoDepth = isRecord(loadedB) ? loadedB.undoDepth : undefined;
      assert.equal(initialUndoDepth, 1);

      const mainExportBefore = await manager.dispatch("export", { target: "main" });
      assert.ok(isRecord(mainExportBefore) && typeof mainExportBefore.code === "string");
      const mainXmlHashBefore = sha256(shareCodeToXml(mainExportBefore.code));

      const initialStatus = await manager.dispatch("status", {});
      assert.ok(isRecord(initialStatus) && isRecord(initialStatus.slots));
      const initialSlotNames = Object.keys(initialStatus.slots).sort();

      const assertMainUnchangedAndNoEphemeralLeak = async (label: string): Promise<void> => {
        const status = await manager.dispatch("status", {});
        assert.ok(isRecord(status) && isRecord(status.slots), `${label}: expected status.slots`);
        const slotNames = Object.keys(status.slots).sort();
        assert.deepEqual(
          slotNames,
          initialSlotNames,
          `${label}: ephemeral slot must be dropped (got: ${slotNames.join(", ")})`,
        );
        assert.equal(
          slotNames.some((name) => name.startsWith("extreme-tmp-")),
          false,
          `${label}: no extreme-tmp-* slot may remain in daemon status`,
        );
        const mainSlot = status.slots.main;
        assert.ok(isRecord(mainSlot), `${label}: expected main slot metadata`);
        assert.equal(mainSlot.rev, initialRev, `${label}: main rev must remain unchanged`);
        assert.equal(
          mainSlot.undoDepth,
          initialUndoDepth,
          `${label}: main undoDepth must remain unchanged`,
        );
        const mainSlotRec = manager.getSlotRecord("main");
        assert.equal(mainSlotRec.rev, initialRev, `${label}: slot record rev must stay unchanged`);
        assert.equal(
          mainSlotRec.undoStack.length,
          1,
          `${label}: slot record undoStack length must stay unchanged`,
        );
        assert.equal(
          mainSlotRec.redoStack.length,
          0,
          `${label}: slot record redoStack length must stay unchanged`,
        );

        const mainExportAfter = await manager.dispatch("export", { target: "main" });
        assert.ok(isRecord(mainExportAfter) && typeof mainExportAfter.code === "string");
        assert.equal(
          sha256(shareCodeToXml(mainExportAfter.code)),
          mainXmlHashBefore,
          `${label}: main XML hash must remain unchanged`,
        );
      };

      const directCode = xmlToShareCode(fs.readFileSync(directFile, "utf8"));

      // (a) Direct daemon RPC with `source`, NO `target`, NO `apply`, and `ephemeral_slot` OMITTED.
      const resOmitted = await manager.dispatch("extreme", {
        source: directCode,
        profile: "budget",
        autonomous: true,
        offline: true,
        max_rounds: 1,
        max_seconds: 15,
      });
      assert.ok(isRecord(resOmitted));
      assert.ok(
        typeof resOmitted.targetSlot === "string" &&
          resOmitted.targetSlot.startsWith("extreme-tmp-"),
        `expected ephemeral slot when ephemeral_slot omitted, got ${String(resOmitted.targetSlot)}`,
      );
      await assertMainUnchangedAndNoEphemeralLeak("case(a)-omitted");

      // (b) Direct daemon RPC with `source`, NO `target`, NO `apply`, and `ephemeral_slot: false`.
      const resExplicitFalse = await manager.dispatch("extreme", {
        source: directCode,
        ephemeral_slot: false,
        profile: "budget",
        autonomous: true,
        offline: true,
        max_rounds: 1,
        max_seconds: 15,
      });
      assert.ok(isRecord(resExplicitFalse));
      assert.ok(
        typeof resExplicitFalse.targetSlot === "string" &&
          resExplicitFalse.targetSlot.startsWith("extreme-tmp-"),
        `expected ephemeral slot even when ephemeral_slot=false, got ${String(resExplicitFalse.targetSlot)}`,
      );
      await assertMainUnchangedAndNoEphemeralLeak("case(b)-false");

      // (c) Injected error during ephemeral extreme run: ephemeral slot still dropped, main untouched.
      control.failExtremeStatsOnSlotPrefix = "extreme-tmp-";
      await assert.rejects(
        manager.dispatch("extreme", {
          source: directCode,
          profile: "budget",
          autonomous: true,
          offline: true,
          max_rounds: 1,
          max_seconds: 15,
        }),
      );
      control.failExtremeStatsOnSlotPrefix = null;
      await assertMainUnchangedAndNoEphemeralLeak("case(c)-injected-error");

      // (d) Contradictory `target: "main"` + `ephemeral_slot: true` (and `source` + `apply` w/o target).
      await assert.rejects(
        manager.dispatch("extreme", {
          source: directCode,
          target: "main",
          ephemeral_slot: true,
          offline: true,
        }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
      await assert.rejects(
        manager.dispatch("extreme", {
          target: "main",
          ephemeral_slot: true,
          offline: true,
        }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
      await assert.rejects(
        manager.dispatch("extreme", {
          source: directCode,
          apply: true,
          offline: true,
        }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
      await assertMainUnchangedAndNoEphemeralLeak("case(d)-contradictory-args");
    } finally {
      await manager.dispatch("stop", {}).catch(() => undefined);
      for (const child of control.children) {
        child.kill();
      }
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
