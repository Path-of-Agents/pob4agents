// SPDX-License-Identifier: GPL-3.0-only

import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import {
  type AffixFamily,
  type AffixFamilyRef,
  type AffixFamilyTable,
  getAffixDamageProfileById,
  getAffixFamiliesForTag,
  getAffixFamilyElement,
  getAffixKind,
  getAffixSurvivalLine,
  isAffixFamilyComputable,
  listAffixFamilies,
  listAffixTags,
} from "@pob4agents/game-data";
import { getGameDataStore } from "@pob4agents/game-store";
import { parseSubFlags } from "../args.js";
import { emitCommandOutput } from "../output.js";
import type { CliCommandContext } from "../types.js";

export interface AffixFamilyQueryResult {
  readonly ok: boolean;
  readonly game: "poe2";
  readonly source: string;
  readonly version: string;
  readonly query: string | null;
  readonly tag: string | null;
  readonly tags: readonly string[];
  readonly families: readonly AffixFamily[];
  readonly survivalLine: readonly AffixFamily[];
  readonly blindspots: readonly string[];
  readonly warnings: readonly string[];
}

function toFamilyList(table: AffixFamilyTable, refs: readonly AffixFamilyRef[]): AffixFamily[] {
  const out: AffixFamily[] = [];
  for (const ref of refs) {
    const family = table.families[ref.family];
    if (family !== undefined) {
      out.push(family);
    }
  }
  return out;
}

function renderMarkdown(result: AffixFamilyQueryResult, table: AffixFamilyTable): string {
  const lines: string[] = [];
  if (result.tag === null) {
    lines.push(
      `Affix families (version ${result.version}, ${listAffixFamilies(table).length} families, ${listAffixTags(table).length} tags):`,
    );
    for (const tag of listAffixTags(table)) {
      lines.push(`  ${tag.aliases[0] ?? ""} — ${tag.nameCn}`);
    }
    lines.push("");
    lines.push("Ask for a tag: `pob2 data affix-families --tag physical`.");
    return lines.join("\n");
  }

  lines.push(`Affix families for '${result.tag}' (version ${result.version}):`);
  lines.push("");
  lines.push("| family | 中文 | weight | line | PoB2 | element | kind |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const family of result.families) {
    const refs = result.survivalLine.some((entry) => entry.id === family.id)
      ? "survival"
      : ((table.tagMap[result.tag] ?? []).find((ref) => ref.family === family.id)?.weight ?? "");
    lines.push(
      `| ${family.id} | ${family.nameCn} | ${refs} | ${family.line} | ${family.pob2} | ${getAffixFamilyElement(table, family.id) ?? ""} | ${getAffixKind(table, family.id) ?? ""} |`,
    );
  }
  if (result.survivalLine.length > 0) {
    lines.push("");
    lines.push(`Survival line (every build): ${result.survivalLine.map((f) => f.id).join(", ")}`);
  }
  if (result.blindspots.length > 0) {
    lines.push("");
    lines.push(`PoB2 blind spots in this set: ${result.blindspots.join(", ")}`);
  }
  return lines.join("\n");
}

/**
 * `pob2 data affix-families` — the affix families that serve a skill tag.
 *
 * It answers the question a build alone cannot: for this skill, which item
 * mods matter, and which of them PoB2 cannot compute.
 */
export function handleDataAffixFamilies(ctx: CliCommandContext): number {
  const parsed = parseSubFlags(
    ctx.subArgs.slice(1),
    {
      positionals: Number.POSITIVE_INFINITY,
      booleans: ["--list", "--survival", "--blindspots"],
      strings: ["--tag", "--profile"],
    },
    "data affix-families",
  );

  const table = getGameDataStore({ env: ctx.env, runtimeDir: ctx.runtimeDir }).getAffixFamilies();
  if (table.version === "0" && listAffixFamilies(table).length === 0) {
    throw new AppError(
      "POE2-ASSET-NOT-FOUND",
      "AssetMissing",
      "The affix-family table is not available in this runtime's SSOT data.",
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }

  const rawTag = parsed.strings.get("--tag");
  const rawProfile = parsed.strings.get("--profile");
  const warnings: string[] = [];

  let tags: readonly string[] = [];
  if (rawTag !== undefined) {
    const wanted = rawTag.trim().toLowerCase();
    const known = listAffixTags(table);
    const hit = known.find((tag) => tag.aliases.some((alias) => alias.toLowerCase() === wanted));
    if (hit === undefined) {
      const available = known.flatMap((tag) => tag.aliases).join(", ");
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown skill tag '${echoArg(rawTag)}'. Known tags: ${available}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    tags = [hit.aliases[0] ?? ""];
  } else if (rawProfile !== undefined) {
    const wanted = rawProfile.trim().toLowerCase();
    const profile = getAffixDamageProfileById(table, wanted);
    if (profile === null) {
      const available = Object.keys(table.damageProfiles).join(", ");
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown damage profile '${echoArg(rawProfile)}'. Known profiles: ${available}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    tags = profile.tags;
  }

  const familyRefs: AffixFamilyRef[] = [];
  for (const tag of tags) {
    familyRefs.push(...getAffixFamiliesForTag(table, tag));
  }
  const survivalRefs = getAffixSurvivalLine(table);
  const survival = parsed.booleans.get("--survival") === true;
  const families = survival
    ? toFamilyList(table, familyRefs)
    : toFamilyList(table, [...familyRefs, ...survivalRefs]);
  const blindspots = families
    .filter((family) => !isAffixFamilyComputable(table, family.id))
    .map((family) => family.id);
  const onlyBlindspots = parsed.booleans.get("--blindspots") === true;

  const result: AffixFamilyQueryResult = {
    ok: true,
    game: "poe2",
    source: "assets/data/affix_families.json",
    version: table.version,
    query: rawTag ?? rawProfile ?? null,
    tag: rawTag ?? null,
    tags,
    families: onlyBlindspots
      ? families.filter((family) => !isAffixFamilyComputable(table, family.id))
      : families,
    survivalLine: toFamilyList(table, survivalRefs),
    blindspots,
    warnings,
  };

  return emitCommandOutput(ctx, { ...result }, renderMarkdown(result, table));
}
