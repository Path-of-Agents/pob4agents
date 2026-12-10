// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import { captureCli } from "./support/cli.js";

const OIL_BARRAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="97" className="Monk" ascendClassName="Martial Artist" mainSocketGroup="1" />
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="1001" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" /></Config>
</PathOfBuilding2>`;

function createSkillStatSetDaemonFactory(
  statSetIndex: 1 | 3,
  engineDir: string,
  runtimeDir: string,
): BridgeClientFactory {
  return (slotName) => {
    let xml = OIL_BARRAGE_XML;
    const spawner: BridgeChildSpawner = (): BridgeChildProcess => {
      const emitter = new EventEmitter();
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      let buf = "";
      const dec = new StringDecoder("utf8");
      stdin.on("data", (chunk: Buffer) => {
        buf += dec.write(chunk);
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line.length > 0) {
            const parsed: unknown = JSON.parse(line);
            if (isRecord(parsed)) {
              const id = parsed.id;
              const method = typeof parsed.method === "string" ? parsed.method : "";
              const params = isRecord(parsed.params) ? parsed.params : {};
              let result: Record<string, unknown> = { ok: true };
              if (method === "version") {
                result = { pobVersion: "0.23.1", caps: { game: "poe2", cowSnapshot: true } };
              } else if (method === "import_code") {
                xml = shareCodeToXml(typeof params.code === "string" ? params.code : "");
                result = { ok: true };
              } else if (method === "save_xml") {
                result = { xml };
              } else if (method === "get_build_info") {
                result = {
                  level: 97,
                  classId: 10,
                  className: "Monk",
                  ascendClassName: "Martial Artist",
                  treeVersion: "0_5",
                  points: { used: 112, usedMax: 122 },
                };
              } else if (method === "get_weapon_set_state") {
                result = { activeWeaponSet: 1, allocMode: 0, skillWeaponSets: [] };
              } else if (method === "get_tree_state") {
                result = { allocatedNodes: [1001], overrides: {} };
              } else if (method === "list_skills") {
                const label = statSetIndex === 3 ? "Empowered" : "Base";
                const availableStatSets = [
                  { index: 1, label: "Base" },
                  { index: 2, label: "Oil Ground" },
                  { index: 3, label: "Empowered" },
                ];
                result = {
                  mainSocketGroup: 1,
                  activeSkillSetId: 1,
                  skillSets: [{ id: 1, title: "Default" }],
                  useAltGemQualityStats: false,
                  groups: [
                    {
                      index: 1,
                      label: "Oil Barrage",
                      displayLabel: "Oil Barrage",
                      enabled: true,
                      mainActiveSkill: 1,
                      statSetIndex,
                      statSetLabel: label,
                      statSetCount: 3,
                      availableStatSets,
                      gems: [
                        {
                          index: 1,
                          name: "Oil Barrage",
                          nameSpec: "Oil Barrage",
                          skillId: "OilBarragePlayer",
                          level: 20,
                          quality: 20,
                          enabled: true,
                          support: false,
                          statSetIndex,
                          statSetLabel: label,
                          statSetCount: 3,
                          availableStatSets,
                        },
                        {
                          index: 2,
                          name: "Rakiata's Flow",
                          nameSpec: "Rakiata's Flow",
                          skillId: "SupportRakiatasFlowPlayer",
                          level: 20,
                          quality: 0,
                          enabled: true,
                          support: true,
                        },
                      ],
                    },
                    {
                      index: 2,
                      label: "Lightning Arrow",
                      displayLabel: "Lightning Arrow",
                      enabled: true,
                      mainActiveSkill: 1,
                      gems: [
                        {
                          index: 1,
                          name: "Lightning Arrow",
                          nameSpec: "Lightning Arrow",
                          skillId: "LightningArrowPlayer",
                          level: 20,
                          quality: 20,
                          enabled: true,
                          support: false,
                        },
                      ],
                    },
                  ],
                };
              }
              stdout.write(`${JSON.stringify({ id, result })}\n`);
            }
          }
          nl = buf.indexOf("\n");
        }
      });
      queueMicrotask(() => {
        stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
        stdout.write(
          `${JSON.stringify({ event: "hello", data: { pobVersion: "0.23.1", bridge: "2.0.0" } })}\n`,
        );
      });
      let killed = false;
      let exitCode: number | null = null;
      const proc: BridgeChildProcess = Object.assign(emitter, {
        pid: 42010 + statSetIndex,
        stdin,
        stdout,
        stderr,
        get exitCode() {
          return exitCode;
        },
        get killed() {
          return killed;
        },
        kill: () => {
          if (!killed) {
            killed = true;
            exitCode = 0;
            emitter.emit("exit", 0, null);
          }
          return true;
        },
      });
      return proc;
    };
    return new BridgeClient({
      engineDir,
      runtimeDir,
      slotName,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock",
        args: [],
        cwd: runtimeDir,
        env: {},
        gameDir: engineDir,
        dataRoot: engineDir,
        bridgeLua: path.join(runtimeDir, "bridge.lua"),
        runnerLua: path.join(runtimeDir, "runner.lua"),
        backend: "custom-cmd",
      },
      skipVersionProbe: true,
    });
  };
}

function createFakeSkillsEngineDir(baseDir: string): string {
  const engineDir = path.join(baseDir, "engine");
  fs.mkdirSync(path.join(engineDir, "PoE2", "Data", "Skills"), { recursive: true });
  fs.writeFileSync(
    path.join(engineDir, "PoE2", "Data", "Gems.lua"),
    `return {
      ["Metadata/Items/Gems/SkillGemOilBarrage"] = {
        name = "Oil Barrage",
        grantedEffectId = "OilBarragePlayer",
        gemType = "Attack",
        naturalMaxLevel = 20,
        tags = { grants_active_skill = true, strength = true },
      },
      ["Metadata/Items/Gems/SkillGemLightningArrow"] = {
        name = "Lightning Arrow",
        grantedEffectId = "LightningArrowPlayer",
        gemType = "Attack",
        naturalMaxLevel = 20,
        tags = { grants_active_skill = true, dexterity = true },
      },
    }`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(engineDir, "PoE2", "Data", "Skills", "act_test.lua"),
    `local skills = ...
    skills["OilBarragePlayer"] = {
      name = "Oil Barrage",
      qualityStats = {
        { "skill_base_oil_exposure_-_to_total_elemental_resistance", 0.25, { } },
      },
      altQualityStats = {
        { "charge_skip_consume_chance_%", 1, { } },
      },
    }
    skills["LightningArrowPlayer"] = {
      name = "Lightning Arrow",
      qualityStats = {
        { "base_lightning_damage_+%", 1, { } },
      },
      altQualityStats = {},
    }`,
    "utf8",
  );
  return engineDir;
}

describe("@pob4agents/pob2-cli — skills StatSet visibility and audit enemy resist formatting", () => {
  it("renders multi-statSet active label & available options on pob2 skills while keeping single-statSet clean", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-statset-"));
    try {
      const engineDir = createFakeSkillsEngineDir(tmpDir);

      for (const expectedIdx of [1, 3] as const) {
        const runtimeDir = path.join(tmpDir, `rt-${expectedIdx}`);
        fs.mkdirSync(runtimeDir, { recursive: true });
        const server = await startDaemonServer({
          runtimeDir,
          engineDir,
          bridgeClientFactory: createSkillStatSetDaemonFactory(expectedIdx, engineDir, runtimeDir),
          disableGlobalIdle: true,
          offline: true,
          announceStderr: () => {},
        });
        try {
          const env = {
            ...process.env,
            POB2_RUNTIME_DIR: runtimeDir,
            POB2_LANG: "en",
            POB2_OFFLINE: "1",
            POB2_NO_CHANGELOG_NOTICE: "1",
          };
          const loaded = await captureCli(["load", xmlToShareCode(OIL_BARRAGE_XML), "--json"], {
            runtimeDir,
            env,
          });
          assert.equal(loaded.code, 0, loaded.stderr);

          const mdRes = await captureCli(["skills"], { runtimeDir, env });
          assert.equal(mdRes.code, 0, mdRes.stderr);
          const expectedLabel = expectedIdx === 3 ? "Empowered" : "Base";
          assert.match(
            mdRes.stdout,
            new RegExp(`\\[StatSet #${expectedIdx}/3: ${expectedLabel}\\]`),
          );
          assert.match(
            mdRes.stdout,
            new RegExp(
              `\\[StatSet #${expectedIdx}/3: ${expectedLabel}; avail: #1 Base, #2 Oil Ground, #3 Empowered\\]`,
            ),
          );
          // Single-statSet skill line must stay concise with no StatSet noise.
          const laLines = mdRes.stdout.split("\n").filter((ln) => ln.includes("Lightning Arrow"));
          assert.ok(laLines.length >= 1);
          for (const ln of laLines) {
            assert.equal(ln.includes("StatSet"), false, `Unexpected StatSet noise: ${ln}`);
          }

          const jsonRes = await captureCli(["skills", "--json"], { runtimeDir, env });
          assert.equal(jsonRes.code, 0, jsonRes.stderr);
          const parsed: unknown = JSON.parse(jsonRes.stdout);
          assert.ok(isRecord(parsed));
          assert.ok(isUnknownArray(parsed.activeSkillDetails));
          const oilDet = parsed.activeSkillDetails.find(
            (d) => isRecord(d) && d.name === "Oil Barrage",
          );
          assert.ok(isRecord(oilDet));
          assert.equal(oilDet.statSetIndex, expectedIdx);
          assert.equal(oilDet.statSetLabel, expectedLabel);
          assert.equal(oilDet.statSetCount, 3);
          const laDet = parsed.activeSkillDetails.find(
            (d) => isRecord(d) && d.name === "Lightning Arrow",
          );
          assert.ok(isRecord(laDet));
          assert.equal(laDet.statSetIndex, undefined);
          assert.equal(laDet.statSetLabel, undefined);
          assert.equal(laDet.statSetCount, undefined);
        } finally {
          await server.stop();
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("formats enemy elemental resist / exposure / inversion summary and findings cleanly in audit Markdown", () => {
    const md = formatAuditMarkdown({
      resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
      enemyEleResists: {
        enemyIsBoss: "Pinnacle",
        exposureEffectOnSelf: 0.5,
        hitsInvertEleResChance: 1,
        hasInversion: true,
        elementalPenetration: 15,
        activeExposureSources: ["Oil Barrage"],
        activeCurseSources: [],
        elements: {
          Fire: {
            baseResist: 50,
            exposureMagnitude: 12,
            curseReduction: 0,
            preInversionResist: 38,
            penetration: 15,
            effectiveResist: -38,
          },
          Cold: {
            baseResist: 50,
            exposureMagnitude: 12,
            curseReduction: 0,
            preInversionResist: 38,
            penetration: 15,
            effectiveResist: -38,
          },
          Lightning: {
            baseResist: 50,
            exposureMagnitude: 12,
            curseReduction: 0,
            preInversionResist: 38,
            penetration: 15,
            effectiveResist: -38,
          },
        },
      },
      findings: [
        {
          category: "rakiata_exposure_anti_synergy",
          severity: "warning",
          message: "Exposure conflicts with Rakiata inversion.",
        },
        {
          category: "rakiata_wasted_penetration",
          severity: "warning",
          message: "15% Elemental Penetration wasted.",
        },
      ],
    });
    assert.match(
      md,
      /Enemy Ele Resists \(tier=Pinnacle, ExposureEffectOnSelf=×0\.5, Invert=100%, ElePen=15%, Exposure=Oil Barrage\)/,
    );
    assert.match(md, /All Ele 50% -12% Expo -> 38% pre -> -38% eff/);
    assert.match(md, /\[WARNING rakiata_exposure_anti_synergy\]/);
    assert.match(md, /\[WARNING rakiata_wasted_penetration\]/);

    // Single-element penetration (elementalPenetration === 0, Fire.penetration === 12) must surface FirePen=12%.
    const singlePenMd = formatAuditMarkdown({
      resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
      enemyEleResists: {
        enemyIsBoss: "Pinnacle",
        exposureEffectOnSelf: 0.5,
        hitsInvertEleResChance: 0,
        hasInversion: false,
        elementalPenetration: 0,
        activeExposureSources: [],
        activeCurseSources: [],
        elements: {
          Fire: {
            baseResist: 50,
            exposureMagnitude: 0,
            curseReduction: 0,
            preInversionResist: 50,
            penetration: 12,
            effectiveResist: 38,
          },
          Cold: {
            baseResist: 50,
            exposureMagnitude: 0,
            curseReduction: 0,
            preInversionResist: 50,
            penetration: 0,
            effectiveResist: 50,
          },
          Lightning: {
            baseResist: 50,
            exposureMagnitude: 0,
            curseReduction: 0,
            preInversionResist: 50,
            penetration: 0,
            effectiveResist: 50,
          },
        },
      },
      findings: [],
    });
    assert.match(
      singlePenMd,
      /Enemy Ele Resists \(tier=Pinnacle, ExposureEffectOnSelf=×0\.5, FirePen=12%\)/,
    );
    assert.doesNotMatch(singlePenMd, /ElePen=/);
  });
});
