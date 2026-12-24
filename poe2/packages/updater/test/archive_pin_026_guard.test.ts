// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  checkAndApplyUpdates,
  type HttpFetcher,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "@pob4agents/updater";
import { UPSTREAM_PIN_FILENAME } from "../src/constants.js";
import { hasIncompleteLocalSlimFiles, parsePobManifest } from "../src/engine/manifest.js";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

const PIN_026_COMMIT = "3d6df1a6600976d50131baa5698e606f31e51db5";
const PIN_026_VERSION = "0.26.0+dev.3d6df1a66009";
const PIN_025_COMMIT = "78a76495ca758f3422f5e31293c8046677f62174";
const PIN_025_VERSION = "0.25.0+dev.78a76495ca75";
const TREE_0_5_BODY = 'return { tree = "0_5", classes = {} }\n';
const TREE_1_0_BODY = 'return { tree = "1_0", classes = {} }\n';
const DISPLAY_MODS_BODY = 'return { ["Spear"] = { ["Grants Skill: Spear Throw"] = {} } }\n';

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

/**
 * Mirrors upstream PoB2 `manifest.xml` (`v0.26.0` style: `<Version number="..." />`
 * omitting `branch`/`platform`, plus `Data/CharacterSkillDisplayMods.lua`).
 */
function makeOfficialManifestXml(params: {
  readonly version: string;
  readonly launchBody: string;
  readonly displayModsBody: string;
  readonly tree10Body: string;
}): string {
  const dllBody = "MZ";
  return [
    "<?xml version='1.0' encoding='UTF-8'?>",
    "<PoBVersion>",
    `\t<Version number="${params.version}" />`,
    '\t<Source part="default" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/" />',
    '\t<Source part="runtime" platform="win32" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/" />',
    '\t<Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/" />',
    '\t<Source part="tree" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/" />',
    `\t<File name="Launch.lua" part="program" sha1="${sha1(params.launchBody)}" />`,
    `\t<File name="Data/CharacterSkillDisplayMods.lua" part="program" sha1="${sha1(params.displayModsBody)}" />`,
    `\t<File name="TreeData/0_5/tree.lua" part="tree" sha1="${sha1(TREE_0_5_BODY)}" />`,
    `\t<File name="TreeData/1_0/tree.lua" part="tree" sha1="${sha1(params.tree10Body)}" />`,
    `\t<File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}" />`,
    `\t<File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}" />`,
    "</PoBVersion>",
    "",
  ].join("\n");
}

function seedPinnedEngine(
  engDir: string,
  params: {
    readonly version: string;
    readonly baseManifestVersion: string;
    readonly commit: string;
    readonly branch: string;
    readonly includeDisplayMods: boolean;
  },
): void {
  const poe2Dir = path.join(engDir, "PoE2");
  const launchBody = `-- launch ${params.version}\n`;
  fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_5"), { recursive: true });
  fs.mkdirSync(path.join(poe2Dir, "TreeData", "1_0"), { recursive: true });
  if (params.includeDisplayMods) {
    fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
    fs.writeFileSync(
      path.join(poe2Dir, "Data", "CharacterSkillDisplayMods.lua"),
      DISPLAY_MODS_BODY,
      "utf8",
    );
  }
  const displayEntry = params.includeDisplayMods
    ? `  <File name="Data/CharacterSkillDisplayMods.lua" part="program" sha1="${sha1(DISPLAY_MODS_BODY)}" />\n`
    : "";
  const localManifest = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    `  <Version number="${params.version}" branch="${params.branch}" platform="win32" commit="${params.commit}" source="pob4agents-archive" latestTreeVersion="1_0" />`,
    '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/" />',
    '  <Source part="tree" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/" />',
    '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/" />',
    `  <File name="Launch.lua" part="program" sha1="${sha1(launchBody)}" />`,
    `${displayEntry}  <File name="TreeData/0_5/tree.lua" part="tree" sha1="${sha1(TREE_0_5_BODY)}" />`,
    `  <File name="TreeData/1_0/tree.lua" part="tree" sha1="${sha1(TREE_1_0_BODY)}" />`,
    `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1("MZ")}" />`,
    `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1("MZ")}" />`,
    "</PoBVersion>",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), localManifest, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), launchBody, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), "MZ", "utf8");
  fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), "MZ", "utf8");
  fs.writeFileSync(path.join(poe2Dir, "TreeData", "0_5", "tree.lua"), TREE_0_5_BODY, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "TreeData", "1_0", "tree.lua"), TREE_1_0_BODY, "utf8");
  fs.writeFileSync(
    path.join(poe2Dir, UPSTREAM_PIN_FILENAME),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        source: "pob4agents-archive",
        upstreamRepo: "PathOfBuildingCommunity/PathOfBuilding-PoE2",
        upstreamRef: params.commit,
        upstreamBranch: params.branch,
        baseManifestVersion: params.baseManifestVersion,
        latestTreeVersion: "1_0",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });
  fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
  fs.mkdirSync(path.join(engDir, "Data", "poe2", "zh-rCN"), { recursive: true });
  fs.writeFileSync(path.join(engDir, "Data", "poe2", "zh-rCN", "gems.json"), '{"v":"old"}\n');
  fs.writeFileSync(
    path.join(engDir, "Data", "translations_version.json"),
    JSON.stringify({ dataVersion: "data-29" }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(engDir, ".pobtools_poe2_version.json"),
    JSON.stringify({ pobToolsVersion: "1.8.16", pobToolsTag: "v1.8.16", dataVersion: "data-29" }),
    "utf8",
  );
}

function makeRemoteFetcher(
  kp: ReturnType<typeof makePobToolsTestKeypair>,
  remote: {
    readonly version: string;
    readonly launchBody: string;
    readonly displayModsBody: string;
    readonly tree10Body: string;
    readonly toolsVersion: string;
    readonly dataTag: string;
  },
  seenUrls: string[],
): HttpFetcher {
  const manifestXml = makeOfficialManifestXml(remote);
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
    { name: "Data/poe2/zh-rCN/gems.json", content: JSON.stringify({ dataTag: remote.dataTag }) },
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

  return async (url) => {
    seenUrls.push(url);
    if (url === POB2_MANIFEST_URL) {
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
    if (url.endsWith("/master/src/Data/CharacterSkillDisplayMods.lua")) {
      return { status: 200, url, headers: {}, body: Buffer.from(remote.displayModsBody, "utf8") };
    }
    if (url.endsWith("/master/src/TreeData/0_5/tree.lua")) {
      return { status: 200, url, headers: {}, body: Buffer.from(TREE_0_5_BODY, "utf8") };
    }
    if (url.endsWith("/master/src/TreeData/1_0/tree.lua")) {
      return { status: 200, url, headers: {}, body: Buffer.from(remote.tree10Body, "utf8") };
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

describe("0.26.0 archive pin protection and manifest compatibility", () => {
  it("protects 0.26.0+dev archive pin against same-version master 0.26.0 while allowing PobTools-zh updates", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pin026-guard-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      seedPinnedEngine(engDir, {
        version: PIN_026_VERSION,
        baseManifestVersion: "0.26.0",
        commit: PIN_026_COMMIT,
        branch: "master",
        includeDisplayMods: true,
      });

      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const sameVersionSnap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher: makeRemoteFetcher(
          kp,
          {
            version: "0.26.0",
            launchBody: "-- official master 0.26.0\n",
            displayModsBody: DISPLAY_MODS_BODY,
            tree10Body: TREE_1_0_BODY,
            toolsVersion: "1.8.16",
            dataTag: "data-29",
          },
          seen,
        ),
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });

      assert.equal(sameVersionSnap.state, STATE_UP_TO_DATE);
      assert.equal(sameVersionSnap.updateAvailable, false);
      assert.equal(sameVersionSnap.engineDowngradeBlocked, true);
      assert.match(
        sameVersionSnap.engineUpdateSkippedReason ?? "",
        /base 0\.26\.0.*master \(0\.26\.0\)/,
      );
      assert.equal(sameVersionSnap.localPobVersion, PIN_026_VERSION);
      assert.equal(sameVersionSnap.upstreamCommit, PIN_026_COMMIT);
      assert.equal(sameVersionSnap.pobFilesChanged, 0);
      assert.equal(
        seen.some((u) => u.includes("/master/src/") || u.includes("/master/runtime/")),
        false,
      );
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), true);

      // PobTools-zh update still applies while 0.26.0+dev pin stays intact.
      seen.length = 0;
      const zhOnlySnap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher: makeRemoteFetcher(
          kp,
          {
            version: "0.26.0",
            launchBody: "-- official master 0.26.0\n",
            displayModsBody: DISPLAY_MODS_BODY,
            tree10Body: TREE_1_0_BODY,
            toolsVersion: "1.9.0",
            dataTag: "data-30",
          },
          seen,
        ),
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });
      assert.equal(zhOnlySnap.state, STATE_UPDATED);
      assert.equal(zhOnlySnap.engineDowngradeBlocked, true);
      assert.equal(zhOnlySnap.localPobVersion, PIN_026_VERSION);
      assert.equal(zhOnlySnap.dataVersion, "data-30");
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), true);
      assert.equal(
        seen.some((u) => u.includes("/master/src/") || u.includes("/master/runtime/")),
        false,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("auto-unblocks 0.26.0+dev pin when master ships 0.26.1 with TreeData/1_0 and CharacterSkillDisplayMods.lua", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pin026-unblock-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      seedPinnedEngine(engDir, {
        version: PIN_026_VERSION,
        baseManifestVersion: "0.26.0",
        commit: PIN_026_COMMIT,
        branch: "master",
        includeDisplayMods: true,
      });

      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const nextDisplayMods =
        'return { ["Spear"] = { ["Grants Skill: Spear Throw"] = { v = 2 } } }\n';
      const snap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher: makeRemoteFetcher(
          kp,
          {
            version: "0.26.1",
            launchBody: "-- official master 0.26.1\n",
            displayModsBody: nextDisplayMods,
            tree10Body: TREE_1_0_BODY,
            toolsVersion: "1.8.16",
            dataTag: "data-29",
          },
          seen,
        ),
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });

      assert.equal(snap.state, STATE_UPDATED);
      assert.equal(snap.engineDowngradeBlocked, undefined);
      assert.equal(snap.localPobVersion, "0.26.1");
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), false);
      assert.equal(
        fs.readFileSync(path.join(engDir, "PoE2", "Data", "CharacterSkillDisplayMods.lua"), "utf8"),
        nextDisplayMods,
      );
      assert.equal(
        hasIncompleteLocalSlimFiles(path.join(engDir, "PoE2"), { includeWin32Runtime: true }),
        false,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("upgrades 0.25.0+dev pin to official master 0.26.0 and retains Data/CharacterSkillDisplayMods.lua in slim mode", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pin025-to-026-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      seedPinnedEngine(engDir, {
        version: PIN_025_VERSION,
        baseManifestVersion: "0.25.0",
        commit: PIN_025_COMMIT,
        branch: "dev",
        includeDisplayMods: false,
      });

      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const snap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher: makeRemoteFetcher(
          kp,
          {
            version: "0.26.0",
            launchBody: "-- official master 0.26.0\n",
            displayModsBody: DISPLAY_MODS_BODY,
            tree10Body: TREE_1_0_BODY,
            toolsVersion: "1.8.16",
            dataTag: "data-29",
          },
          seen,
        ),
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });

      assert.equal(snap.state, STATE_UPDATED);
      assert.equal(snap.engineDowngradeBlocked, undefined);
      assert.equal(snap.localPobVersion, "0.26.0");
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), false);
      assert.equal(
        fs.readFileSync(path.join(engDir, "PoE2", "Data", "CharacterSkillDisplayMods.lua"), "utf8"),
        DISPLAY_MODS_BODY,
      );
      const parsed = parsePobManifest(
        fs.readFileSync(path.join(engDir, "PoE2", "manifest.xml"), "utf8"),
        { includeWin32Runtime: true, slim: true },
      );
      assert.equal(parsed.branch, "master");
      assert.ok(parsed.files["Data/CharacterSkillDisplayMods.lua"] !== undefined);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("blocks blind automatic master upgrades past max supported minor ABI (0.29.0) unless forced", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-abi-ceiling-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      seedPinnedEngine(engDir, {
        version: "0.28.0+dev.e149e23ace8f",
        baseManifestVersion: "0.28.0",
        commit: "e149e23ace8f0af29a50b385d0703c28b3b74701",
        branch: "master",
        includeDisplayMods: true,
      });

      const kp = makePobToolsTestKeypair();
      const seen: string[] = [];
      const blockedSnap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher: makeRemoteFetcher(
          kp,
          {
            version: "0.29.0",
            launchBody: "-- official master 0.29.0\n",
            displayModsBody: DISPLAY_MODS_BODY,
            tree10Body: TREE_1_0_BODY,
            toolsVersion: "1.8.16",
            dataTag: "data-29",
          },
          seen,
        ),
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });

      assert.equal(blockedSnap.state, STATE_UP_TO_DATE);
      assert.equal(blockedSnap.engineDowngradeBlocked, true);
      assert.match(
        blockedSnap.engineUpdateSkippedReason ?? "",
        /exceeds max supported PoB2 ABI 0\.28\.x/,
      );
      assert.equal(blockedSnap.localPobVersion, "0.28.0+dev.e149e23ace8f");
      assert.equal(
        seen.some((u) => u.includes("/master/src/")),
        false,
      );

      // Same-minor patch release (0.28.1) still auto-unblocks cleanly.
      seen.length = 0;
      const patchSnap = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        platform: "win32",
        env: {},
        fetcher: makeRemoteFetcher(
          kp,
          {
            version: "0.28.1",
            launchBody: "-- official master 0.28.1\n",
            displayModsBody: DISPLAY_MODS_BODY,
            tree10Body: TREE_1_0_BODY,
            toolsVersion: "1.8.16",
            dataTag: "data-29",
          },
          seen,
        ),
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });
      assert.equal(patchSnap.state, STATE_UPDATED);
      assert.equal(patchSnap.engineDowngradeBlocked, undefined);
      assert.equal(patchSnap.localPobVersion, "0.28.1");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
