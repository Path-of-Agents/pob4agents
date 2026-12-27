// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import {
  bootstrapEngine,
  checkAndApplyUpdates,
  detectLocalVersions,
  type HttpFetcher,
  loadUpdateStateForEngine,
  POB2_GITCODE_CHANNEL_JSON_URL,
  SIG_NAME,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATE_AVAILABLE,
  STATE_UPDATED,
  SUMS_NAME,
} from "@pob4agents/updater";
import {
  POB2_ENGINE_BUNDLE_NAME,
  POB2_ZH_PACK_BUNDLE_NAME,
  POBTOOLS_META_FILENAME,
  UPSTREAM_PIN_FILENAME,
} from "../src/constants.js";
import { isSameEngineDir, normalizeEngineDirKey, saveUpdateState } from "../src/engine/state.js";
import { EngineGateError } from "../src/errors.js";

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

function makeSignedReleaseFixture(pobVersion: string, upstreamRef: string) {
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
  const pinJson = JSON.stringify({
    schemaVersion: 1,
    source: "upstream-commit",
    upstreamRef,
    latestTreeVersion: "1_0",
  });
  const engineZip = buildTestZip([
    { name: "PoE2/manifest.xml", content: manifestXml },
    { name: `PoE2/${UPSTREAM_PIN_FILENAME}`, content: pinJson },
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

function makeGitCodeFetcher(
  fixture: ReturnType<typeof makeSignedReleaseFixture>,
  version: string,
  counts: { zipDownloads: number },
): HttpFetcher {
  return async (url) => {
    const cleanUrl = url.split("?")[0] ?? url;
    if (cleanUrl === POB2_GITCODE_CHANNEL_JSON_URL) {
      return {
        status: 200,
        url,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ version }), "utf8"),
      };
    }
    if (cleanUrl.endsWith(`/${SUMS_NAME}`)) {
      return { status: 200, url, headers: {}, body: Buffer.from(fixture.sumsText, "utf8") };
    }
    if (cleanUrl.endsWith(`/${SIG_NAME}`)) {
      return { status: 200, url, headers: {}, body: Buffer.from(fixture.sigText, "utf8") };
    }
    if (cleanUrl.endsWith(`/${POB2_ENGINE_BUNDLE_NAME}`)) {
      counts.zipDownloads += 1;
      return { status: 200, url, headers: {}, body: fixture.engineZip };
    }
    if (cleanUrl.endsWith(`/${POB2_ZH_PACK_BUNDLE_NAME}`)) {
      counts.zipDownloads += 1;
      return { status: 200, url, headers: {}, body: fixture.zhZip };
    }
    return { status: 404, url, headers: {}, body: Buffer.alloc(0) };
  };
}

describe("multi-engine update_state isolation and engineDir identity", () => {
  it("isolates GitCode bootstrap rollback metadata across engine directories under one runtimeDir", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rollback-isolation-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engA = path.join(tmp, "engine-a");
      const engB = path.join(tmp, "engine-b");
      writeMinimalWin32Engine(engB, "0.27.0");

      const fixture = makeSignedReleaseFixture(
        "0.28.0",
        "e149e23ace8f0af29a50b385d0703c28b3b74701",
      );
      const counts = { zipDownloads: 0 };
      const fetcher = makeGitCodeFetcher(fixture, "0.2.25", counts);

      // 1. Engine A installs latest poe2-v0.2.25 and persists its full metadata.
      const snapA = await bootstrapEngine({
        runtimeDir: rtDir,
        source: "gitcode",
        fetcher,
        publicKeys: [fixture.pubB64],
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engA },
      });
      assert.equal(snapA.state, STATE_UPDATED);
      assert.equal(snapA.releaseTag, "poe2-v0.2.25");
      assert.equal(snapA.upstreamCommit, "e149e23ace8f0af29a50b385d0703c28b3b74701");

      // 2. Force Engine B through GitCode bootstrap with a failing gate probe -> STATE_DEGRADED_ROLLBACK.
      await assert.rejects(
        () =>
          bootstrapEngine({
            runtimeDir: rtDir,
            source: "gitcode",
            force: true,
            fetcher,
            publicKeys: [fixture.pubB64],
            probeFn: () => ({ ok: false, error: "simulated gate failure on engine B" }),
            platform: "win32",
            env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engB },
          }),
        (err: unknown) => err instanceof EngineGateError,
      );

      // Engine B's persisted rollback snapshot MUST NOT inherit Engine A's releaseTag, bundle SHAs, or upstreamCommit.
      const savedB = loadUpdateStateForEngine(engB, rtDir, { env: {}, platform: "win32" });
      assert.equal(savedB.state, STATE_DEGRADED_ROLLBACK);
      assert.equal(savedB.releaseTag, null);
      assert.equal(savedB.engineBundleSha256, undefined);
      assert.equal(savedB.zhPackBundleSha256, undefined);
      assert.equal(savedB.upstreamCommit, undefined);

      // Subsequent update --check on Engine B still reports update_available.
      const checkB = await checkAndApplyUpdates({
        runtimeDir: rtDir,
        source: "gitcode",
        checkOnly: true,
        fetcher,
        publicKeys: [fixture.pubB64],
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engB },
      });
      assert.equal(checkB.state, STATE_UPDATE_AVAILABLE);
      assert.equal(checkB.updateAvailable, true);
      assert.equal(checkB.releaseTag, null);
      assert.equal(checkB.remotePobVersion, null);

      // Engine A's state remains intact.
      const checkA = await checkAndApplyUpdates({
        runtimeDir: rtDir,
        source: "gitcode",
        checkOnly: true,
        fetcher,
        publicKeys: [fixture.pubB64],
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engA },
      });
      assert.equal(checkA.state, STATE_UP_TO_DATE);
      assert.equal(checkA.updateAvailable, false);
      assert.equal(checkA.releaseTag, "poe2-v0.2.25");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("retains per-engine releaseTag and bundle SHAs across A -> B -> A engine switches without re-downloading", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-multi-engine-persist-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engA = path.join(tmp, "eng-alpha");
      const engB = path.join(tmp, "eng-beta");
      const fixture = makeSignedReleaseFixture(
        "0.28.0",
        "e149e23ace8f0af29a50b385d0703c28b3b74701",
      );
      const counts = { zipDownloads: 0 };
      const fetcher = makeGitCodeFetcher(fixture, "0.2.25", counts);

      // Install A, then install B under the same runtimeDir.
      const bootA = await bootstrapEngine({
        runtimeDir: rtDir,
        source: "gitcode",
        fetcher,
        publicKeys: [fixture.pubB64],
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engA },
      });
      assert.equal(bootA.state, STATE_UPDATED);
      const bootB = await bootstrapEngine({
        runtimeDir: rtDir,
        source: "gitcode",
        fetcher,
        publicKeys: [fixture.pubB64],
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engB },
      });
      assert.equal(bootB.state, STATE_UPDATED);

      // Switch back to A -> update --check must stay up_to_date with zero downloads and intact metadata.
      counts.zipDownloads = 0;
      const backA = await checkAndApplyUpdates({
        runtimeDir: rtDir,
        source: "gitcode",
        checkOnly: true,
        fetcher,
        publicKeys: [fixture.pubB64],
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engA },
      });
      assert.equal(backA.state, STATE_UP_TO_DATE);
      assert.equal(backA.updateAvailable, false);
      assert.equal(backA.releaseTag, "poe2-v0.2.25");
      assert.equal(backA.engineBundleSha256, bootA.engineBundleSha256);
      assert.equal(backA.zhPackBundleSha256, bootA.zhPackBundleSha256);
      assert.equal(counts.zipDownloads, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("folds engineDir case on win32 and keeps POSIX paths case-sensitive", async () => {
    assert.equal(
      isSameEngineDir("C:\\Games\\PoB2", "C:\\games\\pob2\\", "win32"),
      true,
      "win32 engineDir comparison must fold case and trailing slashes",
    );
    assert.equal(
      isSameEngineDir("/opt/PoB2", "/opt/pob2", "linux"),
      false,
      "POSIX engineDir comparison must remain case-sensitive",
    );
    assert.equal(normalizeEngineDirKey("", "win32"), null);
    assert.equal(normalizeEngineDirKey("   ", "linux"), null);
    assert.equal(normalizeEngineDirKey(undefined, "win32"), null);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-win32-casing-"));
    try {
      const rtDir = path.join(tmp, "rt");
      // Guaranteed mixed-case parent segment ensures POSIX lookups never collide with win32-folded
      // lowercase keys even when mkdtempSync generates an all-lowercase random suffix on Linux.
      const caseRoot = path.join(tmp, "CaseRoot");
      const mixedEng = path.join(caseRoot, "PoB2MixedCase");
      const lowerEng = path.join(caseRoot, "pob2mixedcase");
      const fixture = makeSignedReleaseFixture(
        "0.28.0",
        "e149e23ace8f0af29a50b385d0703c28b3b74701",
      );
      const counts = { zipDownloads: 0 };
      const fetcher = makeGitCodeFetcher(fixture, "0.2.25", counts);

      await bootstrapEngine({
        runtimeDir: rtDir,
        source: "gitcode",
        fetcher,
        publicKeys: [fixture.pubB64],
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: mixedEng },
      });

      // Under win32 platform, different casing resolves the same persisted engine record on all hosts.
      const winLoaded = loadUpdateStateForEngine(lowerEng, rtDir, { env: {}, platform: "win32" });
      assert.equal(winLoaded.releaseTag, "poe2-v0.2.25");
      assert.equal(winLoaded.upstreamCommit, "e149e23ace8f0af29a50b385d0703c28b3b74701");
      const winLocal = detectLocalVersions(lowerEng, rtDir, { env: {}, platform: "win32" });
      assert.equal(winLocal.upstreamCommit, "e149e23ace8f0af29a50b385d0703c28b3b74701");

      // Physical filesystem case-insensitive lookup via checkAndApplyUpdates requires a Windows host.
      if (process.platform === "win32") {
        const winCheck = await checkAndApplyUpdates({
          runtimeDir: rtDir,
          source: "gitcode",
          checkOnly: true,
          fetcher,
          publicKeys: [fixture.pubB64],
          platform: "win32",
          env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: lowerEng },
        });
        assert.equal(winCheck.state, STATE_UP_TO_DATE);
        assert.equal(winCheck.updateAvailable, false);
        assert.equal(winCheck.releaseTag, "poe2-v0.2.25");
      }

      // Under POSIX platform, different casing does NOT inherit the mixed-case entry.
      const posixLoaded = loadUpdateStateForEngine(lowerEng, rtDir, { env: {}, platform: "linux" });
      assert.deepEqual(posixLoaded, {});

      // Pure POSIX save/load remains strictly case-sensitive for mixed vs lowercase engine dirs.
      const rtPosix = path.join(tmp, "rt-posix");
      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: mixedEng,
          releaseTag: "poe2-v0.2.25",
          upstreamCommit: "fedcba987654",
        },
        rtPosix,
        {},
        { platform: "linux" },
      );
      assert.equal(
        loadUpdateStateForEngine(mixedEng, rtPosix, { env: {}, platform: "linux" }).upstreamCommit,
        "fedcba987654",
      );
      assert.deepEqual(
        loadUpdateStateForEngine(lowerEng, rtPosix, { env: {}, platform: "linux" }),
        {},
      );

      // Virtual Windows paths work identically regardless of host OS.
      const rtVirtual = path.join(tmp, "rt-virtual");
      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: "C:\\Games\\PoB2",
          releaseTag: "poe2-v0.2.25",
          upstreamCommit: "abcdef012345",
        },
        rtVirtual,
        {},
        { platform: "win32" },
      );
      const winVirtual = loadUpdateStateForEngine("C:\\games\\pob2", rtVirtual, {
        env: {},
        platform: "win32",
      });
      assert.equal(winVirtual.releaseTag, "poe2-v0.2.25");
      assert.equal(winVirtual.upstreamCommit, "abcdef012345");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("never inherits legacy snapshots with missing, empty, or whitespace engineDir", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-blank-engdir-"));
    try {
      const fixture = makeSignedReleaseFixture(
        "0.28.0",
        "e149e23ace8f0af29a50b385d0703c28b3b74701",
      );
      const counts = { zipDownloads: 0 };
      const fetcher = makeGitCodeFetcher(fixture, "0.2.25", counts);

      const cases: ReadonlyArray<{ readonly label: string; readonly engineDir?: string }> = [
        { label: "missing" },
        { label: "empty", engineDir: "" },
        { label: "whitespace", engineDir: "   \t  " },
      ];

      for (const c of cases) {
        const rtDir = path.join(tmp, `rt-${c.label}`);
        const engB = path.join(tmp, `eng-b-${c.label}`);
        writeMinimalWin32Engine(engB, "0.27.0");
        fs.mkdirSync(rtDir, { recursive: true });
        fs.writeFileSync(
          path.join(rtDir, "update_state.json"),
          JSON.stringify({
            game: "poe2",
            state: STATE_UPDATED,
            source: "gitcode",
            releaseTag: "poe2-v0.2.25",
            upstreamCommit: "deadbeef1234",
            engineRef: "master",
            ...(c.engineDir !== undefined ? { engineDir: c.engineDir } : {}),
          }),
          "utf8",
        );

        const loaded = loadUpdateStateForEngine(engB, rtDir, { env: {}, platform: "win32" });
        assert.deepEqual(loaded, {}, `${c.label}: loadUpdateStateForEngine must return {}`);

        const local = detectLocalVersions(engB, rtDir, { env: {}, platform: "win32" });
        assert.equal(
          local.upstreamCommit,
          undefined,
          `${c.label}: must not inherit upstreamCommit`,
        );
        assert.equal(local.installedEngineSource, null, `${c.label}: must not inherit source`);

        const checkSnap = await checkAndApplyUpdates({
          runtimeDir: rtDir,
          source: "gitcode",
          checkOnly: true,
          fetcher,
          publicKeys: [fixture.pubB64],
          platform: "win32",
          env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engB },
        });
        assert.equal(checkSnap.state, STATE_UPDATE_AVAILABLE, c.label);
        assert.equal(checkSnap.updateAvailable, true, c.label);
        assert.equal(checkSnap.releaseTag, null, c.label);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preserves existing engines map when saving snapshots with missing, empty, or whitespace engineDir", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-blank-save-preserves-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engA = path.join(tmp, "engine-a");
      const engB = path.join(tmp, "engine-b");

      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: engA,
          source: "gitcode",
          releaseTag: "poe2-v0.2.25",
          engineBundleSha256: "aaa111",
          upstreamCommit: "aaaa1111bbbb2222",
        },
        rtDir,
        {},
        { platform: "win32" },
      );
      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: engB,
          source: "github",
          releaseTag: "poe2-v0.2.26",
          engineBundleSha256: "bbb222",
          upstreamCommit: "cccc3333dddd4444",
        },
        rtDir,
        {},
        { platform: "win32" },
      );

      for (const blank of [undefined, "", "   \t  "] as const) {
        saveUpdateState(
          {
            game: "poe2",
            state: "bootstrap_missing",
            ...(blank !== undefined ? { engineDir: blank } : {}),
          },
          rtDir,
          {},
          { platform: "win32" },
        );
      }

      const loadedA = loadUpdateStateForEngine(engA, rtDir, { env: {}, platform: "win32" });
      const loadedB = loadUpdateStateForEngine(engB, rtDir, { env: {}, platform: "win32" });
      assert.equal(loadedA.releaseTag, "poe2-v0.2.25");
      assert.equal(loadedA.engineBundleSha256, "aaa111");
      assert.equal(loadedA.upstreamCommit, "aaaa1111bbbb2222");
      assert.equal(loadedB.releaseTag, "poe2-v0.2.26");
      assert.equal(loadedB.engineBundleSha256, "bbb222");
      assert.equal(loadedB.upstreamCommit, "cccc3333dddd4444");

      // Legacy flat snapshot (no engines key yet) is also preserved when a blank-engineDir save follows.
      const rtLegacy = path.join(tmp, "rt-legacy");
      fs.mkdirSync(rtLegacy, { recursive: true });
      fs.writeFileSync(
        path.join(rtLegacy, "update_state.json"),
        JSON.stringify({
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: engA,
          releaseTag: "poe2-v0.2.24",
          upstreamCommit: "legacy00001111",
        }),
        "utf8",
      );
      saveUpdateState(
        { game: "poe2", state: "bootstrap_missing", engineDir: "  " },
        rtLegacy,
        {},
        {
          platform: "win32",
        },
      );
      const legacyA = loadUpdateStateForEngine(engA, rtLegacy, { env: {}, platform: "win32" });
      assert.equal(legacyA.releaseTag, "poe2-v0.2.24");
      assert.equal(legacyA.upstreamCommit, "legacy00001111");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("serializes concurrent multi-process saveUpdateState calls without losing either engine record", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-multiproc-state-"));
    const stateModUrl = pathToFileURL(
      path.resolve(import.meta.dirname, "../src/engine/state.js"),
    ).href;
    const childScript = [
      'import fs from "node:fs";',
      "const mod = await import(process.env.STATE_MODULE_URL);",
      "const payloads = JSON.parse(process.env.PAYLOADS_JSON);",
      "const rtDir = process.env.RUNTIME_DIR;",
      "const readyFile = process.env.READY_FILE;",
      "const barrierFile = process.env.BARRIER_FILE;",
      "const sleepView = new Int32Array(new SharedArrayBuffer(4));",
      'fs.writeFileSync(readyFile, String(process.pid), "utf8");',
      "const deadline = Date.now() + 10_000;",
      "while (!fs.existsSync(barrierFile)) {",
      '  if (Date.now() > deadline) { throw new Error("barrier timeout"); }',
      "  Atomics.wait(sleepView, 0, 0, 5);",
      "}",
      "for (const payload of payloads) {",
      '  mod.saveUpdateState(payload, rtDir, {}, { platform: "win32" });',
      "}",
    ].join("\n");

    const runConcurrentPair = async (
      phaseTag: string,
      rtDir: string,
      payloadsA: readonly Readonly<Record<string, unknown>>[],
      payloadsB: readonly Readonly<Record<string, unknown>>[],
    ): Promise<void> => {
      const readyA = path.join(tmp, `ready-${phaseTag}-a.txt`);
      const readyB = path.join(tmp, `ready-${phaseTag}-b.txt`);
      const barrier = path.join(tmp, `barrier-${phaseTag}.txt`);

      const spawnChild = (
        readyFile: string,
        payloads: readonly Readonly<Record<string, unknown>>[],
      ) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(process.execPath, ["--input-type=module", "-e", childScript], {
            env: {
              ...process.env,
              STATE_MODULE_URL: stateModUrl,
              RUNTIME_DIR: rtDir,
              READY_FILE: readyFile,
              BARRIER_FILE: barrier,
              PAYLOADS_JSON: JSON.stringify(payloads),
            },
            stdio: ["ignore", "pipe", "pipe"],
          });
          let stderr = "";
          child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.on("error", reject);
          child.on("exit", (code) => {
            if (code === 0) {
              resolve();
            } else {
              reject(new Error(`child exited ${String(code)}: ${stderr}`));
            }
          });
        });

      const pA = spawnChild(readyA, payloadsA);
      const pB = spawnChild(readyB, payloadsB);
      const waitDeadline = Date.now() + 10_000;
      const sleepView = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(readyA) || !fs.existsSync(readyB)) {
        if (Date.now() > waitDeadline) {
          throw new Error(`Timed out waiting for ready markers (${phaseTag})`);
        }
        Atomics.wait(sleepView, 0, 0, 5);
      }
      fs.writeFileSync(barrier, "go\n", "utf8");
      await Promise.all([pA, pB]);
    };

    try {
      const rtDir = path.join(tmp, "rt");
      const engA = path.join(tmp, "engine-a");
      const engB = path.join(tmp, "engine-b");
      const commitA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
      const commitB = "f0e1d2c3b4a5968778695a4b3c2d1e0f87654321";
      const fixture = makeSignedReleaseFixture("0.28.1", commitA);
      const engSha = sha256Hex(fixture.engineZip);
      const zhSha = sha256Hex(fixture.zhZip);
      writeMinimalWin32Engine(engA, "0.28.1");
      writeMinimalWin32Engine(engB, "0.28.1");

      // Phase 1: Cold first-write race (no update_state.json exists yet).
      await runConcurrentPair(
        "cold",
        rtDir,
        [
          {
            game: "poe2",
            state: STATE_UPDATED,
            engineDir: engA,
            source: "gitcode",
            releaseTag: "poe2-v0.2.24",
            engineBundleSha256: "cold-sha-a",
            zhPackBundleSha256: "cold-zh-a",
            upstreamCommit: "cold0000aaaa",
          },
        ],
        [
          {
            game: "poe2",
            state: STATE_UPDATED,
            engineDir: engB,
            source: "gitcode",
            releaseTag: "poe2-v0.2.24",
            engineBundleSha256: "cold-sha-b",
            zhPackBundleSha256: "cold-zh-b",
            upstreamCommit: "cold0000bbbb",
          },
        ],
      );

      const coldA = loadUpdateStateForEngine(engA, rtDir, { env: {}, platform: "win32" });
      const coldB = loadUpdateStateForEngine(engB, rtDir, { env: {}, platform: "win32" });
      assert.equal(coldA.engineBundleSha256, "cold-sha-a");
      assert.equal(coldA.upstreamCommit, "cold0000aaaa");
      assert.equal(coldB.engineBundleSha256, "cold-sha-b");
      assert.equal(coldB.upstreamCommit, "cold0000bbbb");

      // Phase 2: Repeated concurrent updates to existing entries across two OS processes.
      await runConcurrentPair(
        "warm",
        rtDir,
        [1, 2, 3, 4].map((seq) => ({
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: engA,
          source: "gitcode",
          releaseTag: "poe2-v0.2.25",
          engineBundleSha256: seq === 4 ? engSha : `intermediate-a-${seq}`,
          zhPackBundleSha256: seq === 4 ? zhSha : `intermediate-zh-a-${seq}`,
          upstreamCommit: seq === 4 ? commitA : `interA${seq}`,
        })),
        [1, 2, 3, 4].map((seq) => ({
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: engB,
          source: "gitcode",
          releaseTag: "poe2-v0.2.25",
          engineBundleSha256: seq === 4 ? engSha : `intermediate-b-${seq}`,
          zhPackBundleSha256: seq === 4 ? zhSha : `intermediate-zh-b-${seq}`,
          upstreamCommit: seq === 4 ? commitB : `interB${seq}`,
        })),
      );

      const warmA = loadUpdateStateForEngine(engA, rtDir, { env: {}, platform: "win32" });
      const warmB = loadUpdateStateForEngine(engB, rtDir, { env: {}, platform: "win32" });
      assert.equal(warmA.releaseTag, "poe2-v0.2.25");
      assert.equal(warmA.engineBundleSha256, engSha);
      assert.equal(warmA.zhPackBundleSha256, zhSha);
      assert.equal(warmA.upstreamCommit, commitA);
      assert.equal(warmB.releaseTag, "poe2-v0.2.25");
      assert.equal(warmB.engineBundleSha256, engSha);
      assert.equal(warmB.zhPackBundleSha256, zhSha);
      assert.equal(warmB.upstreamCommit, commitB);
      assert.equal(
        fs.existsSync(path.join(rtDir, ".update_state.lock")),
        false,
        "state lock must be released cleanly after writes",
      );

      // Both engines now check cleanly as up_to_date with zero downloads.
      const counts = { zipDownloads: 0 };
      const fetcher = makeGitCodeFetcher(fixture, "0.2.25", counts);
      const checkA = await checkAndApplyUpdates({
        runtimeDir: rtDir,
        source: "gitcode",
        checkOnly: true,
        fetcher,
        publicKeys: [fixture.pubB64],
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engA },
      });
      const checkB = await checkAndApplyUpdates({
        runtimeDir: rtDir,
        source: "gitcode",
        checkOnly: true,
        fetcher,
        publicKeys: [fixture.pubB64],
        platform: "win32",
        env: { POB2_RUNTIME_DIR: rtDir, POB2_ENGINE_DIR: engB },
      });
      assert.equal(checkA.state, STATE_UP_TO_DATE);
      assert.equal(checkA.updateAvailable, false);
      assert.equal(checkB.state, STATE_UP_TO_DATE);
      assert.equal(checkB.updateAvailable, false);
      assert.equal(counts.zipDownloads, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
