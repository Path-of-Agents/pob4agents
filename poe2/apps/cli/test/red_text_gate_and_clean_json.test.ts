// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { isRecord, redactJsonValue, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { createDefaultCommandRegistry } from "../src/cli/commands/index.js";
import { runCli } from "../src/cli/index.js";
import { emitCommandOutput } from "../src/cli/output.js";
import { startDaemonServer } from "../src/daemon/server.js";
import { captureCli } from "./support/cli.js";

const CORE_RED_TEXT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" targetVersion="0_1" className="Witch" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="1" ascendClassId="1" nodes="1,2,3"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Spark" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

interface GateMockState {
  enemyLightningResist: number;
  customMods: string;
  readonly buildCode: string;
}

function handleGateMockRpc(
  method: string,
  params: Readonly<Record<string, unknown>>,
  state: GateMockState,
): Record<string, unknown> {
  if (method === "import_code") {
    state.enemyLightningResist = 50;
    return { ok: true, className: "Witch", ascendClassName: "Stormweaver", level: 92 };
  }
  if (method === "export_code") return { code: state.buildCode };
  if (method === "get_build_info") {
    return { className: "Witch", ascendClassName: "Stormweaver", level: 92, treeVersion: "0_5" };
  }
  if (method === "get_stats") {
    const dps = state.enemyLightningResist === 0 ? 150000 : 100000;
    return {
      stats: {
        CombinedDPS: dps,
        TotalEHP: 42000,
        Life: 2400,
        EnergyShield: 1800,
        Mana: 3600,
        Spirit: 180,
        SpiritUnreserved: 60,
        AverageDamage: dps / 4,
        Speed: 4,
        ManaCost: 48,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 40,
      },
    };
  }
  if (method === "get_tree_state") {
    return {
      treeVersion: "0_5",
      className: "Witch",
      ascendClassName: "Stormweaver",
      allocatedNodes: [1, 2, 3],
      overrides: {},
    };
  }
  if (method === "get_tree_topology") {
    return {
      treeVersion: "0_5",
      nodes: [
        { id: 1, name: "Start", type: "classStart", x: 0, y: 0, neighbors: [2] },
        { id: 2, name: "Small", type: "normal", x: 100, y: 0, neighbors: [1, 3] },
        {
          id: 3,
          name: "Jewel Socket",
          type: "jewel",
          isJewelSocket: true,
          x: 200,
          y: 0,
          neighbors: [2],
        },
      ],
    };
  }
  if (method === "list_items") return { slots: [], items: [] };
  if (method === "list_skills") {
    return {
      mainSocketGroup: 1,
      groups: [
        {
          index: 1,
          enabled: true,
          mainActiveSkill: 1,
          gems: [
            {
              name: "Spark",
              nameSpec: "Spark",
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
  if (method === "list_config") {
    return {
      sections: [
        {
          name: "Combat",
          items: [
            {
              var: "enemyLightningResist",
              type: "integer",
              value: state.enemyLightningResist,
              visible: true,
            },
            { var: "enemyDistance", type: "count", value: 1, visible: true },
            { var: "conditionShocked", type: "check", value: true, visible: true },
            {
              var: "elementalConfluxElement",
              type: "list",
              value: 1,
              visible: true,
              list: [{ val: 1, label: "Fire" }],
            },
          ],
        },
      ],
      customMods: state.customMods,
    };
  }
  if (method === "set_config") {
    const cfgKey =
      typeof params.var === "string"
        ? params.var
        : typeof params.key === "string"
          ? params.key
          : "";
    if (cfgKey === "enemyLightningResist" && typeof params.value === "number") {
      state.enemyLightningResist = params.value;
    }
    if (cfgKey === "customMods" && typeof params.value === "string") {
      state.customMods = params.value;
    }
    return { ok: true };
  }
  if (method === "node_power") return { report: [] };
  if (method === "deep_audit_probe") {
    return {
      pob2Version: "0.26.0",
      treeVersion: "0_5",
      resists: {
        Fire: { final: 75, total: 95, cap: 75 },
        Cold: { final: 75, total: 95, cap: 75 },
        Lightning: { final: 75, total: 95, cap: 75 },
        Chaos: { final: 40, total: 40, cap: 75 },
      },
      weaponSetSwapAudit: { ws2Populated: false },
    };
  }
  if (method === "eval_honest_dehydration") {
    return { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0, scenarios: {} };
  }
  if (method === "red_text_probe") {
    return {
      activeWeaponSet: 1,
      canUseBonded: false,
      unsimulatedSkills: [
        {
          skillName: "Storm Caster",
          label: "Storm Caster",
          issue: "missing_base_flags",
          severity: "core",
          isMainGroup: true,
          missingBaseFlags: ["spell"],
          reason: "Storm Caster statSet.baseFlags missing: spell (PoB2 drops matching modifiers).",
        },
      ],
    };
  }
  return { ok: true };
}

function createGateMockSpawner(): BridgeChildSpawner {
  const state: GateMockState = {
    enemyLightningResist: 50,
    customMods: "",
    buildCode: xmlToShareCode(CORE_RED_TEXT_XML),
  };

  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    let buf = "";

    stdin.setEncoding("utf8");
    stdin.on("data", (chunk: string) => {
      buf += chunk;
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.length > 0) {
          const req: unknown = JSON.parse(line);
          if (isRecord(req)) {
            const method = typeof req.method === "string" ? req.method : "";
            const params = isRecord(req.params) ? req.params : {};
            const result = handleGateMockRpc(method, params, state);
            stdout.write(`${JSON.stringify({ id: req.id, ok: true, result })}\n`);
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.26.0", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      pid: process.pid,
      stdin,
      stdout,
      stderr,
      get killed() {
        return killed;
      },
      get exitCode() {
        return exitCode;
      },
      kill: () => {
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
    return child;
  };
}

function parseObj(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${text}`);
  return parsed;
}

describe("CLI red-text gate coverage, --autonomous, --set/--config, and clean --json contract", () => {
  it("gates tree rank-wheels, tree weapon-set, tree jewel-radar, and ablate; downgrades audit banner on ack; enriches what-if --json", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gate-cli-"));
    const spawner = createGateMockSpawner();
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
      const cliOpts = {
        runtimeDir: tmpDir,
        cwd: tmpDir,
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      };
      const xmlFile = path.join(tmpDir, "storm.xml");
      fs.writeFileSync(xmlFile, CORE_RED_TEXT_XML, "utf8");
      assert.equal((await captureCli(["load", xmlFile, "--json"], cliOpts)).code, 0);

      // 1. All 4 previously un-gated downstream commands now return exit 2 + RED_TEXT_GATE_REQUIRED.
      const gatedCommands = [
        ["tree", "rank-wheels", "--json"],
        ["tree", "weapon-set", "--json"],
        ["tree", "jewel-radar", "--json"],
        ["ablate", "--kind", "config", "--json"],
      ] as const;
      let gateKey = "";
      for (const argv of gatedCommands) {
        const cap = await captureCli([...argv], cliOpts);
        assert.equal(
          cap.code,
          2,
          `${argv.join(" ")} expected exit 2, got ${cap.code}: ${cap.stdout}`,
        );
        assert.equal(cap.stderr, "", `${argv.join(" ")} --json must keep stderr silent`);
        const obj = parseObj(cap.stdout);
        assert.equal(obj.code, "RED_TEXT_GATE_REQUIRED");
        assert.ok(isRecord(obj.details));
        assert.equal(obj.details.state, "BLOCKED");
        assert.equal(typeof obj.details.gateKey, "string");
        assert.ok(Array.isArray(obj.details.coreSuspects) && obj.details.coreSuspects.length > 0);
        gateKey = String(obj.details.gateKey);
      }
      assert.equal(gateKey.length, 12);

      // 2. --autonomous unlocks all 4 commands with NEEDS-IN-GAME-CHECK & unsimulated summary.
      for (const argv of [
        ["tree", "rank-wheels", "--autonomous", "--json"],
        ["tree", "weapon-set", "--autonomous", "--json"],
        ["tree", "jewel-radar", "--autonomous", "--json"],
        [
          "ablate",
          "--kind",
          "config",
          "--config",
          "enemyLightningResist=0",
          "--autonomous",
          "--json",
        ],
      ] as const) {
        const cap = await captureCli([...argv], cliOpts);
        assert.equal(cap.code, 0, `${argv.join(" ")} failed: ${cap.stdout}${cap.stderr}`);
        assert.equal(cap.stderr, "");
        const obj = parseObj(cap.stdout);
        const warns = Array.isArray(obj.warnings) ? obj.warnings : [];
        assert.ok(
          warns.some(
            (w) =>
              typeof w === "string" &&
              w.includes("[RED-TEXT-GATE: AUTONOMOUS]") &&
              w.includes("NEEDS-IN-GAME-CHECK"),
          ),
          `${argv.join(" ")} missing AUTONOMOUS warning: ${JSON.stringify(warns)}`,
        );
      }

      // 3. what-if config --set applies typed config vars and populates enriched before/after metrics.
      const wiSet = await captureCli(
        [
          "what-if",
          "config",
          "--set",
          "enemyLightningResist=0",
          "--set",
          "enemyDistance=1",
          "--autonomous",
          "--json",
        ],
        cliOpts,
      );
      assert.equal(wiSet.code, 0, wiSet.stdout + wiSet.stderr);
      assert.equal(wiSet.stderr, "");
      const wiObj = parseObj(wiSet.stdout);
      assert.ok(isRecord(wiObj.before) && isRecord(wiObj.after));
      assert.equal(wiObj.before.mana, 3600);
      assert.equal(wiObj.before.spiritUnreserved, 60);
      assert.ok(isRecord(wiObj.before.offence));
      assert.equal(wiObj.before.offence.averageDamage, 25000);
      assert.equal(wiObj.before.offence.speed, 4);
      assert.equal(wiObj.before.offence.manaCost, 48);
      assert.equal(wiObj.after.primaryDps, 150000);

      // 4. Unacked audit Markdown shows [待确认]; valid --red-text-ack downgrades banner to
      //    [RED-TEXT-GATE: ACKNOWLEDGED] and omits [待确认] in Markdown while keeping JSON confirmPrompts intact.
      const unackedAuditMd = await captureCli(["audit"], cliOpts);
      assert.equal(unackedAuditMd.code, 0, unackedAuditMd.stderr);
      assert.ok(unackedAuditMd.stdout.includes("[待确认]"));

      for (const cmd of ["audit", "diagnose"] as const) {
        const mdCap = await captureCli(["--red-text-ack", gateKey, cmd], cliOpts);
        assert.equal(mdCap.code, 0, mdCap.stderr);
        assert.ok(mdCap.stdout.includes("[RED-TEXT-GATE: ACKNOWLEDGED]"));
        assert.equal(mdCap.stdout.includes("未获用户明确回复前严禁跑下游优化"), false);
        assert.equal(mdCap.stdout.includes("[待确认]"), false);

        const jsonCap = await captureCli(["--red-text-ack", gateKey, cmd, "--json"], cliOpts);
        assert.equal(jsonCap.code, 0, jsonCap.stderr);
        assert.equal(jsonCap.stderr, "");
        const jsonObj = parseObj(jsonCap.stdout);
        const unsup =
          cmd === "diagnose" && isRecord(jsonObj.audit) && isRecord(jsonObj.audit.unsupportedMods)
            ? jsonObj.audit.unsupportedMods
            : isRecord(jsonObj.unsupportedMods)
              ? jsonObj.unsupportedMods
              : {};
        assert.ok(
          Array.isArray(unsup.confirmPrompts) && unsup.confirmPrompts.length > 0,
          `${cmd} --json must preserve unsupportedMods.confirmPrompts even when ACKNOWLEDGED`,
        );
        assert.ok(isRecord(jsonObj.redTextGate));
        assert.equal(jsonObj.redTextGate.state, "ACKNOWLEDGED");
        assert.equal(jsonObj.redTextGate.acknowledged, true);
      }
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("provides --ops examples in help what-if apply, suggests --top on --limit, and redacts hideout_token in JSON", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-help-json-"));
    try {
      const cliOpts = {
        runtimeDir: tmpDir,
        cwd: tmpDir,
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      };

      // 1. help what-if apply prints --ops JSON key examples.
      const helpCap = await captureCli(["help", "what-if", "apply"], cliOpts);
      assert.equal(helpCap.code, 0);
      assert.ok(helpCap.stdout.includes("--ops"));
      assert.ok(helpCap.stdout.includes('"config"'));
      assert.ok(helpCap.stdout.includes("enemyLightningResist"));

      // 2. --limit on skills supports & trade search fails with explicit --top suggestion.
      for (const argv of [
        ["skills", "supports", "--limit", "5", "--json"],
        ["trade", "search", "--name", "Headhunter", "--limit", "5", "--json"],
      ] as const) {
        const cap = await captureCli([...argv], cliOpts);
        assert.equal(cap.code, 1);
        assert.equal(cap.stderr, "");
        const obj = parseObj(cap.stdout);
        assert.equal(obj.code, "POE2-INVALID-ARGS");
        assert.ok(
          typeof obj.error === "string" && obj.error.includes("--top"),
          `Expected --top suggestion in error: ${String(obj.error)}`,
        );
      }

      // 3. Default JSON output redacts hideout_token, whisper_token, and cookie values everywhere.
      const redacted = redactJsonValue({
        listing: {
          hideout_token: "eyJhbGciOiJIUzI1NiJ9.secretpayload.signature",
          whisper_token: "whisper-secret-123",
          cookie: "POESESSID=abcdef0123456789abcdef0123456789",
          note: "hideout_token=rawtokenvalue999",
          price: { amount: 10, currency: "divine" },
        },
      });
      const serialized = JSON.stringify(redacted);
      assert.equal(serialized.includes("secretpayload"), false);
      assert.equal(serialized.includes("whisper-secret-123"), false);
      assert.equal(serialized.includes("abcdef0123456789"), false);
      assert.equal(serialized.includes("rawtokenvalue999"), false);
      assert.ok(serialized.includes('"amount":10'));

      // Also verify through emitCommandOutput --json with zero stderr.
      const registry = createDefaultCommandRegistry();
      registry.register({
        name: "_test-secret-json",
        summary: "Test secret redaction",
        usage: "",
        hidden: true,
        handler: (ctx) =>
          emitCommandOutput(ctx, {
            hideout_token: "secret-hideout-token-value",
            cookie: "POESESSID=0123456789abcdef0123456789abcdef",
            safeField: "ok",
          }),
      });
      let stdout = "";
      let stderr = "";
      const code = await runCli(
        ["_test-secret-json", "--json"],
        {
          stdout: (s) => {
            stdout += s;
          },
          stderr: (s) => {
            stderr += s;
          },
        },
        { env: cliOpts.env },
        registry,
      );
      assert.equal(code, 0);
      assert.equal(stderr, "");
      assert.equal(stdout.includes("secret-hideout-token-value"), false);
      assert.equal(stdout.includes("0123456789abcdef"), false);
      const outObj = parseObj(stdout);
      assert.equal(outObj.hideout_token, "<REDACTED>");
      assert.equal(outObj.cookie, "<REDACTED>");
      assert.equal(outObj.safeField, "ok");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
