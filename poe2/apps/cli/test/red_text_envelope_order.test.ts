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
import { normalizeCliEnvelope } from "../src/cli/output.js";
import { captureCli } from "./support/cli.js";

const HYPOTHETICAL_LABEL = "[用户假设推演，非 PoB2 原生实算]";

const FOX_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Warrior" ascendClassName="Titan" />
  <Notes>Top-of-JSON redTextGate test</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

interface MockSessionState {
  level: number;
  customMods: string;
  xml: string;
  snaps: Map<string, { level: number; customMods: string }>;
  snapSeq: number;
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function handleOrderMockRpc(
  st: MockSessionState,
  method: string,
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (method === "version")
    return { pobVersion: "0.23.1", bridge: "2.0.0", caps: { cowSnapshot: true } };
  if (method === "import_code") {
    st.xml = shareCodeToXml(typeof params.code === "string" ? params.code : "");
    return { ok: true };
  }
  if (method === "export_code") return { code: xmlToShareCode(st.xml) };
  if (method === "get_build_info") {
    return {
      level: st.level,
      classId: 6,
      className: "Warrior",
      ascendClassName: "Titan",
      treeVersion: "0_5",
      pointsUsed: 2,
      pointsTotal: 120,
      ascUsed: 8,
    };
  }
  if (method === "get_stats") {
    const lifeBonus = st.customMods.includes("+500") ? 500 : 0;
    return {
      stats: {
        CombinedDPS: 120_000 + (st.level - 92) * 3000,
        TotalDPS: 120_000 + (st.level - 92) * 3000,
        TotalEHP: 30_000 + lifeBonus * 5,
        Life: 3100 + lifeBonus,
        EnergyShield: 0,
        Mana: 400,
        Spirit: 100,
        SpiritUnreserved: 40,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 30,
      },
    };
  }
  if (method === "get_notes") return { notes: "Test notes" };
  if (method === "list_items") return { slots: [], items: [] };
  if (method === "list_skills") return { mainSocketGroup: 1, groups: [] };
  if (method === "list_config") return { sections: [], inputs: { customMods: st.customMods } };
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
        Chaos: { final: 30, total: 30, cap: 75 },
      },
      bondedRunes: {
        ascendClassName: "Titan",
        isShaman: false,
        canUseBonded: false,
        affectedItemCount: 0,
        affectedItems: [],
      },
      weaponSetSwapAudit: { checked: false },
    };
  }
  if (method === "red_text_probe") {
    return {
      game: "poe2",
      activeWeaponSet: 1,
      canUseBonded: false,
      items: [
        {
          slot: "Body Armour",
          itemId: 10,
          itemName: "Morior Invictus",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "{rune}Bonded: +5% to Quality of all Skills",
          extraFragment: "Bonded: +5% to Quality of all Skills",
          parseFailure: "extra",
        },
        {
          slot: "Gloves",
          itemId: 11,
          itemName: "Hateforge",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          weaponSet: null,
          inWeaponSetActive: true,
          line: "Bonded: 20% reduced Slowing Potency of Debuffs on You",
          extraFragment: "20% reduced Slowing Potency of Debuffs on You",
          parseFailure: "extra",
        },
      ],
      passives: [],
      customMods: [],
      unsimulatedSkills: [],
      foxIdolUnsimulated: [
        {
          slot: "Body Armour",
          itemId: 10,
          itemName: "Morior Invictus",
          rarity: "UNIQUE",
          idolRunes: ["Fox Idol"],
          bondedLines: ["Bonded: +5% to Quality of all Skills"],
          enablerDetected: true,
        },
      ],
    };
  }
  if (method === "eval_honest_dehydration")
    return { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0 };
  if (method === "set_build_field" && params.field === "level") {
    st.level = typeof params.value === "number" ? params.value : st.level;
    return { ok: true };
  }
  if (method === "set_config" && params.var === "customMods") {
    const next = typeof params.value === "string" ? params.value : "";
    const changed = next !== st.customMods;
    st.customMods = next;
    return { ok: true, changed };
  }
  if (method === "set_custom_mods") {
    const next = typeof params.text === "string" ? params.text : "";
    const changed = next !== st.customMods;
    st.customMods = next;
    return { ok: true, changed, noOp: !changed };
  }
  if (method === "cow_snapshot") {
    st.snapSeq += 1;
    const snapId = `snap-${st.snapSeq}`;
    st.snaps.set(snapId, { level: st.level, customMods: st.customMods });
    return { snapId };
  }
  if (method === "cow_restore") {
    const snap = st.snaps.get(String(params.snapId ?? ""));
    if (snap !== undefined) {
      st.level = snap.level;
      st.customMods = snap.customMods;
    }
    return { ok: true };
  }
  if (method === "cow_drop") {
    st.snaps.delete(String(params.snapId ?? ""));
    return { ok: true };
  }
  return { ok: true };
}

function createOrderMockSpawner(): BridgeChildSpawner {
  return () => {
    const st: MockSessionState = {
      level: 92,
      customMods: "",
      xml: FOX_BUILD_XML,
      snaps: new Map(),
      snapSeq: 0,
    };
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
            const p = isRecord(parsed.params) ? parsed.params : {};
            stdout.write(
              `${JSON.stringify({ id: parsed.id, ok: true, result: handleOrderMockRpc(st, parsed.method, p) })}\n`,
            );
          }
        }
        idx = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(`${JSON.stringify({ event: "hello", data: { pobVersion: "0.23.1" } })}\n`);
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
}

describe("CLI — top-of-JSON redTextGate order, anti-self-ack banners/prompts, and configKey customMods stamp", () => {
  it("normalizeCliEnvelope places redTextGate immediately after ok and game", () => {
    const out = normalizeCliEnvelope({
      summary: { life: 3000 },
      ok: true,
      redTextGate: { required: true, coreCount: 1, gateKey: "1234567890ab" },
      game: "poe2",
      findings: [],
    });
    assert.deepEqual(Object.keys(out), ["ok", "game", "redTextGate", "summary", "findings"]);

    const plain = normalizeCliEnvelope({ summary: { life: 3000 } });
    assert.deepEqual(Object.keys(plain), ["ok", "game", "summary"]);

    const protoPayload: unknown = JSON.parse(
      '{"__proto__":{"polluted":true},"summary":{"life":1}}',
    );
    const safeOut = normalizeCliEnvelope(isRecord(protoPayload) ? protoPayload : {});
    assert.equal(Object.hasOwn(safeOut, "__proto__"), false);
    assert.equal(Object.getPrototypeOf(safeOut), Object.prototype);
    assert.deepEqual(Object.keys(safeOut), ["ok", "game", "summary"]);
  });

  it("emits redTextGate on lines 4-8 of diagnose/audit JSON, strips --red-text-ack from confirmPrompts, hardens banner/warning, and stamps configKey customMods", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-redtext-order-"));
    const spawner = createOrderMockSpawner();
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
      const cliOpts = { runtimeDir: tmpDir, cwd: tmpDir, env: { POB2_RUNTIME_DIR: tmpDir } };
      const xmlPath = path.join(tmpDir, "titan.xml");
      fs.writeFileSync(xmlPath, FOX_BUILD_XML, "utf8");
      assert.equal((await captureCli(["load", xmlPath, "--json"], cliOpts)).code, 0);

      // 1st read-only Markdown banner warns against running downstream optimization or self-filling --red-text-ack.
      const diagMd = await captureCli(["diagnose"], cliOpts);
      assert.equal(diagMd.code, 0);
      assert.ok(diagMd.stdout.includes("未获用户明确回复前严禁跑下游优化或自填 `--red-text-ack`"));
      assert.ok(diagMd.stdout.includes("gateKey=`"));

      for (const cmd of [
        ["diagnose", "--json"],
        ["audit", "--json"],
      ] as const) {
        const cap = await captureCli([...cmd], cliOpts);
        assert.equal(cap.code, 0, cap.stderr);
        const lines = cap.stdout.trim().split(/\r?\n/);
        assert.equal(lines[1]?.trim(), '"ok": true,');
        assert.equal(lines[2]?.trim(), '"game": "poe2",');
        assert.equal(lines[3]?.trim(), '"redTextGate": {');
        assert.ok(lines.slice(3, 8).some((l) => l.includes('"gateKey"')));

        const obj = parseJsonObj(cap.stdout);
        assert.ok(isRecord(obj.redTextGate));
        assert.equal(obj.redTextGate.bannerFolded, true);
        const unsup =
          cmd[0] === "diagnose" && isRecord(obj.audit) && isRecord(obj.audit.unsupportedMods)
            ? obj.audit.unsupportedMods
            : isRecord(obj.unsupportedMods)
              ? obj.unsupportedMods
              : {};
        const prompts = isUnknownArray(unsup.confirmPrompts)
          ? unsup.confirmPrompts.filter((p): p is string => typeof p === "string")
          : [];
        assert.equal(prompts.length, 2);
        for (const p of prompts) {
          assert.ok(!p.includes("--red-text-ack"), `Unexpected --red-text-ack in prompt: ${p}`);
        }
      }

      // Unacked downstream what-if blocks with exit 2 and RED_TEXT_GATE_REQUIRED.
      const blockedCfg = await captureCli(
        [
          "what-if",
          "config",
          "--config-key",
          "customMods",
          "--config-value",
          "+500 to maximum Life",
          "--json",
        ],
        cliOpts,
      );
      assert.equal(blockedCfg.code, 2, blockedCfg.stderr);
      const blockedObj = parseJsonObj(blockedCfg.stdout);
      assert.equal(blockedObj.code, "RED_TEXT_GATE_REQUIRED");
      const gateKey =
        isRecord(blockedObj.details) && typeof blockedObj.details.gateKey === "string"
          ? blockedObj.details.gateKey
          : "";
      assert.equal(gateKey.length, 12);

      // With --autonomous, downstream what-if executes with NEEDS-IN-GAME-CHECK warning and stamps hypothetical.
      const wiCfg = await captureCli(
        [
          "what-if",
          "config",
          "--config-key",
          "customMods",
          "--config-value",
          "+500 to maximum Life",
          "--autonomous",
          "--json",
        ],
        cliOpts,
      );
      assert.equal(wiCfg.code, 0, wiCfg.stderr);
      const wiObj = parseJsonObj(wiCfg.stdout);
      assert.equal(wiObj.hypothetical, true);
      assert.equal(wiObj.label, HYPOTHETICAL_LABEL);
      const warns = isUnknownArray(wiObj.warnings)
        ? wiObj.warnings.filter((w): w is string => typeof w === "string")
        : [];
      assert.ok(
        warns.some(
          (w) => w.includes("[RED-TEXT-GATE: AUTONOMOUS]") && w.includes("NEEDS-IN-GAME-CHECK"),
        ),
        `Unexpected warnings: ${JSON.stringify(warns)}`,
      );

      // Variants with configKey: "customMods" stamp both matching variant and top-level once acknowledged.
      const varSpec = JSON.stringify([
        { level: 93 },
        { configKey: "customMods", configValue: "+500 to maximum Life" },
      ]);
      const varCap = await captureCli(
        ["--red-text-ack", gateKey, "what-if", "apply", "--variants", varSpec, "--json"],
        cliOpts,
      );
      assert.equal(varCap.code, 0, varCap.stderr);
      const varObj = parseJsonObj(varCap.stdout);
      assert.equal(varObj.hypothetical, true);
      assert.equal(varObj.label, HYPOTHETICAL_LABEL);
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
