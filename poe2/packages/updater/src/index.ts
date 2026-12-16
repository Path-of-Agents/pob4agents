// SPDX-License-Identifier: GPL-3.0-only
export {
  BOOTSTRAP_PRECHECK_TIMEOUT_MS,
  buildPob2ManifestUrl,
  OK_STATES,
  PACKAGE_VERSION,
  POB2_CHANNEL_JSON_URL,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_GITCODE_DOWNLOAD_BASE,
  POB2_GITCODE_RELEASES_URL,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  POSIX_LUAJIT_COMMIT,
  POSIX_LUAUTF8_TAG,
  resolveCacheDir,
  resolveEngineRef,
  resolveEngineRoot,
  resolveMirror,
  resolveProxy,
  resolveReleaseSource,
  resolveRuntimeDir,
  rewriteGithubUrl,
  STATE_BOOTSTRAP_MISSING,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
  USER_AGENT,
  validateProxyUrl,
} from "./constants.js";
export { bootstrapEngine, checkAndApplyUpdates, runBootstrapPrecheck } from "./engine/bootstrap.js";
export {
  BACKUP_DIRNAME,
  LOCK_FILENAME,
  recoverIdleEngine,
  withEngineUpdateLock,
} from "./engine/engine_lock.js";
export { verifyPobSha1 } from "./engine/manifest.js";
export {
  checkPosixRuntimeHealth,
  POSIX_RUNTIME_STAMP,
  type PosixRuntimeHealth,
  resolveBundledPosixRuntimeDir,
  runtimeAssetName,
  runtimePin,
} from "./engine/posix_runtime.js";

export { detectLocalVersions, loadUpdateState } from "./engine/state.js";
export {
  BOOTSTRAP_NO_CUSTOM_SCRIPT_WARNING,
  EngineBusyError,
  isPermissionError,
  UpdateAppError,
} from "./errors.js";
export { releaseFileLock, tryAcquireFileLock } from "./file_lock.js";
export { atomicWriteFile, atomicWriteJson, ensureWritableDir, readJsonRecord } from "./json_io.js";
export { currentLang, getActiveLang, SUPPORTED_LANGS, setActiveLang } from "./locale_cfg.js";
export {
  createHttpFetcher,
  isLoopbackUrl,
  resolveHttpFetcher,
  shouldBypassProxy,
} from "./net/http_fetch.js";
export { createProxyAgents, PROXY_TUNNEL_SIGNAL, type ProxyAgents } from "./net/proxy_agents.js";
export {
  assetUrl,
  fetchSignedSums,
  type HttpFetcher,
  latestReleaseTag,
  RELEASE_PLATFORMS,
  type ReleasePlatformTag,
  releasesPageUrl,
  seaArchiveAliasName,
  seaArchiveName,
} from "./net/releases.js";
export {
  ed25519Verify,
  isSignatureVerificationError,
  RELEASE_PUBLIC_KEYS,
  SIG_NAME,
  SignatureVerificationError,
  SUMS_NAME,
  verifyLocalDirSignature,
  verifySums,
} from "./net/signature.js";
export {
  GLOBAL_SKILL_SYNC_REL_DIRS,
  type ResolveSkillHomeOptions,
  resolveSkillHomeDir,
  SKILL_MANAGED_MANIFEST_FILENAME,
  SKILL_SETUP_REL_DIRS,
  type SkillSyncErrorEntry,
  type SkillSyncFileEntry,
  type SkillSyncOptions,
  type SkillSyncRefreshedEntry,
  type SkillSyncResult,
  type SkillSyncSkippedEntry,
  type SkillSyncSkipReason,
  type SkillSyncUpToDateEntry,
  syncDeployedSkills,
  writeManagedSkillManifest,
} from "./skill_sync.js";
export {
  type BinarySkillSyncExecResult,
  type BinarySkillSyncRunner,
  type InvokeBinarySkillSyncOptions,
  invokeBinarySkillSync,
  SKILL_SYNC_SUBPROCESS_TIMEOUT_MS,
} from "./skill_sync_subprocess.js";
export { verifyPobToolsManifest, verifyPobToolsSignature } from "./zh_pack/trust.js";
export { extractZipSafely, fetchPobToolsLatestInfo } from "./zh_pack/zip.js";
