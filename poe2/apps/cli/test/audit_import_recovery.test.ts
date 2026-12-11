// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { runDeepAudit } from "@pob4agents/analyzer";
import { AppError, isRecord, isUnknownArray, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { DaemonManager, resolveSlotRecoveryPath, runCli } from "@pob4agents/pob2-cli";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  assert.ok(isRecord(parsed), "Expected JSON object");
  return parsed;
}

const DEFAULT_MOCK_SPIRIT_BREAKDOWN: Readonly<Record<string, unknown>> = {
  game: "poe2",
  spiritTotal: 189,
  spiritReserved: 185,
  spiritDemanded: 185,
  spiritUnreserved: 4,
  entries: [
    {
      groupIndex: 2,
      label: "Herald of Ash",
      name: "Herald of Ash",
      skillId: "HeraldOfAshPlayer",
      reservedFlat: 30,
      totalGroupReservedFlat: 45,
      reservedPercent: 0,
      noReservation: false,
      fromItem: false,
      supports: [
        {
          name: "Cannibalism",
          skillId: "SupportCannibalismPlayer",
          baseFlat: 15,
          reservedFlat: 15,
        },
      ],
    },
    {
      groupIndex: 3,
      label: "Time of Need",
      name: "Time of Need",
      skillId: "TimeOfNeedPlayer",
      reservedFlat: 30,
      totalGroupReservedFlat: 30,
      reservedPercent: 0,
      noReservation: false,
      fromItem: false,
      supports: [],
    },
  ],
  breakdownReservations: [
    { skillName: "Herald of Ash", base: 45, total: 45 },
    { skillName: "Time of Need", base: 30, total: 30 },
  ],
};

function createMockFactory(
  runtimeDir: string,
  state: {
    readonly stats?: Readonly<Record<string, unknown>> | undefined;
    readonly groups?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined;
  } = {},
): BridgeClientFactory {
  return (slotName) => {
    const spawner: BridgeChildSpawner = () => {
      const emitter = new EventEmitter();
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const decoder = new StringDecoder("utf8");
      let buf = "";
      let killed = false;
      let exitCode: number | null = null;
      let lastCode = "";

      const handleRpc = (
        method: string,
        params: Readonly<Record<string, unknown>>,
      ): Record<string, unknown> => {
        switch (method) {
          case "version":
            return { pobVersion: "0.23.1", bridge: "2.0.0", caps: { deepAuditProbe: false } };
          case "import_code":
            if (typeof params.code === "string") {
              lastCode = params.code;
            }
            return { ok: true };
          case "export_code":
            return { code: lastCode };
          case "get_build_info":
            return {
              level: 95,
              classId: 6,
              className: "Warrior",
              ascendClassName: "Smith of Kitava",
              treeVersion: "0_5",
            };
          case "get_build_header":
            return { buildName: "FoxTestBuild" };
          case "get_sidebar":
            return { warnings: [] };
          case "get_notes":
            return { text: "" };
          case "get_weapon_set_state":
            return { useSecondWeaponSet: false, skillWeaponSets: [] };
          case "get_engine_diagnostics":
            return { engineDir: "" };
          case "get_stats":
            return {
              stats: state.stats ?? {
                CombinedDPS: 120000,
                TotalEHP: 45000,
                Life: 3800,
                Mana: 0,
                EnergyShield: 0,
                Spirit: 189,
                SpiritUnreserved: 4,
                SpiritReserved: 185,
              },
            };
          case "list_skills":
            return {
              mainSocketGroup: 1,
              groups: state.groups ?? [
                {
                  index: 1,
                  label: "Rolling Slam",
                  enabled: true,
                  gems: [{ name: "Rolling Slam", isSupport: false, enabled: true }],
                },
                {
                  index: 2,
                  label: "Herald of Ash",
                  enabled: true,
                  gems: [
                    { name: "Herald of Ash", isSupport: false, enabled: true },
                    { name: "Cannibalism", isSupport: true, enabled: true },
                  ],
                },
                {
                  index: 3,
                  label: "Time of Need",
                  enabled: true,
                  gems: [{ name: "Time of Need", isSupport: false, enabled: true }],
                },
              ],
            };
          case "get_spirit_breakdown":
            return { ...DEFAULT_MOCK_SPIRIT_BREAKDOWN };
          case "list_items":
            return { slots: [], items: [] };
          case "save_xml":
            return {
              xml: '<PathOfBuilding2><Build level="95" className="Warrior" ascendClassName="Smith of Kitava"/></PathOfBuilding2>',
            };
          default:
            return {};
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
              const p = isRecord(parsed.params) ? parsed.params : {};
              const result = handleRpc(parsed.method, p);
              stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
            }
          }
          idx = buf.indexOf("\n");
        }
      });

      queueMicrotask(() => {
        stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
        stdout.write(
          `${JSON.stringify({
            event: "hello",
            data: {
              pobVersion: "0.23.1",
              bridge: "2.0.0",
              capabilities: { deepAuditProbe: false },
            },
          })}\n`,
        );
      });

      const child: BridgeChildProcess = Object.assign(emitter, {
        stdin,
        stdout,
        stderr,
        pid: 88992,
        get killed() {
          return killed;
        },
        get exitCode() {
          return exitCode;
        },
        kill: () => {
          killed = true;
          exitCode = 0;
          emitter.emit("exit", 0, null);
          return true;
        },
      });
      return child;
    };

    return new BridgeClient({
      slotName,
      engineDir: runtimeDir,
      runtimeDir,
      spawnChild: spawner,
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
  };
}

async function captureCli(
  argv: readonly string[],
  runtimeDir: string,
  cwd: string,
): Promise<{ readonly rc: number; readonly stdout: string; readonly stderr: string }> {
  let stdout = "";
  let stderr = "";
  const rc = await runCli(
    argv,
    {
      stdout: (t) => {
        stdout += t;
      },
      stderr: (t) => {
        stderr += t;
      },
    },
    { cwd, runtimeDir },
  );
  return { rc, stdout, stderr };
}

describe("CLI & Daemon 7-Fix Integration (P1-1, P1-3, P2-4, P2-5, P2-7)", () => {
  it("P1-1: deep_audit routes Fox Idol into unsupportedMods coreSuspects + red_text_summary while preserving other-slot inactive_bonded_runes", async () => {
    const worker = {
      slotName: "main",
      lastGoodCode: null,
      hasLoadedBuild: true,
      pobVersion: "0.23.1",
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 1,
      getCaps: () => ({ deepAuditProbe: true }),
      async call(method: string) {
        if (method === "deep_audit_probe") {
          return {
            pob2Version: "0.23.1",
            treeVersion: "0_5",
            conversion: { table: {}, deadMods: [] },
            tabulateAttribution: [],
            armour: { armour: 0, physicalLadder: [] },
            deflection: { isIllusionRisk: false },
            block: { overcap: 0 },
            esChaosCi: { isCI: false, chaosDoubleEsDamage: false },
            pinnacleBuildup: {},
            spirit: { total: 100, unreserved: 40, overloaded: false },
            charmBloat: { conditionUsingCharm: false, hasForUtopia: false },
            resists: {
              Fire: { final: 75, total: 95, cap: 75 },
              Cold: { final: 75, total: 95, cap: 75 },
              Lightning: { final: 75, total: 95, cap: 75 },
              Chaos: { final: 0, total: 0, cap: 75 },
            },
            weaponSetSwapAudit: { checked: false },
            bondedRunes: {
              ascendClassName: "Smith of Kitava",
              isShaman: false,
              canUseBonded: false,
              affectedItemCount: 1,
              affectedItems: [
                {
                  slot: "Weapon 1",
                  itemId: 2,
                  itemName: "Hoghunt",
                  runes: ["Idol of Thruldana"],
                  bondedLines: ["Bonded: Gain 13% of Physical Damage as extra Chaos Damage"],
                },
              ],
            },
          };
        }
        if (method === "red_text_probe") {
          return {
            game: "poe2",
            activeWeaponSet: 1,
            items: [
              {
                slot: "Body Armour",
                itemId: 1,
                itemName: "Expert Plate",
                rarity: "RARE",
                isJewel: false,
                isFlaskOrCharm: false,
                weaponSet: null,
                inWeaponSetActive: true,
                line: "Idols socketed in this item gain the benefits of their Bonded modifiers",
                extraFragment:
                  "Idols socketed in this item gain the benefits of their Bonded modifiers",
                parseFailure: "extra",
              },
            ],
            passives: [],
            customMods: [],
            unsimulatedSkills: [],
            foxIdolUnsimulated: [
              {
                slot: "Body Armour",
                itemId: 1,
                itemName: "Expert Plate",
                rarity: "RARE",
                idolRunes: ["Fox Idol", "Panther Idol"],
                bondedLines: [
                  "Bonded: +5% to Quality of all Skills",
                  "Bonded: +8% to Chaos Resistance",
                ],
                enablerDetected: true,
              },
            ],
          };
        }
        if (method === "eval_honest_dehydration") {
          return { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0 };
        }
        if (method === "list_items") return { slots: [], items: [] };
        if (method === "list_skills") return { groups: [] };
        if (method === "list_config") return { sections: [], vars: {}, inputs: {} };
        if (method === "get_stats") return { stats: {} };
        return {};
      },
      async callBatch() {
        return [];
      },
    };

    const audit = await runDeepAudit(worker);
    assert.equal(audit.redTextGate.required, true);
    assert.equal(audit.unsupportedMods.coreSuspects.length, 1);
    assert.ok(audit.unsupportedMods.coreSuspects[0]?.line.includes("Fox Idol"));
    assert.equal(audit.unsupportedMods.filteredByRule.duplicate, 1);
    const summaryFinding = audit.findings.find((f) => f.category === "red_text_summary");
    assert.ok(summaryFinding !== undefined);
    assert.equal(summaryFinding.code, "POE2-UNSIMULATED-R06");
    const inactiveFinding = audit.findings.find((f) => f.category === "inactive_bonded_runes");
    assert.ok(inactiveFinding !== undefined);
    assert.ok(inactiveFinding.message.includes("Weapon 1"));
    assert.ok(!inactiveFinding.message.includes("Body Armour"));
  });

  it("P1-3: pob2 import --format summary omits xml/code, populates summary+stats, and stays < 4 KB", async () => {
    const tmp = makeTempDir("pob2-import-sum-");
    const xmlPath = path.join(tmp, "sample.xml");
    const xml = `<PathOfBuilding2>
      <Build level="93" className="Warrior" ascendClassName="Smith of Kitava" mainSocketGroup="1">
        <PlayerStat stat="CombinedDPS" value="99123.4"/>
        <PlayerStat stat="Life" value="3510"/>
        <PlayerStat stat="Spirit" value="189"/>
      </Build>
      <Tree activeSpec="1"><Spec treeVersion="0_5" classId="6" nodes="10,20,30"/></Tree>
      <Skills activeSkillSet="1"><SkillSet id="1">
        <Skill enabled="true"><Gem enabled="true" nameSpec="Boneshatter"/></Skill>
      </SkillSet></Skills>
      <Items activeItemSet="1">
        <Item id="1">Rarity: UNIQUE\nHoghunt\nRunemastered Felled Greatclub</Item>
        <ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet>
      </Items>
    </PathOfBuilding2>`;
    fs.writeFileSync(xmlPath, xml, "utf8");

    try {
      const sumRun = await captureCli(
        ["import", xmlPath, "--format", "summary", "--json"],
        tmp,
        tmp,
      );
      assert.equal(sumRun.rc, 0);
      assert.ok(Buffer.byteLength(sumRun.stdout, "utf8") < 4096);
      const rec = parseJsonRecord(sumRun.stdout);
      assert.equal("xml" in rec, false);
      assert.equal("code" in rec, false);
      assert.equal(rec.statsSource, "xml_player_stat");
      assert.ok(isRecord(rec.summary));
      assert.equal(rec.summary.ascendClassNameZh, "奇塔弗匠师");
      assert.equal(rec.summary.mainSkillLabel, "Boneshatter");
      assert.ok(isRecord(rec.stats));
      assert.equal(rec.stats.CombinedDPS, 99123.4);

      const xmlRun = await captureCli(["import", xmlPath, "--format", "xml", "--json"], tmp, tmp);
      assert.equal(xmlRun.rc, 0);
      assert.ok(xmlRun.stdout.includes("<PathOfBuilding2>"));

      const codeRun = await captureCli(["import", xmlPath, "--format", "code", "--json"], tmp, tmp);
      assert.equal(codeRun.rc, 0);
      const codeDoc = parseJsonRecord(codeRun.stdout);
      assert.ok(typeof codeDoc.code === "string" && codeDoc.code.length > 20);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("P2-4: crash-recovery journal rehydrates slot after unclean exit and clears cleanly on shutdownAll", async () => {
    const tmp = makeTempDir("pob2-recovery-");
    const sampleXml =
      '<PathOfBuilding2><Build level="91" className="Warrior" ascendClassName="Smith of Kitava"/></PathOfBuilding2>';
    const sampleCode = xmlToShareCode(sampleXml);

    try {
      const dm1 = new DaemonManager({
        runtimeDir: tmp,
        token: "tok1",
        bridgeClientFactory: createMockFactory(tmp),
      });
      await dm1.dispatch("load", { target: "foxslot", code: sampleCode, sourceLabel: "test.xml" });
      assert.equal(fs.existsSync(resolveSlotRecoveryPath(tmp)), true);

      // Simulate forced kill: construct fresh DaemonManager WITHOUT calling dm1.shutdownAll()
      const dm2 = new DaemonManager({
        runtimeDir: tmp,
        token: "tok2",
        bridgeClientFactory: createMockFactory(tmp),
      });
      const sumRes = await dm2.dispatch("summary", { target: "foxslot" });
      assert.equal(sumRes.ok, true);
      assert.equal(sumRes.rev, 1);

      // Clean shutdown removes slots_recovery.json
      await dm2.shutdownAll();
      assert.equal(fs.existsSync(resolveSlotRecoveryPath(tmp)), false);

      // Fresh DaemonManager after clean stop reports POE2-NO-BUILD
      const dm3 = new DaemonManager({
        runtimeDir: tmp,
        token: "tok3",
        bridgeClientFactory: createMockFactory(tmp),
      });
      await assert.rejects(
        () => dm3.dispatch("summary", { target: "foxslot" }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-NO-BUILD",
      );
      await dm3.shutdownAll();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("P2-5: live spirit filters Blood Magic/Archmage, populates currentReservations, respects unreserved budget, and handles deficit mode", async () => {
    const tmp = makeTempDir("pob2-spirit-");
    const sampleXml =
      '<PathOfBuilding2><Build level="95" className="Warrior" ascendClassName="Smith of Kitava"/></PathOfBuilding2>';
    const sampleCode = xmlToShareCode(sampleXml);

    try {
      const dm1 = new DaemonManager({
        runtimeDir: tmp,
        token: "tok1",
        bridgeClientFactory: createMockFactory(tmp, {
          stats: {
            CombinedDPS: 150000,
            TotalEHP: 50000,
            Life: 4200,
            Mana: 0,
            EnergyShield: 0,
            Spirit: 189,
            SpiritReserved: 185,
            SpiritUnreserved: 4,
          },
        }),
      });
      await dm1.dispatch("load", { target: "bm", code: sampleCode });
      const spRes = await dm1.dispatch("spirit", { target: "bm" });
      assert.equal(spRes.mode, "pack");
      assert.equal(spRes.hasBloodMagic, true);
      assert.equal(spRes.targetSpirit, 4);
      const selected = isUnknownArray(spRes.selected) ? spRes.selected : [];
      assert.ok(
        !selected.some((s) => isRecord(s) && String(s.optionId ?? "").includes("archmage")),
      );
      const totalSelectedSpirit = selected.reduce<number>(
        (acc, s) => acc + (isRecord(s) && typeof s.spiritDelta === "number" ? s.spiritDelta : 0),
        0,
      );
      assert.ok(totalSelectedSpirit <= 4);
      const curRes = isUnknownArray(spRes.currentReservations) ? spRes.currentReservations : [];
      assert.ok(curRes.length >= 2);
      const excluded = isUnknownArray(spRes.excludedIncompatible) ? spRes.excludedIncompatible : [];
      assert.ok(excluded.some((e) => isRecord(e) && e.optionId === "buff_archmage"));
      await dm1.shutdownAll();

      const dm2 = new DaemonManager({
        runtimeDir: tmp,
        token: "tok2",
        bridgeClientFactory: createMockFactory(tmp, {
          stats: {
            CombinedDPS: 150000,
            TotalEHP: 50000,
            Life: 4200,
            Mana: 0,
            EnergyShield: 0,
            Spirit: 100,
            SpiritReserved: 130,
            SpiritUnreserved: -30,
          },
        }),
      });
      await dm2.dispatch("load", { target: "def", code: sampleCode });
      const defRes = await dm2.dispatch("spirit", { target: "def" });
      assert.equal(defRes.mode, "deficit");
      assert.equal(defRes.targetSpirit, 30);
      assert.ok(isUnknownArray(defRes.selected) && defRes.selected.length >= 1);
      await dm2.shutdownAll();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("P2-7: data translate returns Smith of Kitava -> 奇塔弗匠师 with count >= 1 and 0 missingTranslations", async () => {
    const tmp = makeTempDir("pob2-data-tr-");
    try {
      const run = await captureCli(
        ["data", "translate", "Smith of Kitava", "--realm", "cn", "--json"],
        tmp,
        tmp,
      );
      assert.equal(run.rc, 0);
      const doc = parseJsonRecord(run.stdout);
      assert.ok(typeof doc.count === "number" && doc.count >= 1);
      assert.deepEqual(doc.missingTranslations, []);
      assert.ok(isUnknownArray(doc.items));
      const first = doc.items[0];
      assert.ok(isRecord(first));
      assert.equal(first.kind, "ascendancy");
      assert.equal(first.cn, "奇塔弗匠师");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("recognizes PoE2 1.0 Build Planner .build files and inline JSON in pob2 import and pob2 load", async () => {
    const tmp = makeTempDir("pob2-build-planner-cli-");
    try {
      const plannerJson = JSON.stringify({
        name: "My 1.0 Warrior",
        passives: ["strength89", "AscendancyWarrior1Small3"],
        skills: [],
        inventory_slots: {},
      });
      const buildFilePath = path.join(tmp, "warrior.build");
      fs.writeFileSync(buildFilePath, plannerJson, "utf8");

      for (const argv of [
        ["import", buildFilePath, "--offline", "--json"],
        ["import", "--file", buildFilePath, "--offline", "--json"],
        ["import", plannerJson, "--offline", "--json"],
        ["load", buildFilePath, "--offline", "--json"],
        ["load", plannerJson, "--offline", "--json"],
      ]) {
        const run = await captureCli(argv, tmp, tmp);
        assert.equal(run.rc, 1, `expected exit 1 for ${argv.slice(0, 2).join(" ")}`);
        const doc = parseJsonRecord(run.stdout);
        assert.equal(doc.ok, false);
        assert.equal(doc.code, "POE2-IMPORT-ERROR");
        assert.ok(isRecord(doc.details));
        assert.equal(doc.details.format, "poe2_build_planner_json");
        assert.ok(String(doc.error ?? "").includes("Build Planner"));
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
