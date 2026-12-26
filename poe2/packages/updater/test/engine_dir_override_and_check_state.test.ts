// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { APP_DIR_NAME, AppError } from "@pob4agents/core";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import {
  bootstrapEngine,
  checkAndApplyUpdates,
  detectLocalVersions,
  type HttpFetcher,
  POB2_CHANNEL_JSON_URL,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_MANIFEST_URL,
  POBTOOLS_LATEST_URL,
  SIG_NAME,
  STATE_BOOTSTRAP_MISSING,
  STATE_UP_TO_DATE,
  STATE_UPDATE_AVAILABLE,
  STATE_UPDATED,
  SUMS_NAME,
} from "@pob4agents/updater";
import {
  POB2_ENGINE_BUNDLE_NAME,
  POB2_ZH_PACK_BUNDLE_NAME,
  POBTOOLS_META_FILENAME,
} from "../src/constants.js";
import { loadUpdateState, saveUpdateState } from "../src/engine/state.js";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

function sha1Hex(text: string): string {
  return crypto.createHash("sha1").update(text, "utf8").digest("hex");
}

function sha256Hex(buf: Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function buildTestZip(
  files: ReadonlyArray<{ readonly name: string; readonly content: string }>,
): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const raw = Buffer.from(f.content, "utf8");
    const comp = zlib.deflateRawSync(raw);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localChunks.push(lfh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdChunks.push(cd, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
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

function makeSignedReleaseFixture(pobVersion: string) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pubDer = publicKey.export({ type: "spki", format: "der" });
  const pubB64 = pubDer.subarray(pubDer.length - 32).toString("base64");
  const launch = `-- launch ${pobVersion}\n`;
  const manifestXml =
    `<?xml version="1.0" encoding="UTF-8"?><PoBVersion>` +
    `<Version number="${pobVersion}" branch="master"/>` +
    `<Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/master/{file}"/>` +
    `<File name="Launch.lua" part="runtime" sha1="${sha1Hex(launch)}"/>` +
    `<File name="lua51.dll" part="runtime" sha1="${sha1Hex("MZ")}"/>` +
    `<File name="zlib1.dll" part="runtime" sha1="${sha1Hex("MZ")}"/>` +
    `</PoBVersion>`;
  const engineZip = buildTestZip([
    { name: "PoE2/manifest.xml", content: manifestXml },
    { name: "PoE2/Launch.lua", content: launch },
    { name: "PoE2/lua51.dll", content: "MZ" },
    { name: "PoE2/zlib1.dll", content: "MZ" },
  ]);
  const zhZip = buildTestZip([
    { name: "Data/bridge/bridge.lua", content: "-- bridge\n" },
    { name: "Data/translations_version.json", content: JSON.stringify({ dataVersion: "data-30" }) },
    {
      name: POBTOOLS_META_FILENAME,
      content: JSON.stringify({
        pobToolsVersion: "1.8.17",
        pobToolsTag: "v1.8.17",
        dataVersion: "data-30",
      }),
    },
  ]);
  const sumsText =
    `${sha256Hex(engineZip)}  ${POB2_ENGINE_BUNDLE_NAME}\n` +
    `${sha256Hex(zhZip)}  ${POB2_ZH_PACK_BUNDLE_NAME}\n`;
  const sigText = `${crypto.sign(null, Buffer.from(sumsText, "utf8"), privateKey).toString("base64")}\n`;
  return { pubB64, engineZip, zhZip, sumsText, sigText };
}

function writeMinimalWin32Engine(dir: string, pobVersion: string): void {
  fs.mkdirSync(path.join(dir, "PoE2"), { recursive: true });
  fs.mkdirSync(path.join(dir, "Data", "bridge"), { recursive: true });
  const launch = `-- launch ${pobVersion}\n`;
  const manifest =
    `<?xml version="1.0" encoding="UTF-8"?><PoBVersion>` +
    `<Version number="${pobVersion}" branch="master"/>` +
    `<Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/master/{file}"/>` +
    `<File name="Launch.lua" part="runtime" sha1="${sha1Hex(launch)}"/>` +
    `<File name="lua51.dll" part="runtime" sha1="${sha1Hex("MZ")}"/>` +
    `<File name="zlib1.dll" part="runtime" sha1="${sha1Hex("MZ")}"/>` +
    `</PoBVersion>`;
  fs.writeFileSync(path.join(dir, "PoE2", "manifest.xml"), manifest, "utf8");
  fs.writeFileSync(path.join(dir, "PoE2", "Launch.lua"), launch, "utf8");
  fs.writeFileSync(path.join(dir, "PoE2", "lua51.dll"), "MZ", "utf8");
  fs.writeFileSync(path.join(dir, "PoE2", "zlib1.dll"), "MZ", "utf8");
  fs.writeFileSync(path.join(dir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
}

function makeBundleFetcher(params: {
  readonly channelUrl: string;
  readonly getVersion: () => string;
  readonly fixture: ReturnType<typeof makeSignedReleaseFixture>;
}): HttpFetcher {
  return async (url) => {
    const cleanUrl = url.split("?")[0] ?? url;
    if (cleanUrl === params.channelUrl) {
      return {
        status: 200,
        url,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ version: params.getVersion() }), "utf8"),
      };
    }
    if (cleanUrl.endsWith(`/${SUMS_NAME}`)) {
      return { status: 200, url, headers: {}, body: Buffer.from(params.fixture.sumsText, "utf8") };
    }
    if (cleanUrl.endsWith(`/${SIG_NAME}`)) {
      return { status: 200, url, headers: {}, body: Buffer.from(params.fixture.sigText, "utf8") };
    }
    if (cleanUrl.endsWith(`/${POB2_ENGINE_BUNDLE_NAME}`)) {
      return { status: 200, url, headers: {}, body: params.fixture.engineZip };
    }
    if (cleanUrl.endsWith(`/${POB2_ZH_PACK_BUNDLE_NAME}`)) {
      return { status: 200, url, headers: {}, body: params.fixture.zhZip };
    }
    return { status: 404, url, headers: {}, body: Buffer.alloc(0) };
  };
}

describe("bootstrap POB2_ENGINE_DIR resolution and update --check state invariants", () => {
  it("installs into POB2_ENGINE_DIR without polluting <runtimeDir>/engine and aligns with update --check", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-engine-dir-priority-"));
    try {
      const seedDir = path.join(tmp, "seed");
      writeMinimalWin32Engine(seedDir, "0.28.0");

      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(tmp, "custom-engine");
      const env = { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engDir };

      const bootSnap = await bootstrapEngine({
        runtimeDir: rtDir,
        fromDir: seedDir,
        platform: "win32",
        env,
      });
      assert.equal(bootSnap.state, STATE_UPDATED);
      assert.equal(bootSnap.engineDir, path.resolve(engDir));
      assert.equal(isValidEngineDir(engDir, { platform: "win32", env }), true);
      assert.equal(
        fs.existsSync(path.join(rtDir, "engine")),
        false,
        "bootstrap must not write into <runtimeDir>/engine when POB2_ENGINE_DIR is set",
      );

      // Subsequent update --check (offline and online) resolves the exact same POB2_ENGINE_DIR.
      const offlineCheck = await checkAndApplyUpdates({
        runtimeDir: rtDir,
        checkOnly: true,
        offline: true,
        platform: "win32",
        env,
      });
      assert.equal(offlineCheck.state, STATE_UP_TO_DATE);
      assert.equal(offlineCheck.engineDir, path.resolve(engDir));
      assert.equal(offlineCheck.localPobVersion, "0.28.0");

      const detected = detectLocalVersions(engDir, rtDir, { env });
      assert.equal(detected.localPobVersion, "0.28.0");

      // Blank/whitespace POB2_ENGINE_DIR falls back cleanly to <runtimeDir>/engine.
      const rtBlank = path.join(tmp, "rt-blank");
      const blankSnap = await bootstrapEngine({
        runtimeDir: rtBlank,
        fromDir: seedDir,
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtBlank, POB2_ENGINE_DIR: "   " },
      });
      assert.equal(blankSnap.engineDir, path.resolve(path.join(rtBlank, "engine")));

      // Explicit targetDir takes precedence over POB2_ENGINE_DIR.
      const explicitDir = path.join(tmp, "explicit-target");
      const explicitSnap = await bootstrapEngine({
        runtimeDir: rtDir,
        targetDir: explicitDir,
        fromDir: seedDir,
        platform: "win32",
        env,
      });
      assert.equal(explicitSnap.engineDir, path.resolve(explicitDir));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces state/updateAvailable invariants and never leaks CLI release tags into remotePobVersion across GitHub and GitCode bundles", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-check-invariants-"));
    try {
      const fixture = makeSignedReleaseFixture("0.27.0");
      for (const source of ["github", "gitcode"] as const) {
        const channelUrl =
          source === "gitcode" ? POB2_GITCODE_CHANNEL_JSON_URL : POB2_CHANNEL_JSON_URL;
        let remoteCliVersion = "0.2.24";
        const fetcher = makeBundleFetcher({
          channelUrl,
          getVersion: () => remoteCliVersion,
          fixture,
        });

        const rtDir = path.join(tmp, `rt-${source}`);
        const engDir = path.join(tmp, `eng-${source}`);
        writeMinimalWin32Engine(engDir, "0.27.0");
        const env = { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engDir };

        // 1. Unmanaged local v0.27.0 engine (no releaseTag in update_state.json) vs remote poe2-v0.2.24:
        //    MUST report state=update_available, updateAvailable=true, remoteReleaseTag="poe2-v0.2.24",
        //    and remotePobVersion=null (NOT "poe2-v0.2.24").
        const pendingUnmanaged = await checkAndApplyUpdates({
          runtimeDir: rtDir,
          source,
          useReleaseBundles: true,
          checkOnly: true,
          fetcher,
          publicKeys: [fixture.pubB64],
          platform: "win32",
          env,
        });
        assert.equal(pendingUnmanaged.state, STATE_UPDATE_AVAILABLE, source);
        assert.equal(pendingUnmanaged.updateAvailable, true, source);
        assert.equal(pendingUnmanaged.localPobVersion, "0.27.0", source);
        assert.equal(pendingUnmanaged.remoteReleaseTag, "poe2-v0.2.24", source);
        assert.equal(
          pendingUnmanaged.remotePobVersion,
          null,
          `${source}: remotePobVersion must be null when remote bundle is unchecked`,
        );

        // 2. Apply poe2-v0.2.24 -> then simulate a legacy poisoned remotePobVersion="poe2-v0.2.24"
        //    in update_state.json and verify same-tag check sanitizes it back to real "0.27.0".
        const applied = await checkAndApplyUpdates({
          runtimeDir: rtDir,
          source,
          useReleaseBundles: true,
          fetcher,
          publicKeys: [fixture.pubB64],
          platform: "win32",
          env,
        });
        assert.equal(applied.state, STATE_UPDATED, source);
        assert.equal(applied.localPobVersion, "0.27.0", source);
        assert.equal(applied.remotePobVersion, "0.27.0", source);

        const poisoned = loadUpdateState(rtDir, env);
        poisoned.remotePobVersion = "poe2-v0.2.24";
        saveUpdateState(poisoned, rtDir, env);

        const steadyCheck = await checkAndApplyUpdates({
          runtimeDir: rtDir,
          source,
          useReleaseBundles: true,
          checkOnly: true,
          fetcher,
          publicKeys: [fixture.pubB64],
          platform: "win32",
          env,
        });
        assert.equal(steadyCheck.state, STATE_UP_TO_DATE, source);
        assert.equal(steadyCheck.updateAvailable, false, source);
        assert.equal(steadyCheck.remoteReleaseTag, "poe2-v0.2.24", source);
        assert.equal(
          steadyCheck.remotePobVersion,
          "0.27.0",
          `${source}: steady check must sanitize poisoned CLI tag back to local PoB2 version`,
        );

        // 3. Advance remote release tag to poe2-v0.2.25 -> state=update_available, remotePobVersion=null.
        remoteCliVersion = "0.2.25";
        const newerCheck = await checkAndApplyUpdates({
          runtimeDir: rtDir,
          source,
          useReleaseBundles: true,
          checkOnly: true,
          fetcher,
          publicKeys: [fixture.pubB64],
          platform: "win32",
          env,
        });
        assert.equal(newerCheck.state, STATE_UPDATE_AVAILABLE, source);
        assert.equal(newerCheck.updateAvailable, true, source);
        assert.equal(newerCheck.releaseTag, "poe2-v0.2.24", source);
        assert.equal(newerCheck.remoteReleaseTag, "poe2-v0.2.25", source);
        assert.equal(newerCheck.remotePobVersion, null, source);

        // 4. Switching POB2_ENGINE_DIR to a different unmanaged engine must ignore update_state.json
        //    recorded for the previous engineDir (never falsely report up_to_date).
        const otherEngDir = path.join(tmp, `other-eng-${source}`);
        writeMinimalWin32Engine(otherEngDir, "0.27.0");
        remoteCliVersion = "0.2.24";
        const crossEngineCheck = await checkAndApplyUpdates({
          runtimeDir: rtDir,
          source,
          useReleaseBundles: true,
          checkOnly: true,
          fetcher,
          publicKeys: [fixture.pubB64],
          platform: "win32",
          env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: otherEngDir },
        });
        assert.equal(crossEngineCheck.state, STATE_UPDATE_AVAILABLE, source);
        assert.equal(crossEngineCheck.updateAvailable, true, source);
        assert.equal(crossEngineCheck.releaseTag, null, source);
        assert.equal(crossEngineCheck.remoteReleaseTag, "poe2-v0.2.24", source);
        assert.equal(crossEngineCheck.remotePobVersion, null, source);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reports state=update_available with real remote PoB2 engine version on raw GitHub manifest check", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-github-manifest-check-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(tmp, "eng");
      writeMinimalWin32Engine(engDir, "0.27.0");
      const env = { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engDir };
      const ptKp = makePobToolsTestKeypair();
      const remoteLaunch = "-- launch 0.28.0\n";
      const remoteManifest =
        `<?xml version="1.0" encoding="UTF-8"?><PoBVersion>` +
        `<Version number="0.28.0" branch="master"/>` +
        `<Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/master/{file}"/>` +
        `<File name="Launch.lua" part="runtime" sha1="${sha1Hex(remoteLaunch)}"/>` +
        `<File name="lua51.dll" part="runtime" sha1="${sha1Hex("MZ")}"/>` +
        `<File name="zlib1.dll" part="runtime" sha1="${sha1Hex("MZ")}"/>` +
        `</PoBVersion>`;

      const fetcher: HttpFetcher = async (url) => {
        if (url === POB2_MANIFEST_URL) {
          return {
            status: 200,
            url,
            headers: { etag: '"etag-0280"' },
            body: Buffer.from(remoteManifest, "utf8"),
          };
        }
        if (url === POBTOOLS_LATEST_URL) {
          return { status: 404, url, headers: {}, body: Buffer.alloc(0) };
        }
        return { status: 404, url, headers: {}, body: Buffer.alloc(0) };
      };

      const snap = await checkAndApplyUpdates({
        runtimeDir: rtDir,
        source: "github",
        useReleaseBundles: false,
        checkOnly: true,
        fetcher,
        pobToolsPublicKeys: [ptKp.publicKeyHex],
        platform: "win32",
        env,
      });
      assert.equal(snap.state, STATE_UPDATE_AVAILABLE);
      assert.equal(snap.updateAvailable, true);
      assert.equal(snap.localPobVersion, "0.27.0");
      assert.equal(snap.remotePobVersion, "0.28.0");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps bootstrapEngine and checkAndApplyUpdates isolated to POB2_RUNTIME_DIR without falling back to default data dir", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-updater-no-fallback-"));
    try {
      const isolatedRt = path.join(tmp, "isolated-rt");
      const fakeLocalAppData = path.join(tmp, "LocalAppData");
      const defaultEngine = path.join(fakeLocalAppData, APP_DIR_NAME, "engine");
      fs.mkdirSync(isolatedRt, { recursive: true });
      writeMinimalWin32Engine(defaultEngine, "0.28.1");

      const env: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: isolatedRt,
        LOCALAPPDATA: fakeLocalAppData,
      };

      const offlineUpdate = await checkAndApplyUpdates({
        runtimeDir: isolatedRt,
        offline: true,
        checkOnly: true,
        platform: "win32",
        env,
      });
      assert.equal(offlineUpdate.state, STATE_BOOTSTRAP_MISSING);
      assert.equal(
        path.resolve(offlineUpdate.engineDir),
        path.resolve(path.join(isolatedRt, "engine")),
      );

      // bootstrapEngine must NOT short-circuit to STATE_UP_TO_DATE against defaultEngine;
      // it must proceed into precheck (and fail cleanly when offline/unreachable proxy is given).
      await assert.rejects(
        () =>
          bootstrapEngine({
            runtimeDir: isolatedRt,
            proxy: "http://user:pass@127.0.0.1:notaport",
            platform: "win32",
            env,
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-BOOTSTRAP-PRECHECK-FAILED",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
