// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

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

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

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

export const ErrorCategorySchema = z.enum(ERROR_CATEGORIES);
export type ErrorCategory = z.infer<typeof ErrorCategorySchema>;

export const ErrorDetailSchema = z.object({
  code: ErrorCodeSchema,
  category: ErrorCategorySchema,
  message: z.string().min(1),
  exitCode: z.number().int().min(1).max(255),
  hint: z.string().min(1).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type ErrorDetail = z.infer<typeof ErrorDetailSchema>;

export const CliErrorEnvelopeSchema = z.object({
  ok: z.literal(false),
  game: z.literal("poe2"),
  errorKind: ErrorCategorySchema,
  code: ErrorCodeSchema,
  error: z.string().min(1),
  hint: z.string().min(1).optional(),
  remediation: z.string().min(1).optional(),
  equivalentCommand: z.string().min(1).optional(),
  ruleId: z.string().min(1).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type CliErrorEnvelope = z.infer<typeof CliErrorEnvelopeSchema>;
