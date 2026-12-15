// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, shareCodeToXml, TOKEN_HEADER, xmlToShareCode } from "@pob4agents/core";
import { createNodeHttpTransport, type HttpTransport } from "@pob4agents/importers";
import { CLI_VERSION, writeDaemonState } from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema, DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const SAMPLE_POE2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="93" className="Witch" ascendClassName="Infernalist" />
  <Notes>Export PoE2DB CLI test build</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102" /></Tree>
</PathOfBuilding2>`;

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

interface FakeDaemonHarness {
  readonly runtimeDir: string;
  readonly env: NodeJS.ProcessEnv;
  getHits(): number;
  close(): Promise<void>;
}

async function startFakeDaemon(code: string, xml: string): Promise<FakeDaemonHarness> {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-export-share-"));
  const token = "test-daemon-token-export";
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
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const bodyObj = parseJsonObj(rawBody);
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

interface LoopbackPoe2DbServer {
  readonly uploadedBodies: string[];
  readonly transport: HttpTransport;
  close(): Promise<void>;
}

async function startLoopbackPoe2Db(shareId: string): Promise<LoopbackPoe2DbServer> {
  const uploadedBodies: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    req.on("end", () => {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/pob/api/gen");
      uploadedBodies.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`https://poe2db.tw/pob/${shareId}`);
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
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const rawTransport = createNodeHttpTransport(null, {});

  const transport: HttpTransport = async (spec) => {
    assert.equal(spec.url, "https://poe2db.tw/pob/api/gen");
    const parsed = new URL(spec.url);
    return rawTransport({
      ...spec,
      url: `${baseUrl}${parsed.pathname}${parsed.search}`,
    });
  };

  return {
    uploadedBodies,
    transport,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("pob2 export --share poe2db CLI command", () => {
  it("exports PoE2DB links across --lang variants, POB2_LANG default, Markdown, --json, and --fields", async () => {
    const sampleCode = xmlToShareCode(SAMPLE_POE2_XML);
    const daemon = await startFakeDaemon(sampleCode, SAMPLE_POE2_XML);
    const poe2db = await startLoopbackPoe2Db("CliTest_99");

    try {
      // 1. Explicit --lang en: Markdown omits redundant Canonical URL and never dumps raw share code.
      const enMd = await captureCli(["export", "--share", "poe2db", "--lang", "en"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
        httpTransport: poe2db.transport,
      });
      assert.equal(enMd.code, 0, enMd.stderr);
      assert.equal(
        enMd.stdout.trim(),
        [
          "PoE2DB Share Link: https://poe2db.tw/pob/CliTest_99",
          "Raw URL: https://poe2db.tw/pob/CliTest_99/raw",
        ].join("\n"),
      );
      assert.ok(!enMd.stdout.includes(sampleCode));

      // 2. Explicit --lang zh-CN: Markdown includes Canonical URL alongside localized link.
      const cnMd = await captureCli(["export", "--share", "POE2DB", "--lang", "zh-CN"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
        httpTransport: poe2db.transport,
      });
      assert.equal(cnMd.code, 0, cnMd.stderr);
      assert.equal(
        cnMd.stdout.trim(),
        [
          "PoE2DB Share Link: https://poe2db.tw/cn/pob/CliTest_99",
          "Canonical URL: https://poe2db.tw/pob/CliTest_99",
          "Raw URL: https://poe2db.tw/pob/CliTest_99/raw",
        ].join("\n"),
      );

      // 3. Omitted --lang derives from POB2_LANG (zh-TW) and emits structured --json payload.
      const twJson = await captureCli(["export", "--share", "poe2db", "--json"], {
        runtimeDir: daemon.runtimeDir,
        env: { ...daemon.env, POB2_LANG: "zh-TW" },
        httpTransport: poe2db.transport,
      });
      assert.equal(twJson.code, 0, twJson.stdout);
      const twObj = parseJsonObj(twJson.stdout);
      assert.equal(twObj.ok, true);
      assert.equal(twObj.code, sampleCode);
      assert.ok(isRecord(twObj.share));
      assert.deepEqual(twObj.share, {
        provider: "poe2db",
        id: "CliTest_99",
        lang: "zh-TW",
        url: "https://poe2db.tw/tw/pob/CliTest_99",
        canonicalUrl: "https://poe2db.tw/pob/CliTest_99",
        rawUrl: "https://poe2db.tw/pob/CliTest_99/raw",
      });

      // 4. --fields share.url,share.rawUrl projects cleanly.
      const projected = await captureCli(
        [
          "export",
          "--share",
          "poe2db",
          "--lang",
          "zh-CN",
          "--json",
          "--fields",
          "share.url,share.rawUrl",
        ],
        {
          runtimeDir: daemon.runtimeDir,
          env: daemon.env,
          httpTransport: poe2db.transport,
        },
      );
      assert.equal(projected.code, 0, projected.stdout);
      const projObj = parseJsonObj(projected.stdout);
      assert.equal(projObj.ok, true);
      assert.ok(isRecord(projObj.share));
      assert.equal(projObj.share.url, "https://poe2db.tw/cn/pob/CliTest_99");
      assert.equal(projObj.share.rawUrl, "https://poe2db.tw/pob/CliTest_99/raw");
      assert.equal(projObj.code, undefined);

      // 5. Baseline export without --share stays 100% unchanged and makes zero PoE2DB requests.
      const beforeUploads = poe2db.uploadedBodies.length;
      const baseCode = await captureCli(["export"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
        httpTransport: poe2db.transport,
      });
      assert.equal(baseCode.code, 0, baseCode.stderr);
      assert.equal(baseCode.stdout.trim(), sampleCode);

      const baseXml = await captureCli(["export", "--xml"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
        httpTransport: poe2db.transport,
      });
      assert.equal(baseXml.code, 0, baseXml.stderr);
      assert.equal(baseXml.stdout.trim(), SAMPLE_POE2_XML);
      assert.equal(poe2db.uploadedBodies.length, beforeUploads);
      assert.equal(poe2db.uploadedBodies[0], sampleCode);
    } finally {
      await poe2db.close();
      await daemon.close();
    }
  });

  it("rejects invalid --share/--lang, XML combinations, and offline mode BEFORE calling daemon", async () => {
    const sampleCode = xmlToShareCode(SAMPLE_POE2_XML);
    const daemon = await startFakeDaemon(sampleCode, SAMPLE_POE2_XML);
    let poe2dbCalls = 0;
    const countingTransport: HttpTransport = async () => {
      poe2dbCalls += 1;
      throw new Error("Transport must not be called");
    };

    try {
      const invalidCases: ReadonlyArray<{
        readonly argv: readonly string[];
        readonly env?: NodeJS.ProcessEnv;
        readonly expectedCode: string;
      }> = [
        {
          argv: ["export", "--share", "pobb.in", "--json"],
          expectedCode: "POE2-INVALID-ARGS",
        },
        {
          argv: ["export", "--share", "poe2db", "--lang", "fr", "--json"],
          expectedCode: "POE2-INVALID-ARGS",
        },
        {
          argv: ["export", "--lang", "zh-CN", "--json"],
          expectedCode: "POE2-INVALID-ARGS",
        },
        {
          argv: ["export", "--xml", "--lang", "zh-CN", "--json"],
          expectedCode: "POE2-INVALID-ARGS",
        },
        {
          argv: ["export", "--share", "poe2db", "--xml", "--json"],
          expectedCode: "POE2-INVALID-ARGS",
        },
        {
          argv: ["export", "--share", "poe2db", "--format", "xml", "--json"],
          expectedCode: "POE2-INVALID-ARGS",
        },
        {
          argv: ["export", "--share", "poe2db", "--offline", "--json"],
          expectedCode: "POE2-OFFLINE-BLOCKED",
        },
        {
          argv: ["export", "--share", "poe2db", "--json"],
          env: { ...daemon.env, POB2_OFFLINE: "1" },
          expectedCode: "POE2-OFFLINE-BLOCKED",
        },
        {
          argv: ["export", "--drop-weapon-set", "4", "--json"],
          expectedCode: "POE2-INVALID-ARGS",
        },
        {
          argv: ["export", "--drop-weapon-set", "0", "--json"],
          expectedCode: "POE2-INVALID-ARGS",
        },
      ];

      for (const tc of invalidCases) {
        const res = await captureCli(tc.argv, {
          runtimeDir: daemon.runtimeDir,
          env: tc.env ?? daemon.env,
          httpTransport: countingTransport,
        });
        assert.equal(res.code, 1, `Expected exit 1 for ${tc.argv.join(" ")}`);
        const errEnv = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
        assert.equal(errEnv.code, tc.expectedCode);
      }

      assert.equal(
        daemon.getHits(),
        0,
        "Fail-fast validation and offline block must not call daemon",
      );
      assert.equal(poe2dbCalls, 0);
    } finally {
      await daemon.close();
    }
  });

  it("warns on non-empty <WeaponSet3> during --share poe2db and strips WS3 side-effect-free with --drop-weapon-set 3", async () => {
    const ws3Xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      '  <Build level="93" className="Duelist" ascendClassName="Master at Arms" />',
      '  <Tree activeSpec="1">',
      '    <Spec treeVersion="1_0" nodes="10,101,201,301,302,999">',
      '      <WeaponSet1 nodes="101,999" />',
      '      <WeaponSet2 nodes="201,999" />',
      '      <WeaponSet3 nodes="301,302,999" />',
      "      <Overrides>",
      '        <AttributeOverride strNodes="301,101" dexNodes="999" intNodes="" />',
      "      </Overrides>",
      "    </Spec>",
      "  </Tree>",
      "</PathOfBuilding2>",
    ].join("\n");
    const ws3Code = xmlToShareCode(ws3Xml);
    const daemon = await startFakeDaemon(ws3Code, ws3Xml);
    const poe2db = await startLoopbackPoe2Db("MaaWs3_01");

    try {
      // 1. --share poe2db without --drop-weapon-set emits structured warning & Markdown warning.
      const warnJson = await captureCli(["export", "--share", "poe2db", "--json"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
        httpTransport: poe2db.transport,
      });
      assert.equal(warnJson.code, 0, warnJson.stderr);
      const warnObj = parseJsonObj(warnJson.stdout);
      assert.ok(Array.isArray(warnObj.warnings));
      assert.equal(warnObj.warnings.length, 1);
      assert.ok(String(warnObj.warnings[0]).includes("poe2db.tw"));
      assert.ok(String(warnObj.warnings[0]).includes("--drop-weapon-set 3"));

      const warnMd = await captureCli(["export", "--share", "poe2db", "--lang", "en"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
        httpTransport: poe2db.transport,
      });
      assert.equal(warnMd.code, 0, warnMd.stderr);
      assert.ok(warnMd.stdout.includes("- [warning]"));
      assert.ok(warnMd.stdout.includes("<WeaponSet3>"));

      // 2. --share poe2db --drop-weapon-set 3 strips WS3 before upload and suppresses the warning.
      const cleanJson = await captureCli(
        ["export", "--share", "poe2db", "--drop-weapon-set", "3", "--json"],
        {
          runtimeDir: daemon.runtimeDir,
          env: daemon.env,
          httpTransport: poe2db.transport,
        },
      );
      assert.equal(cleanJson.code, 0, cleanJson.stderr);
      const cleanObj = parseJsonObj(cleanJson.stdout);
      assert.equal(cleanObj.warnings, undefined);
      assert.deepEqual(cleanObj.droppedWeaponSet, {
        weaponSet: 3,
        changed: true,
        removedNodeCount: 2,
        removedNodeIds: [301, 302],
        removedAttributeOverrideIds: [301],
        removedSocketNodeIds: [],
      });
      const uploadedCode = poe2db.uploadedBodies[poe2db.uploadedBodies.length - 1] ?? "";
      const uploadedXml = shareCodeToXml(uploadedCode);
      assert.ok(!uploadedXml.includes("<WeaponSet3"));
      assert.ok(uploadedXml.includes('strNodes="101"'));
      assert.ok(!uploadedXml.includes("301"));
      assert.ok(uploadedXml.includes('nodes="10,101,201,999"'));

      // 3. --drop-weapon-set 3 --xml strips WS3 cleanly without contacting PoE2DB.
      const beforeUploads = poe2db.uploadedBodies.length;
      const xmlRes = await captureCli(["export", "--drop-weapon-set", "3", "--xml"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
        httpTransport: poe2db.transport,
      });
      assert.equal(xmlRes.code, 0, xmlRes.stderr);
      assert.ok(!xmlRes.stdout.includes("<WeaponSet3"));
      assert.ok(xmlRes.stdout.includes('nodes="10,101,201,999"'));
      assert.equal(poe2db.uploadedBodies.length, beforeUploads);
    } finally {
      await poe2db.close();
      await daemon.close();
    }
  });
});
