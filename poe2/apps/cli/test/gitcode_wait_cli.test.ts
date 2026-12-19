// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { AppError, EXIT_CODES, isRecord } from "@pob4agents/core";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import {
  createGitCodeWaiter,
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
    assert.equal(snap.state, "up_to_date");
    assert.equal(snap.updateAvailable, true);
    assert.equal(snap.remoteReleaseTag, "poe2-v0.5.6");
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

describe("retryWhileGitCodeNotReady (pob2 update through the daemon)", () => {
  const waiter = (slept: number[]) =>
    createGitCodeWaiter({
      onWait: () => {},
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
  const notReady = (file: string): AppError =>
    new AppError("POE2-UPDATE-ERROR", "UpdateError", `Failed to fetch ${file} (HTTP 403).`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
      details: { networkError: true, status: 403, gitcodeNotReady: file },
    });

  it("asks the daemon again while its snapshot or error names a GitCode file", async () => {
    const slept: number[] = [];
    const answers: Array<() => Record<string, unknown>> = [
      () => ({ state: "degraded_network_error", gitcodeNotReady: "bucket/pob2.json" }),
      () => {
        throw notReady("poe2-v0.5.6/pob2-engine.zip");
      },
      () => ({ state: "updated" }),
    ];
    let calls = 0;
    const snap = await retryWhileGitCodeNotReady(async () => {
      const answer = answers[calls] ?? answers[answers.length - 1];
      calls += 1;
      assert.ok(answer !== undefined);
      return answer();
    }, waiter(slept));
    assert.deepEqual(snap, { state: "updated" });
    assert.equal(calls, 3);
    assert.deepEqual(slept, [20_000, 20_000]);
  });

  it("passes on any other outcome at once, and the last one after the budget", async () => {
    const slept: number[] = [];
    const plain = new AppError("POE2-UPDATE-ERROR", "UpdateError", "HTTP 404", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
    await assert.rejects(
      retryWhileGitCodeNotReady(async () => {
        throw plain;
      }, waiter(slept)),
      (err: unknown) => err === plain,
    );
    const degraded = { state: "degraded_network_error", networkError: "HTTP 503" };
    assert.equal(await retryWhileGitCodeNotReady(async () => degraded, waiter(slept)), degraded);
    assert.deepEqual(slept, []);

    let calls = 0;
    await assert.rejects(
      retryWhileGitCodeNotReady(async () => {
        calls += 1;
        throw notReady("bucket/pob2.json");
      }, waiter(slept)),
      /HTTP 403/,
    );
    assert.equal(calls, 25);
    assert.equal(slept.length, 24);
  });
});
