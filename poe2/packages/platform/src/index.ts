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
export { releaseFileLock, tryAcquireFileLock } from "./file_lock.js";
export {
  type AtomicWriteOptions,
  atomicWriteFile,
  atomicWriteJson,
  ensureWritableDir,
  readJsonRecord,
  type WritableDirFsOps,
} from "./json_io.js";
export { resolveCacheDir, resolveRuntimeDir } from "./paths.js";
export { isPidAlive } from "./pid.js";
export { resolveProxy, validateProxyUrl } from "./proxy.js";
export { createProxyAgents, PROXY_TUNNEL_SIGNAL, type ProxyAgents } from "./proxy_agents.js";
export { isLoopbackUrl, shouldBypassProxy } from "./proxy_bypass.js";
export {
  HOST_PORT_RE,
  type HttpUrlParts,
  hasControlOrWhitespace,
  splitHttpSchemeAuthorityRest,
} from "./url_parts.js";
export { USER_AGENT } from "./user_agent.js";
