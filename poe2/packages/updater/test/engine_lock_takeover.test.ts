// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { tryAcquireFileLock } from "@pob4agents/platform";
import {
  BACKUP_DIRNAME,
  bootstrapEngine,
  checkAndApplyUpdates,
  EngineBusyError,
  type HttpFetcher,
  LOCK_FILENAME,
  loadUpdateState,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_GITCODE_DOWNLOAD_BASE,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  STATE_UPDATE_AVAILABLE,
  STATE_UPDATED,
  withEngineUpdateLock,
} from "@pob4agents/updater";
import {
  POB2_ENGINE_BUNDLE_NAME,
  POB2_ZH_PACK_BUNDLE_NAME,
  UPDATE_STATE_FILENAME,
} from "../src/constants.js";
import { assertEngineLockStillHeld, STAGING_DIRNAME } from "../src/engine/engine_lock.js";
import { applyStagedFilesWithGate } from "../src/engine/staging.js";
import type { HttpFetchResponse } from "../src/net/http_types.js";
import { SIG_NAME, SUMS_NAME } from "../src/net/signature.js";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

const OLD_LAUNCH = "-- launch\n";
const NEW_LAUNCH = "-- launch 0.26.1\n";
const AGAIN = "run `pob2 update` again once it is done";
const STAGED = new RegExp(`took over updating .* before this one staged its download; ${AGAIN}`);
const APPLIED = new RegExp(`took over updating .* before this one applied its files; ${AGAIN}`);

function hex(algorithm: string, data: string | Uint8Array): string {
  return crypto.createHash(algorithm).update(data).digest("hex");
}

/** A zip of stored entries, enough for `extractZipSafely`. */
function buildZip(files: Readonly<Record<string, string>>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8");
    const data = Buffer.from(content, "utf8");
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt32LE(data.length, 18);
    lfh.writeUInt32LE(data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    local.push(lfh, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const count = Object.keys(files).length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cdBuf, eocd]);
}

function manifestXml(launch: string): string {
  const src = "https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2";
  return `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="0.26.1" branch="master" platform="win32"/>
  <Source part="program" url="${src}/{branch}/src/"/>
  <Source part="runtime" url="${src}/{branch}/runtime/win32/"/>
  <File name="Launch.lua" part="program" sha1="${hex("sha1", launch)}"/>
  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${hex("sha1", "MZ")}"/>
  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${hex("sha1", "MZ")}"/>
</PoBVersion>
`;
}

function writeTree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

/** Every file under `root`, by its `/`-separated relative path, with its text. */
function readTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(root)) {
    return out;
  }
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const full = path.join(entry.parentPath, entry.name);
      out[path.relative(root, full).split(path.sep).join("/")] = fs.readFileSync(full, "utf8");
    }
  }
  return out;
}

/** A runtime dir whose engine passes `isValidEngineDir` on win32. */
function makeRuntimeWithEngine(): { readonly rt: string; readonly eng: string } {
  const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lock-takeover-"));
  const eng = path.join(rt, "engine");
  writeTree(eng, {
    "PoE2/Launch.lua": OLD_LAUNCH,
    "PoE2/lua51.dll": "MZ",
    "PoE2/zlib1.dll": "MZ",
    "Data/bridge/bridge.lua": "-- bridge\n",
  });
  return { rt, eng };
}

interface NewHolder {
  readonly lock: string;
  readonly staging: Readonly<Record<string, string>>;
  readonly bak: Readonly<Record<string, string>>;
}

/**
 * Another updater takes the lock over, as after a gap past its stale age (a system sleep), and
 * starts its own run: it has extracted into `.staging` and backed a file up into `.bak`.
 */
function takeOver(eng: string): NewHolder {
  const lockPath = path.join(eng, LOCK_FILENAME);
  fs.rmSync(lockPath);
  assert.notEqual(tryAcquireFileLock(lockPath, 600), null);
  writeTree(path.join(eng, STAGING_DIRNAME), {
    "_gitcode_engine/PoE2/Launch.lua": "-- theirs\n",
    "_extract/PobTools-theirs/Data/bridge/bridge.lua": "-- theirs\n",
  });
  writeTree(path.join(eng, BACKUP_DIRNAME), { "PoE2/Launch.lua": OLD_LAUNCH });
  return {
    lock: fs.readFileSync(lockPath, "utf8"),
    staging: readTree(path.join(eng, STAGING_DIRNAME)),
    bak: readTree(path.join(eng, BACKUP_DIRNAME)),
  };
}

/**
 * That the engine folder is as the new holder left it: its lock byte for byte, its `.staging`
 * and `.bak` untouched, and the engine files as `before` the run.
 */
function assertLeftToNewHolder(
  eng: string,
  before: Readonly<Record<string, string>>,
  theirs: NewHolder | undefined,
): void {
  assert.ok(theirs !== undefined, "the lock was taken over");
  const expected: Record<string, string> = { ...before, [LOCK_FILENAME]: theirs.lock };
  for (const [rel, text] of Object.entries(theirs.staging)) {
    expected[`${STAGING_DIRNAME}/${rel}`] = text;
  }
  for (const [rel, text] of Object.entries(theirs.bak)) {
    expected[`${BACKUP_DIRNAME}/${rel}`] = text;
  }
  assert.deepEqual(readTree(eng), expected);
}

function respond(url: string, body: string | Uint8Array | undefined): HttpFetchResponse {
  return body === undefined
    ? { status: 404, url, headers: {}, body: new Uint8Array() }
    : { status: 200, url, headers: {}, body: typeof body === "string" ? Buffer.from(body) : body };
}

/** A signed GitCode release `poe2-v0.5.6`; `onBundle` runs as the first bundle is downloaded. */
function gitCodeRelease(onBundle: () => void): {
  readonly fetcher: HttpFetcher;
  readonly publicKeys: readonly string[];
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const engineZip = buildZip({
    "PoE2/manifest.xml": manifestXml(NEW_LAUNCH),
    "PoE2/Launch.lua": NEW_LAUNCH,
    "PoE2/lua51.dll": "MZ",
    "PoE2/zlib1.dll": "MZ",
  });
  const zhZip = buildZip({ "Data/bridge/bridge.lua": "-- bridge 2\n" });
  const sums =
    `${hex("sha256", engineZip)}  ${POB2_ENGINE_BUNDLE_NAME}\n` +
    `${hex("sha256", zhZip)}  ${POB2_ZH_PACK_BUNDLE_NAME}\n`;
  const sig = crypto.sign(null, Buffer.from(sums), privateKey).toString("base64");
  const assets = new Map<string, string | Uint8Array>([
    [SUMS_NAME, sums],
    [SIG_NAME, `${sig}\n`],
    [POB2_ENGINE_BUNDLE_NAME, engineZip],
    [POB2_ZH_PACK_BUNDLE_NAME, zhZip],
  ]);
  const release = `${POB2_GITCODE_DOWNLOAD_BASE}/poe2-v0.5.6/`;
  let bundles = 0;
  const fetcher: HttpFetcher = async (url) => {
    if (url.startsWith(POB2_GITCODE_CHANNEL_JSON_URL)) {
      return respond(url, '{"version": "0.5.6"}');
    }
    const name = url.startsWith(release) ? url.slice(release.length) : "";
    if (name.endsWith(".zip")) {
      bundles += 1;
      if (bundles === 1) {
        onBundle();
      }
    }
    return respond(url, assets.get(name));
  };
  return { fetcher, publicKeys: [spki.subarray(spki.length - 32).toString("base64")] };
}

/** A signed PobTools-zh `v1.9.0` and its data pack; `onZip` runs as a zip is downloaded. */
function pobToolsRelease(onZip: (name: string) => void): {
  readonly serve: (url: string) => HttpFetchResponse | null;
  readonly publicKeyHex: string;
} {
  const kp = makePobToolsTestKeypair();
  const appZip = buildZip({ "PobTools-1.9.0/Data/bridge/bridge.lua": "-- bridge 1.9.0\n" });
  const dataZip = buildZip({ "Data/poe2/zh-rCN/gems.json": "{}" });
  const app = JSON.stringify({
    schema: 1,
    tag: "v1.9.0",
    line: "app",
    version: "1.9.0",
    dataTag: "data-9",
    assets: [{ name: "PobTools-update-1.9.0.zip", sha256: hex("sha256", appZip) }],
  });
  const data = JSON.stringify({
    schema: 1,
    tag: "data-9",
    line: "data",
    minApp: "1.8.0",
    assets: [{ name: "PobTools-datav2-data-9.zip", sha256: hex("sha256", dataZip) }],
  });
  const files = new Map<string, string | Uint8Array>([
    ["v1.9.0/PobTools-manifest-v1.9.0.json", app],
    ["v1.9.0/PobTools-manifest-v1.9.0.json.sig", kp.sign(app)],
    ["data-9/PobTools-manifest-data-9.json", data],
    ["data-9/PobTools-manifest-data-9.json.sig", kp.sign(data)],
    ["v1.9.0/PobTools-update-1.9.0.zip", appZip],
    ["data-9/PobTools-datav2-data-9.zip", dataZip],
  ]);
  const serve = (url: string): HttpFetchResponse | null => {
    if (url === POBTOOLS_LATEST_URL) {
      const location = "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.9.0";
      return { status: 302, url, headers: { location }, body: new Uint8Array() };
    }
    if (!url.startsWith(`${POBTOOLS_DOWNLOAD_BASE}/`)) {
      return null;
    }
    const name = url.slice(POBTOOLS_DOWNLOAD_BASE.length + 1);
    if (name.endsWith(".zip")) {
      onZip(name);
    }
    return respond(url, files.get(name));
  };
  return { serve, publicKeyHex: kp.publicKeyHex };
}

/**
 * GitHub serving PoB2 with `NEW_LAUNCH` (`onLaunch` runs as it is downloaded), and anything else
 * `serve` answers.
 */
function githubUpdate(
  onLaunch: () => void,
  serve?: (url: string) => HttpFetchResponse | null,
): HttpFetcher {
  return async (url) => {
    if (url === POB2_MANIFEST_URL) {
      return respond(url, manifestXml(NEW_LAUNCH));
    }
    if (url.endsWith("/src/Launch.lua")) {
      onLaunch();
      return respond(url, NEW_LAUNCH);
    }
    return serve?.(url) ?? respond(url, undefined);
  };
}

/**
 * Another updater takes the lock over, finishes its run and lets the lock go, saving its update
 * state; returns what it saved.
 */
function finishElsewhere(eng: string, rt: string): string {
  fs.rmSync(path.join(eng, LOCK_FILENAME));
  const saved = finishedState();
  fs.writeFileSync(path.join(rt, UPDATE_STATE_FILENAME), saved);
  return saved;
}

/** The `update_state.json` text another updater saves. */
function finishedState(): string {
  return `${JSON.stringify({ game: "poe2", state: STATE_UPDATED, releaseTag: "theirs" })}\n`;
}

describe("engine lock taken over before this run writes", () => {
  it("renews a held lock, stops on a lost one, and carries on otherwise", async () => {
    const { rt, eng } = makeRuntimeWithEngine();
    const lockPath = path.join(eng, LOCK_FILENAME);
    try {
      // A lock this process does not hold is not this check's business.
      assert.notEqual(tryAcquireFileLock(lockPath, 600), null);
      const foreign = fs.readFileSync(lockPath, "utf8");
      assertEngineLockStillHeld(eng, "now");
      assert.equal(fs.readFileSync(lockPath, "utf8"), foreign);
      fs.rmSync(lockPath);

      await withEngineUpdateLock(eng, () => {
        const aged = fs.readFileSync(lockPath, "utf8").replace(/"ts":[\d.]+/, '"ts":1');
        fs.writeFileSync(lockPath, aged);
        assertEngineLockStillHeld(eng, "now");
        assert.notEqual(fs.readFileSync(lockPath, "utf8"), aged, "renewed");
        // An unreadable lock tells nothing about who holds it.
        fs.writeFileSync(lockPath, "");
        assertEngineLockStillHeld(eng, "now");
        // Lost: the lock is gone, or another process holds it.
        for (const lose of [() => {}, () => tryAcquireFileLock(lockPath, 600)]) {
          fs.rmSync(lockPath, { force: true });
          lose();
          assert.throws(
            () => assertEngineLockStillHeld(eng, "just now"),
            (err: unknown) =>
              err instanceof EngineBusyError &&
              err.message ===
                `Another pob2 process took over updating ${eng} just now; ${AGAIN}.` &&
              err.details?.engineDir === eng &&
              err.details.lockPath === lockPath &&
              err.details.takenOver === true,
          );
        }
      });
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("leaves .staging and .bak to an updater that took the lock over before the swap", async () => {
    const { rt, eng } = makeRuntimeWithEngine();
    try {
      const before = readTree(eng);
      const taken: NewHolder[] = [];
      const err = await withEngineUpdateLock(eng, async () => {
        writeTree(path.join(eng, STAGING_DIRNAME), { "PoE2/Launch.lua": NEW_LAUNCH });
        taken.push(takeOver(eng));
        const ours = path.join(eng, STAGING_DIRNAME, "PoE2", "Launch.lua");
        return applyStagedFilesWithGate(eng, new Map([["PoE2/Launch.lua", ours]]));
      }).then(
        () => null,
        (e: unknown) => e,
      );
      assert.ok(err instanceof EngineBusyError, String(err));
      assert.match(err.message, APPLIED);
      assert.equal(err.details?.lockPath, path.join(eng, LOCK_FILENAME));
      assertLeftToNewHolder(eng, before, taken[0]);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("stops a GitCode update and bootstrap taken over during the download, before staging", async () => {
    const { rt, eng } = makeRuntimeWithEngine();
    try {
      const before = readTree(eng);
      const taken: NewHolder[] = [];
      const release = gitCodeRelease(() => taken.push(takeOver(eng)));
      const base = { runtimeDir: rt, source: "gitcode", platform: "win32", env: {} } as const;
      const snap = await checkAndApplyUpdates({
        ...base,
        engineDir: eng,
        fetcher: release.fetcher,
        publicKeys: release.publicKeys,
      });
      assert.equal(snap.state, STATE_UPDATE_AVAILABLE);
      assert.equal(snap.updateAvailable, true);
      assert.match(String(snap.updateSkipped), STAGED);
      assertLeftToNewHolder(eng, before, taken[0]);

      const target = path.join(rt, "fresh-engine");
      const bootTaken: NewHolder[] = [];
      const boot = gitCodeRelease(() => bootTaken.push(takeOver(target)));
      const err = await bootstrapEngine({
        ...base,
        targetDir: target,
        fetcher: boot.fetcher,
        publicKeys: boot.publicKeys,
      }).then(
        () => null,
        (e: unknown) => e,
      );
      assert.ok(err instanceof EngineBusyError, String(err));
      assert.match(err.message, STAGED);
      assertLeftToNewHolder(target, {}, bootTaken[0]);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("carries on when the lock cannot be read before staging and before the swap", async () => {
    const { rt, eng } = makeRuntimeWithEngine();
    try {
      const lockPath = path.join(eng, LOCK_FILENAME);
      const release = gitCodeRelease(() => fs.writeFileSync(lockPath, ""));
      const snap = await checkAndApplyUpdates({
        runtimeDir: rt,
        engineDir: eng,
        source: "gitcode",
        platform: "win32",
        env: {},
        fetcher: release.fetcher,
        publicKeys: release.publicKeys,
      });
      assert.equal(snap.state, STATE_UPDATED);
      assert.equal(fs.readFileSync(path.join(eng, "PoE2", "Launch.lua"), "utf8"), NEW_LAUNCH);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("stops a GitHub update taken over during a file download, before writing it", async () => {
    const { rt, eng } = makeRuntimeWithEngine();
    try {
      const before = readTree(eng);
      const taken: NewHolder[] = [];
      const fetcher = githubUpdate(() => taken.push(takeOver(eng)));
      const snap = await checkAndApplyUpdates({
        runtimeDir: rt,
        engineDir: eng,
        platform: "win32",
        env: {},
        fetcher,
      });
      assert.equal(snap.state, STATE_UPDATE_AVAILABLE);
      assert.equal(snap.updateAvailable, true);
      assert.match(String(snap.updateSkipped), STAGED);
      assertLeftToNewHolder(eng, before, taken[0]);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("stops a GitHub bootstrap taken over during the metadata fetch, before staging", async () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lock-takeover-"));
    try {
      const target = path.join(rt, "engine");
      const pobTools = makePobToolsTestKeypair();
      const toolsJson = JSON.stringify({
        tag: "v1.9.0",
        line: "app",
        version: "1.9.0",
        assets: [{ name: "PobTools-update-v1.9.0.zip", sha256: hex("sha256", "app") }],
      });
      const toolsManifest = `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json`;
      const taken: NewHolder[] = [];
      const fetcher: HttpFetcher = async (url, init) => {
        if (url === POB2_MANIFEST_URL && init?.method !== "HEAD") {
          taken.push(takeOver(target));
          return respond(url, manifestXml(NEW_LAUNCH));
        }
        if (url === POB2_MANIFEST_URL) {
          return respond(url, "");
        }
        if (url === POBTOOLS_LATEST_URL) {
          const location = "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.9.0";
          return { status: 302, url, headers: { location }, body: new Uint8Array() };
        }
        if (url === toolsManifest) {
          return respond(url, toolsJson);
        }
        return respond(url, url === `${toolsManifest}.sig` ? pobTools.sign(toolsJson) : undefined);
      };
      const err = await bootstrapEngine({
        runtimeDir: rt,
        targetDir: target,
        platform: "win32",
        env: {},
        fetcher,
        pobToolsPublicKeys: [pobTools.publicKeyHex],
      }).then(
        () => null,
        (e: unknown) => e,
      );
      assert.ok(err instanceof EngineBusyError, String(err));
      assert.match(err.message, STAGED);
      assertLeftToNewHolder(target, {}, taken[0]);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("stops a GitHub update and bootstrap taken over during a PobTools-zh download", async () => {
    for (const zip of ["PobTools-update-1.9.0.zip", "PobTools-datav2-data-9.zip"]) {
      for (const mode of ["update", "bootstrap"] as const) {
        const { rt, eng } = makeRuntimeWithEngine();
        // An update runs on the installed engine, a bootstrap into a fresh folder.
        const target = mode === "update" ? eng : path.join(rt, "fresh-engine");
        const label = `${mode} ${zip}`;
        try {
          // The engine tree right after the takeover, with what this run staged before it.
          const atTakeover: Array<Record<string, string>> = [];
          const tools = pobToolsRelease((name) => {
            if (name.endsWith(zip)) {
              takeOver(target);
              atTakeover.push(readTree(target));
            }
          });
          const options = {
            runtimeDir: rt,
            platform: "win32",
            env: {},
            fetcher: githubUpdate(() => {}, tools.serve),
            pobToolsPublicKeys: [tools.publicKeyHex],
          } as const;
          if (mode === "update") {
            const snap = await checkAndApplyUpdates({ ...options, engineDir: eng });
            assert.equal(snap.state, STATE_UPDATE_AVAILABLE, label);
            assert.match(String(snap.updateSkipped), STAGED);
          } else {
            await assert.rejects(bootstrapEngine({ ...options, targetDir: target }), STAGED);
          }
          assert.equal(atTakeover.length, 1, label);
          assert.deepEqual(readTree(target), atTakeover[0], label);
        } finally {
          fs.rmSync(rt, { recursive: true, force: true });
        }
      }
    }
  });

  it("stops a PobTools-only update whose zip download fails after a takeover", async () => {
    const { rt, eng } = makeRuntimeWithEngine();
    try {
      // The engine is current, so only PobTools-zh is updated.
      writeTree(eng, { "PoE2/manifest.xml": manifestXml(OLD_LAUNCH) });
      const statePath = path.join(rt, UPDATE_STATE_FILENAME);
      const atTakeover: Array<Record<string, string>> = [];
      const saved: string[] = [];
      const tools = pobToolsRelease(() => {});
      const fetcher: HttpFetcher = async (url) => {
        if (url === POB2_MANIFEST_URL) {
          return respond(url, manifestXml(OLD_LAUNCH));
        }
        if (url.endsWith(".zip")) {
          // The new holder has started, and saved its state, by the time this download fails.
          takeOver(eng);
          atTakeover.push(readTree(eng));
          saved.push(finishedState());
          fs.writeFileSync(statePath, saved[0] ?? "");
          return { status: 503, url, headers: {}, body: new Uint8Array() };
        }
        return tools.serve(url) ?? respond(url, undefined);
      };
      const snap = await checkAndApplyUpdates({
        runtimeDir: rt,
        engineDir: eng,
        platform: "win32",
        env: {},
        fetcher,
        pobToolsPublicKeys: [tools.publicKeyHex],
        maxAttempts: 1,
      });
      assert.equal(snap.state, STATE_UPDATE_AVAILABLE);
      assert.equal(snap.updateAvailable, true);
      assert.equal(snap.pobToolsUpdateStatus, "skipped");
      assert.match(String(snap.updateSkipped), STAGED);
      assert.equal(atTakeover.length, 1);
      assert.deepEqual(readTree(eng), atTakeover[0]);
      assert.equal(fs.readFileSync(statePath, "utf8"), saved[0]);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("keeps the update state saved by an updater that took over and finished", async () => {
    for (const source of ["gitcode", "github"] as const) {
      const { rt, eng } = makeRuntimeWithEngine();
      try {
        const saved: string[] = [];
        const finish = (): void => {
          saved.push(finishElsewhere(eng, rt));
        };
        const release = gitCodeRelease(finish);
        const snap = await checkAndApplyUpdates({
          runtimeDir: rt,
          engineDir: eng,
          platform: "win32",
          env: {},
          ...(source === "gitcode"
            ? { source, fetcher: release.fetcher, publicKeys: release.publicKeys }
            : { fetcher: githubUpdate(finish) }),
        });
        assert.equal(snap.updateAvailable, true, source);
        assert.match(String(snap.updateSkipped), STAGED);
        assert.equal(saved.length, 1, source);
        const statePath = path.join(rt, UPDATE_STATE_FILENAME);
        assert.equal(fs.readFileSync(statePath, "utf8"), saved[0], source);
      } finally {
        fs.rmSync(rt, { recursive: true, force: true });
      }
    }
  });

  it("saves the skipped update when another updater holds the lock from the start", async () => {
    for (const source of ["gitcode", "github"] as const) {
      const { rt, eng } = makeRuntimeWithEngine();
      try {
        assert.notEqual(tryAcquireFileLock(path.join(eng, LOCK_FILENAME), 600), null);
        const release = gitCodeRelease(() => {});
        const snap = await checkAndApplyUpdates({
          runtimeDir: rt,
          engineDir: eng,
          platform: "win32",
          env: {},
          ...(source === "gitcode"
            ? { source, fetcher: release.fetcher, publicKeys: release.publicKeys }
            : { fetcher: githubUpdate(() => {}) }),
        });
        assert.match(String(snap.updateSkipped), /is installing or updating .*; let it finish/);
        assert.equal(loadUpdateState(rt, {}).updateSkipped, snap.updateSkipped, source);
      } finally {
        fs.rmSync(rt, { recursive: true, force: true });
      }
    }
  });
});

describe("engine lock renewed while held", () => {
  /** `text` written back as the lock, aged past the stale age by its `ts` and its mtime. */
  const age = (lockPath: string, text: string): string => {
    const aged = text.replace(/"ts":[\d.]+/, '"ts":1');
    fs.writeFileSync(lockPath, aged);
    fs.utimesSync(lockPath, 1, 1);
    return aged;
  };

  it("renews the lock every 60 s through one long step, and never after release", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { rt, eng } = makeRuntimeWithEngine();
    const lockPath = path.join(eng, LOCK_FILENAME);
    try {
      let held = "";
      await withEngineUpdateLock(eng, () => {
        held = fs.readFileSync(lockPath, "utf8");
        const token = /"token":"([^"]+)"/.exec(held)?.[1];
        assert.ok(token !== undefined, held);
        // Eleven minutes with no check and no wait, as in one slow download.
        for (let minute = 1; minute <= 11; minute += 1) {
          const aged = age(lockPath, held);
          t.mock.timers.tick(59_999);
          assert.equal(fs.readFileSync(lockPath, "utf8"), aged, `minute ${minute}: not yet`);
          t.mock.timers.tick(1);
          const renewed = fs.readFileSync(lockPath, "utf8");
          assert.notEqual(renewed, aged, `minute ${minute}`);
          assert.ok(renewed.includes(`"token":"${token}"`), renewed);
          assert.equal(tryAcquireFileLock(lockPath, 600), null, "a second updater finds it busy");
        }
      });
      assert.equal(fs.existsSync(lockPath), false, "released");
      // The same lock back, aged: a timer left running would renew it.
      const aged = age(lockPath, held);
      t.mock.timers.tick(10 * 60_000);
      assert.equal(fs.readFileSync(lockPath, "utf8"), aged);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("leaves an unreadable or another updater's lock alone, and the run goes on", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { rt, eng } = makeRuntimeWithEngine();
    const lockPath = path.join(eng, LOCK_FILENAME);
    try {
      const theirs = await withEngineUpdateLock(eng, () => {
        fs.writeFileSync(lockPath, "");
        t.mock.timers.tick(60_000);
        assert.equal(fs.readFileSync(lockPath, "utf8"), "");
        fs.rmSync(lockPath);
        assert.notEqual(tryAcquireFileLock(lockPath, 600), null);
        const lock = fs.readFileSync(lockPath, "utf8");
        t.mock.timers.tick(60_000);
        assert.equal(fs.readFileSync(lockPath, "utf8"), lock);
        return lock;
      });
      // Not this run's lock to release either.
      assert.equal(fs.readFileSync(lockPath, "utf8"), theirs);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });
});
