// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const Poe2ReferenceKindSchema = z.enum(["keyword", "ascendancy", "keystone", "unique"]);
export type Poe2ReferenceKind = z.infer<typeof Poe2ReferenceKindSchema>;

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
export type Poe2ReferenceEntry = z.infer<typeof Poe2ReferenceEntrySchema>;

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
