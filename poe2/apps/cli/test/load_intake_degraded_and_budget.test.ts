// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { RED_TEXT_PROBE_DEGRADED_WARNING } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { mergePreResolvedLoadResult } from "../src/cli/commands/builds/build_io.js";
import {
  CLI_INTAKE_MAX_JSON_BYTES,
  CLI_INTAKE_WARNING_MAX_CHARS,
  enforceCliIntakeByteBudget,
} from "../src/cli/commands/builds/intake_budget.js";
import { emitCommandOutput } from "../src/cli/output.js";
import type { CliCommandContext } from "../src/cli/types.js";
import { startDaemonServer } from "../src/daemon/server.js";
import { captureCli } from "./support/cli.js";

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="94" targetVersion="0_1" className="Witch" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="1,2,3"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Spark" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Storm Pillar
Crackling Quarterstaff
+120 to maximum Mana</Item>
    <ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default"/></Config>
</PathOfBuilding2>`;

interface FaultControls {
  failSidebar: boolean;
  failRedTextProbe: boolean;
  longItemNames: boolean;
  longChineseWarnings: boolean;
  longChineseNotes?: boolean;
}

function buildMockItems(longNames: boolean): readonly Record<string, unknown>[] {
  const slots = [
    ["Weapon 1", "Quarterstaff"],
    ["Helmet", "Helmet"],
    ["Body Armour", "Body Armour"],
    ["Gloves", "Gloves"],
    ["Boots", "Boots"],
    ["Amulet", "Amulet"],
    ["Ring 1", "Ring"],
    ["Ring 2", "Ring"],
    ["Belt", "Belt"],
  ] as const;
  return slots.map(([slot, type], idx) => {
    const id = idx + 1;
    const baseName = longNames
      ? `超长中文基底名称_${"雷霆风暴裂隙编织者圣物".repeat(6)}_${id}`
      : `Base ${id}`;
    const name = longNames
      ? `超长中文暗金装备标题_${"苍白王谕星界秘典无尽闪电法杖".repeat(6)}_${id}`
      : `Item ${id}`;
    return {
      id,
      slot,
      name,
      nameZh: name,
      baseName,
      rarity: "RARE",
      type,
      raw: `Rarity: RARE\n${name}\n${baseName}\n{enchant}+15% to Fire Resistance\n{rune}+12% to Cold Resistance\n+100 to maximum Mana\n`,
    };
  });
}

function buildFaultableRpcResult(
  method: string,
  buildCode: string,
  faults: FaultControls,
): Record<string, unknown> {
  const items = buildMockItems(faults.longItemNames);
  const slots = [
    ...items.map((it) => ({ name: it.slot, selItemId: it.id, shown: true })),
    { name: "Weapon 2", selItemId: 0, shown: true },
  ];
  if (method === "import_code") {
    return { ok: true, className: "Witch", ascendClassName: "Stormweaver", level: 94 };
  }
  if (method === "export_code") return { code: buildCode };
  if (method === "save_xml") return { xml: SAMPLE_XML };
  if (method === "get_build_info") {
    return { className: "Witch", ascendClassName: "Stormweaver", level: 94, treeVersion: "1_0" };
  }
  if (method === "get_sidebar") {
    return {
      warnings: faults.longChineseWarnings
        ? Array.from(
            { length: 6 },
            (_, i) =>
              `第${i + 1}条超长中文警告：${"导入构筑检测到大量未模拟词条与属性缺口需要人工确认".repeat(12)} POESESSID=abcdef0123456789abcdef0123456789`,
          )
        : [],
    };
  }
  if (method === "get_notes") {
    return {
      text: faults.longChineseNotes
        ? `超长中文构筑笔记：${"开荒过渡手法、天赋切换顺序、装备词缀优先级与头目机制应对详解。".repeat(80)}`
        : "Sample build notes",
    };
  }
  if (method === "get_engine_diagnostics") return { ok: true, game: "poe2" };
  if (method === "get_weapon_set_state") {
    return { activeWeaponSet: 1, skillWeaponSets: [{ index: 1, set1: true }] };
  }
  if (method === "get_stats") {
    return {
      stats: {
        CombinedDPS: 185000,
        TotalEHP: 54000,
        Life: 2300,
        EnergyShield: 2900,
        Mana: 4100,
        Spirit: 180,
        SpiritUnreserved: 50,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 35,
      },
    };
  }
  if (method === "list_items") return { slots, items, activeItemSetId: 1 };
  if (method === "list_skills") {
    return {
      mainSocketGroup: 1,
      groups: [
        {
          index: 1,
          enabled: true,
          label: "Spark",
          gems: [{ nameSpec: "Spark", level: 20, quality: 20, enabled: true, support: false }],
        },
      ],
    };
  }
  if (method === "list_config") return { sections: [], inputs: {}, customMods: "" };
  if (method === "get_tree_state") {
    return {
      treeVersion: "1_0",
      className: "Witch",
      ascendClassName: "Stormweaver",
      allocatedNodes: [1, 2, 3],
      overrides: {},
    };
  }
  if (method === "deep_audit_probe") {
    return {
      pob2Version: "0.27.0",
      treeVersion: "1_0",
      resists: {
        Fire: { final: 75, total: 95, cap: 75 },
        Cold: { final: 75, total: 92, cap: 75 },
        Lightning: { final: 75, total: 90, cap: 75 },
        Chaos: { final: 35, total: 35, cap: 75 },
      },
      spirit: { total: 180, unreserved: 50, demanded: 130, overloaded: false, reservations: [] },
      weaponSetSwapAudit: { ws2Populated: false, activeWeaponSet: 1 },
    };
  }
  if (method === "eval_honest_dehydration") {
    return {
      dpsInflationRatio: 1.5,
      ehpInflationRatio: 1.3,
      scenarios: {
        Raw: { dps: 185000, totalEhp: 54000 },
        PinnacleSustained: { dps: 120000, totalEhp: 40000 },
      },
    };
  }
  if (method === "red_text_probe") {
    return {
      activeWeaponSet: 1,
      canUseBonded: false,
      unsimulatedSkills: [
        {
          skillName: "Spark",
          label: "Spark",
          issue: "missing_base_flags",
          severity: "core",
          isMainGroup: true,
          missingBaseFlags: ["spell"],
          reason: "Spark statSet.baseFlags missing: spell.",
        },
      ],
    };
  }
  return { ok: true };
}

function createFaultableSpawner(faults: FaultControls): BridgeChildSpawner {
  const buildCode = xmlToShareCode(SAMPLE_XML);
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
            if (method === "get_sidebar" && faults.failSidebar) {
              stdout.write(
                `${JSON.stringify({ id: req.id, ok: false, error: "simulated get_sidebar crash\nline2" })}\n`,
              );
            } else if (method === "red_text_probe" && faults.failRedTextProbe) {
              stdout.write(
                `${JSON.stringify({ id: req.id, ok: false, error: "simulated red_text_probe failure" })}\n`,
              );
            } else {
              const result = buildFaultableRpcResult(method, buildCode, faults);
              stdout.write(`${JSON.stringify({ id: req.id, ok: true, result })}\n`);
            }
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.27.0", bridge: "2.0.0" } })}\n`,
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

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw}`);
  return parsed;
}

async function startFaultableDaemon(tmpDir: string, faults: FaultControls) {
  const spawner = createFaultableSpawner(faults);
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
  return startDaemonServer({
    runtimeDir: tmpDir,
    engineDir: tmpDir,
    bridgeClientFactory: factory,
    disableGlobalIdle: true,
    offline: true,
    announceStderr: () => {},
  });
}

function emitIntakeJson(tmpDir: string, payload: Record<string, unknown>): string {
  let out = "";
  const ctx: CliCommandContext = {
    command: "load",
    rawArgv: ["load", "--intake", "--json"],
    subArgs: ["--intake"],
    flags: {
      json: true,
      compact: false,
      fields: undefined,
      section: undefined,
      outPath: undefined,
      redTextAck: undefined,
      autonomous: false,
      offline: true,
      quiet: false,
      help: false,
      version: false,
    },
    version: "0.0.0-test",
    cwd: tmpDir,
    runtimeDir: tmpDir,
    env: {},
    io: {
      stdout: (chunk) => {
        out += chunk;
      },
      stderr: () => {},
    },
    options: {},
    registry: {
      register() {},
      get() {
        return undefined;
      },
      list() {
        return [];
      },
      formatBriefHelp() {
        return "";
      },
      formatFullHelp() {
        return "";
      },
      formatCommandHelp() {
        return null;
      },
    },
  };
  assert.equal(emitCommandOutput(ctx, payload), 0);
  return out;
}

describe("load --intake degradation fallback and CLI final byte budget", () => {
  it("returns structured intakeDegraded partial success after commitRecord on get_sidebar failure, gate refresh failure, and reused slot", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-intake-degrade-"));
    const faults: FaultControls = {
      failSidebar: true,
      failRedTextProbe: false,
      longItemNames: false,
      longChineseWarnings: false,
    };
    const server = await startFaultableDaemon(tmpDir, faults);

    try {
      const cliOpts = {
        runtimeDir: tmpDir,
        cwd: tmpDir,
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      };
      const xmlFile = path.join(tmpDir, "degrade.xml");
      fs.writeFileSync(xmlFile, SAMPLE_XML, "utf8");

      // 1. Fresh load: commitRecord() succeeds (rev=1), get_sidebar throws, red_text_probe succeeds.
      const degradedWithGate = await captureCli(["load", xmlFile, "--intake", "--json"], cliOpts);
      assert.equal(degradedWithGate.code, 0, degradedWithGate.stdout + degradedWithGate.stderr);
      assert.equal(degradedWithGate.stderr, "");
      const obj1 = parseJsonObj(degradedWithGate.stdout);
      assert.equal(obj1.ok, true);
      assert.equal(obj1.loaded, true);
      assert.equal(obj1.intake, true);
      assert.equal(obj1.intakeDegraded, true);
      assert.equal(obj1.rev, 1);
      assert.ok(isRecord(obj1.redTextGate));
      assert.equal(obj1.redTextGate.required, true);
      assert.equal(obj1.redTextGate.state, "BLOCKED");
      const warns1 = Array.isArray(obj1.warnings) ? obj1.warnings.map(String) : [];
      assert.ok(warns1.some((w) => w.includes("[intake-degraded]") && w.includes("get_sidebar")));
      assert.equal(
        warns1.some((w) => w.includes("[red-text-probe-degraded]")),
        false,
      );

      // 2. Reuse branch: same build hits lastLoadSnapshot (rev stays 1), get_sidebar throws again,
      //    preserves valid BLOCKED redTextGate without clobbering to degraded.
      const reusedDegraded = await captureCli(["load", xmlFile, "--intake", "--json"], cliOpts);
      assert.equal(reusedDegraded.code, 0, reusedDegraded.stdout + reusedDegraded.stderr);
      const obj2 = parseJsonObj(reusedDegraded.stdout);
      assert.equal(obj2.ok, true);
      assert.equal(obj2.loaded, true);
      assert.equal(obj2.reused, true);
      assert.equal(obj2.intake, true);
      assert.equal(obj2.intakeDegraded, true);
      assert.equal(obj2.rev, 1);
      assert.ok(isRecord(obj2.redTextGate));
      assert.equal(obj2.redTextGate.required, true);
      assert.equal(obj2.redTextGate.state, "BLOCKED");
      const warns2 = Array.isArray(obj2.warnings) ? obj2.warnings.map(String) : [];
      assert.ok(warns2.some((w) => w.includes("[intake-degraded]")));
      assert.equal(
        warns2.some((w) => w.includes("[red-text-probe-degraded]")),
        false,
      );

      // 3. Gate refresh failure branch: --force commits rev=2, both get_sidebar and red_text_probe fail.
      faults.failRedTextProbe = true;
      const gateFailed = await captureCli(
        ["load", xmlFile, "--force", "--intake", "--json"],
        cliOpts,
      );
      assert.equal(gateFailed.code, 0, gateFailed.stdout + gateFailed.stderr);
      const obj3 = parseJsonObj(gateFailed.stdout);
      assert.equal(obj3.ok, true);
      assert.equal(obj3.loaded, true);
      assert.equal(obj3.intake, true);
      assert.equal(obj3.intakeDegraded, true);
      assert.equal(obj3.rev, 2);
      const warns3 = Array.isArray(obj3.warnings) ? obj3.warnings.map(String) : [];
      assert.ok(warns3.some((w) => w.includes("[intake-degraded]")));
      assert.ok(warns3.some((w) => w.includes("[red-text-probe-degraded]")));

      // Slot remains committed at rev=2, and markSlotRedTextProbeDegraded blocks stale snapshot reuse.
      faults.failSidebar = false;
      const summaryAfter = await captureCli(["summary", "--json"], cliOpts);
      assert.equal(summaryAfter.code, 0, summaryAfter.stdout + summaryAfter.stderr);
      const sumObj = parseJsonObj(summaryAfter.stdout);
      assert.equal(sumObj.rev, 2);

      // Because redTextProbeDegradedRev === rec.rev, reloading without --force does NOT reuse the degraded slot.
      faults.failRedTextProbe = false;
      const recovered = await captureCli(["load", xmlFile, "--intake", "--json"], cliOpts);
      assert.equal(recovered.code, 0, recovered.stdout + recovered.stderr);
      const recObj = parseJsonObj(recovered.stdout);
      assert.equal(recObj.ok, true);
      assert.equal(recObj.reused, undefined);
      assert.equal(recObj.intakeDegraded, undefined);
      assert.equal(recObj.rev, 3);
      assert.ok(isRecord(recObj.redTextGate));
      assert.equal(recObj.redTextGate.state, "BLOCKED");

      // Markdown mode on degraded intake prints degraded header & warnings, never bogus 0 DPS/EHP.
      faults.failSidebar = true;
      faults.failRedTextProbe = true;
      const degradedMd = await captureCli(["load", xmlFile, "--force", "--intake"], cliOpts);
      assert.equal(degradedMd.code, 0, degradedMd.stderr);
      assert.ok(degradedMd.stdout.includes("PoE2 Intake (Degraded)"));
      assert.ok(degradedMd.stdout.includes("[intake-degraded]"));
      assert.ok(degradedMd.stdout.includes("[red-text-probe-degraded]"));
      assert.equal(degradedMd.stdout.includes("CombinedDPS: **0**"), false);
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("caps merged Chinese preResolved warnings to <=180 chars and keeps final redacted CLI stdout <=5500B", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-intake-cli-budget-"));
    const faults: FaultControls = {
      failSidebar: false,
      failRedTextProbe: false,
      longItemNames: true,
      longChineseWarnings: true,
    };
    const spawner = createFaultableSpawner(faults);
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
      const xmlFile = path.join(tmpDir, "heavy_cn.xml");
      fs.writeFileSync(xmlFile, SAMPLE_XML, "utf8");

      // End-to-end CLI stdout check with long Chinese item names + long Chinese warnings + secret redaction.
      const cap = await captureCli(["load", xmlFile, "--intake", "--json"], cliOpts);
      assert.equal(cap.code, 0, cap.stdout + cap.stderr);
      assert.equal(cap.stderr, "");
      const e2eBytes = Buffer.byteLength(cap.stdout, "utf8");
      assert.ok(
        e2eBytes <= CLI_INTAKE_MAX_JSON_BYTES,
        `CLI load --intake --json stdout exceeded ${CLI_INTAKE_MAX_JSON_BYTES}B: got ${e2eBytes}B`,
      );
      const e2eObj = parseJsonObj(cap.stdout);
      assert.equal(e2eObj.ok, true);
      assert.ok(isRecord(e2eObj.redTextGate));
      assert.ok(isRecord(e2eObj.panel));

      // Direct mergePreResolvedLoadResult + enforceCliIntakeByteBudget + emitCommandOutput check
      // with 6 x 260-char Chinese preResolved warnings, super-long item names, and secret expansion.
      const sixLongChineseWarnings = Array.from(
        { length: 6 },
        (_, i) =>
          `警告${i + 1}：${"构筑导入阶段检测到极端超长中文提示词条与多套武器天赋槽位差异说明".repeat(9)} token=x`,
      );
      const merged = mergePreResolvedLoadResult(
        {
          ...e2eObj,
          items: {
            coreSlotCount: 9,
            missingCoreSlots: [],
            slots: buildMockItems(true).map((it) => ({
              slot: it.slot,
              name: it.name,
              nameZh: it.nameZh,
              enchants: ["{enchant}+15% to Fire Resistance"],
              runes: ["{rune}+12% to Cold Resistance"],
            })),
          },
        },
        {
          sourceKind: "wegame_url",
          sourceLabel: "https://www.wegame.com.cn/helper/poe2/share?id=test",
          code: xmlToShareCode(SAMPLE_XML),
          xml: SAMPLE_XML,
          warnings: sixLongChineseWarnings,
          stats: {},
          summary: {},
        },
        true,
      );
      const mergedWarns = Array.isArray(merged.warnings)
        ? merged.warnings.filter((w): w is string => typeof w === "string")
        : [];
      assert.equal(mergedWarns.length, 6);
      for (const w of mergedWarns) {
        assert.ok(
          [...w].length <= CLI_INTAKE_WARNING_MAX_CHARS,
          `Expected merged intake warning <= ${CLI_INTAKE_WARNING_MAX_CHARS} chars, got ${[...w].length}`,
        );
      }

      const bounded = enforceCliIntakeByteBudget(merged, CLI_INTAKE_MAX_JSON_BYTES);
      const finalStdout = emitIntakeJson(tmpDir, bounded);
      const finalBytes = Buffer.byteLength(finalStdout, "utf8");
      assert.ok(
        finalBytes <= CLI_INTAKE_MAX_JSON_BYTES,
        `Final emitted CLI intake stdout exceeded ${CLI_INTAKE_MAX_JSON_BYTES}B: got ${finalBytes}B`,
      );
      const finalObj = parseJsonObj(finalStdout);
      assert.equal(finalObj.ok, true);
      assert.ok(isRecord(finalObj.redTextGate));
      assert.ok(isRecord(finalObj.panel));
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("drops bulky notes and import blocks before trimming warnings and preserves both degraded alerts under 5500B", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-intake-degrade-budget-"));
    const faults: FaultControls = {
      failSidebar: true,
      failRedTextProbe: true,
      longItemNames: false,
      longChineseWarnings: false,
      longChineseNotes: true,
    };
    const server = await startFaultableDaemon(tmpDir, faults);

    try {
      const cliOpts = {
        runtimeDir: tmpDir,
        cwd: tmpDir,
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      };
      const xmlFile = path.join(tmpDir, "degrade_heavy_notes.xml");
      fs.writeFileSync(xmlFile, SAMPLE_XML, "utf8");

      // 1. Live daemon + CLI path: diagnose fails + gate refresh fails + multi-KB Chinese notes.
      const degradedCap = await captureCli(["load", xmlFile, "--intake", "--json"], cliOpts);
      assert.equal(degradedCap.code, 0, degradedCap.stdout + degradedCap.stderr);
      assert.equal(degradedCap.stderr, "");
      assert.ok(
        Buffer.byteLength(degradedCap.stdout, "utf8") <= CLI_INTAKE_MAX_JSON_BYTES,
        `Degraded CLI stdout exceeded ${CLI_INTAKE_MAX_JSON_BYTES}B`,
      );
      const degradedObj = parseJsonObj(degradedCap.stdout);
      assert.equal(degradedObj.ok, true);
      assert.equal(degradedObj.intakeDegraded, true);
      assert.equal(degradedObj.notes, undefined);
      const liveWarns = Array.isArray(degradedObj.warnings)
        ? degradedObj.warnings.filter((w): w is string => typeof w === "string")
        : [];
      assert.ok(
        liveWarns.some((w) => w.startsWith("[intake-degraded]") && w.includes("get_sidebar")),
        `Expected [intake-degraded] warning to survive, got: ${JSON.stringify(liveWarns)}`,
      );
      assert.ok(
        liveWarns.some(
          (w) =>
            w.startsWith("[red-text-probe-degraded]") &&
            w.includes("red_text_probe failed") &&
            w.includes("pob2 audit"),
        ),
        `Expected intact [red-text-probe-degraded] warning to survive, got: ${JSON.stringify(liveWarns)}`,
      );

      // 2. Merged pre-resolved load path: multi-KB Chinese notes + bulky importStats/importSummary
      //    + 6 pre-resolved warnings + both degraded alerts + [RED-TEXT-GATE].
      const longNotesText = `超长中文构筑说明：${"技能循环与装备替换说明以及武器套装切换细节。".repeat(90)}`;
      const sixPreResolvedWarnings = Array.from(
        { length: 6 },
        (_, i) =>
          `预解析警告${i + 1}：${"导入阶段存在未能直接映射的暗金词缀与插槽符文属性说明".repeat(8)}`,
      );
      const merged = mergePreResolvedLoadResult(
        {
          ...degradedObj,
          notes: {
            text: longNotesText,
            preview: longNotesText.slice(0, 200),
            lineCount: 40,
            rawLength: longNotesText.length,
            hasNotes: true,
          },
          importStats: { rawPayload: "统计明细".repeat(300) },
          importSummary: { detail: "导入摘要".repeat(300) },
          importWarnings: sixPreResolvedWarnings,
          warnings: [
            ...liveWarns,
            "[RED-TEXT-GATE] 1 core red-text lines unconfirmed (gateKey=abcdef123456; see pob2 audit)",
          ],
        },
        {
          sourceKind: "d2core_url",
          sourceLabel: "https://www.d2core.com/poe2/planner?bd=test",
          code: xmlToShareCode(SAMPLE_XML),
          xml: SAMPLE_XML,
          warnings: sixPreResolvedWarnings,
          stats: { parsedItems: 9 },
          summary: { source: "d2core" },
        },
        true,
      );
      const bounded = enforceCliIntakeByteBudget(merged, CLI_INTAKE_MAX_JSON_BYTES);
      const emittedStdout = emitIntakeJson(tmpDir, bounded);
      assert.ok(
        Buffer.byteLength(emittedStdout, "utf8") <= CLI_INTAKE_MAX_JSON_BYTES,
        `Emitted degraded+preResolved stdout exceeded ${CLI_INTAKE_MAX_JSON_BYTES}B`,
      );
      const emittedObj = parseJsonObj(emittedStdout);
      assert.equal(emittedObj.ok, true);
      assert.equal(emittedObj.intakeDegraded, true);
      assert.equal(emittedObj.notes, undefined);
      const emittedWarns = Array.isArray(emittedObj.warnings)
        ? emittedObj.warnings.filter((w): w is string => typeof w === "string")
        : [];
      assert.ok(
        emittedWarns.some((w) => w.startsWith("[intake-degraded]") && w.includes("get_sidebar")),
      );
      assert.ok(
        emittedWarns.some(
          (w) =>
            w.startsWith("[red-text-probe-degraded]") &&
            w.includes("red_text_probe failed") &&
            w.includes("pob2 audit"),
        ),
      );
      assert.ok(
        emittedWarns.some((w) => w.startsWith("[RED-TEXT-GATE") && w.includes("abcdef123456")),
      );

      // 3. Even when heavy items push trimIntakeWarningsForBudget to minimum tier, all pinned alerts survive.
      const tightBounded = enforceCliIntakeByteBudget(
        {
          ...bounded,
          items: {
            coreSlotCount: 9,
            missingCoreSlots: [],
            slots: buildMockItems(true).map((it) => ({
              slot: it.slot,
              name: it.name,
              nameZh: it.nameZh,
            })),
          },
        },
        CLI_INTAKE_MAX_JSON_BYTES,
      );
      const tightStdout = emitIntakeJson(tmpDir, tightBounded);
      assert.ok(Buffer.byteLength(tightStdout, "utf8") <= CLI_INTAKE_MAX_JSON_BYTES);
      const tightObj = parseJsonObj(tightStdout);
      const tightWarns = Array.isArray(tightObj.warnings)
        ? tightObj.warnings.filter((w): w is string => typeof w === "string")
        : [];
      assert.ok(tightWarns.some((w) => w.startsWith("[intake-degraded]")));
      assert.ok(tightWarns.some((w) => w.startsWith("[red-text-probe-degraded]")));
      assert.ok(tightWarns.some((w) => w.startsWith("[RED-TEXT-GATE")));
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("drops bulky loadExtras (650 droppedNodeIds, droppedItems, engineWarnings) and trims items before warnings while keeping all pinned alerts", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-intake-extras-budget-"));
    try {
      const intakeDegradedWarn =
        "[intake-degraded] Build loaded into slot 'main' (rev 2), but composite intake failed (simulated get_sidebar crash); run 'pob2 diagnose' to retry.";
      const redTextGateWarn =
        "[RED-TEXT-GATE] 1 core red-text lines unconfirmed (gateKey=abcdef123456; see pob2 audit)";

      // 1. 650 droppedNodeIds + droppedItems + engineWarnings + 3 pinned alerts (> 8 KB raw).
      const bloatedExtrasPayload: Record<string, unknown> = {
        ok: true,
        game: "poe2",
        redTextGate: { required: false, coreCount: 0, gateKey: null, state: "CLEAR" },
        loaded: true,
        intake: true,
        intakeDegraded: true,
        target: "main",
        sourceKind: "xml",
        sourceLabel: "heavy_extras.xml",
        rev: 2,
        buildInfo: { className: "Witch", ascendClassName: "Stormweaver", level: 94 },
        disconnectedNodesDropped: 650,
        requestedNodeCount: 750,
        loadedNodeCount: 100,
        droppedNodeIds: Array.from({ length: 650 }, (_, i) => 10_000 + i),
        droppedItems: [{ slot: "Ring 1", raw: "dropped-item-text ".repeat(350) }],
        engineWarnings: ["engine-warning-detail ".repeat(300)],
        mainOutputShield: "guard",
        warnings: [intakeDegradedWarn, RED_TEXT_PROBE_DEGRADED_WARNING, redTextGateWarn],
      };
      assert.ok(Buffer.byteLength(JSON.stringify(bloatedExtrasPayload, null, 2), "utf8") > 7_500);

      const bounded = enforceCliIntakeByteBudget(bloatedExtrasPayload, CLI_INTAKE_MAX_JSON_BYTES);
      const emitted = emitIntakeJson(tmpDir, bounded);
      const emittedBytes = Buffer.byteLength(emitted, "utf8");
      assert.ok(
        emittedBytes <= CLI_INTAKE_MAX_JSON_BYTES,
        `Expected extras-trimmed stdout <= ${CLI_INTAKE_MAX_JSON_BYTES}B, got ${emittedBytes}B`,
      );
      const obj = parseJsonObj(emitted);
      assert.equal(obj.droppedNodeIds, undefined);
      assert.equal(obj.droppedItems, undefined);
      assert.equal(obj.engineWarnings, undefined);
      const warns = Array.isArray(obj.warnings)
        ? obj.warnings.filter((w): w is string => typeof w === "string")
        : [];
      assert.ok(warns.some((w) => w.startsWith("[intake-degraded]")));
      assert.ok(warns.some((w) => w.startsWith("[red-text-probe-degraded]")));
      assert.ok(warns.some((w) => w.startsWith("[RED-TEXT-GATE")));

      // 2. Extreme budget fallback still retains compact pinned prefixes rather than wiping warnings.
      const extreme = enforceCliIntakeByteBudget(bloatedExtrasPayload, 420);
      const extremeWarns = Array.isArray(extreme.warnings)
        ? extreme.warnings.filter((w): w is string => typeof w === "string")
        : [];
      assert.ok(extremeWarns.some((w) => w.startsWith("[intake-degraded]")));
      assert.ok(extremeWarns.some((w) => w.startsWith("[red-text-probe-degraded]")));
      assert.ok(extremeWarns.some((w) => w.startsWith("[RED-TEXT-GATE")));

      // 3. Oversized items trim before non-pinned warnings when space permits after item compaction.
      const itemHeavyPayload: Record<string, unknown> = {
        ok: true,
        game: "poe2",
        redTextGate: { required: false, coreCount: 0, gateKey: null, state: "CLEAR" },
        loaded: true,
        intake: true,
        target: "main",
        panel: { dps: 100000, totalEhp: 40000 },
        items: {
          coreSlotCount: 9,
          missingCoreSlots: [],
          slots: buildMockItems(true).map((it) => ({
            slot: it.slot,
            name: it.name,
            nameZh: it.nameZh,
          })),
        },
        warnings: ["info-warn-1", "info-warn-2", "info-warn-3", "info-warn-4"],
      };
      const itemBounded = enforceCliIntakeByteBudget(itemHeavyPayload, CLI_INTAKE_MAX_JSON_BYTES);
      const itemStdout = emitIntakeJson(tmpDir, itemBounded);
      assert.ok(Buffer.byteLength(itemStdout, "utf8") <= CLI_INTAKE_MAX_JSON_BYTES);
      const itemObj = parseJsonObj(itemStdout);
      assert.deepEqual(itemObj.warnings, [
        "info-warn-1",
        "info-warn-2",
        "info-warn-3",
        "info-warn-4",
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rethrows POE2-INVALID-ARGS inside load --intake instead of degrading to ok=true", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-intake-invalid-args-"));
    const faults: FaultControls = {
      failSidebar: false,
      failRedTextProbe: false,
      longItemNames: false,
      longChineseWarnings: false,
    };
    const spawner = createFaultableSpawner(faults);
    class InvalidArgsIntakeBridgeClient extends BridgeClient {
      override async callRaw(
        method: string,
        params: Readonly<Record<string, unknown>> = {},
        timeoutMs?: number,
      ): Promise<Record<string, unknown>> {
        if (method === "get_sidebar") {
          throw new AppError(
            "POE2-INVALID-ARGS",
            "InvalidArgs",
            "simulated invalid intake parameter",
            { exitCode: EXIT_CODES.INVALID_ARGS },
          );
        }
        return super.callRaw(method, params, timeoutMs);
      }
    }
    const factory: BridgeClientFactory = (slotName) =>
      new InvalidArgsIntakeBridgeClient({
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
      const xmlFile = path.join(tmpDir, "invalid_args.xml");
      fs.writeFileSync(xmlFile, SAMPLE_XML, "utf8");

      const cap = await captureCli(["load", xmlFile, "--intake", "--json"], cliOpts);
      assert.equal(cap.code, EXIT_CODES.INVALID_ARGS, cap.stdout + cap.stderr);
      assert.equal(cap.stderr, "");
      const obj = parseJsonObj(cap.stdout);
      assert.equal(obj.ok, false);
      assert.equal(obj.code, "POE2-INVALID-ARGS");
      assert.equal(obj.intakeDegraded, undefined);
      assert.match(String(obj.error), /simulated invalid intake parameter/);
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
