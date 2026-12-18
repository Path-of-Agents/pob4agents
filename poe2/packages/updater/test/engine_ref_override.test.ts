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
  buildPob2ManifestUrl,
  checkAndApplyUpdates,
  detectLocalVersions,
  type HttpFetcher,
  loadUpdateState,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  resolveEngineRef,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "@pob4agents/updater";
import {
  POB2_DEFAULT_BRANCH,
  POB2_ENGINE_BUNDLE_NAME,
  POB2_ZH_PACK_BUNDLE_NAME,
  POBTOOLS_META_FILENAME,
} from "../src/constants.js";
import { saveUpdateState } from "../src/engine/state.js";
import { SIG_NAME, SUMS_NAME } from "../src/net/signature.js";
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

function makeManifestXml(version: string, branchAttr: string, launchBody: string): string {
  const dllBody = "MZ";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    `  <Version number="${version}" branch="${branchAttr}" platform="win32"/>`,
    '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
    '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/win32/"/>',
    `  <File name="Launch.lua" part="program" sha1="${sha1(launchBody)}"/>`,
    `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    "</PoBVersion>",
    "",
  ].join("\n");
}

function makeDualBranchFixture() {
  const ptKp = makePobToolsTestKeypair();
  const appZip = buildZip([
    { name: "PobTools-v1.9.0/Data/bridge/bridge.lua", content: "-- bridge v1.9.0\n" },
  ]);
  const toolsJson = JSON.stringify({
    tag: "v1.9.0",
    line: "app",
    version: "1.9.0",
    assets: [{ name: "PobTools-update-v1.9.0.zip", sha256: sha256(appZip) }],
  });
  const toolsSig = ptKp.sign(toolsJson);

  const masterLaunch = "-- master launch\n";
  // Intentionally keep branch="master" in dev's manifest XML to prove explicit --engine-ref
  // still downloads files from dev rather than accidentally pulling master.
  const devLaunch = "-- dev 1.0 launch\n";
  const masterXml = makeManifestXml("0.25.0", "master", masterLaunch);
  const devXml = makeManifestXml("0.25.0", "master", devLaunch);

  const masterManifestUrl = buildPob2ManifestUrl("master");
  const devManifestUrl = buildPob2ManifestUrl("dev");

  const seenRequests: Array<{
    readonly url: string;
    readonly method: string;
    readonly inm: string | undefined;
  }> = [];
  const fetcher: HttpFetcher = async (url, init) => {
    seenRequests.push({
      url,
      method: init?.method ?? "GET",
      inm: init?.headers?.["If-None-Match"],
    });
    if (url === masterManifestUrl) {
      if (init?.method === "HEAD") {
        return { status: 200, url, headers: {}, body: new Uint8Array() };
      }
      if (init?.headers?.["If-None-Match"] === '"etag-master"') {
        return { status: 304, url, headers: { etag: '"etag-master"' }, body: new Uint8Array() };
      }
      return {
        status: 200,
        url,
        headers: { etag: '"etag-master"' },
        body: Buffer.from(masterXml, "utf8"),
      };
    }
    if (url === devManifestUrl) {
      if (init?.method === "HEAD") {
        return { status: 200, url, headers: {}, body: new Uint8Array() };
      }
      if (init?.headers?.["If-None-Match"] === '"etag-dev"') {
        return { status: 304, url, headers: { etag: '"etag-dev"' }, body: new Uint8Array() };
      }
      return {
        status: 200,
        url,
        headers: { etag: '"etag-dev"' },
        body: Buffer.from(devXml, "utf8"),
      };
    }
    if (url.endsWith("/master/src/Launch.lua")) {
      return { status: 200, url, headers: {}, body: Buffer.from(masterLaunch, "utf8") };
    }
    if (url.endsWith("/dev/src/Launch.lua")) {
      return { status: 200, url, headers: {}, body: Buffer.from(devLaunch, "utf8") };
    }
    if (url.endsWith("/runtime/win32/lua51.dll") || url.endsWith("/runtime/win32/zlib1.dll")) {
      return { status: 200, url, headers: {}, body: Buffer.from("MZ", "utf8") };
    }
    if (url === POBTOOLS_LATEST_URL) {
      return {
        status: 302,
        url,
        headers: { location: "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.9.0" },
        body: new Uint8Array(),
      };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json`) {
      return { status: 200, url, headers: {}, body: Buffer.from(toolsJson, "utf8") };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json.sig`) {
      return { status: 200, url, headers: {}, body: Buffer.from(toolsSig, "utf8") };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-update-v1.9.0.zip`) {
      return { status: 200, url, headers: {}, body: appZip };
    }
    return { status: 404, url, headers: {}, body: new Uint8Array() };
  };

  return {
    ptKp,
    masterLaunch,
    devLaunch,
    masterManifestUrl,
    devManifestUrl,
    seenRequests,
    fetcher,
  };
}

describe("@pob4agents/updater --engine-ref override", () => {
  it("switches an installed engine on explicit bootstrap and reuses the selected ref offline", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bootstrap-ref-"));
    try {
      const { ptKp, fetcher, seenRequests, masterLaunch, devLaunch } = makeDualBranchFixture();
      const options = {
        runtimeDir,
        fetcher,
        env: {},
        platform: "win32" as const,
        pobToolsPublicKeys: [ptKp.publicKeyHex],
      };
      const initial = await bootstrapEngine(options);
      const launchFile = path.join(initial.engineDir, "PoE2", "Launch.lua");
      assert.equal(fs.readFileSync(launchFile, "utf8"), masterLaunch);

      seenRequests.length = 0;
      await assert.rejects(
        bootstrapEngine({ ...options, engineRef: "dev", source: "gitcode" }),
        (err: unknown) => err instanceof UpdateAppError && err.code === "POE2-INVALID-ARGS",
      );
      assert.equal(seenRequests.length, 0);

      const switched = await bootstrapEngine({ ...options, engineRef: "dev" });
      assert.equal(switched.state, STATE_UPDATED);
      assert.equal(switched.localPobVersion, initial.localPobVersion);
      assert.equal(switched.engineRef, "dev");
      assert.equal(fs.readFileSync(launchFile, "utf8"), devLaunch);

      seenRequests.length = 0;
      assert.equal(
        (await bootstrapEngine({ ...options, engineRef: "dev" })).state,
        STATE_UP_TO_DATE,
      );
      assert.equal((await bootstrapEngine(options)).engineRef, "dev");
      assert.equal(seenRequests.length, 0);
      assert.equal(loadUpdateState(runtimeDir, {}).pobManifestEtag, '"etag-dev"');

      // A local copy of the dev manifest advertises master despite containing dev's files.
      const seedRuntime = path.join(runtimeDir, "offline-seed");
      const seed = await bootstrapEngine({
        ...options,
        runtimeDir: seedRuntime,
        fromDir: switched.engineDir,
      });
      assert.equal(seed.source, "offline-seed");
      const seededMaster = await bootstrapEngine({
        ...options,
        runtimeDir: seedRuntime,
        engineRef: "master",
      });
      assert.equal(seededMaster.state, STATE_UPDATED);
      assert.equal(
        fs.readFileSync(path.join(seededMaster.engineDir, "PoE2", "Launch.lua"), "utf8"),
        masterLaunch,
      );

      // Two files retired by master, one with local edits. A third belongs to the user.
      const poeDir = path.join(initial.engineDir, "PoE2");
      const manifestPath = path.join(poeDir, "manifest.xml");
      const oldContents = "-- old engine module\n";
      const retired = ["Retired.lua", "Edited.lua"].map(
        (name) => `<File name="${name}" part="program" sha1="${sha1(oldContents)}"/>`,
      );
      const devManifest = fs.readFileSync(manifestPath, "utf8");
      fs.writeFileSync(
        manifestPath,
        devManifest.replace("</PoBVersion>", `${retired.join("\n")}</PoBVersion>`),
      );
      fs.writeFileSync(path.join(poeDir, "Retired.lua"), oldContents);
      fs.writeFileSync(path.join(poeDir, "Edited.lua"), "-- edited\n");
      fs.writeFileSync(path.join(poeDir, "Personal.lua"), "-- personal\n");

      await assert.rejects(
        bootstrapEngine({
          ...options,
          engineRef: "master",
          probeFn: () => ({ ok: false, error: "test probe rejected switch" }),
        }),
      );
      assert.equal(fs.readFileSync(launchFile, "utf8"), devLaunch);
      assert.equal(fs.readFileSync(path.join(poeDir, "Retired.lua"), "utf8"), oldContents);
      assert.equal(fs.readFileSync(path.join(poeDir, "Edited.lua"), "utf8"), "-- edited\n");
      assert.equal(fs.readFileSync(path.join(poeDir, "Personal.lua"), "utf8"), "-- personal\n");
      assert.equal(loadUpdateState(runtimeDir, {}).engineRef, "dev");
      assert.equal(loadUpdateState(runtimeDir, {}).pobManifestEtag, '"etag-dev"');

      const restored = await bootstrapEngine({ ...options, engineRef: "master" });
      assert.equal(restored.state, STATE_UPDATED);
      assert.equal(fs.readFileSync(launchFile, "utf8"), masterLaunch);
      assert.equal(fs.readFileSync(path.join(poeDir, "Retired.lua"), "utf8"), oldContents);
      assert.equal(fs.readFileSync(path.join(poeDir, "Edited.lua"), "utf8"), "-- edited\n");
      assert.equal(fs.readFileSync(path.join(poeDir, "Personal.lua"), "utf8"), "-- personal\n");
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("defaults strictly to master, builds valid ref URLs, and rejects unsafe refs", () => {
    assert.equal(resolveEngineRef(undefined), POB2_DEFAULT_BRANCH);
    assert.equal(resolveEngineRef(null), "master");
    assert.equal(buildPob2ManifestUrl(undefined), POB2_MANIFEST_URL);

    for (const valid of ["master", "dev", "release/1.0", "v0.5.5_hotfix-1", "feature/poe2-1.0"]) {
      assert.equal(resolveEngineRef(valid), valid);
      assert.equal(
        buildPob2ManifestUrl(valid),
        `https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/${valid}/manifest.xml`,
      );
    }

    const invalidRefs = [
      "",
      " ",
      "dev branch",
      " dev",
      "dev ",
      "../dev",
      "dev/../../etc",
      "a..b",
      "-flag",
      "--help",
      "/dev",
      "dev/",
      "a//b",
      ".",
      ".hidden",
      "dev.",
      "a/.b",
      "a./b",
      "dev.lock",
      "foo.LOCK",
      "feature/foo.lock/bar",
      "feature/sub.Lock",
      "dev?x=1",
      "dev#frag",
      "dev%2f..",
      "dev\\evil",
      "dev\nfoo",
      "dev\r\nfoo",
      "dev\u2028foo",
      "a".repeat(129),
    ];
    for (const bad of invalidRefs) {
      assert.throws(
        () => resolveEngineRef(bad),
        (err: unknown) => {
          assert.ok(
            err instanceof UpdateAppError,
            `expected UpdateAppError for ${JSON.stringify(bad)}`,
          );
          assert.equal(err.code, "POE2-INVALID-ARGS");
          assert.equal(err.exitCode, 1);
          assert.equal(/[\r\n\u2028\u2029]/.test(err.message), false);
          return true;
        },
      );
    }
  });

  it("bootstraps from dev ref, switches master <-> dev without ETag confusion, and preserves ref on rollback", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-engine-ref-"));
    try {
      const {
        ptKp,
        masterLaunch,
        devLaunch,
        masterManifestUrl,
        devManifestUrl,
        seenRequests,
        fetcher,
      } = makeDualBranchFixture();

      // 1. Invalid ref or gitcode + non-default ref fails fast with zero network calls.
      const rtInvalid = path.join(tmpRoot, "rt-invalid");
      await assert.rejects(
        () => bootstrapEngine({ runtimeDir: rtInvalid, engineRef: "../evil", fetcher, env: {} }),
        (err: unknown) => err instanceof UpdateAppError && err.code === "POE2-INVALID-ARGS",
      );
      await assert.rejects(
        () =>
          bootstrapEngine({
            runtimeDir: rtInvalid,
            source: "gitcode",
            engineRef: "dev",
            fetcher,
            env: {},
          }),
        (err: unknown) => err instanceof UpdateAppError && err.code === "POE2-INVALID-ARGS",
      );
      assert.equal(seenRequests.length, 0);

      // 2. Bootstrap directly on dev branch.
      const rtDev = path.join(tmpRoot, "rt-dev");
      const devBoot = await bootstrapEngine({
        runtimeDir: rtDev,
        engineRef: "dev",
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [ptKp.publicKeyHex],
      });
      assert.equal(devBoot.state, STATE_UPDATED);
      assert.equal(devBoot.engineRef, "dev");
      assert.equal(
        fs.readFileSync(path.join(devBoot.engineDir, "PoE2", "Launch.lua"), "utf8"),
        devLaunch,
      );
      assert.equal(loadUpdateState(rtDev, {}).engineRef, "dev");
      assert.ok(seenRequests.some((r) => r.url === devManifestUrl && r.method === "HEAD"));
      assert.ok(seenRequests.some((r) => r.url.endsWith("/dev/src/Launch.lua")));
      assert.equal(
        seenRequests.some((r) => r.url === masterManifestUrl),
        false,
      );

      // 3. Steady check on dev sends If-None-Match: "etag-dev" and stays up_to_date.
      seenRequests.length = 0;
      const devSteady = await checkAndApplyUpdates({
        engineDir: devBoot.engineDir,
        runtimeDir: rtDev,
        engineRef: "dev",
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [ptKp.publicKeyHex],
      });
      assert.equal(devSteady.state, STATE_UP_TO_DATE);
      assert.equal(devSteady.engineRef, "dev");
      assert.equal(seenRequests.find((r) => r.url === devManifestUrl)?.inm, '"etag-dev"');

      // 4. checkOnly switching back to default (master) reports updateAvailable without mutating state.
      seenRequests.length = 0;
      const checkBack = await checkAndApplyUpdates({
        engineDir: devBoot.engineDir,
        runtimeDir: rtDev,
        checkOnly: true,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [ptKp.publicKeyHex],
      });
      assert.equal(checkBack.state, STATE_UP_TO_DATE);
      assert.equal(checkBack.updateAvailable, true);
      assert.equal(checkBack.engineRef, "dev");
      assert.equal(checkBack.remoteEngineRef, "master");
      assert.equal(seenRequests.find((r) => r.url === masterManifestUrl)?.inm, undefined);
      assert.equal(loadUpdateState(rtDev, {}).engineRef, "dev");

      // 5. Gate rollback when switching back to master preserves engineRef="dev" & ETag.
      const rbBack = await checkAndApplyUpdates({
        engineDir: devBoot.engineDir,
        runtimeDir: rtDev,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [ptKp.publicKeyHex],
        probeFn: () => ({ ok: false, error: "probe rejected master switch" }),
      });
      assert.equal(rbBack.state, STATE_DEGRADED_ROLLBACK);
      assert.equal(rbBack.rolledBack, true);
      assert.equal(rbBack.engineRef, "dev");
      assert.equal(rbBack.remoteEngineRef, "master");
      assert.equal(loadUpdateState(rtDev, {}).engineRef, "dev");
      assert.equal(loadUpdateState(rtDev, {}).pobManifestEtag, '"etag-dev"');
      assert.equal(
        fs.readFileSync(path.join(devBoot.engineDir, "PoE2", "Launch.lua"), "utf8"),
        devLaunch,
      );

      // 6. Apply switch back to default master succeeds even when version number is identical.
      seenRequests.length = 0;
      const backMaster = await checkAndApplyUpdates({
        engineDir: devBoot.engineDir,
        runtimeDir: rtDev,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [ptKp.publicKeyHex],
        probeFn: () => ({ ok: true, pobVersion: "0.25.0" }),
      });
      assert.equal(backMaster.state, STATE_UPDATED);
      assert.equal(backMaster.engineRef, "master");
      assert.equal(loadUpdateState(rtDev, {}).engineRef, "master");
      assert.equal(loadUpdateState(rtDev, {}).pobManifestEtag, '"etag-master"');
      assert.equal(seenRequests.find((r) => r.url === masterManifestUrl)?.inm, undefined);
      assert.equal(
        fs.readFileSync(path.join(devBoot.engineDir, "PoE2", "Launch.lua"), "utf8"),
        masterLaunch,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("switches across gitcode and github on explicit --source even when both use master", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cross-source-ref-"));
    try {
      const {
        ptKp,
        masterLaunch,
        masterManifestUrl,
        seenRequests,
        fetcher: ghFetcher,
      } = makeDualBranchFixture();
      const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
      const spkiDer = publicKey.export({ format: "der", type: "spki" });
      const pubB64 = spkiDer.subarray(spkiDer.length - 32).toString("base64");

      const gitcodeLaunch = "-- gitcode bundled launch\n";
      const gitcodeXml = makeManifestXml("0.25.0", "master", gitcodeLaunch);
      const engineZip = buildZip([
        { name: "PoE2/manifest.xml", content: gitcodeXml },
        { name: "PoE2/Launch.lua", content: gitcodeLaunch },
        { name: "PoE2/lua51.dll", content: "MZ" },
        { name: "PoE2/zlib1.dll", content: "MZ" },
      ]);
      const zhZip = buildZip([
        { name: "Data/bridge/bridge.lua", content: "-- bridge gitcode\n" },
        {
          name: POBTOOLS_META_FILENAME,
          content: JSON.stringify({
            pobToolsVersion: "1.9.0",
            pobToolsTag: "v1.9.0",
            dataVersion: "data-1.9.0",
          }),
        },
      ]);
      const sumsText =
        `${sha256(engineZip)}  ${POB2_ENGINE_BUNDLE_NAME}\n` +
        `${sha256(zhZip)}  ${POB2_ZH_PACK_BUNDLE_NAME}\n`;
      const sigText = `${crypto.sign(null, Buffer.from(sumsText, "utf8"), privateKey).toString("base64")}\n`;

      const gcChannelUrl = "https://gitcode.example/raw/main/bucket/pob2.json";
      const gcDownloadBase = "https://gitcode.example/releases/download";
      const seenGitCodeUrls: string[] = [];
      const combinedFetcher: HttpFetcher = async (url, init) => {
        if (url.startsWith("https://gitcode.example/")) {
          seenGitCodeUrls.push(url);
          if (url.startsWith(`${gcChannelUrl}?t=`)) {
            return {
              status: 200,
              url,
              headers: { "content-type": "application/json" },
              body: Buffer.from(JSON.stringify({ version: "0.2.0" }), "utf8"),
            };
          }
          if (url === `${gcDownloadBase}/poe2-v0.2.0/${SUMS_NAME}`) {
            return { status: 200, url, headers: {}, body: Buffer.from(sumsText, "utf8") };
          }
          if (url === `${gcDownloadBase}/poe2-v0.2.0/${SIG_NAME}`) {
            return { status: 200, url, headers: {}, body: Buffer.from(sigText, "utf8") };
          }
          if (url === `${gcDownloadBase}/poe2-v0.2.0/${POB2_ENGINE_BUNDLE_NAME}`) {
            return { status: 200, url, headers: {}, body: engineZip };
          }
          if (url === `${gcDownloadBase}/poe2-v0.2.0/${POB2_ZH_PACK_BUNDLE_NAME}`) {
            return { status: 200, url, headers: {}, body: zhZip };
          }
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        }
        return ghFetcher(url, init);
      };

      const rtDir = path.join(tmpRoot, "rt");
      const baseOpts = {
        runtimeDir: rtDir,
        fetcher: combinedFetcher,
        gitcodeChannelUrl: gcChannelUrl,
        gitcodeDownloadBase: gcDownloadBase,
        publicKeys: [pubB64],
        pobToolsPublicKeys: [ptKp.publicKeyHex],
        platform: "win32" as const,
        env: {},
      };

      // 1. Install from GitCode (records engineRef="master", source="gitcode").
      const gcInstall = await bootstrapEngine({ ...baseOpts, source: "gitcode" });
      assert.equal(gcInstall.state, STATE_UPDATED);
      assert.equal(gcInstall.source, "gitcode");
      assert.equal(gcInstall.engineRef, "master");
      const launchPath = path.join(gcInstall.engineDir, "PoE2", "Launch.lua");
      assert.equal(fs.readFileSync(launchPath, "utf8"), gitcodeLaunch);
      const localAfterGc = detectLocalVersions(gcInstall.engineDir, rtDir, { env: {} });
      assert.equal(localAfterGc.installedEngineRef, "master");
      assert.equal(localAfterGc.installedEngineSource, "gitcode");

      // 2. Same source + same ref and default auto cache reuse offline with zero network calls.
      seenRequests.length = 0;
      seenGitCodeUrls.length = 0;
      const gcReuse = await bootstrapEngine({
        ...baseOpts,
        source: "gitcode",
        engineRef: "master",
      });
      assert.equal(gcReuse.state, STATE_UP_TO_DATE);
      const autoReuse = await bootstrapEngine(baseOpts);
      assert.equal(autoReuse.state, STATE_UP_TO_DATE);
      assert.equal(seenRequests.length, 0);
      assert.equal(seenGitCodeUrls.length, 0);

      // 3. Explicit --source github --engine-ref master must switch rather than false-positive up_to_date.
      const ghSwitched = await bootstrapEngine({
        ...baseOpts,
        source: "github",
        engineRef: "master",
      });
      assert.equal(ghSwitched.state, STATE_UPDATED);
      assert.equal(ghSwitched.source, "github");
      assert.equal(ghSwitched.engineRef, "master");
      assert.ok(seenRequests.some((r) => r.url === masterManifestUrl));
      assert.equal(fs.readFileSync(launchPath, "utf8"), masterLaunch);
      const localAfterGh = detectLocalVersions(ghSwitched.engineDir, rtDir, { env: {} });
      assert.equal(localAfterGh.installedEngineRef, "master");
      assert.equal(localAfterGh.installedEngineSource, "github");

      // 4. Repeating --source github --engine-ref master reuses offline.
      seenRequests.length = 0;
      const ghReuse = await bootstrapEngine({
        ...baseOpts,
        source: "github",
        engineRef: "master",
      });
      assert.equal(ghReuse.state, STATE_UP_TO_DATE);
      assert.equal(seenRequests.length, 0);

      // 5. Legacy GitHub snapshot without a persisted source field still resolves as github.
      const legacyState = loadUpdateState(rtDir, {});
      delete legacyState.source;
      saveUpdateState(legacyState, rtDir, {});
      assert.equal(
        detectLocalVersions(ghSwitched.engineDir, rtDir, { env: {} }).installedEngineSource,
        "github",
      );
      const legacyGhReuse = await bootstrapEngine({
        ...baseOpts,
        source: "github",
        engineRef: "master",
      });
      assert.equal(legacyGhReuse.state, STATE_UP_TO_DATE);
      assert.equal(seenRequests.length, 0);

      // 6. Reverse switch: --source gitcode --engine-ref master switches from GitHub back to GitCode.
      seenGitCodeUrls.length = 0;
      const backToGc = await bootstrapEngine({
        ...baseOpts,
        source: "gitcode",
        engineRef: "master",
      });
      assert.equal(backToGc.state, STATE_UPDATED);
      assert.equal(backToGc.source, "gitcode");
      assert.ok(seenGitCodeUrls.length > 0);
      assert.equal(fs.readFileSync(launchPath, "utf8"), gitcodeLaunch);

      // 7. Legacy GitCode state file without engineRef still reuses on --source gitcode
      //    and switches on explicit --source github --engine-ref master.
      const legacyGcState = loadUpdateState(rtDir, {});
      delete legacyGcState.engineRef;
      saveUpdateState(legacyGcState, rtDir, {});
      const localLegacyGc = detectLocalVersions(backToGc.engineDir, rtDir, { env: {} });
      assert.equal(localLegacyGc.installedEngineRef, null);
      assert.equal(localLegacyGc.installedEngineSource, "gitcode");

      seenRequests.length = 0;
      seenGitCodeUrls.length = 0;
      const legacyGcReuse = await bootstrapEngine({ ...baseOpts, source: "gitcode" });
      assert.equal(legacyGcReuse.state, STATE_UP_TO_DATE);
      assert.equal(seenGitCodeUrls.length, 0);
      assert.equal(seenRequests.length, 0);

      const legacyGcToGh = await bootstrapEngine({
        ...baseOpts,
        source: "github",
        engineRef: "master",
      });
      assert.equal(legacyGcToGh.state, STATE_UPDATED);
      assert.equal(legacyGcToGh.source, "github");
      assert.ok(seenRequests.some((r) => r.url === masterManifestUrl));
      assert.equal(fs.readFileSync(launchPath, "utf8"), masterLaunch);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
