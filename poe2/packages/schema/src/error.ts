// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { ERROR_CATEGORIES, ERROR_CODES, type ErrorCategory, type ErrorCode } from "./constants.js";

export { ERROR_CATEGORIES, ERROR_CODES, type ErrorCategory, type ErrorCode };

export const ErrorCodeSchema = z.enum(ERROR_CODES);

export const ErrorCategorySchema = z.enum(ERROR_CATEGORIES);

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
