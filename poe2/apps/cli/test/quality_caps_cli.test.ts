// SPDX-License-Identifier: GPL-3.0-only
/**
 * The quality flags take their upper bound from the game-rule caps. Each flag
 * must accept the cap and refuse the next value, so a bound that drifts from
 * its constant fails here whichever way it drifts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { DAEMON_STATE_FILENAME, isRecord } from "@pob4agents/core";
import { DAEMON_PROTOCOL_VERSION, MAX_GEM_QUALITY } from "@pob4agents/schema";
import { CLI_VERSION } from "../src/version.js";
import { captureCli } from "./support/cli.js";

interface RecordedCall {
  readonly action: string;
  readonly params: unknown;
}

/** A `what_if` answer whose DPS rises, so `verify --expect up` is met and exits 0. */
const RISING_WHAT_IF = {
  applied: false,
  verified: true,
  rev: 3,
  before: { primaryDpsKey: "CombinedDPS", primaryDps: 100_000, totalEhp: 25_000 },
  after: { primaryDpsKey: "CombinedDPS", primaryDps: 104_000, totalEhp: 25_000 },
  delta: { CombinedDPS: { before: 100_000, after: 104_000, delta: 4_000 } },
};

/**
 * Stand in for the daemon so no engine starts: answer every action and record
 * what the CLI sent, in arrival order (the `status` probes left out).
 */
async function withRecordingDaemon(
  runtimeDir: string,
  run: (calls: readonly RecordedCall[]) => Promise<void>,
): Promise<void> {
  const calls: RecordedCall[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    req.on("end", () => {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const action = isRecord(parsed) && typeof parsed.action === "string" ? parsed.action : "";
      res.writeHead(200, { "Content-Type": "application/json" });
      if (action === "status") {
        const result = {
          game: "poe2",
          alive: true,
          protocol: DAEMON_PROTOCOL_VERSION,
          cli_version: CLI_VERSION,
        };
        res.end(JSON.stringify({ ok: true, result }));
        return;
      }
      calls.push({ action, params: isRecord(parsed) ? parsed.params : undefined });
      const result = action === "what_if" ? RISING_WHAT_IF : {};
      res.end(JSON.stringify({ ok: true, result: { game: "poe2", ...result } }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const addr = server.address();
  assert.ok(addr !== null && typeof addr !== "string", "stub daemon must bind to a TCP port");

  const statePath = path.join(runtimeDir, DAEMON_STATE_FILENAME);
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      game: "poe2",
      pid: process.pid,
      host: "127.0.0.1",
      port: addr.port,
      token: "quality-caps-stub-token",
      started_at: new Date().toISOString(),
      pob_dir: runtimeDir,
      protocol: DAEMON_PROTOCOL_VERSION,
      cli_version: CLI_VERSION,
    }),
    "utf8",
  );
  try {
    await run(calls);
  } finally {
    fs.rmSync(statePath, { force: true });
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

function refusalOf(stdout: string): { readonly code: unknown; readonly error: unknown } {
  const body: unknown = JSON.parse(stdout);
  return isRecord(body) ? { code: body.code, error: body.error } : { code: null, error: null };
}

describe("quality flags bounded by the game-rule caps", () => {
  let runtimeDir = "";
  const env = { POB2_OFFLINE: "1", POB2_NO_CHANGELOG_NOTICE: "1" } as const;

  before(() => {
    runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-quality-caps-"));
  });
  after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  // Command, its argv without the flag, and the daemon action that carries gem_quality.
  const gemQualityCommands: readonly (readonly [string, readonly string[], string])[] = [
    ["what-if skill", ["what-if", "skill", "--gem-group", "1", "--gem-index", "1"], "what_if"],
    [
      "verify gem",
      ["verify", "gem", "--group", "1", "--gem-index", "1", "--expect", "up"],
      "what_if",
    ],
    ["skills supports", ["skills", "supports"], "skills_supports"],
  ];

  for (const [name, argv, action] of gemQualityCommands) {
    it(`${name} --gem-quality accepts ${MAX_GEM_QUALITY} and refuses ${MAX_GEM_QUALITY + 1}`, async () => {
      await withRecordingDaemon(runtimeDir, async (calls) => {
        const accepted = await captureCli(
          [...argv, "--gem-quality", String(MAX_GEM_QUALITY), "--json"],
          { env, runtimeDir },
        );
        assert.equal(accepted.code, 0, `${accepted.stdout}\n${accepted.stderr}`);
        assert.equal(calls.length, 1);
        const sent = calls[0];
        assert.equal(sent?.action, action);
        assert.equal(isRecord(sent?.params) ? sent.params.gem_quality : null, MAX_GEM_QUALITY);

        const refused = await captureCli(
          [...argv, "--gem-quality", String(MAX_GEM_QUALITY + 1), "--json"],
          { env, runtimeDir },
        );
        assert.equal(refused.code, 1, refused.stdout);
        assert.deepEqual(refusalOf(refused.stdout), {
          code: "POE2-INVALID-ARGS",
          error: `Option '--gem-quality' must be <= ${MAX_GEM_QUALITY} (got ${MAX_GEM_QUALITY + 1}).`,
        });
        assert.equal(calls.length, 1, "a refused flag must not reach the daemon");
      });
    });
  }
});
