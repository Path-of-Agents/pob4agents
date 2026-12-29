// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const Poe2ReferenceKindSchema = z.enum(["keyword", "ascendancy", "keystone", "unique"]);

export const Poe2ReferenceSourceSchema = z.enum([
  "poe2db_1_0",
  "pob2_tree_1_0",
  "pob2_uniques_1_0",
]);
export type Poe2ReferenceSource = z.infer<typeof Poe2ReferenceSourceSchema>;

export const Poe2ReferenceEntrySchema = z
  .object({
    kind: Poe2ReferenceKindSchema,
    slug: z.string().trim().min(1),
    name: z.string().trim().min(1),
    nameZh: z.string().trim().min(1).exactOptional(),
    group: z.string().trim().min(1).exactOptional(),
    summary: z.string().trim().min(1),
    aliases: z.array(z.string().trim().min(1)).min(1).readonly().exactOptional(),
    source: Poe2ReferenceSourceSchema,
  })
  .strict();

export const Poe2ReferenceBundleSchema = z
  .object({
    schemaVersion: z.literal(1),
    patch: z.string().trim().min(1),
    entries: z.array(Poe2ReferenceEntrySchema).readonly(),
  })
  .strict()
  .superRefine((bundle, ctx) => {
    const seenSlugs = new Set<string>();
    for (let i = 0; i < bundle.entries.length; i += 1) {
      const entry = bundle.entries[i];
      if (entry === undefined) {
        continue;
      }
      const key = entry.slug.toLowerCase();
      if (seenSlugs.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["entries", i, "slug"],
          message: `Duplicate PoE2 reference slug '${entry.slug}'`,
        });
      } else {
        seenSlugs.add(key);
      }
    }
  });
export type Poe2ReferenceBundle = z.infer<typeof Poe2ReferenceBundleSchema>;

// The core bundle's strict contract stays unchanged. Only optional reference-pack
// records may carry the extended kinds and provenance fields.
const ExtendedReferenceKindSchema = z.enum([
  "keyword",
  "ascendancy",
  "keystone",
  "unique",
  "skill",
  "support",
]);
const ExtendedReferenceSourceSchema = z.enum([
  "poe2db_1_0",
  "pob2_tree_1_0",
  "pob2_uniques_1_0",
  "pob2_catalog_1_0",
  "pob2_skills_1_0",
]);
export const POE2_GROUND_PACK_POE2DB_URL_RE = /^https:\/\/poe2db\.tw\/(?:tw|us)\/[^\s?#\\<>"]+$/;
export const POE2_GROUND_PACK_ENGINE_URL_RE =
  /^https:\/\/github\.com\/PathOfBuildingCommunity\/PathOfBuilding-PoE2\/blob\/[0-9a-f]{40}\/src\/Data\/[A-Za-z0-9_%./-]+$/;

const ExtendedReferenceEntrySchema = Poe2ReferenceEntrySchema.extend({
  kind: ExtendedReferenceKindSchema,
  source: ExtendedReferenceSourceSchema,
  entityId: z.string().trim().min(1).max(200).exactOptional(),
  coverage: z.enum(["identity", "engine_data", "reference"]).exactOptional(),
  sourcePatch: z
    .string()
    .regex(/^\d+\.\d+(?:\.\d+)?$/)
    .exactOptional(),
  sourceUrl: z
    .string()
    .max(400)
    .refine(
      (url) => POE2_GROUND_PACK_POE2DB_URL_RE.test(url) || POE2_GROUND_PACK_ENGINE_URL_RE.test(url),
      { message: "Invalid PoE2 reference sourceUrl." },
    )
    .exactOptional(),
});
export type Poe2ReferenceKind = z.infer<typeof ExtendedReferenceKindSchema>;
export type Poe2ReferenceEntry = z.infer<typeof ExtendedReferenceEntrySchema>;
/** User-installed, optional, versioned exact-name reference extension; not part of the core SSOT. */
export const Poe2GroundReferencePackSchema = z
  .object({
    schemaVersion: z.literal(1),
    patch: z.string().regex(/^\d+\.\d+(?:\.\d+)?$/),
    engineRef: z.string().regex(/^[0-9a-f]{40}$/),
    dictionaryRef: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .exactOptional(),
    entries: z
      .array(
        ExtendedReferenceEntrySchema.extend({
          slug: z.string().trim().min(1).max(250),
          name: z.string().trim().min(1).max(200),
          nameZh: z.string().trim().min(1).max(200).exactOptional(),
          summary: z.string().trim().min(1).max(1800),
          group: z.string().trim().min(1).max(200).exactOptional(),
          aliases: z
            .array(z.string().trim().min(1).max(200))
            .min(1)
            .max(64)
            .readonly()
            .exactOptional(),
          coverage: z.enum(["identity", "engine_data", "reference"]),
          sourcePatch: z.string().regex(/^\d+\.\d+(?:\.\d+)?$/),
        }),
      )
      .max(8000)
      .readonly(),
  })
  .strict()
  .superRefine((pack, ctx) => {
    const family = pack.patch.split(".").slice(0, 2).join(".");
    const engineUrlPrefix = `https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/blob/${pack.engineRef}/src/Data/`;
    const slugs = new Set<string>();
    for (const [i, entry] of pack.entries.entries()) {
      const key = entry.slug.toLowerCase();
      if (slugs.has(key))
        ctx.addIssue({
          code: "custom",
          path: ["entries", i, "slug"],
          message: "Duplicate pack slug.",
        });
      slugs.add(key);
      if (
        entry.sourcePatch.split(".").slice(0, 2).join(".") !== family ||
        !["skill", "support", "unique"].includes(entry.kind) ||
        entry.entityId === undefined ||
        (entry.coverage === "reference" &&
          (entry.source !== "poe2db_1_0" ||
            entry.sourceUrl === undefined ||
            !entry.sourceUrl.startsWith("https://poe2db.tw/"))) ||
        (entry.coverage === "engine_data" &&
          (!["pob2_skills_1_0", "pob2_uniques_1_0"].includes(entry.source) ||
            entry.sourceUrl === undefined ||
            !entry.sourceUrl.startsWith(engineUrlPrefix))) ||
        (entry.coverage === "identity" &&
          (entry.source !== "pob2_catalog_1_0" || entry.sourceUrl !== undefined))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["entries", i],
          message: "Inconsistent reference-pack source or game patch.",
        });
      }
    }
  });
export type Poe2GroundReferencePack = z.infer<typeof Poe2GroundReferencePackSchema>;
