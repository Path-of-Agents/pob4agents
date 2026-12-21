// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { GAME_ID, SCHEMA_VERSION } from "./constants.js";
import { ErrorDetailSchema } from "./error.js";

export { GAME_ID, SCHEMA_VERSION };

export const GameIdSchema = z.literal(GAME_ID);
export type GameId = z.infer<typeof GameIdSchema>;

export const EnvelopeMetaSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  tool: z.literal("pob2"),
  command: z.string().min(1),
  durationMs: z.number().nonnegative().optional(),
  fingerprint: z.string().min(1).optional(),
});

export type EnvelopeMeta = z.infer<typeof EnvelopeMetaSchema>;

export const ErrorEnvelopeSchema = z.object({
  ok: z.literal(false),
  error: ErrorDetailSchema,
  meta: EnvelopeMetaSchema,
});

export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

export function createSuccessEnvelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z.object({
    ok: z.literal(true),
    data: dataSchema,
    meta: EnvelopeMetaSchema,
  });
}

export function createEnvelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z.discriminatedUnion("ok", [createSuccessEnvelopeSchema(dataSchema), ErrorEnvelopeSchema]);
}

export function createCliSuccessEnvelopeSchema<T extends z.ZodRawShape>(shape: T) {
  return z.object({
    ok: z.literal(true),
    game: GameIdSchema,
    ...shape,
  });
}

export interface SuccessEnvelope<T> {
  readonly ok: true;
  readonly data: T;
  readonly meta: EnvelopeMeta;
}

export type Envelope<T> = SuccessEnvelope<T> | ErrorEnvelope;
