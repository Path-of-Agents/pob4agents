// SPDX-License-Identifier: GPL-3.0-only
export {
  createRuntimeDirPermissionError,
  isAbortError,
  isPermissionError,
  isProgrammingError,
  isTimeoutError,
  UpdateAppError,
  type UpdaterContractCode,
} from "./errors.js";
export {
  type FileLockRenewal,
  refreshFileLock,
  releaseFileLock,
  tryAcquireFileLock,
} from "./file_lock.js";
export {
  type AtomicWriteOptions,
  atomicWriteFile,
  atomicWriteJson,
  atomicWriteText,
  ensureWritableDir,
  readJsonRecord,
  type WritableDirFsOps,
} from "./json_io.js";
export {
  assertNotOffline,
  createNetHttpClient,
  createNodeHttpTransport,
  type HttpRequestSpec,
  type HttpResponsePayload,
  type HttpTransport,
  isOfflineEnv,
  type NetHttpClient,
  type RetrySleepFn,
  sleepWithSignal,
} from "./net_http.js";
export { resolveCacheDir, resolveDefaultDataDir, resolveRuntimeDir } from "./paths.js";
export { isPidAlive } from "./pid.js";
export { resolveProxy, validateProxyUrl } from "./proxy.js";
export { createProxyAgents, PROXY_TUNNEL_SIGNAL, type ProxyAgents } from "./proxy_agents.js";
export { isLoopbackUrl, shouldBypassProxy } from "./proxy_bypass.js";
export {
  checkPublicHttpsUrl,
  createPinnedLookup,
  fetchPublicHttps,
  isBlockedFetchResponse,
  isPrivateOrBlockedIp,
  isPublicIpAddress,
  type PinnedDnsAddress,
  type UrlGuardOptions,
} from "./url_guard.js";
export {
  HOST_PORT_RE,
  type HttpUrlParts,
  hasControlOrWhitespace,
  splitHttpSchemeAuthorityRest,
} from "./url_parts.js";
export { USER_AGENT } from "./user_agent.js";
export {
  DEFAULT_MAX_IDLE_WORKER_RSS_BYTES,
  parseProcStatmRssBytes,
  parseProcStatusVmRssBytes,
  readProcessRssBytes,
  type WorkerRssReader,
} from "./worker_rss.js";
