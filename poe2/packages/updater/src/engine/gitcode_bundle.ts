// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, isRecord, readOptionalString } from "@pob4agents/core";
import { isProgrammingError, UpdateAppError } from "@pob4agents/platform";
import {
  POB2_DEFAULT_BRANCH,
  POB2_ENGINE_BUNDLE_NAME,
  POB2_ZH_PACK_BUNDLE_NAME,
  POBTOOLS_DATA_ONLY_PREFIXES,
  POBTOOLS_META_FILENAME,
  SEED_POE2_SUBDIRS,
  STATE_DEGRADED_NETWORK,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
  UPSTREAM_PIN_FILENAME,
} from "../constants.js";
import { EngineGateError, EngineLockError } from "../errors.js";
import { gitCodeNotReadyUrl } from "../net/gitcode_wait.js";
import { isSignatureVerificationError } from "../net/signature.js";
import { extractZipSafely } from "../zh_pack/zip_extract.js";
import { detectLocalLatestTreeVersion, readUpstreamPin } from "./downgrade_guard.js";
import { assertEngineLockStillHeld, STAGING_DIRNAME, withEngineUpdateLock } from "./engine_lock.js";
import {
  downloadAndVerifyGitCodeBundle,
  extractRequiredBundleShas,
  fetchVerifiedGitCodeSums,
  type GitCodeFetchOptions,
  resolveGitCodeReleaseTag,
  runParallelAbortable,
  type VerifiedGitCodeSums,
} from "./gitcode_fetch.js";
import {
  diffPobManifest,
  type PobManifest,
  parsePobManifest,
  SLIM_WIN32_RUNTIME_DLLS,
} from "./manifest.js";
import { ensurePosixPermissions } from "./posix_runtime.js";
import {
  applyStagedFilesWithGate,
  defaultEngineGateProbe,
  type EngineProbeFn,
  makeLockSkippedRecord,
  makeSnapshotRecord,
} from "./staging.js";
import { type LocalEngineVersions, loadUpdateState, type UpdateStateSnapshot } from "./state.js";

export { resolveGitCodeReleaseTag, runParallelAbortable };

export interface GitCodeInstallOptions extends GitCodeFetchOptions {
  readonly engDir: string;
  readonly rtDir: string;
  readonly platform: NodeJS.Platform;
  readonly includeZh?: boolean | undefined;
  readonly probeFn?: EngineProbeFn | undefined;
}

function removeIfSymlinkOrFile(targetPath: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

// So a caller that did not wait (the CLI over the daemon) can wait for that URL and ask again.
function gitCodeNotReadyField(err: unknown): { readonly gitcodeNotReady?: string } {
  const url = gitCodeNotReadyUrl(err);
  return url !== null ? { gitcodeNotReady: url } : {};
}

function readNormalizedSha256(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | null {
  const raw = readOptionalString(record, key)?.trim().toLowerCase() ?? "";
  return /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}

function preservedInstalledMeta(
  localVers: LocalEngineVersions | null,
  prevState: Readonly<Record<string, unknown>>,
): Partial<UpdateStateSnapshot> {
  const prevTag = readOptionalString(prevState, "releaseTag") ?? null;
  const localPobVersion =
    localVers?.localPobVersion ?? readOptionalString(prevState, "localPobVersion") ?? null;
  const pobToolsVersion =
    localVers?.pobToolsVersion ?? readOptionalString(prevState, "pobToolsVersion") ?? null;
  const pobToolsTag =
    localVers?.pobToolsTag ?? readOptionalString(prevState, "pobToolsTag") ?? null;
  const dataVersion =
    localVers?.dataVersion ?? readOptionalString(prevState, "dataVersion") ?? null;
  const engineBundleSha256 = readNormalizedSha256(prevState, "engineBundleSha256");
  const zhPackBundleSha256 = readNormalizedSha256(prevState, "zhPackBundleSha256");
  const upstreamCommit =
    localVers?.upstreamCommit ?? readOptionalString(prevState, "upstreamCommit") ?? null;
  const latestTreeVersion =
    localVers?.latestTreeVersion ?? readOptionalString(prevState, "latestTreeVersion") ?? null;
  return {
    localPobVersion,
    pobToolsVersion,
    pobToolsTag,
    dataVersion,
    releaseTag: prevTag,
    ...(engineBundleSha256 !== null ? { engineBundleSha256 } : {}),
    ...(zhPackBundleSha256 !== null ? { zhPackBundleSha256 } : {}),
    ...(upstreamCommit !== null ? { upstreamCommit } : {}),
    ...(latestTreeVersion !== null ? { latestTreeVersion } : {}),
  };
}

function readZhMeta(metaPath: string | undefined): {
  readonly pobToolsVersion: string | null;
  readonly pobToolsTag: string | null;
  readonly dataVersion: string | null;
} {
  if (metaPath === undefined || !fs.existsSync(metaPath)) {
    return { pobToolsVersion: null, pobToolsTag: null, dataVersion: null };
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (!isRecord(raw)) {
      return { pobToolsVersion: null, pobToolsTag: null, dataVersion: null };
    }
    return {
      pobToolsVersion: readOptionalString(raw, "pobToolsVersion") ?? null,
      pobToolsTag: readOptionalString(raw, "pobToolsTag") ?? null,
      dataVersion: readOptionalString(raw, "dataVersion") ?? null,
    };
  } catch {
    return { pobToolsVersion: null, pobToolsTag: null, dataVersion: null };
  }
}

function collectBundleDeletedEngineRelPaths(params: {
  readonly engDir: string;
  readonly newManifest: PobManifest;
  readonly staged: ReadonlyMap<string, string>;
  readonly includeWin32Runtime: boolean;
}): string[] {
  const poe2Dir = path.join(path.resolve(params.engDir), "PoE2");
  if (!fs.existsSync(poe2Dir)) {
    return [];
  }
  const stagedLower = new Set<string>();
  for (const rel of params.staged.keys()) {
    stagedLower.add(rel.replaceAll("\\", "/").toLowerCase());
  }
  const deleted = new Map<string, string>();
  const addCandidate = (relPath: string): void => {
    const posix = relPath.replaceAll("\\", "/");
    const key = posix.toLowerCase();
    if (!stagedLower.has(key) && !deleted.has(key)) {
      deleted.set(key, posix);
    }
  };

  // 1. Old PoE2/manifest.xml diff (captures removed files anywhere in PoE2/).
  const manifestDiff = diffPobManifest(poe2Dir, params.newManifest, {
    verifyLocalSha1: false,
    slim: true,
    includeWin32Runtime: params.includeWin32Runtime,
    gameSubdir: "PoE2",
  });
  for (const rel of manifestDiff.toDelete) {
    addCandidate(rel);
  }

  // 2. Managed PoE2 subdirectories diff (catches orphans even if old manifest.xml was missing/corrupt).
  for (const subdir of SEED_POE2_SUBDIRS) {
    const subRoot = path.join(poe2Dir, subdir);
    if (!fs.existsSync(subRoot)) {
      continue;
    }
    const stack: string[] = [subRoot];
    while (stack.length > 0) {
      const dir = stack.pop();
      if (dir === undefined) {
        continue;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          const relFromPoe2 = path.relative(poe2Dir, full).replaceAll("\\", "/");
          addCandidate(path.posix.join("PoE2", relFromPoe2));
        }
      }
    }
  }

  // 3. Remove stale .pob2_upstream_pin.json when the new bundle does not ship a pin file.
  const pinFile = path.join(poe2Dir, UPSTREAM_PIN_FILENAME);
  if (fs.existsSync(pinFile)) {
    addCandidate(path.posix.join("PoE2", UPSTREAM_PIN_FILENAME));
  }

  return [...deleted.values()].sort();
}

async function stageGitCodeDualBundles(
  tag: string,
  options: GitCodeInstallOptions,
  prefetchedSums?: VerifiedGitCodeSums,
): Promise<{
  readonly staged: Map<string, string>;
  readonly manifest: PobManifest;
  readonly pobVersion: string;
  readonly pobToolsVersion: string | null;
  readonly pobToolsTag: string | null;
  readonly dataVersion: string | null;
  readonly engineBundleSha256: string;
  readonly zhPackBundleSha256: string;
  readonly upstreamCommit: string | null;
  readonly latestTreeVersion: string | null;
  readonly signatureVerified: boolean;
  readonly manifestSignatureVerified: boolean;
  readonly pobToolsSignatureVerified: boolean;
}> {
  const verifiedSums = prefetchedSums ?? (await fetchVerifiedGitCodeSums(tag, options));
  const { engineSha, zhPackSha } = extractRequiredBundleShas(
    verifiedSums.sums,
    tag,
    options.source ?? "gitcode",
  );

  const [engineBundle, zhBundle] = await runParallelAbortable(
    (signal) =>
      downloadAndVerifyGitCodeBundle(tag, POB2_ENGINE_BUNDLE_NAME, engineSha, signal, options),
    (signal) =>
      downloadAndVerifyGitCodeBundle(tag, POB2_ZH_PACK_BUNDLE_NAME, zhPackSha, signal, options),
  );

  // The bundles were downloaded into memory, maybe for minutes: an updater that took the lock
  // over meanwhile owns `.staging` now, so stop before the first write to it.
  assertEngineLockStillHeld(options.engDir, "before this one staged its download");
  const stagingDir = path.join(options.engDir, STAGING_DIRNAME);
  removeIfSymlinkOrFile(stagingDir);
  fs.mkdirSync(stagingDir, { recursive: true });
  const engExtractDir = path.join(stagingDir, "_gitcode_engine");
  const zhExtractDir = path.join(stagingDir, "_gitcode_zh");
  fs.rmSync(engExtractDir, { recursive: true, force: true });
  fs.rmSync(zhExtractDir, { recursive: true, force: true });

  try {
    const engineFiles = extractZipSafely(engineBundle.bytes, engExtractDir, {
      onlyPrefixes: ["PoE2"],
    });
    const manifestPath = engineFiles.get("PoE2/manifest.xml");
    if (manifestPath === undefined || !engineFiles.has("PoE2/Launch.lua")) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `'${POB2_ENGINE_BUNDLE_NAME}' is missing required PoE2/manifest.xml or PoE2/Launch.lua.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (
      options.platform === "win32" &&
      (!engineFiles.has("PoE2/lua51.dll") || !engineFiles.has("PoE2/zlib1.dll"))
    ) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `'${POB2_ENGINE_BUNDLE_NAME}' is missing required Windows runtime DLLs (PoE2/lua51.dll, PoE2/zlib1.dll).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const manifest = parsePobManifest(fs.readFileSync(manifestPath, "utf8"), {
      includeWin32Runtime: options.platform === "win32",
      slim: true,
    });
    const extractedPoe2Dir = path.join(engExtractDir, "PoE2");
    const upstreamPin = readUpstreamPin(extractedPoe2Dir);
    const upstreamCommit = upstreamPin?.upstreamRef ?? null;
    const latestTreeVersion =
      detectLocalLatestTreeVersion(extractedPoe2Dir) ?? upstreamPin?.latestTreeVersion ?? null;

    const includeZh = options.includeZh !== false;
    const zhPrefixes = includeZh
      ? [...POBTOOLS_DATA_ONLY_PREFIXES, POBTOOLS_META_FILENAME]
      : ["Data/bridge", POBTOOLS_META_FILENAME];
    const zhFiles = extractZipSafely(zhBundle.bytes, zhExtractDir, {
      skipPrefixes: ["PoE1", "PoE2"],
      onlyPrefixes: zhPrefixes,
    });
    if (!zhFiles.has("Data/bridge/bridge.lua")) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `'${POB2_ZH_PACK_BUNDLE_NAME}' is missing required Data/bridge/bridge.lua.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const zhMeta = readZhMeta(zhFiles.get(POBTOOLS_META_FILENAME));

    const staged = new Map<string, string>();
    for (const [rel, full] of engineFiles.entries()) {
      if (options.platform !== "win32") {
        const parts = rel.split("/");
        if (parts.length === 2 && SLIM_WIN32_RUNTIME_DLLS.has((parts[1] ?? "").toLowerCase())) {
          continue;
        }
      }
      staged.set(rel, full);
    }
    for (const [rel, full] of zhFiles.entries()) {
      staged.set(rel, full);
    }

    const manifestSignatureVerified =
      verifiedSums.sumsSignatureVerified && engineBundle.sha256Verified;
    const pobToolsSignatureVerified = verifiedSums.sumsSignatureVerified && zhBundle.sha256Verified;
    return {
      staged,
      manifest,
      pobVersion: manifest.version,
      pobToolsVersion: zhMeta.pobToolsVersion,
      pobToolsTag: zhMeta.pobToolsTag,
      dataVersion: zhMeta.dataVersion,
      engineBundleSha256: engineBundle.sha256,
      zhPackBundleSha256: zhBundle.sha256,
      upstreamCommit,
      latestTreeVersion,
      signatureVerified: manifestSignatureVerified && pobToolsSignatureVerified,
      manifestSignatureVerified,
      pobToolsSignatureVerified,
    };
  } catch (err) {
    fs.rmSync(engExtractDir, { recursive: true, force: true });
    fs.rmSync(zhExtractDir, { recursive: true, force: true });
    throw err;
  }
}

export async function bootstrapEngineFromGitCode(
  options: GitCodeInstallOptions,
): Promise<UpdateStateSnapshot> {
  const bundleSource = options.source ?? "gitcode";
  const prevState = loadUpdateState(options.rtDir, options.env);
  const tag = await resolveGitCodeReleaseTag(options);
  const prepared = await stageGitCodeDualBundles(tag, options);
  const gateProbe: EngineProbeFn =
    options.probeFn ??
    ((dir) => defaultEngineGateProbe(dir, { env: options.env, platform: options.platform }));
  const deletedRelPaths = collectBundleDeletedEngineRelPaths({
    engDir: options.engDir,
    newManifest: prepared.manifest,
    staged: prepared.staged,
    includeWin32Runtime: options.platform === "win32",
  });
  const applyRes = await applyStagedFilesWithGate(options.engDir, prepared.staged, {
    deletedRelPaths,
    probeFn: gateProbe,
  });
  if (!applyRes.ok) {
    const errMsg = applyRes.error ?? "gate_result failed";
    makeSnapshotRecord(STATE_DEGRADED_ROLLBACK, options.engDir, options.rtDir, options.env, {
      ...preservedInstalledMeta(null, prevState),
      remotePobVersion: prepared.pobVersion,
      remoteReleaseTag: tag,
      source: bundleSource,
      networkError: errMsg,
      rolledBack: applyRes.rolledBack,
    });
    throw new EngineGateError(errMsg);
  }
  ensurePosixPermissions(options.engDir, options.platform);
  return makeSnapshotRecord(STATE_UPDATED, options.engDir, options.rtDir, options.env, {
    engineRef: POB2_DEFAULT_BRANCH,
    localPobVersion: prepared.pobVersion,
    remotePobVersion: prepared.pobVersion,
    pobToolsVersion: prepared.pobToolsVersion,
    pobToolsTag: prepared.pobToolsTag,
    dataVersion: prepared.dataVersion,
    source: bundleSource,
    releaseTag: tag,
    engineBundleSha256: prepared.engineBundleSha256,
    zhPackBundleSha256: prepared.zhPackBundleSha256,
    ...(prepared.upstreamCommit !== null ? { upstreamCommit: prepared.upstreamCommit } : {}),
    ...(prepared.latestTreeVersion !== null
      ? { latestTreeVersion: prepared.latestTreeVersion }
      : {}),
    updatedFilesCount: prepared.staged.size,
    deletedFilesCount: deletedRelPaths.length,
    signatureVerified: prepared.signatureVerified,
    manifestSignatureVerified: prepared.manifestSignatureVerified,
    pobToolsSignatureVerified: prepared.pobToolsSignatureVerified,
    ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
  });
}

export async function checkAndApplyGitCodeUpdates(
  options: GitCodeInstallOptions & {
    readonly localVers: LocalEngineVersions;
    readonly prevState: Readonly<Record<string, unknown>>;
    readonly checkOnly?: boolean | undefined;
    readonly force?: boolean | undefined;
  },
): Promise<UpdateStateSnapshot> {
  const bundleSource = options.source ?? "gitcode";
  const preserved = preservedInstalledMeta(options.localVers, options.prevState);
  const prevTag = preserved.releaseTag ?? null;
  const prevEngineSha = preserved.engineBundleSha256 ?? null;
  const prevZhSha = preserved.zhPackBundleSha256 ?? null;
  const isFatalCheckError = (err: unknown): boolean =>
    isProgrammingError(err) ||
    isSignatureVerificationError(err) ||
    (err instanceof AppError && err.code === "POE2-INVALID-ARGS");

  const persist = options.checkOnly !== true;
  let tag: string;
  try {
    tag = await resolveGitCodeReleaseTag(options);
  } catch (err) {
    if (isFatalCheckError(err)) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    return makeSnapshotRecord(
      STATE_DEGRADED_NETWORK,
      options.engDir,
      options.rtDir,
      options.env,
      {
        ...preserved,
        source: bundleSource,
        networkError: detail,
        ...gitCodeNotReadyField(err),
      },
      { persist },
    );
  }

  let verifiedSums: VerifiedGitCodeSums | undefined;
  let remoteEngineSha: string | null = null;
  let remoteZhSha: string | null = null;
  let sameTagBundleChanged = false;
  if (options.force !== true && prevTag === tag) {
    try {
      verifiedSums = await fetchVerifiedGitCodeSums(tag, options);
      const required = extractRequiredBundleShas(verifiedSums.sums, tag, bundleSource);
      remoteEngineSha = required.engineSha;
      remoteZhSha = required.zhPackSha;
      sameTagBundleChanged =
        (prevEngineSha !== null && prevEngineSha !== remoteEngineSha) ||
        (prevZhSha !== null && prevZhSha !== remoteZhSha);
    } catch (err) {
      if (isFatalCheckError(err)) {
        throw err;
      }
      const detail = err instanceof Error ? err.message : String(err);
      return makeSnapshotRecord(
        STATE_DEGRADED_NETWORK,
        options.engDir,
        options.rtDir,
        options.env,
        {
          ...preserved,
          remoteReleaseTag: tag,
          source: bundleSource,
          networkError: detail,
          ...gitCodeNotReadyField(err),
        },
        { persist },
      );
    }
  }

  const needsUpdate = options.force === true || prevTag !== tag || sameTagBundleChanged;
  if (!needsUpdate || options.checkOnly === true) {
    // Never backfill remote SHA-256 hashes during read-only --check: doing so on a legacy
    // snapshot without hashes would mask a subsequent same-tag re-upload.
    const shouldBackfill = !needsUpdate && options.checkOnly !== true;
    const backfillEngineSha = shouldBackfill ? (prevEngineSha ?? remoteEngineSha) : prevEngineSha;
    const backfillZhSha = shouldBackfill ? (prevZhSha ?? remoteZhSha) : prevZhSha;
    return makeSnapshotRecord(
      STATE_UP_TO_DATE,
      options.engDir,
      options.rtDir,
      options.env,
      {
        ...preserved,
        remotePobVersion: needsUpdate
          ? tag
          : (readOptionalString(options.prevState, "remotePobVersion") ??
            options.localVers.localPobVersion),
        source: bundleSource,
        releaseTag: options.checkOnly ? prevTag : tag,
        remoteReleaseTag: tag,
        ...(backfillEngineSha !== null ? { engineBundleSha256: backfillEngineSha } : {}),
        ...(backfillZhSha !== null ? { zhPackBundleSha256: backfillZhSha } : {}),
        updateAvailable: needsUpdate,
      },
      { persist },
    );
  }

  try {
    return await withEngineUpdateLock(options.engDir, async () => {
      const prepared = await stageGitCodeDualBundles(tag, options, verifiedSums);
      const deletedRelPaths = collectBundleDeletedEngineRelPaths({
        engDir: options.engDir,
        newManifest: prepared.manifest,
        staged: prepared.staged,
        includeWin32Runtime: options.platform === "win32",
      });
      const applyRes = await applyStagedFilesWithGate(options.engDir, prepared.staged, {
        deletedRelPaths,
        probeFn: options.probeFn,
      });
      if (!applyRes.ok) {
        return makeSnapshotRecord(
          STATE_DEGRADED_ROLLBACK,
          options.engDir,
          options.rtDir,
          options.env,
          {
            ...preserved,
            remotePobVersion: prepared.pobVersion,
            remoteReleaseTag: tag,
            source: bundleSource,
            networkError: applyRes.error ?? "gate_result failed",
            rolledBack: applyRes.rolledBack,
          },
        );
      }
      ensurePosixPermissions(options.engDir, options.platform);
      return makeSnapshotRecord(STATE_UPDATED, options.engDir, options.rtDir, options.env, {
        engineRef: POB2_DEFAULT_BRANCH,
        localPobVersion: prepared.pobVersion,
        remotePobVersion: prepared.pobVersion,
        pobToolsVersion: prepared.pobToolsVersion,
        pobToolsTag: prepared.pobToolsTag,
        dataVersion: prepared.dataVersion,
        source: bundleSource,
        releaseTag: tag,
        engineBundleSha256: prepared.engineBundleSha256,
        zhPackBundleSha256: prepared.zhPackBundleSha256,
        ...(prepared.upstreamCommit !== null ? { upstreamCommit: prepared.upstreamCommit } : {}),
        ...(prepared.latestTreeVersion !== null
          ? { latestTreeVersion: prepared.latestTreeVersion }
          : {}),
        updatedFilesCount: prepared.staged.size,
        deletedFilesCount: deletedRelPaths.length,
        signatureVerified: prepared.signatureVerified,
        manifestSignatureVerified: prepared.manifestSignatureVerified,
        pobToolsSignatureVerified: prepared.pobToolsSignatureVerified,
        ...(applyRes.probe !== null ? { probe: applyRes.probe } : {}),
      });
    });
  } catch (err) {
    if (err instanceof EngineLockError) {
      return makeLockSkippedRecord(err, options.engDir, options.rtDir, options.env, {
        ...preserved,
        remotePobVersion: options.localVers.localPobVersion,
        remoteReleaseTag: tag,
        source: bundleSource,
      });
    }
    throw err;
  }
}
