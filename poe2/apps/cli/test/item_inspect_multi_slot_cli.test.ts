// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { type CliRunOptions, startDaemonServer } from "@pob4agents/pob2-cli";
import { captureCli as captureCliWith } from "./support/cli.js";

function captureCli(argv: readonly string[], options: CliRunOptions = {}) {
  return captureCliWith(argv, {
    env: { POB2_NO_CHANGELOG_NOTICE: "1", POB2_OFFLINE: "1", ...(options.env ?? {}) },
    ...options,
  });
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

const WEAPON_RAW = [
  "Rarity: RARE",
  "Storm Spire",
  "Siphoning Wand",
  "--------",
  "Item Level: 82",
  "+80 to maximum Mana",
  "+3 to Level of all Spell Skills",
].join("\n");

const RING_RAW = [
  "Rarity: RARE",
  "Blood Loop",
  "Gold Ring",
  "--------",
  "Item Level: 82",
  "+95 to maximum Life",
  "+35% to Cold Resistance",
].join("\n");

const SQUIRE_HELM_RAW = [
  "Rarity: RARE",
  "Squire Crown",
  "Kamasan Tiara",
  "--------",
  "Item Level: 82",
  "+110 to maximum Energy Shield",
  "+30% to Fire Resistance",
].join("\n");

const AFFINITY_JEWEL_RAW = [
  "Rarity: UNIQUE",
  "Pale Sovereign's Demand",
  "Diamond",
  "--------",
  "Item Level: 82",
  "Radius: Medium",
  "Grants Moderate Reaper Affinity",
].join("\n");

const SAMPLE_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" className="Witch" ascendClassName="Blood Mage" mainSocketGroup="1" />',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="54447,40415,40416" /></Tree>',
  '  <Items activeItemSet="1">',
  `    <Item id="1">${WEAPON_RAW}</Item>`,
  `    <Item id="2">${RING_RAW}</Item>`,
  `    <Item id="3">${SQUIRE_HELM_RAW}</Item>`,
  `    <Item id="4">${AFFINITY_JEWEL_RAW}</Item>`,
  `    <Item id="5">${AFFINITY_JEWEL_RAW}</Item>`,
  '    <ItemSet id="1" title="Default">',
  '      <Slot name="Weapon 1" itemId="1" />',
  '      <Slot name="Ring 1" itemId="2" />',
  '      <Slot name="Ring 2" itemId="0" />',
  '      <Slot name="Jewel 40415" itemId="4" />',
  '      <Slot name="Jewel 40416" itemId="5" />',
  "    </ItemSet>",
  '    <ItemSet id="2" title="[Squire] Equipment">',
  '      <Slot name="Helmet" itemId="3" />',
  "    </ItemSet>",
  "  </Items>",
  "</PathOfBuilding2>",
].join("\n");

const SAMPLE_CODE = xmlToShareCode(SAMPLE_XML);

function createMultiSlotSpawner(counter: { listItemsCalls: number }): BridgeChildSpawner {
  return () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killed = false;
    let exitCode: number | null = null;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    const dispatch = (method: string): Record<string, unknown> => {
      switch (method) {
        case "load_code":
          return { ok: true };
        case "export_code":
          return { code: SAMPLE_CODE };
        case "save_xml":
          return { xml: SAMPLE_XML };
        case "get_build_info":
          return {
            className: "Witch",
            ascendClassName: "Blood Mage",
            level: 90,
            treeVersion: "1_0",
          };
        case "list_items":
          counter.listItemsCalls += 1;
          return {
            activeItemSetId: "1",
            itemSets: [
              { id: "1", title: "Default" },
              { id: "2", title: "[Squire] Equipment" },
            ],
            slots: [
              { name: "Weapon 1", selItemId: 1 },
              { name: "Ring 1", selItemId: 2 },
              { name: "Ring 2", selItemId: 0 },
              { name: "Jewel 40415", selItemId: 4 },
              { name: "Jewel 40416", selItemId: 5 },
            ],
            items: [
              {
                id: 1,
                name: "Storm Spire",
                baseName: "Siphoning Wand",
                rarity: "RARE",
                raw: WEAPON_RAW,
              },
              {
                id: 2,
                name: "Blood Loop",
                baseName: "Gold Ring",
                rarity: "RARE",
                raw: RING_RAW,
              },
              {
                id: 3,
                name: "Squire Crown",
                baseName: "Kamasan Tiara",
                rarity: "RARE",
                raw: SQUIRE_HELM_RAW,
              },
              {
                id: 4,
                name: "Pale Sovereign's Demand",
                baseName: "Diamond",
                rarity: "UNIQUE",
                raw: AFFINITY_JEWEL_RAW,
              },
              {
                id: 5,
                name: "Pale Sovereign's Demand",
                baseName: "Diamond",
                rarity: "UNIQUE",
                raw: AFFINITY_JEWEL_RAW,
              },
            ],
          };
        case "red_text_probe":
          return { activeWeaponSet: 1, canUseBonded: false, passives: [] };
        default:
          return { ok: true };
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
            stdout.write(
              `${JSON.stringify({ id: parsed.id, ok: true, result: dispatch(parsed.method) })}\n`,
            );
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
      pid: 99993,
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

describe("pob2 item inspect --slots multi-slot inspection", () => {
  it("inspects multiple deduplicated slots (incl. empty slot) in a single daemon round-trip", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-item-slots-"));
    const counter = { listItemsCalls: 0 };
    const spawner = createMultiSlotSpawner(counter);
    const factory: BridgeClientFactory = (slotName) =>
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

    const daemon = await startDaemonServer({
      runtimeDir: tmp,
      engineDir: tmp,
      bridgeClientFactory: factory,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    try {
      const env = { POB2_RUNTIME_DIR: tmp, POB2_ENGINE_DIR: tmp };
      const loaded = await captureCli(["load", SAMPLE_CODE, "--target", "main", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(loaded.code, 0, loaded.stderr);
      counter.listItemsCalls = 0;

      const res = await captureCli(
        ["item", "inspect", "--slots", "Weapon 1, Ring 1, ring 1, Ring 2", "--json"],
        { runtimeDir: tmp, env },
      );
      assert.equal(res.code, 0, res.stderr);
      assert.equal(counter.listItemsCalls, 1, "Expected exactly 1 daemon list_items round-trip");

      const out = parseJsonObj(res.stdout);
      assert.equal(out.ok, true);
      assert.deepEqual(out.requestedSlots, ["Weapon 1", "Ring 1", "Ring 2"]);
      assert.equal(out.inspectedCount, 2);
      assert.equal(out.emptyCount, 1);
      assert.ok(Array.isArray(out.slots) && out.slots.length === 3);
      assert.ok(
        isRecord(out.slots[0]) && out.slots[0].slot === "Weapon 1" && out.slots[0].empty === false,
      );
      assert.ok(
        isRecord(out.slots[1]) && out.slots[1].slot === "Ring 1" && out.slots[1].empty === false,
      );
      assert.ok(
        isRecord(out.slots[2]) && out.slots[2].slot === "Ring 2" && out.slots[2].empty === true,
      );

      const mdRes = await captureCli(["item", "inspect", "--slots", "Weapon 1,Ring 2"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(mdRes.code, 0, mdRes.stderr);
      assert.ok(mdRes.stdout.includes("### PoE2 Multi-Slot Item Inspection"));
      assert.ok(mdRes.stdout.includes("#### [Weapon 1]"));
      assert.ok(mdRes.stdout.includes("#### [Ring 2] (empty)"));

      // Knight Squire slot merged from loaded.squire when player slot is absent/empty
      const sqRes = await captureCli(["item", "inspect", "--slots", "Helmet,Ring 1", "--json"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(sqRes.code, 0, sqRes.stderr);
      const sqOut = parseJsonObj(sqRes.stdout);
      assert.equal(sqOut.inspectedCount, 2);
      assert.equal(sqOut.emptyCount, 0);
      assert.ok(Array.isArray(sqOut.slots) && isRecord(sqOut.slots[0]));
      assert.equal(sqOut.slots[0].slot, "Helmet");
      assert.equal(sqOut.slots[0].empty, false);
      assert.equal(sqOut.slots[0].squire, true);
      assert.equal(sqOut.slots[0].baseType, "Kamasan Tiara");

      // Multi-slot affinity items render build-level affinity audit exactly ONCE in Markdown
      const affMd = await captureCli(["item", "inspect", "--slots", "Jewel 40415,Jewel 40416"], {
        runtimeDir: tmp,
        env,
      });
      assert.equal(affMd.code, 0, affMd.stderr);
      const auditHeadingCount = affMd.stdout.split("#### Build Affinity Audit").length - 1;
      assert.equal(
        auditHeadingCount,
        1,
        `Expected Build Affinity Audit heading once in multi-slot Markdown, got ${auditHeadingCount}`,
      );
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects invalid slot names with POE2-INVALID-SLOT and conflicting flags with POE2-INVALID-ARGS", async () => {
    const badSlot = await captureCli([
      "item",
      "inspect",
      "--slots",
      "Weapon 1,NonexistentSlot999",
      "--json",
    ]);
    assert.equal(badSlot.code, 1);
    const badSlotOut = parseJsonObj(badSlot.stdout);
    assert.equal(badSlotOut.code, "POE2-INVALID-SLOT");

    const conflicts: readonly (readonly string[])[] = [
      ["item", "inspect", "--slots", "Weapon 1", "--slot", "Ring 1", "--json"],
      [
        "item",
        "inspect",
        "--slots",
        "Weapon 1",
        "--text",
        "Rarity: RARE\nTest\nGold Ring",
        "--json",
      ],
      ["item", "inspect", "--slots", "Weapon 1", "--ablate", "--json"],
      ["item", "inspect", "--slots", "Weapon 1", "--base", "Gold Ring", "--json"],
      ["item", "inspect", "--slots", " , ", "--json"],
    ];
    for (const argv of conflicts) {
      const res = await captureCli(argv);
      assert.equal(res.code, 1, `Expected exit 1 for ${argv.join(" ")}`);
      const out = parseJsonObj(res.stdout);
      assert.equal(out.code, "POE2-INVALID-ARGS");
    }
  });
});
