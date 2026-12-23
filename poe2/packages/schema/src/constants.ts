// SPDX-License-Identifier: GPL-3.0-only

export const SCHEMA_VERSION = "1.0.0" as const;
export const GAME_ID = "poe2" as const;

export const EXTREME_EXPERIMENTAL_WARNING_EN =
  "Beta (xQc Mode): single-daemon read-only local optimization (~1-2 min, ~4K-7K tokens, zero source mutation); multi-subagent clients may optionally fan out on top for cross-archetype deep research (outer loop drives token cost). Feedback welcome." as const;

export const EXTREME_EXPERIMENTAL_WARNING_ZH =
  "xQc 模式（公测中）：CLI 约 1-2 分钟只读光速打底（仅约 4K-7K Tokens，不改原档）；支持多子代理的客户端可在此之上并发多路深挖跨流派更优解（仅多路并发深研明显耗额度），欢迎试用并反馈误判。" as const;

export const ERROR_CODES = [
  "POE2-INVALID-ARGS",
  "POE2-ASSET-NOT-FOUND",
  "POE2-ENGINE-NOT-FOUND",
  "POE2-LUA-LOAD-ERROR",
  "POE2-LUA-RUNTIME-ERROR",
  "POE2-DAEMON-ERROR",
  "POE2-WORKER-ERROR",
  "POE2-BRIDGE-ERROR",
  "POE2-IMPORT-ERROR",
  "POE2-UPDATE-ERROR",
  "POE2-NOT-IMPLEMENTED",
  "POE2-INTERNAL-ERROR",
  "POE2-CROSS-GAME-BLOCK",
  "POE2-LEGACY-PATCH-BLOCK",
  "POE2-INVALID-FIELD",
  "POE2-INVALID-SECTION",
  "POE2-INVALID-SLOT",
  "POE2-UNKNOWN-BASE",
  "POE2-UNIQUE-ONLY-BASE",
  "POE2-UNKNOWN-TARGET",
  "POE2-CRAFTED-SLOT-LIMIT",
  "POE2-CRAFT-UNREACHABLE",
  "POE2-REMOVED-LEVER",
  "POE2-INPUT-TOO-LARGE",
  "POE2-OUTPUT-BUDGET",
  "POE2-INVALID-CLIPBOARD",
  "POE2-RUNTIME-DIR-PERMISSION",
  "POE2-BOOTSTRAP-PRECHECK-FAILED",
  "POE2-NO-OP",
  "POE2-NO-BUILD",
  "POE2-CLI-MIGRATION",
  "POE2-RATE-LIMITED",
  "POE2-OFFLINE-BLOCKED",
  "POE2-DRIFT-CIRCUIT-BREAKER",
  "POE2-UNAUTHORIZED",
  "POE2-CROSS-GAME-HEADER",
  "POE2-COOKIE-LEAK-BLOCK",
  "POE2-ZIP-BOMB",
  "POE2-PROTOCOL-NUL-BYTE",
  "POE2-PROTOCOL-MAX-DEPTH",
  "POE2-SCHEMA-TYPE",
  "POE2-SCHEMA-NAN",
  "POE2-SCHEMA-MISSING",
  "POE2-SCHEMA-RANGE",
  "POE2-SCHEMA-ENUM",
  "POE2-SCHEMA-INVARIANT",
  "POE2-DRIFT-UNKNOWN-TAG",
  "POE2-MISSING-PROVENANCE",
  "POE2-KNOWLEDGE-MISSING",
  "POE2-MEMORY-INVALID",
  "POE2-EXPECT-MISMATCH",
  "POE2-ABLATE-INCOMPLETE",
  "RED_TEXT_GATE_REQUIRED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_CATEGORIES = [
  "InvalidArgs",
  "AssetMissing",
  "EngineUnavailable",
  "LuaError",
  "DaemonError",
  "BridgeError",
  "ImportError",
  "UpdateError",
  "NotImplemented",
  "InternalError",
  "CrossGameBlock",
  "LegacyPatchTrap",
  "InvalidField",
  "InvalidSection",
  "InvalidSlot",
  "UnknownBase",
  "UnknownTarget",
  "CraftRuleViolation",
  "InputTooLarge",
  "OutputBudget",
  "InvalidClipboard",
  "PermissionError",
  "BootstrapPrecheckFailed",
  "NoOp",
  "RateLimited",
  "OfflineBlocked",
  "DriftCircuitBreaker",
  "SecurityBlock",
  "SchemaValidationError",
  "ProtocolError",
  "RedTextGateRequired",
] as const;

export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];
