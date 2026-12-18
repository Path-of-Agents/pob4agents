// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { UpdateAppError } from "@pob4agents/platform";
import {
  checkAndApplyUpdates,
  createHttpFetcher,
  type HttpFetcher,
  latestReleaseTag,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_GITCODE_RELEASES_URL,
  POB2_MANIFEST_URL,
  releasesPageUrl,
  runBootstrapPrecheck,
  STATE_UP_TO_DATE,
} from "@pob4agents/updater";
import { STATE_BOOTSTRAP_MISSING, STATE_DEGRADED_NETWORK } from "../src/constants.js";
import { resolveGitCodeReleaseTag } from "../src/engine/gitcode_bundle.js";
import { isHeadForbiddenUrl, probeHeadOrRangeGet } from "../src/net/raw_direct.js";

interface LocalServer {
  readonly url: string;
  close(): Promise<void>;
}

async function startLocalServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<LocalServer> {
  const sockets = new Set<Socket>();
  const server = http.createServer(handler);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("Local server did not bind a TCP port.");
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      for (const s of sockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("@pob4agents/updater GitCode cold-cache HEAD guard, empty-body retry, and checkOnly", () => {
  it("forbids HEAD on source=gitcode and raw.gitcode.com hosts via strict hostname matching", async () => {
    assert.equal(isHeadForbiddenUrl(POB2_GITCODE_CHANNEL_JSON_URL), true);
    assert.equal(isHeadForbiddenUrl("https://RAW.GITCODE.COM/org/repo/raw/main/file.json"), true);
    assert.equal(
      isHeadForbiddenUrl("https://raw.githubusercontent.com/org/repo/main/f.xml"),
      false,
    );
    assert.equal(isHeadForbiddenUrl("https://not-raw.gitcode.com/org/repo/file.json"), false);
    assert.equal(isHeadForbiddenUrl("https://example.com/raw.gitcode.com/bucket/pob2.json"), false);
    assert.equal(isHeadForbiddenUrl("not-a-valid-url"), false);

    // Real local server: runBootstrapPrecheck(source=gitcode) must send GET with cache-bust ?t=<ts>, never HEAD.
    const methods: string[] = [];
    const reqUrls: string[] = [];
    const server = await startLocalServer((req, res) => {
      methods.push(req.method ?? "");
      reqUrls.push(req.url ?? "");
      if (req.method === "HEAD") {
        res.writeHead(500);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ version: "0.1.3" }));
    });
    const realFetcher = createHttpFetcher({ env: {} });
    try {
      const precheck = await runBootstrapPrecheck({
        source: "gitcode",
        gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
        fetcher: realFetcher,
        env: {},
      });
      assert.equal(precheck.ok, true);
      assert.equal(precheck.status, 200);
      assert.deepEqual(methods, ["GET"]);
      assert.match(reqUrls[0] ?? "", /^\/raw\/main\/bucket\/pob2\.json\?t=\d+$/);

      // Direct probeHeadOrRangeGet with avoidHead=true sends GET (and Range GET when requested).
      const rangeHeaders: Array<string | undefined> = [];
      const rangeServer = await startLocalServer((req, res) => {
        methods.push(`range:${req.method ?? ""}`);
        rangeHeaders.push(req.headers.range);
        res.writeHead(200);
        res.end("ok");
      });
      try {
        await probeHeadOrRangeGet(realFetcher, `${rangeServer.url}/big.zip`, 2_000, {
          avoidHead: true,
          useRangeFallback: true,
        });
        assert.equal(methods[methods.length - 1], "range:GET");
        assert.equal(rangeHeaders[0], "bytes=0-0");
      } finally {
        await rangeServer.close();
      }
    } finally {
      await server.close();
    }

    // Even without avoidHead, raw.gitcode.com hostname automatically uses GET instead of HEAD.
    const recordedCalls: Array<{ readonly method: string | undefined; readonly range?: string }> =
      [];
    const spyFetcher: HttpFetcher = async (url, init) => {
      recordedCalls.push({
        method: init?.method,
        ...(init?.headers?.Range !== undefined ? { range: init.headers.Range } : {}),
      });
      return { status: 200, url, headers: {}, body: Buffer.from('{"version":"0.1.3"}', "utf8") };
    };
    await probeHeadOrRangeGet(spyFetcher, POB2_GITCODE_CHANNEL_JSON_URL, 2_000);
    await probeHeadOrRangeGet(
      spyFetcher,
      "https://raw.gitcode.com/org/repo/raw/main/big.bin",
      2_000,
      {
        useRangeFallback: true,
      },
    );
    await probeHeadOrRangeGet(
      spyFetcher,
      "https://raw.githubusercontent.com/org/repo/main/manifest.xml",
      2_000,
    );
    assert.deepEqual(recordedCalls, [
      { method: "GET" },
      { method: "GET", range: "bytes=0-0" },
      { method: "HEAD" },
    ]);
  });

  it("retries HTTP 200 0-byte metadata responses with bounded backoff and classifies exhaustion as a network error", async () => {
    let scenario: "flaky_once" | "always_empty" = "flaky_once";
    let calls = 0;
    const seenMethods: string[] = [];

    const server = await startLocalServer((req, res) => {
      calls += 1;
      seenMethods.push(req.method ?? "");
      if (scenario === "flaky_once" && calls === 1) {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "0" });
        res.end();
        return;
      }
      if (scenario === "always_empty") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "0" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ version: "0.1.3" }));
    });
    const realFetcher = createHttpFetcher({ env: {} });
    const sleepCalls: number[] = [];
    const noDelaySleep = async (ms: number): Promise<void> => {
      sleepCalls.push(ms);
    };

    try {
      // 1. First response is 200 + 0 bytes, second is valid JSON -> recovers cleanly.
      const tag = await resolveGitCodeReleaseTag({
        fetcher: realFetcher,
        env: {},
        gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
        maxAttempts: 3,
        baseBackoffMs: 50,
        sleep: noDelaySleep,
      });
      assert.equal(tag, "poe2-v0.1.3");
      assert.equal(calls, 2);
      assert.deepEqual(seenMethods, ["GET", "GET"]);
      assert.equal(sleepCalls.length, 1);

      // 2. latestReleaseTag also recovers from a transient 200 + 0-byte response and appends ?t=<unix_ts> for GitCode only.
      calls = 0;
      sleepCalls.length = 0;
      const seenLatestUrls: string[] = [];
      const redirectedFetcher: HttpFetcher = (url, init) => {
        seenLatestUrls.push(url);
        if (url.startsWith(`${POB2_GITCODE_CHANNEL_JSON_URL}?t=`)) {
          return realFetcher(`${server.url}/raw/main/bucket/pob2.json`, init);
        }
        return realFetcher(url, init);
      };
      const latest = await latestReleaseTag({
        source: "gitcode",
        fetcher: redirectedFetcher,
        env: {},
        maxAttempts: 3,
        baseBackoffMs: 50,
        sleep: noDelaySleep,
      });
      assert.equal(latest, "poe2-v0.1.3");
      assert.equal(calls, 2);
      assert.equal(sleepCalls.length, 1);
      assert.match(
        seenLatestUrls[0] ?? "",
        new RegExp(
          `^${POB2_GITCODE_CHANNEL_JSON_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\?t=\\d+$`,
        ),
      );

      // 3. Persistent 200 + 0-byte exhausts bounded attempts and throws a network error, never "not valid JSON".
      scenario = "always_empty";
      calls = 0;
      sleepCalls.length = 0;
      await assert.rejects(
        () =>
          resolveGitCodeReleaseTag({
            fetcher: realFetcher,
            env: {},
            gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
            maxAttempts: 3,
            baseBackoffMs: 50,
            sleep: noDelaySleep,
          }),
        (err: unknown) => {
          assert.ok(err instanceof UpdateAppError);
          assert.equal(err.code, "POE2-UPDATE-ERROR");
          assert.match(err.message, /Empty \(0-byte\) HTTP 200/);
          assert.doesNotMatch(err.message, /not valid JSON/i);
          assert.equal(err.details?.networkError, true);
          assert.equal(err.details?.emptyBody, true);
          assert.equal(err.details?.reason, "empty_response_body");
          return true;
        },
      );
      assert.equal(calls, 3);
      assert.equal(sleepCalls.length, 2);

      // 4. AbortSignal cancels pending 0-byte retry immediately.
      calls = 0;
      const controller = new AbortController();
      const abortingSleep = async (_ms: number, signal?: AbortSignal): Promise<void> => {
        controller.abort(new DOMException("Cancelled by caller", "AbortError"));
        if (signal?.aborted) {
          throw signal.reason;
        }
      };
      await assert.rejects(
        () =>
          resolveGitCodeReleaseTag({
            fetcher: realFetcher,
            env: {},
            gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
            maxAttempts: 3,
            baseBackoffMs: 50,
            signal: controller.signal,
            sleep: abortingSleep,
          }),
        (err: unknown) => err instanceof Error && err.name === "AbortError",
      );
      assert.equal(calls, 1, "aborted retry must not issue a second request");

      // 5. On an installed engine, persistent 0-byte degrades to STATE_DEGRADED_NETWORK (not JSON parse error).
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-empty-degraded-"));
      try {
        const eng = path.join(tmpRoot, "engine");
        fs.mkdirSync(path.join(eng, "PoE2"), { recursive: true });
        fs.mkdirSync(path.join(eng, "Data", "bridge"), { recursive: true });
        fs.writeFileSync(path.join(eng, "PoE2", "Launch.lua"), "-- ok\n", "utf8");
        fs.writeFileSync(path.join(eng, "PoE2", "lua51.dll"), "MZ", "utf8");
        fs.writeFileSync(path.join(eng, "PoE2", "zlib1.dll"), "MZ", "utf8");
        fs.writeFileSync(path.join(eng, "Data", "bridge", "bridge.lua"), "-- ok\n", "utf8");
        const snap = await checkAndApplyUpdates({
          engineDir: eng,
          runtimeDir: tmpRoot,
          source: "gitcode",
          gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
          fetcher: realFetcher,
          maxAttempts: 2,
          baseBackoffMs: 25,
          sleep: noDelaySleep,
          platform: "win32",
          env: {},
        });
        assert.equal(snap.state, STATE_DEGRADED_NETWORK);
        assert.match(snap.networkError ?? "", /Empty \(0-byte\) HTTP 200/);
        assert.doesNotMatch(snap.networkError ?? "", /not valid JSON/i);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    } finally {
      await server.close();
    }
  });

  it("returns bootstrap_missing without downloading when checkOnly=true on an empty engine dir", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-checkonly-empty-"));
    const requests: string[] = [];
    const server = await startLocalServer((req, res) => {
      requests.push(`${req.method ?? ""} ${req.url ?? ""}`);
      res.writeHead(500);
      res.end("must not be called during checkOnly on empty dir");
    });
    const realFetcher = createHttpFetcher({ env: {} });

    try {
      for (const source of ["gitcode", "github"] as const) {
        const rt = path.join(tmpRoot, `rt-${source}`);
        const snap = await checkAndApplyUpdates({
          runtimeDir: rt,
          source,
          checkOnly: true,
          gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
          gitcodeDownloadBase: `${server.url}/releases/download`,
          fetcher: realFetcher,
          platform: "win32",
          env: {},
        });
        assert.equal(snap.state, STATE_BOOTSTRAP_MISSING);
        assert.equal(snap.source, source);
        assert.equal(snap.updateAvailable, true);
        assert.equal(snap.networkError, null);
        assert.ok(snap.userHint?.includes("pob2 bootstrap"));
        assert.equal(isValidEngineDir(snap.engineDir, { platform: "win32", env: {} }), false);
        assert.equal(fs.existsSync(snap.engineDir), false);
      }
      assert.deepEqual(requests, [], "checkOnly on empty engine dir must perform zero downloads");

      // Sanity check: 304 Not Modified with 0-byte body on GitHub manifest check still resolves to up_to_date.
      const rt304 = path.join(tmpRoot, "rt-304");
      const eng304 = path.join(rt304, "engine");
      fs.mkdirSync(path.join(eng304, "PoE2"), { recursive: true });
      fs.mkdirSync(path.join(eng304, "Data", "bridge"), { recursive: true });
      fs.writeFileSync(path.join(eng304, "PoE2", "Launch.lua"), "-- ok\n", "utf8");
      fs.writeFileSync(path.join(eng304, "PoE2", "lua51.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(eng304, "PoE2", "zlib1.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(eng304, "Data", "bridge", "bridge.lua"), "-- ok\n", "utf8");
      let req304Count = 0;
      const snap304 = await checkAndApplyUpdates({
        engineDir: eng304,
        runtimeDir: rt304,
        checkOnly: true,
        fetcher: async (url) => {
          if (url === POB2_MANIFEST_URL) {
            req304Count += 1;
            return { status: 304, url, headers: { etag: '"e1"' }, body: new Uint8Array() };
          }
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        },
        platform: "win32",
        env: {},
      });
      assert.equal(snap304.state, STATE_UP_TO_DATE);
      assert.equal(req304Count, 1);

      // Verify releasesPageUrl maps gitcode vs github cleanly.
      assert.equal(releasesPageUrl({ source: "gitcode", env: {} }), POB2_GITCODE_RELEASES_URL);
      assert.equal(releasesPageUrl({ env: { POB2_SOURCE: "gitcode" } }), POB2_GITCODE_RELEASES_URL);
      assert.equal(
        releasesPageUrl({ source: "github", env: { POB2_SOURCE: "gitcode" } }),
        "https://github.com/Path-of-Agents/pob4agents/releases",
      );
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("keeps checkOnly strictly read-only with read-only runtimeDir, offline mode, and pending .bak state", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-checkonly-ro-"));
    try {
      const readOnlyFsOps = {
        mkdirSync: () => {
          throw Object.assign(new Error("EACCES: read-only fs"), { code: "EACCES" });
        },
        writeFileSync: () => {
          throw Object.assign(new Error("EACCES: read-only fs"), { code: "EACCES" });
        },
        unlinkSync: () => {
          throw Object.assign(new Error("EACCES: read-only fs"), { code: "EACCES" });
        },
      };

      // 1. Missing runtimeDir + read-only fsOps under checkOnly (online & offline): zero disk writes/dirs.
      const nonExistentRt = path.join(tmpRoot, "never-created-rt");
      const missingOnline = await checkAndApplyUpdates({
        runtimeDir: nonExistentRt,
        checkOnly: true,
        runtimeDirFsOps: readOnlyFsOps,
        platform: "win32",
        env: {},
      });
      assert.equal(missingOnline.state, STATE_BOOTSTRAP_MISSING);
      assert.equal(fs.existsSync(nonExistentRt), false);

      const missingOffline = await checkAndApplyUpdates({
        runtimeDir: nonExistentRt,
        checkOnly: true,
        offline: true,
        runtimeDirFsOps: readOnlyFsOps,
        platform: "win32",
        env: {},
      });
      assert.equal(missingOffline.state, STATE_BOOTSTRAP_MISSING);
      assert.equal(missingOffline.offline, true);
      assert.equal(fs.existsSync(nonExistentRt), false);

      // 2. Valid engine with pre-existing update_state.json and interrupted .bak: checkOnly + offline
      // must leave update_state.json byte-identical, leave .bak untouched, and create zero lock files.
      const rt = path.join(tmpRoot, "rt-valid");
      const eng = path.join(rt, "engine");
      fs.mkdirSync(path.join(eng, "PoE2"), { recursive: true });
      fs.mkdirSync(path.join(eng, "Data", "bridge"), { recursive: true });
      fs.mkdirSync(path.join(eng, ".bak", "PoE2"), { recursive: true });
      fs.writeFileSync(path.join(eng, "PoE2", "Launch.lua"), "-- current\n", "utf8");
      fs.writeFileSync(path.join(eng, "PoE2", "lua51.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(eng, "PoE2", "zlib1.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(eng, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
      fs.writeFileSync(
        path.join(eng, ".bak", "PoE2", "Launch.lua"),
        "-- backup sentinel\n",
        "utf8",
      );

      const stateFile = path.join(rt, "update_state.json");
      const sentinelState = `${JSON.stringify({ game: "poe2", state: STATE_UP_TO_DATE, releaseTag: "poe2-v0.1.5" })}\n`;
      fs.writeFileSync(stateFile, sentinelState, "utf8");

      const offlineCheck = await checkAndApplyUpdates({
        runtimeDir: rt,
        engineDir: eng,
        checkOnly: true,
        offline: true,
        runtimeDirFsOps: readOnlyFsOps,
        platform: "win32",
        env: {},
      });
      assert.equal(offlineCheck.state, STATE_UP_TO_DATE);
      assert.equal(offlineCheck.offline, true);
      assert.equal(fs.readFileSync(stateFile, "utf8"), sentinelState);
      assert.equal(
        fs.readFileSync(path.join(eng, "PoE2", "Launch.lua"), "utf8"),
        "-- current\n",
        "checkOnly must not run recoverIdleEngine to move .bak files",
      );
      assert.equal(fs.existsSync(path.join(eng, ".bak", "PoE2", "Launch.lua")), true);
      assert.equal(fs.existsSync(path.join(eng, ".update_poe2.lock")), false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
