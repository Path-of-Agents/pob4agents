// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, isUnknownArray } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { captureCli } from "./support/cli.js";

const SAMPLE_SPIRIT_BREAKDOWN: Readonly<Record<string, unknown>> = {
  game: "poe2",
  spiritTotal: 150,
  spiritReserved: 150,
  spiritDemanded: 245,
  spiritUnreserved: -95,
  ws2Populated: true,
  entries: [
    {
      groupIndex: 3,
      label: "Eternal Rage",
      name: "Eternal Rage",
      skillId: "EternalRagePlayer",
      reservedFlat: 100,
      totalGroupReservedFlat: 100,
      reservedPercent: 0,
      noReservation: false,
      fromItem: false,
      supports: [],
    },
    {
      groupIndex: 7,
      label: "Berserk",
      name: "Berserk",
      skillId: "BerserkPlayer",
      reservedFlat: 30,
      totalGroupReservedFlat: 55,
      reservedPercent: 0,
      noReservation: false,
      fromItem: false,
      supports: [
        { name: "Precision I", skillId: "SupportPrecisionPlayer", baseFlat: 10, reservedFlat: 10 },
        { name: "Herbalism I", skillId: "SupportHerbalismPlayer", baseFlat: 15, reservedFlat: 15 },
      ],
    },
    {
      groupIndex: 11,
      label: "Mirage Archer",
      name: "Mirage Archer",
      skillId: "MirageArcherPlayer",
      reservedFlat: 60,
      totalGroupReservedFlat: 60,
      reservedPercent: 0,
      noReservation: false,
      fromItem: false,
      supports: [],
    },
    {
      groupIndex: 12,
      label: "Herald of Ash",
      name: "Herald of Ash",
      skillId: "HeraldOfAshPlayer",
      reservedFlat: 30,
      totalGroupReservedFlat: 30,
      reservedPercent: 0,
      noReservation: false,
      fromItem: false,
      supports: [],
    },
    {
      groupIndex: 14,
      label: "Eternal Rage",
      name: "Eternal Rage",
      skillId: "EternalRagePlayer",
      reservedFlat: 0,
      totalGroupReservedFlat: 0,
      reservedPercent: 0,
      noReservation: true,
      fromItem: true,
      sourceSlot: "Amulet",
      sourceItemName: "Absent Amulet",
      supports: [],
    },
  ],
  breakdownReservations: [
    { skillName: "Eternal Rage", base: 100, total: 100 },
    { skillName: "Berserk", base: 55, total: 55 },
    { skillName: "Mirage Archer", base: 60, total: 60 },
    { skillName: "Herald of Ash", base: 30, total: 30 },
  ],
};

type MockBreakdownMode =
  | "normal"
  | "empty"
  | "fail"
  | "fail_positive"
  | "tree_only"
  | "wegame_missing_quests"
  | "wegame_compensated_quests"
  | "wegame_config_error"
  | "wegame_no_level"
  | "unaccounted_gap"
  | "percent_ceil_minus_one";

function buildMockSpiritBreakdown(breakdownMode: MockBreakdownMode): Record<string, unknown> {
  if (breakdownMode === "empty") {
    return {
      game: "poe2",
      spiritTotal: 150,
      spiritReserved: 150,
      spiritDemanded: 245,
      spiritUnreserved: -95,
      entries: [],
      breakdownReservations: [],
    };
  }
  if (breakdownMode === "tree_only") {
    return { ...SAMPLE_SPIRIT_BREAKDOWN, ws2Populated: false, ws2TreeConfigured: true };
  }
  if (breakdownMode === "unaccounted_gap") {
    return {
      game: "poe2",
      spiritTotal: 200,
      spiritReserved: 146,
      spiritDemanded: 146,
      spiritUnreserved: 54,
      ws2Populated: false,
      entries: [
        {
          groupIndex: 1,
          label: "Withering Presence",
          name: "Withering Presence",
          skillId: "WitheringPresencePlayer",
          reservedFlat: 30,
          totalGroupReservedFlat: 30,
          reservedPercent: 0,
          noReservation: false,
          fromItem: false,
          supports: [],
        },
        {
          groupIndex: 2,
          label: "Wind Dancer",
          name: "Wind Dancer",
          skillId: "WindDancerPlayer",
          reservedFlat: 30,
          totalGroupReservedFlat: 30,
          reservedPercent: 0,
          noReservation: false,
          fromItem: false,
          supports: [],
        },
        {
          groupIndex: 3,
          label: "Arctic Armour",
          name: "Arctic Armour",
          skillId: "ArcticArmourPlayer",
          reservedFlat: 30,
          totalGroupReservedFlat: 30,
          reservedPercent: 0,
          noReservation: false,
          fromItem: false,
          supports: [],
        },
        {
          groupIndex: 4,
          label: "Herald of Ash",
          name: "Herald of Ash",
          skillId: "HeraldOfAshPlayer",
          reservedFlat: 30,
          totalGroupReservedFlat: 30,
          reservedPercent: 0,
          noReservation: false,
          fromItem: false,
          supports: [],
        },
      ],
      breakdownReservations: [],
    };
  }
  if (breakdownMode === "percent_ceil_minus_one") {
    return {
      game: "poe2",
      spiritTotal: 101,
      spiritReserved: 51,
      spiritDemanded: 51,
      spiritUnreserved: 50,
      ws2Populated: false,
      entries: [
        {
          groupIndex: 1,
          label: "Companion A",
          name: "Companion A",
          skillId: "CompanionA",
          reservedFlat: 26,
          totalGroupReservedFlat: 26,
          reservedPercent: 25,
          noReservation: false,
          fromItem: false,
          supports: [],
        },
        {
          groupIndex: 2,
          label: "Companion B",
          name: "Companion B",
          skillId: "CompanionB",
          reservedFlat: 26,
          totalGroupReservedFlat: 26,
          reservedPercent: 25,
          noReservation: false,
          fromItem: false,
          supports: [],
        },
      ],
      breakdownReservations: [],
    };
  }
  return { ...SAMPLE_SPIRIT_BREAKDOWN };
}

function respondMockRpc(
  method: string,
  params: Readonly<Record<string, unknown>>,
  getLastCode: () => string,
  setLastCode: (code: string) => void,
  breakdownMode: MockBreakdownMode = "normal",
): Record<string, unknown> {
  switch (method) {
    case "version":
      return { pobVersion: "0.23.1", bridge: "2.0.0", caps: { deepAuditProbe: false } };
    case "import_code":
      if (typeof params.code === "string") {
        setLastCode(params.code);
      }
      return { ok: true };
    case "export_code":
      return { code: getLastCode() };
    case "get_build_info":
      return {
        ...(breakdownMode === "wegame_no_level" ? {} : { level: 96 }),
        classId: 8,
        className: "Huntress",
        ascendClassName: "Amazon",
        treeVersion: "0_5",
      };
    case "get_build_header":
      return { buildName: "AbsentAmuletBuild" };
    case "get_sidebar":
      return { warnings: [] };
    case "get_notes":
      return {
        text:
          breakdownMode === "wegame_missing_quests" ||
          breakdownMode === "wegame_compensated_quests" ||
          breakdownMode === "wegame_config_error" ||
          breakdownMode === "wegame_no_level"
            ? "WeGame PoE2 CN Import\n[import] ..."
            : "",
      };
    case "list_config":
      if (breakdownMode === "wegame_missing_quests" || breakdownMode === "wegame_no_level") {
        return {
          inputs: {
            "questAct 1FreythornKing In The Mists": false,
            "questAct 3Azak BogIgnagduk": false,
            "questInterlude 3Kriar VillageLythara": false,
          },
          customMods: "",
        };
      }
      if (breakdownMode === "wegame_compensated_quests") {
        return {
          inputs: {
            "questAct 1FreythornKing In The Mists": false,
            "questAct 3Azak BogIgnagduk": false,
            "questInterlude 3Kriar VillageLythara": false,
            customMods: "+100 to Spirit",
          },
          customMods: "+100 to Spirit",
        };
      }
      return {};
    case "get_weapon_set_state":
      return { useSecondWeaponSet: false, skillWeaponSets: [] };
    case "get_engine_diagnostics":
      return { engineDir: "" };
    case "get_stats":
      return {
        stats: {
          CombinedDPS: 41440,
          TotalEHP: 53353,
          Life: 2400,
          Mana: 720,
          EnergyShield: 0,
          Spirit:
            breakdownMode === "unaccounted_gap"
              ? 200
              : breakdownMode === "percent_ceil_minus_one"
                ? 101
                : 150,
          SpiritReserved:
            breakdownMode === "fail_positive"
              ? 60
              : breakdownMode === "unaccounted_gap"
                ? 146
                : breakdownMode === "percent_ceil_minus_one"
                  ? 51
                  : 150,
          SpiritUnreserved:
            breakdownMode === "fail_positive"
              ? 90
              : breakdownMode === "unaccounted_gap"
                ? 54
                : breakdownMode === "percent_ceil_minus_one"
                  ? 50
                  : -95,
        },
      };
    case "list_skills":
      return {
        mainSocketGroup: 1,
        groups: [
          {
            index: 1,
            label: "Explosive Grenade",
            enabled: true,
            gems: [{ name: "Explosive Grenade", isSupport: false, enabled: true }],
          },
        ],
      };
    case "get_spirit_breakdown":
      return buildMockSpiritBreakdown(breakdownMode);
    case "list_items":
      return { slots: [], items: [] };
    case "save_xml":
      return {
        xml: '<PathOfBuilding2><Build level="96" className="Huntress" ascendClassName="Amazon"/></PathOfBuilding2>',
      };
    default:
      return {};
  }
}

function createSpiritBreakdownMockFactory(
  runtimeDir: string,
  breakdownMode: MockBreakdownMode = "normal",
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
              if (
                (parsed.method === "get_spirit_breakdown" &&
                  (breakdownMode === "fail" || breakdownMode === "fail_positive")) ||
                (parsed.method === "list_config" && breakdownMode === "wegame_config_error")
              ) {
                stdout.write(
                  `${JSON.stringify({
                    id: parsed.id,
                    error: { code: "lua_error", message: "probe unavailable" },
                  })}\n`,
                );
              } else {
                const result = respondMockRpc(
                  parsed.method,
                  p,
                  () => lastCode,
                  (c) => {
                    lastCode = c;
                  },
                  breakdownMode,
                );
                stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
              }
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
        pid: 42001,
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

describe("live spirit CLI formatting with engine SpiritReserved breakdown", () => {
  it("reports exact 245 Spirit breakdown, 0 Spirit item-granted Amulet skill, and duplicate manual group recovery in JSON and Markdown", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-bd-"));
    const xmlPath = path.join(tmp, "amz01.xml");
    fs.writeFileSync(
      xmlPath,
      '<PathOfBuilding2><Build level="96" className="Huntress" ascendClassName="Amazon"/></PathOfBuilding2>',
      "utf8",
    );
    const env: NodeJS.ProcessEnv = { POB2_RUNTIME_DIR: tmp, POB2_NO_CHANGELOG_NOTICE: "1" };
    const running = await startDaemonServer({
      runtimeDir: tmp,
      disableGlobalIdle: true,
      offline: true,
      env,
      bridgeClientFactory: createSpiritBreakdownMockFactory(tmp),
    });

    try {
      const loadRun = await captureCli(["load", xmlPath, "--target", "amz01", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(loadRun.code, 0, loadRun.stdout);

      let requests = 0;
      running.httpServer.on("request", () => {
        requests += 1;
      });
      const rejected = await captureCli(["spirit", "--target", "amz01", "--apply"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(rejected.code, 1, rejected.stdout);
      assert.match(rejected.stderr, /POE2-INVALID-ARGS.*--apply/);
      assert.equal(requests, 0, "spirit --apply must not contact a running daemon");

      const jsonRun = await captureCli(["spirit", "--target", "amz01", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(jsonRun.code, 0);
      assert.ok(requests > 0);
      const doc: unknown = JSON.parse(jsonRun.stdout);
      assert.ok(isRecord(doc));
      assert.equal(doc.applied, false);
      assert.equal(doc.spiritTotal, 150);
      assert.equal(doc.spiritReserved, 245);
      assert.equal(doc.spiritUnreserved, -95);
      assert.equal(doc.reservationsSum, 245);
      assert.equal(doc.spiritBreakdownSource, "engine");
      assert.equal(doc.ws2Populated, true);
      assert.ok(isUnknownArray(doc.currentReservations));
      assert.equal(doc.currentReservations.length, 7);
      assert.ok(isUnknownArray(doc.duplicateFreeGroups));
      assert.equal(doc.duplicateFreeGroups.length, 1);

      const mdRun = await captureCli(["spirit", "--target", "amz01"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(mdRun.code, 0);
      assert.match(mdRun.stdout, /reserved=245\/150 \(-95 unreserved\)/);
      assert.match(mdRun.stdout, /sum=245 Spirit/);
      assert.match(mdRun.stdout, /#3 Eternal Rage \(100 Spirit\)/);
      assert.match(mdRun.stdout, /#7 Berserk \(30 Spirit\)/);
      assert.match(mdRun.stdout, /#7 Precision I \[Support\] \(10 Spirit\)/);
      assert.match(mdRun.stdout, /#7 Herbalism I \[Support\] \(15 Spirit\)/);
      assert.match(mdRun.stdout, /#11 Mirage Archer \(60 Spirit\)/);
      assert.match(mdRun.stdout, /#12 Herald of Ash \(30 Spirit\)/);
      assert.match(
        mdRun.stdout,
        /#14 Eternal Rage \[Amulet\] \(0 Spirit \(item-granted, no reservation\)\)/,
      );
      assert.match(
        mdRun.stdout,
        /deleting manual Group #3 recovers 100 Spirit \(unreserved: -95 -> \+5 Spirit — resolves deficit\)/,
      );
      assert.match(mdRun.stdout, /Dual weapon set note \(ws2Populated=true\)/);
    } finally {
      await running.stop().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("marks spiritBreakdownSource=degraded with warnings and refuses pack fallback in deficit mode when probe fails or returns empty", async () => {
    for (const mode of ["fail", "empty"] as const) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `pob2-spirit-deg-${mode}-`));
      const xmlPath = path.join(tmp, "amz01.xml");
      fs.writeFileSync(
        xmlPath,
        '<PathOfBuilding2><Build level="96" className="Huntress" ascendClassName="Amazon"/></PathOfBuilding2>',
        "utf8",
      );
      const env: NodeJS.ProcessEnv = { POB2_RUNTIME_DIR: tmp, POB2_NO_CHANGELOG_NOTICE: "1" };
      const running = await startDaemonServer({
        runtimeDir: tmp,
        disableGlobalIdle: true,
        offline: true,
        env,
        bridgeClientFactory: createSpiritBreakdownMockFactory(tmp, mode),
      });

      try {
        const loadRun = await captureCli(["load", xmlPath, "--target", "amz01", "--json"], {
          runtimeDir: tmp,
          env,
        });
        assert.equal(loadRun.code, 0, loadRun.stdout);

        const jsonRun = await captureCli(["spirit", "--target", "amz01", "--json"], {
          runtimeDir: tmp,
          env,
        });
        assert.equal(jsonRun.code, 0);
        const doc: unknown = JSON.parse(jsonRun.stdout);
        assert.ok(isRecord(doc));
        assert.equal(doc.mode, "deficit");
        assert.equal(doc.spiritBreakdownSource, "degraded");
        assert.ok(isUnknownArray(doc.selected) && doc.selected.length === 0);
        assert.ok(isUnknownArray(doc.allEvaluated) && doc.allEvaluated.length === 0);
        assert.ok(
          isUnknownArray(doc.warnings) &&
            doc.warnings.some(
              (w) => typeof w === "string" && w.includes("spirit-breakdown-degraded"),
            ),
        );
        assert.equal(
          isUnknownArray(doc.warnings) &&
            doc.warnings.some(
              (w) => typeof w === "string" && w.includes("spirit-deficit-no-removable"),
            ),
          false,
        );

        const mdRun = await captureCli(["spirit", "--target", "amz01"], {
          runtimeDir: tmp,
          env,
        });
        assert.equal(mdRun.code, 0);
        assert.match(mdRun.stdout, /engine Spirit breakdown probe degraded/);
        assert.match(mdRun.stdout, /Spirit breakdown probe degraded; inspect active reservations/);
        assert.doesNotMatch(mdRun.stdout, /spirit-deficit-no-removable/);
        assert.doesNotMatch(mdRun.stdout, /Archmage|Grim Feast|Clarity/);
      } finally {
        await running.stop().catch(() => {});
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it("renders non-downgrading WS2 passive tree note when ws2TreeConfigured=true and ws2Populated=false", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-ws2tree-"));
    const xmlPath = path.join(tmp, "amz01.xml");
    fs.writeFileSync(
      xmlPath,
      '<PathOfBuilding2><Build level="96" className="Huntress" ascendClassName="Amazon"/></PathOfBuilding2>',
      "utf8",
    );
    const env: NodeJS.ProcessEnv = { POB2_RUNTIME_DIR: tmp, POB2_NO_CHANGELOG_NOTICE: "1" };
    const running = await startDaemonServer({
      runtimeDir: tmp,
      disableGlobalIdle: true,
      offline: true,
      env,
      bridgeClientFactory: createSpiritBreakdownMockFactory(tmp, "tree_only"),
    });

    try {
      const loadRun = await captureCli(["load", xmlPath, "--target", "amz01", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(loadRun.code, 0, loadRun.stdout);

      const jsonRun = await captureCli(["spirit", "--target", "amz01", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(jsonRun.code, 0);
      const doc: unknown = JSON.parse(jsonRun.stdout);
      assert.ok(isRecord(doc));
      assert.equal(doc.ws2Populated, false);
      assert.equal(doc.ws2TreeConfigured, true);

      const mdRun = await captureCli(["spirit", "--target", "amz01"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(mdRun.code, 0);
      assert.match(
        mdRun.stdout,
        /WS2 passive tree note \(ws2TreeConfigured=true, ws2Populated=false\)/,
      );
      assert.match(mdRun.stdout, /NOT downgraded.*true overload/);
      assert.doesNotMatch(mdRun.stdout, /Dual weapon set note \(ws2Populated=true\)/);
    } finally {
      await running.stop().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("refuses additive pack recommendations when get_spirit_breakdown fails even with positive unreserved Spirit", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-deg-pos-"));
    const xmlPath = path.join(tmp, "amz01.xml");
    fs.writeFileSync(
      xmlPath,
      '<PathOfBuilding2><Build level="96" className="Huntress" ascendClassName="Amazon"/></PathOfBuilding2>',
      "utf8",
    );
    const env: NodeJS.ProcessEnv = { POB2_RUNTIME_DIR: tmp, POB2_NO_CHANGELOG_NOTICE: "1" };
    const running = await startDaemonServer({
      runtimeDir: tmp,
      disableGlobalIdle: true,
      offline: true,
      env,
      bridgeClientFactory: createSpiritBreakdownMockFactory(tmp, "fail_positive"),
    });

    try {
      const loadRun = await captureCli(["load", xmlPath, "--target", "amz01", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(loadRun.code, 0, loadRun.stdout);

      const jsonRun = await captureCli(["spirit", "--target", "amz01", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(jsonRun.code, 0);
      const doc: unknown = JSON.parse(jsonRun.stdout);
      assert.ok(isRecord(doc));
      assert.equal(doc.mode, "pack");
      assert.equal(doc.spiritUnreserved, 90);
      assert.equal(doc.spiritBreakdownSource, "degraded");
      assert.ok(isUnknownArray(doc.selected) && doc.selected.length === 0);
      assert.ok(isUnknownArray(doc.allEvaluated) && doc.allEvaluated.length === 0);
      assert.ok(
        isUnknownArray(doc.warnings) &&
          doc.warnings.some(
            (w) => typeof w === "string" && w.includes("spirit-breakdown-degraded"),
          ),
      );

      const mdRun = await captureCli(["spirit", "--target", "amz01"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(mdRun.code, 0);
      assert.match(mdRun.stdout, /Spirit breakdown probe degraded; inspect active reservations/);
      assert.doesNotMatch(mdRun.stdout, /Archmage|Grim Feast|Clarity/);
    } finally {
      await running.stop().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("surfaces non-branching +100 Spirit quest guidance with --target on WeGame endgame builds and skips on customMods, list_config failure, or missing level", async () => {
    for (const mode of [
      "wegame_missing_quests",
      "wegame_compensated_quests",
      "wegame_config_error",
      "wegame_no_level",
    ] as const) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `pob2-spirit-q-${mode}-`));
      const xmlPath = path.join(tmp, "alt.xml");
      fs.writeFileSync(
        xmlPath,
        '<PathOfBuilding2><Build level="96" className="Mercenary" ascendClassName="Gemling Legionnaire"/></PathOfBuilding2>',
        "utf8",
      );
      const env: NodeJS.ProcessEnv = { POB2_RUNTIME_DIR: tmp, POB2_NO_CHANGELOG_NOTICE: "1" };
      const running = await startDaemonServer({
        runtimeDir: tmp,
        disableGlobalIdle: true,
        offline: true,
        env,
        bridgeClientFactory: createSpiritBreakdownMockFactory(tmp, mode),
      });
      try {
        const loadRun = await captureCli(["load", xmlPath, "--target", "alt", "--json"], {
          runtimeDir: tmp,
          env,
        });
        assert.equal(loadRun.code, 0, loadRun.stdout);

        const jsonRun = await captureCli(["spirit", "--target", "alt", "--json"], {
          runtimeDir: tmp,
          env,
        });
        assert.equal(jsonRun.code, 0);
        const doc: unknown = JSON.parse(jsonRun.stdout);
        assert.ok(isRecord(doc));
        assert.equal(doc.isWeGameImport, true);

        const mdRun = await captureCli(["spirit", "--target", "alt"], { runtimeDir: tmp, env });
        assert.equal(mdRun.code, 0);

        if (mode === "wegame_missing_quests") {
          assert.ok(isUnknownArray(doc.missingCampaignSpirit));
          assert.equal(doc.missingCampaignSpirit.length, 3);
          assert.match(
            String(doc.missingSpiritCommand ?? ""),
            /pob2 what-if apply --target alt --spec '.*"configVars":\{.*\}'.*--apply/,
          );
          assert.match(mdRun.stdout, /Campaign Spirit quests missing \(\+100 Spirit\)/);
          assert.match(mdRun.stdout, /WeGame 导入未导出主线任务奖励/);
          assert.match(mdRun.stdout, /One-shot fix \(补齐无分支主线精魂\):/);
        } else {
          assert.equal(doc.missingSpiritCommand, undefined);
          assert.doesNotMatch(mdRun.stdout, /One-shot fix \(补齐无分支主线精魂\):/);
          if (mode !== "wegame_no_level") {
            assert.ok(isUnknownArray(doc.missingCampaignSpirit));
            assert.equal(doc.missingCampaignSpirit.length, 0);
          }
        }
      } finally {
        await running.stop().catch(() => {});
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it("emits [spirit-breakdown-gap] warning and unaccountedSpirit when engine reserved Spirit exceeds listed entries", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-gap-"));
    const xmlPath = path.join(tmp, "gap.xml");
    fs.writeFileSync(
      xmlPath,
      '<PathOfBuilding2><Build level="92" className="Mercenary" ascendClassName="Gemling Legionnaire"/></PathOfBuilding2>',
      "utf8",
    );
    const env: NodeJS.ProcessEnv = { POB2_RUNTIME_DIR: tmp, POB2_NO_CHANGELOG_NOTICE: "1" };
    const running = await startDaemonServer({
      runtimeDir: tmp,
      disableGlobalIdle: true,
      offline: true,
      env,
      bridgeClientFactory: createSpiritBreakdownMockFactory(tmp, "unaccounted_gap"),
    });
    try {
      const loadRun = await captureCli(["load", xmlPath, "--target", "gap", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(loadRun.code, 0, loadRun.stdout);

      const jsonRun = await captureCli(["spirit", "--target", "gap", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(jsonRun.code, 0);
      const doc: unknown = JSON.parse(jsonRun.stdout);
      assert.ok(isRecord(doc));
      assert.equal(doc.spiritTotal, 200);
      assert.equal(doc.spiritReserved, 146);
      assert.equal(doc.reservationsSum, 120);
      assert.equal(doc.unaccountedSpirit, 26);
      assert.ok(
        isUnknownArray(doc.warnings) &&
          doc.warnings.some((w) => typeof w === "string" && w.includes("[spirit-breakdown-gap]")),
      );

      const mdRun = await captureCli(["spirit", "--target", "gap"], { runtimeDir: tmp, env });
      assert.equal(mdRun.code, 0);
      assert.match(mdRun.stdout, /\[spirit-breakdown-gap\]/);
      assert.match(mdRun.stdout, /unaccounted delta: \+26 Spirit/);
    } finally {
      await running.stop().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("ignores -1 ceil rounding delta when multiple percentage reservations sum 1 Spirit above total reserved", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-ceil1-"));
    const xmlPath = path.join(tmp, "ceil1.xml");
    fs.writeFileSync(
      xmlPath,
      '<PathOfBuilding2><Build level="92" className="Witch" ascendClassName="Infernalist"/></PathOfBuilding2>',
      "utf8",
    );
    const env: NodeJS.ProcessEnv = { POB2_RUNTIME_DIR: tmp, POB2_NO_CHANGELOG_NOTICE: "1" };
    const running = await startDaemonServer({
      runtimeDir: tmp,
      disableGlobalIdle: true,
      offline: true,
      env,
      bridgeClientFactory: createSpiritBreakdownMockFactory(tmp, "percent_ceil_minus_one"),
    });
    try {
      const loadRun = await captureCli(["load", xmlPath, "--target", "ceil1", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(loadRun.code, 0, loadRun.stdout);

      const jsonRun = await captureCli(["spirit", "--target", "ceil1", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(jsonRun.code, 0);
      const doc: unknown = JSON.parse(jsonRun.stdout);
      assert.ok(isRecord(doc));
      assert.equal(doc.spiritTotal, 101);
      assert.equal(doc.spiritReserved, 51);
      assert.equal(doc.reservationsSum, 52);
      assert.equal(doc.unaccountedSpirit, undefined);
      assert.equal(
        isUnknownArray(doc.warnings) &&
          doc.warnings.some((w) => typeof w === "string" && w.includes("[spirit-breakdown-gap]")),
        false,
      );

      const mdRun = await captureCli(["spirit", "--target", "ceil1"], { runtimeDir: tmp, env });
      assert.equal(mdRun.code, 0);
      assert.doesNotMatch(mdRun.stdout, /\[spirit-breakdown-gap\]/);
    } finally {
      await running.stop().catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
