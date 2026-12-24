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
  resolveEngineRef,
  resolveMirror,
  resolveReleaseSource,
  rewriteGithubUrl,
  STATE_BOOTSTRAP_MISSING,
  STATE_DEGRADED_ROLLBACK,
  STATE_UP_TO_DATE,
  STATE_UPDATE_AVAILABLE,
  STATE_UPDATED,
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
  runtimePin,
} from "./engine/posix_runtime.js";
export { detectLocalVersions, loadUpdateState, loadUpdateStateForEngine } from "./engine/state.js";
export { BOOTSTRAP_NO_CUSTOM_SCRIPT_WARNING, EngineBusyError } from "./errors.js";
export {
  createGitCodeWaiter,
  GITCODE_WAIT_BUDGET_MS,
  GITCODE_WAIT_POLL_MS,
  type GitCodeWaitEvent,
  type GitCodeWaiter,
  gitCodeNotReadyUrl,
  waitUntilGitCodeServes,
} from "./net/gitcode_wait.js";
export { createHttpFetcher, resolveHttpFetcher } from "./net/http_fetch.js";
export type { HttpFetcher } from "./net/http_types.js";
export { assetUrl, latestReleaseTag, releasesPageUrl } from "./net/releases.js";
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
export { verifyPobToolsManifest, verifyPobToolsSignature } from "./zh_pack/trust.js";
export { extractZipSafely, fetchPobToolsLatestInfo } from "./zh_pack/zip.js";
