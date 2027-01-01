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
  buildCompactIntakePayload,
  diagnoseBuild,
  evaluateResistancesCapOvercap,
} from "@pob4agents/analyzer";
import {
  type BridgeTransport,
  isRecord,
  isUnknownArray,
  ok,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { statSnapshotFromPobStats } from "@pob4agents/solvers";
import { formatLoadIntakeMarkdown } from "../src/cli/commands/builds/intake_format.js";
import { captureCli } from "./support/cli.js";

const CI_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="100" targetVersion="0_1" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1">
    <PlayerStat stat="Life" value="1"/>
    <PlayerStat stat="EnergyShield" value="16471"/>
    <PlayerStat stat="FireResist" value="75"/>
    <PlayerStat stat="FireOvercap" value="25"/>
    <PlayerStat stat="ColdResist" value="75"/>
    <PlayerStat stat="ColdOvercap" value="25"/>
    <PlayerStat stat="LightningResist" value="75"/>
    <PlayerStat stat="LightningOvercap" value="25"/>
    <PlayerStat stat="ChaosResist" value="4"/>
    <PlayerStat stat="ChaosResistMax" value="75"/>
    <PlayerStat stat="ChaosMaximumHitTaken" value="inf"/>
    <PlayerStat stat="Str" value="120"/>
    <PlayerStat stat="Dex" value="120"/>
    <PlayerStat stat="Int" value="200"/>
    <PlayerStat stat="ReqStr" value="100"/>
    <PlayerStat stat="ReqDex" value="100"/>
    <PlayerStat stat="ReqInt" value="180"/>
    <PlayerStat stat="Spirit" value="135"/>
    <PlayerStat stat="SpiritUnreserved" value="35"/>
  </Build>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="9" ascendClassId="2" nodes="11412"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Frostbolt" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><Item id="1">Rarity: RARE\nAstral Plate\nGrand Regalia\nSockets: S S\nImplicits: 0\n+500 to maximum Energy Shield\n</Item><ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

const NON_CI_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="Deadeye" mainSocketGroup="1">
    <PlayerStat stat="Life" value="2800"/>
    <PlayerStat stat="EnergyShield" value="0"/>
    <PlayerStat stat="FireResist" value="75"/>
    <PlayerStat stat="FireOvercap" value="25"/>
    <PlayerStat stat="ColdResist" value="75"/>
    <PlayerStat stat="ColdOvercap" value="25"/>
    <PlayerStat stat="LightningResist" value="75"/>
    <PlayerStat stat="LightningOvercap" value="25"/>
    <PlayerStat stat="ChaosResist" value="4"/>
    <PlayerStat stat="ChaosResistMax" value="75"/>
    <PlayerStat stat="Str" value="120"/>
    <PlayerStat stat="Dex" value="180"/>
    <PlayerStat stat="Int" value="100"/>
    <PlayerStat stat="ReqStr" value="100"/>
    <PlayerStat stat="ReqDex" value="150"/>
    <PlayerStat stat="ReqInt" value="80"/>
    <PlayerStat stat="Spirit" value="100"/>
    <PlayerStat stat="SpiritUnreserved" value="40"/>
  </Build>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="2" ascendClassId="1" nodes="50459"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><Item id="1">Rarity: RARE\nHunter Coat\nSmuggler Coat\nSockets: S S\nImplicits: 0\n+90 to maximum Life\n</Item><ItemSet id="1"><Slot name="Body Armour" itemId="1"/></ItemSet></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

function makeMockCiBridgeFactory(tmp: string, sampleCode: string): BridgeClientFactory {
  const spawner: BridgeChildSpawner = () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    const reply = (id: number, payload: Record<string, unknown>): void => {
      if (!killed) {
        stdout.write(`${JSON.stringify({ id, ...payload })}\n`);
      }
    };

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
            const m = parsed.method;
            if (m === "import_code" || m === "load_code") {
              reply(parsed.id, { ok: true, result: { ok: true } });
            } else if (m === "export_code") {
              reply(parsed.id, { ok: true, result: { code: sampleCode } });
            } else if (m === "save_xml") {
              reply(parsed.id, { ok: true, result: { xml: CI_BUILD_XML } });
            } else if (m === "get_build_info") {
              reply(parsed.id, {
                ok: true,
                result: {
                  className: "Mercenary",
                  ascendClassName: "Gemling Legionnaire",
                  level: 100,
                },
              });
            } else if (m === "get_stats") {
              reply(parsed.id, {
                ok: true,
                result: {
                  stats: {
                    Life: 1,
                    EnergyShield: 16471,
                    FireResist: 75,
                    FireResistMax: 75,
                    FireResistOverCap: 25,
                    ColdResist: 75,
                    ColdResistMax: 75,
                    ColdResistOverCap: 25,
                    LightningResist: 75,
                    LightningResistMax: 75,
                    LightningResistOverCap: 25,
                    ChaosResist: 4,
                    ChaosResistMax: 75,
                    Str: 120,
                    Dex: 120,
                    Int: 200,
                    ReqStr: 100,
                    ReqDex: 100,
                    ReqInt: 180,
                    Spirit: 135,
                    SpiritUnreserved: 35,
                    CombinedDPS: 100000,
                    TotalEHP: 500000,
                  },
                },
              });
            } else if (m === "list_items") {
              reply(parsed.id, {
                ok: true,
                result: {
                  items: [
                    {
                      id: 1,
                      name: "Astral Plate",
                      baseName: "Grand Regalia",
                      type: "Body Armour",
                      rarity: "RARE",
                      raw: "Rarity: RARE\nAstral Plate\nGrand Regalia\nSockets: S S\nImplicits: 0\n+500 to maximum Energy Shield\n",
                    },
                  ],
                  slots: [{ name: "Body Armour", selItemId: 1 }],
                },
              });
            } else if (m === "get_tree_state") {
              reply(parsed.id, { ok: true, result: { allocatedNodes: [11412], overrides: {} } });
            } else if (m === "tree_data") {
              reply(parsed.id, {
                ok: true,
                result: {
                  nodes: { "11412": { id: 11412, name: "Chaos Inoculation", isKeystone: true } },
                },
              });
            } else if (m === "get_weapon_set_state") {
              reply(parsed.id, { ok: true, result: { hashOverrides: {}, nodeModes: {} } });
            } else if (m === "snapshot_save") {
              reply(parsed.id, { ok: true, result: { id: "snap_1" } });
            } else if (m === "snapshot_restore" || m === "snapshot_drop") {
              reply(parsed.id, { ok: true, result: { ok: true } });
            } else if (m === "get_digest") {
              reply(parsed.id, { ok: true, result: { digest: "ci_digest_1" } });
            } else {
              reply(parsed.id, { ok: true, result: { ok: true } });
            }
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.28.1", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99994,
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
    return child;
  };

  return (slotName) =>
    new BridgeClient({
      slotName,
      engineDir: tmp,
      runtimeDir: tmp,
      spawnChild: spawner,
      launchSpecOverride: {
        exe: "mock",
        args: [],
        cwd: tmp,
        env: {},
        gameDir: tmp,
        dataRoot: tmp,
        bridgeLua: path.join(tmp, "bridge.lua"),
        runnerLua: path.join(tmp, "runner.lua"),
        backend: "custom-cmd",
      },
      skipVersionProbe: true,
    });
}

function makeCiDiagnoseTransport(): BridgeTransport {
  const callMethod = (method: string): Record<string, unknown> => {
    if (method === "get_build_info") {
      return {
        classId: 9,
        className: "Mercenary",
        ascendClassName: "Gemling Legionnaire",
        level: 100,
        treeVersion: "1_0",
      };
    }
    if (method === "get_stats") {
      return {
        stats: {
          CombinedDPS: 100000,
          TotalEHP: 765568,
          Life: 1,
          EnergyShield: 16471,
          Mana: 806,
          Spirit: 135,
          SpiritUnreserved: 35,
          FireResist: 75,
          FireResistMax: 75,
          FireResistOverCap: 23,
          ColdResist: 75,
          ColdResistMax: 75,
          ColdResistOverCap: 21,
          LightningResist: 75,
          LightningResistMax: 75,
          LightningResistOverCap: 25,
          ChaosResist: 4,
          ChaosResistMax: 75,
          ChaosMaximumHitTaken: Number.POSITIVE_INFINITY,
        },
      };
    }
    if (method === "deep_audit_probe") {
      return {
        esChaosCi: { isCI: true, chaosImmune: true },
        resists: {
          Fire: { final: 75, total: 98, cap: 75 },
          Cold: { final: 75, total: 96, cap: 75 },
          Lightning: { final: 75, total: 100, cap: 75 },
          Chaos: { final: 4, total: 4, cap: 75 },
        },
      };
    }
    if (method === "eval_honest_dehydration") {
      return { scenarios: {} };
    }
    if (method === "list_items") {
      return { items: [], slots: [] };
    }
    if (method === "list_skills") {
      return { mainSocketGroup: 1, groups: [] };
    }
    if (method === "export_code") {
      return { code: xmlToShareCode(CI_BUILD_XML) };
    }
    if (method === "save_xml") {
      return { xml: CI_BUILD_XML };
    }
    return { ok: true };
  };

  return {
    async start() {
      return ok(undefined);
    },
    async request(req) {
      return ok({ id: req.id, result: callMethod(req.method), durationMs: 1 });
    },
    async health() {
      return ok({ ready: true, backend: "luajit", engineVersion: "0.28.1" });
    },
    async close() {},
  };
}

describe("Chaos Inoculation (CI) handling in load --intake and fix-gaps", () => {
  it("reports Chaos 100% (CI) instead of raw 4/75 in intake payload/markdown and resistance audit", async () => {
    const resAudit = evaluateResistancesCapOvercap(
      {
        Fire: { final: 75, total: 98, cap: 75 },
        Cold: { final: 75, total: 96, cap: 75 },
        Lightning: { final: 75, total: 100, cap: 75 },
        Chaos: { final: 4, total: 4, cap: 75 },
      },
      {
        overcapTarget: 15,
        chaosFloor: 75,
        esChaosCi: { isCI: true, chaosImmune: true },
      },
    );
    assert.equal(resAudit.elements.Chaos.final, 100);
    assert.equal(resAudit.elements.Chaos.cap, 100);
    assert.equal(resAudit.elements.Chaos.status, "healthy");
    assert.equal(
      resAudit.issues.some((i) => i.code === "chaos_resistance_low"),
      false,
    );

    const diag = await diagnoseBuild(makeCiDiagnoseTransport(), { chaosFloor: 75 });
    assert.equal(diag.audit.resistances.elements.Chaos.final, 100);
    assert.equal(
      diag.audit.resistances.issues.some((i) => i.code === "chaos_resistance_low"),
      false,
    );

    const payload = buildCompactIntakePayload({
      loadResult: { target: "main", sourceKind: "pob2_xml", sourceLabel: "ci.xml" },
      diagnoseResult: diag,
      redTextGate: diag.redTextGate,
    });
    const panel = isRecord(payload.panel) ? payload.panel : {};
    const resists = isRecord(panel.resists) ? panel.resists : {};
    assert.equal(resists.Chaos, "100% (CI)");

    const md = formatLoadIntakeMarkdown(payload, "main");
    assert.ok(md.includes("Chaos 100% (CI)"), `expected 'Chaos 100% (CI)' in:\n${md}`);
    assert.equal(md.includes("Chaos 4/75"), false, `must not emit 'Chaos 4/75' in:\n${md}`);
  });

  it("treats CI builds as Chaos-immune in fix-gaps (offline XML, summary JSON, and live daemon) while still flagging non-CI Chaos deficits", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ci-fixgaps-"));
    const ciXmlPath = path.join(tmp, "ci.xml");
    const nonCiXmlPath = path.join(tmp, "non_ci.xml");
    const ciSummaryPath = path.join(tmp, "ci_summary.json");
    fs.writeFileSync(ciXmlPath, CI_BUILD_XML, "utf8");
    fs.writeFileSync(nonCiXmlPath, NON_CI_BUILD_XML, "utf8");
    fs.writeFileSync(
      ciSummaryPath,
      JSON.stringify({
        summary: {
          level: 100,
          life: 1,
          defence: {
            EnergyShield: 16471,
            FireResist: 75,
            FireOvercap: 25,
            ColdResist: 75,
            ColdOvercap: 25,
            LightningResist: 75,
            LightningOvercap: 25,
            ChaosResist: 4,
          },
        },
        audit: { esChaosCi: { isCI: true, chaosImmune: true } },
      }),
      "utf8",
    );

    const sampleCode = xmlToShareCode(CI_BUILD_XML);
    const daemon = await startDaemonServer({
      runtimeDir: tmp,
      engineDir: tmp,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
      bridgeClientFactory: makeMockCiBridgeFactory(tmp, sampleCode),
    });

    try {
      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: tmp,
        POB2_ENGINE_DIR: tmp,
        POB2_NO_CHANGELOG_NOTICE: "1",
      };

      // 1. Offline XML fix-gaps on CI build -> chaosImmune=true, chaosTarget=0, 0 Chaos rune assignments, HardFloorsMet=true!
      const ciXmlRes = await captureCli(["fix-gaps", "--build", ciXmlPath, "--json"], { env });
      assert.equal(ciXmlRes.code, 0, `${ciXmlRes.stdout}\n${ciXmlRes.stderr}`);
      const ciXmlJson: unknown = JSON.parse(ciXmlRes.stdout);
      assert.ok(isRecord(ciXmlJson));
      assert.equal(ciXmlJson.chaosImmune, true);
      assert.equal(ciXmlJson.chaosTarget, 0);
      assert.equal(ciXmlJson.allHardFloorsMet, true);
      const s2Xml = isRecord(ciXmlJson.stage2) ? ciXmlJson.stage2 : {};
      const s2XmlAsgn = isUnknownArray(s2Xml.assignments) ? s2Xml.assignments : [];
      assert.equal(s2XmlAsgn.length, 0, "CI build must not receive Chaos resist rune assignments");

      const ciXmlMd = await captureCli(["fix-gaps", "--build", ciXmlPath], { env });
      assert.equal(ciXmlMd.code, 0);
      assert.ok(ciXmlMd.stdout.includes("ChaosTarget=CI (immune)"), ciXmlMd.stdout);
      assert.ok(ciXmlMd.stdout.includes("Chaos 100% (CI)"), ciXmlMd.stdout);
      assert.equal(ciXmlMd.stdout.includes("ChaosTarget=75%"), false);

      // 2. Offline build-summary JSON on CI build -> chaosImmune=true, chaosTarget=0, allHardFloorsMet=true
      const ciSumRes = await captureCli(["fix-gaps", "--build-summary", ciSummaryPath, "--json"], {
        env,
      });
      assert.equal(ciSumRes.code, 0, `${ciSumRes.stdout}\n${ciSumRes.stderr}`);
      const ciSumJson: unknown = JSON.parse(ciSumRes.stdout);
      assert.ok(isRecord(ciSumJson));
      assert.equal(ciSumJson.chaosImmune, true);
      assert.equal(ciSumJson.chaosTarget, 0);
      assert.equal(ciSumJson.allHardFloorsMet, true);

      // 3. Live daemon fix-gaps on CI build (with Chaos Inoculation keystone + Life=1, ES=16471, raw ChaosResist=4)
      const loadRes = await captureCli(["load", sampleCode, "--json"], { runtimeDir: tmp, env });
      assert.equal(loadRes.code, 0, `${loadRes.stdout}\n${loadRes.stderr}`);
      const liveCiRes = await captureCli(["fix-gaps", "--json"], { runtimeDir: tmp, env });
      assert.equal(liveCiRes.code, 0, `${liveCiRes.stdout}\n${liveCiRes.stderr}`);
      const liveCiJson: unknown = JSON.parse(liveCiRes.stdout);
      assert.ok(isRecord(liveCiJson));
      assert.equal(liveCiJson.chaosImmune, true);
      assert.equal(liveCiJson.chaosTarget, 0);
      assert.equal(liveCiJson.allHardFloorsMet, true);
      const liveS5 = isRecord(liveCiJson.stage5) ? liveCiJson.stage5 : {};
      assert.equal(
        liveS5.needed,
        false,
        "CI build must not trigger Stage 5 gear purchase for Chaos",
      );

      const liveCiMd = await captureCli(["fix-gaps"], { runtimeDir: tmp, env });
      assert.equal(liveCiMd.code, 0);
      assert.ok(liveCiMd.stdout.includes("Chaos 100% (CI)"), liveCiMd.stdout);
      assert.ok(liveCiMd.stdout.includes("ChaosTarget=CI (immune)"), liveCiMd.stdout);
      assert.equal(liveCiMd.stdout.includes("ChaosTarget=75%"), false);

      // 4. Non-CI control build (Life=2800, ChaosResist=4) MUST still target ChaosTarget=75% and report deficit!
      const nonCiRes = await captureCli(["fix-gaps", "--build", nonCiXmlPath, "--json"], { env });
      assert.equal(nonCiRes.code, 0, `${nonCiRes.stdout}\n${nonCiRes.stderr}`);
      const nonCiJson: unknown = JSON.parse(nonCiRes.stdout);
      assert.ok(isRecord(nonCiJson));
      assert.notEqual(nonCiJson.chaosImmune, true);
      assert.equal(nonCiJson.chaosTarget, 75);
      assert.equal(nonCiJson.allHardFloorsMet, false);
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("never misclassifies Life=0 (uncomputed) or NaN/-Infinity ChaosMaximumHitTaken as Chaos Immune", async () => {
    // 1. statSnapshotFromPobStats: Life=0 + ES=5000 must NOT be Chaos Immune.
    const zeroLifeSnap = statSnapshotFromPobStats({
      Life: 0,
      EnergyShield: 5000,
      FireResist: 75,
      ColdResist: 75,
      LightningResist: 75,
      ChaosResist: 4,
    });
    assert.notEqual(zeroLifeSnap.chaosImmune, true);
    assert.equal(zeroLifeSnap.chaosTotal, 4);

    // 2. statSnapshotFromPobStats: NaN, -Infinity, and "-inf" ChaosMaximumHitTaken must NOT be Chaos Immune;
    //    only strict +Infinity / "inf" qualifies.
    for (const badHit of [Number.NaN, Number.NEGATIVE_INFINITY, "-inf", "-Infinity"] as const) {
      const snap = statSnapshotFromPobStats({
        Life: 2000,
        EnergyShield: 5000,
        ChaosResist: 4,
        ChaosMaximumHitTaken: badHit,
      });
      assert.notEqual(
        snap.chaosImmune,
        true,
        `ChaosMaximumHitTaken=${String(badHit)} must not trigger chaosImmune`,
      );
      assert.equal(snap.chaosTotal, 4);
    }
    const posInfSnap = statSnapshotFromPobStats({
      Life: 1,
      EnergyShield: 5000,
      ChaosResist: 4,
      ChaosMaximumHitTaken: Number.POSITIVE_INFINITY,
    });
    assert.equal(posInfSnap.chaosImmune, true);
    assert.equal(posInfSnap.chaosTotal, 100);

    // 3. Offline fix-gaps XML & build-summary with Life=0, ES=5000 must NOT suppress ChaosTarget=75%!
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ci-neg-"));
    try {
      const zeroLifeXml = path.join(tmp, "zero_life.xml");
      const zeroLifeSummary = path.join(tmp, "zero_life_summary.json");
      fs.writeFileSync(
        zeroLifeXml,
        NON_CI_BUILD_XML.replace(
          '<PlayerStat stat="Life" value="2800"/>',
          '<PlayerStat stat="Life" value="0"/>',
        ).replace(
          '<PlayerStat stat="EnergyShield" value="0"/>',
          '<PlayerStat stat="EnergyShield" value="5000"/>',
        ),
        "utf8",
      );
      fs.writeFileSync(
        zeroLifeSummary,
        JSON.stringify({
          summary: {
            level: 90,
            life: 0,
            defence: {
              EnergyShield: 5000,
              FireResist: 75,
              FireOvercap: 25,
              ColdResist: 75,
              ColdOvercap: 25,
              LightningResist: 75,
              LightningOvercap: 25,
              ChaosResist: 4,
            },
          },
        }),
        "utf8",
      );
      const env: NodeJS.ProcessEnv = { POB2_NO_CHANGELOG_NOTICE: "1" };

      const xmlRes = await captureCli(["fix-gaps", "--build", zeroLifeXml, "--json"], { env });
      assert.equal(xmlRes.code, 0, `${xmlRes.stdout}\n${xmlRes.stderr}`);
      const xmlJson: unknown = JSON.parse(xmlRes.stdout);
      assert.ok(isRecord(xmlJson));
      assert.notEqual(xmlJson.chaosImmune, true);
      assert.equal(xmlJson.chaosTarget, 75);

      const sumRes = await captureCli(["fix-gaps", "--build-summary", zeroLifeSummary, "--json"], {
        env,
      });
      assert.equal(sumRes.code, 0, `${sumRes.stdout}\n${sumRes.stderr}`);
      const sumJson: unknown = JSON.parse(sumRes.stdout);
      assert.ok(isRecord(sumJson));
      assert.notEqual(sumJson.chaosImmune, true);
      assert.equal(sumJson.chaosTarget, 75);

      // 4. load --intake payload with Life=0, ES=5000 (and no esChaosCi.isCI) must keep Chaos 4/75, NOT 100% (CI).
      const zeroLifeTransport: BridgeTransport = {
        async start() {
          return ok(undefined);
        },
        async request(req) {
          if (req.method === "get_build_info") {
            return ok({
              id: req.id,
              result: {
                classId: 7,
                className: "Sorceress",
                ascendClassName: "Stormweaver",
                level: 90,
                treeVersion: "1_0",
              },
              durationMs: 1,
            });
          }
          if (req.method === "get_stats") {
            return ok({
              id: req.id,
              result: {
                stats: {
                  CombinedDPS: 10000,
                  TotalEHP: 20000,
                  Life: 0,
                  EnergyShield: 5000,
                  FireResist: 75,
                  ColdResist: 75,
                  LightningResist: 75,
                  ChaosResist: 4,
                  ChaosResistMax: 75,
                },
              },
              durationMs: 1,
            });
          }
          if (req.method === "deep_audit_probe") {
            return ok({
              id: req.id,
              result: {
                esChaosCi: { isCI: false, chaosImmune: false },
                resists: {
                  Fire: { final: 75, total: 95, cap: 75 },
                  Cold: { final: 75, total: 95, cap: 75 },
                  Lightning: { final: 75, total: 95, cap: 75 },
                  Chaos: { final: 4, total: 4, cap: 75 },
                },
              },
              durationMs: 1,
            });
          }
          if (req.method === "eval_honest_dehydration") {
            return ok({ id: req.id, result: { scenarios: {} }, durationMs: 1 });
          }
          if (req.method === "list_items") {
            return ok({ id: req.id, result: { items: [], slots: [] }, durationMs: 1 });
          }
          if (req.method === "list_skills") {
            return ok({ id: req.id, result: { mainSocketGroup: 1, groups: [] }, durationMs: 1 });
          }
          return ok({ id: req.id, result: { ok: true }, durationMs: 1 });
        },
        async health() {
          return ok({ ready: true, backend: "luajit", engineVersion: "0.28.1" });
        },
        async close() {},
      };
      const diag = await diagnoseBuild(zeroLifeTransport);
      const payload = buildCompactIntakePayload({
        loadResult: { target: "main", sourceKind: "pob2_xml", sourceLabel: "zero.xml" },
        diagnoseResult: diag,
        redTextGate: diag.redTextGate,
      });
      const panel = isRecord(payload.panel) ? payload.panel : {};
      const resists = isRecord(panel.resists) ? panel.resists : {};
      assert.equal(resists.Chaos, "4/75");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
