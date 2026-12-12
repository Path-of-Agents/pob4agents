// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  bootstrapEngine,
  checkAndApplyUpdates,
  detectLocalVersions,
  type HttpFetcher,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  SIG_NAME,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
  SUMS_NAME,
} from "@pob4agents/updater";
import { POB2_DOWNLOAD_BASE, UPSTREAM_PIN_FILENAME } from "../src/constants.js";
import { hasIncompleteLocalSlimFiles, parsePobManifest } from "../src/engine/manifest.js";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

const PIN_COMMIT = "dcfa74d121b8c4763270b2524bf000428176a774";
const PIN_VERSION = "0.25.0+dev.dcfa74d121b8";
const TREE_1_0_BODY = 'return { tree = "1_0", classes = {} }\n';
const TREE_0_5_BODY = 'return { tree = "0_5", classes = {} }\n';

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

function makeManifestXml(params: {
  readonly version: string;
  readonly branch: string;
  readonly launchBody: string;
  readonly treeVersions: ReadonlyArray<{ readonly ver: string; readonly body: string }>;
}): string {
  const dllBody = "MZ";
  const treeLines = params.treeVersions.map(
    (t) => `  <File name="TreeData/${t.ver}/tree.lua" part="tree" sha1="${sha1(t.body)}"/>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    `  <Version number="${params.version}" branch="${params.branch}" platform="win32"/>`,
    '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
    '  <Source part="tree" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
    '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/"/>',
    `  <File name="Launch.lua" part="program" sha1="${sha1(params.launchBody)}"/>`,
    ...treeLines,
    `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    "</PoBVersion>",
    "",
  ].join("\n");
}

function makePinJson(overrides: Readonly<Record<string, unknown>> = {}): string {
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      source: "pob4agents-archive",
      upstreamRepo: "PathOfBuildingCommunity/PathOfBuilding-PoE2",
      upstreamRef: PIN_COMMIT,
      upstreamBranch: "dev",
      baseManifestVersion: "0.25.0",
      latestTreeVersion: "1_0",
      ...overrides,
    },
    null,
    2,
  )}\n`;
}

function writePinnedEngineDir(
  engDir: string,
  options: {
    readonly version?: string | undefined;
    readonly branch?: string | undefined;
    readonly withPin?: boolean | undefined;
    readonly treeVersions?: ReadonlyArray<{ readonly ver: string; readonly body: string }>;
    readonly pobToolsVersion?: string | undefined;
    readonly dataVersion?: string | undefined;
  } = {},
): void {
  const poe2Dir = path.join(engDir, "PoE2");
  const version = options.version ?? PIN_VERSION;
  const branch = options.branch ?? "dev";
  const launchBody = `-- launch ${version}\n`;
  const treeVersions = options.treeVersions ?? [
    { ver: "0_5", body: TREE_0_5_BODY },
    { ver: "1_0", body: TREE_1_0_BODY },
  ];
  fs.mkdirSync(poe2Dir, { recursive: true });
  fs.writeFileSync(
    path.join(poe2Dir, "manifest.xml"),
    makeManifestXml({ version, branch, launchBody, treeVersions }),
    "utf8",
  );
  fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), launchBody, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), "MZ", "utf8");
  fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), "MZ", "utf8");
  for (const t of treeVersions) {
    const td = path.join(poe2Dir, "TreeData", t.ver);
    fs.mkdirSync(td, { recursive: true });
    fs.writeFileSync(path.join(td, "tree.lua"), t.body, "utf8");
  }
  if (options.withPin !== false) {
    fs.writeFileSync(path.join(poe2Dir, UPSTREAM_PIN_FILENAME), makePinJson(), "utf8");
  }
  const bridgeDir = path.join(engDir, "Data", "bridge");
  fs.mkdirSync(bridgeDir, { recursive: true });
  fs.writeFileSync(path.join(bridgeDir, "bridge.lua"), "-- bridge\n", "utf8");
  const zhDir = path.join(engDir, "Data", "poe2", "zh-rCN");
  fs.mkdirSync(zhDir, { recursive: true });
  fs.writeFileSync(path.join(zhDir, "gems.json"), '{"v":"old"}\n', "utf8");
  const ptVer = options.pobToolsVersion ?? "1.8.16";
  const dataVer = options.dataVersion ?? "data-29";
  fs.writeFileSync(
    path.join(engDir, "Data", "translations_version.json"),
    JSON.stringify({ dataVersion: dataVer }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(engDir, ".pobtools_poe2_version.json"),
    JSON.stringify({ pobToolsVersion: ptVer, pobToolsTag: `v${ptVer}`, dataVersion: dataVer }),
    "utf8",
  );
}

interface RemoteFixture {
  readonly version: string;
  readonly launchBody: string;
  readonly treeVersions: ReadonlyArray<{ readonly ver: string; readonly body: string }>;
  readonly toolsVersion: string;
  readonly dataTag: string;
}

function makeGithubFetcher(
  kp: ReturnType<typeof makePobToolsTestKeypair>,
  remote: RemoteFixture,
  seenUrls: string[],
): HttpFetcher {
  const manifestXml = makeManifestXml({
    version: remote.version,
    branch: "master",
    launchBody: remote.launchBody,
    treeVersions: remote.treeVersions,
  });
  const tag = `v${remote.toolsVersion}`;
  const appZipName = `PobTools-update-${remote.toolsVersion}.zip`;
  const dataZipName = `PobTools-datav2-${remote.dataTag}.zip`;
  const appZip = buildZip([
    {
      name: `PobTools-${remote.toolsVersion}/Data/bridge/bridge.lua`,
      content: `-- bridge ${tag}\n`,
    },
  ]);
  const dataZip = buildZip([
    {
      name: "Data/poe2/zh-rCN/gems.json",
      content: JSON.stringify({ dataTag: remote.dataTag, version: remote.toolsVersion }),
    },
    {
      name: "Data/translations_version.json",
      content: JSON.stringify({ dataVersion: remote.dataTag }),
    },
  ]);
  const appManifest = JSON.stringify({
    schema: 1,
    repo: "Hsiung-Shao/PobTools-zh",
    tag,
    line: "app",
    version: remote.toolsVersion,
    dataTag: remote.dataTag,
    assets: [{ name: appZipName, sha256: sha256(appZip) }],
  });
  const dataManifest = JSON.stringify({
    schema: 1,
    repo: "Hsiung-Shao/PobTools-zh",
    tag: remote.dataTag,
    line: "data",
    minApp: "1.8.0",
    assets: [{ name: dataZipName, sha256: sha256(dataZip) }],
  });
  const appSig = kp.sign(appManifest);
  const dataSig = kp.sign(dataManifest);

  return async (url, init) => {
    seenUrls.push(url);
    if (url === POB2_MANIFEST_URL) {
      if (init?.method === "HEAD") {
        return { status: 200, url, headers: {}, body: new Uint8Array() };
      }
      return {
        status: 200,
        url,
        headers: { etag: `"etag-${remote.version}"` },
        body: Buffer.from(manifestXml, "utf8"),
      };
    }
    if (url.endsWith("/master/src/Launch.lua")) {
      return { status: 200, url, headers: {}, body: Buffer.from(remote.launchBody, "utf8") };
    }
    for (const t of remote.treeVersions) {
      if (url.endsWith(`/master/src/TreeData/${t.ver}/tree.lua`)) {
        return { status: 200, url, headers: {}, body: Buffer.from(t.body, "utf8") };
      }
    }
    if (url.endsWith("/runtime/lua51.dll") || url.endsWith("/runtime/zlib1.dll")) {
      return { status: 200, url, headers: {}, body: Buffer.from("MZ", "utf8") };
    }
    if (url === POBTOOLS_LATEST_URL) {
      return {
        status: 302,
        url,
        headers: { location: `https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/${tag}` },
        body: new Uint8Array(),
      };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/${tag}/PobTools-manifest-${tag}.json`) {
      return { status: 200, url, headers: {}, body: Buffer.from(appManifest, "utf8") };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/${tag}/PobTools-manifest-${tag}.json.sig`) {
      return { status: 200, url, headers: {}, body: Buffer.from(appSig, "utf8") };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/${tag}/${appZipName}`) {
      return { status: 200, url, headers: {}, body: appZip };
    }
    if (
      url === `${POBTOOLS_DOWNLOAD_BASE}/${remote.dataTag}/PobTools-manifest-${remote.dataTag}.json`
    ) {
      return { status: 200, url, headers: {}, body: Buffer.from(dataManifest, "utf8") };
    }
    if (
      url ===
      `${POBTOOLS_DOWNLOAD_BASE}/${remote.dataTag}/PobTools-manifest-${remote.dataTag}.json.sig`
    ) {
      return { status: 200, url, headers: {}, body: Buffer.from(dataSig, "utf8") };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/${remote.dataTag}/${dataZipName}`) {
      return { status: 200, url, headers: {}, body: dataZip };
    }
    return { status: 404, url, headers: {}, body: new Uint8Array() };
  };
}

describe("engine downgrade guard against stale upstream master", () => {
  it("blocks master 0.25.0 from overwriting or deleting a 1.0 archive-pinned engine", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dg-block-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      writePinnedEngineDir(engDir);
      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const fetcher = makeGithubFetcher(
        kp,
        {
          version: "0.25.0",
          launchBody: "-- old master 0.25.0\n",
          treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
          toolsVersion: "1.8.16",
          dataTag: "data-29",
        },
        seen,
      );

      const snap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher,
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });

      assert.equal(snap.state, STATE_UP_TO_DATE);
      assert.equal(snap.updateAvailable, false);
      assert.equal(snap.engineDowngradeBlocked, true);
      assert.ok(snap.engineUpdateSkippedReason?.includes("Blocked engine downgrade"));
      assert.equal(snap.localPobVersion, PIN_VERSION);
      assert.equal(snap.upstreamCommit, PIN_COMMIT);
      assert.equal(snap.latestTreeVersion, "1_0");
      assert.equal(snap.pobFilesChanged, 0);
      assert.equal(snap.pobFilesDeleted, 0);
      // Zero upstream engine file downloads; TreeData/1_0/tree.lua and pin file remain untouched.
      assert.equal(
        seen.some((u) => u.includes("/master/src/") || u.includes("/master/runtime/")),
        false,
      );
      assert.equal(
        fs.readFileSync(path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua"), "utf8"),
        TREE_1_0_BODY,
      );
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("blocks tree-era regression even when remote semver is higher (0.25.1 with only 0_5 tree)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dg-tree-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      writePinnedEngineDir(engDir);
      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const fetcher = makeGithubFetcher(
        kp,
        {
          version: "0.25.1",
          launchBody: "-- hotfix 0.25.1\n",
          treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
          toolsVersion: "1.8.16",
          dataTag: "data-29",
        },
        seen,
      );

      const snap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher,
        pobToolsPublicKeys: [kp.publicKeyHex],
      });

      assert.equal(snap.state, STATE_UP_TO_DATE);
      assert.equal(snap.engineDowngradeBlocked, true);
      assert.match(snap.engineUpdateSkippedReason ?? "", /TreeData\/1_0\/tree\.lua/);
      assert.equal(
        seen.some((u) => u.includes("/master/src/")),
        false,
      );
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua")), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("blocks strict semver downgrade (local 0.26.0 vs remote 0.25.0) even without pin metadata", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dg-semver-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      writePinnedEngineDir(engDir, {
        version: "0.26.0",
        branch: "master",
        withPin: false,
        treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
      });
      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const fetcher = makeGithubFetcher(
        kp,
        {
          version: "0.25.0",
          launchBody: "-- older 0.25.0\n",
          treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
          toolsVersion: "1.8.16",
          dataTag: "data-29",
        },
        seen,
      );

      const snap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher,
        pobToolsPublicKeys: [kp.publicKeyHex],
      });

      assert.equal(snap.state, STATE_UP_TO_DATE);
      assert.equal(snap.engineDowngradeBlocked, true);
      assert.match(snap.engineUpdateSkippedReason ?? "", /older than local PoB2 \(0\.26\.0\)/);
      assert.equal(
        seen.some((u) => u.includes("/master/src/")),
        false,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("still applies PobTools-zh updates while keeping the 1.0 pinned engine protected", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dg-zh-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      writePinnedEngineDir(engDir, { pobToolsVersion: "1.8.16", dataVersion: "data-29" });
      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const fetcher = makeGithubFetcher(
        kp,
        {
          version: "0.25.0",
          launchBody: "-- stale master\n",
          treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
          toolsVersion: "1.9.0",
          dataTag: "data-30",
        },
        seen,
      );

      const snap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher,
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });

      assert.equal(snap.state, STATE_UPDATED);
      assert.equal(snap.engineDowngradeBlocked, true);
      assert.ok(snap.engineUpdateSkippedReason?.includes("Blocked engine downgrade"));
      assert.equal(snap.localPobVersion, PIN_VERSION);
      assert.equal(snap.pobToolsVersion, "1.9.0");
      assert.equal(snap.dataVersion, "data-30");
      assert.equal(snap.pobToolsUpdateStatus, "updated");
      assert.equal(snap.deletedFilesCount, 0);
      assert.equal(
        seen.some((u) => u.includes("/master/src/") || u.includes("/master/runtime/")),
        false,
      );
      assert.equal(
        fs.readFileSync(path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua"), "utf8"),
        TREE_1_0_BODY,
      );
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), true);
      assert.match(
        fs.readFileSync(path.join(engDir, "Data", "poe2", "zh-rCN", "gems.json"), "utf8"),
        /"data-30"/,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("auto-unblocks and upgrades cleanly when master ships official 0.26.0 with TreeData/1_0", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dg-unblock-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      writePinnedEngineDir(engDir);
      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const officialTree = 'return { tree = "1_0_official" }\n';
      const fetcher = makeGithubFetcher(
        kp,
        {
          version: "0.26.0",
          launchBody: "-- official 0.26.0\n",
          treeVersions: [
            { ver: "0_5", body: TREE_0_5_BODY },
            { ver: "1_0", body: officialTree },
          ],
          toolsVersion: "1.8.16",
          dataTag: "data-29",
        },
        seen,
      );

      const snap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher,
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });

      assert.equal(snap.state, STATE_UPDATED);
      assert.equal(snap.engineDowngradeBlocked, undefined);
      assert.equal(snap.localPobVersion, "0.26.0");
      assert.equal(snap.latestTreeVersion, "1_0");
      assert.equal(
        fs.readFileSync(path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua"), "utf8"),
        officialTree,
      );
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("allows explicit override via force: true or engineRef: 'master'", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dg-escape-"));
    try {
      const kp = makePobToolsTestKeypair();
      for (const mode of ["force", "engineRef"] as const) {
        const rtDir = path.join(tmp, `rt-${mode}`);
        const engDir = path.join(rtDir, "engine");
        writePinnedEngineDir(engDir);
        const seen: string[] = [];
        const fetcher = makeGithubFetcher(
          kp,
          {
            version: "0.25.0",
            launchBody: `-- master override ${mode}\n`,
            treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
            toolsVersion: "1.8.16",
            dataTag: "data-29",
          },
          seen,
        );

        const snap = await checkAndApplyUpdates({
          engineDir: engDir,
          runtimeDir: rtDir,
          platform: "win32",
          env: {},
          fetcher,
          pobToolsPublicKeys: [kp.publicKeyHex],
          probeFn: () => ({ ok: true }),
          ...(mode === "force" ? { force: true } : { engineRef: "master" }),
        });

        assert.equal(snap.state, STATE_UPDATED);
        assert.equal(snap.engineDowngradeBlocked, undefined);
        assert.equal(snap.localPobVersion, "0.25.0");
        assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), false);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preserves .pob2_upstream_pin.json across offline --from-dir seed and protects subsequent updates", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dg-seed-"));
    try {
      const seedDir = path.join(tmp, "seed");
      writePinnedEngineDir(seedDir);
      const rtDir = path.join(tmp, "rt");
      const targetDir = path.join(rtDir, "engine");

      const bootSnap = await bootstrapEngine({
        targetDir,
        runtimeDir: rtDir,
        fromDir: seedDir,
        platform: "win32",
        env: {},
        probeFn: () => ({ ok: true }),
      });

      assert.equal(bootSnap.state, STATE_UPDATED);
      assert.equal(bootSnap.upstreamCommit, PIN_COMMIT);
      assert.equal(bootSnap.latestTreeVersion, "1_0");
      assert.equal(fs.existsSync(path.join(targetDir, "PoE2", UPSTREAM_PIN_FILENAME)), true);

      const detected = detectLocalVersions(targetDir, rtDir, { env: {} });
      assert.equal(detected.upstreamCommit, PIN_COMMIT);
      assert.equal(detected.latestTreeVersion, "1_0");

      // Legacy user who seeded 0.2.0 1.0 bundle then runs default `pob2 update` is protected.
      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const updSnap = await checkAndApplyUpdates({
        engineDir: targetDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher: makeGithubFetcher(
          kp,
          {
            version: "0.25.0",
            launchBody: "-- master 0.25.0\n",
            treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
            toolsVersion: "1.8.16",
            dataTag: "data-29",
          },
          seen,
        ),
        pobToolsPublicKeys: [kp.publicKeyHex],
      });

      assert.equal(updSnap.state, STATE_UP_TO_DATE);
      assert.equal(updSnap.engineDowngradeBlocked, true);
      assert.equal(
        fs.existsSync(path.join(targetDir, "PoE2", "TreeData", "1_0", "tree.lua")),
        true,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports signed GitHub release dual bundles via releaseTag and shields legacy upgrades from master 0.25.0", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dg-gh-bundle-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      // Start as legacy 0.24.0 user on master.
      writePinnedEngineDir(engDir, {
        version: "0.24.0",
        branch: "master",
        withPin: false,
        treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
      });

      const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
      const rawPub = publicKey
        .export({ format: "der", type: "spki" })
        .subarray(-32)
        .toString("base64");
      const engManifest = makeManifestXml({
        version: PIN_VERSION,
        branch: "dev",
        launchBody: "-- launch 1.0\n",
        treeVersions: [
          { ver: "0_5", body: TREE_0_5_BODY },
          { ver: "1_0", body: TREE_1_0_BODY },
        ],
      });
      const engZip = buildZip([
        { name: "PoE2/manifest.xml", content: engManifest },
        { name: `PoE2/${UPSTREAM_PIN_FILENAME}`, content: makePinJson() },
        { name: "PoE2/Launch.lua", content: "-- launch 1.0\n" },
        { name: "PoE2/lua51.dll", content: "MZ" },
        { name: "PoE2/zlib1.dll", content: "MZ" },
        { name: "PoE2/TreeData/0_5/tree.lua", content: TREE_0_5_BODY },
        { name: "PoE2/TreeData/1_0/tree.lua", content: TREE_1_0_BODY },
      ]);
      const zhZip = buildZip([
        { name: "Data/bridge/bridge.lua", content: "-- bridge 1.8.16\n" },
        {
          name: "Data/translations_version.json",
          content: JSON.stringify({ dataVersion: "data-29" }),
        },
        {
          name: ".pobtools_poe2_version.json",
          content: JSON.stringify({
            pobToolsVersion: "1.8.16",
            pobToolsTag: "v1.8.16",
            dataVersion: "data-29",
          }),
        },
      ]);
      const sumsText = `${sha256(engZip)}  pob2-engine.zip\n${sha256(zhZip)}  pob2-zh-pack.zip\n`;
      const sigB64 = crypto
        .sign(null, Buffer.from(sumsText, "utf8"), privateKey)
        .toString("base64");
      const tag = "poe2-v0.2.0";

      const bundleFetcher: HttpFetcher = async (url) => {
        if (url === `${POB2_DOWNLOAD_BASE}/${tag}/${SUMS_NAME}`) {
          return { status: 200, url, headers: {}, body: Buffer.from(sumsText, "utf8") };
        }
        if (url === `${POB2_DOWNLOAD_BASE}/${tag}/${SIG_NAME}`) {
          return { status: 200, url, headers: {}, body: Buffer.from(sigB64, "utf8") };
        }
        if (url === `${POB2_DOWNLOAD_BASE}/${tag}/pob2-engine.zip`) {
          return { status: 200, url, headers: {}, body: engZip };
        }
        if (url === `${POB2_DOWNLOAD_BASE}/${tag}/pob2-zh-pack.zip`) {
          return { status: 200, url, headers: {}, body: zhZip };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const upgraded = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        source: "github",
        releaseTag: tag,
        platform: "win32",
        env: {},
        fetcher: bundleFetcher,
        publicKeys: [rawPub],
        probeFn: () => ({ ok: true }),
      });

      assert.equal(upgraded.state, STATE_UPDATED);
      assert.equal(upgraded.source, "github");
      assert.equal(upgraded.releaseTag, tag);
      assert.equal(upgraded.localPobVersion, PIN_VERSION);
      assert.equal(upgraded.upstreamCommit, PIN_COMMIT);
      assert.equal(upgraded.latestTreeVersion, "1_0");
      assert.equal(upgraded.signatureVerified, true);

      // Next default `pob2 update` (no releaseTag) against master 0.25.0 must NOT downgrade.
      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const guarded = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        source: "github",
        platform: "win32",
        env: {},
        fetcher: makeGithubFetcher(
          kp,
          {
            version: "0.25.0",
            launchBody: "-- master 0.25.0\n",
            treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
            toolsVersion: "1.8.16",
            dataTag: "data-29",
          },
          seen,
        ),
        pobToolsPublicKeys: [kp.publicKeyHex],
      });

      assert.equal(guarded.state, STATE_UP_TO_DATE);
      assert.equal(guarded.engineDowngradeBlocked, true);
      assert.equal(guarded.localPobVersion, PIN_VERSION);
      assert.equal(
        seen.some((u) => u.includes("/master/src/")),
        false,
      );
      assert.equal(
        fs.readFileSync(path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua"), "utf8"),
        TREE_1_0_BODY,
      );

      // POB2_USE_RELEASE_BUNDLES=0 overrides useReleaseBundles: true and still routes to master with downgrade guard active.
      seen.length = 0;
      const envDisabled = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        source: "github",
        useReleaseBundles: true,
        platform: "win32",
        env: { POB2_USE_RELEASE_BUNDLES: "0" },
        fetcher: makeGithubFetcher(
          kp,
          {
            version: "0.25.0",
            launchBody: "-- master 0.25.0\n",
            treeVersions: [{ ver: "0_5", body: TREE_0_5_BODY }],
            toolsVersion: "1.8.16",
            dataTag: "data-29",
          },
          seen,
        ),
        pobToolsPublicKeys: [kp.publicKeyHex],
      });

      assert.equal(envDisabled.state, STATE_UP_TO_DATE);
      assert.equal(envDisabled.engineDowngradeBlocked, true);
      assert.equal(envDisabled.localPobVersion, PIN_VERSION);
      assert.ok(seen.includes(POB2_MANIFEST_URL));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("replaces corrupted TreeData/0_5/tree.lua when upgrading from poe2-v0.2.0 to poe2-v0.2.1 signed bundle", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-dg-05-heal-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      const corrupted05 = 'return { tree = "corrupted_1_0_in_0_5" }\n';
      const clean05 = 'return { tree = "0_5_clean_b9e4a10212" }\n';
      const nextCommit = "63297b17c6e29e346ce0db3cccc4a8b1691f0991";
      const nextVersion = "0.25.0+dev.63297b17c6e2";

      writePinnedEngineDir(engDir, {
        version: PIN_VERSION,
        branch: "dev",
        withPin: true,
        treeVersions: [
          { ver: "0_5", body: corrupted05 },
          { ver: "1_0", body: TREE_1_0_BODY },
        ],
      });
      fs.mkdirSync(rtDir, { recursive: true });
      fs.writeFileSync(
        path.join(rtDir, "update_state.json"),
        JSON.stringify({
          game: "poe2",
          state: STATE_UPDATED,
          source: "github",
          releaseTag: "poe2-v0.2.0",
          localPobVersion: PIN_VERSION,
          upstreamCommit: PIN_COMMIT,
          latestTreeVersion: "1_0",
          engineBundleSha256: "a".repeat(64),
          zhPackBundleSha256: "b".repeat(64),
        }),
        "utf8",
      );

      const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
      const rawPub = publicKey
        .export({ format: "der", type: "spki" })
        .subarray(-32)
        .toString("base64");
      const engManifest = makeManifestXml({
        version: nextVersion,
        branch: "dev",
        launchBody: "-- launch 0.2.1\n",
        treeVersions: [
          { ver: "0_5", body: clean05 },
          { ver: "1_0", body: TREE_1_0_BODY },
        ],
      });
      const nextPinJson = JSON.stringify({
        schemaVersion: 1,
        source: "pob4agents-archive",
        upstreamRepo: "PathOfBuildingCommunity/PathOfBuilding-PoE2",
        upstreamRef: nextCommit,
        upstreamBranch: "dev",
        baseManifestVersion: "0.25.0",
        latestTreeVersion: "1_0",
      });
      const engZip = buildZip([
        { name: "PoE2/manifest.xml", content: engManifest },
        { name: `PoE2/${UPSTREAM_PIN_FILENAME}`, content: nextPinJson },
        { name: "PoE2/Launch.lua", content: "-- launch 0.2.1\n" },
        { name: "PoE2/lua51.dll", content: "MZ" },
        { name: "PoE2/zlib1.dll", content: "MZ" },
        { name: "PoE2/TreeData/0_5/tree.lua", content: clean05 },
        { name: "PoE2/TreeData/1_0/tree.lua", content: TREE_1_0_BODY },
      ]);
      const zhZip = buildZip([
        { name: "Data/bridge/bridge.lua", content: "-- bridge 1.8.16\n" },
        {
          name: "Data/translations_version.json",
          content: JSON.stringify({ dataVersion: "data-29" }),
        },
        {
          name: ".pobtools_poe2_version.json",
          content: JSON.stringify({
            pobToolsVersion: "1.8.16",
            pobToolsTag: "v1.8.16",
            dataVersion: "data-29",
          }),
        },
      ]);
      const sumsText = `${sha256(engZip)}  pob2-engine.zip\n${sha256(zhZip)}  pob2-zh-pack.zip\n`;
      const sigB64 = crypto
        .sign(null, Buffer.from(sumsText, "utf8"), privateKey)
        .toString("base64");
      const nextTag = "poe2-v0.2.1";

      const fetcher: HttpFetcher = async (url) => {
        if (url === `${POB2_DOWNLOAD_BASE}/${nextTag}/${SUMS_NAME}`) {
          return { status: 200, url, headers: {}, body: Buffer.from(sumsText, "utf8") };
        }
        if (url === `${POB2_DOWNLOAD_BASE}/${nextTag}/${SIG_NAME}`) {
          return { status: 200, url, headers: {}, body: Buffer.from(sigB64, "utf8") };
        }
        if (url === `${POB2_DOWNLOAD_BASE}/${nextTag}/pob2-engine.zip`) {
          return { status: 200, url, headers: {}, body: engZip };
        }
        if (url === `${POB2_DOWNLOAD_BASE}/${nextTag}/pob2-zh-pack.zip`) {
          return { status: 200, url, headers: {}, body: zhZip };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const upgraded = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        source: "github",
        releaseTag: nextTag,
        platform: "win32",
        env: {},
        fetcher,
        publicKeys: [rawPub],
        probeFn: () => ({ ok: true }),
      });

      assert.equal(upgraded.state, STATE_UPDATED);
      assert.equal(upgraded.releaseTag, nextTag);
      assert.equal(upgraded.localPobVersion, nextVersion);
      assert.equal(upgraded.upstreamCommit, nextCommit);
      assert.equal(
        fs.readFileSync(path.join(engDir, "PoE2", "TreeData", "0_5", "tree.lua"), "utf8"),
        clean05,
      );
      const diskManifest = parsePobManifest(
        fs.readFileSync(path.join(engDir, "PoE2", "manifest.xml"), "utf8"),
        { includeWin32Runtime: true, slim: true },
      );
      assert.equal(diskManifest.files["TreeData/0_5/tree.lua"]?.sha1, sha1(clean05));
      assert.equal(
        hasIncompleteLocalSlimFiles(path.join(engDir, "PoE2"), { includeWin32Runtime: true }),
        false,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
