// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";
import { GameIdSchema } from "./envelope.js";

export const TRADE2_LOCKED_STATUS = "securable" as const;

export const Trade2RealmSchema = z.enum(["intl", "tw", "cn"]);
export type Trade2Realm = z.infer<typeof Trade2RealmSchema>;

/** The Trade2 site of each realm. */
export const TRADE2_REALM_HOSTS: Readonly<Record<Trade2Realm, string>> = {
  intl: "https://www.pathofexile.com",
  tw: "https://pathofexile.tw",
  cn: "https://poe.game.qq.com",
};

/** The raw `leagues`, `items` and `stats` documents of one realm's Trade2 data API. */
export interface RawTrade2RealmDocs {
  readonly leagues: unknown;
  readonly items: unknown;
  readonly stats: unknown;
}

export const Trade2CurrencySchema = z.enum(["exalted", "chaos", "divine"]);
export type Trade2Currency = z.infer<typeof Trade2CurrencySchema>;

/**
 * Hard-locked Instant Buyout status.
 * In-person trade modes (`online`, `available`, `onlineleague`, `any`) are permanently forbidden.
 */
export const Trade2StatusSchema = z.object({
  option: z.literal(TRADE2_LOCKED_STATUS),
});
export type Trade2Status = z.infer<typeof Trade2StatusSchema>;

export const Trade2AuthTierSchema = z.enum(["auth", "guest", "none"]);
export type Trade2AuthTier = z.infer<typeof Trade2AuthTierSchema>;

export const Trade2DegradedReasonSchema = z.enum([
  "intl_session_expired",
  "cn_session_expired",
  "missing_cookie",
  "rate_limited",
  "offline_blocked",
  "host_rejected",
  "http_error",
  "guest_complexity_cap",
]);
export type Trade2DegradedReason = z.infer<typeof Trade2DegradedReasonSchema>;

export const Trade2AuthContextSchema = z.object({
  realm: Trade2RealmSchema,
  authTier: Trade2AuthTierSchema,
  complexityBudget: z.number().int().nonnegative().max(160),
  host: z.string().min(1),
  degradedReason: Trade2DegradedReasonSchema.optional(),
});
export type Trade2AuthContext = z.infer<typeof Trade2AuthContextSchema>;

export const Trade2StatFilterValueSchema = z.object({
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  weight: z.number().finite().optional(),
  option: z.union([z.string().min(1), z.number().finite()]).optional(),
});
export type Trade2StatFilterValue = z.infer<typeof Trade2StatFilterValueSchema>;

export const Trade2StatFilterSchema = z.object({
  id: z.string().min(1),
  value: Trade2StatFilterValueSchema.optional(),
  disabled: z.boolean().optional(),
});
export type Trade2StatFilter = z.infer<typeof Trade2StatFilterSchema>;

export const Trade2StatGroupTypeSchema = z.enum(["and", "not", "count", "weight", "if"]);
export type Trade2StatGroupType = z.infer<typeof Trade2StatGroupTypeSchema>;

export const Trade2StatGroupSchema = z.object({
  type: Trade2StatGroupTypeSchema,
  filters: z.array(Trade2StatFilterSchema),
  value: z
    .object({
      min: z.number().finite().optional(),
      max: z.number().finite().optional(),
    })
    .optional(),
  disabled: z.boolean().optional(),
});
export type Trade2StatGroup = z.infer<typeof Trade2StatGroupSchema>;

export const Trade2PriceFilterSchema = z.object({
  option: Trade2CurrencySchema.optional(),
  min: z.number().nonnegative().optional(),
  max: z.number().positive().optional(),
});
export type Trade2PriceFilter = z.infer<typeof Trade2PriceFilterSchema>;

const FORBIDDEN_TRADE2_SORT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function hasTrade2SortControlChar(key: string): boolean {
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

const Trade2SortDirectionSchema = z.enum(["asc", "desc"]);

const Trade2SortSchema = z
  .record(z.string().min(1), Trade2SortDirectionSchema)
  .refine((obj) => Object.keys(obj).length > 0, {
    message: "Trade2 sort must specify at least one sort field.",
  })
  .refine(
    (obj) =>
      Object.keys(obj).every(
        (key) =>
          key.trim() === key &&
          !hasTrade2SortControlChar(key) &&
          !FORBIDDEN_TRADE2_SORT_KEYS.has(key),
      ),
    {
      message: "Trade2 sort contains an invalid or forbidden key.",
    },
  );

export const Trade2QueryBodySchema = z.object({
  query: z
    .object({
      status: Trade2StatusSchema,
      type: z.string().min(1).optional(),
      name: z.string().min(1).optional(),
      term: z.string().min(1).optional(),
      stats: z.array(Trade2StatGroupSchema).optional(),
      filters: z
        .object({
          type_filters: z
            .object({
              disabled: z.boolean().optional(),
              filters: z
                .object({
                  category: z.object({ option: z.string().min(1) }).optional(),
                  rarity: z.object({ option: z.string().min(1) }).optional(),
                })
                .passthrough()
                .default({}),
            })
            .passthrough()
            .optional(),
          equipment_filters: z
            .object({
              disabled: z.boolean().optional(),
              filters: z.record(z.string(), z.unknown()).default({}),
            })
            .passthrough()
            .optional(),
          req_filters: z
            .object({
              disabled: z.boolean().optional(),
              filters: z.record(z.string(), z.unknown()).default({}),
            })
            .passthrough()
            .optional(),
          socket_filters: z
            .object({
              disabled: z.boolean().optional(),
              filters: z.record(z.string(), z.unknown()).default({}),
            })
            .passthrough()
            .optional(),
          trade_filters: z
            .object({
              disabled: z.boolean().optional(),
              filters: z
                .object({
                  price: Trade2PriceFilterSchema.optional(),
                })
                .passthrough()
                .default({}),
            })
            .passthrough()
            .optional(),
          misc_filters: z
            .object({
              disabled: z.boolean().optional(),
              filters: z.record(z.string(), z.unknown()).default({}),
            })
            .passthrough()
            .optional(),
        })
        .passthrough()
        .optional(),
    })
    .passthrough(),
  sort: Trade2SortSchema.optional(),
});
export type Trade2QueryBody = z.infer<typeof Trade2QueryBodySchema>;

export const Trade2PriceResultSchema = z.object({
  tier: z.enum(["L0", "L1"]),
  authTier: Trade2AuthTierSchema.optional(),
  authFallback: z.boolean(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  degradedReason: Trade2DegradedReasonSchema.optional(),
  tradeUrl: z.string().min(1),
  note: z.string().optional(),
  currency: Trade2CurrencySchema.optional(),
  minPrice: z.number().nonnegative().optional(),
  medianPrice: z.number().nonnegative().optional(),
  sampleCount: z.number().int().nonnegative().optional(),
});
export type Trade2PriceResult = z.infer<typeof Trade2PriceResultSchema>;

export const Trade2SearchOutputSchema = z.object({
  ok: z.literal(true),
  game: GameIdSchema,
  realm: Trade2RealmSchema,
  league: z.string().min(1),
  authTier: Trade2AuthTierSchema,
  degradedReason: Trade2DegradedReasonSchema.optional(),
  queryPayload: Trade2QueryBodySchema,
  tradeUrl: z.string().min(1),
  total: z.number().int().nonnegative().nullable().optional(),
  warnings: z.array(z.string()).optional(),
});
export type Trade2SearchOutput = z.infer<typeof Trade2SearchOutputSchema>;
