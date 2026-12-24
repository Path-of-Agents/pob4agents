// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { UpdateAppError } from "@pob4agents/platform";
import {
  bootstrapEngine,
  checkAndApplyUpdates,
  type HttpFetcher,
  isSignatureVerificationError,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATE_AVAILABLE,
  STATE_UPDATED,
} from "@pob4agents/updater";
import { STATE_DEGRADED_NETWORK } from "../src/constants.js";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

function sha1(text: string): string {
  return crypto.createHash("sha1").update(text, "utf8").digest("hex");
}

function sha256(buf: Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function buildZip(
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

function makeEngineManifest(version: string, launchBody: string): string {
  const dllBody = "MZ";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    `  <Version number="${version}" branch="master" platform="win32"/>`,
    '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
    '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/win32/"/>',
    `  <File name="Launch.lua" part="program" sha1="${sha1(launchBody)}"/>`,
    `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    "</PoBVersion>",
    "",
  ].join("\n");
}

interface PobToolsReleaseFixture {
  readonly tag: string;
  readonly version: string;
  readonly dataTag: string;
  readonly appZip: Buffer;
  readonly dataZip: Buffer;
  readonly appManifest: string;
  readonly dataManifest: string;
  readonly appSig: string;
  readonly dataSig: string;
  readonly appZipName: string;
  readonly dataZipName: string;
}

function makePobToolsRelease(
  kp: ReturnType<typeof makePobToolsTestKeypair>,
  version: string,
  dataTag: string,
): PobToolsReleaseFixture {
  const tag = `v${version}`;
  const appZipName = `PobTools-update-${version}.zip`;
  const dataZipName = `PobTools-datav2-${dataTag}.zip`;
  const appZip = buildZip([
    { name: `PobTools-${version}/Data/bridge/bridge.lua`, content: `-- bridge ${version}\n` },
  ]);
  const dataZip = buildZip([
    {
      name: `Data/poe2/zh-rCN/gems.json`,
      content: JSON.stringify({ version, dataTag, locale: "zh-rCN" }),
    },
    {
      name: `Data/poe2/zh-rTW/gems.json`,
      content: JSON.stringify({ version, dataTag, locale: "zh-rTW" }),
    },
    {
      name: `Data/translations_version.json`,
      content: JSON.stringify({ dataVersion: dataTag }),
    },
  ]);
  const appManifest = JSON.stringify({
    schema: 1,
    repo: "Hsiung-Shao/PobTools-zh",
    tag,
    line: "app",
    version,
    dataTag,
    assets: [{ name: appZipName, sha256: sha256(appZip) }],
  });
  const dataManifest = JSON.stringify({
    schema: 1,
    repo: "Hsiung-Shao/PobTools-zh",
    tag: dataTag,
    line: "data",
    minApp: "1.8.0",
    assets: [{ name: dataZipName, sha256: sha256(dataZip) }],
  });
  return {
    tag,
    version,
    dataTag,
    appZip,
    dataZip,
    appManifest,
    dataManifest,
    appSig: kp.sign(appManifest),
    dataSig: kp.sign(dataManifest),
    appZipName,
    dataZipName,
  };
}

interface MockServerState {
  engineVersion: string;
  engineEtag: string;
  launchBody: string;
  tools: PobToolsReleaseFixture;
  tamperAppSig?: string | undefined;
  tamperAppZip?: Buffer | undefined;
  failAppZipStatus?: number | undefined;
}

function makeGithubUpdateFetcher(state: MockServerState, seenUrls: string[]): HttpFetcher {
  return async (url, init) => {
    seenUrls.push(url);
    if (url === POB2_MANIFEST_URL) {
      if (init?.method === "HEAD") {
        return { status: 200, url, headers: {}, body: new Uint8Array() };
      }
      if (init?.headers?.["If-None-Match"] === state.engineEtag) {
        return { status: 304, url, headers: { etag: state.engineEtag }, body: new Uint8Array() };
      }
      const xml = makeEngineManifest(state.engineVersion, state.launchBody);
      return {
        status: 200,
        url,
        headers: { etag: state.engineEtag },
        body: Buffer.from(xml, "utf8"),
      };
    }
    if (url.endsWith("/master/src/Launch.lua")) {
      return { status: 200, url, headers: {}, body: Buffer.from(state.launchBody, "utf8") };
    }
    if (url.endsWith("/runtime/win32/lua51.dll") || url.endsWith("/runtime/win32/zlib1.dll")) {
      return { status: 200, url, headers: {}, body: Buffer.from("MZ", "utf8") };
    }
    const { tools } = state;
    if (url === POBTOOLS_LATEST_URL) {
      return {
        status: 302,
        url,
        headers: {
          location: `https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/${tools.tag}`,
        },
        body: new Uint8Array(),
      };
    }
    const appBase = `${POBTOOLS_DOWNLOAD_BASE}/${tools.tag}/PobTools-manifest-${tools.tag}.json`;
    if (url === appBase) {
      return { status: 200, url, headers: {}, body: Buffer.from(tools.appManifest, "utf8") };
    }
    if (url === `${appBase}.sig`) {
      const sig = state.tamperAppSig ?? tools.appSig;
      return { status: 200, url, headers: {}, body: Buffer.from(sig, "utf8") };
    }
    const dataBase = `${POBTOOLS_DOWNLOAD_BASE}/${tools.dataTag}/PobTools-manifest-${tools.dataTag}.json`;
    if (url === dataBase) {
      return { status: 200, url, headers: {}, body: Buffer.from(tools.dataManifest, "utf8") };
    }
    if (url === `${dataBase}.sig`) {
      return { status: 200, url, headers: {}, body: Buffer.from(tools.dataSig, "utf8") };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/${tools.tag}/${tools.appZipName}`) {
      if (state.failAppZipStatus !== undefined) {
        return { status: state.failAppZipStatus, url, headers: {}, body: new Uint8Array() };
      }
      return { status: 200, url, headers: {}, body: state.tamperAppZip ?? tools.appZip };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/${tools.dataTag}/${tools.dataZipName}`) {
      return { status: 200, url, headers: {}, body: tools.dataZip };
    }
    return { status: 404, url, headers: {}, body: new Uint8Array() };
  };
}

describe("@pob4agents/updater GitHub mode PobTools-zh localization updates", () => {
  it("updates PobTools-zh app and data packs when behind (even on engine 304) and skips when up to date", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gh-zh-upd-"));
    try {
      const kp = makePobToolsTestKeypair();
      const rel1 = makePobToolsRelease(kp, "1.8.15", "data-27");
      const rel2 = makePobToolsRelease(kp, "1.8.16", "data-28");
      const rel3 = makePobToolsRelease(kp, "1.8.16", "data-29");
      const state: MockServerState = {
        engineVersion: "0.25.0",
        engineEtag: '"etag-eng-1"',
        launchBody: "-- launch 0.25.0\n",
        tools: rel1,
      };
      const seenUrls: string[] = [];
      const fetcher = makeGithubUpdateFetcher(state, seenUrls);
      const rtDir = path.join(tmpRoot, "rt");

      const boot = await bootstrapEngine({
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
      });
      assert.equal(boot.state, STATE_UPDATED);
      assert.equal(boot.pobToolsVersion, "1.8.15");
      assert.equal(boot.dataVersion, "data-27");
      const zhCnFile = path.join(boot.engineDir, "Data", "poe2", "zh-rCN", "gems.json");
      assert.match(fs.readFileSync(zhCnFile, "utf8"), /"dataTag":"data-27"/);

      // 1. Advance PobTools-zh to v1.8.16 / data-28 while engine remains 304 Not Modified.
      state.tools = rel2;
      seenUrls.length = 0;
      const checkOnlySnap = await checkAndApplyUpdates({
        engineDir: boot.engineDir,
        runtimeDir: rtDir,
        checkOnly: true,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
      });
      assert.equal(checkOnlySnap.state, STATE_UPDATE_AVAILABLE);
      assert.equal(checkOnlySnap.updateAvailable, true);
      assert.equal(checkOnlySnap.pobToolsUpdateStatus, "update_available");
      assert.equal(checkOnlySnap.remotePobToolsVersion, "1.8.16");
      assert.equal(checkOnlySnap.remoteDataVersion, "data-28");
      assert.match(fs.readFileSync(zhCnFile, "utf8"), /"dataTag":"data-27"/);

      // 2. Apply update: downloads, verifies ECDSA P-256 + SHA-256, extracts, and swaps atomically.
      seenUrls.length = 0;
      const upd1 = await checkAndApplyUpdates({
        engineDir: boot.engineDir,
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true, pobVersion: "0.25.0" }),
      });
      assert.equal(upd1.state, STATE_UPDATED);
      assert.equal(upd1.pobToolsUpdateStatus, "updated");
      assert.equal(upd1.pobToolsVersion, "1.8.16");
      assert.equal(upd1.pobToolsTag, "v1.8.16");
      assert.equal(upd1.dataVersion, "data-28");
      assert.equal(upd1.pobToolsSignatureVerified, true);
      assert.equal(upd1.signatureVerified, true);
      assert.match(fs.readFileSync(zhCnFile, "utf8"), /"dataTag":"data-28"/);
      assert.equal(
        fs.readFileSync(path.join(boot.engineDir, "Data", "bridge", "bridge.lua"), "utf8"),
        "-- bridge 1.8.16\n",
      );

      // 3. Data-only bump (app version stays 1.8.16, dataTag moves data-28 -> data-29).
      state.tools = rel3;
      const upd2 = await checkAndApplyUpdates({
        engineDir: boot.engineDir,
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true, pobVersion: "0.25.0" }),
      });
      assert.equal(upd2.state, STATE_UPDATED);
      assert.equal(upd2.pobToolsUpdateStatus, "updated");
      assert.equal(upd2.dataVersion, "data-29");
      assert.match(fs.readFileSync(zhCnFile, "utf8"), /"dataTag":"data-29"/);

      // 4. Already up-to-date skips zip downloads completely.
      seenUrls.length = 0;
      const steady = await checkAndApplyUpdates({
        engineDir: boot.engineDir,
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
      });
      assert.equal(steady.state, STATE_UP_TO_DATE);
      assert.equal(steady.updateAvailable, false);
      assert.equal(steady.pobToolsUpdateStatus, "up_to_date");
      assert.equal(steady.pobToolsUpdateReason, "already up to date");
      assert.equal(
        seenUrls.some((u) => u.endsWith(".zip")),
        false,
        "up-to-date check must not download PobTools-zh zip archives",
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("preserves existing localization files on signature failure, SHA-256 tamper, download failure, and gate rollback", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gh-zh-fail-"));
    try {
      const kp = makePobToolsTestKeypair();
      const otherKp = makePobToolsTestKeypair();
      const rel1 = makePobToolsRelease(kp, "1.8.16", "data-29");
      const relNext = makePobToolsRelease(kp, "1.8.17", "data-30");
      const state: MockServerState = {
        engineVersion: "0.25.0",
        engineEtag: '"etag-eng-1"',
        launchBody: "-- launch 0.25.0\n",
        tools: rel1,
      };
      const seenUrls: string[] = [];
      const fetcher = makeGithubUpdateFetcher(state, seenUrls);
      const rtDir = path.join(tmpRoot, "rt");
      const noDelaySleep = async () => {};

      const boot = await bootstrapEngine({
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
      });
      const zhCnFile = path.join(boot.engineDir, "Data", "poe2", "zh-rCN", "gems.json");
      const metaFile = path.join(boot.engineDir, ".pobtools_poe2_version.json");
      const origZhCn = fs.readFileSync(zhCnFile, "utf8");
      const origMeta = fs.readFileSync(metaFile, "utf8");

      // 1. Tampered ECDSA P-256 signature fails closed and leaves existing files untouched.
      state.tools = relNext;
      state.tamperAppSig = otherKp.sign(relNext.appManifest);
      await assert.rejects(
        () =>
          checkAndApplyUpdates({
            engineDir: boot.engineDir,
            runtimeDir: rtDir,
            fetcher,
            platform: "win32",
            env: {},
            pobToolsPublicKeys: [kp.publicKeyHex],
            maxAttempts: 1,
            sleep: noDelaySleep,
          }),
        (err: unknown) =>
          isSignatureVerificationError(err) && err.reason === "invalid_pobtools_signature",
      );
      assert.equal(fs.readFileSync(zhCnFile, "utf8"), origZhCn);
      assert.equal(fs.readFileSync(metaFile, "utf8"), origMeta);

      // 2. Tampered zip SHA-256 fails closed and leaves existing files untouched.
      state.tamperAppSig = undefined;
      state.tamperAppZip = buildZip([
        { name: "PobTools-1.8.17/Data/bridge/bridge.lua", content: "-- evil tampered\n" },
      ]);
      await assert.rejects(
        () =>
          checkAndApplyUpdates({
            engineDir: boot.engineDir,
            runtimeDir: rtDir,
            fetcher,
            platform: "win32",
            env: {},
            pobToolsPublicKeys: [kp.publicKeyHex],
            maxAttempts: 1,
            sleep: noDelaySleep,
          }),
        (err: unknown) =>
          err instanceof UpdateAppError && err.message.startsWith("SHA256 mismatch"),
      );
      assert.equal(fs.readFileSync(zhCnFile, "utf8"), origZhCn);
      assert.equal(fs.readFileSync(metaFile, "utf8"), origMeta);

      // 3. Transient HTTP 503 downloading PobTools-zh zip (engine 304) degrades cleanly without touching disk.
      state.tamperAppZip = undefined;
      state.failAppZipStatus = 503;
      const degradedZh = await checkAndApplyUpdates({
        engineDir: boot.engineDir,
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        maxAttempts: 1,
        sleep: noDelaySleep,
      });
      assert.equal(degradedZh.state, STATE_DEGRADED_NETWORK);
      assert.equal(degradedZh.pobToolsUpdateStatus, "failed");
      assert.match(degradedZh.pobToolsUpdateReason ?? "", /503/);
      assert.equal(degradedZh.pobToolsVersion, "1.8.16");
      assert.equal(degradedZh.dataVersion, "data-29");
      assert.equal(fs.readFileSync(zhCnFile, "utf8"), origZhCn);
      assert.equal(fs.readFileSync(metaFile, "utf8"), origMeta);

      // 4. Partial failure: engine updates to 0.25.1 while PobTools-zh zip download fails ->
      // engine succeeds, old localization stays intact, failure recorded cleanly.
      state.engineVersion = "0.25.1";
      state.engineEtag = '"etag-eng-2"';
      state.launchBody = "-- launch 0.25.1\n";
      const partial = await checkAndApplyUpdates({
        engineDir: boot.engineDir,
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        maxAttempts: 1,
        sleep: noDelaySleep,
        probeFn: () => ({ ok: true, pobVersion: "0.25.1" }),
      });
      assert.equal(partial.state, STATE_UPDATED);
      assert.equal(partial.localPobVersion, "0.25.1");
      assert.equal(partial.pobToolsUpdateStatus, "failed");
      assert.equal(partial.pobToolsVersion, "1.8.16");
      assert.equal(partial.dataVersion, "data-29");
      assert.equal(
        fs.readFileSync(path.join(boot.engineDir, "PoE2", "Launch.lua"), "utf8"),
        "-- launch 0.25.1\n",
      );
      assert.equal(fs.readFileSync(zhCnFile, "utf8"), origZhCn);
      assert.equal(fs.readFileSync(metaFile, "utf8"), origMeta);

      // 5. Gate probe failure rolls back PobTools-zh files atomically.
      state.failAppZipStatus = undefined;
      const rolledBack = await checkAndApplyUpdates({
        engineDir: boot.engineDir,
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: false, error: "gate probe rejected zh update" }),
      });
      assert.equal(rolledBack.state, STATE_DEGRADED_ROLLBACK);
      assert.equal(rolledBack.rolledBack, true);
      assert.equal(rolledBack.pobToolsUpdateStatus, "failed");
      assert.equal(rolledBack.pobToolsVersion, "1.8.16");
      assert.equal(rolledBack.dataVersion, "data-29");
      assert.equal(fs.readFileSync(zhCnFile, "utf8"), origZhCn);
      assert.equal(fs.readFileSync(metaFile, "utf8"), origMeta);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
