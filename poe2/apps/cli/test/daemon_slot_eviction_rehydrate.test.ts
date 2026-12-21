// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { isRecord, POB2_ENV_KEYS, readOptionalString, shareCodeToXml } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  BridgeClient,
  type BridgeClientFactory,
  type EngineLaunchSpec,
} from "@pob4agents/lua-bridge";
import { DaemonManager } from "../src/daemon/manager.js";

function makeIntlBuildXml(slug: string, level: number): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="${level}" targetVersion="0_1" mainSocketGroup="1" className="Warrior" ascendClassName="Titan"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="6" ascendClassId="1" nodes="244,364,2847,2864">
      <WeaponSet1 nodes="2847"/>
      <WeaponSet2 nodes="2864"/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Mace Strike" level="20" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
  <Notes>Intl build ${slug}</Notes>
</PathOfBuilding2>`;
}

const CN_WEGAME_0_5_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="96" targetVersion="0_1" mainSocketGroup="1" className="Mercenary" ascendClassName="Witchhunter"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="9" ascendClassId="2" nodes="244,364,2847,2864">
      <WeaponSet1 nodes="2847"/>
      <WeaponSet2 nodes="2864"/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Crossbow Shot" level="20" quality="0" enabled="true"/></Skill></SkillSet></Skills>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"><Input name="customMods" string="+20 生命上限&#10;生命上限提高 5%&#10;晕眩阈值提高 25%"/></ConfigSet></Config>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
忧伤 之轮
Ruby Ring
Item Level: 78
Implicits: 1
+28% to Fire Resistance
+88 生命上限
</Item>
    <ItemSet id="1" title="Default"><Slot name="Ring 1" itemId="1"/></ItemSet>
  </Items>
  <Notes>WeGame PoE2 CN Import
[import] Untranslated mod preserved: +88 生命上限</Notes>
</PathOfBuilding2>`;

const CN_WEGAME_1_0_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" mainSocketGroup="1" className="Mercenary" ascendClassName="Gemling Legionnaire"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="9" ascendClassId="3" nodes="244,364"/>
  </Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Glacial Bolt" level="17" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"><Input name="customMods" string="+20 生命上限&#10;咒符效果的持续时间提高 30%"/></ConfigSet></Config>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
幽惧 迅步
Cinched Boots
Item Level: 81
Sockets: S
Rune: 高级风暴符文
Implicits: 1
{enchant}{rune}+18% to Lightning Resistance
+100 生命上限
</Item>
    <ItemSet id="1" title="Default"><Slot name="Boots" itemId="1"/></ItemSet>
  </Items>
  <Notes>WeGame PoE2 CN Import
[import] Untranslated rune preserved: 高级风暴符文</Notes>
</PathOfBuilding2>`;

function makeFakeLaunchSpec(): EngineLaunchSpec {
  return {
    exe: process.execPath,
    args: ["-e", ""],
    cwd: os.tmpdir(),
    env: {},
    gameDir: os.tmpdir(),
    dataRoot: os.tmpdir(),
    bridgeLua: path.join(os.tmpdir(), "bridge.lua"),
    runnerLua: path.join(os.tmpdir(), "headless_runner.lua"),
    backend: "custom-cmd",
  };
}

function extractTagAttr(xml: string, tag: string, attr: string): string {
  const m = new RegExp(`<${tag}\\b[^>]*\\b${attr}="([^"]*)"`, "i").exec(xml);
  return m?.[1] ?? "";
}

function extractNotes(xml: string): string {
  const m = /<Notes>([\s\S]*?)<\/Notes>/i.exec(xml);
  return m?.[1] ?? "";
}

interface Telemetry {
  liveCount: number;
  peakLive: number;
  spawnCount: number;
  readonly spawnBySlot: Map<string, number>;
}

function createStatefulMockFactory(runtimeDir: string, telemetry: Telemetry): BridgeClientFactory {
  let pidSeq = 50_000;
  return (slotName: string) =>
    new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      launchSpecOverride: makeFakeLaunchSpec(),
      skipVersionProbe: true,
      spawnChild: () => {
        telemetry.spawnCount += 1;
        telemetry.spawnBySlot.set(slotName, (telemetry.spawnBySlot.get(slotName) ?? 0) + 1);
        telemetry.liveCount += 1;
        telemetry.peakLive = Math.max(telemetry.peakLive, telemetry.liveCount);

        const emitter = new EventEmitter();
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        let killed = false;
        let exitCode: number | null = null;
        let buf = "";
        let loadedCode = "";
        let loadedXml = "";

        const send = (obj: Record<string, unknown>): void => {
          stdout.write(`${JSON.stringify(obj)}\n`);
        };

        stdin.on("data", (chunk: Buffer | string) => {
          buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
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
                  loadedCode = readOptionalString(params, "code") ?? "";
                  loadedXml = loadedCode.length > 0 ? shareCodeToXml(loadedCode) : "";
                  send({ id, result: { ok: true } });
                } else if (method === "get_build_info") {
                  send({
                    id,
                    result: {
                      level: Number.parseInt(
                        extractTagAttr(loadedXml, "Build", "level") || "90",
                        10,
                      ),
                      className: extractTagAttr(loadedXml, "Build", "className") || "Mercenary",
                      ascendClassName: extractTagAttr(loadedXml, "Build", "ascendClassName"),
                      treeVersion: extractTagAttr(loadedXml, "Spec", "treeVersion") || "0_5",
                    },
                  });
                } else if (method === "save_xml") {
                  send({ id, result: { xml: loadedXml } });
                } else if (method === "export_code") {
                  send({ id, result: { code: loadedCode } });
                } else if (method === "get_notes") {
                  send({ id, result: { text: extractNotes(loadedXml) } });
                } else if (method === "get_stats") {
                  send({
                    id,
                    result: {
                      stats: {
                        CombinedDPS: 12_345,
                        TotalEHP: 45_678,
                        Life: 2_500,
                        Spirit: 200,
                        SpiritUnreserved: 50,
                      },
                    },
                  });
                } else if (method === "get_weapon_set_state") {
                  send({ id, result: { useSecondWeaponSet: false, skillWeaponSets: [] } });
                } else if (method === "list_skills") {
                  send({ id, result: { groups: [] } });
                } else if (method === "get_tree_state") {
                  const rawNodes = extractTagAttr(loadedXml, "Spec", "nodes");
                  const allocatedNodes = rawNodes
                    .split(",")
                    .map((s) => Number.parseInt(s.trim(), 10))
                    .filter((n) => Number.isFinite(n));
                  send({ id, result: { allocatedNodes } });
                } else if (method === "red_text_probe") {
                  send({ id, result: { items: [], customMods: [] } });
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
          stdin,
          stdout,
          stderr,
          pid: pidSeq++,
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
              telemetry.liveCount -= 1;
              emitter.emit("exit", 0, null);
            }
            return true;
          },
        });
        return child;
      },
    });
}

describe("DaemonManager bounded live named slots and transparent rehydration", () => {
  it("loads 17 intl + 2 CN builds into 19 named targets under POB2_MAX_LIVE_SLOTS=3 without worker exhaustion, exports without respawning, and rehydrates evicted CN slots", async () => {
    const rtDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-daemon-evict-"));
    const telemetry: Telemetry = {
      liveCount: 0,
      peakLive: 0,
      spawnCount: 0,
      spawnBySlot: new Map<string, number>(),
    };
    const manager = new DaemonManager({
      runtimeDir: rtDir,
      token: "test-token",
      warmMainWorker: true,
      env: { ...process.env, [POB2_ENV_KEYS.MAX_LIVE_SLOTS]: "3" },
      bridgeClientFactory: createStatefulMockFactory(rtDir, telemetry),
    });

    try {
      await manager.start();
      assert.equal(telemetry.liveCount, 1);

      const loadTargets: Array<readonly [string, string]> = [];
      for (let i = 1; i <= 17; i += 1) {
        const slug = `intl-${String(i).padStart(2, "0")}`;
        loadTargets.push([`m-${slug}`, makeIntlBuildXml(slug, 80 + i)]);
      }
      loadTargets.push(["m-cn-wegame", CN_WEGAME_0_5_XML], ["m-cn-wegame-0_5", CN_WEGAME_1_0_XML]);

      for (const [target, xml] of loadTargets) {
        const res = await manager.dispatch("load", {
          target,
          source: xml,
          sourceLabel: `${target}.xml`,
          offline: true,
        });
        assert.equal(res.ok, true, `expected load ok for ${target}`);
        assert.equal(res.loaded, true);
      }

      assert.equal(telemetry.peakLive, 3);
      assert.equal(telemetry.liveCount, 3);

      // Status must still show all 19 slots as loaded, with <= 3 alive workers.
      const status = await manager.dispatch("status", {});
      assert.equal(status.ok, true);
      const slotsObj = isRecord(status.slots) ? status.slots : {};
      let loadedCount = 0;
      let aliveCount = 0;
      for (const [target] of loadTargets) {
        const snap = slotsObj[target];
        assert.ok(isRecord(snap), `missing status snapshot for ${target}`);
        if (snap.hasLoadedBuild === true) {
          loadedCount += 1;
        }
        if (snap.alive === true) {
          aliveCount += 1;
        }
      }
      assert.equal(loadedCount, 19);
      assert.ok(aliveCount <= 3, `expected <= 3 alive slots in status, got ${aliveCount}`);

      // Exporting an evicted slot uses committedCode directly without spawning a Lua worker.
      const spawnsBeforeExport = telemetry.spawnCount;
      const exported = await manager.dispatch("export", {
        target: "m-intl-01",
        include_xml: true,
        format: "xml",
      });
      assert.equal(exported.ok, true);
      assert.equal(telemetry.spawnCount, spawnsBeforeExport);
      assert.ok(readOptionalString(exported, "xml")?.includes("Intl build intl-01"));

      // Force-evict m-cn-wegame by touching three other slots, then rehydrate m-cn-wegame via notes/export.
      await manager.dispatch("notes", { target: "m-intl-02" });
      await manager.dispatch("notes", { target: "m-intl-03" });
      await manager.dispatch("notes", { target: "m-intl-04" });
      assert.equal(telemetry.peakLive, 3);

      const cnNotes = await manager.dispatch("notes", { target: "m-cn-wegame" });
      assert.equal(cnNotes.ok, true);
      assert.ok(readOptionalString(cnNotes, "text")?.includes("+88 生命上限"));
      assert.equal(telemetry.peakLive, 3);

      // Apply tree weapon-set-clear on m-cn-wegame, evict it, then rehydrate and confirm cleared WS2 persists.
      const cleared = await manager.dispatch("tree_optimize", {
        target: "m-cn-wegame",
        mode: "weapon-set-clear",
        weaponSet: 2,
        apply: true,
      });
      assert.equal(cleared.ok, true);
      assert.equal(cleared.applied, true);

      await manager.dispatch("notes", { target: "m-intl-05" });
      await manager.dispatch("notes", { target: "m-intl-06" });
      await manager.dispatch("notes", { target: "m-intl-07" });
      assert.equal(telemetry.peakLive, 3);

      const cnExportAfterEvict = await manager.dispatch("export", {
        target: "m-cn-wegame",
        include_xml: true,
        format: "xml",
      });
      const cnXmlAfter = readOptionalString(cnExportAfterEvict, "xml") ?? "";
      assert.ok(cnXmlAfter.includes("忧伤 之轮"));
      assert.ok(!cnXmlAfter.includes('<WeaponSet2 nodes="2864"/>'));

      // Rehydrating m-cn-wegame into a live worker also loads the post-clear build (no WS2 node 2864).
      const bridgeRes = await manager.dispatch("bridge_rpc", {
        target: "m-cn-wegame",
        method: "save_xml",
        params: {},
      });
      const resultObj = isRecord(bridgeRes.result) ? bridgeRes.result : {};
      const liveXmlAfter = readOptionalString(resultObj, "xml") ?? "";
      assert.ok(liveXmlAfter.includes("+88 生命上限"));
      assert.ok(!liveXmlAfter.includes('<WeaponSet2 nodes="2864"/>'));
      assert.equal(telemetry.peakLive, 3);
    } finally {
      await manager.shutdownAll();
      fs.rmSync(rtDir, { recursive: true, force: true });
    }
  });
});
