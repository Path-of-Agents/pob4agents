// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { UpdateAppError } from "@pob4agents/platform";
import {
  assetUrl,
  BACKUP_DIRNAME,
  bootstrapEngine,
  checkAndApplyUpdates,
  checkPosixRuntimeHealth,
  EngineBusyError,
  extractZipSafely,
  type HttpFetcher,
  LOCK_FILENAME,
  latestReleaseTag,
  POB2_CHANNEL_JSON_URL,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_GITCODE_DOWNLOAD_BASE,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  POSIX_RUNTIME_STAMP,
  RELEASE_PLATFORMS,
  recoverIdleEngine,
  resolveBundledPosixRuntimeDir,
  rewriteGithubUrl,
  runtimeAssetName,
  runtimePin,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
  seaArchiveAliasName,
  seaArchiveName,
  verifyPobSha1,
  withEngineUpdateLock,
} from "@pob4agents/updater";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

function sha1(content: string): string {
  return crypto.createHash("sha1").update(Buffer.from(content, "utf8")).digest("hex");
}

function makeManifestXml(version: string, files: Record<string, string>): string {
  const fileTags = Object.entries(files)
    .map(([name, body]) => `<File name="${name}" part="program" sha1="${sha1(body)}"/>`)
    .join("\n  ");
  return `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="${version}" branch="master" platform="win32"/>
  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>
  ${fileTags}
</PoBVersion>`;
}

describe("@pob4agents/updater Releases, Mirrors, Bootstrap, Incremental SHA-1 & Lock", () => {
  it("supports bucket/pob2.json discovery, GitCode source, and mirror without double-rewriting GitCode", async () => {
    const env: NodeJS.ProcessEnv = {
      POB2_SOURCE: "gitcode",
      POB2_GITHUB_MIRROR: "https://gh-proxy.example///",
    };
    const seen: string[] = [];
    const fetcher: HttpFetcher = async (url) => {
      seen.push(url);
      assert.equal(url.startsWith("https://gh-proxy.example/"), false);
      if (url.startsWith(`${POB2_GITCODE_CHANNEL_JSON_URL}?t=`)) {
        return {
          status: 200,
          url,
          headers: {},
          body: Buffer.from(JSON.stringify({ version: "0.3.0" }), "utf8"),
        };
      }
      return { status: 404, url, headers: {}, body: new Uint8Array() };
    };

    const tag = await latestReleaseTag({ fetcher, env });
    assert.equal(tag, "poe2-v0.3.0");
    assert.equal(
      assetUrl("poe2-v0.3.0", "app.zip", { env }),
      `${POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.3.0/app.zip`,
    );
    assert.equal(seen.length, 1);
    const parsedGcUrl = new URL(seen[0] ?? "");
    assert.equal(`${parsedGcUrl.origin}${parsedGcUrl.pathname}`, POB2_GITCODE_CHANNEL_JSON_URL);
    assert.match(parsedGcUrl.searchParams.get("t") ?? "", /^\d+$/);

    // GitHub URLs are rewritten by POB2_GITHUB_MIRROR
    assert.equal(
      rewriteGithubUrl(POB2_CHANNEL_JSON_URL, undefined, env),
      `https://gh-proxy.example/${POB2_CHANNEL_JSON_URL}`,
    );

    // 5-platform pure-SEA archive naming contract matches release-poe2.yml & installers
    assert.deepEqual(
      RELEASE_PLATFORMS.map((p) => seaArchiveName("poe2-v0.2.0", p)),
      [
        "pob4agents2-0.2.0-windows-x64.zip",
        "pob4agents2-0.2.0-macos-arm64.tar.gz",
        "pob4agents2-0.2.0-macos-x64.tar.gz",
        "pob4agents2-0.2.0-linux-x64.tar.gz",
        "pob4agents2-0.2.0-linux-arm64.tar.gz",
      ],
    );
    assert.equal(seaArchiveAliasName("windows-x64"), "pob4agents2-windows-x64.zip");
    assert.equal(seaArchiveAliasName("linux-arm64"), "pob4agents2-linux-arm64.tar.gz");
    assert.equal(
      runtimeAssetName("poe2-v0.2.0", "macos-arm64"),
      "pob4agents2-runtime-0.2.0-macos-arm64.tar.gz",
    );
  });

  it("supports --from-dir offline/airgapped install (excluding pob-zh.exe) and incremental SHA-1 updates + rollback", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-updater-flow-"));
    try {
      // 1. Seed dir with slim files + unwanted pob-zh.exe
      const seedDir = path.join(tmpRoot, "seed");
      fs.mkdirSync(path.join(seedDir, "PoE2"), { recursive: true });
      fs.mkdirSync(path.join(seedDir, "Data", "bridge"), { recursive: true });
      fs.writeFileSync(path.join(seedDir, "PoE2", "Launch.lua"), "-- v1 launch\n", "utf8");
      fs.writeFileSync(path.join(seedDir, "PoE2", "lua51.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(seedDir, "PoE2", "zlib1.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(seedDir, "PoE2", "pob-zh.exe"), "SHOULD_NOT_COPY", "utf8");
      fs.writeFileSync(path.join(seedDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

      const rtDir = path.join(tmpRoot, "rt");
      const engDir = path.join(rtDir, "engine");
      const offlineSnap = await bootstrapEngine({
        targetDir: engDir,
        runtimeDir: rtDir,
        fromDir: seedDir,
        platform: "win32",
        env: {},
        probeFn: async () => ({ ok: true, pobVersion: "0.23.1" }),
      });
      assert.equal(offlineSnap.state, STATE_UPDATED);
      assert.equal(offlineSnap.source, "offline-seed");
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Launch.lua")), true);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "pob-zh.exe")), false);

      // Verify SHA-1 LF/CRLF tolerance
      const lfBytes = Buffer.from("line1\nline2\n", "utf8");
      const crlfSha1 = sha1("line1\r\nline2\r\n");
      assert.equal(verifyPobSha1(lfBytes, crlfSha1), true);

      // 2. Online incremental SHA-1 update: updates Launch.lua to v2, verifies ETag & probe
      const v2Launch = "-- v2 launch\n";
      const v2Xml = makeManifestXml("0.23.2", { "Launch.lua": v2Launch });
      const fetchedUrls: string[] = [];
      const incFetcher: HttpFetcher = async (url, init) => {
        fetchedUrls.push(url);
        if (url === POB2_MANIFEST_URL) {
          if (init?.headers?.["If-None-Match"] === '"etag-v2"') {
            return { status: 304, url, headers: { etag: '"etag-v2"' }, body: new Uint8Array() };
          }
          return {
            status: 200,
            url,
            headers: { etag: '"etag-v2"' },
            body: Buffer.from(v2Xml, "utf8"),
          };
        }
        if (url.endsWith("/src/Launch.lua")) {
          return { status: 200, url, headers: {}, body: Buffer.from(v2Launch, "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const updSnap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        fetcher: incFetcher,
        platform: "win32",
        env: {},
        probeFn: async () => ({ ok: true, pobVersion: "0.23.2" }),
      });
      assert.equal(updSnap.state, STATE_UPDATED);
      assert.equal(updSnap.localPobVersion, "0.23.2");
      assert.equal(fs.readFileSync(path.join(engDir, "PoE2", "Launch.lua"), "utf8"), v2Launch);

      // Second check sends If-None-Match and receives 304 up_to_date
      const noChangeSnap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        fetcher: incFetcher,
        platform: "win32",
        env: {},
      });
      assert.equal(noChangeSnap.state, STATE_UP_TO_DATE);
      assert.equal(noChangeSnap.updateAvailable, false);

      // 3. Gate failure rolls back cleanly to v2Launch!
      const v3Launch = "-- broken v3\n";
      const v3Xml = makeManifestXml("0.23.3", { "Launch.lua": v3Launch });
      const badFetcher: HttpFetcher = async (url) => {
        if (url === POB2_MANIFEST_URL) {
          return { status: 200, url, headers: {}, body: Buffer.from(v3Xml, "utf8") };
        }
        if (url.endsWith("/src/Launch.lua")) {
          return { status: 200, url, headers: {}, body: Buffer.from(v3Launch, "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };
      const rbSnap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        fetcher: badFetcher,
        force: true,
        platform: "win32",
        env: {},
        probeFn: async () => ({ ok: false, error: "gate_result failed" }),
      });
      assert.equal(rbSnap.state, STATE_DEGRADED_ROLLBACK);
      assert.equal(rbSnap.rolledBack, true);
      assert.equal(fs.readFileSync(path.join(engDir, "PoE2", "Launch.lua"), "utf8"), v2Launch);

      // 4. A DNS error naming a host built from a pasted mirror is not repeated (#TG-TS1).
      const host = `canary${"x".repeat(5_000)}`;
      const dnsSnap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        fetcher: async () => {
          throw new Error(`getaddrinfo ENOTFOUND ${host}`);
        },
        force: true,
        platform: "win32",
        env: {},
      });
      assert.doesNotMatch(JSON.stringify(dnsSnap), /canary/);
      assert.match(dnsSnap.networkError ?? "", /ENOTFOUND <5006-char argument>/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("enforces cross-process lock, reclaims stale lockfiles, recovers interrupted .bak swaps, and checks POSIX runtime health", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lock-posix-"));
    try {
      const engDir = path.join(tmpRoot, "engine");
      fs.mkdirSync(engDir, { recursive: true });

      // Active lock held by current PID blocks another lock acquisition
      const lockPath = path.join(engDir, LOCK_FILENAME);
      fs.writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, ts: Date.now() / 1000, token: "other-holder" }),
        "utf8",
      );
      await assert.rejects(() => withEngineUpdateLock(engDir, async () => "nope"), EngineBusyError);

      // Stale lockfile (expired timestamp & dead PID) is reclaimed automatically
      fs.writeFileSync(
        lockPath,
        JSON.stringify({ pid: 99999999, ts: 1, token: "dead-holder" }),
        "utf8",
      );
      const ran = await withEngineUpdateLock(engDir, async () => "acquired", { staleSec: 10 });
      assert.equal(ran, "acquired");
      assert.equal(fs.existsSync(lockPath), false);

      // Interrupted .bak swap recovery
      const bakFile = path.join(engDir, BACKUP_DIRNAME, "PoE2", "Launch.lua");
      fs.mkdirSync(path.dirname(bakFile), { recursive: true });
      fs.writeFileSync(bakFile, "-- original\n", "utf8");
      const restored = recoverIdleEngine(engDir);
      assert.equal(restored, 1);
      assert.equal(
        fs.readFileSync(path.join(engDir, "PoE2", "Launch.lua"), "utf8"),
        "-- original\n",
      );

      // POSIX runtime pin + health check
      const binDir = path.join(engDir, "bin");
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(path.join(binDir, "luajit"), "ELF", "utf8");
      fs.writeFileSync(path.join(binDir, "lua-utf8.so"), "SO", "utf8");
      fs.writeFileSync(path.join(engDir, POSIX_RUNTIME_STAMP), `${runtimePin()}\n`, "utf8");
      const health = checkPosixRuntimeHealth(engDir, { platform: "linux", env: {} });
      assert.equal(health.ok, true);
      assert.equal(health.current, true);
      assert.match(health.pin, /2460b3ff93a1c955de3d62cfc825de7d68dc272e/);

      // Bundled POSIX SEA runtime fallback (<execDir>/runtime/bin/{luajit,lua-utf8.so,runtime.stamp})
      const seaBin = path.join(tmpRoot, "sea-bundle", "pob2");
      const bundledRtBin = path.join(tmpRoot, "sea-bundle", "runtime", "bin");
      fs.mkdirSync(bundledRtBin, { recursive: true });
      fs.writeFileSync(path.join(bundledRtBin, "luajit"), "ELF", "utf8");
      fs.writeFileSync(path.join(bundledRtBin, "lua-utf8.so"), "SO", "utf8");
      fs.writeFileSync(path.join(bundledRtBin, "runtime.stamp"), `${runtimePin()}\n`, "utf8");
      const emptyEng = path.join(tmpRoot, "empty-engine");
      fs.mkdirSync(emptyEng, { recursive: true });
      assert.equal(
        resolveBundledPosixRuntimeDir(seaBin),
        path.join(tmpRoot, "sea-bundle", "runtime"),
      );
      const bundledHealth = checkPosixRuntimeHealth(emptyEng, {
        platform: "linux",
        env: {},
        execPath: seaBin,
      });
      assert.equal(bundledHealth.ok, true);
      assert.equal(bundledHealth.current, true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("extracts PobTools-zh zips safely (deflate/store + Zip-Slip guard) and stages Data/bridge/bridge.lua in online bootstrapEngine", async () => {
    const buildZip = (
      files: ReadonlyArray<{ name: string; content: string; deflate?: boolean }>,
    ) => {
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
    };

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pobtools-zip-"));
    try {
      // Zip-Slip path must be rejected immediately.
      const evilZip = buildZip([{ name: "../escape.lua", content: "evil" }]);
      assert.throws(() => extractZipSafely(evilZip, path.join(tmpRoot, "evil")), UpdateAppError);

      // Valid PobTools-zh update zip with single wrapper folder + deflate bridge.lua + PoE2 skip
      const appZip = buildZip([
        {
          name: "PobTools-v1.8.15/Data/bridge/bridge.lua",
          content: "-- bridge v1.8.15\n",
          deflate: true,
        },
        { name: "PobTools-v1.8.15/PoE2/should_skip.lua", content: "skip", deflate: false },
      ]);
      const appSha = crypto.createHash("sha256").update(appZip).digest("hex");

      const launchBody = "-- launch 0.23.1\n";
      const dllBody = "MZ";
      const manifestXml = `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="0.23.1" branch="master" platform="win32"/>
  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>
  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/win32/"/>
  <File name="Launch.lua" part="program" sha1="${sha1(launchBody)}"/>
  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>
  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>
</PoBVersion>`;

      const toolsJson = JSON.stringify({
        tag: "v1.8.15",
        line: "app",
        version: "1.8.15",
        assets: [{ name: "PobTools-update-v1.8.15.zip", sha256: appSha }],
      });
      const ptKp = makePobToolsTestKeypair();
      const onlineFetcher: HttpFetcher = async (url) => {
        if (url === POB2_MANIFEST_URL) {
          return {
            status: 200,
            url,
            headers: { etag: '"e1"' },
            body: Buffer.from(manifestXml, "utf8"),
          };
        }
        if (url === POBTOOLS_LATEST_URL) {
          return {
            status: 302,
            url,
            headers: {
              location: "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.8.15",
            },
            body: new Uint8Array(),
          };
        }
        if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.8.15/PobTools-manifest-v1.8.15.json`) {
          return { status: 200, url, headers: {}, body: Buffer.from(toolsJson, "utf8") };
        }
        if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.8.15/PobTools-manifest-v1.8.15.json.sig`) {
          return { status: 200, url, headers: {}, body: Buffer.from(ptKp.sign(toolsJson), "utf8") };
        }
        if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.8.15/PobTools-update-v1.8.15.zip`) {
          return { status: 200, url, headers: {}, body: appZip };
        }
        if (url.endsWith("/src/Launch.lua")) {
          return { status: 200, url, headers: {}, body: Buffer.from(launchBody, "utf8") };
        }
        if (url.endsWith("/runtime/win32/lua51.dll") || url.endsWith("/runtime/win32/zlib1.dll")) {
          return { status: 200, url, headers: {}, body: Buffer.from(dllBody, "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const rtDir = path.join(tmpRoot, "rt");
      const snap = await bootstrapEngine({
        runtimeDir: rtDir,
        fetcher: onlineFetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [ptKp.publicKeyHex],
      });
      assert.equal(snap.state, STATE_UPDATED);
      assert.equal(snap.pobToolsVersion, "1.8.15");
      assert.equal(snap.pobToolsTag, "v1.8.15");
      assert.equal(isValidEngineDir(snap.engineDir, { platform: "win32", env: {} }), true);
      assert.equal(fs.existsSync(path.join(snap.engineDir, "Data", "bridge", "bridge.lua")), true);
      assert.equal(fs.existsSync(path.join(snap.engineDir, "PoE2", "should_skip.lua")), false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
