// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  type KnownFolderExecRunner,
  WINDOWS_FOLDERID_DOCUMENTS_GUID,
} from "@pob4agents/build-import";
import { isRecord, TOKEN_HEADER, xmlToShareCode } from "@pob4agents/core";
import { CLI_VERSION, writeDaemonState } from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema, DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const SAMPLE_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Duelist" ascendClassName="Master at Arms" mainSocketGroup="1" />
  <Tree activeSpec="2">
    <Spec title="Campaign (Lv 1-45)" treeVersion="1_0" classId="3" ascendClassId="0" nodes="4,52">
      <WeaponSet1 nodes="52" />
    </Spec>
    <Spec title="Endgame (Lv 46-100)" treeVersion="1_0" classId="3" ascendClassId="1" nodes="4,55,60,71,37">
      <WeaponSet1 nodes="55" />
      <WeaponSet2 nodes="60" />
      <WeaponSet3 nodes="71" />
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true">
        <Gem enabled="true" nameSpec="Earthquake" gemId="Metadata/Items/Gems/SkillGemEarthquake" />
        <Gem enabled="true" nameSpec="Fast Forward" gemId="Metadata/Items/Gems/SupportGemFastForward" />
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: UNIQUE
Ingenuity
Utility Belt
--------
+2 Charm Slots
    </Item>
    <Item id="2">
Rarity: MAGIC
Ultimate Life Flask
    </Item>
    <Item id="3">
Rarity: MAGIC
Thawing Charm
    </Item>
    <Item id="4">
Rarity: MAGIC
Stone Charm
    </Item>
    <ItemSet id="1">
      <Slot name="Belt" itemId="1" />
      <Slot name="Flask 1" itemId="2" />
      <Slot name="Charm 1" itemId="3" />
      <Slot name="Charm 6" itemId="4" />
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

interface FakeExportDaemon {
  readonly runtimeDir: string;
  readonly env: NodeJS.ProcessEnv;
  getHits(): number;
  close(): Promise<void>;
}

async function startFakeExportDaemon(xml: string): Promise<FakeExportDaemon> {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-export-build-"));
  const token = "test-daemon-token-build-export";
  const code = xmlToShareCode(xml);
  let hits = 0;

  const server = http.createServer((req, res) => {
    hits += 1;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    req.on("end", () => {
      if (req.headers[TOKEN_HEADER.toLowerCase()] !== token) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
        return;
      }
      const bodyObj = parseJsonObj(Buffer.concat(chunks).toString("utf8"));
      assert.equal(bodyObj.action, "export");
      const params = isRecord(bodyObj.params) ? bodyObj.params : {};
      const includeXml = params.include_xml === true || params.format === "xml";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          result: includeXml ? { code, xml, format: "xml" } : { code, format: "code" },
        }),
      );
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");

  writeDaemonState(runtimeDir, {
    game: "poe2",
    protocol: DAEMON_PROTOCOL_VERSION,
    cli_version: CLI_VERSION,
    pid: process.pid,
    host: "127.0.0.1",
    port: addr.port,
    token,
    started_at: new Date().toISOString(),
    pob_dir: runtimeDir,
  });

  return {
    runtimeDir,
    env: {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_NO_CHANGELOG_NOTICE: "1",
    },
    getHits: () => hits,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    },
  };
}

describe("pob2 export --format build CLI command", () => {
  it("exports raw .build JSON, --out file, --lang zh-CN/zh-TW/en unique_name gating, --merge-stages, and --drop-weapon-set 3", async () => {
    const daemon = await startFakeExportDaemon(SAMPLE_BUILD_XML);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-export-out-"));
    try {
      // 1. Raw .build JSON stdout (default zh-CN omits unique_name)
      const rawCn = await captureCli(["export", "--format", "build"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(rawCn.code, 0, rawCn.stderr);
      const cnBuild = parseJsonObj(rawCn.stdout);
      assert.equal(cnBuild.ascendancy, "Duelist1");
      assert.ok(Array.isArray(cnBuild.inventory_slots));
      for (const s of cnBuild.inventory_slots) {
        assert.ok(isRecord(s));
        assert.equal(s.unique_name, undefined);
      }

      // 2. --lang en --out <file> writes complete .build JSON including unique_name & Flask1 slot_x 0..7
      const outPath = path.join(outDir, "duelist.build");
      const enOut = await captureCli(
        ["export", "--format", "build", "--lang", "en", "--out", outPath],
        {
          runtimeDir: daemon.runtimeDir,
          env: daemon.env,
        },
      );
      assert.equal(enOut.code, 0, enOut.stderr);
      assert.ok(fs.existsSync(outPath));
      const enBuild = parseJsonObj(fs.readFileSync(outPath, "utf8"));
      assert.ok(Array.isArray(enBuild.inventory_slots));
      const beltSlot = enBuild.inventory_slots.find(
        (s) => isRecord(s) && s.inventory_id === "Belt1",
      );
      assert.ok(isRecord(beltSlot) && beltSlot.unique_name === "Ingenuity");
      const flaskSlots = enBuild.inventory_slots.filter(
        (s) => isRecord(s) && s.inventory_id === "Flask1",
      );
      assert.deepEqual(
        flaskSlots.map((s) => (isRecord(s) ? s.slot_x : -1)),
        [0, 2, 7],
      );

      // 3. --lang zh-TW --json omits unique_name
      const twJson = await captureCli(
        ["export", "--format", "build", "--lang", "zh-TW", "--json"],
        {
          runtimeDir: daemon.runtimeDir,
          env: daemon.env,
        },
      );
      assert.equal(twJson.code, 0, twJson.stderr);
      assert.equal(twJson.stderr, "");
      const twEnv = parseJsonObj(twJson.stdout);
      assert.equal(twEnv.ok, true);
      assert.equal(twEnv.format, "build");
      assert.equal(twEnv.lang, "zh-TW");
      const twStats = isRecord(twEnv.stats) ? twEnv.stats : {};
      assert.equal(twStats.uniqueNamesEmitted, 0);
      assert.equal(twStats.uniqueNamesOmittedForLocale, 1);

      // 4. --merge-stages --json merges both <Spec> stages cleanly
      const mergedJson = await captureCli(
        ["export", "--format", "build", "--merge-stages", "--lang", "en", "--json"],
        {
          runtimeDir: daemon.runtimeDir,
          env: daemon.env,
        },
      );
      assert.equal(mergedJson.code, 0, mergedJson.stderr);
      const mergedEnv = parseJsonObj(mergedJson.stdout);
      assert.equal(mergedEnv.mergeStages, true);
      const mergedStats = isRecord(mergedEnv.stats) ? mergedEnv.stats : {};
      assert.equal(mergedStats.stageCount, 2);

      // 5. --drop-weapon-set 3 strips WS3 before generating .build JSON
      const droppedWs3 = await captureCli(
        ["export", "--format", "build", "--drop-weapon-set", "3", "--json"],
        {
          runtimeDir: daemon.runtimeDir,
          env: daemon.env,
        },
      );
      assert.equal(droppedWs3.code, 0, droppedWs3.stderr);
      const droppedEnv = parseJsonObj(droppedWs3.stdout);
      const droppedStats = isRecord(droppedEnv.stats) ? droppedEnv.stats : {};
      assert.equal(droppedStats.weaponSet3Nodes, 0);
    } finally {
      await daemon.close();
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("writes directly to PoE2 BuildPlanner dir with --write-game-dir via injectable Windows SHGetKnownFolderPath seam", async () => {
    const daemon = await startFakeExportDaemon(SAMPLE_BUILD_XML);
    const fakeOneDriveDocs = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-onedrive-docs-"));
    let capturedScript = "";
    const runner: KnownFolderExecRunner = (_cmd, args) => {
      capturedScript = args.join(" ");
      return { status: 0, stdout: `${fakeOneDriveDocs}\r\n`, stderr: "" };
    };

    try {
      const writeJson = await captureCli(
        ["export", "--format", "build", "--write-game-dir", "--lang", "en", "--json"],
        {
          runtimeDir: daemon.runtimeDir,
          env: daemon.env,
          platform: "win32",
          knownFolderRunner: runner,
        },
      );
      assert.equal(writeJson.code, 0, writeJson.stderr);
      assert.ok(capturedScript.includes("SHGetKnownFolderPath"));
      assert.ok(capturedScript.includes(WINDOWS_FOLDERID_DOCUMENTS_GUID));

      const envObj = parseJsonObj(writeJson.stdout);
      assert.equal(envObj.ok, true);
      assert.equal(envObj.gameBuildsDirMethod, "win32_shgetknownfolderpath");
      assert.equal(typeof envObj.writtenPath, "string");
      const writtenPath = typeof envObj.writtenPath === "string" ? envObj.writtenPath : "";
      assert.ok(writtenPath.endsWith(".build"));
      assert.ok(fs.existsSync(writtenPath));
      const writtenDoc = parseJsonObj(fs.readFileSync(writtenPath, "utf8"));
      assert.equal(writtenDoc.ascendancy, "Duelist1");

      // Non-JSON mode prints concise write confirmation
      const writeText = await captureCli(
        ["export", "--format", "build", "--write-game-dir", "--lang", "zh-CN"],
        {
          runtimeDir: daemon.runtimeDir,
          env: daemon.env,
          platform: "win32",
          knownFolderRunner: runner,
        },
      );
      assert.equal(writeText.code, 0, writeText.stderr);
      assert.ok(writeText.stdout.includes("Wrote PoE2 .build file:"));
    } finally {
      await daemon.close();
      fs.rmSync(fakeOneDriveDocs, { recursive: true, force: true });
    }
  });

  it("fails closed on unknown passive node IDs and fails fast on invalid export flag combinations", async () => {
    const badNodeXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="80" className="Witch" ascendClassName="Infernalist" />
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="4,777777" /></Tree>
</PathOfBuilding2>`;
    const daemon = await startFakeExportDaemon(badNodeXml);
    try {
      const invalidFlagCases: readonly (readonly string[])[] = [
        ["export", "--format", "invalid", "--json"],
        ["export", "--merge-stages", "--json"],
        ["export", "--write-game-dir", "--json"],
        ["export", "--format", "build", "--xml", "--json"],
        ["export", "--format", "build", "--share", "poe2db", "--json"],
      ];
      for (const argv of invalidFlagCases) {
        const res = await captureCli(argv, {
          runtimeDir: daemon.runtimeDir,
          env: daemon.env,
        });
        assert.equal(res.code, 1, `Expected exit 1 for ${argv.join(" ")}`);
        const errEnv = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
        assert.equal(errEnv.code, "POE2-INVALID-ARGS");
      }
      assert.equal(daemon.getHits(), 0, "Invalid flags must fail fast before calling daemon");

      // Unknown passive ID fails closed with exit 1
      const failClosed = await captureCli(["export", "--format", "build", "--json"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(failClosed.code, 1);
      const failEnv = CliErrorEnvelopeSchema.parse(JSON.parse(failClosed.stdout));
      assert.equal(failEnv.code, "POE2-IMPORT-ERROR");
      assert.ok(failEnv.error.includes("777777"));
    } finally {
      await daemon.close();
    }
  });
});
