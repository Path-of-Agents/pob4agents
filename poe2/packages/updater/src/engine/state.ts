// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  boundLongTokens,
  ENGINE_SUBDIR,
  EXIT_CODES,
  echoPath,
  isRecord,
  ownValue,
  readOptionalString,
  redactSecrets,
} from "@pob4agents/core";
import { isValidEngineDir, resolveDataRoot, resolveGameDir } from "@pob4agents/lua-bridge";
import {
  atomicWriteJson,
  createRuntimeDirPermissionError,
  isPermissionError,
  readJsonRecord,
  releaseFileLock,
  resolveRuntimeDir,
  tryAcquireFileLock,
  UpdateAppError,
} from "@pob4agents/platform";
import {
  OK_STATES,
  POBTOOLS_META_FILENAME,
  type ReleaseSource,
  SEED_DATA_SUBDIRS,
  SEED_POE2_SUBDIRS,
  STATE_BOOTSTRAP_MISSING,
  STATE_DEGRADED_NETWORK,
  STATE_DEGRADED_ROLLBACK,
  STATE_UPDATED,
  UPDATE_STATE_FILENAME,
  UPSTREAM_PIN_FILENAME,
} from "../constants.js";
import { detectLocalLatestTreeVersion, readUpstreamPin } from "./downgrade_guard.js";
import { ensurePosixPermissions } from "./posix_runtime.js";

const VERSION_NUMBER_RE = /<Version\b[^>]*\bnumber\s*=\s*["']([^"']+)["']/i;
const VERSION_BRANCH_RE = /<Version\b[^>]*\bbranch\s*=\s*["']([^"']+)["']/i;
const UPDATE_STATE_LOCK_FILENAME = ".update_state.lock";
const UPDATE_STATE_LOCK_STALE_SEC = 30;
const UPDATE_STATE_LOCK_WAIT_MS = 5_000;
const UPDATE_STATE_LOCK_POLL_MS = 10;
const WIN32_ABSENT_PERM_RETRY_LIMIT = 5;
const SLIM_ROOT_RUNTIME_NAMES: ReadonlySet<string> = new Set([
  "lua51.dll",
  "zlib1.dll",
  "lua-utf8.dll",
  "vcruntime140.dll",
  "vcruntime140_1.dll",
  "msvcp140.dll",
]);

export interface LocalEngineVersions {
  /** Ref recorded by a successful install for this engine directory. */
  readonly installedEngineRef?: string | null | undefined;
  /** Release source recorded by a successful install for this engine directory. */
  readonly installedEngineSource?: ReleaseSource | null | undefined;
  readonly localPobVersion: string | null;
  readonly pobToolsVersion: string | null;
  readonly pobToolsTag: string | null;
  readonly dataVersion: string | null;
  readonly engineRef?: string | null | undefined;
  readonly upstreamCommit?: string | null | undefined;
  readonly latestTreeVersion?: string | null | undefined;
}

export type PobToolsUpdateStatus =
  | "updated"
  | "up_to_date"
  | "update_available"
  | "skipped"
  | "failed";

export interface UpdateStateSnapshot {
  readonly game: "poe2";
  readonly state: string;
  readonly localPobVersion: string | null;
  readonly remotePobVersion: string | null;
  readonly checkedAt: number;
  readonly engineDir: string;
  readonly networkError: string | null;
  readonly userHint: string | null;
  readonly rolledBack?: boolean | undefined;
  readonly source?: string | undefined;
  readonly engineRef?: string | undefined;
  readonly remoteEngineRef?: string | undefined;
  readonly releaseTag?: string | null | undefined;
  readonly remoteReleaseTag?: string | null | undefined;
  readonly offline?: boolean | undefined;
  readonly updateAvailable?: boolean | undefined;
  readonly updateSkipped?: string | undefined;
  /** The GitCode URL that answered HTTP 403 when the check failed (see `gitCodeNotReadyUrl`). */
  readonly gitcodeNotReady?: string | undefined;
  readonly pobManifestEtag?: string | null | undefined;
  readonly pobToolsVersion?: string | null | undefined;
  readonly pobToolsTag?: string | null | undefined;
  readonly dataVersion?: string | null | undefined;
  readonly remotePobToolsVersion?: string | null | undefined;
  readonly remotePobToolsTag?: string | null | undefined;
  readonly remoteDataVersion?: string | null | undefined;
  readonly pobToolsUpdateStatus?: PobToolsUpdateStatus | undefined;
  readonly pobToolsUpdateReason?: string | null | undefined;
  readonly updatedFilesCount?: number | undefined;
  readonly deletedFilesCount?: number | undefined;
  readonly pobFilesChanged?: number | undefined;
  readonly pobFilesDeleted?: number | undefined;
  readonly signatureVerified?: boolean | undefined;
  readonly manifestSignatureVerified?: boolean | undefined;
  readonly pobToolsSignatureVerified?: boolean | undefined;
  readonly engineBundleSha256?: string | null | undefined;
  readonly zhPackBundleSha256?: string | null | undefined;
  readonly upstreamCommit?: string | null | undefined;
  readonly latestTreeVersion?: string | null | undefined;
  readonly engineDowngradeBlocked?: boolean | undefined;
  readonly engineUpdateSkippedReason?: string | null | undefined;
  readonly probe?: Readonly<Record<string, unknown>> | undefined;
}

/** Reject CLI release tags (`poe2-vX.Y.Z`) mistakenly persisted as PoB2 engine versions. */
export function sanitizePobEngineVersion(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /^poe2-v/i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Single SSOT for `engineDir` identity normalization across lock keys, state lookup,
 * multi-engine persistence, and status checks.
 * - Trims and resolves non-empty paths; returns `null` for missing/blank paths so they
 *   NEVER match any active engine directory.
 * - Folds case on `win32` (using explicit `platform` for cross-platform determinism) and
 *   preserves exact case on POSIX.
 */
export function normalizeEngineDirKey(
  engineDir: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (typeof engineDir !== "string") {
    return null;
  }
  const trimmed = engineDir.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (platform === "win32") {
    const isWinStyle = /^[A-Za-z]:[\\/]/.test(trimmed) || /^\\\\/.test(trimmed);
    const resolved = isWinStyle ? path.win32.resolve(trimmed) : path.resolve(trimmed);
    return resolved.toLowerCase();
  }
  return trimmed.startsWith("/") ? path.posix.resolve(trimmed) : path.resolve(trimmed);
}

export function isSameEngineDir(
  a: string | null | undefined,
  b: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const ka = normalizeEngineDirKey(a, platform);
  const kb = normalizeEngineDirKey(b, platform);
  return ka !== null && kb !== null && ka === kb;
}

function stripNestedEngines(record: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== "engines"));
}

function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Short cross-process mutex guarding read-modify-write of shared `runtimeDir/update_state.json`
 * so concurrent updaters on distinct `engineDir` paths never drop each other's `engines` entry.
 */
function withUpdateStateLock<T>(filePath: string, run: () => T): T {
  const parent = path.dirname(path.resolve(filePath));
  try {
    fs.mkdirSync(parent, { recursive: true });
  } catch (err) {
    if (isPermissionError(err)) {
      throw createRuntimeDirPermissionError(filePath, err);
    }
    throw err;
  }
  const lockPath = path.join(parent, UPDATE_STATE_LOCK_FILENAME);
  const deadline = Date.now() + UPDATE_STATE_LOCK_WAIT_MS;
  let absentPermRetries = 0;
  let token: string | null = null;
  while (token === null) {
    try {
      token = tryAcquireFileLock(lockPath, UPDATE_STATE_LOCK_STALE_SEC);
    } catch (err) {
      const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
      const retryableWin32 =
        process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
      if (retryableWin32 && Date.now() < deadline) {
        if (!fs.existsSync(lockPath)) {
          absentPermRetries += 1;
          if (absentPermRetries > WIN32_ABSENT_PERM_RETRY_LIMIT) {
            throw createRuntimeDirPermissionError(lockPath, err);
          }
        } else {
          absentPermRetries = 0;
        }
        sleepSyncMs(UPDATE_STATE_LOCK_POLL_MS);
        continue;
      }
      if (isPermissionError(err)) {
        throw createRuntimeDirPermissionError(lockPath, err);
      }
      throw err;
    }
    if (token !== null) {
      break;
    }
    if (Date.now() >= deadline) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Timed out waiting for PoB2 update state lock at ${echoPath(lockPath)}.`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    sleepSyncMs(UPDATE_STATE_LOCK_POLL_MS);
  }
  try {
    return run();
  } finally {
    releaseFileLock(lockPath, token);
  }
}

export function getUpdateStatePath(
  runtimeDir?: string | null | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): string {
  return path.join(resolveRuntimeDir(runtimeDir, { env }), UPDATE_STATE_FILENAME);
}

export function loadUpdateState(
  runtimeDir?: string | null | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): Record<string, unknown> {
  return readJsonRecord(getUpdateStatePath(runtimeDir, env)) ?? {};
}

export function loadUpdateStateForEngine(
  engineDir: string | null | undefined,
  runtimeDir?: string | null | undefined,
  options: {
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): Record<string, unknown> {
  const plat = options.platform ?? process.platform;
  const targetKey = normalizeEngineDirKey(engineDir, plat);
  if (targetKey === null) {
    return {};
  }
  const raw = loadUpdateState(runtimeDir, options.env);
  if (Object.keys(raw).length === 0) {
    return {};
  }
  const enginesRaw = ownValue(raw, "engines");
  if (isRecord(enginesRaw)) {
    const direct = ownValue(enginesRaw, targetKey);
    if (isRecord(direct)) {
      return stripNestedEngines(direct);
    }
    for (const [entryKey, entryVal] of Object.entries(enginesRaw)) {
      if (!isRecord(entryVal)) {
        continue;
      }
      const entryDir = readOptionalString(entryVal, "engineDir");
      if (
        isSameEngineDir(entryDir, engineDir, plat) ||
        normalizeEngineDirKey(entryKey, plat) === targetKey
      ) {
        return stripNestedEngines(entryVal);
      }
    }
  }
  // Legacy flat snapshot fallback: inherit ONLY when top-level `engineDir` explicitly matches.
  if (isSameEngineDir(readOptionalString(raw, "engineDir"), engineDir, plat)) {
    return stripNestedEngines(raw);
  }
  return {};
}

export function saveUpdateState(
  state: UpdateStateSnapshot | Readonly<Record<string, unknown>>,
  runtimeDir?: string | null | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  options: { readonly platform?: NodeJS.Platform | undefined } = {},
): string {
  const filePath = getUpdateStatePath(runtimeDir, env);
  const plat = options.platform ?? process.platform;
  const entry: Record<string, unknown> = { ...stripNestedEngines(state), game: "poe2" };
  const targetKey = normalizeEngineDirKey(readOptionalString(entry, "engineDir"), plat);
  return withUpdateStateLock(filePath, () => {
    const enginesMap = new Map<string, Record<string, unknown>>();
    const existing = readJsonRecord(filePath);
    if (existing !== null) {
      const existingEngines = ownValue(existing, "engines");
      if (isRecord(existingEngines)) {
        for (const [k, v] of Object.entries(existingEngines)) {
          if (!isRecord(v)) {
            continue;
          }
          const entryNorm =
            normalizeEngineDirKey(readOptionalString(v, "engineDir"), plat) ??
            normalizeEngineDirKey(k, plat);
          if (entryNorm !== null) {
            enginesMap.set(entryNorm, stripNestedEngines(v));
          }
        }
      }
      const existingTopKey = normalizeEngineDirKey(readOptionalString(existing, "engineDir"), plat);
      if (existingTopKey !== null && !enginesMap.has(existingTopKey)) {
        enginesMap.set(existingTopKey, stripNestedEngines(existing));
      }
    }
    if (targetKey !== null) {
      enginesMap.set(targetKey, entry);
    }
    atomicWriteJson(filePath, {
      ...entry,
      ...(enginesMap.size > 0 ? { engines: Object.fromEntries(enginesMap) } : {}),
    });
    return filePath;
  });
}

export function detectLocalVersions(
  engineDir: string | null | undefined,
  runtimeDir?: string | null | undefined,
  options: {
    readonly dataDir?: string | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): LocalEngineVersions {
  let pobVer: string | null = null;
  let manifestBranch: string | null = null;
  let pobtoolsVer: string | null = null;
  let pobtoolsTag: string | null = null;
  let dataVer: string | null = null;
  let persistedEngineRef: string | null = null;
  let installedEngineRef: string | null = null;
  let installedEngineSource: ReleaseSource | null = null;
  let upstreamCommit: string | null = null;
  let latestTreeVersion: string | null = null;

  const trimmedEngineDir = engineDir?.trim() ?? "";
  if (trimmedEngineDir.length > 0) {
    const eng = path.resolve(trimmedEngineDir);
    const gameDir = resolveGameDir(eng);
    const manifestPath = path.join(gameDir, "manifest.xml");
    if (fs.existsSync(manifestPath)) {
      try {
        const xml = fs.readFileSync(manifestPath, "utf8");
        const m = VERSION_NUMBER_RE.exec(xml);
        if (m?.[1]) {
          pobVer = m[1].trim();
        }
        const bm = VERSION_BRANCH_RE.exec(xml);
        if (bm?.[1]) {
          const trimmedBranch = bm[1].trim();
          if (trimmedBranch.length > 0) {
            manifestBranch = trimmedBranch;
          }
        }
      } catch {
        // Ignore unreadable manifest.
      }
    }

    const transPath = path.join(
      resolveDataRoot(eng, options.dataDir, options.env),
      "translations_version.json",
    );
    const tdata = readJsonRecord(transPath);
    if (tdata !== null) {
      const dv = readOptionalString(tdata, "dataVersion");
      if (dv && dv.trim().length > 0) {
        dataVer = dv.trim();
      }
    }

    const mdata = readJsonRecord(path.join(eng, POBTOOLS_META_FILENAME));
    if (mdata !== null) {
      pobtoolsVer = readOptionalString(mdata, "pobToolsVersion") ?? pobtoolsVer;
      pobtoolsTag = readOptionalString(mdata, "pobToolsTag") ?? pobtoolsTag;
      dataVer = dataVer ?? readOptionalString(mdata, "dataVersion") ?? null;
    }

    const pin = readUpstreamPin(gameDir);
    if (pin !== null) {
      upstreamCommit = pin.upstreamRef;
      latestTreeVersion = pin.latestTreeVersion;
    }
    const diskTreeVer = detectLocalLatestTreeVersion(gameDir);
    if (diskTreeVer !== null) {
      latestTreeVersion = diskTreeVer;
    }
  }

  const prev = loadUpdateStateForEngine(engineDir, runtimeDir, {
    env: options.env,
    platform: options.platform,
  });
  if (Object.keys(prev).length > 0) {
    pobVer = pobVer ?? readOptionalString(prev, "localPobVersion") ?? null;
    pobtoolsVer = pobtoolsVer ?? readOptionalString(prev, "pobToolsVersion") ?? null;
    pobtoolsTag = pobtoolsTag ?? readOptionalString(prev, "pobToolsTag") ?? null;
    dataVer = dataVer ?? readOptionalString(prev, "dataVersion") ?? null;
    upstreamCommit = upstreamCommit ?? readOptionalString(prev, "upstreamCommit") ?? null;
    latestTreeVersion = latestTreeVersion ?? readOptionalString(prev, "latestTreeVersion") ?? null;
    const prevRef = readOptionalString(prev, "engineRef")?.trim();
    if (prevRef && prevRef.length > 0) {
      persistedEngineRef = prevRef;
    }
    if (prev.state === STATE_UPDATED && prev.source !== "offline-seed") {
      if (prevRef && prevRef.length > 0) {
        installedEngineRef = prevRef;
      }
      const prevSource = readOptionalString(prev, "source")?.trim().toLowerCase();
      if (prevSource === "gitcode") {
        installedEngineSource = "gitcode";
      } else if (prevSource === undefined || prevSource.length === 0 || prevSource === "github") {
        installedEngineSource = "github";
      }
    }
  }

  return {
    localPobVersion: pobVer,
    pobToolsVersion: pobtoolsVer,
    pobToolsTag: pobtoolsTag,
    dataVersion: dataVer,
    engineRef: persistedEngineRef ?? manifestBranch,
    installedEngineRef,
    installedEngineSource,
    ...(upstreamCommit !== null ? { upstreamCommit } : {}),
    ...(latestTreeVersion !== null ? { latestTreeVersion } : {}),
  };
}

export function buildUserHint(
  stateName: string,
  options: {
    readonly localPobVersion?: string | null | undefined;
    readonly networkError?: string | null | undefined;
    readonly rolledBack?: boolean | undefined;
    readonly source?: string | null | undefined;
  } = {},
): string | null {
  if (OK_STATES.has(stateName)) {
    return null;
  }
  const ver = options.localPobVersion || "unknown";
  const safeErr = options.networkError ? boundLongTokens(redactSecrets(options.networkError)) : "";
  const errTail = safeErr.length > 0 ? ` (${safeErr})` : "";
  if (stateName === STATE_DEGRADED_NETWORK) {
    if (options.source === "gitcode") {
      return (
        `GitCode update check failed for PoB2 (local ${ver}${errTail}). ` +
        "Check network/proxy (POB2_PROXY), switch back to GitHub (--source github / POB2_GITHUB_MIRROR), or pass POB2_ENGINE_DIR to an existing PoE2 engine."
      );
    }
    return (
      `GitHub update check failed for PoB2 (local ${ver}${errTail}). ` +
      "Set POB2_GITHUB_MIRROR / POB2_SOURCE=gitcode / POB2_PROXY or pass POB2_ENGINE_DIR to an existing PoE2 engine."
    );
  }
  if (stateName === STATE_BOOTSTRAP_MISSING) {
    if (options.source === "gitcode") {
      return (
        `No runnable PoB2 slim engine found${errTail}. ` +
        "Run `pob2 bootstrap --source gitcode` (or set POB2_SOURCE=gitcode / POB2_PROXY / --from-dir / POB2_ENGINE_DIR)."
      );
    }
    return (
      `No runnable PoB2 slim engine found${errTail}. ` +
      "Run `pob2 bootstrap` (add `--source gitcode` or set POB2_SOURCE=gitcode in China/domestic networks; also supports POB2_PROXY, POB2_GITHUB_MIRROR, --from-dir, or POB2_ENGINE_DIR)."
    );
  }
  if (stateName === STATE_DEGRADED_ROLLBACK) {
    const tail = options.rolledBack
      ? `rolled back to ${ver}`
      : "rollback incomplete; run `pob2 stop`";
    return `PoB2 engine gate probe failed${errTail}; ${tail}.`;
  }
  return `PoB2 updater state=${stateName} (local ${ver}${errTail}).`;
}

export function getUpdateWarning(state: Readonly<Record<string, unknown>> | null): string | null {
  if (state === null) {
    return null;
  }
  const st = (readOptionalString(state, "state") ?? "").trim();
  if (st.length === 0 || OK_STATES.has(st)) {
    return null;
  }
  const hint = readOptionalString(state, "userHint");
  if (hint && hint.trim().length > 0) {
    return hint.trim();
  }
  return buildUserHint(st, {
    localPobVersion: readOptionalString(state, "localPobVersion") ?? null,
    networkError: readOptionalString(state, "networkError") ?? null,
    rolledBack: state.rolledBack === true,
    source: readOptionalString(state, "source") ?? null,
  });
}

export function formatStderrUpdateAlert(
  state: Readonly<Record<string, unknown>> | null,
): string | null {
  const warning = getUpdateWarning(state);
  if (warning === null || state === null) {
    return null;
  }
  const st = readOptionalString(state, "state") || "unknown";
  const ver = readOptionalString(state, "localPobVersion") || "unknown";
  return `[pob2 | ${st} | PoB2 ${ver}] ${warning}`;
}

function copyDirRecursive(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

/**
 * Copy ONLY slim PoE2 + Data/{bridge,poe2} + bin/ files from a local read-only seed dir
 * (used for `--from-dir` offline/airgapped installation; zero `pob-zh.exe`).
 */
export function seedFromLocalDir(
  fromDir: string,
  targetDir: string,
  options: {
    readonly platform?: NodeJS.Platform | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly skipValidation?: boolean | undefined;
  } = {},
): boolean {
  const src = path.resolve(fromDir);
  const dst = path.resolve(targetDir);
  if (!options.skipValidation && !isValidEngineDir(src, options)) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Offline PoE2 seed directory is invalid or incomplete: ${echoPath(src)} (extract pob2-engine.zip and pob2-zh-pack.zip into the SAME directory; PoE2/ and Data/bridge must both exist there, and POSIX seeds also need bin/luajit)`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const srcGame = resolveGameDir(src);
  const dstGame = path.join(dst, ENGINE_SUBDIR);
  fs.mkdirSync(dstGame, { recursive: true });
  for (const entry of fs.readdirSync(srcGame, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    const low = entry.name.toLowerCase();
    if (low === "pob-zh.exe") {
      continue;
    }
    if (
      low.endsWith(".lua") ||
      low.endsWith(".xml") ||
      low === UPSTREAM_PIN_FILENAME.toLowerCase() ||
      SLIM_ROOT_RUNTIME_NAMES.has(low)
    ) {
      fs.copyFileSync(path.join(srcGame, entry.name), path.join(dstGame, entry.name));
    }
  }
  for (const sub of SEED_POE2_SUBDIRS) {
    const srcSub = path.join(srcGame, sub);
    if (fs.existsSync(srcSub) && fs.statSync(srcSub).isDirectory()) {
      copyDirRecursive(srcSub, path.join(dstGame, sub));
    }
  }

  const srcData = resolveDataRoot(src, undefined, options.env);
  const dstData = path.join(dst, "Data");
  fs.mkdirSync(dstData, { recursive: true });
  for (const sub of SEED_DATA_SUBDIRS) {
    const srcSub = path.join(srcData, sub);
    if (fs.existsSync(srcSub) && fs.statSync(srcSub).isDirectory()) {
      copyDirRecursive(srcSub, path.join(dstData, sub));
    }
  }
  const transFile = path.join(srcData, "translations_version.json");
  if (fs.existsSync(transFile) && fs.statSync(transFile).isFile()) {
    fs.copyFileSync(transFile, path.join(dstData, "translations_version.json"));
  }
  const metaFile = path.join(src, POBTOOLS_META_FILENAME);
  if (fs.existsSync(metaFile) && fs.statSync(metaFile).isFile()) {
    fs.copyFileSync(metaFile, path.join(dst, POBTOOLS_META_FILENAME));
  }
  const srcBin = path.join(src, "bin");
  if (fs.existsSync(srcBin) && fs.statSync(srcBin).isDirectory()) {
    copyDirRecursive(srcBin, path.join(dst, "bin"));
    ensurePosixPermissions(dst, options.platform);
  }
  return isValidEngineDir(dst, options);
}
