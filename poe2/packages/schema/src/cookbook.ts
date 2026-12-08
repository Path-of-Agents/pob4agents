// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const COOKBOOK_SUMMARY_MAX_CHARS = 280 as const;
export const COOKBOOK_SUMMARY_ZH_MAX_CHARS = 160 as const;
export const COOKBOOK_GATE_QUESTION_MAX_CHARS = 160 as const;
export const COOKBOOK_DIAGNOSE_NOTES_CAP = 5 as const;

export const COOKBOOK_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const COOKBOOK_PATCH_RE = /^\d+\.\d+(?:\.\d+)?$/;
export const COOKBOOK_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const CookbookCategorySchema = z.enum([
  "skill",
  "support",
  "unique",
  "ascendancy",
  "keystone",
  "interaction",
  "defence",
  "combat",
]);
export type CookbookCategory = z.infer<typeof CookbookCategorySchema>;

export const CookbookSeveritySchema = z.enum(["gate", "advisory"]);
export type CookbookSeverity = z.infer<typeof CookbookSeveritySchema>;

export const CookbookStatusSchema = z.enum([
  "active",
  "needs_reverify",
  "upstream_fixed",
  "retired",
]);
export type CookbookStatus = z.infer<typeof CookbookStatusSchema>;

export const CookbookRuntimeStatusSchema = z.enum(["active", "needs_reverify"]);
export type CookbookRuntimeStatus = z.infer<typeof CookbookRuntimeStatusSchema>;

export const CookbookArchivedStatusSchema = z.enum(["upstream_fixed", "retired"]);
export type CookbookArchivedStatus = z.infer<typeof CookbookArchivedStatusSchema>;

export const CookbookEvidenceTierSchema = z.enum([
  "engine_verified",
  "empirical_verified",
  "wiki_cross_checked",
]);
export type CookbookEvidenceTier = z.infer<typeof CookbookEvidenceTierSchema>;

export const CookbookSourceTypeSchema = z.enum([
  "pob2_lua",
  "ingame_test",
  "video",
  "wiki",
  "reddit",
  "patch_notes",
]);
export type CookbookSourceType = z.infer<typeof CookbookSourceTypeSchema>;

export const CookbookSourceSchema = z
  .object({
    type: CookbookSourceTypeSchema,
    ref: z.string().trim().min(1),
    note: z.string().trim().min(1).exactOptional(),
  })
  .strict();
export type CookbookSource = z.infer<typeof CookbookSourceSchema>;

const TriggerNameListSchema = z.array(z.string().trim().min(1)).readonly();

export const CookbookCompoundTriggerSchema = z
  .object({
    skills: TriggerNameListSchema.exactOptional(),
    items: TriggerNameListSchema.exactOptional(),
    passives: TriggerNameListSchema.exactOptional(),
  })
  .strict()
  .refine(
    (clause) =>
      (clause.skills?.length ?? 0) > 0 ||
      (clause.items?.length ?? 0) > 0 ||
      (clause.passives?.length ?? 0) > 0,
    {
      message: "Cookbook all_of trigger clause must specify at least one skill, item, or passive.",
    },
  );
export type CookbookCompoundTrigger = z.infer<typeof CookbookCompoundTriggerSchema>;

export const CookbookTriggersSchema = z
  .object({
    skills: TriggerNameListSchema.exactOptional(),
    items: TriggerNameListSchema.exactOptional(),
    passives: TriggerNameListSchema.exactOptional(),
    all_of: z.array(CookbookCompoundTriggerSchema).readonly().exactOptional(),
  })
  .strict();
export type CookbookTriggers = z.infer<typeof CookbookTriggersSchema>;

function hasAnyCookbookTrigger(triggers: CookbookTriggers): boolean {
  return (
    (triggers.skills?.length ?? 0) > 0 ||
    (triggers.items?.length ?? 0) > 0 ||
    (triggers.passives?.length ?? 0) > 0 ||
    (triggers.all_of?.length ?? 0) > 0
  );
}

function codepointLength(value: string): number {
  let count = 0;
  for (const _ch of value) {
    count += 1;
  }
  return count;
}

const CookbookFrontmatterBaseObject = z
  .object({
    slug: z.string().regex(COOKBOOK_SLUG_RE, "slug must be kebab-case"),
    title: z.string().trim().min(1),
    title_zh: z.string().trim().min(1),
    category: CookbookCategorySchema,
    severity: CookbookSeveritySchema,
    status: CookbookStatusSchema,
    triggers: CookbookTriggersSchema,
    misconception: z.string().trim().min(1),
    misconception_zh: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    summary_zh: z.string().trim().min(1),
    gate_question: z.string().trim().min(1).exactOptional(),
    gate_question_zh: z.string().trim().min(1).exactOptional(),
    evidence_tier: CookbookEvidenceTierSchema,
    patch_verified: z
      .string()
      .regex(COOKBOOK_PATCH_RE, "patch_verified must be major.minor[.patch]"),
    verified_at: z.string().regex(COOKBOOK_DATE_RE, "verified_at must be YYYY-MM-DD"),
    contributor: z.string().trim().min(1),
    sources: z.array(CookbookSourceSchema).min(1).readonly(),
  })
  .strict();

function refineCookbookEntry(
  entry: {
    readonly severity: CookbookSeverity;
    readonly status: CookbookStatus;
    readonly triggers: CookbookTriggers;
    readonly summary: string;
    readonly summary_zh: string;
    readonly gate_question?: string | undefined;
    readonly gate_question_zh?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (codepointLength(entry.summary) > COOKBOOK_SUMMARY_MAX_CHARS) {
    ctx.addIssue({
      code: "custom",
      path: ["summary"],
      message: `summary must be <= ${COOKBOOK_SUMMARY_MAX_CHARS} characters`,
    });
  }
  if (codepointLength(entry.summary_zh) > COOKBOOK_SUMMARY_ZH_MAX_CHARS) {
    ctx.addIssue({
      code: "custom",
      path: ["summary_zh"],
      message: `summary_zh must be <= ${COOKBOOK_SUMMARY_ZH_MAX_CHARS} characters`,
    });
  }
  if (
    entry.gate_question !== undefined &&
    codepointLength(entry.gate_question) > COOKBOOK_GATE_QUESTION_MAX_CHARS
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["gate_question"],
      message: `gate_question must be <= ${COOKBOOK_GATE_QUESTION_MAX_CHARS} characters`,
    });
  }
  if (
    entry.gate_question_zh !== undefined &&
    codepointLength(entry.gate_question_zh) > COOKBOOK_GATE_QUESTION_MAX_CHARS
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["gate_question_zh"],
      message: `gate_question_zh must be <= ${COOKBOOK_GATE_QUESTION_MAX_CHARS} characters`,
    });
  }
  if (entry.severity === "gate") {
    if (entry.gate_question === undefined || entry.gate_question.trim().length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["gate_question"],
        message: "gate_question is required when severity is 'gate'",
      });
    }
    if (entry.gate_question_zh === undefined || entry.gate_question_zh.trim().length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["gate_question_zh"],
        message: "gate_question_zh is required when severity is 'gate'",
      });
    }
  }
  if (entry.status === "active" && !hasAnyCookbookTrigger(entry.triggers)) {
    ctx.addIssue({
      code: "custom",
      path: ["triggers"],
      message: "active cookbook entry must define at least one trigger",
    });
  }
}

export const CookbookEntryFrontmatterSchema =
  CookbookFrontmatterBaseObject.superRefine(refineCookbookEntry);
export type CookbookEntryFrontmatter = z.infer<typeof CookbookEntryFrontmatterSchema>;

export const CookbookRuntimeEntrySchema = CookbookFrontmatterBaseObject.extend({
  status: CookbookRuntimeStatusSchema,
}).superRefine(refineCookbookEntry);
export type CookbookRuntimeEntry = z.infer<typeof CookbookRuntimeEntrySchema>;

export const CookbookArchivedEntrySchema = z
  .object({
    slug: z.string().regex(COOKBOOK_SLUG_RE),
    title: z.string().trim().min(1),
    title_zh: z.string().trim().min(1),
    category: CookbookCategorySchema,
    severity: CookbookSeveritySchema,
    status: CookbookArchivedStatusSchema,
    evidence_tier: CookbookEvidenceTierSchema,
    patch_verified: z.string().regex(COOKBOOK_PATCH_RE),
    verified_at: z.string().regex(COOKBOOK_DATE_RE),
    contributor: z.string().trim().min(1),
    sources: z.array(CookbookSourceSchema).min(1).readonly(),
  })
  .strict();
export type CookbookArchivedEntry = z.infer<typeof CookbookArchivedEntrySchema>;

export const CookbookRuntimeCountsSchema = z
  .object({
    total: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    needsReverify: z.number().int().nonnegative(),
    upstreamFixed: z.number().int().nonnegative(),
    retired: z.number().int().nonnegative(),
  })
  .strict();
export type CookbookRuntimeCounts = z.infer<typeof CookbookRuntimeCountsSchema>;

export const CookbookRuntimeBundleSchema = z
  .object({
    schemaVersion: z.literal(1),
    generatedFrom: z.string().min(1),
    counts: CookbookRuntimeCountsSchema,
    entries: z.array(CookbookRuntimeEntrySchema).readonly(),
    archived: z.array(CookbookArchivedEntrySchema).readonly(),
  })
  .strict();
export type CookbookRuntimeBundle = z.infer<typeof CookbookRuntimeBundleSchema>;

export const DiagnoseCookbookNoteSchema = z
  .object({
    slug: z.string().min(1),
    title: z.string().min(1),
    titleZh: z.string().min(1),
    summary: z.string().min(1),
    summaryZh: z.string().min(1),
    category: CookbookCategorySchema,
    patchVerified: z.string().min(1),
    stale: z.boolean(),
    staleNotice: z.string().min(1).exactOptional(),
    staleNoticeZh: z.string().min(1).exactOptional(),
    downgradedFromGate: z.boolean().exactOptional(),
    evidenceTier: CookbookEvidenceTierSchema,
    matchedBy: z.array(z.string().min(1)).min(1).readonly(),
  })
  .strict();
export type DiagnoseCookbookNote = z.infer<typeof DiagnoseCookbookNoteSchema>;
