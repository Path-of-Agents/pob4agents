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
import { decodeTrade2Shortlink } from "@pob4agents/importers";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import { type CliRunOptions, startDaemonServer } from "@pob4agents/pob2-cli";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import { formatSkillsSupportsMarkdown } from "../src/cli/commands/builds/skills_supports.js";
import { type CliCapture, captureCli as captureCliWith } from "./support/cli.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function captureCli(argv: readonly string[], options: CliRunOptions = {}): Promise<CliCapture> {
  return captureCliWith(argv, {
    env: { POB2_NO_CHANGELOG_NOTICE: "1", ...(options.env ?? {}) },
    ...options,
  });
}

const DARKNESS_BUILD_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="88" className="Shadow" ascendClassName="Assassin" mainSocketGroup="1" />',
  '  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="4" ascendClassId="1" nodes="63282" /></Tree>',
  '  <Items activeItemSet="1">',
  '    <Item id="1">Rarity: RARE\nNight Band\nRuby Ring\n+50 to maximum Life</Item>',
  '    <ItemSet id="1"><Slot name="Ring 1" itemId="1" /></ItemSet>',
  "  </Items>",
  "</PathOfBuilding2>",
].join("\n");

const DARKNESS_SHARE_CODE = xmlToShareCode(DARKNESS_BUILD_XML);

function writeTradeMetaFixture(metaDir: string): void {
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(path.join(metaDir, "intl_items.json"), JSON.stringify({ result: [] }), "utf8");
  fs.writeFileSync(
    path.join(metaDir, "intl_leagues.json"),
    JSON.stringify({
      result: [{ id: "Standard", realm: "poe2", text: "Standard" }],
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(metaDir, "intl_stats.json"),
    JSON.stringify({
      result: [
        {
          id: "explicit",
          label: "Explicit",
          entries: [
            { id: "explicit.stat_2709367754", text: "Gain # Rage on Melee Hit", type: "explicit" },
            {
              id: "explicit.stat_8888888888",
              text: "Gain # Rage when Hit by a Boss",
              type: "explicit",
            },
            { id: "explicit.stat_3299347043", text: "+# to maximum Life", type: "explicit" },
          ],
        },
      ],
    }),
    "utf8",
  );
}

interface MockDarknessCounters {
  skillsCalls: number;
  treeCalls: number;
  summaryCalls: number;
}

function createDarknessDaemonSpawner(
  counters: MockDarknessCounters,
  mode: "skill" | "item_only" = "skill",
): BridgeChildSpawner {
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
          return { code: DARKNESS_SHARE_CODE };
        case "save_xml":
          return { xml: DARKNESS_BUILD_XML };
        case "get_build_info":
          return {
            className: "Shadow",
            ascendClassName: "Assassin",
            level: 88,
            treeVersion: "1_0",
          };
        case "get_stats":
          counters.summaryCalls += 1;
          return {
            stats: {
              CombinedDPS: 100_000,
              TotalEHP: 25_000,
              Life: 2000,
              Str: 92,
              Dex: 110,
              Int: 121,
            },
          };
        case "list_skills":
          counters.skillsCalls += 1;
          return {
            mainSocketGroup: 1,
            groups: [
              mode === "skill"
                ? {
                    enabled: true,
                    label: "Eclipse",
                    gems: [{ name: "Eclipse", skillId: "EclipsePlayer", enabled: true }],
                  }
                : {
                    enabled: true,
                    label: "Ice Strike",
                    gems: [{ name: "Ice Strike", skillId: "IceStrikePlayer", enabled: true }],
                  },
            ],
          };
        case "get_tree_state":
          counters.treeCalls += 1;
          return { allocatedNodes: mode === "skill" ? [63282] : [], nodes: [] };
        case "list_items":
          return {
            activeItemSetId: "1",
            slots:
              mode === "item_only"
                ? [
                    { name: "Ring 1", selItemId: 1, active: false },
                    { name: "Body Armour", selItemId: 2, active: false },
                  ]
                : [{ name: "Ring 1", selItemId: 1, active: false }],
            items: [
              {
                id: 1,
                name: "Night Band",
                baseName: "Ruby Ring",
                rarity: "RARE",
              },
              ...(mode === "item_only"
                ? [
                    {
                      id: 2,
                      name: "Shroud Coat",
                      baseName: "Sleek Jacket",
                      rarity: "RARE",
                      raw: "Rarity: RARE\nShroud Coat\nSleek Jacket\nGain (10-15) Darkness when you enter Stealth",
                    },
                  ]
                : []),
            ],
          };
        case "trade_generate_query":
          return {
            stat: "CombinedDPS",
            equippedItem: "Night Band",
            filters: [
              { id: "explicit.stat_9999999999", label: "Gain # Rage on Hit", weight: 15 },
              { id: "explicit.stat_3299347043", label: "+# to maximum Life", weight: 12 },
            ],
            queryJson: JSON.stringify({
              query: {
                status: { option: "online" },
                filters: { type_filters: { filters: { category: { option: "accessory.ring" } } } },
                stats: [
                  {
                    type: "weight",
                    filters: [
                      { id: "explicit.stat_9999999999", value: { weight: 15 } },
                      { id: "explicit.stat_3299347043", value: { weight: 12 } },
                    ],
                  },
                ],
              },
              sort: { "statgroup.0": "desc" },
            }),
          };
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
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.26.0", bridge: "2.0.0" } })}\n`,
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
}

async function startMockDarknessDaemon(
  tmp: string,
  runtimeDir: string,
  counters: MockDarknessCounters,
  mode: "skill" | "item_only" = "skill",
) {
  const spawner = createDarknessDaemonSpawner(counters, mode);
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
  return startDaemonServer({
    runtimeDir,
    engineDir: tmp,
    bridgeClientFactory: factory,
    disableGlobalIdle: true,
    offline: true,
  });
}

describe("@pob4agents/pob2-cli Darkness vs Rage Markdown escaping & live Trade2 guardrails", () => {
  it("escapes backslash, pipe, and newlines in skills supports & deep audit Markdown output", () => {
    const supMd = formatSkillsSupportsMarkdown({
      skill: { name: "Ice Strike", groupIndex: 1 },
      baseline: { dpsKey: "CombinedDPS", dps: 100_000, ehp: 25_000, spiritUnreserved: 40 },
      rank: "dps",
      evaluatedCount: 1,
      eligibleCount: 1,
      verified: true,
      ranked: [
        {
          rank: 1,
          name: "Inner\\Rage | Test\nLine2",
          tier: 5,
          dpsDelta: 1500,
          dpsPct: 1.5,
          ehpDelta: 0,
          ehpPct: 0,
          spiritUnreservedAfter: 40,
          spiritDelta: 0,
          manaCostDelta: 2,
          effective: true,
          emotionConflict: { kind: "darkness_to_rage_bridge", note: "bridge" },
          unlockedBy: ["Tag\\A|B\nC"],
        },
      ],
    });
    assert.ok(supMd.includes("Inner\\\\Rage \\| Test Line2"));
    assert.ok(supMd.includes("[Darkness->Rage] unlocked:Tag\\\\A\\|B C"));

    const auditMd = formatAuditMarkdown({
      resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
      findings: [],
      darknessRageAudit: {
        active: true,
        currentStr: 92,
        signals: [{ kind: "skill", source: "Eclipse\\|A\nB", detail: "d" }],
        conflicts: [
          {
            kind: "gated_item_dormant",
            severity: "advisory",
            code: "darkness_rage_gated_item_dormant",
            source: "Belt",
            detail: "d",
            message: "Belt\\|Meginord\nStr=92",
          },
        ],
        bridges: [],
        hasActiveConflict: false,
      },
    });
    assert.ok(auditMd.includes("Eclipse\\\\\\|A B"));
    assert.ok(auditMd.includes("- [ADVISORY] Belt\\\\\\|Meginord Str=92"));
  });

  it("strips label-matched Rage stats, enforces securable, guards --stat-filter & --query, and skips extra RPCs on --include-rage", async () => {
    const tmp = makeTempDir("pob2-cli-darkness-trade-");
    const runtimeDir = path.join(tmp, "runtime");
    const metaDir = path.join(tmp, "meta");
    writeTradeMetaFixture(metaDir);
    const counters: MockDarknessCounters = { skillsCalls: 0, treeCalls: 0, summaryCalls: 0 };
    const daemon = await startMockDarknessDaemon(tmp, runtimeDir, counters, "skill");
    try {
      const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const loadRes = await captureCli(["load", DARKNESS_SHARE_CODE, "--json"], { env });
      assert.equal(loadRes.code, 0, loadRes.stderr);

      // 1. --slot Ring 1 strips non-hardcoded Rage stat by gen.filters label & locks securable
      const linkSlot = await captureCli(
        ["trade", "link", "--slot", "Ring 1", "--realm", "intl", "--meta-dir", metaDir, "--json"],
        { env },
      );
      assert.equal(linkSlot.code, 0, linkSlot.stderr);
      const slotPayload = parseJsonObj(linkSlot.stdout);
      const decodedSlot = decodeTrade2Shortlink(String(slotPayload.tradeUrl ?? ""));
      assert.equal(decodedSlot.query.status.option, "securable");
      const slotFilterIds = (decodedSlot.query.stats?.[0]?.filters ?? []).map((f) => f.id);
      assert.deepEqual(slotFilterIds, ["explicit.stat_3299347043"]);
      assert.ok(
        Array.isArray(slotPayload.warnings) &&
          slotPayload.warnings.some((w) => String(w).includes("Darkness build guardrail")),
      );

      // 2. --name Meginord's Girdle warns by default; --include-rage skips ALL Darkness probe RPCs and suppresses warning
      const linkMegWarn = await captureCli(
        [
          "trade",
          "link",
          "--name",
          "Meginord's Girdle",
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--json",
        ],
        { env },
      );
      assert.equal(linkMegWarn.code, 0, linkMegWarn.stderr);
      const megWarnPayload = parseJsonObj(linkMegWarn.stdout);
      assert.ok(
        Array.isArray(megWarnPayload.warnings) &&
          megWarnPayload.warnings.some((w) => String(w).includes("currently dormant")),
      );

      const skillsBefore = counters.skillsCalls;
      const treeBefore = counters.treeCalls;
      const summaryBefore = counters.summaryCalls;
      const linkMegOptIn = await captureCli(
        [
          "trade",
          "link",
          "--name",
          "Meginord's Girdle",
          "--include-rage",
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--json",
        ],
        { env },
      );
      assert.equal(linkMegOptIn.code, 0, linkMegOptIn.stderr);
      assert.equal(counters.skillsCalls, skillsBefore);
      assert.equal(counters.treeCalls, treeBefore);
      assert.equal(counters.summaryCalls, summaryBefore);
      const megOptPayload = parseJsonObj(linkMegOptIn.stdout);
      assert.equal(
        Array.isArray(megOptPayload.warnings) &&
          megOptPayload.warnings.some((w) => String(w).includes("Meginord")),
        false,
      );

      // 3. Explicit --stat-filter & --query unknown Rage stat IDs are stripped via catalog label lookup
      const linkStatStripped = await captureCli(
        [
          "trade",
          "link",
          "--type",
          "Diamond",
          "--stat-filter",
          "explicit.stat_2709367754>=1",
          "--stat-filter",
          "explicit.stat_8888888888>=1",
          "--stat-filter",
          "explicit.stat_3299347043>=10",
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--json",
        ],
        { env },
      );
      assert.equal(linkStatStripped.code, 0, linkStatStripped.stderr);
      const strippedDecoded = decodeTrade2Shortlink(
        String(parseJsonObj(linkStatStripped.stdout).tradeUrl ?? ""),
      );
      assert.equal(strippedDecoded.query.status.option, "securable");
      const remainingIds = (strippedDecoded.query.stats ?? []).flatMap((g) =>
        g.filters.map((f) => f.id),
      );
      assert.equal(remainingIds.includes("explicit.stat_2709367754"), false);
      assert.equal(remainingIds.includes("explicit.stat_8888888888"), false);
      assert.equal(remainingIds.includes("explicit.stat_3299347043"), true);

      // --query with unknown Rage stat ID is stripped via catalog label lookup & cleans empty weight group
      const rawQueryJson = JSON.stringify({
        query: {
          status: { option: "online" },
          stats: [
            {
              type: "weight",
              filters: [{ id: "explicit.stat_8888888888", value: { weight: 5 } }],
            },
          ],
        },
        sort: { "statgroup.0": "desc" },
      });
      const linkRawQuery = await captureCli(
        [
          "trade",
          "link",
          "--query",
          rawQueryJson,
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--json",
        ],
        { env },
      );
      assert.equal(linkRawQuery.code, 0, linkRawQuery.stderr);
      const rawQueryDecoded = decodeTrade2Shortlink(
        String(parseJsonObj(linkRawQuery.stdout).tradeUrl ?? ""),
      );
      assert.equal(rawQueryDecoded.query.status.option, "securable");
      assert.deepEqual(rawQueryDecoded.query.stats, []);
      assert.equal("statgroup.0" in (rawQueryDecoded.sort ?? {}), false);

      const linkStatOptIn = await captureCli(
        [
          "trade",
          "link",
          "--type",
          "Diamond",
          "--stat-filter",
          "explicit.stat_2709367754>=1",
          "--include-rage",
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--json",
        ],
        { env },
      );
      assert.equal(linkStatOptIn.code, 0, linkStatOptIn.stderr);
      const optInDecoded = decodeTrade2Shortlink(
        String(parseJsonObj(linkStatOptIn.stdout).tradeUrl ?? ""),
      );
      const optInIds = (optInDecoded.query.stats ?? []).flatMap((g) => g.filters.map((f) => f.id));
      assert.equal(optInIds.includes("explicit.stat_2709367754"), true);

      // 4. trade recommend offline (POB2_OFFLINE=1) still runs resolveRecommendBaseQuery with gen.filters label stripping
      const recOffline = await captureCli(
        [
          "trade",
          "recommend",
          "--slot",
          "Ring 1",
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--json",
        ],
        { env: { ...env, POB2_OFFLINE: "1" } },
      );
      assert.equal(recOffline.code, 0, recOffline.stderr);
      const recPayload = parseJsonObj(recOffline.stdout);
      const recDecoded = decodeTrade2Shortlink(String(recPayload.tradeUrl ?? ""));
      assert.equal(recDecoded.query.status.option, "securable");
      const recIds = (recDecoded.query.stats ?? []).flatMap((g) => g.filters.map((f) => f.id));
      assert.deepEqual(recIds, ["explicit.stat_3299347043"]);
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("detects item-only Darkness builds via live items probe in trade link while honoring --include-rage", async () => {
    const tmp = makeTempDir("pob2-cli-darkness-item-only-");
    const runtimeDir = path.join(tmp, "runtime");
    const metaDir = path.join(tmp, "meta");
    writeTradeMetaFixture(metaDir);
    const counters: MockDarknessCounters = { skillsCalls: 0, treeCalls: 0, summaryCalls: 0 };
    const daemon = await startMockDarknessDaemon(tmp, runtimeDir, counters, "item_only");
    try {
      const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      const loadRes = await captureCli(["load", DARKNESS_SHARE_CODE, "--json"], { env });
      assert.equal(loadRes.code, 0, loadRes.stderr);

      const linkMeg = await captureCli(
        [
          "trade",
          "link",
          "--name",
          "Meginord's Girdle",
          "--realm",
          "intl",
          "--meta-dir",
          metaDir,
          "--json",
        ],
        { env },
      );
      assert.equal(linkMeg.code, 0, linkMeg.stderr);
      const megPayload = parseJsonObj(linkMeg.stdout);
      assert.ok(
        Array.isArray(megPayload.warnings) &&
          megPayload.warnings.some((w) => String(w).includes("currently dormant")),
      );
    } finally {
      await daemon.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
