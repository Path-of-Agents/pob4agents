// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { describe, it } from "node:test";
import { isRecord, TOKEN_HEADER } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  type BridgeChildSpawner,
  BridgeClient,
  type BridgeClientFactory,
} from "@pob4agents/lua-bridge";
import {
  assertPackagedAssetsHealth,
  httpPostRpc,
  loadWaystoneBricks,
  resolveEffectiveAssetsDir,
  resolvePackagedSsotRoot,
  resolveTrade2MetaDir,
  startDaemonServer,
} from "@pob4agents/pob2-cli";
import {
  CliErrorEnvelopeSchema,
  LoadOutputSchema,
  TRADE2_META_DATA_SUBDIR,
  TRADE2_META_SNAPSHOT_FILES,
} from "@pob4agents/schema";
import {
  REQUIRED_SSOT_TRADE2_META_FILES,
  SSOT_TRADE2_META_SUBDIR,
} from "../src/assets/ssot_required.js";
import { captureCli } from "./support/cli.js";

const SAMPLE_POE2_BONDED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist">
    <PlayerStat stat="FireResist" value="60" />
    <PlayerStat stat="FireOvercap" value="0" />
    <PlayerStat stat="ColdResist" value="75" />
    <PlayerStat stat="ColdOvercap" value="10" />
    <PlayerStat stat="LightningResist" value="55" />
    <PlayerStat stat="LightningOvercap" value="0" />
    <PlayerStat stat="ChaosResist" value="-10" />
    <PlayerStat stat="Str" value="95" />
    <PlayerStat stat="ReqStr" value="110" />
    <PlayerStat stat="Dex" value="120" />
    <PlayerStat stat="ReqDex" value="100" />
    <PlayerStat stat="Int" value="220" />
    <PlayerStat stat="ReqInt" value="180" />
    <PlayerStat stat="Spirit" value="160" />
    <PlayerStat stat="SpiritUnreserved" value="40" />
  </Build>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102,901,902,903" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1">
    <Item id="1">
Item Class: Helmets
Rarity: Rare
Blight Crown
Kamasan Tiara
Sockets: S S
Rune: Greater Desert Rune
Implicits: 2
+12% to Fire Resistance
Bonded: +10% to Cold Resistance
+80 to maximum Life
+35% to Fire Resistance
    </Item>
    <ItemSet id="1">
      <Slot name="Helmet" itemId="1" />
    </ItemSet>
  </Items>
  <Config />
</PathOfBuilding2>`;

const POE1_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding><Build level="95" className="Witch" ascendClassName="Necromancer" /></PathOfBuilding>`;

const SAMPLE_CRAFTED_WAND = `Item Class: Wands
Rarity: Rare
Grim Spire
Siphoning Wand
--------
Item Level: 82
--------
+4 to Level of all Lightning Spell Skills
85% increased Spell Damage
+32% to Critical Damage Bonus
+25 to Intelligence (crafted)
`;

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function createStage3MockFactory(runtimeDir: string): {
  readonly factory: BridgeClientFactory;
  readonly spawnedSlots: string[];
} {
  const spawnedSlots: string[] = [];
  const factory: BridgeClientFactory = (slotName) => {
    const spawner: BridgeChildSpawner = () => {
      spawnedSlots.push(slotName);
      let level = 92;
      let outputRevision = 6;
      let snapLevel = 92;
      const emitter = new EventEmitter();
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const decoder = new StringDecoder("utf8");
      let buf = "";
      let killed = false;
      let exitCode: number | null = null;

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
              let result: Record<string, unknown> = { ok: true };
              switch (parsed.method) {
                case "import_code":
                  result = { ok: true };
                  break;
                case "get_build_info":
                  result = {
                    level,
                    classId: 7,
                    className: "Witch",
                    ascendClassName: "Infernalist",
                    treeVersion: "0_5",
                    mainSocketGroup: 1,
                  };
                  break;
                case "get_tree_state":
                  result = { allocatedNodes: [100, 101, 102], treeVersion: "0_5" };
                  break;
                case "save_xml":
                  result = { xml: SAMPLE_POE2_BONDED_XML };
                  break;
                case "export_code":
                  result = { code: "eJxLLEp0LE5NLgYACk4Chg==" };
                  break;
                case "list_config":
                  result = {
                    sections: [],
                    vars: {},
                    inputs: {},
                    customMods: "",
                    rev: outputRevision,
                  };
                  break;
                case "get_stats":
                  result = {
                    CombinedDPS: 100_000 + level * 1000,
                    FullDPS: 100_000 + level * 1000,
                    TotalEHP: 42_000,
                    Life: 3200,
                    EnergyShield: 2400,
                    Spirit: 160,
                    FireResist: 75,
                    ColdResist: 75,
                    LightningResist: 75,
                    ChaosResist: 10,
                  };
                  break;
                case "cow_snapshot":
                  snapLevel = level;
                  result = { snapshotId: "s1", mode: "cow", scope: "ACTIVE_SETS" };
                  break;
                case "cow_restore":
                  level = snapLevel;
                  outputRevision += 1;
                  result = { ok: true, restored: true };
                  break;
                case "set_build_field":
                  if (p.field === "level" && typeof p.value === "number") {
                    level = p.value;
                    outputRevision += 1;
                  }
                  result = { ok: true, changed: true };
                  break;
                case "list_items":
                  result = { slots: [], items: [] };
                  break;
                case "list_skills":
                  result = { groups: [] };
                  break;
                case "get_notes":
                  result = { text: "" };
                  break;
                case "get_engine_diagnostics":
                  result = { ok: true };
                  break;
                default:
                  result = { ok: true };
                  break;
              }
              stdout.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
            }
          }
          idx = buf.indexOf("\n");
        }
      });

      queueMicrotask(() => {
        stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
        stdout.write(
          `${JSON.stringify({ event: "hello", data: { pobVersion: "0.15.0-s3", bridge: "2.0.0" } })}\n`,
        );
      });

      const child: BridgeChildProcess = Object.assign(emitter, {
        stdin,
        stdout,
        stderr,
        pid: 88888,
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
  return { factory, spawnedSlots };
}

describe("Stage 3 P0 Packaged SSOT Assets Discovery & Health", () => {
  it("resolves sibling <execDir>/assets/ssot first and fails fast when corrupted", async () => {
    // Real path: the locator resolves the executable through symlinks, and macOS tmpdir is one.
    const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ssot-test-")));
    try {
      const fakeExe = path.join(tmpRoot, "pob2.exe");
      const ssot = path.join(tmpRoot, "assets", "ssot");
      fs.writeFileSync(fakeExe, "stub", "utf8");
      for (const rel of [
        path.join("lua", "headless_runner.lua"),
        path.join("lua", "red_text_probe.lua"),
        path.join("data", "affinity_catalog.json.gz"),
        path.join("data", "mechanics_facts.json"),
        path.join("data", "modsview_weights.json.gz"),
        path.join("data", "rune_instill_catalog.json.gz"),
        path.join("data", "poe2_en_bases.json.gz"),
        path.join("data", "poe2_craft_l10n.json.gz"),
        path.join("data", "trade2_meta", "intl_leagues.json"),
        path.join("data", "trade2_meta", "intl_items.json"),
        path.join("data", "trade2_meta", "intl_stats.json"),
        path.join("data", "trade2_meta", "tw_leagues.json"),
        path.join("data", "trade2_meta", "tw_items.json"),
        path.join("data", "trade2_meta", "tw_stats.json"),
        path.join("data", "trade2_meta", "cn_leagues.json"),
        path.join("data", "trade2_meta", "cn_items.json"),
        path.join("data", "trade2_meta", "cn_stats.json"),
        path.join("data", "waystone_bricks.json"),
      ]) {
        const dest = path.join(ssot, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, "{}", "utf8");
      }

      const opts = { execPath: fakeExe, env: {}, forcePackagedCheck: true };
      assert.equal(resolvePackagedSsotRoot(fakeExe), ssot);
      assert.equal(resolveEffectiveAssetsDir(opts), ssot);
      const metaDir = path.join(ssot, "data", "trade2_meta");
      assert.equal(resolveTrade2MetaDir(opts), metaDir);

      const health = assertPackagedAssetsHealth(opts);
      assert.equal(health.ssotAssetsReady, true);
      assert.equal(health.packagedMode, true);
      assert.equal(health.missing.length, 0);
      // The snapshot and the brick table are data files: no group of their own outside data/.
      assert.deepEqual(Object.keys(health.groups), ["lua", "data", "trade2Meta"]);
      assert.equal(health.groups.data.path, path.join(ssot, "data"));
      assert.equal(health.groups.trade2Meta.path, metaDir);

      // The pre-move bundle layout no longer satisfies the check.
      fs.renameSync(metaDir, path.join(ssot, "trade2_meta"));
      assert.throws(
        () => assertPackagedAssetsHealth(opts),
        (err: unknown) =>
          isRecord(err) &&
          err.code === "POE2-ASSET-NOT-FOUND" &&
          String(err.message).includes("data/trade2_meta/intl_leagues.json"),
      );
      // An explicit directory still stands in for the bundled snapshot.
      assert.equal(
        assertPackagedAssetsHealth({ ...opts, metaDir: path.join(ssot, "trade2_meta") })
          .ssotAssetsReady,
        true,
      );
      fs.renameSync(path.join(ssot, "trade2_meta"), metaDir);

      // Corrupt packaged assets -> fail fast with POE2-ASSET-NOT-FOUND
      fs.unlinkSync(path.join(ssot, "data", "waystone_bricks.json"));
      assert.throws(
        () => assertPackagedAssetsHealth(opts),
        (err: unknown) =>
          isRecord(err) &&
          err.code === "POE2-ASSET-NOT-FOUND" &&
          String(err.message).includes("data/waystone_bricks.json"),
      );

      // `pob2 assets --json` surfaces ssotAssetsReady: true in workspace
      const assetsRes = await captureCli(["assets", "--json"], {
        env: { POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(assetsRes.code, 0, assetsRes.stdout);
      const assetsObj = parseJsonObj(assetsRes.stdout);
      assert.equal(assetsObj.ssotAssetsReady, true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("requires the snapshot directory and files that the schema package names", () => {
    // ssot_required.ts cannot import a package (the SEA build loads it as source), so its copy
    // of the names is held equal to the one every package uses.
    assert.equal(SSOT_TRADE2_META_SUBDIR, TRADE2_META_DATA_SUBDIR);
    assert.deepEqual(
      [...REQUIRED_SSOT_TRADE2_META_FILES].sort(),
      [...TRADE2_META_SNAPSHOT_FILES].sort(),
    );
  });

  it("names the directory it searched when a custom assets directory lacks the snapshot or the bricks", () => {
    const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pob2-custom-assets-")));
    try {
      // Enough for the locator to accept the directory, and nothing a command would then read.
      const assetsDir = path.join(tmpRoot, "custom-assets");
      for (const rel of [
        path.join("lua", "headless_runner.lua"),
        path.join("data", "mechanics_facts.json"),
        path.join("data", "modsview_weights.json.gz"),
      ]) {
        const dest = path.join(assetsDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, "{}", "utf8");
      }
      const opts = { assetsDir, env: {} };
      const metaDir = path.join(assetsDir, "data", "trade2_meta");
      const bricksPath = path.join(assetsDir, "data", "waystone_bricks.json");
      const hintOf = (err: unknown): string =>
        isRecord(err) && typeof err.hint === "string" ? err.hint : "";

      // No fallback to the checkout or to the executable's bundle, and no hint that points there.
      assert.throws(
        () => resolveTrade2MetaDir(opts),
        (err: unknown) =>
          isRecord(err) &&
          err.code === "POE2-ASSET-NOT-FOUND" &&
          hintOf(err).includes(`'${metaDir}'`) &&
          !hintOf(err).includes("alongside pob2"),
      );
      assert.throws(
        () => loadWaystoneBricks(opts),
        (err: unknown) =>
          isRecord(err) &&
          err.code === "POE2-ASSET-NOT-FOUND" &&
          hintOf(err).includes(`'${bricksPath}'`) &&
          !hintOf(err).includes("alongside pob2"),
      );

      // An override that holds no snapshot is the thing to fix; the hint says so and names the
      // bundled directory the command would read without it.
      const emptyMeta = path.join(tmpRoot, "empty-meta");
      fs.mkdirSync(emptyMeta);
      assert.throws(
        () => resolveTrade2MetaDir({ ...opts, metaDir: emptyMeta }),
        (err: unknown) =>
          isRecord(err) &&
          err.code === "POE2-ASSET-NOT-FOUND" &&
          String(err.message).includes(emptyMeta) &&
          hintOf(err).includes("--meta-dir or POB2_META_FIXTURE_DIR") &&
          hintOf(err).includes(`'${metaDir}'`),
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("Stage 3 P1-1 Unloaded Slot Fail-Fast, P1-3 Load Fixups & P3 CoW rev Preservation", () => {
  it("fails fast on unloaded slots without phantom creation, preserves rev on preview, and emits all load warnings", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-s3-daemon-"));
    const xmlPath = path.join(runtimeDir, "bonded.xml");
    fs.writeFileSync(xmlPath, SAMPLE_POE2_BONDED_XML, "utf8");
    const env: NodeJS.ProcessEnv = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };
    const { factory, spawnedSlots } = createStage3MockFactory(runtimeDir);
    const running = await startDaemonServer({
      runtimeDir,
      disableGlobalIdle: true,
      offline: true,
      env,
      bridgeClientFactory: factory,
    });

    try {
      // 1. P1-1: Unloaded slot fails fast across read & mutate commands without creating phantom slot
      for (const cmd of [
        ["summary", "--target", "nosuchslot", "--json"],
        ["items", "--target", "nosuchslot", "--json"],
        ["config", "--target", "nosuchslot", "--json"],
        ["export", "--target", "nosuchslot", "--json"],
        ["notes", "--target", "nosuchslot", "--json"],
        ["undo", "--target", "nosuchslot", "--json"],
        ["fix-gaps", "--target", "nosuchslot", "--json"],
        ["spirit", "--target", "nosuchslot", "--json"],
        ["diagnose", "--target", "nosuchslot", "--json"],
        ["what-if", "config", "--level", "95", "--target", "nosuchslot", "--json"],
      ]) {
        const res = await captureCli(cmd, { runtimeDir, env });
        assert.equal(res.code, 1, `${cmd.join(" ")} should exit 1, got: ${res.stdout}`);
        const errEnv = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
        assert.equal(errEnv.ok, false);
        assert.ok(errEnv.error.includes("nosuchslot"), errEnv.error);
      }
      assert.equal(
        spawnedSlots.includes("nosuchslot"),
        false,
        "must not spawn LuaJIT for unloaded slot",
      );
      const statusBefore = parseJsonObj(
        (await captureCli(["status", "--json"], { runtimeDir, env })).stdout,
      );
      const slotsBefore = isRecord(statusBefore.slots) ? statusBefore.slots : {};
      assert.equal(slotsBefore.nosuchslot, undefined, "must not create phantom slot entry");

      // 2. P1-3: Load emits [tree-disconnected] (droppedNodeIds) and silences [bonded-non-shaman] when no Fox Idol is worn
      const loadRes = await captureCli(["load", xmlPath, "--json"], { runtimeDir, env });
      assert.equal(loadRes.code, 0, loadRes.stdout);
      const loadObj = parseJsonObj(loadRes.stdout);
      LoadOutputSchema.parse(loadObj);
      assert.equal(loadObj.disconnectedNodesDropped, 3);
      assert.equal(loadObj.requestedNodeCount, 6);
      assert.equal(loadObj.loadedNodeCount, 3);
      assert.deepEqual(loadObj.droppedNodeIds, [901, 902, 903]);
      const warnings = Array.isArray(loadObj.warnings) ? loadObj.warnings.map(String) : [];
      assert.equal(warnings.filter((w) => w.includes("[tree-disconnected]")).length, 1);
      assert.equal(warnings.filter((w) => w.includes("[bonded-non-shaman]")).length, 0);

      // 3. P3: Non---apply what-if preview preserves exact slot rev AND config --json raw.rev
      const cfgBefore = (await captureCli(["config", "--json"], { runtimeDir, env })).stdout;
      const statusLoaded = parseJsonObj(
        (await captureCli(["status", "--json"], { runtimeDir, env })).stdout,
      );
      const revBefore = isRecord(statusLoaded.main) ? statusLoaded.main.rev : null;
      assert.equal(revBefore, 1);

      const preview = await captureCli(["what-if", "config", "--level", "96", "--json"], {
        runtimeDir,
        env,
      });
      assert.equal(preview.code, 0, preview.stdout);
      const previewObj = parseJsonObj(preview.stdout);
      assert.equal(previewObj.applied, false);
      assert.equal(previewObj.rev, revBefore);

      const cfgAfter = (await captureCli(["config", "--json"], { runtimeDir, env })).stdout;
      assert.equal(cfgAfter, cfgBefore, "config --json must stay byte-identical after CoW preview");
      const statusAfter = parseJsonObj(
        (await captureCli(["status", "--json"], { runtimeDir, env })).stdout,
      );
      assert.equal(isRecord(statusAfter.main) ? statusAfter.main.rev : null, revBefore);
    } finally {
      await running.stop().catch(() => {});
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});

describe("Stage 3 P2-1 Multi-Chunk >64KB UTF-8 Safety Across Daemon HTTP", () => {
  it("decodes >80KB Chinese RPC payloads split mid-codepoint with 0 U+FFFD across 15 runs", async () => {
    const phrase = "这也意味着你的近期有击中。";
    const bigText = phrase.repeat(2600);
    const responseBody = Buffer.from(
      JSON.stringify({ ok: true, game: "poe2", text: bigText }),
      "utf8",
    );
    assert.ok(responseBody.length > 80_000, `expected >80KB payload, got ${responseBody.length}`);

    const server = http.createServer((req, res) => {
      const reqChunks: Buffer[] = [];
      req.on("data", (c: Buffer | string) => {
        reqChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8"));
      });
      req.on("end", () => {
        const reqText = Buffer.concat(reqChunks).toString("utf8");
        assert.equal(reqText.includes("\ufffd"), false);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        // Slice intentionally on a non-multiple-of-3 boundary (4097 bytes) to split 3-byte CJK chars.
        for (let off = 0; off < responseBody.length; off += 4097) {
          res.write(responseBody.subarray(off, Math.min(responseBody.length, off + 4097)));
        }
        res.end();
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const addr = server.address();
      assert.ok(addr !== null && typeof addr === "object");
      const hashes = new Set<string>();
      for (let run = 0; run < 15; run += 1) {
        const reply = await httpPostRpc("127.0.0.1", addr.port, "tok", {
          action: "config",
          params: { probe: phrase.repeat(500) },
        });
        assert.equal(reply.statusCode, 200);
        const text = String(reply.body.text ?? "");
        assert.equal(text.includes("\ufffd"), false, `U+FFFD corruption detected on run ${run}`);
        assert.equal(text, bigText);
        hashes.add(crypto.createHash("sha256").update(text, "utf8").digest("hex"));
      }
      assert.equal(hashes.size, 1, "all 15 runs must produce identical SHA-256");

      // Also verify real daemon server decodes chunked >70KB UTF-8 request body safely.
      const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-utf8-srv-"));
      const daemon = await startDaemonServer({
        runtimeDir: rt,
        disableGlobalIdle: true,
        offline: true,
        env: { POB2_RUNTIME_DIR: rt },
      });
      try {
        const reqBuf = Buffer.from(
          JSON.stringify({
            action: "slot_red_text_gate",
            params: { red_text_ack: phrase.repeat(2200) },
          }),
          "utf8",
        );
        assert.ok(reqBuf.length > 70_000);
        const statusCode = await new Promise<number>((resolve, reject) => {
          const r = http.request(
            {
              hostname: daemon.host,
              port: daemon.port,
              path: "/rpc",
              method: "POST",
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Content-Length": String(reqBuf.length),
                [TOKEN_HEADER]: daemon.token,
              },
            },
            (res) => {
              res.resume();
              res.on("end", () => resolve(res.statusCode ?? 0));
            },
          );
          r.on("error", reject);
          for (let off = 0; off < reqBuf.length; off += 4097) {
            r.write(reqBuf.subarray(off, Math.min(reqBuf.length, off + 4097)));
          }
          r.end();
        });
        assert.equal(statusCode, 200);
      } finally {
        await daemon.stop().catch(() => {});
        fs.rmSync(rt, { recursive: true, force: true });
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("Stage 3 P1-4 Waystone --list, P2-3 Migration Hints, fix-gaps --build & craftedSlot", () => {
  it("lists waystone bricks and supports Chinese --avoid aliases", async () => {
    const listRes = await captureCli(["regex", "waystone", "--list", "--realm", "cn", "--json"]);
    assert.equal(listRes.code, 0, listRes.stdout);
    const listObj = parseJsonObj(listRes.stdout);
    assert.equal(listObj.ok, true);
    assert.equal(listObj.realm, "cn");
    assert.ok(typeof listObj.count === "number" && listObj.count >= 16);
    assert.ok(Array.isArray(listObj.bricks));

    const listBricksRes = await captureCli(["regex", "waystone", "--list-bricks", "--json"]);
    assert.equal(listBricksRes.code, 0, listBricksRes.stdout);

    const cnRes = await captureCli([
      "regex",
      "waystone",
      "--avoid",
      "最大抗性,无法回复",
      "--realm",
      "cn",
      "--json",
    ]);
    assert.equal(cnRes.code, 0, cnRes.stdout);
    const cnObj = parseJsonObj(cnRes.stdout);
    const covered = Array.isArray(cnObj.coveredTargets) ? cnObj.coveredTargets : [];
    assert.ok(covered.includes("minus_max_res"));
    assert.ok(covered.includes("no_regen"));
    assert.ok(String(cnObj.regex).startsWith('"!'));
  });

  it("emits structured migration ruleIds for uniques, rank-instill, and flat what-if flags", async () => {
    const cases = [
      { argv: ["uniques", "--slot", "Helmet", "--json"], ruleId: "POE2_CLI_UNIQUES_TO_ITEM_DB" },
      {
        argv: ["rank-instill", "--budget", "20", "--json"],
        ruleId: "POE2_CLI_RANK_INSTILL_TO_INSTILL_RANK",
      },
      {
        argv: ["what-if", "--tree-node", "123", "--json"],
        ruleId: "POE2_CLI_WHATIF_DOMAIN_SUBCOMMAND",
      },
      {
        argv: ["what-if", "--slot", "Helmet", "--item-file", "helm.txt", "--json"],
        ruleId: "POE2_CLI_WHATIF_DOMAIN_SUBCOMMAND",
      },
    ];
    for (const c of cases) {
      const res = await captureCli(c.argv);
      assert.equal(res.code, 1, `${c.argv.join(" ")} expected exit 1`);
      const env = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
      assert.equal(env.ruleId, c.ruleId);
      assert.ok(typeof env.hint === "string" && env.hint.length > 0);
      assert.ok(typeof env.equivalentCommand === "string" && env.equivalentCommand.length > 0);
    }
  });

  it("supports fix-gaps --build <xml|json> (rejecting PoE1) and emits craftedSlot in craft inspect", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-fixgaps-build-"));
    try {
      const poe2Xml = path.join(tmpDir, "build.xml");
      const poe1Xml = path.join(tmpDir, "poe1.xml");
      const sumJson = path.join(tmpDir, "summary.json");
      fs.writeFileSync(poe2Xml, SAMPLE_POE2_BONDED_XML, "utf8");
      fs.writeFileSync(poe1Xml, POE1_XML, "utf8");
      fs.writeFileSync(
        sumJson,
        JSON.stringify({ fireTotal: 60, coldTotal: 75, lightningTotal: 75, chaosTotal: 0 }),
        "utf8",
      );

      const xmlRes = await captureCli(["fix-gaps", "--build", poe2Xml, "--json"]);
      assert.equal(xmlRes.code, 0, xmlRes.stdout);
      const xmlObj = parseJsonObj(xmlRes.stdout);
      assert.equal(xmlObj.evalMode, "offline_xml");
      assert.equal(xmlObj.baselineSource, "xml_player_stats");
      assert.equal(xmlObj.equippedSlotCount, 1);

      const jsonRes = await captureCli(["fix-gaps", "--build", sumJson, "--json"]);
      assert.equal(jsonRes.code, 0, jsonRes.stdout);
      assert.equal(parseJsonObj(jsonRes.stdout).evalMode, "offline_summary");

      const poe1Res = await captureCli(["fix-gaps", "--build", poe1Xml, "--json"]);
      assert.equal(poe1Res.code, 1);
      assert.equal(
        CliErrorEnvelopeSchema.parse(JSON.parse(poe1Res.stdout)).code,
        "POE2-CROSS-GAME-BLOCK",
      );

      const inspRes = await captureCli([
        "craft",
        "inspect",
        "--text",
        SAMPLE_CRAFTED_WAND,
        "--json",
      ]);
      assert.equal(inspRes.code, 0, inspRes.stdout);
      const inspObj = parseJsonObj(inspRes.stdout);
      assert.ok(isRecord(inspObj.craftedSlot));
      assert.equal(inspObj.craftedSlot.max, 1);
      assert.equal(inspObj.craftedSlot.count, inspObj.craftedModCount);
      assert.equal(inspObj.craftedSlot.occupied, Number(inspObj.craftedModCount) >= 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reads and writes UTF-8 CLI files cleanly under a Windows CJK temporary directory path", async () => {
    const cjkDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-中文路径测试-"));
    try {
      const nestedDir = path.join(cjkDir, "国服装备", "官译校验");
      fs.mkdirSync(nestedDir, { recursive: true });
      const itemFile = path.join(nestedDir, "卡玛萨头冠-测试.txt");
      const outJsonFile = path.join(nestedDir, "输出报告-官译.json");
      fs.writeFileSync(itemFile, SAMPLE_CRAFTED_WAND, "utf8");

      const res = await captureCli(
        ["craft", "inspect", "--file", itemFile, "--json", "--out", outJsonFile],
        { cwd: nestedDir, env: { POB2_OFFLINE: "1", POB2_NO_CHANGELOG_NOTICE: "1" } },
      );
      assert.equal(res.code, 0, res.stderr || res.stdout);
      assert.ok(fs.existsSync(outJsonFile), "expected --out JSON file under CJK directory");
      const rawOut = fs.readFileSync(outJsonFile, "utf8");
      assert.equal(rawOut.includes("\ufffd"), false, "no U+FFFD replacement char allowed");
      const parsedOut = parseJsonObj(rawOut);
      assert.equal(parsedOut.ok, true);
      assert.equal(parsedOut.baseType, "Siphoning Wand");
      assert.equal(parsedOut.itemName, "Grim Spire");
    } finally {
      fs.rmSync(cjkDir, { recursive: true, force: true });
    }
  });
});
