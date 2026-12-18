// SPDX-License-Identifier: GPL-3.0-only
/**
 * `#TG-TS11` contract: the behaviours CONTRACT.md promises for the commands the
 * frozen Python oracle has no counterpart for.
 *
 * The oracle cannot be compared against here (it has no `knowledge`, `verify`,
 * `ablate`, `craft omens` or `craft base-price`), so these assertions pin the
 * documented contract directly, the way the other tightening fixtures do.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { DAEMON_STATE_FILENAME, isRecord, TOKEN_HEADER } from "@pob4agents/core";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { z } from "zod";
import { statusFromDegraded } from "../src/cli/commands/craft/base_price.js";
import { CLI_VERSION } from "../src/version.js";
import { captureCli } from "./support/cli.js";

const RememberSchema = z.object({ id: z.string() });

const ErrorEnvelopeSchema = z.object({
  ok: z.literal(false),
  code: z.string(),
  error: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const AuditFailureSchema = ErrorEnvelopeSchema.extend({
  details: z.object({ findings: z.array(z.string()) }),
});

const OmensSchema = z.object({
  omens: z.array(z.object({ modelled: z.boolean(), reason: z.string().nullable() })),
});

const BasePriceSchema = z.object({
  status: z.string(),
  cheapestExalted: z.number().nullable(),
  medianExalted: z.number().nullable(),
});

const VerifySuccessSchema = z.object({
  ok: z.literal(true),
  mode: z.literal("verify"),
  applied: z.literal(false),
  verified: z.boolean(),
  expectation: z.object({
    expect: z.enum(["up", "down", "flat"]),
    metric: z.string(),
    before: z.number(),
    after: z.number(),
    delta: z.number(),
    met: z.boolean(),
    reason: z.string().optional(),
  }),
});

const VerifyMismatchErrorSchema = ErrorEnvelopeSchema.extend({
  code: z.literal("POE2-EXPECT-MISMATCH"),
  details: z.object({
    expectation: z.object({
      expect: z.enum(["up", "down", "flat"]),
      metric: z.string(),
      delta: z.number(),
      met: z.literal(false),
    }),
    verified: z.boolean(),
  }),
});

/** A `what_if` answer whose DPS rises, so `--expect up` is met and verify exits 0. */
const RISING_WHAT_IF = {
  applied: false,
  verified: true,
  rev: 3,
  before: { primaryDpsKey: "CombinedDPS", primaryDps: 100_000, totalEhp: 25_000 },
  after: { primaryDpsKey: "CombinedDPS", primaryDps: 104_000, totalEhp: 25_000 },
  delta: { CombinedDPS: { before: 100_000, after: 104_000, delta: 4_000 } },
};

async function withStubDaemon(
  runtimeDir: string,
  whatIfResponse: Readonly<Record<string, unknown>>,
  run: (whatIfParams: readonly unknown[]) => Promise<void>,
): Promise<void> {
  const token = "tg-ts11-stub-token";
  // Params of every what_if call in arrival order, so a test can assert what the CLI sent.
  const whatIfParams: unknown[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    req.on("end", () => {
      const header = req.headers[TOKEN_HEADER.toLowerCase()];
      if (header !== token) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
        return;
      }
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const action = isRecord(parsed) && typeof parsed.action === "string" ? parsed.action : "";
      res.writeHead(200, { "Content-Type": "application/json" });
      if (action === "status") {
        res.end(
          JSON.stringify({
            ok: true,
            result: {
              game: "poe2",
              alive: true,
              protocol: DAEMON_PROTOCOL_VERSION,
              cli_version: CLI_VERSION,
            },
          }),
        );
        return;
      }
      if (action === "what_if") {
        whatIfParams.push(isRecord(parsed) ? parsed.params : undefined);
        res.end(JSON.stringify({ ok: true, result: { game: "poe2", ...whatIfResponse } }));
        return;
      }
      res.end(JSON.stringify({ ok: false, game: "poe2", error: `unexpected action ${action}` }));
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
      token,
      started_at: new Date().toISOString(),
      pob_dir: runtimeDir,
      protocol: DAEMON_PROTOCOL_VERSION,
      cli_version: CLI_VERSION,
    }),
    "utf8",
  );

  try {
    await run(whatIfParams);
  } finally {
    fs.rmSync(statePath, { force: true });
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

describe("#TG-TS11 contract", () => {
  let runtimeDir = "";
  const env = { POB2_OFFLINE: "1" } as const;

  before(() => {
    runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tgts11-"));
  });
  after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  it("knowledge audit --strict emits one ok:false envelope when it fails", async () => {
    const remembered = await captureCli(
      [
        "knowledge",
        "remember",
        "--topic",
        "stale",
        "--text",
        "old patch note",
        "--command",
        "c",
        "--patch",
        "0.5.4",
        "--json",
      ],
      { env, runtimeDir },
    );
    assert.equal(remembered.code, 0, remembered.stderr);
    const { id } = RememberSchema.parse(JSON.parse(remembered.stdout));

    const res = await captureCli(["knowledge", "audit", "--strict", "--json"], { env, runtimeDir });
    assert.equal(res.code, 1, res.stdout);
    const parsed = AuditFailureSchema.parse(JSON.parse(res.stdout));
    assert.equal(parsed.code, "POE2-KNOWLEDGE-MISSING");
    assert.ok(parsed.details.findings.some((finding) => finding.includes(id)));

    await captureCli(["knowledge", "forget", id, "--json"], { env, runtimeDir });
  });

  it("rejects an unknown ablate kind before touching an engine", async () => {
    const res = await captureCli(["ablate", "--kind", "weapon", "--json"], { env, runtimeDir });
    assert.equal(res.code, 1);
    const parsed = ErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
    assert.equal(parsed.code, "POE2-INVALID-ARGS");
  });

  it("refuses verify without a prediction", async () => {
    const res = await captureCli(["verify", "tree", "--node", "1", "--json"], { env, runtimeDir });
    assert.equal(res.code, 1);
    const parsed = ErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
    assert.equal(parsed.code, "POE2-INVALID-ARGS");
    assert.match(parsed.error, /--expect/);
  });

  it("verify exits 0 with expectation.met:false on mismatch, and exits 1 POE2-EXPECT-MISMATCH only with --fail-on-mismatch", async () => {
    const stubWhatIf = {
      applied: false,
      verified: true,
      rev: 7,
      before: { primaryDpsKey: "CombinedDPS", primaryDps: 100_000, totalEhp: 25_000 },
      after: { primaryDpsKey: "CombinedDPS", primaryDps: 108_000, totalEhp: 25_000 },
      delta: {
        CombinedDPS: { before: 100_000, after: 108_000, delta: 8_000 },
      },
    };

    await withStubDaemon(runtimeDir, stubWhatIf, async () => {
      // Mismatched prediction without --fail-on-mismatch: exit 0 + met:false.
      const soft = await captureCli(
        [
          "verify",
          "config",
          "--config-key",
          "conditionEnemyShocked",
          "--config-value",
          "true",
          "--expect",
          "down",
          "--json",
        ],
        { env, runtimeDir },
      );
      assert.equal(soft.code, 0, `${soft.stdout}\n${soft.stderr}`);
      const softJson = VerifySuccessSchema.parse(JSON.parse(soft.stdout));
      assert.equal(softJson.expectation.expect, "down");
      assert.equal(softJson.expectation.metric, "CombinedDPS");
      assert.equal(softJson.expectation.delta, 8_000);
      assert.equal(softJson.expectation.met, false);
      assert.equal(softJson.verified, true);

      // Same mismatch with --fail-on-mismatch: single ok:false JSON envelope + exit 1 + POE2-EXPECT-MISMATCH.
      const strict = await captureCli(
        [
          "verify",
          "config",
          "--config-key",
          "conditionEnemyShocked",
          "--config-value",
          "true",
          "--expect",
          "down",
          "--fail-on-mismatch",
          "--json",
        ],
        { env, runtimeDir },
      );
      assert.equal(strict.code, 1, strict.stdout);
      const strictJson = VerifyMismatchErrorSchema.parse(JSON.parse(strict.stdout));
      assert.equal(strictJson.details.expectation.met, false);
      assert.equal(strictJson.details.expectation.delta, 8_000);
      assert.equal(strictJson.details.verified, true);

      // Met prediction with --fail-on-mismatch still exits 0.
      const met = await captureCli(
        [
          "verify",
          "config",
          "--config-key",
          "conditionEnemyShocked",
          "--config-value",
          "true",
          "--expect",
          "up",
          "--fail-on-mismatch",
          "--json",
        ],
        { env, runtimeDir },
      );
      assert.equal(met.code, 0, met.stderr);
      const metJson = VerifySuccessSchema.parse(JSON.parse(met.stdout));
      assert.equal(metJson.expectation.met, true);
    });
  });

  it("verify tree --alloc-mode accepts 0..3 and forwards each mode to the daemon", async () => {
    await withStubDaemon(runtimeDir, RISING_WHAT_IF, async (whatIfParams) => {
      for (const mode of [0, 1, 2, 3]) {
        const res = await captureCli(
          ["verify", "tree", "--alloc-mode", String(mode), "--expect", "up", "--json"],
          { env, runtimeDir },
        );
        assert.equal(res.code, 0, `--alloc-mode ${mode}: ${res.stdout}\n${res.stderr}`);
        const out: unknown = JSON.parse(res.stdout);
        VerifySuccessSchema.parse(out);
        assert.deepEqual(isRecord(out) ? out.spec : undefined, { alloc_mode: mode });
        assert.deepEqual(whatIfParams.at(-1), { target: "main", apply: false, alloc_mode: mode });
      }
    });
  });

  it("verify tree sends a third-weapon-set node edit the way what-if tree does", async () => {
    await withStubDaemon(runtimeDir, RISING_WHAT_IF, async (whatIfParams) => {
      const verify = await captureCli(
        ["verify", "tree", "--node", "5", "--alloc-mode", "3", "--expect", "up", "--json"],
        { env, runtimeDir },
      );
      assert.equal(verify.code, 0, `${verify.stdout}\n${verify.stderr}`);
      const verifyParams = whatIfParams.at(-1);

      const whatIf = await captureCli(
        ["what-if", "tree", "--tree-node", "5", "--alloc-mode", "3", "--json"],
        { env, runtimeDir },
      );
      assert.equal(whatIf.code, 0, `${whatIf.stdout}\n${whatIf.stderr}`);

      assert.deepEqual(verifyParams, { target: "main", apply: false, tree_node: 5, alloc_mode: 3 });
      assert.equal(whatIfParams.length, 2);
      assert.deepEqual(whatIfParams.at(-1), verifyParams);
    });
  });

  it("verify tree --alloc-mode refuses a mode outside 0..3 before calling the daemon", async () => {
    await withStubDaemon(runtimeDir, RISING_WHAT_IF, async (whatIfParams) => {
      const refusals = [
        { mode: "4", bound: /must be <= 3 \(got 4\)/ },
        { mode: "-1", bound: /must be >= 0 \(got -1\)/ },
      ];
      for (const { mode, bound } of refusals) {
        const res = await captureCli(
          ["verify", "tree", "--alloc-mode", mode, "--expect", "up", "--json"],
          { env, runtimeDir },
        );
        assert.equal(res.code, 1, `--alloc-mode ${mode}: ${res.stdout}`);
        const parsed = ErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
        assert.equal(parsed.code, "POE2-INVALID-ARGS");
        assert.match(parsed.error, /--alloc-mode/);
        assert.match(parsed.error, bound);
      }
      assert.equal(whatIfParams.length, 0);
    });
  });

  it("verify tree usage spells the full --alloc-mode range", async () => {
    const help = await captureCli(["help", "verify", "tree"], { env, runtimeDir });
    assert.equal(help.code, 0, help.stderr);
    assert.ok(help.stdout.includes("--alloc-mode 0|1|2|3"), help.stdout);
  });

  it("craft omens stays offline and names a reason for every unmodelled omen", async () => {
    const res = await captureCli(["craft", "omens", "--json"], { env, runtimeDir });
    assert.equal(res.code, 0, res.stderr);
    const parsed = OmensSchema.parse(JSON.parse(res.stdout));
    for (const omen of parsed.omens) {
      if (!omen.modelled) {
        assert.ok(omen.reason !== null && omen.reason.length > 0);
      }
    }
  });

  it("craft base-price reports a status instead of a price without a league", async () => {
    const res = await captureCli(["craft", "base-price", "--base", "Sapphire Ring", "--json"], {
      env,
      runtimeDir,
    });
    assert.equal(res.code, 0, res.stderr);
    const parsed = BasePriceSchema.parse(JSON.parse(res.stdout));
    assert.notEqual(parsed.status, "ok");
    assert.equal(parsed.cheapestExalted, null);
    assert.equal(parsed.medianExalted, null);
  });

  it("statusFromDegraded maps every degraded Trade2 reason to its BasePriceStatus", () => {
    assert.equal(statusFromDegraded("missing_cookie"), "no-cookie");
    assert.equal(statusFromDegraded("intl_session_expired"), "no-cookie");
    assert.equal(statusFromDegraded("cn_session_expired"), "no-cookie");
    assert.equal(statusFromDegraded("rate_limited"), "rate-limited");
    assert.equal(statusFromDegraded("offline_blocked"), "offline-blocked");
    assert.equal(statusFromDegraded("host_rejected"), "error");
    assert.equal(statusFromDegraded("http_error"), "error");
    assert.equal(statusFromDegraded(undefined), "empty");
    assert.equal(statusFromDegraded("something_else"), "empty");
  });
});
