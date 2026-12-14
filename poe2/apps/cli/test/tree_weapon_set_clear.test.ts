// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, TOKEN_HEADER } from "@pob4agents/core";
import { CLI_VERSION, writeDaemonState } from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema, DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

const HEART_OF_THE_WELL_RAW = [
  "Rarity: UNIQUE",
  "Heart of the Well",
  "Diamond",
  "Item Level: 82",
  "Limited to: 1",
  "Implicits: 0",
  "{desecrated}Gain 10% of Damage as Extra Physical Damage",
  "{desecrated}16% increased Attack Speed",
  "{desecrated}20% increased Critical Hit Chance",
  "{desecrated}15% increased Stun Buildup",
].join("\n");

interface MockDaemon {
  readonly runtimeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly requests: Array<{ readonly action: string; readonly params: Record<string, unknown> }>;
  close(): Promise<void>;
}

async function startMockTreeDaemon(
  responder: (
    action: string,
    params: Record<string, unknown>,
  ) => { readonly status?: number; readonly body: Record<string, unknown> },
): Promise<MockDaemon> {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-ws-clear-"));
  const token = "test-daemon-token-ws-clear";
  const requests: Array<{ readonly action: string; readonly params: Record<string, unknown> }> = [];

  const server = http.createServer((req, res) => {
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
      const parsed = parseJsonObj(Buffer.concat(chunks).toString("utf8"));
      const action = typeof parsed.action === "string" ? parsed.action : "";
      const params = isRecord(parsed.params) ? parsed.params : {};
      requests.push({ action, params });
      const reply = responder(action, params);
      res.writeHead(reply.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply.body));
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
    requests,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    },
  };
}

describe("pob2 tree weapon-set clear, 3-WS tree display, and Unique Desecrated inspect CLI", () => {
  it("supports dry-run and --apply for tree weapon-set clear and rejects invalid set indices before daemon", async () => {
    const daemon = await startMockTreeDaemon((action, params) => {
      assert.equal(action, "tree_optimize");
      assert.equal(params.mode, "weapon-set-clear");
      const apply = params.apply === true;
      return {
        body: {
          ok: true,
          result: {
            ok: true,
            game: "poe2",
            mode: "weapon-set-clear",
            target: "main",
            weaponSet: params.weaponSet,
            applied: apply,
            dryRun: !apply,
            removedNodeCount: 24,
            removedNodeIds: [301, 302],
            removedAttributeOverrideIds: [301],
            removedSocketNodeIds: [],
            ...(apply
              ? {
                  points: {
                    used: 117,
                    usedMax: 124,
                    weaponSets: [
                      { used: 30, max: 30 },
                      { used: 29, max: 30 },
                      { used: 0, max: 30 },
                    ],
                    ascUsed: 8,
                    ascMax: 8,
                    sockets: 3,
                  },
                  rev: 2,
                  undoDepth: 1,
                }
              : { rev: 1 }),
          },
        },
      };
    });

    try {
      // Fail-fast on invalid weapon set indices with 0 daemon hits.
      for (const argv of [
        ["tree", "weapon-set", "clear", "--json"],
        ["tree", "weapon-set", "clear", "0", "--json"],
        ["tree", "weapon-set", "clear", "4", "--json"],
      ]) {
        const bad = await captureCli(argv, { runtimeDir: daemon.runtimeDir, env: daemon.env });
        assert.equal(bad.code, 1, `Expected exit 1 for ${argv.join(" ")}`);
        const env = CliErrorEnvelopeSchema.parse(JSON.parse(bad.stdout));
        assert.equal(env.code, "POE2-INVALID-ARGS");
      }
      assert.equal(daemon.requests.length, 0);

      // Dry-run default
      const dryMd = await captureCli(["tree", "weapon-set", "clear", "3"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(dryMd.code, 0, dryMd.stderr);
      assert.ok(
        dryMd.stdout.includes("Dry-run preview: would clear 24 exclusive WS3"),
        dryMd.stdout,
      );
      assert.ok(dryMd.stdout.includes("--apply"), dryMd.stdout);
      assert.equal(daemon.requests[0]?.params.apply, false);
      assert.equal(daemon.requests[0]?.params.weaponSet, 3);

      // Commit with --apply
      const applyMd = await captureCli(["tree", "weapon-set", "clear", "3", "--apply"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(applyMd.code, 0, applyMd.stderr);
      assert.ok(applyMd.stdout.includes("Cleared 24 exclusive WS3"), applyMd.stdout);
      assert.ok(applyMd.stdout.includes("Ascendancy 8/8"), applyMd.stdout);
      assert.ok(!applyMd.stdout.includes("WS3 0/30"), applyMd.stdout);
      assert.equal(daemon.requests[1]?.params.apply, true);
    } finally {
      await daemon.close();
    }
  });

  it("renders WS3 in pob2 tree when WS3 > 0 and omits WS3 while preserving Ascendancy 8/8 when WS3 = 0", async () => {
    let ws3Used = 24;
    const daemon = await startMockTreeDaemon((action) => {
      assert.equal(action, "tree");
      return {
        body: {
          ok: true,
          result: {
            ok: true,
            game: "poe2",
            className: "Duelist",
            ascendClassName: "Master at Arms",
            allocatedCount: ws3Used > 0 ? 183 : 159,
            points: {
              used: 117,
              usedMax: 124,
              weaponSets: [
                { used: 30, max: 30 },
                { used: 29, max: 30 },
                { used: ws3Used, max: 30 },
              ],
              ascUsed: 8,
              ascMax: 8,
              sockets: 3,
            },
          },
        },
      };
    });

    try {
      const withWs3 = await captureCli(["tree"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(withWs3.code, 0, withWs3.stderr);
      assert.ok(
        withWs3.stdout.includes(
          "Points: Passives 117/124 (7 unallocated) | WS1 30/30 / WS2 29/30 / WS3 24/30 | Ascendancy 8/8 | Jewel sockets 3",
        ),
        withWs3.stdout,
      );

      ws3Used = 0;
      const withoutWs3 = await captureCli(["tree"], {
        runtimeDir: daemon.runtimeDir,
        env: daemon.env,
      });
      assert.equal(withoutWs3.code, 0, withoutWs3.stderr);
      assert.ok(
        withoutWs3.stdout.includes(
          "Points: Passives 117/124 (7 unallocated) | WS1 30/30 / WS2 29/30 | Ascendancy 8/8 | Jewel sockets 3",
        ),
        withoutWs3.stdout,
      );
      assert.ok(!withoutWs3.stdout.includes("Ascendancy 0/30"));
    } finally {
      await daemon.close();
    }
  });

  it("renders Heart of the Well as legal with intrinsic unique desecrated label in pob2 item inspect", async () => {
    const res = await captureCli(["item", "inspect", "--text", HEART_OF_THE_WELL_RAW], {
      env: { POB2_NO_CHANGELOG_NOTICE: "1" },
    });
    assert.equal(res.code, 0, res.stderr);
    assert.ok(res.stdout.includes("Legal(0.5.5+): true"), res.stdout);
    assert.ok(res.stdout.includes("Desecrated: 4 (unique intrinsic)"), res.stdout);
    assert.ok(!res.stdout.includes("Desecrated: 4/1"), res.stdout);
    assert.ok(!res.stdout.includes("[Legality]"), res.stdout);
  });
});
