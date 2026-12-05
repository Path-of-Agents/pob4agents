// SPDX-License-Identifier: GPL-3.0-only
export {
  type AuthContext,
  type AuthMiddleware,
  type AuthMiddlewareResult,
  authContextToSdkAuthInfo,
  DEV_LOCAL_AUTH_CONTEXT,
  extractAuthContextFromSdkAuthInfo,
} from "./auth.js";
export {
  DEFAULT_MCP_CACHE_MAX_ENTRIES,
  DEFAULT_MCP_CACHE_MAX_TOTAL_BYTES,
  DEFAULT_MCP_CACHE_TTL_MS,
  DEFAULT_MCP_HOST,
  DEFAULT_MCP_MAX_QUEUE_DEPTH,
  DEFAULT_MCP_MAX_RESPONSE_BYTES,
  DEFAULT_MCP_POOL_SIZE,
  DEFAULT_MCP_PORT,
  DEFAULT_MCP_REQUEST_TIMEOUT_MS,
  loadMcpServerConfig,
  MAX_MCP_POOL_SIZE,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  type McpServerConfig,
  type McpServerConfigOverrides,
  type TrustProxyMode,
} from "./config.js";
export {
  createDualEraMcpHandler,
  type DualEraMcpHandler,
  type DualEraMcpHandlerOptions,
} from "./http/mcp_handler.js";
export {
  type McpHttpServerOptions,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "./http/server.js";
export {
  type BuildCacheStats,
  BuildCacheStore,
  type BuildCacheStoreOptions,
  type CachedBuildRecord,
  MAX_BUILD_XML_BYTES,
  type PutCachedBuildInput,
} from "./runtime/build_cache.js";
export {
  createLiveBridgeEngineWorker,
  McpEnginePool,
  type McpEnginePoolOptions,
  type McpEnginePoolStats,
  type McpEngineWorker,
  type McpEngineWorkerFactory,
} from "./runtime/engine_pool.js";
export {
  assertNoCookiesOrSecrets,
  assertNoLocalFilePath,
  assertNotPoe1Xml,
  assertSafeBuildSource,
  assertSafeTextInput,
  classifyErrorCode,
  formatToolError,
  formatToolSuccess,
  McpGuardError,
  type McpGuardErrorCode,
  sanitizeErrorMessage,
  truncateUtf8Text,
} from "./security.js";
export { createPoe2McpServer, POE2_MCP_TOOL_NAMES } from "./tools/register.js";
export type { McpRuntimeServices, McpToolContext } from "./tools/types.js";
