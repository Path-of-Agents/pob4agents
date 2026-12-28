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
import { SQUIRE_ANTI_PRUNING_ADVISORY, SQUIRE_ASCENDANCY_NODE_ID } from "@pob4agents/game-data";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { callDaemon, startDaemonServer } from "@pob4agents/pob2-cli";
import { formatCompareMarkdown } from "../src/cli/commands/builds/compare_format.js";
import { formatWhatIfMarkdown } from "../src/cli/commands/builds/what_if_helpers.js";
import { captureCli } from "./support/cli.js";

function resolveMockDaemonRpcResult(
  method: string,
  isSquireBuild: boolean,
): Record<string, unknown> {
  if (method === "list_skills") {
    return isSquireBuild
      ? {
          mainSocketGroup: 1,
          groups: [
            {
              index: 1,
              enabled: true,
              gems: [{ nameSpec: "Sword Slash", level: 20, quality: 0, isSupport: false }],
            },
            {
              index: 2,
              enabled: true,
              gems: [
                {
                  skillId: "SquireCompanionPlayer",
                  nameSpec: "Summon Squire",
                  level: 20,
                  quality: 0,
                  isSupport: false,
                },
                { nameSpec: "Shattering Palm", level: 20, quality: 20, isSupport: false },
              ],
            },
          ],
        }
      : {
          mainSocketGroup: 1,
          groups: [
            {
              index: 1,
              enabled: true,
              gems: [{ nameSpec: "Lightning Arrow", level: 20, quality: 20, isSupport: false }],
            },
          ],
        };
  }
  if (method === "get_tree_state") {
    return {
      treeVersion: "1_0",
      classId: isSquireBuild ? 3 : 2,
      className: isSquireBuild ? "Duelist" : "Ranger",
      ascendClassName: isSquireBuild ? "Knight" : "Deadeye",
      allocatedNodes: isSquireBuild ? [39383, SQUIRE_ASCENDANCY_NODE_ID] : [1, 2, 3],
      overrides: {},
    };
  }
  if (method === "list_items") {
    return {
      activeItemSetId: 1,
      itemSets: isSquireBuild
        ? [
            { id: 1, title: "Default" },
            { id: 2, title: "[Squire] Equipment" },
          ]
        : [{ id: 1, title: "Default" }],
      ...(isSquireBuild
        ? {
            squireItemSets: [
              {
                id: 2,
                title: "[Squire] Equipment",
                slots: [{ name: "Weapon 1", selItemId: 101 }],
              },
            ],
          }
        : {}),
      slots: [{ name: "Weapon 1", selItemId: 1, shown: true }],
      items: [
        {
          id: 1,
          name: "Vanguard Blade",
          baseName: "Broadsword",
          rarity: "RARE",
          type: "One Hand Sword",
          raw: "Rarity: RARE\nVanguard Blade\nBroadsword\n+40 to Strength",
        },
      ],
    };
  }
  if (method === "get_build_info") {
    return {
      level: 95,
      classId: isSquireBuild ? 3 : 2,
      className: isSquireBuild ? "Duelist" : "Ranger",
      ascendClassName: isSquireBuild ? "Knight" : "Deadeye",
      treeVersion: "1_0",
    };
  }
  if (method === "get_stats") {
    return {
      stats: {
        CombinedDPS: 15_000,
        TotalEHP: 25_000,
        Life: 3_000,
        Spirit: 100,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 40,
        Str: 400,
      },
    };
  }
  if (method === "get_notes") return { text: "" };
  if (method === "get_engine_diagnostics") return { warnings: [], droppedItems: [] };
  if (method === "get_weapon_set_state") return { activeWeaponSet: 1, skillWeaponSets: [] };
  if (method === "list_config") return { inputs: {}, vars: {}, sections: [] };
  if (method === "deep_audit_probe") {
    return { pob2Version: "0.28.0", treeVersion: "1_0", dehydration: {} };
  }
  if (method === "probe_unsupported_mods") {
    return { items: [], tree: [], skills: [], config: [] };
  }
  if (method === "compute_grad_build") return { weights: {} };
  if (method === "agent_probe_build") return {};
  if (method === "trade_generate_query") {
    return {
      queryJson: JSON.stringify({
        query: {
          status: { option: "securable" },
          filters: { type_filters: { filters: { category: { option: "weapon.onesword" } } } },
          stats: [
            {
              type: "weight",
              value: { min: 1 },
              filters: [{ id: "explicit.stat_4080418644", value: { weight: 1.5 } }],
            },
          ],
        },
      }),
      filters: [{ id: "explicit.stat_4080418644", label: "+# to Strength", weight: 1.5 }],
      stat: "CombinedDPS",
      equippedItem: "Vanguard Blade",
    };
  }
  return { ok: true };
}

function createMockDaemon(isSquireBuild: boolean) {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-squire-trade-"));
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
            const result = resolveMockDaemonRpcResult(req.method, isSquireBuild);
            stdout.write(`${JSON.stringify({ id: req.id, ok: true, result })}\n`);
          }
        }
        idx = buf.indexOf("\n");
      }
    });
    queueMicrotask(() => {
      stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.28.0", bridge: "2.0.0" } })}\n`,
      );
    });
    const child: BridgeChildProcess = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 99992,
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
  return { runtimeDir, bridgeClientFactory };
}

function readWarnings(stdout: string): readonly string[] {
  const parsed: unknown = JSON.parse(stdout);
  if (!isRecord(parsed) || !Array.isArray(parsed.warnings)) {
    return [];
  }
  return parsed.warnings.filter((w): w is string => typeof w === "string");
}

describe("CLI Squire anti-pruning guardrail on trade and compare surfaces", () => {
  it("renders compare markdown advisory when warnings exist and stays 0-drift when absent", () => {
    const base = {
      reference: "ref",
      main: { className: "Duelist", level: 95, primaryDps: 12000, totalEhp: 25000 },
      ref: { className: "Duelist", level: 96, primaryDps: 15000, totalEhp: 28000 },
      gap: { deltaDpsPct: 25, deltaEhpPct: 12 },
      topBottleneck: "items",
      dimensions: [],
    };
    assert.equal(formatCompareMarkdown(base).includes(SQUIRE_ANTI_PRUNING_ADVISORY), false);
    const withWarn = formatCompareMarkdown({
      ...base,
      warnings: [`[main] ${SQUIRE_ANTI_PRUNING_ADVISORY}`],
    });
    assert.ok(withWarn.includes(`- [advisory] [main] ${SQUIRE_ANTI_PRUNING_ADVISORY}`));

    const variantMd = formatWhatIfMarkdown({
      mode: "cow",
      target: "main",
      applied: false,
      warnings: [SQUIRE_ANTI_PRUNING_ADVISORY],
      results: [
        { warnings: [SQUIRE_ANTI_PRUNING_ADVISORY] },
        { warnings: [SQUIRE_ANTI_PRUNING_ADVISORY, "Variant-only EHP warning"] },
      ],
    });
    const advisoryHits = variantMd.split(SQUIRE_ANTI_PRUNING_ADVISORY).length - 1;
    assert.equal(advisoryHits, 1, "shared Squire advisory must appear once in variant Markdown");
    assert.ok(variantMd.includes("- [warning] Variant #2: Variant-only EHP warning"));
  });

  it("detects Summon Squire offline in trade shopping-list --build-file with 0 daemon RPCs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-squire-shop-offline-"));
    try {
      const squireBuildFile = path.join(tmpDir, "squire.json");
      const nonSquireBuildFile = path.join(tmpDir, "ranger.json");
      fs.writeFileSync(
        squireBuildFile,
        JSON.stringify({
          items: [],
          gems: [
            { name: "Summon Squire", isSupport: false, level: 20 },
            { name: "Shattering Palm", isSupport: false, level: 20 },
          ],
          gradients: {},
        }),
        "utf8",
      );
      fs.writeFileSync(
        nonSquireBuildFile,
        JSON.stringify({
          items: [],
          gems: [{ name: "Lightning Arrow", isSupport: false, level: 20 }],
          gradients: {},
        }),
        "utf8",
      );
      const env = {
        POB2_RUNTIME_DIR: tmpDir,
        POB2_NO_SKILL_SYNC: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_NO_PREWARM: "1",
      };
      const sqOut = await captureCli(
        ["trade", "shopping-list", "--build-file", squireBuildFile, "--offline", "--json"],
        { runtimeDir: tmpDir, env },
      );
      assert.equal(sqOut.code, 0, sqOut.stdout + sqOut.stderr);
      assert.ok(readWarnings(sqOut.stdout).includes(SQUIRE_ANTI_PRUNING_ADVISORY));

      const nonSqOut = await captureCli(
        ["trade", "shopping-list", "--build-file", nonSquireBuildFile, "--offline", "--json"],
        { runtimeDir: tmpDir, env },
      );
      assert.equal(nonSqOut.code, 0, nonSqOut.stdout + nonSqOut.stderr);
      assert.equal(readWarnings(nonSqOut.stdout).includes(SQUIRE_ANTI_PRUNING_ADVISORY), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("invalidates client.lastGoodCode on mutating bridge_rpc so subsequent what-if detects newly allocated Esteemed Mentor", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-squire-rpc-inv-"));
    const allocatedNodes = new Set<number>([1, 2, 3]);
    let level = 90;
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
              const p = isRecord(req.params) ? req.params : {};
              let result: Record<string, unknown> = { ok: true };
              if (req.method === "tree_click" && typeof p.id === "number") {
                allocatedNodes.add(Math.trunc(p.id));
              } else if (req.method === "set_level" && typeof p.level === "number") {
                level = Math.trunc(p.level);
              } else if (req.method === "get_tree_state") {
                result = {
                  treeVersion: "1_0",
                  classId: 3,
                  className: "Duelist",
                  ascendClassName: "None",
                  allocatedNodes: [...allocatedNodes],
                  overrides: {},
                };
              } else if (req.method === "get_build_info") {
                result = {
                  level,
                  classId: 3,
                  className: "Duelist",
                  ascendClassName: "None",
                  treeVersion: "1_0",
                };
              } else if (req.method === "get_stats") {
                result = {
                  stats: { CombinedDPS: 10000 + level * 100, TotalEHP: 20000, Life: 2500 },
                };
              } else if (req.method === "list_skills") {
                result = { mainSocketGroup: 1, groups: [] };
              } else if (req.method === "list_items") {
                result = {
                  activeItemSetId: 1,
                  itemSets: [{ id: 1, title: "Default" }],
                  slots: [],
                  items: [],
                };
              } else if (req.method === "get_sidebar") {
                result = { warnings: [] };
              } else if (req.method === "get_notes") {
                result = { text: "" };
              } else if (req.method === "get_engine_diagnostics") {
                result = { warnings: [], droppedItems: [] };
              } else if (req.method === "get_weapon_set_state") {
                result = { activeWeaponSet: 1, skillWeaponSets: [] };
              } else if (req.method === "list_config") {
                result = { inputs: {}, vars: {}, sections: [] };
              } else if (req.method === "save_xml") {
                result = {
                  xml: `<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="${level}" className="Duelist" ascendClassName="None"/><Tree activeSpec="1"><Spec nodes="${[...allocatedNodes].join(",")}"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"/></Skills><Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items></PathOfBuilding2>`,
                };
              } else if (req.method === "export_code") {
                result = {
                  code: xmlToShareCode(
                    `<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="${level}" className="Duelist" ascendClassName="None"/><Tree activeSpec="1"><Spec nodes="${[...allocatedNodes].join(",")}"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"/></Skills><Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items></PathOfBuilding2>`,
                  ),
                };
              }
              stdout.write(`${JSON.stringify({ id: req.id, ok: true, result })}\n`);
            }
          }
          idx = buf.indexOf("\n");
        }
      });
      queueMicrotask(() => {
        stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
        stdout.write(
          `${JSON.stringify({ event: "hello", data: { pobVersion: "0.28.0", bridge: "2.0.0" } })}\n`,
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
      const initialXml = `<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="90" className="Duelist" ascendClassName="None"/><Tree activeSpec="1"><Spec nodes="1,2,3"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"/></Skills><Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items></PathOfBuilding2>`;
      const loadRes = await captureCli(["load", xmlToShareCode(initialXml)], { runtimeDir, env });
      assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

      // Mutate live state via bridge_rpc (non-read-only tree_click allocating Esteemed Mentor 52006).
      await callDaemon(
        "rpc",
        { target: "main", method: "tree_click", params: { id: SQUIRE_ASCENDANCY_NODE_ID } },
        { runtimeDir, env, autoStart: false },
      );

      // Subsequent what-if must NOT trust stale pre-mutation lastGoodCode; it must see 52006 and warn.
      const wiRes = await captureCli(["what-if", "config", "--level", "91", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(wiRes.code, 0, wiRes.stdout + wiRes.stderr);
      assert.ok(
        readWarnings(wiRes.stdout).includes(SQUIRE_ANTI_PRUNING_ADVISORY),
        `Expected Squire guardrail after bridge_rpc tree_click(52006), got: ${wiRes.stdout}`,
      );
    } finally {
      await server.stop();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("emits Squire anti-pruning advisory on trade link, trade recommend, and trade shopping-list for Knight Squire builds and stays silent on non-Squire builds", async () => {
    for (const isSquire of [true, false]) {
      const { runtimeDir, bridgeClientFactory } = createMockDaemon(isSquire);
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
        const xml = isSquire
          ? `<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="95" className="Duelist" ascendClassName="Knight"/><Tree activeSpec="1"><Spec nodes="${SQUIRE_ASCENDANCY_NODE_ID}"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"/></Skills><Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items></PathOfBuilding2>`
          : `<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="95" className="Ranger" ascendClassName="Deadeye"/><Tree activeSpec="1"><Spec nodes="1,2,3"/></Tree><Skills activeSkillSet="1"><SkillSet id="1"/></Skills><Items activeItemSet="1"><ItemSet id="1" title="Default"/></Items></PathOfBuilding2>`;
        const loadRes = await captureCli(["load", xmlToShareCode(xml)], { runtimeDir, env });
        assert.equal(loadRes.code, 0, loadRes.stdout + loadRes.stderr);

        const linkRes = await captureCli(
          ["trade", "link", "--slot", "Weapon 1", "--offline", "--json"],
          { runtimeDir, env },
        );
        assert.equal(linkRes.code, 0, linkRes.stdout + linkRes.stderr);
        assert.equal(
          readWarnings(linkRes.stdout).includes(SQUIRE_ANTI_PRUNING_ADVISORY),
          isSquire,
          `trade link squire guardrail mismatch (isSquire=${isSquire})`,
        );

        const recRes = await captureCli(
          ["trade", "recommend", "--slot", "Weapon 1", "--offline", "--json"],
          { runtimeDir, env },
        );
        assert.equal(recRes.code, 0, recRes.stdout + recRes.stderr);
        assert.equal(
          readWarnings(recRes.stdout).includes(SQUIRE_ANTI_PRUNING_ADVISORY),
          isSquire,
          `trade recommend squire guardrail mismatch (isSquire=${isSquire})`,
        );

        const searchRes = await captureCli(
          ["trade", "search", "--slot", "Weapon 1", "--offline", "--json"],
          { runtimeDir, env },
        );
        assert.equal(searchRes.code, 0, searchRes.stdout + searchRes.stderr);
        assert.equal(
          readWarnings(searchRes.stdout).includes(SQUIRE_ANTI_PRUNING_ADVISORY),
          isSquire,
          `trade search squire guardrail mismatch (isSquire=${isSquire})`,
        );

        const shopRes = await captureCli(["trade", "shopping-list", "--offline", "--json"], {
          runtimeDir,
          env,
        });
        assert.equal(shopRes.code, 0, shopRes.stdout + shopRes.stderr);
        assert.equal(
          readWarnings(shopRes.stdout).includes(SQUIRE_ANTI_PRUNING_ADVISORY),
          isSquire,
          `trade shopping-list squire guardrail mismatch (isSquire=${isSquire})`,
        );
      } finally {
        await server.stop();
        fs.rmSync(runtimeDir, { recursive: true, force: true });
      }
    }
  });
});
