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
import { AppError } from "@pob4agents/core";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { UpdateAppError } from "@pob4agents/platform";
import {
  bootstrapEngine,
  checkAndApplyUpdates,
  createHttpFetcher,
  detectLocalVersions,
  type HttpFetcher,
  isSignatureVerificationError,
  STATE_UP_TO_DATE,
  STATE_UPDATE_AVAILABLE,
  STATE_UPDATED,
} from "@pob4agents/updater";
import {
  POB2_ENGINE_BUNDLE_NAME,
  POB2_ZH_PACK_BUNDLE_NAME,
  POBTOOLS_META_FILENAME,
  STATE_DEGRADED_NETWORK,
  STATE_DEGRADED_ROLLBACK,
} from "../src/constants.js";
import { loadUpdateState, saveUpdateState } from "../src/engine/state.js";
import { EngineGateError } from "../src/errors.js";
import { parseSha256Sums, SIG_NAME, SUMS_NAME } from "../src/net/signature.js";

const FORBIDDEN_GITHUB_HOST_RE =
  /^https?:\/\/(?:[^/]*\.)?(?:github\.com|githubusercontent\.com|codeload\.github\.com)(?:[:/]|$)/i;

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

function sha1Hex(text: string): string {
  return crypto.createHash("sha1").update(text, "utf8").digest("hex");
}

function sha256Hex(buf: Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function buildTestZip(
  files: ReadonlyArray<{
    readonly name: string;
    readonly content: string;
    readonly deflate?: boolean;
    readonly externalAttr?: number;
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
    cd.writeUInt16LE((3 << 8) | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE((f.externalAttr ?? 0o100644 << 16) >>> 0, 38);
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

function makeEd25519Keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ format: "der", type: "spki" });
  const pubB64 = spkiDer.subarray(spkiDer.length - 32).toString("base64");
  const sign = (payload: Uint8Array | string): string =>
    crypto
      .sign(null, typeof payload === "string" ? Buffer.from(payload, "utf8") : payload, privateKey)
      .toString("base64");
  return { pubB64, sign };
}

function makeSignedReleaseFixture(
  pobVersion: string,
  zhVersion: string,
  kp: ReturnType<typeof makeEd25519Keypair>,
  options: {
    readonly extraEngineEntries?: ReadonlyArray<{
      readonly name: string;
      readonly content: string;
      readonly externalAttr?: number;
    }>;
  } = {},
) {
  const launch = `-- launch ${pobVersion}\n`;
  const dll = "MZ";
  const manifestXml = `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="${pobVersion}" branch="master" platform="win32"/>
  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>
  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/win32/"/>
  <File name="Launch.lua" part="program" sha1="${sha1Hex(launch)}"/>
  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1Hex(dll)}"/>
  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1Hex(dll)}"/>
</PoBVersion>\n`;

  const engineZip = buildTestZip([
    { name: "PoE2/manifest.xml", content: manifestXml, deflate: true },
    { name: "PoE2/Launch.lua", content: launch, deflate: true },
    { name: "PoE2/lua51.dll", content: dll },
    { name: "PoE2/zlib1.dll", content: dll },
    ...(options.extraEngineEntries ?? []),
  ]);

  const zhMeta = JSON.stringify(
    {
      pobToolsVersion: zhVersion,
      pobToolsTag: `v${zhVersion}`,
      dataVersion: `data-${zhVersion}`,
    },
    null,
    2,
  );
  const zhZip = buildTestZip([
    { name: "Data/bridge/bridge.lua", content: `-- bridge ${zhVersion}\n`, deflate: true },
    { name: "Data/poe2/zh-rCN/stat.lua", content: "-- zh-CN\n", deflate: true },
    {
      name: "Data/translations_version.json",
      content: JSON.stringify({ dataVersion: `data-${zhVersion}` }),
    },
    { name: POBTOOLS_META_FILENAME, content: `${zhMeta}\n` },
  ]);

  const sumsText =
    `${sha256Hex(engineZip)}  ${POB2_ENGINE_BUNDLE_NAME}\n` +
    `${sha256Hex(zhZip)}  ${POB2_ZH_PACK_BUNDLE_NAME}\n`;
  const sigText = `${kp.sign(sumsText)}\n`;
  return { engineZip, zhZip, sumsText, sigText };
}

async function assertGitCodeMasterReusedOffline(runtimeDir: string): Promise<void> {
  const sameRef = await bootstrapEngine({
    runtimeDir,
    source: "gitcode",
    engineRef: "master",
    platform: "win32",
    env: {},
    fetcher: async () => {
      throw new Error("Should reuse installed GitCode bundle");
    },
  });
  assert.equal(sameRef.state, STATE_UP_TO_DATE);
}

describe("@pob4agents/updater GitCode dual-archive bootstrap and update (zero GitHub)", () => {
  it("installs and updates via --source gitcode and POB2_SOURCE=gitcode with 0 GitHub requests", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gitcode-ok-"));
    const kp = makeEd25519Keypair();
    const relV1 = makeSignedReleaseFixture("0.24.0", "1.9.0", kp);
    const relV2 = makeSignedReleaseFixture("0.24.1", "1.9.1", kp);
    let activeVersion = "0.2.0";

    const assetsByTag = new Map<string, Map<string, Buffer>>([
      [
        "poe2-v0.2.0",
        new Map([
          [SUMS_NAME, Buffer.from(relV1.sumsText, "utf8")],
          [SIG_NAME, Buffer.from(relV1.sigText, "utf8")],
          [POB2_ENGINE_BUNDLE_NAME, relV1.engineZip],
          [POB2_ZH_PACK_BUNDLE_NAME, relV1.zhZip],
        ]),
      ],
      [
        "poe2-v0.2.1",
        new Map([
          [SUMS_NAME, Buffer.from(relV2.sumsText, "utf8")],
          [SIG_NAME, Buffer.from(relV2.sigText, "utf8")],
          [POB2_ENGINE_BUNDLE_NAME, relV2.engineZip],
          [POB2_ZH_PACK_BUNDLE_NAME, relV2.zhZip],
        ]),
      ],
    ]);

    const seenPaths: string[] = [];
    const server = await startLocalServer((req, res) => {
      const reqUrl = req.url ?? "/";
      seenPaths.push(`${req.method ?? "GET"} ${reqUrl}`);
      if (/^\/raw\/main\/bucket\/pob2\.json\?t=\d+$/.test(reqUrl)) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(req.method === "HEAD" ? undefined : JSON.stringify({ version: activeVersion }));
        return;
      }
      const m = /^\/releases\/download\/([^/]+)\/([^/]+)$/.exec(reqUrl);
      if (m?.[1] && m[2]) {
        const tagMap = assetsByTag.get(m[1]);
        const payload = tagMap?.get(m[2]);
        if (payload !== undefined) {
          res.writeHead(200);
          res.end(req.method === "HEAD" ? undefined : payload);
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });

    const realFetcher = createHttpFetcher({ env: {} });
    const seenUrls: string[] = [];
    const zeroGithubFetcher: HttpFetcher = (url, init) => {
      seenUrls.push(url);
      if (FORBIDDEN_GITHUB_HOST_RE.test(url)) {
        throw new Error(`FORBIDDEN GITHUB REQUEST in gitcode mode: ${url}`);
      }
      return realFetcher(url, init);
    };

    try {
      // 1. Bootstrap via explicit --source gitcode
      const rt1 = path.join(tmpRoot, "rt-explicit");
      const snap1 = await bootstrapEngine({
        runtimeDir: rt1,
        source: "gitcode",
        gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
        gitcodeDownloadBase: `${server.url}/releases/download`,
        fetcher: zeroGithubFetcher,
        publicKeys: [kp.pubB64],
        platform: "win32",
        env: {},
      });
      assert.equal(snap1.state, STATE_UPDATED);
      assert.equal(snap1.source, "gitcode");
      assert.equal(snap1.engineRef, "master");
      await assertGitCodeMasterReusedOffline(rt1);
      assert.equal(snap1.releaseTag, "poe2-v0.2.0");
      assert.equal(snap1.localPobVersion, "0.24.0");
      assert.equal(snap1.pobToolsVersion, "1.9.0");
      assert.equal(snap1.pobToolsTag, "v1.9.0");
      assert.equal(snap1.dataVersion, "data-1.9.0");
      assert.equal(snap1.signatureVerified, true);
      assert.equal(isValidEngineDir(snap1.engineDir, { platform: "win32", env: {} }), true);
      assert.equal(
        fs.existsSync(path.join(snap1.engineDir, "Data", "poe2", "zh-rCN", "stat.lua")),
        true,
      );

      const detected = detectLocalVersions(snap1.engineDir, rt1, { env: {} });
      assert.equal(detected.localPobVersion, "0.24.0");
      assert.equal(detected.pobToolsVersion, "1.9.0");
      assert.equal(detected.dataVersion, "data-1.9.0");

      // 2. checkAndApplyUpdates when tag unchanged -> up_to_date
      const noOpUpd = await checkAndApplyUpdates({
        engineDir: snap1.engineDir,
        runtimeDir: rt1,
        source: "gitcode",
        gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
        gitcodeDownloadBase: `${server.url}/releases/download`,
        fetcher: zeroGithubFetcher,
        publicKeys: [kp.pubB64],
        platform: "win32",
        env: {},
      });
      assert.equal(noOpUpd.state, STATE_UP_TO_DATE);
      assert.equal(noOpUpd.updateAvailable, false);

      // 3. Advance GitCode bucket version -> checkOnly surfaces remoteReleaseTag without overwriting installed tag
      activeVersion = "0.2.1";
      const checkSnap = await checkAndApplyUpdates({
        engineDir: snap1.engineDir,
        runtimeDir: rt1,
        source: "gitcode",
        checkOnly: true,
        gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
        gitcodeDownloadBase: `${server.url}/releases/download`,
        fetcher: zeroGithubFetcher,
        publicKeys: [kp.pubB64],
        platform: "win32",
        env: {},
      });
      assert.equal(checkSnap.state, STATE_UPDATE_AVAILABLE);
      assert.equal(checkSnap.updateAvailable, true);
      assert.equal(checkSnap.releaseTag, "poe2-v0.2.0");
      assert.equal(checkSnap.remoteReleaseTag, "poe2-v0.2.1");
      assert.equal(checkSnap.remotePobVersion, null);

      // 4. Apply upgrade cleanly to v2
      const updSnap = await checkAndApplyUpdates({
        engineDir: snap1.engineDir,
        runtimeDir: rt1,
        source: "gitcode",
        gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
        gitcodeDownloadBase: `${server.url}/releases/download`,
        fetcher: zeroGithubFetcher,
        publicKeys: [kp.pubB64],
        platform: "win32",
        env: {},
      });
      assert.equal(updSnap.state, STATE_UPDATED);
      assert.equal(updSnap.releaseTag, "poe2-v0.2.1");
      assert.equal(updSnap.localPobVersion, "0.24.1");
      assert.equal(
        fs.readFileSync(path.join(snap1.engineDir, "PoE2", "Launch.lua"), "utf8"),
        "-- launch 0.24.1\n",
      );

      // 5. Bootstrap via POB2_SOURCE=gitcode + POB2_RELEASE_TAG override (also 0 GitHub requests)
      const rt2 = path.join(tmpRoot, "rt-env");
      const snap2 = await bootstrapEngine({
        runtimeDir: rt2,
        gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
        gitcodeDownloadBase: `${server.url}/releases/download`,
        fetcher: zeroGithubFetcher,
        publicKeys: [kp.pubB64],
        platform: "win32",
        env: { POB2_SOURCE: "gitcode", POB2_RELEASE_TAG: "poe2-v0.2.0" },
      });
      assert.equal(snap2.state, STATE_UPDATED);
      assert.equal(snap2.releaseTag, "poe2-v0.2.0");
      assert.equal(snap2.localPobVersion, "0.24.0");

      // 6. includeZh=false keeps Data/bridge/bridge.lua and skips zh-rCN; platform=linux strips Win32 DLLs
      const rt3 = path.join(tmpRoot, "rt-linux-nozh");
      const snap3 = await bootstrapEngine({
        runtimeDir: rt3,
        source: "gitcode",
        includeZh: false,
        gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
        gitcodeDownloadBase: `${server.url}/releases/download`,
        fetcher: zeroGithubFetcher,
        publicKeys: [kp.pubB64],
        platform: "linux",
        probeFn: () => ({ ok: true }),
        env: {},
      });
      assert.equal(snap3.state, STATE_UPDATED);
      assert.equal(fs.existsSync(path.join(snap3.engineDir, "Data", "bridge", "bridge.lua")), true);
      assert.equal(
        fs.existsSync(path.join(snap3.engineDir, "Data", "poe2", "zh-rCN", "stat.lua")),
        false,
      );
      assert.equal(fs.existsSync(path.join(snap3.engineDir, "PoE2", "lua51.dll")), false);
      assert.equal(fs.existsSync(path.join(snap3.engineDir, "PoE2", "zlib1.dll")), false);
      assert.equal(fs.existsSync(path.join(snap3.engineDir, "PoE2", "Launch.lua")), true);
      assert.equal(
        seenUrls.filter((u) => FORBIDDEN_GITHUB_HOST_RE.test(u)).length,
        0,
        "must make ZERO GitHub requests in gitcode mode",
      );
      assert.ok(seenPaths.length > 0 && seenPaths.every((p) => !p.startsWith("HEAD ")));
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("fails closed on tampered .sig, tampered archive SHA-256, missing bundle entry, 404, and Zip-Slip/symlink", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gitcode-fail-"));
    const kp = makeEd25519Keypair();
    const good = makeSignedReleaseFixture("0.24.0", "1.9.0", kp);
    const evilZipSlip = makeSignedReleaseFixture("0.24.0", "1.9.0", kp, {
      extraEngineEntries: [{ name: "../escape.lua", content: "evil" }],
    });
    const evilSymlink = makeSignedReleaseFixture("0.24.0", "1.9.0", kp, {
      extraEngineEntries: [
        { name: "PoE2/link.lua", content: "/etc/passwd", externalAttr: 0o120777 << 16 },
      ],
    });

    type Scenario = "bad_sig" | "bad_sha" | "missing_entry" | "zh_404" | "zip_slip" | "zip_symlink";
    let scenario: Scenario = "bad_sig";

    const server = await startLocalServer((req, res) => {
      const reqUrl = req.url ?? "/";
      if (/^\/raw\/main\/bucket\/pob2\.json\?t=\d+$/.test(reqUrl)) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(req.method === "HEAD" ? undefined : JSON.stringify({ version: "0.2.0" }));
        return;
      }
      const cur =
        scenario === "zip_slip" ? evilZipSlip : scenario === "zip_symlink" ? evilSymlink : good;
      if (reqUrl.endsWith(`/${SUMS_NAME}`)) {
        const body =
          scenario === "missing_entry"
            ? `${sha256Hex(cur.engineZip)}  ${POB2_ENGINE_BUNDLE_NAME}\n`
            : cur.sumsText;
        res.writeHead(200);
        res.end(body);
        return;
      }
      if (reqUrl.endsWith(`/${SIG_NAME}`)) {
        if (scenario === "missing_entry") {
          const partialSums = `${sha256Hex(cur.engineZip)}  ${POB2_ENGINE_BUNDLE_NAME}\n`;
          res.writeHead(200);
          res.end(`${kp.sign(partialSums)}\n`);
          return;
        }
        const sig = scenario === "bad_sig" ? `${kp.sign("tampered-payload")}\n` : cur.sigText;
        res.writeHead(200);
        res.end(sig);
        return;
      }
      if (reqUrl.endsWith(`/${POB2_ENGINE_BUNDLE_NAME}`)) {
        res.writeHead(200);
        res.end(
          scenario === "bad_sha" ? Buffer.concat([cur.engineZip, Buffer.from("X")]) : cur.engineZip,
        );
        return;
      }
      if (reqUrl.endsWith(`/${POB2_ZH_PACK_BUNDLE_NAME}`)) {
        if (scenario === "zh_404") {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        res.writeHead(200);
        res.end(cur.zhZip);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const realFetcher = createHttpFetcher({ env: {} });
    const zeroGithubFetcher: HttpFetcher = (url, init) => {
      if (FORBIDDEN_GITHUB_HOST_RE.test(url)) {
        throw new Error(`FORBIDDEN GITHUB FALLBACK: ${url}`);
      }
      return realFetcher(url, init);
    };

    const runCase = async (name: Scenario, checkErr: (err: unknown) => boolean) => {
      scenario = name;
      const rt = path.join(tmpRoot, `rt-${name}`);
      await assert.rejects(
        () =>
          bootstrapEngine({
            runtimeDir: rt,
            source: "gitcode",
            gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
            gitcodeDownloadBase: `${server.url}/releases/download`,
            fetcher: zeroGithubFetcher,
            publicKeys: [kp.pubB64],
            platform: "win32",
            env: {},
          }),
        checkErr,
      );
      const engDir = path.join(rt, "engine");
      assert.equal(
        fs.existsSync(path.join(engDir, "PoE2", "Launch.lua")),
        false,
        `${name}: must not leave partial installation in engineDir`,
      );
      assert.equal(
        fs.existsSync(path.join(rt, "escape.lua")),
        false,
        `${name}: Zip-Slip must never write outside staging`,
      );
    };

    try {
      await runCase("bad_sig", (err) => isSignatureVerificationError(err));
      await runCase(
        "bad_sha",
        (err) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.message.includes("SHA256 mismatch"),
      );
      await runCase(
        "missing_entry",
        (err) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.message.includes(POB2_ZH_PACK_BUNDLE_NAME),
      );
      await runCase(
        "zh_404",
        (err) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.message.includes("HTTP 404"),
      );
      await runCase(
        "zip_slip",
        (err) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.message.includes("Zip Slip"),
      );
      await runCase(
        "zip_symlink",
        (err) =>
          err instanceof UpdateAppError &&
          err.code === "POE2-UPDATE-ERROR" &&
          err.message.includes("symlink"),
      );
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("propagates programming errors and invalid POB2_RELEASE_TAG in update checks, and distinguishes GitCode network hint", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gitcode-err-"));
    try {
      const rt = path.join(tmpRoot, "rt");
      const eng = path.join(rt, "engine");
      fs.mkdirSync(path.join(eng, "PoE2"), { recursive: true });
      fs.mkdirSync(path.join(eng, "Data", "bridge"), { recursive: true });
      fs.writeFileSync(path.join(eng, "PoE2", "Launch.lua"), "-- ok\n", "utf8");
      fs.writeFileSync(path.join(eng, "PoE2", "lua51.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(eng, "PoE2", "zlib1.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(eng, "Data", "bridge", "bridge.lua"), "-- ok\n", "utf8");

      await assert.rejects(
        () =>
          checkAndApplyUpdates({
            engineDir: eng,
            runtimeDir: rt,
            source: "gitcode",
            env: { POB2_RELEASE_TAG: "not-a-valid-tag!!" },
            platform: "win32",
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );

      await assert.rejects(
        () =>
          checkAndApplyUpdates({
            engineDir: eng,
            runtimeDir: rt,
            source: "gitcode",
            fetcher: async () => {
              throw new ReferenceError("boom-ref-gitcode");
            },
            platform: "win32",
            env: {},
          }),
        (err: unknown) => err instanceof ReferenceError && err.message === "boom-ref-gitcode",
      );

      await assert.rejects(
        () =>
          checkAndApplyUpdates({
            engineDir: eng,
            runtimeDir: rt,
            source: "gitcode",
            fetcher: async () => {
              throw new TypeError("Cannot read properties of undefined (reading 'foo')");
            },
            platform: "win32",
            env: {},
          }),
        (err: unknown) => err instanceof TypeError && err.message.includes("reading 'foo'"),
      );

      await assert.rejects(
        () =>
          checkAndApplyUpdates({
            engineDir: eng,
            runtimeDir: rt,
            source: "github",
            fetcher: async () => {
              throw new ReferenceError("boom-ref-github");
            },
            platform: "win32",
            env: {},
          }),
        (err: unknown) => err instanceof ReferenceError && err.message === "boom-ref-github",
      );

      const degraded = await checkAndApplyUpdates({
        engineDir: eng,
        runtimeDir: rt,
        source: "gitcode",
        fetcher: async () => ({
          status: 503,
          url: "https://raw.gitcode.com/x",
          headers: {},
          body: Buffer.alloc(0),
        }),
        maxAttempts: 1,
        sleep: async () => {},
        platform: "win32",
        env: {},
      });
      assert.equal(degraded.state, STATE_DEGRADED_NETWORK);
      assert.equal(degraded.source, "gitcode");
      assert.ok(degraded.userHint?.includes("GitCode update check failed for PoB2"));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("parses GNU binary-mode SHA256SUMS lines into a null-prototype map and rejects malformed or duplicate entries", () => {
    const d1 = "a".repeat(64);
    const d2 = "b".repeat(64);
    const parsed = parseSha256Sums(
      `# comment\n\n${d1}  pob2-engine.zip\n${d2} *pob2-zh-pack.zip\n`,
    );
    assert.equal(Object.getPrototypeOf(parsed), null);
    assert.equal(parsed["pob2-engine.zip"], d1);
    assert.equal(parsed["pob2-zh-pack.zip"], d2);
    assert.equal(Object.hasOwn(parsed, "toString"), false);
    assert.equal(Object.hasOwn(parsed, "constructor"), false);

    assert.throws(
      () => parseSha256Sums(`${d1}  pob2-engine.zip\n${d2}  pob2-engine.zip\n`),
      (err: unknown) => isSignatureVerificationError(err),
    );
    assert.throws(
      () => parseSha256Sums(`${d1}  pob2-engine.zip\nnot-a-valid-checksum-line\n`),
      (err: unknown) => isSignatureVerificationError(err),
    );
  });

  async function verifyGitCodeCheckOnlyIsReadOnly(params: {
    readonly common: {
      readonly source: "gitcode";
      readonly gitcodeChannelUrl: string;
      readonly gitcodeDownloadBase: string;
      readonly fetcher: HttpFetcher;
      readonly publicKeys: readonly string[];
      readonly platform: "win32";
      readonly env: Readonly<NodeJS.ProcessEnv>;
      readonly maxAttempts: number;
      readonly sleep: () => Promise<void>;
    };
    readonly rt: string;
    readonly rtNoState: string;
    readonly engineDir: string;
    readonly setFailChannel: (fail: boolean) => void;
  }): Promise<void> {
    const { common, rt, rtNoState, engineDir, setFailChannel } = params;
    const stateFile = path.join(rt, "update_state.json");
    const legacyRawBefore = fs.readFileSync(stateFile);
    const legacyCheckSnap = await checkAndApplyUpdates({
      ...common,
      runtimeDir: rt,
      engineDir,
      checkOnly: true,
    });
    assert.equal(legacyCheckSnap.state, STATE_UP_TO_DATE);
    assert.equal(legacyCheckSnap.updateAvailable, false);
    assert.equal(legacyCheckSnap.engineBundleSha256, undefined);
    assert.equal(legacyCheckSnap.zhPackBundleSha256, undefined);
    assert.deepEqual(
      fs.readFileSync(stateFile),
      legacyRawBefore,
      "checkOnly must keep update_state.json byte-identical and never backfill remote SHA-256",
    );

    const noStateFile = path.join(rtNoState, "update_state.json");
    const noStateCheck = await checkAndApplyUpdates({
      ...common,
      runtimeDir: rtNoState,
      engineDir,
      checkOnly: true,
    });
    assert.equal(noStateCheck.state, STATE_UPDATE_AVAILABLE);
    assert.equal(noStateCheck.updateAvailable, true);
    assert.equal(noStateCheck.remotePobVersion, null);
    assert.equal(fs.existsSync(noStateFile), false, "checkOnly must not create update_state.json");
    setFailChannel(true);
    const noStateErrCheck = await checkAndApplyUpdates({
      ...common,
      runtimeDir: rtNoState,
      engineDir,
      checkOnly: true,
    });
    setFailChannel(false);
    assert.equal(noStateErrCheck.state, STATE_DEGRADED_NETWORK);
    assert.equal(
      fs.existsSync(noStateFile),
      false,
      "checkOnly network error must not create update_state.json",
    );
  }

  it("detects same-tag bundle SHA-256 re-uploads, backfills legacy snapshots, and preserves metadata on rollback/degraded network", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gitcode-sametag-"));
    const kp = makeEd25519Keypair();
    let activeFixture = makeSignedReleaseFixture("0.24.0", "1.9.0", kp);
    const reuploadFixture = makeSignedReleaseFixture("0.24.0-hotfix", "1.9.0", kp);
    const v2Fixture = makeSignedReleaseFixture("0.25.0", "2.0.0", kp);
    let activeVersion = "0.2.0";
    let failChannel = false;
    let bundleDownloadCount = 0;

    const server = await startLocalServer((req, res) => {
      const reqUrl = req.url ?? "/";
      if (/^\/raw\/main\/bucket\/pob2\.json\?t=\d+$/.test(reqUrl)) {
        if (failChannel) {
          res.writeHead(503);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ version: activeVersion }));
        return;
      }
      const cur = reqUrl.includes("/poe2-v0.2.1/") ? v2Fixture : activeFixture;
      if (reqUrl.endsWith(`/${SUMS_NAME}`)) {
        res.writeHead(200);
        res.end(cur.sumsText);
        return;
      }
      if (reqUrl.endsWith(`/${SIG_NAME}`)) {
        res.writeHead(200);
        res.end(cur.sigText);
        return;
      }
      if (reqUrl.endsWith(`/${POB2_ENGINE_BUNDLE_NAME}`)) {
        bundleDownloadCount += 1;
        res.writeHead(200);
        res.end(cur.engineZip);
        return;
      }
      if (reqUrl.endsWith(`/${POB2_ZH_PACK_BUNDLE_NAME}`)) {
        bundleDownloadCount += 1;
        res.writeHead(200);
        res.end(cur.zhZip);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const fetcher = createHttpFetcher({ env: {} });
    const common = {
      source: "gitcode" as const,
      gitcodeChannelUrl: `${server.url}/raw/main/bucket/pob2.json`,
      gitcodeDownloadBase: `${server.url}/releases/download`,
      fetcher,
      publicKeys: [kp.pubB64],
      platform: "win32" as const,
      maxAttempts: 1,
      sleep: async () => {},
      env: {},
    };

    try {
      // 1. Fresh bootstrap gate failure must NOT write candidate tag into releaseTag.
      const rtFailFresh = path.join(tmpRoot, "rt-fail-fresh");
      await assert.rejects(
        () =>
          bootstrapEngine({
            ...common,
            runtimeDir: rtFailFresh,
            probeFn: () => ({ ok: false, error: "fresh gate fail" }),
          }),
        (err: unknown) => err instanceof EngineGateError,
      );
      const freshFailState = loadUpdateState(rtFailFresh, {});
      assert.equal(freshFailState.state, STATE_DEGRADED_ROLLBACK);
      assert.equal(freshFailState.releaseTag, null);
      assert.equal(freshFailState.remoteReleaseTag, "poe2-v0.2.0");

      // 2. Successful bootstrap records bundle SHA-256 digests and verification booleans.
      const rt = path.join(tmpRoot, "rt-main");
      const snap1 = await bootstrapEngine({ ...common, runtimeDir: rt });
      assert.equal(snap1.state, STATE_UPDATED);
      assert.equal(snap1.releaseTag, "poe2-v0.2.0");
      assert.equal(snap1.engineBundleSha256, sha256Hex(activeFixture.engineZip));
      assert.equal(snap1.zhPackBundleSha256, sha256Hex(activeFixture.zhZip));
      assert.equal(snap1.signatureVerified, true);
      assert.equal(snap1.manifestSignatureVerified, true);
      assert.equal(snap1.pobToolsSignatureVerified, true);

      // 3. Legacy snapshot without recorded bundle SHA-256: checkOnly MUST stay strictly read-only
      // (zero writes and zero remote SHA backfill to update_state.json), while normal update backfills hashes.
      const legacyState = loadUpdateState(rt, {});
      delete legacyState.engineBundleSha256;
      delete legacyState.zhPackBundleSha256;
      saveUpdateState(legacyState, rt, {});
      const stateFile = path.join(rt, "update_state.json");
      bundleDownloadCount = 0;
      await verifyGitCodeCheckOnlyIsReadOnly({
        common,
        rt,
        rtNoState: path.join(tmpRoot, "rt-no-state"),
        engineDir: snap1.engineDir,
        setFailChannel: (fail) => {
          failChannel = fail;
        },
      });

      const backfillSnap = await checkAndApplyUpdates({
        ...common,
        runtimeDir: rt,
        engineDir: snap1.engineDir,
      });
      assert.equal(backfillSnap.state, STATE_UP_TO_DATE);
      assert.equal(backfillSnap.updateAvailable, false);
      assert.equal(
        bundleDownloadCount,
        0,
        "legacy backfill must not re-download unchanged bundles",
      );
      assert.equal(backfillSnap.engineBundleSha256, sha256Hex(activeFixture.engineZip));
      assert.equal(backfillSnap.zhPackBundleSha256, sha256Hex(activeFixture.zhZip));

      // 4. Same-tag re-upload changes bundle SHA-256 under poe2-v0.2.0 -> checkOnly detects without writing state, apply updates!
      activeFixture = reuploadFixture;
      const stateRawBeforeChangedCheck = fs.readFileSync(stateFile);
      const checkChanged = await checkAndApplyUpdates({
        ...common,
        runtimeDir: rt,
        engineDir: snap1.engineDir,
        checkOnly: true,
      });
      assert.equal(checkChanged.state, STATE_UPDATE_AVAILABLE);
      assert.equal(checkChanged.updateAvailable, true);
      assert.equal(checkChanged.remotePobVersion, null);
      assert.equal(checkChanged.releaseTag, "poe2-v0.2.0");
      assert.equal(
        checkChanged.engineBundleSha256,
        backfillSnap.engineBundleSha256,
        "checkOnly must not overwrite installed bundle SHA-256",
      );
      assert.deepEqual(
        fs.readFileSync(stateFile),
        stateRawBeforeChangedCheck,
        "checkOnly must leave update_state.json byte-identical when updateAvailable=true",
      );

      const appliedSameTag = await checkAndApplyUpdates({
        ...common,
        runtimeDir: rt,
        engineDir: snap1.engineDir,
      });
      assert.equal(appliedSameTag.state, STATE_UPDATED);
      assert.equal(appliedSameTag.releaseTag, "poe2-v0.2.0");
      assert.equal(appliedSameTag.localPobVersion, "0.24.0-hotfix");
      assert.equal(appliedSameTag.engineBundleSha256, sha256Hex(reuploadFixture.engineZip));
      assert.equal(
        fs.readFileSync(path.join(snap1.engineDir, "PoE2", "Launch.lua"), "utf8"),
        "-- launch 0.24.0-hotfix\n",
      );

      // 5. Network failure (STATE_DEGRADED_NETWORK) preserves prevTag & installed metadata/hashes.
      failChannel = true;
      const degradedSnap = await checkAndApplyUpdates({
        ...common,
        runtimeDir: rt,
        engineDir: snap1.engineDir,
      });
      assert.equal(degradedSnap.state, STATE_DEGRADED_NETWORK);
      assert.equal(degradedSnap.releaseTag, "poe2-v0.2.0");
      assert.equal(degradedSnap.pobToolsVersion, "1.9.0");
      assert.equal(degradedSnap.dataVersion, "data-1.9.0");
      assert.equal(degradedSnap.engineBundleSha256, sha256Hex(reuploadFixture.engineZip));
      assert.equal(degradedSnap.zhPackBundleSha256, sha256Hex(reuploadFixture.zhZip));

      // 6. Upgrade gate failure rollback preserves prevTag & hashes (never writes failed poe2-v0.2.1 into releaseTag).
      failChannel = false;
      activeVersion = "0.2.1";
      const rollbackSnap = await checkAndApplyUpdates({
        ...common,
        runtimeDir: rt,
        engineDir: snap1.engineDir,
        probeFn: () => ({ ok: false, error: "v2 probe failed" }),
      });
      assert.equal(rollbackSnap.state, STATE_DEGRADED_ROLLBACK);
      assert.equal(rollbackSnap.releaseTag, "poe2-v0.2.0");
      assert.equal(rollbackSnap.remoteReleaseTag, "poe2-v0.2.1");
      assert.equal(rollbackSnap.engineBundleSha256, sha256Hex(reuploadFixture.engineZip));
      assert.equal(rollbackSnap.rolledBack, true);
    } finally {
      await server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
