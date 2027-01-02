// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import {
  buildCompactIntakePayload,
  diagnoseBuild,
  parseDiagnoseIncludeSections,
} from "@pob4agents/analyzer";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { formatLoadIntakeMarkdown } from "../src/cli/commands/builds/intake_format.js";
import { startDaemonServer } from "../src/daemon/server.js";
import { captureCli } from "./support/cli.js";

const INTAKE_MAX_JSON_BYTES = 5_500;

const INTAKE_TEST_XML = `<?xml version="1.0" encoding="UTF-8"?>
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

const MOCK_ITEMS = [
  {
    id: 1,
    slot: "Weapon 1",
    name: "Storm Pillar",
    baseName: "Crackling Quarterstaff",
    rarity: "RARE",
    type: "Quarterstaff",
    raw: "Rarity: RARE\nStorm Pillar\nCrackling Quarterstaff\nRune: Greater Iron Rune\n{enchant}{rune}+25% increased Physical Damage\n+120 to maximum Mana\n",
  },
  {
    id: 2,
    slot: "Helmet",
    name: "Pale Sovereign's Demand",
    nameZh: "苍白王谕",
    baseName: "Kamasan Tiara",
    rarity: "UNIQUE",
    type: "Helmet",
    raw: "Rarity: UNIQUE\nPale Sovereign's Demand\nKamasan Tiara\nRunic Ward: 420\n{enchant}+15% to Fire Resistance\nGrants Elemental Affinity for each equipped Elemental item\n",
  },
  {
    id: 3,
    slot: "Body Armour",
    name: "Aegis Shroud",
    baseName: "Vile Robe",
    rarity: "RARE",
    type: "Body Armour",
    raw: "Rarity: RARE\nAegis Shroud\nVile Robe\nRunic Ward: 680\nRune: Desert Rune\n{rune}+12% to Fire Resistance\n+42 to Spirit\n",
  },
  {
    id: 4,
    slot: "Gloves",
    name: "Spark Grip",
    baseName: "Intricate Gloves",
    rarity: "RARE",
    type: "Gloves",
    raw: "Rarity: RARE\nSpark Grip\nIntricate Gloves\n+30% to Cold Resistance\n",
  },
  {
    id: 5,
    slot: "Boots",
    name: "Gale Stride",
    baseName: "Velvet Slippers",
    rarity: "RARE",
    type: "Boots",
    raw: "Rarity: RARE\nGale Stride\nVelvet Slippers\n+30% increased Movement Speed\n",
  },
  {
    id: 6,
    slot: "Amulet",
    name: "Tempest Locket",
    baseName: "Solar Amulet",
    rarity: "RARE",
    type: "Amulet",
    raw: "Rarity: RARE\nTempest Locket\nSolar Amulet\n{enchant}Allocates Spaghettification\n+45 to Spirit\n",
  },
  {
    id: 7,
    slot: "Ring 1",
    name: "Volt Band",
    baseName: "Sapphire Ring",
    rarity: "RARE",
    type: "Ring",
    raw: "Rarity: RARE\nVolt Band\nSapphire Ring\n+35% to Lightning Resistance\n",
  },
  {
    id: 8,
    slot: "Ring 2",
    name: "Cinder Loop",
    baseName: "Ruby Ring",
    rarity: "RARE",
    type: "Ring",
    raw: "Rarity: RARE\nCinder Loop\nRuby Ring\n+35% to Fire Resistance\n",
  },
  {
    id: 9,
    slot: "Belt",
    name: "Warden Sash",
    baseName: "Utility Belt",
    rarity: "RARE",
    type: "Belt",
    raw: "Rarity: RARE\nWarden Sash\nUtility Belt\n+95 to maximum Life\n",
  },
];

const MOCK_SLOTS = [
  ...MOCK_ITEMS.map((it) => ({ name: it.slot, selItemId: it.id, shown: true })),
  { name: "Weapon 2", selItemId: 0, shown: true },
];

function handleIntakeMockRpc(
  method: string,
  _params: Readonly<Record<string, unknown>>,
  buildCode: string,
  counts: Map<string, number>,
): Record<string, unknown> {
  counts.set(method, (counts.get(method) ?? 0) + 1);
  if (method === "import_code") {
    return { ok: true, className: "Witch", ascendClassName: "Stormweaver", level: 94 };
  }
  if (method === "export_code") return { code: buildCode };
  if (method === "save_xml") return { xml: INTAKE_TEST_XML };
  if (method === "get_build_info") {
    return { className: "Witch", ascendClassName: "Stormweaver", level: 94, treeVersion: "1_0" };
  }
  if (method === "get_build_header") return { ok: true };
  if (method === "get_sidebar") {
    return {
      warnings: ["hideout_token=supersecret999 POESESSID=abcdef0123456789abcdef0123456789"],
    };
  }
  if (method === "get_notes") {
    return { text: "Test notes with POESESSID=deadbeef0123456789abcdef01234567" };
  }
  if (method === "get_engine_diagnostics") {
    return {
      ok: true,
      game: "poe2",
      runicWardModel: { active: true, status: "current", method: "probe" },
    };
  }
  if (method === "get_weapon_set_state") {
    return {
      activeWeaponSet: 1,
      skillWeaponSets: [{ index: 1, set1: true, set2: false }],
    };
  }
  if (method === "get_stats") {
    return {
      stats: {
        CombinedDPS: 185000,
        TotalEHP: 54000,
        Life: 2300,
        EnergyShield: 2900,
        Mana: 4100,
        Ward: 1100,
        Spirit: 180,
        SpiritUnreserved: 50,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 35,
        PhysicalMaximumHitTaken: 9800,
        FireMaximumHitTaken: 21000,
        ColdMaximumHitTaken: 21000,
        LightningMaximumHitTaken: 21000,
        ChaosMaximumHitTaken: 8600,
        Str: 80,
        ReqStr: 112,
        Dex: 120,
        ReqDex: 100,
        Int: 260,
        ReqInt: 210,
      },
    };
  }
  if (method === "list_items") return { slots: MOCK_SLOTS, items: MOCK_ITEMS, activeItemSetId: 1 };
  if (method === "list_skills") {
    return {
      mainSocketGroup: 1,
      groups: [
        {
          index: 1,
          enabled: true,
          slot: "Body Armour",
          label: "Spark",
          gems: [
            { nameSpec: "Spark", level: 20, quality: 20, enabled: true, support: false },
            { nameSpec: "Arcane Tempo", level: 20, quality: 0, enabled: true, support: true },
            { nameSpec: "Lightning Mastery", level: 20, quality: 0, enabled: true, support: true },
          ],
        },
        {
          index: 2,
          enabled: true,
          label: "Archmage",
          gems: [{ nameSpec: "Archmage", level: 20, quality: 20, enabled: true, support: false }],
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
      spirit: {
        total: 180,
        unreserved: 50,
        demanded: 130,
        overloaded: false,
        reservations: [
          { groupIndex: 2, name: "Archmage", reservedFlat: 100 },
          { groupIndex: 3, name: "Clarity", reservedFlat: 30 },
        ],
      },
      weaponSetSwapAudit: { ws2Populated: false, activeWeaponSet: 1 },
    };
  }
  if (method === "eval_honest_dehydration") {
    return {
      dpsInflationRatio: 1.54,
      ehpInflationRatio: 1.35,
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

function createIntakeMockSpawner(counts: Map<string, number>): BridgeChildSpawner {
  const buildCode = xmlToShareCode(INTAKE_TEST_XML);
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
            const result = handleIntakeMockRpc(method, params, buildCode, counts);
            stdout.write(`${JSON.stringify({ id: req.id, ok: true, result })}\n`);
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

describe("load --intake and diagnose --include composite triage", () => {
  it("validates diagnose --include subsets and rejects empty/unknown/prototype values with POE2-INVALID-ARGS", async () => {
    assert.deepEqual(parseDiagnoseIncludeSections(undefined), []);
    assert.deepEqual(parseDiagnoseIncludeSections("items"), ["items"]);
    assert.deepEqual(parseDiagnoseIncludeSections(" Spirit , ITEMS , items "), ["items", "spirit"]);
    assert.deepEqual(parseDiagnoseIncludeSections("skills,spirit,items"), [
      "items",
      "skills",
      "spirit",
    ]);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-include-err-"));
    try {
      const cliOpts = {
        runtimeDir: tmpDir,
        cwd: tmpDir,
        env: { POB2_RUNTIME_DIR: tmpDir, POB2_OFFLINE: "1", POB2_NO_CHANGELOG_NOTICE: "1" },
      };
      for (const bad of [
        "",
        "items,",
        ",spirit",
        "tree",
        "items,bogus",
        "__proto__",
        "constructor",
      ]) {
        const cap = await captureCli(["diagnose", "--include", bad, "--json"], cliOpts);
        assert.equal(cap.code, 1, `Expected exit 1 for --include '${bad}', got ${cap.code}`);
        assert.equal(cap.stderr, "", `--json stderr must be silent for --include '${bad}'`);
        const obj = parseJsonObj(cap.stdout);
        assert.equal(obj.ok, false);
        assert.equal(obj.code, "POE2-INVALID-ARGS");
        assert.match(String(obj.error), /items, skills, spirit/);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs load --intake in one pass reusing baseline mainOutput, keeps JSON <=5.5KB, redacts tokens, and preserves RedTextGate + Pale Sovereign affinity", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-intake-live-"));
    const counts = new Map<string, number>();
    const spawner = createIntakeMockSpawner(counts);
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
      const xmlFile = path.join(tmpDir, "intake.xml");
      fs.writeFileSync(xmlFile, INTAKE_TEST_XML, "utf8");

      // 1. Single-shot `load <src> --intake --json`
      counts.clear();
      const intakeJson = await captureCli(["load", xmlFile, "--intake", "--json"], cliOpts);
      assert.equal(intakeJson.code, 0, intakeJson.stdout + intakeJson.stderr);
      assert.equal(intakeJson.stderr, "", "load --intake --json must keep stderr silent");

      // Single-pass mainOutput reuse invariants: no duplicate get_stats / list_items / list_skills / red_text_probe / get_spirit_breakdown
      assert.equal(counts.get("get_stats"), 1, `get_stats called ${counts.get("get_stats")}x`);
      assert.equal(counts.get("get_engine_diagnostics"), 1);
      assert.equal(counts.get("list_items"), 1);
      assert.equal(counts.get("list_skills"), 1);
      assert.equal(counts.get("deep_audit_probe"), 1);
      assert.equal(counts.get("eval_honest_dehydration"), 1);
      assert.equal(counts.get("red_text_probe"), 1);
      assert.equal(counts.get("get_spirit_breakdown") ?? 0, 0);

      // Compact payload <= 5.5 KB + clean token redaction
      const rawJsonBytes = Buffer.byteLength(intakeJson.stdout, "utf8");
      assert.ok(
        rawJsonBytes <= INTAKE_MAX_JSON_BYTES,
        `load --intake --json exceeded ${INTAKE_MAX_JSON_BYTES}B: got ${rawJsonBytes}B`,
      );
      assert.equal(intakeJson.stdout.includes("supersecret999"), false);
      assert.equal(intakeJson.stdout.includes("abcdef0123456789"), false);
      assert.equal(intakeJson.stdout.includes("deadbeef01234567"), false);

      const obj = parseJsonObj(intakeJson.stdout);
      assert.deepEqual(Object.keys(obj).slice(0, 3), ["ok", "game", "redTextGate"]);
      assert.equal(obj.loaded, true);
      assert.equal(obj.intake, true);

      // RedTextGate is populated & BLOCKED (never skipped!)
      assert.ok(isRecord(obj.redTextGate));
      assert.equal(obj.redTextGate.required, true);
      assert.equal(obj.redTextGate.state, "BLOCKED");
      const gateKey = String(obj.redTextGate.gateKey);
      assert.equal(gateKey.length, 12);

      // Panel has Pinnacle dehydrated DPS/EHP + pools + resists + Str attribute deficit
      assert.ok(isRecord(obj.panel));
      assert.equal(obj.panel.dps, 185000);
      assert.equal(obj.panel.pinnacleDps, 120000);
      assert.equal(obj.panel.pinnacleEhp, 40000);
      assert.equal(obj.panel.life, 2300);
      assert.equal(obj.panel.energyShield, 2900);
      assert.equal(obj.panel.mana, 4100);
      assert.equal(obj.panel.spiritUnreserved, 50);
      assert.ok(isRecord(obj.panel.attrDeficits) && isRecord(obj.panel.attrDeficits.Str));
      assert.equal(obj.panel.attrDeficits.Str.deficit, -32);

      // Items section has 9 core slots, 2H Weapon 2 occupied, {enchant}, {rune}, and Runic Ward
      assert.ok(isRecord(obj.items));
      assert.equal(obj.items.coreSlotCount, 9);
      assert.deepEqual(obj.items.missingCoreSlots, []);
      assert.deepEqual(obj.items.occupiedBy2H, ["Weapon 2"]);
      assert.equal(obj.items.runicWardActive, true);
      assert.equal(obj.items.runicWardModelStatus, "current");
      const itemSlots = Array.isArray(obj.items.slots) ? obj.items.slots : [];
      const amulet = itemSlots.find((s) => isRecord(s) && s.slot === "Amulet");
      assert.ok(isRecord(amulet) && Array.isArray(amulet.enchants));
      assert.ok(amulet.enchants.includes("Allocates Spaghettification"));
      const weapon = itemSlots.find((s) => isRecord(s) && s.slot === "Weapon 1");
      assert.ok(isRecord(weapon) && Array.isArray(weapon.runes) && weapon.runes.length > 0);
      const body = itemSlots.find((s) => isRecord(s) && s.slot === "Body Armour");
      assert.ok(isRecord(body) && body.runicWard === 680);

      // Skills & Spirit sections
      assert.ok(isRecord(obj.skills) && isRecord(obj.skills.mainGroup));
      assert.equal(obj.skills.mainSocketGroup, 1);
      assert.ok(isRecord(obj.spirit));
      assert.equal(obj.spirit.total, 180);
      assert.equal(obj.spirit.reserved, 130);
      assert.equal(obj.spirit.unreserved, 50);
      assert.ok(Array.isArray(obj.spirit.reservations) && obj.spirit.reservations.length === 2);

      // Pale Sovereign's Demand / 苍白王谕 affinity summary present
      assert.ok(isRecord(obj.affinity));
      assert.equal(obj.affinity.hasPaleSovereign, true);

      // Downstream red-text gate is still enforced after load --intake
      const blockedCheck = await captureCli(["tree", "rank-wheels", "--json"], cliOpts);
      assert.equal(blockedCheck.code, 2);
      assert.equal(parseJsonObj(blockedCheck.stdout).code, "RED_TEXT_GATE_REQUIRED");

      // 2a. Default unacked Markdown mode for `load --intake`: preserves blocking warning,
      //     hides raw gateKey hash and any --red-text-ack copy-paste snippet.
      const intakeUnackedMd = await captureCli(["load", xmlFile, "--intake"], cliOpts);
      assert.equal(intakeUnackedMd.code, 0, intakeUnackedMd.stderr);
      assert.ok(intakeUnackedMd.stdout.includes("**[RED-TEXT-GATE]**"));
      assert.ok(intakeUnackedMd.stdout.includes("核心红字/未模拟机制"));
      assert.ok(intakeUnackedMd.stdout.includes("严禁推进下游优化"));
      assert.equal(intakeUnackedMd.stdout.includes(gateKey), false);
      assert.equal(intakeUnackedMd.stdout.includes("gateKey"), false);
      assert.equal(intakeUnackedMd.stdout.includes("--red-text-ack"), false);

      // 2b. Markdown mode for `load --intake` (with --red-text-ack): still hides raw gateKey
      const intakeMd = await captureCli(
        ["--red-text-ack", gateKey, "load", xmlFile, "--intake"],
        cliOpts,
      );
      assert.equal(intakeMd.code, 0, intakeMd.stderr);
      assert.ok(intakeMd.stdout.includes("[RED-TEXT-GATE: ACKNOWLEDGED]"));
      assert.equal(intakeMd.stdout.includes(gateKey), false);
      assert.equal(intakeMd.stdout.includes("gateKey"), false);
      assert.equal(intakeMd.stdout.includes("--red-text-ack"), false);
      assert.ok(intakeMd.stdout.includes("Pinnacle **120000**"));
      assert.ok(intakeMd.stdout.includes("Attr Deficits: Str 80/112 (-32)"));
      assert.ok(intakeMd.stdout.includes("苍白王谕"));
      assert.ok(intakeMd.stdout.includes("Runic Ward 680"));
      assert.ok(intakeMd.stdout.includes("{enchant} Allocates Spaghettification"));
      assert.ok(intakeMd.stdout.includes("#### Skills"));
      assert.ok(intakeMd.stdout.includes("#### Spirit"));

      // 3. `diagnose --include items,spirit` subset (omits skills, reuses single baseline mainOutput)
      counts.clear();
      const diagSub = await captureCli(
        ["diagnose", "--include", "items,spirit", "--json"],
        cliOpts,
      );
      assert.equal(diagSub.code, 0, diagSub.stdout + diagSub.stderr);
      assert.equal(diagSub.stderr, "");
      assert.equal(counts.get("get_stats"), 1);
      assert.equal(counts.get("list_items"), 1);
      assert.equal(counts.get("list_skills"), 1);
      assert.equal(counts.get("get_spirit_breakdown") ?? 0, 0);
      const diagSubObj = parseJsonObj(diagSub.stdout);
      assert.ok(isRecord(diagSubObj.items));
      assert.equal(diagSubObj.skills, undefined);
      assert.ok(isRecord(diagSubObj.spirit));

      // 4. `diagnose --include skills` Markdown mode
      const diagSkillsMd = await captureCli(["diagnose", "--include", "skills"], cliOpts);
      assert.equal(diagSkillsMd.code, 0, diagSkillsMd.stderr);
      assert.ok(diagSkillsMd.stdout.includes("#### Skills (main=#1, total=2)"));
      assert.equal(diagSkillsMd.stdout.includes("#### Core Gear"), false);
      assert.equal(diagSkillsMd.stdout.includes("#### Spirit ("), false);
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("redacts raw gateKey and --red-text-ack / red_text_ack across degraded, folded, finding, and projected intake Markdown paths", () => {
    const degradedUnfoldedMd = formatLoadIntakeMarkdown(
      {
        ok: true,
        game: "poe2",
        intakeDegraded: true,
        sourceKind: "xml",
        rev: 2,
        buildInfo: { className: "Witch", ascendClassName: "Stormweaver", level: 94 },
        redTextGate: {
          required: true,
          coreCount: 1,
          gateKey: "abcdef123456",
          state: "BLOCKED",
        },
        warnings: [
          "[RED-TEXT-GATE] 1 core red-text lines unconfirmed (gateKey=abcdef123456; see pob2 audit; pass --red_text_ack <gateKey> or red_text_ack abcdef123456 ONLY after explicit user reply)",
        ],
      },
      "main",
    );
    assert.ok(degradedUnfoldedMd.includes("**[RED-TEXT-GATE]**"));
    assert.equal(degradedUnfoldedMd.includes("下方红字清单"), false);
    assert.ok(degradedUnfoldedMd.includes("pob2 diagnose"));
    assert.ok(degradedUnfoldedMd.includes("see pob2 audit"));
    assert.equal(degradedUnfoldedMd.includes("abcdef123456"), false);
    assert.equal(degradedUnfoldedMd.includes("gateKey"), false);
    assert.equal(degradedUnfoldedMd.includes("--red-text-ack"), false);
    assert.equal(degradedUnfoldedMd.includes("red_text_ack"), false);

    const degradedFoldedMd = formatLoadIntakeMarkdown(
      {
        ok: true,
        game: "poe2",
        intakeDegraded: true,
        sourceKind: "xml",
        rev: 2,
        buildInfo: { className: "Witch", ascendClassName: "Stormweaver", level: 94 },
        redTextGate: {
          required: true,
          coreCount: 1,
          gateKey: "abcdef123456",
          bannerFolded: true,
        },
        warnings: [
          "[RED-TEXT-GATE] 1 core red-text lines unconfirmed (gateKey=abcdef123456; see pob2 audit; pass --red-text-ack <gateKey> ONLY after explicit user reply, never self-fill)",
        ],
      },
      "main",
    );
    assert.ok(degradedFoldedMd.includes("**[RED-TEXT-GATE]**"));
    assert.ok(degradedFoldedMd.includes("1 条核心红字未确认"));
    assert.equal(degradedFoldedMd.includes("abcdef123456"), false);
    assert.equal(degradedFoldedMd.includes("gateKey"), false);
    assert.equal(degradedFoldedMd.includes("--red-text-ack"), false);

    const findingMd = formatLoadIntakeMarkdown(
      {
        ok: true,
        game: "poe2",
        sourceKind: "xml",
        build: { className: "Witch", ascendClassName: "Stormweaver", level: 94 },
        panel: { dpsKey: "CombinedDPS", dps: 100000, totalEhp: 30000, life: 2000 },
        redTextGate: {
          required: true,
          coreCount: 1,
          gateKey: "fedcba654321",
          state: "BLOCKED",
        },
        findings: [
          {
            severity: "warning",
            category: "red_text_summary",
            message:
              "Detected 1 core suspect and 0 impactful PoB2 red-text / unsimulated modifier(s) (0 low-relevance, gateKey=fedcba654321); inspect audit.unsupportedMods before optimizing.",
          },
        ],
      },
      "main",
    );
    assert.ok(findingMd.includes("**[RED-TEXT-GATE]**"));
    assert.ok(findingMd.includes("(0 low-relevance)"));
    assert.equal(findingMd.includes("下方红字清单"), false);
    assert.equal(findingMd.includes("fedcba654321"), false);
    assert.equal(findingMd.includes("gateKey"), false);
    assert.equal(findingMd.includes("--red-text-ack"), false);
  });

  it("hides raw gateKey and --red-text-ack in non-JSON load --intake --section/--fields while keeping --json intact", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-intake-proj-"));
    const counts = new Map<string, number>();
    const spawner = createIntakeMockSpawner(counts);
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
      const xmlFile = path.join(tmpDir, "intake_proj.xml");
      fs.writeFileSync(xmlFile, INTAKE_TEST_XML, "utf8");

      const projJson = await captureCli(
        ["load", xmlFile, "--intake", "--fields", "panel.dps", "--json"],
        cliOpts,
      );
      assert.equal(projJson.code, 0, projJson.stdout + projJson.stderr);
      const projObj = parseJsonObj(projJson.stdout);
      assert.ok(isRecord(projObj.redTextGate));
      const gateKey = String(projObj.redTextGate.gateKey ?? "");
      assert.equal(gateKey.length, 12);

      for (const extraArgs of [
        ["--section", "panel"],
        ["--section", "findings,warnings"],
        ["--fields", "panel.dps,findings.message"],
      ] as const) {
        const projMd = await captureCli(["load", xmlFile, "--intake", ...extraArgs], cliOpts);
        assert.equal(projMd.code, 0, projMd.stdout + projMd.stderr);
        assert.ok(projMd.stdout.includes("### Projected View"));
        assert.equal(projMd.stdout.includes(gateKey), false, `leaked gateKey for ${extraArgs}`);
        assert.equal(
          projMd.stdout.includes("gateKey"),
          false,
          `leaked gateKey label for ${extraArgs}`,
        );
        assert.equal(
          projMd.stdout.includes("--red-text-ack"),
          false,
          `leaked --red-text-ack for ${extraArgs}`,
        );
        assert.equal(
          projMd.stdout.includes("red_text_ack"),
          false,
          `leaked red_text_ack for ${extraArgs}`,
        );
      }
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("progressively trims oversized intake payloads under maxBytes while preserving core envelope and panel", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-intake-budget-"));
    const counts = new Map<string, number>();
    const spawner = createIntakeMockSpawner(counts);
    const directClient = new BridgeClient({
      slotName: "budget-check",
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
    try {
      await directClient.start();
      await directClient.callRaw("import_code", { code: xmlToShareCode(INTAKE_TEST_XML) });
      const realDiag = await diagnoseBuild(directClient, {
        include: ["items", "skills", "spirit"],
      });
      const bloatedDiag = {
        ...realDiag,
        findings: Array.from({ length: 30 }, (_, i) => ({
          category: "audit",
          severity: "warning" as const,
          message: `finding-${i}-${"y".repeat(160)}`,
        })),
        warnings: Array.from({ length: 15 }, (_, i) => `warning-${i}-${"x".repeat(160)}`),
      };
      assert.ok(Buffer.byteLength(JSON.stringify(bloatedDiag), "utf8") > INTAKE_MAX_JSON_BYTES);
      const compact = buildCompactIntakePayload({
        loadResult: { target: "main", sourceKind: "xml", sourceLabel: "test.xml", rev: 1 },
        diagnoseResult: bloatedDiag,
        redTextGate: { required: false, coreCount: 0, gateKey: null, state: "CLEAR" },
        maxBytes: INTAKE_MAX_JSON_BYTES,
      });
      assert.ok(
        Buffer.byteLength(JSON.stringify(compact, null, 2), "utf8") <= INTAKE_MAX_JSON_BYTES,
        `Expected trimmed pretty JSON <= ${INTAKE_MAX_JSON_BYTES}B, got ${Buffer.byteLength(JSON.stringify(compact, null, 2), "utf8")}B`,
      );
      assert.equal(compact.ok, true);
      assert.ok(isRecord(compact.panel));

      const extremeSourceLabel = `https://example.invalid/builds/${"long-segment/".repeat(400)}`;
      const extremeCompact = buildCompactIntakePayload({
        loadResult: {
          target: "main",
          sourceKind: "url",
          sourceLabel: extremeSourceLabel,
          rev: 2,
        },
        diagnoseResult: bloatedDiag,
        redTextGate: { required: true, coreCount: 1, gateKey: "abcdef123456", state: "BLOCKED" },
        maxBytes: INTAKE_MAX_JSON_BYTES,
      });
      const extremeJson = JSON.stringify(extremeCompact, null, 2);
      assert.ok(
        Buffer.byteLength(extremeJson, "utf8") <= INTAKE_MAX_JSON_BYTES,
        `Expected overflow-guarded JSON <= ${INTAKE_MAX_JSON_BYTES}B, got ${Buffer.byteLength(extremeJson, "utf8")}B`,
      );
      const parsedExtreme = parseJsonObj(extremeJson);
      assert.equal(parsedExtreme.ok, true);
      assert.ok(isRecord(parsedExtreme.panel));
      assert.ok(isRecord(parsedExtreme.redTextGate));
      assert.ok(
        typeof parsedExtreme.sourceLabel === "string" && parsedExtreme.sourceLabel.length <= 80,
      );
    } finally {
      await directClient.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
