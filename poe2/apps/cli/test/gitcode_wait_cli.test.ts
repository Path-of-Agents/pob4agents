// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { AppError, EXIT_CODES, isRecord, TOKEN_HEADER } from "@pob4agents/core";
import { CLI_VERSION, writeDaemonState } from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema, DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import {
  type HttpFetcher,
  POB2_CHANNEL_JSON_URL,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_GITCODE_DOWNLOAD_BASE,
} from "@pob4agents/updater";
import { retryWhileGitCodeNotReady } from "../src/cli/gitcode_wait.js";
import { captureCli } from "./support/cli.js";

const WAIT_LINE = (waited: string): string =>
  `GitCode is still preparing bucket/pob2.json (HTTP 403); retrying in 20 s (${waited} of up to 8:00). Ctrl-C stops; --source github avoids it.`;
const GIVE_UP_LINE =
  "GitCode still refuses bucket/pob2.json (HTTP 403) after 8:00; try again later or use --source github.";

/** Answers each URL prefix with its next status (the last one repeats); 200 carries `body`. */
function plannedFetcher(
  plan: Readonly<Record<string, readonly number[]>>,
  body: string,
): { readonly fetcher: HttpFetcher; readonly calls: string[] } {
  const calls: string[] = [];
  const fetcher: HttpFetcher = async (url) => {
    const key = Object.keys(plan).find((prefix) => url.startsWith(prefix));
    const statuses = key !== undefined ? (plan[key] ?? [404]) : [404];
    const seen = calls.filter((u) => u.startsWith(key ?? url)).length;
    calls.push(url);
    const status = statuses[Math.min(seen, statuses.length - 1)] ?? 404;
    return {
      status,
      url,
      headers: {},
      body: status === 200 ? Buffer.from(body, "utf8") : new Uint8Array(),
    };
  };
  return { fetcher, calls };
}

function sleepSpy(): { readonly sleep: (ms: number) => Promise<void>; readonly slept: number[] } {
  const slept: number[] = [];
  return {
    sleep: async (ms) => {
      slept.push(ms);
    },
    slept,
  };
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line.length > 0);
}

function record(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected a JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

describe("pob2 explicit update commands wait out a GitCode HTTP 403", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-gitcode-wait-"));
  after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const env = { POB2_NO_CHANGELOG_NOTICE: "1" };

  it("update --check --cli --source gitcode waits with stderr lines and keeps --json clean", async () => {
    const { fetcher, calls } = plannedFetcher(
      { [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 403, 200] },
      '{"version": "0.1.1"}',
    );
    const { sleep, slept } = sleepSpy();
    const res = await captureCli(["update", "--check", "--cli", "--source", "gitcode", "--json"], {
      runtimeDir: path.join(tmp, "rt-cli"),
      env,
      fetcher,
      sleep,
      version: "0.1.0",
    });
    assert.equal(res.code, 0, res.stdout + res.stderr);
    const cli = record(res.stdout).cli;
    assert.ok(isRecord(cli));
    assert.equal(cli.latest, "0.1.1");
    assert.deepEqual(lines(res.stderr), [WAIT_LINE("0:00"), WAIT_LINE("0:20")]);
    assert.deepEqual(slept, [20_000, 20_000]);
    assert.equal(calls.length, 3);
  });

  it("gives up after 8 minutes with one more line and today's unresolved result", async () => {
    const { fetcher, calls } = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403] }, "");
    const { sleep, slept } = sleepSpy();
    const res = await captureCli(["update", "--check", "--cli", "--source", "gitcode", "--json"], {
      runtimeDir: path.join(tmp, "rt-cli-budget"),
      env,
      fetcher,
      sleep,
    });
    assert.equal(res.code, 0, res.stdout + res.stderr);
    const cli = record(res.stdout).cli;
    assert.ok(isRecord(cli));
    assert.equal(cli.latest, null);
    assert.equal(cli.upToDate, null);
    const err = lines(res.stderr);
    assert.equal(err.length, 25);
    assert.equal(err[23], WAIT_LINE("7:40"));
    assert.equal(err[24], GIVE_UP_LINE);
    assert.equal(slept.length, 24);
    assert.equal(calls.length, 25);
  });

  it("never waits on a GitHub 403", async () => {
    const { fetcher, calls } = plannedFetcher({ [POB2_CHANNEL_JSON_URL]: [403, 200] }, "{}");
    const { sleep, slept } = sleepSpy();
    const res = await captureCli(["update", "--check", "--cli", "--json"], {
      runtimeDir: path.join(tmp, "rt-cli-github"),
      env,
      fetcher,
      sleep,
    });
    assert.equal(res.code, 0, res.stdout + res.stderr);
    assert.equal(res.stderr, "");
    assert.deepEqual(slept, []);
    assert.equal(calls.length, 1);
  });

  it("update --check --source gitcode waits in the CLI process", async () => {
    const rt = path.join(tmp, "rt-engine");
    const eng = path.join(rt, "engine");
    fs.mkdirSync(path.join(eng, "PoE2"), { recursive: true });
    fs.mkdirSync(path.join(eng, "Data", "bridge"), { recursive: true });
    for (const [rel, text] of [
      ["PoE2/Launch.lua", "-- launch\n"],
      ["PoE2/lua51.dll", "MZ"],
      ["PoE2/zlib1.dll", "MZ"],
      ["Data/bridge/bridge.lua", "-- bridge\n"],
    ] as const) {
      fs.writeFileSync(path.join(eng, rel), text, "utf8");
    }
    const { fetcher } = plannedFetcher(
      { [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 200] },
      '{"version": "0.5.6"}',
    );
    const { sleep, slept } = sleepSpy();
    const res = await captureCli(
      ["update", "--check", "--source", "gitcode", "--engine-dir", eng, "--json"],
      { runtimeDir: rt, env, fetcher, sleep, platform: "win32" },
    );
    assert.equal(res.code, 0, res.stdout + res.stderr);
    const snap = record(res.stdout);
    assert.equal(snap.state, "update_available");
    assert.equal(snap.updateAvailable, true);
    assert.equal(snap.remoteReleaseTag, "poe2-v0.5.6");
    assert.equal(snap.remotePobVersion, null);
    assert.deepEqual(lines(res.stderr), [WAIT_LINE("0:00")]);
    assert.deepEqual(slept, [20_000]);
  });

  it("bootstrap --source gitcode waits for the manifest after a precheck 403", async () => {
    const { fetcher } = plannedFetcher(
      { [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 403, 200], [POB2_GITCODE_DOWNLOAD_BASE]: [404] },
      '{"version": "0.5.6"}',
    );
    const { sleep, slept } = sleepSpy();
    const res = await captureCli(["bootstrap", "--source", "gitcode", "--json"], {
      runtimeDir: path.join(tmp, "rt-bootstrap"),
      env,
      fetcher,
      sleep,
    });
    assert.equal(res.code, 1, res.stdout + res.stderr);
    const envelope = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
    assert.match(envelope.error, /SHA256SUMS\.txt(\.sig)? \(HTTP 404\)/);
    assert.deepEqual(lines(res.stderr), [WAIT_LINE("0:00")]);
    assert.deepEqual(slept, [20_000]);
  });

  it("bootstrap --source gitcode fails as its precheck did once the manifest wait gives up", async () => {
    const { fetcher } = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403] }, "");
    const { sleep, slept } = sleepSpy();
    const res = await captureCli(["bootstrap", "--source", "gitcode", "--json"], {
      runtimeDir: path.join(tmp, "rt-bootstrap-budget"),
      env,
      fetcher,
      sleep,
    });
    assert.equal(res.code, 1, res.stdout + res.stderr);
    const envelope = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
    assert.equal(envelope.code, "POE2-BOOTSTRAP-PRECHECK-FAILED");
    assert.match(
      envelope.error,
      /precheck failed for .*bucket\/pob2\.json.*: HTTP 403 from upstream/,
    );
    assert.match(envelope.hint ?? "", /--from-dir/);
    assert.equal(lines(res.stderr).at(-1), GIVE_UP_LINE);
    assert.equal(slept.length, 24);
  });
});

interface FakeUpdateDaemon {
  readonly runtimeDir: string;
  readonly updateCalls: () => number;
  close(): Promise<void>;
}

/** A daemon that answers `ping` and gives each `update` call its next result (the last repeats). */
async function startFakeUpdateDaemon(
  results: readonly Record<string, unknown>[],
): Promise<FakeUpdateDaemon> {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-gitcode-daemon-"));
  const token = "test-daemon-token-gitcode";
  let updates = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const action = isRecord(body) ? body.action : undefined;
      let result: Record<string, unknown> = {};
      if (action === "update") {
        result = results[Math.min(updates, results.length - 1)] ?? {};
        updates += 1;
      }
      const ok = req.headers[TOKEN_HEADER.toLowerCase()] === token;
      res.writeHead(ok ? 200 : 401, { "Content-Type": "application/json" });
      res.end(JSON.stringify(ok ? { ok: true, game: "poe2", result } : { ok: false }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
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
    updateCalls: () => updates,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    },
  };
}

describe("pob2 update through a running daemon waits for GitCode in the CLI", () => {
  const env = { POB2_NO_CHANGELOG_NOTICE: "1" };
  const BUCKET = `${POB2_GITCODE_CHANNEL_JSON_URL}?t=1`;
  const ENGINE_ZIP = `${POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.5.6/pob2-engine.zip`;
  const refusedBucket = {
    state: "degraded_network_error",
    networkError: "Failed to fetch GitCode bucket/pob2.json (HTTP 403).",
    gitcodeNotReady: BUCKET,
  };
  const notReady = (url: string): AppError =>
    new AppError("POE2-UPDATE-ERROR", "UpdateError", "Failed to fetch (HTTP 403).", {
      exitCode: EXIT_CODES.INVALID_ARGS,
      details: { networkError: true, status: 403, gitcodeNotReady: url },
    });

  it("calls the daemon once more after the refused file is served, not once per wait", async () => {
    const daemon = await startFakeUpdateDaemon([
      refusedBucket,
      { state: "up_to_date", localPobVersion: "0.5.6", remotePobVersion: "0.5.6" },
    ]);
    try {
      const { fetcher, calls } = plannedFetcher(
        { [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 403, 206] },
        "",
      );
      const { sleep, slept } = sleepSpy();
      const res = await captureCli(["update", "--source", "gitcode", "--json"], {
        runtimeDir: daemon.runtimeDir,
        env,
        fetcher,
        sleep,
      });
      assert.equal(res.code, 0, res.stdout + res.stderr);
      assert.equal(record(res.stdout).state, "up_to_date");
      assert.equal(daemon.updateCalls(), 2);
      assert.equal(calls.length, 3);
      assert.deepEqual(lines(res.stderr), [
        WAIT_LINE("0:00"),
        WAIT_LINE("0:20"),
        WAIT_LINE("0:40"),
      ]);
      assert.deepEqual(slept, [20_000, 20_000, 20_000]);
    } finally {
      await daemon.close();
    }
  });

  it("keeps the daemon's answer when the file's wait gives up, without calling it again", async () => {
    const daemon = await startFakeUpdateDaemon([refusedBucket]);
    try {
      const { fetcher } = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403] }, "");
      const { sleep, slept } = sleepSpy();
      const res = await captureCli(["update", "--source", "gitcode", "--json"], {
        runtimeDir: daemon.runtimeDir,
        env,
        fetcher,
        sleep,
      });
      const snap = record(res.stdout);
      assert.equal(snap.state, "degraded_network_error");
      assert.equal(snap.gitcodeNotReady, BUCKET);
      assert.equal(daemon.updateCalls(), 1);
      assert.equal(slept.length, 24);
      assert.equal(lines(res.stderr).at(-1), GIVE_UP_LINE);
    } finally {
      await daemon.close();
    }
  });

  it("retries per refused URL, and passes on any other outcome at once", async () => {
    const polled: string[] = [];
    const served = async (url: string): Promise<boolean> => {
      polled.push(url);
      return true;
    };
    const answers: Array<() => Record<string, unknown>> = [
      () => refusedBucket,
      () => {
        throw notReady(ENGINE_ZIP);
      },
      () => ({ state: "updated" }),
    ];
    let calls = 0;
    const snap = await retryWhileGitCodeNotReady(async () => {
      const answer = answers[calls] ?? answers[answers.length - 1];
      calls += 1;
      assert.ok(answer !== undefined);
      return answer();
    }, served);
    assert.deepEqual(snap, { state: "updated" });
    assert.equal(calls, 3);
    assert.deepEqual(polled, [BUCKET, ENGINE_ZIP]);

    const plain = new AppError("POE2-UPDATE-ERROR", "UpdateError", "HTTP 404", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
    await assert.rejects(
      retryWhileGitCodeNotReady(async () => {
        throw plain;
      }, served),
      (err: unknown) => err === plain,
    );
    for (const other of [
      { state: "degraded_network_error", networkError: "HTTP 503" },
      { state: "degraded_network_error", gitcodeNotReady: "bucket/pob2.json" },
      { state: "degraded_network_error", gitcodeNotReady: "https://example.com/raw/main/x" },
    ]) {
      assert.equal(await retryWhileGitCodeNotReady(async () => other, served), other);
    }
    assert.equal(polled.length, 2);

    let refusedCalls = 0;
    await assert.rejects(
      retryWhileGitCodeNotReady(
        async () => {
          refusedCalls += 1;
          throw notReady(ENGINE_ZIP);
        },
        async () => false,
      ),
      /HTTP 403/,
    );
    assert.equal(refusedCalls, 1);
  });
});
