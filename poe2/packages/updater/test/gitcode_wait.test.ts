// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { tryAcquireFileLock, UpdateAppError } from "@pob4agents/platform";
import {
  bootstrapEngine,
  checkAndApplyUpdates,
  createGitCodeWaiter,
  EngineBusyError,
  type GitCodeWaitEvent,
  type GitCodeWaiter,
  type HttpFetcher,
  LOCK_FILENAME,
  latestReleaseTag,
  POB2_GITCODE_CHANNEL_JSON_URL,
  runBootstrapPrecheck,
} from "@pob4agents/updater";
import { gitCodeFileOf, STATE_DEGRADED_NETWORK, STATE_UPDATE_AVAILABLE } from "../src/constants.js";
import { fetchWithRetry } from "../src/net/download_throttle.js";
import {
  gitCodeNotReadyUrl,
  waitUntilGitCodeServes,
  withGitCodeWait,
} from "../src/net/gitcode_wait.js";

const GITCODE_RELEASE = "https://gitcode.com/exilemoulei/pob4agents/releases/download/poe2-v0.5.6";
const GITHUB_RELEASE = "https://github.com/Path-of-Agents/pob4agents/releases/download/poe2-v0.5.6";

/** Answers each URL with its next status from `plan` (the last one repeats); 200 carries `body`. */
function plannedFetcher(
  plan: Readonly<Record<string, readonly number[]>>,
  body = '{"version": "0.5.6"}',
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

function recordingWaiter(): {
  readonly waiter: GitCodeWaiter;
  readonly waits: GitCodeWaitEvent[];
  readonly givenUp: GitCodeWaitEvent[];
  readonly slept: number[];
} {
  const waits: GitCodeWaitEvent[] = [];
  const givenUp: GitCodeWaitEvent[] = [];
  const slept: number[] = [];
  const waiter = createGitCodeWaiter({
    onWait: (event) => waits.push(event),
    onGiveUp: (event) => givenUp.push(event),
    sleep: async (ms) => {
      slept.push(ms);
    },
  });
  return { waiter, waits, givenUp, slept };
}

/** A runtime dir whose engine passes `isValidEngineDir` on win32. */
function makeRuntimeWithEngine(): { readonly rt: string; readonly eng: string } {
  const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gitcode-wait-"));
  const eng = path.join(rt, "engine");
  fs.mkdirSync(path.join(eng, "PoE2"), { recursive: true });
  fs.mkdirSync(path.join(eng, "Data", "bridge"), { recursive: true });
  fs.writeFileSync(path.join(eng, "PoE2", "Launch.lua"), "-- launch\n", "utf8");
  fs.writeFileSync(path.join(eng, "PoE2", "lua51.dll"), "MZ", "utf8");
  fs.writeFileSync(path.join(eng, "PoE2", "zlib1.dll"), "MZ", "utf8");
  fs.writeFileSync(path.join(eng, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
  return { rt, eng };
}

/**
 * A waiter whose sleep records whether a second process could take the engine lock at each wait
 * (stale age 600 s, as the engine lock), then ages the lock an hour, so only a renewal between
 * the waits keeps it. At wait `takeOverAt` a second updater takes the lock over instead, as
 * after a system sleep longer than the stale age. From wait `unreadableAt` to the next one the
 * lock reads as empty, so a renewal there can tell nothing, as when another process has it open.
 */
function lockAgingWaiter(
  lockPath: string,
  options: {
    readonly takeOverAt?: number;
    readonly unreadableAt?: number;
    readonly calls?: readonly string[];
  } = {},
): {
  readonly waiter: GitCodeWaiter;
  readonly heldAtWait: boolean[];
  readonly newLock: string[];
  readonly asksAfterTakeover: () => number;
} {
  const { takeOverAt, unreadableAt, calls = [] } = options;
  const heldAtWait: boolean[] = [];
  const newLock: string[] = [];
  let callsAtTakeover = Number.NaN;
  let hidden: string | undefined;
  const waiter = createGitCodeWaiter({
    onWait: () => {},
    sleep: async () => {
      heldAtWait.push(tryAcquireFileLock(lockPath, 600) === null);
      if (heldAtWait.length === takeOverAt) {
        fs.rmSync(lockPath);
        if (tryAcquireFileLock(lockPath, 600) !== null) {
          newLock.push(fs.readFileSync(lockPath, "utf8"));
        }
        callsAtTakeover = calls.length;
        return;
      }
      const text = hidden ?? fs.readFileSync(lockPath, "utf8");
      hidden = undefined;
      if (heldAtWait.length === unreadableAt) {
        hidden = text;
        fs.writeFileSync(lockPath, "");
        return;
      }
      fs.writeFileSync(lockPath, text.replace(/"ts":[\d.]+/, `"ts":${Date.now() / 1000 - 3600}`));
      const old = new Date(Date.now() - 3_600_000);
      fs.utimesSync(lockPath, old, old);
    },
  });
  return { waiter, heldAtWait, newLock, asksAfterTakeover: () => calls.length - callsAtTakeover };
}

/**
 * That the run stopped at the end of the wait in which the lock was taken over, asking GitCode
 * nothing more and never retrying, wrote nothing, and left the new holder's lock as it was.
 */
function assertStoppedAfterTakeover(eng: string, taken: ReturnType<typeof lockAgingWaiter>): void {
  assert.equal(taken.heldAtWait.length, 2, "no wait after the takeover");
  assert.equal(taken.asksAfterTakeover(), 0, "no ask after the takeover");
  assert.equal(fs.existsSync(path.join(eng, ".staging")), false, "nothing was staged");
  assert.equal(taken.newLock.length, 1);
  assert.equal(fs.readFileSync(path.join(eng, LOCK_FILENAME), "utf8"), taken.newLock[0]);
}

describe("GitCode HTTP 403 wait (explicit commands only)", () => {
  it("names the file of a GitCode raw or release URL", () => {
    assert.equal(gitCodeFileOf(`${POB2_GITCODE_CHANNEL_JSON_URL}?t=123`), "bucket/pob2.json");
    assert.equal(gitCodeFileOf(`${GITCODE_RELEASE}/SHA256SUMS.txt`), "poe2-v0.5.6/SHA256SUMS.txt");
    const raw = "https://raw.gitcode.com/o/r/raw/main";
    assert.equal(gitCodeFileOf(`${raw}/bucket/pob2.json#x`), "bucket/pob2.json");
    // No file after the marker, or no marker: the path itself.
    assert.equal(gitCodeFileOf(`${raw}/`), `${raw}/`);
    const release = "https://gitcode.com/o/r/releases/download/";
    assert.equal(gitCodeFileOf(release), release);
    assert.equal(gitCodeFileOf("https://gitcode.com/o/r/tags"), "https://gitcode.com/o/r/tags");
    // A daemon-sent path that repeats the marker is read in one pass: the regex this replaced
    // failed on the trailing newline at every repeat, about 1 s here and quadratic beyond.
    const repeated = `${"/raw/./a".repeat(20_000)}\n`;
    assert.equal(gitCodeFileOf(`https://gitcode.com${repeated}`), repeated.slice("/raw/./".length));
  });

  it("asks GitCode again after each 20 s wait until the file is served", async () => {
    const { waiter, waits, givenUp, slept } = recordingWaiter();
    const { fetcher, calls } = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 403, 200] });
    const resp = await withGitCodeWait(fetcher, waiter)(`${POB2_GITCODE_CHANNEL_JSON_URL}?t=1`);
    assert.equal(resp.status, 200);
    assert.equal(calls.length, 3);
    assert.deepEqual(slept, [20_000, 20_000]);
    assert.deepEqual(waits, [
      { file: "bucket/pob2.json", retryInMs: 20_000, waitedMs: 0, budgetMs: 480_000 },
      { file: "bucket/pob2.json", retryInMs: 20_000, waitedMs: 20_000, budgetMs: 480_000 },
    ]);
    assert.deepEqual(givenUp, []);
  });

  it("passes on at once a 403 from GitHub or a mirror, a GitCode 404, and other hosts", async () => {
    const { waiter, waits, slept } = recordingWaiter();
    const urls = [
      `${GITHUB_RELEASE}/SHA256SUMS.txt`,
      `https://mirror.example/${GITHUB_RELEASE}/SHA256SUMS.txt`,
      "https://example.com/gitcode.com/x/raw/main/bucket/pob2.json",
      "https://not-raw.gitcode.com/x/raw/main/bucket/pob2.json",
    ];
    for (const url of urls) {
      const { fetcher, calls } = plannedFetcher({ [url]: [403, 200] });
      assert.equal((await withGitCodeWait(fetcher, waiter)(url)).status, 403, url);
      assert.equal(calls.length, 1, url);
    }
    const notFound = plannedFetcher({ [GITCODE_RELEASE]: [404, 200] });
    const resp = await withGitCodeWait(notFound.fetcher, waiter)(`${GITCODE_RELEASE}/a.zip`);
    assert.equal(resp.status, 404);
    assert.equal(notFound.calls.length, 1);
    assert.deepEqual(waits, []);
    assert.deepEqual(slept, []);
  });

  it("gives up after 8 minutes of waiting per file and reports it once", async () => {
    const { waiter, waits, givenUp, slept } = recordingWaiter();
    const { fetcher, calls } = plannedFetcher({ [GITCODE_RELEASE]: [403] });
    const waiting = withGitCodeWait(fetcher, waiter);
    assert.equal((await waiting(`${GITCODE_RELEASE}/SHA256SUMS.txt`)).status, 403);
    assert.equal(calls.length, 25);
    assert.equal(slept.length, 24);
    assert.equal(
      slept.reduce((a, b) => a + b, 0),
      480_000,
    );
    assert.equal(waits.at(-1)?.waitedMs, 460_000);
    assert.deepEqual(givenUp, [
      { file: "poe2-v0.5.6/SHA256SUMS.txt", retryInMs: 0, waitedMs: 480_000, budgetMs: 480_000 },
    ]);

    // The spent budget belongs to that file: asking again does not wait, another file still may.
    assert.equal((await waiting(`${GITCODE_RELEASE}/SHA256SUMS.txt`)).status, 403);
    assert.equal(slept.length, 24);
    assert.equal(givenUp.length, 1);
    await waiting(`${GITCODE_RELEASE}/SHA256SUMS.txt.sig`);
    assert.equal(slept.length, 48);
  });

  it("returns the fetcher itself when no waiter is given", () => {
    const { fetcher } = plannedFetcher({});
    assert.equal(withGitCodeWait(fetcher, undefined), fetcher);
  });

  it("stops a wait when the fetch is aborted", async () => {
    const controller = new AbortController();
    const waiter = createGitCodeWaiter({
      onWait: () => controller.abort(new Error("sibling failed")),
      sleep: () => new Promise<void>(() => {}),
    });
    const { fetcher } = plannedFetcher({ [GITCODE_RELEASE]: [403] });
    await assert.rejects(
      withGitCodeWait(fetcher, waiter)(`${GITCODE_RELEASE}/a.zip`, { signal: controller.signal }),
      /sibling failed/,
    );
  });

  it("marks a failed GitCode 403 fetch so a caller that did not wait can tell", async () => {
    const failure = async (url: string, status: number): Promise<unknown> => {
      const { fetcher } = plannedFetcher({ [url]: [status] });
      try {
        await fetchWithRetry(url, {}, { fetcher, label: "x", maxAttempts: 1 });
      } catch (err) {
        return err;
      }
      return null;
    };
    const gitcode403 = await failure(`${GITCODE_RELEASE}/pob2-engine.zip`, 403);
    assert.ok(gitcode403 instanceof AppError);
    assert.equal(gitcode403.message, "Failed to fetch x (HTTP 403).");
    assert.equal(gitCodeNotReadyUrl(gitcode403), `${GITCODE_RELEASE}/pob2-engine.zip`);
    for (const [url, status] of [
      [`${GITHUB_RELEASE}/pob2-engine.zip`, 403],
      [`${GITCODE_RELEASE}/pob2-engine.zip`, 404],
    ] as const) {
      const err = await failure(url, status);
      assert.ok(err instanceof AppError);
      assert.deepEqual(err.details, {
        networkError: true,
        status,
        contractCode: "POE2-UPDATE-ERROR",
      });
      assert.equal(gitCodeNotReadyUrl(err), null);
    }
  });

  it("lets an automatic check take a GitCode 403 as the answer, and an explicit one wait", async () => {
    const backoff: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      backoff.push(ms);
    };
    const refused = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403] });
    const auto = await latestReleaseTag({
      source: "gitcode",
      env: {},
      fetcher: refused.fetcher,
      sleep,
    });
    assert.equal(auto, null);
    assert.equal(refused.calls.length, 1);
    assert.deepEqual(backoff, []);

    const { waiter, slept } = recordingWaiter();
    const cold = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 403, 200] });
    const tag = await latestReleaseTag({
      source: "gitcode",
      env: {},
      fetcher: cold.fetcher,
      sleep,
      gitcodeWait: waiter,
    });
    assert.equal(tag, "poe2-v0.5.6");
    assert.deepEqual(slept, [20_000, 20_000]);
    assert.deepEqual(backoff, []);
  });

  it("records the refused file on an update check that did not wait, and waits when asked", async () => {
    const { rt, eng } = makeRuntimeWithEngine();
    try {
      const base = {
        runtimeDir: rt,
        engineDir: eng,
        checkOnly: true,
        source: "gitcode",
        platform: "win32",
        env: {},
      } as const;
      const backoff: number[] = [];
      const refused = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403] });
      const auto = await checkAndApplyUpdates({
        ...base,
        fetcher: refused.fetcher,
        sleep: async (ms) => {
          backoff.push(ms);
        },
      });
      assert.equal(auto.state, STATE_DEGRADED_NETWORK);
      assert.ok(String(auto.gitcodeNotReady).startsWith(`${POB2_GITCODE_CHANNEL_JSON_URL}?t=`));
      assert.equal(gitCodeNotReadyUrl(auto), auto.gitcodeNotReady);
      assert.equal(refused.calls.length, 1);
      assert.deepEqual(backoff, []);

      const { waiter, slept } = recordingWaiter();
      const cold = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 200] });
      const explicit = await checkAndApplyUpdates({
        ...base,
        fetcher: cold.fetcher,
        gitcodeWait: waiter,
      });
      assert.equal(explicit.state, STATE_UPDATE_AVAILABLE);
      assert.equal(explicit.remoteReleaseTag, "poe2-v0.5.6");
      assert.equal(explicit.remotePobVersion, null);
      assert.equal(explicit.updateAvailable, true);
      assert.deepEqual(slept, [20_000]);

      // After the budget an explicit check ends as the automatic one did, file named.
      const spent = recordingWaiter();
      const lasting = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403] });
      const gaveUp = await checkAndApplyUpdates({
        ...base,
        fetcher: lasting.fetcher,
        gitcodeWait: spent.waiter,
      });
      assert.equal(gaveUp.state, STATE_DEGRADED_NETWORK);
      assert.equal(gitCodeFileOf(String(gaveUp.gitcodeNotReady)), "bucket/pob2.json");
      assert.equal(gaveUp.networkError, auto.networkError);
      assert.equal(spent.slept.length, 24);
      assert.equal(spent.givenUp.length, 1);
      assert.equal(lasting.calls.length, 25);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("passes the bootstrap precheck on a GitCode 403 only when the fetches will wait", async () => {
    const refused = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403] });
    await assert.rejects(
      runBootstrapPrecheck({ source: "gitcode", env: {}, fetcher: refused.fetcher }),
      (err: unknown) =>
        err instanceof UpdateAppError && err.contractCode === "POE2-BOOTSTRAP-PRECHECK-FAILED",
    );
    const { waiter, waits } = recordingWaiter();
    const precheck = await runBootstrapPrecheck({
      source: "gitcode",
      env: {},
      fetcher: refused.fetcher,
      gitcodeWait: waiter,
    });
    assert.equal(precheck.status, 403);
    assert.deepEqual(waits, [], "the <= 5 s precheck itself never waits");

    const { rt } = makeRuntimeWithEngine();
    try {
      const cold = plannedFetcher({
        [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 403, 200],
        [GITCODE_RELEASE]: [404],
      });
      const explicit = recordingWaiter();
      await assert.rejects(
        bootstrapEngine({
          runtimeDir: rt,
          targetDir: path.join(rt, "fresh-engine"),
          source: "gitcode",
          platform: "win32",
          env: {},
          fetcher: cold.fetcher,
          gitcodeWait: explicit.waiter,
          maxAttempts: 1,
        }),
        /SHA256SUMS\.txt(\.sig)? \(HTTP 404\)/,
      );
      assert.deepEqual(
        explicit.waits.map((event) => event.file),
        ["bucket/pob2.json"],
        "the precheck's 403 is followed by the tag fetch, which waits",
      );
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("renews the engine lock at each GitCode wait under it (bootstrap)", async () => {
    const { rt } = makeRuntimeWithEngine();
    try {
      const target = path.join(rt, "fresh-engine");
      const { waiter, heldAtWait } = lockAgingWaiter(path.join(target, LOCK_FILENAME));
      // The precheck takes the first 403; the tag fetch then waits three times under the lock.
      const cold = plannedFetcher({
        [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 403, 403, 403, 200],
        [GITCODE_RELEASE]: [404],
      });
      await assert.rejects(
        bootstrapEngine({
          runtimeDir: rt,
          targetDir: target,
          source: "gitcode",
          platform: "win32",
          env: {},
          fetcher: cold.fetcher,
          gitcodeWait: waiter,
          maxAttempts: 1,
        }),
        /HTTP 404/,
      );
      assert.deepEqual(heldAtWait, [true, true, true]);

      // Another updater takes the lock over during the second wait, after which the file is
      // still refused or served at once: either way bootstrap fails with that, asking no more.
      for (const afterTakeover of [403, 200]) {
        const target2 = path.join(rt, `taken-engine-${afterTakeover}`);
        const planned = plannedFetcher({
          // The precheck, the tag fetch and its ask after the first wait are refused; the next
          // ask, the first after the takeover, would get `afterTakeover`.
          [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 403, 403, afterTakeover, 200],
          [GITCODE_RELEASE]: [404],
        });
        const taken = lockAgingWaiter(path.join(target2, LOCK_FILENAME), {
          takeOverAt: 2,
          calls: planned.calls,
        });
        const err = await bootstrapEngine({
          runtimeDir: rt,
          targetDir: target2,
          source: "gitcode",
          platform: "win32",
          env: {},
          fetcher: planned.fetcher,
          gitcodeWait: taken.waiter,
          // Retries allowed, so a lost lock that were retried as a network error would show.
          maxAttempts: 3,
          sleep: async () => {},
        }).then(
          () => null,
          (e: unknown) => e,
        );
        assert.ok(err instanceof EngineBusyError, `${afterTakeover}: ${String(err)}`);
        assert.match(
          err.message,
          /took over updating .*taken-engine-\d+ while this one waited for GitCode/,
        );
        assert.equal(err.details?.lockPath, path.join(target2, LOCK_FILENAME));
        assertStoppedAfterTakeover(target2, taken);
      }
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("renews the engine lock at each GitCode wait under it (update)", async () => {
    const { rt, eng } = makeRuntimeWithEngine();
    try {
      // A renewal that cannot read the lock around the fifth wait carries on: only a lock found
      // lost stops the update.
      const { waiter, heldAtWait } = lockAgingWaiter(path.join(eng, LOCK_FILENAME), {
        unreadableAt: 5,
      });
      // No installed tag, so the release files are fetched under the lock, and stay refused.
      const lasting = plannedFetcher({
        [POB2_GITCODE_CHANNEL_JSON_URL]: [200],
        [GITCODE_RELEASE]: [403],
      });
      await assert.rejects(
        checkAndApplyUpdates({
          runtimeDir: rt,
          engineDir: eng,
          source: "gitcode",
          platform: "win32",
          env: {},
          fetcher: lasting.fetcher,
          gitcodeWait: waiter,
          maxAttempts: 1,
        }),
        /SHA256SUMS\.txt(\.sig)? \(HTTP 403\)/,
      );
      assert.equal(heldAtWait.length, 48, "SHA256SUMS.txt and its .sig, 24 waits each");
      assert.deepEqual(new Set(heldAtWait), new Set([true]));
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }

    // Another updater takes the lock over during the second wait, after which the release files
    // are still refused or served at once: either way this update steps aside.
    for (const afterTakeover of [403, 200]) {
      const second = makeRuntimeWithEngine();
      try {
        const planned = plannedFetcher({
          [POB2_GITCODE_CHANNEL_JSON_URL]: [200],
          // SHA256SUMS.txt and its .sig are refused once each; asks after the takeover would get
          // `afterTakeover`.
          [GITCODE_RELEASE]: [403, 403, afterTakeover],
        });
        const taken = lockAgingWaiter(path.join(second.eng, LOCK_FILENAME), {
          takeOverAt: 2,
          calls: planned.calls,
        });
        const snap = await checkAndApplyUpdates({
          runtimeDir: second.rt,
          engineDir: second.eng,
          source: "gitcode",
          platform: "win32",
          env: {},
          fetcher: planned.fetcher,
          gitcodeWait: taken.waiter,
          maxAttempts: 3,
          sleep: async () => {},
        });
        assert.equal(snap.state, STATE_UPDATE_AVAILABLE, String(afterTakeover));
        assert.equal(snap.updateAvailable, true);
        assert.match(String(snap.updateSkipped), /took over updating .* while this one waited/);
        assertStoppedAfterTakeover(second.eng, taken);
      } finally {
        fs.rmSync(second.rt, { recursive: true, force: true });
      }
    }
  });

  it("ends a bootstrap whose wait for the precheck's file gives up as the precheck did", async () => {
    const failure = (run: Promise<unknown>): Promise<unknown> =>
      run.then(
        () => null,
        (err: unknown) => err,
      );
    const refused = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403] });
    const before = await failure(
      runBootstrapPrecheck({ source: "gitcode", env: {}, fetcher: refused.fetcher }),
    );
    assert.ok(before instanceof UpdateAppError);
    const { rt } = makeRuntimeWithEngine();
    const bootstrap = (fetcher: HttpFetcher, waiter: GitCodeWaiter): Promise<unknown> =>
      failure(
        bootstrapEngine({
          runtimeDir: rt,
          targetDir: path.join(rt, "fresh-engine"),
          source: "gitcode",
          platform: "win32",
          env: {},
          fetcher,
          gitcodeWait: waiter,
          maxAttempts: 1,
        }),
      );
    try {
      const spent = recordingWaiter();
      const lasting = plannedFetcher({ [POB2_GITCODE_CHANNEL_JSON_URL]: [403] });
      const after = await bootstrap(lasting.fetcher, spent.waiter);
      assert.ok(after instanceof UpdateAppError);
      assert.equal(after.contractCode, "POE2-BOOTSTRAP-PRECHECK-FAILED");
      assert.equal(after.message, before.message);
      assert.equal(after.hint, before.hint);
      assert.deepEqual(after.details, before.details);
      assert.equal(spent.slept.length, 24);
      assert.equal(spent.givenUp.length, 1);

      // A release file that stays refused fails as itself: only the precheck's file maps back.
      const sums = recordingWaiter();
      const sumsRefused = plannedFetcher({
        [POB2_GITCODE_CHANNEL_JSON_URL]: [403, 200],
        [GITCODE_RELEASE]: [403],
      });
      const other = await bootstrap(sumsRefused.fetcher, sums.waiter);
      assert.ok(other instanceof UpdateAppError);
      assert.equal(other.contractCode, "POE2-UPDATE-ERROR");
      assert.match(other.message, /SHA256SUMS\.txt(\.sig)? \(HTTP 403\)/);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("names the refused URL of a same-tag SHA256SUMS check that did not wait", async () => {
    const { rt, eng } = makeRuntimeWithEngine();
    try {
      fs.writeFileSync(
        path.join(rt, "update_state.json"),
        JSON.stringify({
          game: "poe2",
          engineDir: eng,
          source: "gitcode",
          releaseTag: "poe2-v0.5.6",
        }),
      );
      const refused = plannedFetcher({
        [POB2_GITCODE_CHANNEL_JSON_URL]: [200],
        [GITCODE_RELEASE]: [403],
      });
      const snap = await checkAndApplyUpdates({
        runtimeDir: rt,
        engineDir: eng,
        checkOnly: true,
        source: "gitcode",
        platform: "win32",
        env: {},
        fetcher: refused.fetcher,
        maxAttempts: 1,
      });
      assert.equal(snap.state, STATE_DEGRADED_NETWORK);
      assert.equal(snap.remoteReleaseTag, "poe2-v0.5.6");
      assert.match(
        String(snap.gitcodeNotReady),
        /^https:\/\/gitcode\.com\/.*\/SHA256SUMS\.txt(\.sig)?$/,
      );
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("waits for a file the daemon was refused, asking once after each wait", async () => {
    const asker = (statuses: readonly number[]) => {
      const asked: Array<{
        readonly url: string;
        readonly method: string | undefined;
        readonly range: string | undefined;
      }> = [];
      const fetcher: HttpFetcher = async (url, init) => {
        asked.push({ url, method: init?.method, range: init?.headers?.Range });
        const status = statuses[asked.length - 1] ?? 200;
        return { status, url, headers: {}, body: new Uint8Array() };
      };
      return { asked, fetcher };
    };
    const { waiter, waits, givenUp } = recordingWaiter();
    const bucket = asker([403, 200]);
    const refused = `${POB2_GITCODE_CHANNEL_JSON_URL}?t=1`;
    assert.equal(await waitUntilGitCodeServes(refused, waiter, { fetcher: bucket.fetcher }), true);
    assert.equal(waits.length, 2, "a wait comes before each ask");
    assert.equal(bucket.asked.length, 2);
    for (const { url, method, range } of bucket.asked) {
      assert.ok(url.startsWith(`${POB2_GITCODE_CHANNEL_JSON_URL}?t=`) && url !== refused, url);
      // raw.gitcode.com gets the plain GET the bootstrap precheck sends.
      assert.equal(method, "GET");
      assert.equal(range, undefined);
    }
    assert.deepEqual(givenUp, []);

    // A release download (100+ MB for the bundles) is asked for one byte.
    const zip = `${GITCODE_RELEASE}/pob2-engine.zip`;
    const release = asker([206]);
    assert.equal(
      await waitUntilGitCodeServes(zip, recordingWaiter().waiter, { fetcher: release.fetcher }),
      true,
    );
    assert.deepEqual(release.asked, [{ url: zip, method: "GET", range: "bytes=0-0" }]);

    const spent = recordingWaiter();
    const lasting = plannedFetcher({ [GITCODE_RELEASE]: [403] });
    assert.equal(
      await waitUntilGitCodeServes(zip, spent.waiter, { fetcher: lasting.fetcher }),
      false,
    );
    assert.equal(spent.slept.length, 24);
    assert.equal(spent.givenUp.length, 1);
    assert.deepEqual(new Set(lasting.calls), new Set([zip]));

    const failed = recordingWaiter();
    const unreachable: HttpFetcher = async () => {
      throw new Error("socket hang up");
    };
    assert.equal(await waitUntilGitCodeServes(zip, failed.waiter, { fetcher: unreachable }), true);
    assert.equal(failed.slept.length, 1);
  });
});
