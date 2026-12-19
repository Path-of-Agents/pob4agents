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
import { SQUIRE_EQUIPMENT_SLOTS } from "@pob4agents/game-data";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { startDaemonServer } from "@pob4agents/pob2-cli";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import { formatLoadMarkdown } from "../src/cli/commands/builds/build_io.js";
import {
  formatItemsMarkdown,
  formatSummaryMarkdown,
} from "../src/cli/commands/builds/inspect_format.js";
import {
  formatSquireItemsSectionMarkdown,
  formatSquireSkillsSectionMarkdown,
} from "../src/cli/commands/builds/squire_format.js";
import { captureCli } from "./support/cli.js";

const HIDDEN_STAT = "does_not_use_item_granted_skills_except_block_parry";

const SAMPLE_SQUIRE = {
  present: true,
  simulationPhase: "phase1_import_only",
  sourceNodeAllocated: true,
  itemSetId: 2,
  itemSetTitle: "[Squire] Equipment",
  equipmentStatus: "equipped",
  equippedSlotCount: 2,
  missingSlots: ["Helmet", "Body Armour", "Gloves", "Boots"],
  slots: [
    { slot: "Weapon 1", itemId: 101, name: "Squire Sword", nameZh: "侍从之剑" },
    {
      slot: "Weapon 2",
      itemId: 102,
      name: "Iron Bulwark",
      nameZh: "钢铁壁垒",
      defensiveOffhandKind: "shield",
      raw: "Rarity: RARE\nIron Bulwark\nBraced Tower Shield",
    },
  ],
  skillGroups: [
    {
      groupIndex: 2,
      enabled: true,
      squireGem: {
        name: "Summon Squire",
        nameZh: "召唤侍从",
        level: 20,
        quality: 0,
        isSupport: false,
        enabled: true,
      },
      activeSkills: [
        {
          name: "Rapid Assault",
          nameZh: "极速进攻",
          level: 20,
          quality: 20,
          isSupport: false,
          enabled: true,
        },
        {
          name: "Intimidate",
          nameZh: "威吓",
          level: 20,
          quality: 0,
          isSupport: false,
          enabled: true,
        },
      ],
      supports: [
        {
          name: "Rage III",
          nameZh: "狂怒 III",
          level: 1,
          quality: 0,
          isSupport: true,
          enabled: true,
        },
      ],
    },
  ],
  defensiveOffhandRisk: {
    detected: true,
    slot: "Weapon 2",
    itemName: "Iron Bulwark",
    kind: "shield",
    hiddenStat: HIDDEN_STAT,
    reason: `Squire off-hand 'Iron Bulwark' (Shield) can trigger defensive AI loops (${HIDDEN_STAT}).`,
  },
} as const;

describe("cli/squire formatting, zh-CN localization, and --squire CLI path", () => {
  it("produces zero Squire output on non-Squire builds (0-drift guard)", () => {
    const baseLoad = formatLoadMarkdown(
      { buildInfo: { className: "Ranger", ascendClassName: "Deadeye", level: 90 } },
      "main",
    );
    assert.equal(baseLoad.includes("Squire"), false);

    const baseSum = formatSummaryMarkdown({
      build: { className: "Ranger", ascendClassName: "Deadeye", level: 90 },
      primaryDps: 1000,
      totalEhp: 2000,
      life: 1500,
      spirit: 100,
    });
    assert.equal(baseSum.includes("Squire"), false);

    const baseItems = formatItemsMarkdown({
      slots: [{ name: "Weapon 1", selItemId: 1 }],
      items: [{ id: 1, name: "Bow" }],
    });
    assert.equal(baseItems.includes("Squire"), false);

    const baseAudit = formatAuditMarkdown({ findings: [] });
    assert.equal(baseAudit.includes("Squire"), false);
  });

  it("renders Squire summaries across EN and zh-CN for load, summary, items, items --squire, skills, and audit", () => {
    const loadMd = formatLoadMarkdown(
      {
        buildInfo: { className: "Duelist", ascendClassName: "Knight", level: 94 },
        squire: SAMPLE_SQUIRE,
      },
      "main",
    );
    assert.match(loadMd, /Squire \(Summon Squire\): 2\/6 gear slots \(ItemSet #2\)/);
    assert.match(loadMd, /Rapid Assault, Intimidate \(\+1 support\)/);
    assert.match(loadMd, /\[AI risk: shield in Weapon 2\]/);
    assert.match(loadMd, /Phase 1 import only/);

    const loadZh = formatLoadMarkdown(
      {
        buildInfo: {
          className: "Duelist",
          classNameZh: "决斗者",
          ascendClassName: "Knight",
          ascendClassNameZh: "断罪骁骑",
          level: 94,
        },
        squire: SAMPLE_SQUIRE,
      },
      "main",
      "zh-CN",
    );
    assert.match(loadZh, /极速进攻, 威吓 \(\+1 support\)/);

    const sumMd = formatSummaryMarkdown({
      build: { className: "Duelist", ascendClassName: "Knight", level: 94 },
      primaryDps: 5000,
      totalEhp: 15000,
      life: 3200,
      spirit: 100,
      squire: SAMPLE_SQUIRE,
    });
    assert.match(sumMd, /Squire \(Summon Squire\): 2\/6 gear slots/);

    const itemsMd = formatItemsMarkdown({
      slots: [{ name: "Weapon 1", selItemId: 1 }],
      items: [{ id: 1, name: "Player Sword" }],
      squire: SAMPLE_SQUIRE,
    });
    assert.match(itemsMd, /\[Weapon 1\] #1 Player Sword/);
    assert.match(itemsMd, /#### Knight Squire Equipment \(ItemSet #2 \[Squire\] Equipment, 2\/6\)/);
    assert.match(itemsMd, /\[Weapon 2\] #102 Iron Bulwark \[shield AI loop risk\]/);

    const dedicatedZh = formatSquireItemsSectionMarkdown(SAMPLE_SQUIRE, {
      dedicated: true,
      includeRaw: true,
      lang: "zh-CN",
    });
    assert.match(dedicatedZh, /\[Weapon 1\] #101 侍从之剑/);
    assert.match(dedicatedZh, /\[Weapon 2\] #102 钢铁壁垒 \[shield AI loop risk\]/);
    assert.match(dedicatedZh, /```text\nRarity: RARE\nIron Bulwark/);

    const nonSquireDedicated = formatSquireItemsSectionMarkdown(undefined, { dedicated: true });
    assert.match(nonSquireDedicated, /No Knight Summon Squire/);

    const skillsZh = formatSquireSkillsSectionMarkdown(SAMPLE_SQUIRE, "zh-CN");
    assert.match(
      skillsZh,
      /召唤侍从 \(L20\) \(Meta, enabled=true\) -> Active: 极速进攻 \(L20\/Q20\), 威吓 \(L20\) \| Supports: 狂怒 III \(L1\)/,
    );

    const auditMd = formatAuditMarkdown({
      findings: [],
      squire: {
        present: true,
        simulationPhase: "phase1_import_only",
        equipmentStatus: "unavailable_from_source",
        equipmentSourceHint: "CN WeGame API does not export Knight Squire's 6-slot equipment.",
        equippedSlotCount: 0,
        missingSlots: [...SQUIRE_EQUIPMENT_SLOTS],
        slots: [],
        skillGroups: [],
      },
    });
    assert.match(auditMd, /#### Knight Squire \(Phase 1 Import Summary\)/);
    assert.match(auditMd, /CN WeGame API does not export Knight Squire/);
  });

  it("rejects non-Squire --slot arguments with POE2-INVALID-SLOT and routes `pob2 items --squire` cleanly", async () => {
    const invalidRes = await captureCli(["items", "--squire", "--slot", "Ring 1", "--json"]);
    assert.equal(invalidRes.code, 1);
    const parsed: unknown = JSON.parse(invalidRes.stdout);
    assert.equal(isRecord(parsed), true);
    assert.match(invalidRes.stdout, /POE2-INVALID-SLOT/);
    assert.match(invalidRes.stdout, /not a Knight Squire equipment slot/);

    // Verify `items --squire` RPC wiring through a real local daemon + mock BridgeClient.
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-squire-cli-"));
    const spawner: BridgeChildSpawner = () => {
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
            const req: unknown = JSON.parse(line);
            if (isRecord(req) && typeof req.id === "number" && typeof req.method === "string") {
              const result: Record<string, unknown> =
                req.method === "list_items"
                  ? {
                      activeItemSetId: 1,
                      itemSets: [
                        { id: 1, title: "Default" },
                        { id: 2, title: "[Squire] Equipment" },
                      ],
                      squireItemSets: [
                        {
                          id: 2,
                          title: "[Squire] Equipment",
                          slots: [
                            { name: "Weapon 1", selItemId: 101 },
                            { name: "Weapon 2", selItemId: 102 },
                          ],
                        },
                      ],
                      slots: [{ name: "Weapon 1", selItemId: 1, shown: true }],
                      items: [
                        { id: 1, name: "Player Sword", type: "One Hand Sword" },
                        { id: 101, name: "Squire Sword", type: "One Hand Sword" },
                        {
                          id: 102,
                          name: "Iron Bulwark",
                          type: "Shield",
                          baseName: "Braced Tower Shield",
                        },
                      ],
                    }
                  : req.method === "list_skills"
                    ? { groups: [] }
                    : req.method === "get_tree_state"
                      ? { allocatedNodes: [52006] }
                      : req.method === "get_build_info"
                        ? {
                            level: 94,
                            classId: 3,
                            className: "Duelist",
                            ascendClassName: "Knight",
                            treeVersion: "1_0",
                          }
                        : req.method === "get_notes"
                          ? { text: "" }
                          : { ok: true };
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
        stdin,
        stdout,
        stderr,
        pid: 99991,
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
    const bridgeClientFactory: BridgeClientFactory = (slotName) =>
      new BridgeClient({
        slotName,
        engineDir: runtimeDir,
        runtimeDir,
        spawnChild: spawner,
        launchSpecOverride: {
          exe: "mock",
          args: [],
          cwd: runtimeDir,
          env: {},
          gameDir: runtimeDir,
          dataRoot: runtimeDir,
          bridgeLua: path.join(runtimeDir, "bridge.lua"),
          runnerLua: path.join(runtimeDir, "runner.lua"),
          backend: "custom-cmd",
        },
        skipVersionProbe: true,
      });
    const server = await startDaemonServer({
      runtimeDir,
      engineDir: runtimeDir,
      bridgeClientFactory,
      disableGlobalIdle: true,
      offline: true,
      announceStderr: () => {},
    });
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_NO_SKILL_SYNC: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_NO_PREWARM: "1",
      };
      const minimalXml = `<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="94" className="Duelist" ascendClassName="Knight"/><Tree activeSpec="1"><Spec nodes="52006"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"/></Skills><Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items></PathOfBuilding2>`;
      const loadOut = await captureCli(["load", xmlToShareCode(minimalXml)], { runtimeDir, env });
      assert.equal(loadOut.code, 0, loadOut.stdout + loadOut.stderr);

      const itemsOut = await captureCli(["items", "--squire", "--slot", "Weapon 2"], {
        runtimeDir,
        env,
      });
      assert.equal(itemsOut.code, 0, itemsOut.stdout + itemsOut.stderr);
      assert.match(itemsOut.stdout, /### Knight Squire Equipment/);
      assert.match(itemsOut.stdout, /\[Weapon 2\] #102 Iron Bulwark \[shield AI loop risk\]/);
    } finally {
      await server.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
