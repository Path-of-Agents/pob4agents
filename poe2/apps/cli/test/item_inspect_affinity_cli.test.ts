// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { auditBuildAffinities } from "@pob4agents/analyzer";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import { inspectItemText } from "@pob4agents/craft";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { loadAffinityCatalogAsset, loadCraftEngine } from "../src/assets/data_loader.js";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import {
  formatInspectMarkdown,
  serializeInspectionReport,
} from "../src/cli/commands/craft/format.js";
import { captureCli } from "./support/cli.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DIR = path.join(POE2_ROOT, "assets");

const PALE_RAW = [
  "Rarity: UNIQUE",
  "Pale Sovereign's Demand",
  "Diamond",
  "--------",
  "Item Level: 82",
  "--------",
  "Grants Lesser Molten Affinity",
  "Grants Greater Molten Affinity",
].join("\n");

const LIVE_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="92" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="1" />',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="40415" /></Tree>',
  '  <Items activeItemSet="1">',
  '    <Item id="1">',
  PALE_RAW,
  "    </Item>",
  '    <ItemSet id="1"><Slot name="Jewel 40415" itemId="1" /></ItemSet>',
  "  </Items>",
  "</PathOfBuilding2>",
].join("\n");

function createAffinityBuildSpawner(): BridgeChildSpawner {
  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    const fireItem = (id: number, name: string) => ({
      id,
      name,
      baseName: name,
      rarity: "RARE",
      type: "Armour",
      raw: `Rarity: RARE\n${name}\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance`,
    });

    const dispatch = (method: string): Record<string, unknown> => {
      switch (method) {
        case "load_code":
          return { ok: true };
        case "export_code":
          return { code: xmlToShareCode(LIVE_BUILD_XML) };
        case "save_xml":
          return { xml: LIVE_BUILD_XML };
        case "get_build_info":
          return {
            className: "Witch",
            ascendClassName: "Blood Mage",
            level: 92,
            treeVersion: "1_0",
          };
        case "list_items":
          return {
            slots: [
              { name: "Jewel 40415", selItemId: 1, shown: true },
              { name: "Weapon 1", selItemId: 2, shown: false },
              { name: "Weapon 1 Swap", selItemId: 3, shown: true },
              { name: "Helmet", selItemId: 4, shown: true },
              { name: "Body Armour", selItemId: 5, shown: true },
              { name: "Gloves", selItemId: 6, shown: true },
              { name: "Boots", selItemId: 7, shown: true },
            ],
            items: [
              {
                id: 1,
                name: "Pale Sovereign's Demand",
                baseName: "Diamond",
                rarity: "UNIQUE",
                type: "Jewel",
                raw: PALE_RAW,
              },
              fireItem(2, "Hidden WS1 Wand"),
              fireItem(3, "Active WS2 Staff"),
              fireItem(4, "Flame Crown"),
              fireItem(5, "Cinder Vest"),
              fireItem(6, "Ash Mitts"),
              fireItem(7, "Pyre Greaves"),
            ],
          };
        case "list_skills":
          return {
            mainSocketGroup: 1,
            groups: [
              {
                enabled: true,
                label: "Main",
                gems: [
                  { enabled: true, nameSpec: "Ember Fusillade" },
                  {
                    enabled: true,
                    nameSpec: "Rakiata's Flow",
                    skillId: "SupportRakiatasFlowPlayer",
                  },
                ],
              },
            ],
          };
        case "get_tree_state":
          return { allocatedNodes: [40415] };
        case "get_stats":
          return { stats: { CombinedDPS: 100000, TotalEHP: 50000 } };
        case "get_engine_diagnostics":
          return { ok: true };
        case "item_raw":
          return { raw: PALE_RAW };
        default:
          return {};
      }
    };

    stdin.on("data", (chunk: Buffer) => {
      buf += decoder.write(chunk);
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed)) {
            const id = typeof parsed.id === "number" ? parsed.id : 0;
            const method = typeof parsed.method === "string" ? parsed.method : "";
            stdout.write(`${JSON.stringify({ id, ok: true, result: dispatch(method) })}\n`);
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.26.0", bridge: "2.0.0" } })}\n`,
      );
    });

    const child: BridgeChildProcess = Object.assign(emitter, {
      pid: 42424,
      stdin,
      stdout,
      stderr,
      get killed() {
        return killed;
      },
      get exitCode() {
        return exitCode;
      },
      kill() {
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

describe("CLI item inspect and audit formatting for Pale Sovereign's Demand Affinities", () => {
  it("formats Affinity mods without [T1 unknown] and attaches live build Affinity summary", () => {
    const engine = loadCraftEngine({ assetsDir: ASSETS_DIR });
    const affinityCatalog = loadAffinityCatalogAsset({ assetsDir: ASSETS_DIR });

    const rep = inspectItemText(PALE_RAW, engine, { affinityCatalog });
    const serialized = serializeInspectionReport(rep);
    assert.ok(Array.isArray(serialized.affinities));
    assert.equal(serialized.affinities.length, 2);

    const buildAudit = auditBuildAffinities({
      equippedItems: [
        {
          slotName: "Jewel 40415",
          itemName: "Pale Sovereign's Demand",
          baseName: "Diamond",
          rarity: "UNIQUE",
          type: "Jewel",
          rawText: PALE_RAW,
        },
        {
          slotName: "Helmet",
          itemName: "Flame Crown",
          baseName: "Greathelm",
          rarity: "RARE",
          type: "Helmet",
          rawText:
            "Rarity: RARE\nFlame Crown\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
        {
          slotName: "Body Armour",
          itemName: "Cinder Vest",
          baseName: "Plate",
          rarity: "RARE",
          type: "Body Armour",
          rawText:
            "Rarity: RARE\nCinder Vest\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
        {
          slotName: "Gloves",
          itemName: "Ash Mitts",
          baseName: "Gauntlets",
          rarity: "RARE",
          type: "Gloves",
          rawText:
            "Rarity: RARE\nAsh Mitts\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
        {
          slotName: "Boots",
          itemName: "Pyre Greaves",
          baseName: "Greaves",
          rarity: "RARE",
          type: "Boots",
          rawText:
            "Rarity: RARE\nPyre Greaves\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
        {
          slotName: "Ring 1",
          itemName: "Ruby Band",
          baseName: "Ruby Ring",
          rarity: "RARE",
          type: "Ring",
          rawText:
            "Rarity: RARE\nRuby Band\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
      ],
      skillGroups: [
        {
          enabled: true,
          label: "Main",
          gems: [
            { enabled: true, nameSpec: "Rakiata's Flow", skillId: "SupportRakiatasFlowPlayer" },
          ],
        },
      ],
      affinityCatalog,
      craftStore: engine.store,
    });
    assert.ok(buildAudit !== null);

    const md = formatInspectMarkdown(rep, buildAudit);
    assert.equal(md.includes("[T1 unknown]"), false);
    assert.equal(md.includes("[Affinity:greater explicit.stat_2541588780|1]"), true);
    assert.equal(md.includes("Build: 5 items -> tier 5/7"), true);
    assert.equal(md.includes("[CRITICAL CONFLICT]"), true);

    const compactAuditMd = formatAuditMarkdown(
      {
        resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
        findings: [],
        affinityAudit: buildAudit,
      },
      { lang: "zh-CN" },
    );
    assert.equal(compactAuditMd.includes("Pale Sovereign's Demand"), true);
    assert.equal(compactAuditMd.includes("高阶熔火亲和"), true);
    assert.equal(compactAuditMd.includes("5 items -> tier 5/7"), true);
    assert.equal(compactAuditMd.includes("[CRITICAL]"), true);
    assert.equal(compactAuditMd.includes("explicit.stat_2541588780|1"), false);

    const fullAuditMd = formatAuditMarkdown(
      {
        resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
        findings: [],
        affinityAudit: buildAudit,
      },
      { lang: "zh-CN", full: true },
    );
    assert.equal(fullAuditMd.includes("Pale Sovereign's Demand"), true);
    assert.equal(fullAuditMd.includes("高阶熔火亲和"), true);
    assert.equal(fullAuditMd.includes("explicit.stat_2541588780|1"), true);
    assert.equal(fullAuditMd.includes("已解锁生效词条 (5/7)"), true);
    assert.equal(fullAuditMd.includes("[5]"), true);
    assert.equal(fullAuditMd.includes("互斥提醒: 令火焰/元素穿透归零"), true);
    assert.equal(fullAuditMd.includes("[CRITICAL CONFLICT]"), true);
  });

  it("runs pob2 item inspect --slot Jewel 40415 end-to-end against a live daemon and attaches affinityAudit", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-affinity-cli-"));
    const spawner = createAffinityBuildSpawner();
    const factory: BridgeClientFactory = (slotName) =>
      new BridgeClient({
        slotName,
        engineDir: tmpDir,
        runtimeDir: tmpDir,
        spawnChild: spawner,
        launchSpecOverride: {
          exe: "mock-luajit",
          args: [],
          cwd: tmpDir,
          env: {},
          gameDir: tmpDir,
          dataRoot: tmpDir,
          bridgeLua: path.join(tmpDir, "bridge.lua"),
          runnerLua: path.join(tmpDir, "runner.lua"),
          backend: "custom-cmd",
        },
      });
    const daemon = await startDaemonServer({
      runtimeDir: tmpDir,
      engineDir: tmpDir,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    try {
      const env = {
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_RUNTIME_DIR: tmpDir,
        POB2_ENGINE_DIR: tmpDir,
      };
      const loadRes = await captureCli(["load", xmlToShareCode(LIVE_BUILD_XML), "--json"], {
        runtimeDir: tmpDir,
        assetsDir: ASSETS_DIR,
        env,
      });
      assert.equal(loadRes.code, 0, loadRes.stderr);

      const inspRes = await captureCli(["item", "inspect", "--slot", "Jewel 40415", "--json"], {
        runtimeDir: tmpDir,
        assetsDir: ASSETS_DIR,
        env,
      });
      assert.equal(inspRes.code, 0, inspRes.stderr);
      const parsed: unknown = JSON.parse(inspRes.stdout);
      assert.ok(isRecord(parsed));
      assert.ok(Array.isArray(parsed.affinities));
      assert.equal(parsed.affinities.length, 2);
      assert.ok(isRecord(parsed.affinityAudit));
      assert.equal(parsed.affinityAudit.hasPaleSovereign, true);
      assert.equal(parsed.affinityAudit.eligibleSlotCount, 5);
      const conflicts = Array.isArray(parsed.affinityAudit.conflicts)
        ? parsed.affinityAudit.conflicts
        : [];
      assert.equal(conflicts.length, 1);
      assert.ok(isRecord(conflicts[0]));
      assert.equal(conflicts[0].code, "affinity_rakiata_ignore_fire_res");
    } finally {
      await daemon.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("omits affinities field for regular items and omits Affinity section for regular audits", () => {
    const engine = loadCraftEngine({ assetsDir: ASSETS_DIR });
    const affinityCatalog = loadAffinityCatalogAsset({ assetsDir: ASSETS_DIR });
    const rareRaw = [
      "Rarity: RARE",
      "Gale Band",
      "Ruby Ring",
      "--------",
      "Item Level: 80",
      "--------",
      "+30% to Fire Resistance",
    ].join("\n");
    const rep = inspectItemText(rareRaw, engine, { affinityCatalog });
    const serialized = serializeInspectionReport(rep);
    assert.equal("affinities" in serialized, false);

    const auditMd = formatAuditMarkdown({
      resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
      findings: [],
    });
    assert.equal(auditMd.includes("Pale Sovereign's Demand"), false);
  });
});
