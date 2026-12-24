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
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  SIG_NAME,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
  SUMS_NAME,
} from "@pob4agents/updater";
import {
  POB2_DOWNLOAD_BASE,
  POBTOOLS_META_FILENAME,
  STATE_DEGRADED_ROLLBACK,
  UPSTREAM_PIN_FILENAME,
} from "../src/constants.js";
import {
  BACKUP_DIRNAME,
  recoverIdleEngine,
  withEngineUpdateLock,
} from "../src/engine/engine_lock.js";
import { collectManagedOrphanRelPaths } from "../src/engine/orphan_cleanup.js";
import { applyStagedFilesWithGate } from "../src/engine/staging.js";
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

function makeManifestXml(params: {
  readonly version: string;
  readonly launchBody: string;
  readonly files: ReadonlyArray<{
    readonly rel: string;
    readonly part: string;
    readonly body: string;
  }>;
}): string {
  const dllBody = "MZ";
  const fileLines = params.files.map(
    (f) => `  <File name="${f.rel}" part="${f.part}" sha1="${sha1(f.body)}"/>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    `  <Version number="${params.version}" branch="master" platform="win32"/>`,
    '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
    '  <Source part="tree" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
    '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/"/>',
    `  <File name="Launch.lua" part="program" sha1="${sha1(params.launchBody)}"/>`,
    ...fileLines,
    `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    "</PoBVersion>",
    "",
  ].join("\n");
}

function writeV26EngineInstall(engDir: string): void {
  const poe2Dir = path.join(engDir, "PoE2");
  fs.mkdirSync(path.join(poe2Dir, "Data"), { recursive: true });
  fs.mkdirSync(path.join(poe2Dir, "TreeData", "1_0"), { recursive: true });
  fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });
  const launch = "-- launch 0.26.0\n";
  const questLua = 'return { ["Act 1"] = {} }\n';
  const legacyTree = "return { nodes = {} }\n";
  fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), launch, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), "MZ", "utf8");
  fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), "MZ", "utf8");
  fs.writeFileSync(path.join(poe2Dir, "Data", "QuestRewards.lua"), questLua, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "Data", "UntrackedLegacy.lua"), "-- orphan\n", "utf8");
  fs.writeFileSync(path.join(poe2Dir, "TreeData", "1_0", "tree.lua"), legacyTree, "utf8");
  fs.writeFileSync(
    path.join(poe2Dir, UPSTREAM_PIN_FILENAME),
    JSON.stringify({
      schemaVersion: 1,
      source: "pob4agents-archive",
      upstreamRepo: "PathOfBuildingCommunity/PathOfBuilding-PoE2",
      upstreamRef: "3d6df1a6600976d50131baa5698e606f31e51db5",
      upstreamBranch: "master",
      baseManifestVersion: "0.26.0",
      latestTreeVersion: "1_0",
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(poe2Dir, "manifest.xml"),
    makeManifestXml({
      version: "0.26.0",
      launchBody: launch,
      files: [
        { rel: "Data/QuestRewards.lua", part: "program", body: questLua },
        { rel: "TreeData/1_0/tree.lua", part: "tree", body: legacyTree },
      ],
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
}

function makeGithubManifestFetcher(
  kp: ReturnType<typeof makePobToolsTestKeypair>,
  params: {
    readonly version: string;
    readonly launchBody: string;
    readonly files: ReadonlyArray<{
      readonly rel: string;
      readonly part: string;
      readonly body: string;
    }>;
  },
): HttpFetcher {
  const manifestXml = makeManifestXml(params);
  const tag = "v1.8.16";
  const dataTag = "data-29";
  const appZipName = "PobTools-update-1.8.16.zip";
  const dataZipName = `PobTools-datav2-${dataTag}.zip`;
  const appZip = buildZip([
    { name: "PobTools-1.8.16/Data/bridge/bridge.lua", content: `-- bridge ${tag}\n` },
  ]);
  const dataZip = buildZip([
    { name: "Data/poe2/zh-rCN/stats.json", content: "{}" },
    { name: "Data/poe2/zh-rTW/stats.json", content: "{}" },
    { name: "Data/translations_version.json", content: JSON.stringify({ dataVersion: dataTag }) },
  ]);
  const appManifest = JSON.stringify({
    schema: 1,
    repo: "Hsiung-Shao/PobTools-zh",
    tag,
    line: "app",
    version: "1.8.16",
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
  const appSig = kp.sign(appManifest);
  const dataSig = kp.sign(dataManifest);

  return async (url, req) => {
    if (req?.method === "HEAD") {
      return { status: 200, url, headers: {}, body: new Uint8Array() };
    }
    if (url === POB2_MANIFEST_URL || url.endsWith("/manifest.xml")) {
      return {
        status: 200,
        url,
        headers: { etag: `"v-${params.version}"` },
        body: Buffer.from(manifestXml, "utf8"),
      };
    }
    if (url.endsWith("/src/Launch.lua")) {
      return { status: 200, url, headers: {}, body: Buffer.from(params.launchBody, "utf8") };
    }
    if (url.endsWith("/runtime/lua51.dll") || url.endsWith("/runtime/zlib1.dll")) {
      return { status: 200, url, headers: {}, body: Buffer.from("MZ", "utf8") };
    }
    for (const f of params.files) {
      if (url.endsWith(`/src/${f.rel}`)) {
        return { status: 200, url, headers: {}, body: Buffer.from(f.body, "utf8") };
      }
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
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/${dataTag}/PobTools-manifest-${dataTag}.json`) {
      return { status: 200, url, headers: {}, body: Buffer.from(dataManifest, "utf8") };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/${dataTag}/PobTools-manifest-${dataTag}.json.sig`) {
      return { status: 200, url, headers: {}, body: Buffer.from(dataSig, "utf8") };
    }
    if (url === `${POBTOOLS_DOWNLOAD_BASE}/${dataTag}/${dataZipName}`) {
      return { status: 200, url, headers: {}, body: dataZip };
    }
    return { status: 404, url, headers: {}, body: new Uint8Array() };
  };
}

describe("@pob4agents/updater orphan deletion and GitHub bootstrap downgrade guard", () => {
  it("deletes orphaned Data/QuestRewards.lua, untracked managed orphans, and stale pin during signed bundle upgrade (and restores on rollback)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bundle-orphan-del-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      writeV26EngineInstall(engDir);
      fs.mkdirSync(rtDir, { recursive: true });
      fs.writeFileSync(
        path.join(rtDir, "update_state.json"),
        JSON.stringify({
          game: "poe2",
          state: STATE_UPDATED,
          source: "github",
          releaseTag: "poe2-v0.2.22",
          localPobVersion: "0.26.0",
        }),
        "utf8",
      );

      const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
      const rawPub = publicKey
        .export({ format: "der", type: "spki" })
        .subarray(-32)
        .toString("base64");
      const v27Launch = "-- launch 0.27.0\n";
      const v27Tree = "return { nodes = { [7753] = { isQuestReward = true } } }\n";
      const v27Bloodmarked = "return {}\n";
      const v27Manifest = makeManifestXml({
        version: "0.27.0",
        launchBody: v27Launch,
        files: [
          { rel: "Data/ModBloodmarked.lua", part: "program", body: v27Bloodmarked },
          { rel: "TreeData/1_0/tree.lua", part: "tree", body: v27Tree },
        ],
      });
      const engZip = buildZip([
        { name: "PoE2/manifest.xml", content: v27Manifest },
        { name: "PoE2/Launch.lua", content: v27Launch },
        { name: "PoE2/lua51.dll", content: "MZ" },
        { name: "PoE2/zlib1.dll", content: "MZ" },
        { name: "PoE2/Data/ModBloodmarked.lua", content: v27Bloodmarked },
        { name: "PoE2/TreeData/1_0/tree.lua", content: v27Tree },
      ]);
      const zhZip = buildZip([
        { name: "Data/bridge/bridge.lua", content: "-- bridge 1.8.16\n" },
        { name: POBTOOLS_META_FILENAME, content: JSON.stringify({ pobToolsVersion: "1.8.16" }) },
      ]);
      const sumsText = `${sha256(engZip)}  pob2-engine.zip\n${sha256(zhZip)}  pob2-zh-pack.zip\n`;
      const sigB64 = crypto
        .sign(null, Buffer.from(sumsText, "utf8"), privateKey)
        .toString("base64");
      const nextTag = "poe2-v0.2.23";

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

      // Rollback check: failed gate probe restores deleted orphan files intact.
      const rolledBack = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        source: "github",
        releaseTag: nextTag,
        platform: "win32",
        env: {},
        fetcher,
        publicKeys: [rawPub],
        probeFn: () => ({ ok: false, error: "synthetic probe failure" }),
      });
      assert.equal(rolledBack.state, STATE_DEGRADED_ROLLBACK);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Data", "QuestRewards.lua")), true);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), true);

      // Clean upgrade: removes QuestRewards.lua, UntrackedLegacy.lua, and stale pin file.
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
      assert.equal(upgraded.localPobVersion, "0.27.0");
      assert.ok((upgraded.deletedFilesCount ?? 0) >= 3);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Data", "QuestRewards.lua")), false);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Data", "UntrackedLegacy.lua")), false);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), false);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Data", "ModBloodmarked.lua")), true);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "TreeData", "1_0", "tree.lua")), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("cleans deleted manifest entries and stale pin in bootstrapEngineFromGitHub and enforces downgrade/ceiling guard", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-gh-bootstrap-guard-"));
    try {
      const kp = makePobToolsTestKeypair();
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");

      // 1. Fresh bootstrap against unadapted 0.29.0 (exceeds 0.28 ABI ceiling) is blocked unless --force.
      const ceilingFetcher = makeGithubManifestFetcher(kp, {
        version: "0.29.0",
        launchBody: "-- launch 0.29.0\n",
        files: [{ rel: "TreeData/1_0/tree.lua", part: "tree", body: "return {}\n" }],
      });
      await assert.rejects(
        () =>
          bootstrapEngine({
            runtimeDir: rtDir,
            targetDir: engDir,
            source: "github",
            useReleaseBundles: false,
            platform: "win32",
            env: {},
            fetcher: ceilingFetcher,
            pobToolsPublicKeys: [kp.publicKeyHex],
            probeFn: () => ({ ok: true }),
          }),
        (err: unknown) =>
          err instanceof UpdateAppError && err.message.includes("exceeds max supported PoB2 ABI"),
      );

      // 2. Pre-existing v0.26.0 install upgraded via bootstrap --force against v0.27.0 removes QuestRewards.lua + pin.
      writeV26EngineInstall(engDir);
      const v27Fetcher = makeGithubManifestFetcher(kp, {
        version: "0.27.0",
        launchBody: "-- launch 0.27.0\n",
        files: [{ rel: "TreeData/1_0/tree.lua", part: "tree", body: "return { nodes = {} }\n" }],
      });
      const upgraded = await bootstrapEngine({
        runtimeDir: rtDir,
        targetDir: engDir,
        source: "github",
        useReleaseBundles: false,
        force: true,
        platform: "win32",
        env: {},
        fetcher: v27Fetcher,
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });
      assert.equal(upgraded.state, STATE_UPDATED);
      assert.equal(upgraded.localPobVersion, "0.27.0");
      assert.ok((upgraded.deletedFilesCount ?? 0) >= 2);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Data", "QuestRewards.lua")), false);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), false);

      // 3. Existing v0.27.0 install refuses accidental downgrade to v0.26.0 when force is false.
      const v26Fetcher = makeGithubManifestFetcher(kp, {
        version: "0.26.0",
        launchBody: "-- launch 0.26.0\n",
        files: [{ rel: "TreeData/1_0/tree.lua", part: "tree", body: "return {}\n" }],
      });
      // Mark previous state as gitcode so bootstrapEngine(source: "github") enters bootstrapEngineFromGitHub.
      fs.writeFileSync(
        path.join(rtDir, "update_state.json"),
        JSON.stringify({
          game: "poe2",
          state: STATE_UPDATED,
          source: "gitcode",
          localPobVersion: "0.27.0",
        }),
        "utf8",
      );
      const blocked = await bootstrapEngine({
        runtimeDir: rtDir,
        targetDir: engDir,
        source: "github",
        useReleaseBundles: false,
        force: false,
        platform: "win32",
        env: {},
        fetcher: v26Fetcher,
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });
      assert.equal(blocked.state, STATE_UP_TO_DATE);
      assert.equal(blocked.engineDowngradeBlocked, true);
      assert.equal(blocked.localPobVersion, "0.27.0");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("forwards force when checkAndApplyUpdates falls back to bootstrap on missing engine", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-update-missing-force-"));
    try {
      const kp = makePobToolsTestKeypair();
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      const ceilingFetcher = makeGithubManifestFetcher(kp, {
        version: "0.29.0",
        launchBody: "-- launch 0.29.0\n",
        files: [{ rel: "TreeData/1_0/tree.lua", part: "tree", body: "return {}\n" }],
      });

      await assert.rejects(
        () =>
          checkAndApplyUpdates({
            runtimeDir: rtDir,
            engineDir: engDir,
            source: "github",
            useReleaseBundles: false,
            platform: "win32",
            env: {},
            fetcher: ceilingFetcher,
            pobToolsPublicKeys: [kp.publicKeyHex],
            probeFn: () => ({ ok: true }),
          }),
        (err: unknown) =>
          err instanceof UpdateAppError && err.message.includes("exceeds max supported PoB2 ABI"),
      );

      const forced = await checkAndApplyUpdates({
        runtimeDir: rtDir,
        engineDir: engDir,
        source: "github",
        useReleaseBundles: false,
        force: true,
        platform: "win32",
        env: {},
        fetcher: ceilingFetcher,
        pobToolsPublicKeys: [kp.publicKeyHex],
        probeFn: () => ({ ok: true }),
      });
      assert.equal(forced.state, STATE_UPDATED);
      assert.equal(forced.localPobVersion, "0.29.0");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("cleans orphans and stale pin across offline --from-dir re-seeding", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-from-dir-orphans-"));
    try {
      const rtDir = path.join(tmp, "rt");
      const engDir = path.join(rtDir, "engine");
      writeV26EngineInstall(engDir);

      const seedDir = path.join(tmp, "seed-v27");
      const seedPoe2 = path.join(seedDir, "PoE2");
      fs.mkdirSync(path.join(seedPoe2, "Data"), { recursive: true });
      fs.mkdirSync(path.join(seedPoe2, "TreeData", "1_0"), { recursive: true });
      fs.mkdirSync(path.join(seedDir, "Data", "bridge"), { recursive: true });
      const v27Launch = "-- launch 0.27.0\n";
      const v27Tree = "return { nodes = {} }\n";
      const v27Bloodmarked = "return {}\n";
      fs.writeFileSync(path.join(seedPoe2, "Launch.lua"), v27Launch, "utf8");
      fs.writeFileSync(path.join(seedPoe2, "lua51.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(seedPoe2, "zlib1.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(seedPoe2, "Data", "ModBloodmarked.lua"), v27Bloodmarked, "utf8");
      fs.writeFileSync(path.join(seedPoe2, "TreeData", "1_0", "tree.lua"), v27Tree, "utf8");
      fs.writeFileSync(
        path.join(seedPoe2, "manifest.xml"),
        makeManifestXml({
          version: "0.27.0",
          launchBody: v27Launch,
          files: [
            { rel: "Data/ModBloodmarked.lua", part: "program", body: v27Bloodmarked },
            { rel: "TreeData/1_0/tree.lua", part: "tree", body: v27Tree },
          ],
        }),
        "utf8",
      );
      fs.writeFileSync(path.join(seedDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

      const seeded = await bootstrapEngine({
        runtimeDir: rtDir,
        targetDir: engDir,
        fromDir: seedDir,
        platform: "win32",
        env: {},
        probeFn: () => ({ ok: true }),
      });
      assert.equal(seeded.state, STATE_UPDATED);
      assert.ok((seeded.deletedFilesCount ?? 0) >= 3);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Data", "QuestRewards.lua")), false);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Data", "UntrackedLegacy.lua")), false);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", UPSTREAM_PIN_FILENAME)), false);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2", "Data", "ModBloodmarked.lua")), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("refuses to scan or delete through junctions/symlinks pointing outside the managed engine root", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-orphan-junction-guard-"));
    try {
      const engDir = path.join(tmp, "engine");
      const poe2Dir = path.join(engDir, "PoE2");
      const outsideDir = path.join(tmp, "outside-user-data");
      fs.mkdirSync(poe2Dir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });
      const outsideFile = path.join(outsideDir, "precious.lua");
      fs.writeFileSync(outsideFile, "-- must never be deleted\n", "utf8");
      const topEscapeFile = path.join(tmp, "escaped.lua");
      fs.writeFileSync(topEscapeFile, "-- outside engine root\n", "utf8");

      // Case 1: Managed subdir root PoE2/Data is a junction/symlink to an external directory.
      const linkedDataDir = path.join(poe2Dir, "Data");
      fs.symlinkSync(outsideDir, linkedDataDir, process.platform === "win32" ? "junction" : "dir");

      const collected = collectManagedOrphanRelPaths({
        engDir,
        staged: new Map<string, string>(),
        diffToDelete: ["PoE2/Data/precious.lua", "../escaped.lua"],
        includeWin32Runtime: true,
      });
      assert.deepEqual(collected, []);

      // Case 2: Passing junction/traversal paths in deletedRelPaths directly to applyStagedFilesWithGate
      // aborts immediately with UpdateAppError and leaves external files untouched.
      await assert.rejects(
        () =>
          withEngineUpdateLock(engDir, () =>
            applyStagedFilesWithGate(engDir, new Map<string, string>(), {
              deletedRelPaths: ["PoE2/Data/precious.lua", "../escaped.lua"],
              probeFn: () => ({ ok: true }),
            }),
          ),
        (err: unknown) =>
          err instanceof UpdateAppError && err.message.includes("outside managed boundary"),
      );
      assert.equal(fs.existsSync(outsideFile), true);
      assert.equal(fs.readFileSync(outsideFile, "utf8"), "-- must never be deleted\n");
      assert.equal(fs.existsSync(topEscapeFile), true);

      // Case 2b: Non-empty stagedFiles targeting an external junction directory (both overwriting an
      // existing external file AND creating a brand-new file/subdir) aborts before any disk write.
      const stagingDir = path.join(engDir, ".staging");
      fs.mkdirSync(stagingDir, { recursive: true });
      const stagedOverwrite = path.join(stagingDir, "overwrite.lua");
      const stagedNew = path.join(stagingDir, "created.lua");
      const stagedSafe = path.join(stagingDir, "Launch.lua");
      fs.writeFileSync(stagedOverwrite, "-- OVERWRITTEN BY UPGRADE\n", "utf8");
      fs.writeFileSync(stagedNew, "-- NEW FILE IN EXTERNAL DIR\n", "utf8");
      fs.writeFileSync(stagedSafe, "-- safe sibling launch\n", "utf8");

      await assert.rejects(
        () =>
          withEngineUpdateLock(engDir, () =>
            applyStagedFilesWithGate(
              engDir,
              new Map<string, string>([
                ["PoE2/Launch.lua", stagedSafe],
                ["PoE2/Data/precious.lua", stagedOverwrite],
                ["PoE2/Data/SubNew/created.lua", stagedNew],
              ]),
              { probeFn: () => ({ ok: true }) },
            ),
          ),
        (err: unknown) =>
          err instanceof UpdateAppError && err.message.includes("outside managed boundary"),
      );
      // Zero side effects: external existing file unchanged, no new file/subdir created in outsideDir,
      // and even the earlier safe sibling PoE2/Launch.lua was never written.
      assert.equal(fs.readFileSync(outsideFile, "utf8"), "-- must never be deleted\n");
      assert.equal(fs.existsSync(path.join(outsideDir, "SubNew")), false);
      assert.equal(fs.existsSync(path.join(outsideDir, "SubNew", "created.lua")), false);
      assert.deepEqual(fs.readdirSync(outsideDir), ["precious.lua"]);
      assert.equal(fs.existsSync(path.join(poe2Dir, "Launch.lua")), false);

      // Case 2c: Non-empty stagedFiles creating only a brand-new file inside the external junction dir.
      fs.mkdirSync(stagingDir, { recursive: true });
      const stagedBrandNew = path.join(stagingDir, "brand_new.lua");
      fs.writeFileSync(stagedBrandNew, "-- BRAND NEW\n", "utf8");
      await assert.rejects(
        () =>
          withEngineUpdateLock(engDir, () =>
            applyStagedFilesWithGate(
              engDir,
              new Map<string, string>([["PoE2/Data/brand_new.lua", stagedBrandNew]]),
              { probeFn: () => ({ ok: true }) },
            ),
          ),
        (err: unknown) =>
          err instanceof UpdateAppError && err.message.includes("outside managed boundary"),
      );
      assert.deepEqual(fs.readdirSync(outsideDir), ["precious.lua"]);

      // Case 3: Real PoE2/Data with a nested junction PoE2/Data/ExternalLink -> outsideDir:
      // real sibling orphan inside PoE2/Data is cleaned, while ExternalLink target is untouched.
      fs.unlinkSync(linkedDataDir);
      fs.mkdirSync(linkedDataDir, { recursive: true });
      const realOrphan = path.join(linkedDataDir, "QuestRewards.lua");
      fs.writeFileSync(realOrphan, "-- real orphan\n", "utf8");
      fs.symlinkSync(
        outsideDir,
        path.join(linkedDataDir, "ExternalLink"),
        process.platform === "win32" ? "junction" : "dir",
      );

      const nestedCollected = collectManagedOrphanRelPaths({
        engDir,
        staged: new Map<string, string>(),
        diffToDelete: ["PoE2/Data/ExternalLink/precious.lua"],
        includeWin32Runtime: true,
      });
      assert.deepEqual(nestedCollected, ["PoE2/Data/QuestRewards.lua"]);
      assert.equal(fs.existsSync(outsideFile), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("aborts interrupted .bak restore across lock-acquire and idle-recovery paths when a target crosses a junction", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bak-restore-junction-"));
    try {
      const engDir = path.join(tmp, "engine");
      const poe2Dir = path.join(engDir, "PoE2");
      const outsideDir = path.join(tmp, "outside-data");
      const bakDir = path.join(engDir, BACKUP_DIRNAME);
      fs.mkdirSync(poe2Dir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.mkdirSync(path.join(bakDir, "PoE2", "Data"), { recursive: true });

      const currentLaunch = "-- current Launch.lua (must remain untouched)\n";
      const externalFile = path.join(outsideDir, "precious.lua");
      const externalOriginal = "-- external user file (must never be overwritten)\n";
      fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), currentLaunch, "utf8");
      fs.writeFileSync(externalFile, externalOriginal, "utf8");

      // User moved PoE2/Data to an external directory via junction while .bak remained from an interrupted swap.
      fs.symlinkSync(
        outsideDir,
        path.join(poe2Dir, "Data"),
        process.platform === "win32" ? "junction" : "dir",
      );

      // .bak holds both a safe sibling (PoE2/Launch.lua) and a file under the junctioned PoE2/Data/.
      const bakLaunch = path.join(bakDir, "PoE2", "Launch.lua");
      const bakData = path.join(bakDir, "PoE2", "Data", "precious.lua");
      fs.writeFileSync(bakLaunch, "-- old backup Launch.lua\n", "utf8");
      fs.writeFileSync(bakData, "-- old backup overwriting external file\n", "utf8");

      const assertUntouched = (): void => {
        assert.equal(fs.readFileSync(externalFile, "utf8"), externalOriginal);
        assert.equal(fs.readFileSync(path.join(poe2Dir, "Launch.lua"), "utf8"), currentLaunch);
        assert.equal(fs.existsSync(bakDir), true);
        assert.equal(fs.readFileSync(bakLaunch, "utf8"), "-- old backup Launch.lua\n");
        assert.equal(fs.readFileSync(bakData, "utf8"), "-- old backup overwriting external file\n");
      };

      // Entry 1: Idle recovery path (recoverIdleEngine -> restoreInterruptedApply)
      assert.throws(
        () => recoverIdleEngine(engDir),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.message.includes("Refused backup restore outside managed boundary"),
      );
      assertUntouched();

      // Entry 2: Lock-acquire recovery path (withEngineUpdateLock -> restoreInterruptedApply)
      let lockBodyEntered = false;
      await assert.rejects(
        () =>
          withEngineUpdateLock(engDir, () => {
            lockBodyEntered = true;
          }),
        (err: unknown) =>
          err instanceof UpdateAppError &&
          err.message.includes("Refused backup restore outside managed boundary"),
      );
      assert.equal(lockBodyEntered, false);
      assertUntouched();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
