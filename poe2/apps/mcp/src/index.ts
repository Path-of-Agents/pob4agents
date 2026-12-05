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
  DEFAULT_MCP_MAX_DCR_CLIENTS,
  DEFAULT_MCP_MAX_QUEUE_DEPTH,
  DEFAULT_MCP_MAX_RESPONSE_BYTES,
  DEFAULT_MCP_POOL_SIZE,
  DEFAULT_MCP_PORT,
  DEFAULT_MCP_RATE_LIMIT_DCR_PER_HOUR,
  DEFAULT_MCP_RATE_LIMIT_OAUTH_PER_MIN,
  DEFAULT_MCP_RATE_LIMIT_PER_MIN,
  DEFAULT_MCP_RATE_LIMIT_USER_PER_MIN,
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
  isLoopbackSocketAddress,
  type RateLimitDecision,
  resolveClientIp,
  SlidingWindowRateLimiter,
  type SlidingWindowRateLimiterOptions,
} from "./http/rate_limit.js";
export {
  type ExtraHttpRouteContext,
  type ExtraHttpRouteHandler,
  type McpHttpServerOptions,
  type RunningMcpHttpServer,
  startMcpHttpServer,
} from "./http/server.js";
export {
  CimdError,
  type CimdErrorReason,
  type DnsAddressRecord,
  type DnsLookupAllFn,
  isCimdClientId,
  isPrivateOrBlockedIp,
  isValidOAuthRedirectUri,
  type ResolveCimdClientOptions,
  resolveCimdClient,
} from "./oauth/cimd.js";
export {
  loadOAuthServerConfig,
  type OAuthServerConfig,
  type OAuthServerConfigOverrides,
  type UpstreamProviderCredentials,
  validateOAuthPublicUrl,
} from "./oauth/config.js";
export {
  buildWwwAuthenticateHeader,
  createOAuthBearerMiddleware,
} from "./oauth/middleware.js";
export {
  createOAuthRouteHandler,
  type OAuthRouteDependencies,
} from "./oauth/routes.js";
export {
  type CreateOAuthRuntimeOptions,
  createOAuthRuntime,
  type OAuthRuntime,
} from "./oauth/runtime.js";
export {
  type AuthorizationCodeRecord,
  type CreateUpstreamSessionInput,
  generateOpaqueSecret,
  type IssuedTokenPair,
  MAX_OAUTH_STATE_LENGTH,
  type OAuthClientKind,
  type OAuthClientRecord,
  OAuthStore,
  type OAuthStoreOptions,
  type RefreshRotationResult,
  sha256Hex,
  type UpstreamSessionRecord,
  type VerifiedAccessToken,
} from "./oauth/store.js";
export {
  createGitHubUpstreamProvider,
  createGoogleUpstreamProvider,
  generatePkcePair,
  isAllowedUpstreamUser,
  type UpstreamIdentity,
  type UpstreamOAuthProvider,
  type UpstreamProviderEndpointOverrides,
  type UpstreamProviderName,
} from "./oauth/upstream.js";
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
