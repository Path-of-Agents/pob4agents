// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { UpdateAppError } from "@pob4agents/platform";
import {
  bootstrapEngine,
  createHttpFetcher,
  type HttpFetcher,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  rewriteGithubUrl,
  STATE_UPDATED,
} from "@pob4agents/updater";
import { resolveDownloadConcurrency } from "../src/constants.js";
import { STAGING_DIRNAME } from "../src/engine/engine_lock.js";
import { parsePobManifest } from "../src/engine/manifest.js";
import { downloadManifestEntriesToStaging } from "../src/engine/staging_download.js";
import { toNetworkUpdateError } from "../src/errors.js";
import { AdaptiveConcurrencyLimiter, parseRetryAfterMs } from "../src/net/download_throttle.js";
import { probeRawDirectReachability } from "../src/net/raw_direct.js";
import { stagePobToolsAssets } from "../src/zh_pack/zip.js";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

interface LocalHttpServer {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

async function startLocalServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<LocalHttpServer> {
  const sockets = new Set<Socket>();
  const server = http.createServer(handler);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("Local test server did not bind a TCP port.");
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function sha1Hex(content: string | Uint8Array): string {
  return crypto.createHash("sha1").update(content).digest("hex");
}

function sha256Hex(content: Uint8Array): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function buildZip(
  files: ReadonlyArray<{
    readonly name: string;
    readonly content: string;
    readonly deflate?: boolean;
  }>,
): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const raw = Buffer.from(f.content, "utf8");
    const method = f.deflate ? 8 : 0;
    const comp = f.deflate ? zlib.deflateRawSync(raw) : raw;
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localChunks.push(lfh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdChunks.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

function makeEngineManifestXml(
  baseUrl: string,
  programFiles: Readonly<Record<string, string>>,
  runtimeFiles: Readonly<Record<string, string>> = {},
): string {
  const tags: string[] = [];
  for (const [name, body] of Object.entries(programFiles)) {
    tags.push(`<File name="${name}" part="program" sha1="${sha1Hex(body)}"/>`);
  }
  for (const [name, body] of Object.entries(runtimeFiles)) {
    tags.push(`<File name="${name}" part="runtime" runtime="win32" sha1="${sha1Hex(body)}"/>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="0.24.0" branch="master" platform="win32"/>
  <Source part="program" url="${baseUrl}src/"/>
  <Source part="runtime" url="${baseUrl}runtime/win32/"/>
  ${tags.join("\n  ")}
</PoBVersion>`;
}

async function createMirrorFixtureServers() {
  const ptKp = makePobToolsTestKeypair();
  const appZip = buildZip([
    { name: "PobTools-v1.9.0/Data/bridge/bridge.lua", content: "-- bridge\n", deflate: true },
  ]);
  const toolsJson = JSON.stringify({
    tag: "v1.9.0",
    line: "app",
    version: "1.9.0",
    assets: [{ name: "PobTools-update-v1.9.0.zip", sha256: sha256Hex(appZip) }],
  });
  const toolsSig = ptKp.sign(toolsJson);

  const rawBase =
    "https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/";
  const programFiles: Record<string, string> = {
    "Launch.lua": "-- launch direct\n",
    "Modules/Calc.lua": "-- calc direct\n",
  };
  const runtimeFiles: Record<string, string> = {
    "lua51.dll": "MZ-LUA51",
    "zlib1.dll": "MZ-ZLIB1",
  };
  const manifestXml = makeEngineManifestXml(rawBase, programFiles, runtimeFiles);

  const rawHits: string[] = [];
  const mirrorHits: string[] = [];
  let rawProbeMode: "ok" | "fail" | "stall" = "ok";

  const serveRawPath = (reqPath: string, method: string, res: http.ServerResponse): boolean => {
    if (reqPath.endsWith("/manifest.xml")) {
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(method === "HEAD" ? undefined : manifestXml);
      return true;
    }
    const srcIdx = reqPath.indexOf("/src/");
    if (srcIdx >= 0) {
      const body = programFiles[reqPath.slice(srcIdx + "/src/".length)];
      if (body !== undefined) {
        res.writeHead(200);
        res.end(body);
        return true;
      }
    }
    const rtIdx = reqPath.indexOf("/runtime/win32/");
    if (rtIdx >= 0) {
      const body = runtimeFiles[reqPath.slice(rtIdx + "/runtime/win32/".length)];
      if (body !== undefined) {
        res.writeHead(200);
        res.end(body);
        return true;
      }
    }
    return false;
  };

  const rawServer = await startLocalServer((req, res) => {
    const reqUrl = req.url ?? "/";
    const method = req.method ?? "GET";
    rawHits.push(`${method} ${reqUrl}`);
    if (rawProbeMode === "fail") {
      res.writeHead(503);
      res.end("raw unavailable");
      return;
    }
    if (rawProbeMode === "stall") {
      return;
    }
    if (!serveRawPath(reqUrl, method, res)) {
      res.writeHead(404);
      res.end();
    }
  });

  const mirrorServer = await startLocalServer((req, res) => {
    const reqUrl = req.url ?? "/";
    const method = req.method ?? "GET";
    mirrorHits.push(`${method} ${reqUrl}`);
    if (reqUrl === `/${POBTOOLS_LATEST_URL}`) {
      res.writeHead(302, {
        location: "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.9.0",
      });
      res.end();
      return;
    }
    if (reqUrl === `/${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json`) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(toolsJson);
      return;
    }
    if (reqUrl === `/${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json.sig`) {
      res.writeHead(200);
      res.end(toolsSig);
      return;
    }
    if (reqUrl === `/${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-update-v1.9.0.zip`) {
      res.writeHead(200);
      res.end(appZip);
      return;
    }
    if (reqUrl.startsWith("/https://raw.githubusercontent.com/")) {
      const innerPath = reqUrl.slice("/https://raw.githubusercontent.com".length);
      if (serveRawPath(innerPath, method, res)) {
        return;
      }
    }
    res.writeHead(404);
    res.end();
  });

  const realFetcher = createHttpFetcher({ env: {} });
  const transportFetcher: HttpFetcher = (url, init) => {
    if (url.startsWith("https://raw.githubusercontent.com/")) {
      const mapped = `${rawServer.url}/${url.slice("https://raw.githubusercontent.com/".length)}`;
      return realFetcher(mapped, init);
    }
    return realFetcher(url, init);
  };

  return {
    ptKp,
    rawHits,
    mirrorHits,
    mirrorUrl: mirrorServer.url,
    transportFetcher,
    setRawProbeMode: (mode: "ok" | "fail" | "stall") => {
      rawProbeMode = mode;
    },
    close: async () => {
      await rawServer.close();
      await mirrorServer.close();
    },
  };
}

describe("@pob4agents/updater weak-network download hardening", () => {
  it("routes raw.githubusercontent.com directly when reachable under --mirror and falls back to mirror on probe failure", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-weaknet-mirror-"));
    const fx = await createMirrorFixtureServers();
    try {
      // Case A: raw direct probe succeeds -> engine files hit rawServer directly, NOT mirrorServer.
      fx.setRawProbeMode("ok");
      const snapDirect = await bootstrapEngine({
        runtimeDir: path.join(tmpRoot, "rt-direct"),
        mirror: fx.mirrorUrl,
        fetcher: fx.transportFetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [fx.ptKp.publicKeyHex],
      });
      assert.equal(snapDirect.state, STATE_UPDATED);
      assert.equal(
        fx.rawHits.filter((h) => h.startsWith("HEAD ")).length,
        1,
        "raw direct probe must run once per bootstrap session",
      );
      assert.ok(fx.rawHits.some((h) => h.includes("/src/Launch.lua")));
      assert.ok(fx.rawHits.some((h) => h.includes("/src/Modules/Calc.lua")));
      assert.deepEqual(
        fx.mirrorHits.filter(
          (h) => h.startsWith("GET ") && h.includes("/https://raw.githubusercontent.com/"),
        ),
        [],
        "mirrorServer must receive 0 raw engine file GETs when direct raw is reachable",
      );
      assert.ok(
        fx.mirrorHits.some((h) => h.includes("PobTools-update-v1.9.0.zip")),
        "github.com release assets must still route through mirrorServer",
      );

      // Case B: raw direct probe stalls/times out -> falls back to mirrorServer for all raw files.
      fx.rawHits.length = 0;
      fx.mirrorHits.length = 0;
      fx.setRawProbeMode("stall");
      const snapFallback = await bootstrapEngine({
        runtimeDir: path.join(tmpRoot, "rt-fallback"),
        mirror: fx.mirrorUrl,
        rawDirectProbeTimeoutMs: 120,
        fetcher: fx.transportFetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [fx.ptKp.publicKeyHex],
      });
      assert.equal(snapFallback.state, STATE_UPDATED);
      assert.equal(fx.rawHits.length, 1, "stalled rawServer should only see the single HEAD probe");
      assert.ok(
        fx.mirrorHits.some(
          (h) =>
            h.startsWith("GET ") &&
            h.includes("/https://raw.githubusercontent.com/") &&
            h.includes("/src/Launch.lua"),
        ),
        "raw files must fall back to mirrorServer when direct probe times out",
      );

      // Case C: explicit opt-out via POB2_RAW_DIRECT=0 keeps raw on mirror, non-GitHub untouched.
      fx.rawHits.length = 0;
      fx.setRawProbeMode("ok");
      const probeDisabled = await probeRawDirectReachability({
        fetcher: fx.transportFetcher,
        mirror: fx.mirrorUrl,
        env: { POB2_RAW_DIRECT: "0" },
      });
      assert.equal(probeDisabled, false);
      assert.equal(fx.rawHits.length, 0);
      assert.equal(
        rewriteGithubUrl(
          "https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/bucket/pob2.json",
          fx.mirrorUrl,
          {},
        ),
        "https://raw.gitcode.com/exilemoulei/pob4agents/raw/main/bucket/pob2.json",
      );
    } finally {
      await fx.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("resumes .staging by skipping SHA-1-valid files, overwriting corrupt files, and pruning orphans", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-weaknet-resume-"));
    const files: Record<string, string> = {
      "Launch.lua": "-- good launch v1\n",
      "Modules/Good.lua": "-- good module\n",
      "Modules/Corrupt.lua": "-- fresh valid corrupt replacement\n",
      "Modules/Missing.lua": "-- newly downloaded\n",
    };
    const requestCounts = new Map<string, number>();

    const server = await startLocalServer((req, res) => {
      const reqUrl = req.url ?? "/";
      requestCounts.set(reqUrl, (requestCounts.get(reqUrl) ?? 0) + 1);
      const prefix = "/src/";
      if (reqUrl.startsWith(prefix)) {
        const rel = reqUrl.slice(prefix.length);
        const body = files[rel];
        if (body !== undefined) {
          res.writeHead(200);
          res.end(body);
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const xml = makeEngineManifestXml(`${server.url}/`, files);
      const manifest = parsePobManifest(xml, { includeWin32Runtime: false, slim: true });
      const entries = Object.values(manifest.files);
      const engDir = path.join(tmpRoot, "engine");
      const stagingDir = path.join(engDir, STAGING_DIRNAME);

      // Seed .staging/PoE2 with: 2 valid SHA-1 files, 1 corrupt file, 2 orphans + leftover .part.
      fs.mkdirSync(path.join(stagingDir, "PoE2", "Modules"), { recursive: true });
      fs.mkdirSync(path.join(stagingDir, "PoE2", "OldDir"), { recursive: true });
      fs.writeFileSync(
        path.join(stagingDir, "PoE2", "Launch.lua"),
        files["Launch.lua"] ?? "",
        "utf8",
      );
      fs.writeFileSync(
        path.join(stagingDir, "PoE2", "Modules", "Good.lua"),
        files["Modules/Good.lua"] ?? "",
        "utf8",
      );
      fs.writeFileSync(
        path.join(stagingDir, "PoE2", "Modules", "Corrupt.lua"),
        "-- truncated/corrupted bytes",
        "utf8",
      );
      fs.writeFileSync(
        path.join(stagingDir, "PoE2", "Modules", "Orphan.lua"),
        "-- stale orphan",
        "utf8",
      );
      fs.writeFileSync(
        path.join(stagingDir, "PoE2", "OldDir", "Stale.lua"),
        "-- stale nested orphan",
        "utf8",
      );
      fs.writeFileSync(
        path.join(stagingDir, "PoE2", "Modules", "Missing.lua.123.1.part"),
        "-- partial temp",
        "utf8",
      );

      const fetcher = createHttpFetcher({ env: {} });
      const staged = await downloadManifestEntriesToStaging(manifest, entries, stagingDir, {
        fetcher,
        env: {},
        platform: "linux",
      });

      assert.equal(
        requestCounts.get("/src/Launch.lua") ?? 0,
        0,
        "valid Launch.lua must not re-download",
      );
      assert.equal(
        requestCounts.get("/src/Modules/Good.lua") ?? 0,
        0,
        "valid Modules/Good.lua must not re-download",
      );
      assert.equal(
        requestCounts.get("/src/Modules/Corrupt.lua"),
        1,
        "corrupt file must be re-downloaded once",
      );
      assert.equal(
        requestCounts.get("/src/Modules/Missing.lua"),
        1,
        "missing file must be downloaded once",
      );
      assert.equal(staged.size, entries.length);
      assert.equal(
        fs.readFileSync(path.join(stagingDir, "PoE2", "Modules", "Corrupt.lua"), "utf8"),
        files["Modules/Corrupt.lua"],
      );
      assert.equal(fs.existsSync(path.join(stagingDir, "PoE2", "Modules", "Orphan.lua")), false);
      assert.equal(fs.existsSync(path.join(stagingDir, "PoE2", "OldDir")), false);
      assert.equal(
        fs.existsSync(path.join(stagingDir, "PoE2", "Modules", "Missing.lua.123.1.part")),
        false,
      );
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("preserves .staging across an interrupted bootstrapEngine run and never moves orphans into engineDir", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-weaknet-boot-resume-"));
    const fx = await createMirrorFixtureServers();
    try {
      const rtDir = path.join(tmpRoot, "rt");
      const engDir = path.join(rtDir, "engine");
      const stagingPoE2 = path.join(engDir, STAGING_DIRNAME, "PoE2");
      fs.mkdirSync(path.join(stagingPoE2, "Modules"), { recursive: true });
      // Valid Launch.lua, corrupted Calc.lua, and a stale orphan file + top-level stray file
      fs.writeFileSync(path.join(stagingPoE2, "Launch.lua"), "-- launch direct\n", "utf8");
      fs.writeFileSync(path.join(stagingPoE2, "Modules", "Calc.lua"), "-- broken partial", "utf8");
      fs.writeFileSync(path.join(stagingPoE2, "Modules", "OldOrphan.lua"), "-- old", "utf8");
      fs.writeFileSync(path.join(engDir, STAGING_DIRNAME, "stale-top.tmp"), "junk", "utf8");

      const snap = await bootstrapEngine({
        runtimeDir: rtDir,
        mirror: fx.mirrorUrl,
        fetcher: fx.transportFetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [fx.ptKp.publicKeyHex],
      });
      assert.equal(snap.state, STATE_UPDATED);
      assert.equal(
        fx.rawHits.filter((h) => h.includes("/src/Launch.lua")).length,
        0,
        "bootstrapEngine must reuse SHA-1-valid Launch.lua in .staging without re-fetching",
      );
      assert.equal(
        fx.rawHits.filter((h) => h.includes("/src/Modules/Calc.lua")).length,
        1,
        "bootstrapEngine must re-download corrupted Calc.lua",
      );
      assert.equal(
        fs.readFileSync(path.join(engDir, "PoE2", "Modules", "Calc.lua"), "utf8"),
        "-- calc direct\n",
      );
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Modules", "OldOrphan.lua")), false);
      assert.equal(fs.existsSync(path.join(engDir, "stale-top.tmp")), false);
      assert.equal(fs.existsSync(path.join(engDir, STAGING_DIRNAME)), false);
    } finally {
      await fx.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("handles HTTP 429 Retry-After backoff, adaptive concurrency step-down (12->4->2), and POB2_DOWNLOAD_CONCURRENCY", async () => {
    // Retry-After parsing (delta-seconds, HTTP-date, upper clamp, invalid input)
    const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0);
    assert.equal(parseRetryAfterMs("3", { nowMs }), 3_000);
    assert.equal(parseRetryAfterMs("999999", { nowMs, maxMs: 30_000 }), 30_000);
    assert.equal(parseRetryAfterMs(new Date(nowMs + 4_000).toUTCString(), { nowMs }), 4_000);
    assert.equal(parseRetryAfterMs(new Date(nowMs - 5_000).toUTCString(), { nowMs }), 0);
    assert.equal(parseRetryAfterMs("not-a-retry-after", { nowMs }), null);

    // POB2_DOWNLOAD_CONCURRENCY env validation & clamping
    assert.equal(resolveDownloadConcurrency(undefined, {}), 12);
    assert.equal(resolveDownloadConcurrency(undefined, { POB2_DOWNLOAD_CONCURRENCY: "4" }), 4);
    assert.equal(resolveDownloadConcurrency(undefined, { POB2_DOWNLOAD_CONCURRENCY: "99" }), 16);
    assert.equal(resolveDownloadConcurrency(undefined, { POB2_DOWNLOAD_CONCURRENCY: "0" }), 12);
    assert.equal(resolveDownloadConcurrency(undefined, { POB2_DOWNLOAD_CONCURRENCY: "-5" }), 12);
    assert.equal(resolveDownloadConcurrency(undefined, { POB2_DOWNLOAD_CONCURRENCY: "abc" }), 12);
    assert.equal(resolveDownloadConcurrency(undefined, { POB2_DOWNLOAD_CONCURRENCY: "3.5" }), 12);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-weaknet-429-"));
    const files: Record<string, string> = {};
    for (let i = 0; i < 16; i += 1) {
      files[`Modules/File${i}.lua`] = `-- file ${i}\n`;
    }

    let inFlight = 0;
    let maxInFlight = 0;
    let total429s = 0;
    let threshold = 4;

    const server = await startLocalServer((req, res) => {
      const reqUrl = req.url ?? "/";
      inFlight += 1;
      if (inFlight > maxInFlight) {
        maxInFlight = inFlight;
      }
      const currentInFlight = inFlight;
      setTimeout(() => {
        inFlight -= 1;
        if (currentInFlight > threshold) {
          total429s += 1;
          res.writeHead(429, { "Retry-After": "0" });
          res.end("Too Many Requests");
          return;
        }
        const rel = reqUrl.startsWith("/src/") ? reqUrl.slice("/src/".length) : "";
        const body = files[rel];
        if (body !== undefined) {
          res.writeHead(200);
          res.end(body);
          return;
        }
        res.writeHead(404);
        res.end();
      }, 20);
    });

    try {
      const xml = makeEngineManifestXml(`${server.url}/`, files);
      const manifest = parsePobManifest(xml, { includeWin32Runtime: false, slim: true });
      const entries = Object.values(manifest.files);
      const fetcher = createHttpFetcher({ env: {} });

      // 1. Default concurrency 12 hits 429 (>4 in-flight), steps down to <= 4, all 16 files succeed.
      const sleepCalls: number[] = [];
      const limiter = new AdaptiveConcurrencyLimiter(12, {
        sleep: async (ms) => {
          sleepCalls.push(ms);
        },
      });
      const stageA = path.join(tmpRoot, "stage-a");
      const stagedA = await downloadManifestEntriesToStaging(manifest, entries, stageA, {
        fetcher,
        limiter,
        env: {},
        baseBackoffMs: 5,
        sleep: async (ms) => {
          sleepCalls.push(ms);
        },
      });
      assert.equal(stagedA.size, 16);
      assert.ok(total429s >= 1, "server must have issued at least one 429");
      assert.ok(limiter.limit <= 4, `expected limiter <= 4 after 429, got ${limiter.limit}`);

      // 2. Sustained 429 at concurrency 4 steps down further to 2 and completes cleanly.
      threshold = 2;
      total429s = 0;
      const limiterSustained = new AdaptiveConcurrencyLimiter(12, {
        sleep: async () => {},
      });
      const stageB = path.join(tmpRoot, "stage-b");
      const stagedB = await downloadManifestEntriesToStaging(manifest, entries, stageB, {
        fetcher,
        limiter: limiterSustained,
        env: {},
        maxAttempts: 6,
        baseBackoffMs: 5,
        sleep: async () => {},
      });
      assert.equal(stagedB.size, 16);
      assert.equal(limiterSustained.limit, 2, "sustained 429 must step concurrency down to 2");

      // 3. POB2_DOWNLOAD_CONCURRENCY=3 caps real observed concurrency at <= 3 without hitting 429.
      threshold = 100;
      maxInFlight = 0;
      const stageC = path.join(tmpRoot, "stage-c");
      const stagedC = await downloadManifestEntriesToStaging(manifest, entries, stageC, {
        fetcher,
        env: { POB2_DOWNLOAD_CONCURRENCY: "3" },
      });
      assert.equal(stagedC.size, 16);
      assert.ok(maxInFlight <= 3, `expected max in-flight <= 3, observed ${maxInFlight}`);

      // 4. Invalid POB2_DOWNLOAD_CONCURRENCY falls back cleanly without throwing.
      const stageD = path.join(tmpRoot, "stage-d");
      const stagedD = await downloadManifestEntriesToStaging(
        manifest,
        entries.slice(0, 4),
        stageD,
        {
          fetcher,
          env: { POB2_DOWNLOAD_CONCURRENCY: "invalid!" },
        },
      );
      assert.equal(stagedD.size, 4);
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("allows slow active streams past idleTimeoutMs and aborts stalled streams with network error code", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-weaknet-idle-"));
    const appZip = buildZip([
      {
        name: "PobTools-v1.9.1/Data/bridge/bridge.lua",
        content: `-- slow bridge payload\n${"x".repeat(4096)}`,
        deflate: false,
      },
    ]);
    const zipSha = sha256Hex(appZip);

    let stalledClosedResolve: (() => void) | null = null;
    const stalledClosed = new Promise<void>((resolve) => {
      stalledClosedResolve = resolve;
    });
    const activeTimers: NodeJS.Timeout[] = [];

    const server = await startLocalServer((req, res) => {
      const reqUrl = req.url ?? "/";
      if (reqUrl === "/slow-zip") {
        res.writeHead(200, { "Content-Type": "application/zip" });
        const chunkCount = 10;
        const chunkSize = Math.ceil(appZip.length / chunkCount);
        let idx = 0;
        const sendNext = (): void => {
          if (res.destroyed) {
            return;
          }
          const slice = appZip.subarray(idx * chunkSize, (idx + 1) * chunkSize);
          idx += 1;
          if (idx >= chunkCount) {
            res.end(slice);
            return;
          }
          res.write(slice);
          activeTimers.push(setTimeout(sendNext, 45));
        };
        activeTimers.push(setTimeout(sendNext, 45));
        return;
      }
      if (reqUrl === "/stalled") {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.write(Buffer.from("first-chunk"));
        req.socket.once("close", () => stalledClosedResolve?.());
        // Never send more bytes or end() -> client idleTimeoutMs must abort & close socket.
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const realFetcher = createHttpFetcher({ env: {} });

      // 1. Slow active stream: total > 450 ms, chunk interval 45 ms, idleTimeoutMs 150 ms -> succeeds!
      const mappedZipFetcher: HttpFetcher = (url, init) => {
        if (url.endsWith("PobTools-update-v1.9.1.zip")) {
          return realFetcher(`${server.url}/slow-zip`, init);
        }
        return realFetcher(url, init);
      };
      const stageRes = await stagePobToolsAssets(
        path.join(tmpRoot, "staging"),
        {
          tag: "v1.9.1",
          version: "1.9.1",
          manifest: {
            tag: "v1.9.1",
            line: "app",
            version: "1.9.1",
            assets: [{ name: "PobTools-update-v1.9.1.zip", sha256: zipSha }],
          },
          dataManifest: null,
          signatureVerified: true,
        },
        {
          fetcher: mappedZipFetcher,
          includeZh: false,
          idleTimeoutMs: 150,
          env: {},
        },
      );
      assert.ok(stageRes.stagedFiles.has("Data/bridge/bridge.lua"));

      // 2. Stalled stream: aborts promptly, closes socket, classifies as POE2-UPDATE-ERROR (exit 1).
      await assert.rejects(
        () => realFetcher(`${server.url}/stalled`, { idleTimeoutMs: 120 }),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.exitCode === 1 &&
          err.details?.networkError === true &&
          err.details?.reason === "idle_timeout",
      );
      await Promise.race([
        stalledClosed,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("stalled socket was not closed")), 2_000),
        ),
      ]);

      // 3. Raw TimeoutError / AbortError map to POE2-UPDATE-ERROR (never POE2-INTERNAL-ERROR).
      const domTimeout = new DOMException("The operation timed out", "TimeoutError");
      const wrappedTimeout = toNetworkUpdateError(domTimeout, { label: "archive.zip" });
      assert.equal(wrappedTimeout.code, "POE2-UPDATE-ERROR");
      assert.equal(wrappedTimeout.exitCode, 1);
      assert.equal(wrappedTimeout.details?.timeout, true);

      const domAbort = new DOMException("The operation was aborted", "AbortError");
      const wrappedAbort = toNetworkUpdateError(domAbort, { label: "archive.zip" });
      assert.equal(wrappedAbort.code, "POE2-UPDATE-ERROR");
      assert.equal(wrappedAbort.exitCode, 1);
      assert.equal(wrappedAbort.details?.timeout, false);
      assert.equal(wrappedAbort.details?.aborted, true);
      assert.equal(wrappedAbort.details?.reason, "aborted");
      assert.doesNotMatch(wrappedAbort.message, /timeout/i);
    } finally {
      for (const t of activeTimers) {
        clearTimeout(t);
      }
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
