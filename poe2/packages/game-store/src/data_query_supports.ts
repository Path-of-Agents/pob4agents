// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, foldHan, normalizeLookupKey } from "@pob4agents/core";
import {
  type ActivePartWithSupportsState,
  canGrantedEffectSupportActiveSkill,
  extractExpressionSkillTypes,
  findSupportUnlockers,
  formatSkillTypeExpression,
  resolveActivePartWithSupports,
  type SupportMatcherActivePartInput,
  type SupportMatchResult,
} from "@pob4agents/game-data";
import type { Trade2Realm } from "@pob4agents/schema";
import { getGameDataStore } from "./store.js";
import {
  type ActiveSkillPartRecord,
  type ActiveSkillRecord,
  localizedNameForRealm,
  prepareSupportsWorkspace,
  resolveActiveSkill,
  resolvePartSelector,
  resolveSupportGem,
  type SupportRecord,
} from "./support_catalog_index.js";
import type {
  SupportForwardMatchItem,
  SupportQueryPartSummary,
  SupportReversePartDiagnosis,
  SupportReverseSkillEntry,
  SupportsForwardQueryOptions,
  SupportsForwardQueryResult,
  SupportsReverseQueryOptions,
  SupportsReverseQueryResult,
  SupportWithSupportsSummary,
} from "./support_query_types.js";

function requireNonBlankOption(raw: string | undefined, flagName: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' requires a non-empty value.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return trimmed;
}

function matchesRequireFilters(
  support: SupportRecord,
  requireType: string | undefined,
  onlyRequire: string | undefined,
): boolean {
  if (requireType === undefined && onlyRequire === undefined) {
    return true;
  }
  const tokens = extractExpressionSkillTypes(support.requireSkillTypes).map((t) => t.toLowerCase());
  if (requireType !== undefined && !tokens.includes(requireType.trim().toLowerCase())) {
    return false;
  }
  if (onlyRequire !== undefined) {
    const target = onlyRequire.trim().toLowerCase();
    if (tokens.length === 0 || !tokens.every((t) => t === target)) {
      return false;
    }
  }
  return true;
}

function matchesFamilyFilter(support: SupportRecord, family: string | undefined): boolean {
  if (family === undefined || family.trim().length === 0) {
    return true;
  }
  const needleLow = normalizeLookupKey(family);
  const needleFolded = foldHan(needleLow);
  for (const fam of support.gemFamilies) {
    const low = fam.toLowerCase();
    if (low.includes(needleLow) || foldHan(low).includes(needleFolded)) {
      return true;
    }
  }
  return false;
}

interface ForwardFilterContext {
  readonly partFilter?: ActiveSkillPartRecord | undefined;
  readonly onlyPartFilter?: ActiveSkillPartRecord | undefined;
  readonly excludePartFilter?: ActiveSkillPartRecord | undefined;
  readonly allParts: boolean;
  readonly lineage?: boolean | undefined;
  readonly tier?: number | undefined;
  readonly family?: string | undefined;
  readonly requireType?: string | undefined;
  readonly onlyRequire?: string | undefined;
}

function evaluateSupportForActiveSkill(
  sup: SupportRecord,
  activeSkill: ActiveSkillRecord,
  partStates: ReadonlyMap<number, ActivePartWithSupportsState>,
  realm: Trade2Realm,
): {
  readonly supportedIndices: readonly number[];
  readonly supportsAllParts: boolean;
  readonly onlyPartIndex?: number | undefined;
  readonly item: SupportForwardMatchItem;
} | null {
  const supportedParts: ActiveSkillPartRecord[] = [];
  const unlockedPartIndices: number[] = [];
  const unlockedBySet = new Set<string>();
  const unlockedAddedTypesSet = new Set<string>();

  for (const part of activeSkill.parts) {
    const state = partStates.get(part.partIndex);
    const effectivePart: SupportMatcherActivePartInput =
      state !== undefined ? { ...part, skillTypes: state.effectiveSkillTypes } : part;
    if (!canGrantedEffectSupportActiveSkill(sup, effectivePart).supported) {
      continue;
    }
    supportedParts.push(part);
    if (
      state !== undefined &&
      state.addedSkillTypes.length > 0 &&
      !canGrantedEffectSupportActiveSkill(sup, part).supported
    ) {
      unlockedPartIndices.push(part.partIndex);
      for (const unlocker of findSupportUnlockers(sup, state)) {
        unlockedBySet.add(unlocker);
      }
      for (const reqTok of extractExpressionSkillTypes(sup.requireSkillTypes)) {
        if (state.addedSkillTypes.includes(reqTok)) {
          unlockedAddedTypesSet.add(reqTok);
        }
      }
    }
  }

  if (supportedParts.length === 0) {
    return null;
  }
  const supportedIndices = supportedParts.map((p) => p.partIndex);
  const supportsAllParts = supportedParts.length === activeSkill.parts.length;
  const onlyPartIndex = supportedParts.length === 1 ? supportedParts[0]?.partIndex : undefined;
  const unlockedBy = [...unlockedBySet];
  const unlockedAddedTypes = [...unlockedAddedTypesSet];

  return {
    supportedIndices,
    supportsAllParts,
    onlyPartIndex,
    item: {
      gemId: sup.gemId,
      skillId: sup.skillId,
      name: sup.name,
      zhCn: sup.zhCn,
      zhTw: sup.zhTw,
      localizedName: localizedNameForRealm(sup.name, sup.zhCn, sup.zhTw, realm),
      ...(sup.tier !== undefined ? { tier: sup.tier } : {}),
      isLineage: sup.isLineage,
      ...(sup.gemFamily !== undefined ? { gemFamily: sup.gemFamily } : {}),
      gemFamilies: sup.gemFamilies,
      ...(sup.spiritReservation !== undefined ? { spiritReservation: sup.spiritReservation } : {}),
      ...(sup.reservationMultiplier !== undefined
        ? { reservationMultiplier: sup.reservationMultiplier }
        : {}),
      requireSkillTypes: sup.requireSkillTypes,
      excludeSkillTypes: sup.excludeSkillTypes,
      addSkillTypes: sup.addSkillTypes,
      supportedPartIndices: supportedIndices,
      supportedPartNames: supportedParts.map((p) =>
        localizedNameForRealm(p.name, p.zhCn, p.zhTw, realm),
      ),
      supportsAllParts,
      ...(onlyPartIndex !== undefined ? { onlyPartIndex } : {}),
      ...(unlockedBy.length > 0 ? { unlockedBy } : {}),
      ...(unlockedPartIndices.length > 0 ? { unlockedPartIndices } : {}),
      ...(unlockedAddedTypes.length > 0 ? { unlockedAddedSkillTypes: unlockedAddedTypes } : {}),
      obtainable: sup.obtainable,
      unobtainableReasons: sup.unobtainableReasons,
      ...(sup.patch10Note !== undefined ? { patch10Note: sup.patch10Note } : {}),
    },
  };
}

function passesForwardFilters(
  sup: SupportRecord,
  supportedIndices: readonly number[],
  supportsAllParts: boolean,
  onlyPartIndex: number | undefined,
  ctx: ForwardFilterContext,
): boolean {
  if (ctx.partFilter !== undefined && !supportedIndices.includes(ctx.partFilter.partIndex)) {
    return false;
  }
  if (ctx.onlyPartFilter !== undefined && onlyPartIndex !== ctx.onlyPartFilter.partIndex) {
    return false;
  }
  if (ctx.allParts && !supportsAllParts) {
    return false;
  }
  if (
    ctx.excludePartFilter !== undefined &&
    supportedIndices.includes(ctx.excludePartFilter.partIndex)
  ) {
    return false;
  }
  if (ctx.lineage !== undefined && sup.isLineage !== ctx.lineage) {
    return false;
  }
  if (ctx.tier !== undefined && sup.tier !== ctx.tier) {
    return false;
  }
  if (!matchesFamilyFilter(sup, ctx.family)) {
    return false;
  }
  return matchesRequireFilters(sup, ctx.requireType, ctx.onlyRequire);
}

function parseRequestedWithSupports(raw: readonly string[] | undefined): readonly string[] {
  if (raw === undefined) {
    return [];
  }
  return raw.map((s) => {
    const trimmed = s.trim();
    if (trimmed.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Option '--with-supports' entries must be non-empty support names.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return trimmed;
  });
}

function buildWithSupportsSummary(
  requested: readonly string[],
  resolved: readonly SupportRecord[],
  parts: readonly ActiveSkillPartRecord[],
  partStates: ReadonlyMap<number, ActivePartWithSupportsState>,
): SupportWithSupportsSummary | undefined {
  if (resolved.length === 0) {
    return undefined;
  }
  return {
    requested,
    resolvedNames: resolved.map((s) => s.name),
    partStates: parts.map((part) => {
      const state = partStates.get(part.partIndex);
      return {
        partIndex: part.partIndex,
        skillId: part.skillId,
        addedSkillTypes: state?.addedSkillTypes ?? [],
        appliedSupports: state?.appliedSupports.map((entry) => entry.name) ?? [],
        rejectedSupports: state?.rejectedWithSupports.map((entry) => entry.name) ?? [],
        passes: state?.passes ?? 0,
      };
    }),
  };
}

/**
 * Forward offline sub-skill support query:
 * split an active skill into its grantedEffect parts and find all compatible support gems.
 */
export function querySupportsForward(
  skillQuery: string,
  options: SupportsForwardQueryOptions = {},
): SupportsForwardQueryResult {
  if (options.onlyPart !== undefined && options.allParts === true) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Options '--only-part' and '--all-parts' are mutually exclusive.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const requireType = requireNonBlankOption(options.requireType, "--require-type");
  const onlyRequire = requireNonBlankOption(options.onlyRequire, "--only-require");
  const family = requireNonBlankOption(options.family, "--family");

  const store = options.store ?? getGameDataStore(options);
  const realm = options.realm ?? "intl";
  const limit = Math.max(1, Math.min(500, options.limit ?? 50));
  const includeUnobtainable = options.includeUnobtainable === true;
  const workspace = prepareSupportsWorkspace(store, options.runtimeDir, options.env);
  const { best: activeSkill, alternatives } = resolveActiveSkill(
    workspace.activeSkills,
    skillQuery,
  );

  const filterCtx: ForwardFilterContext = {
    partFilter:
      options.part !== undefined
        ? resolvePartSelector(activeSkill.parts, options.part, "--part")
        : undefined,
    onlyPartFilter:
      options.onlyPart !== undefined
        ? resolvePartSelector(activeSkill.parts, options.onlyPart, "--only-part")
        : undefined,
    excludePartFilter:
      options.excludePart !== undefined
        ? resolvePartSelector(activeSkill.parts, options.excludePart, "--exclude-part")
        : undefined,
    allParts: options.allParts === true,
    lineage: options.lineage,
    tier: options.tier,
    family,
    requireType,
    onlyRequire,
  };

  const requestedWithSupports = parseRequestedWithSupports(options.withSupports);
  const resolvedWithSupports: SupportRecord[] = requestedWithSupports.map(
    (name) => resolveSupportGem(workspace.supports, name).best,
  );

  const partStates = new Map<number, ActivePartWithSupportsState>();
  const perPartCount = new Map<number, number>();
  const perPartOnlyCount = new Map<number, number>();
  for (const part of activeSkill.parts) {
    partStates.set(part.partIndex, resolveActivePartWithSupports(part, resolvedWithSupports));
    perPartCount.set(part.partIndex, 0);
    perPartOnlyCount.set(part.partIndex, 0);
  }

  let allPartsCount = 0;
  let totalMatchedBeforeFilters = 0;
  const filtered: SupportForwardMatchItem[] = [];

  for (const sup of workspace.supports) {
    if (!includeUnobtainable && !sup.obtainable) {
      continue;
    }
    const evaluated = evaluateSupportForActiveSkill(sup, activeSkill, partStates, realm);
    if (evaluated === null) {
      continue;
    }
    totalMatchedBeforeFilters += 1;
    for (const idx of evaluated.supportedIndices) {
      perPartCount.set(idx, (perPartCount.get(idx) ?? 0) + 1);
    }
    if (evaluated.onlyPartIndex !== undefined) {
      perPartOnlyCount.set(
        evaluated.onlyPartIndex,
        (perPartOnlyCount.get(evaluated.onlyPartIndex) ?? 0) + 1,
      );
    }
    if (evaluated.supportsAllParts) {
      allPartsCount += 1;
    }
    if (
      passesForwardFilters(
        sup,
        evaluated.supportedIndices,
        evaluated.supportsAllParts,
        evaluated.onlyPartIndex,
        filterCtx,
      )
    ) {
      filtered.push(evaluated.item);
    }
  }

  filtered.sort(
    (a, b) =>
      Number((b.unlockedBy?.length ?? 0) > 0) - Number((a.unlockedBy?.length ?? 0) > 0) ||
      Number(b.supportsAllParts) - Number(a.supportsAllParts) ||
      b.supportedPartIndices.length - a.supportedPartIndices.length ||
      Number(b.isLineage) - Number(a.isLineage) ||
      (a.tier ?? 99) - (b.tier ?? 99) ||
      a.name.localeCompare(b.name),
  );

  const partSummaries: SupportQueryPartSummary[] = activeSkill.parts.map((part) => ({
    partIndex: part.partIndex,
    skillId: part.skillId,
    name: part.name,
    zhCn: part.zhCn,
    zhTw: part.zhTw,
    localizedName: localizedNameForRealm(part.name, part.zhCn, part.zhTw, realm),
    isPrimary: part.isPrimary,
    isGem: part.isGem,
    fromItem: part.fromItem,
    cannotBeSupported: part.cannotBeSupported,
    skillTypes: part.skillTypes,
    minionSkillTypes: part.minionSkillTypes,
    addedSkillTypes: partStates.get(part.partIndex)?.addedSkillTypes ?? [],
    supportCount: perPartCount.get(part.partIndex) ?? 0,
    onlyThisPartCount: perPartOnlyCount.get(part.partIndex) ?? 0,
  }));

  const warnings: string[] = [...workspace.guard.warnings];
  if (alternatives.length > 0) {
    warnings.push(
      `Resolved '${activeSkill.name}' (other close matches: ${alternatives.join(", ")}).`,
    );
  }

  const withSupportsSummary = buildWithSupportsSummary(
    requestedWithSupports,
    resolvedWithSupports,
    activeSkill.parts,
    partStates,
  );

  const items = filtered.slice(0, limit);
  return {
    ok: true,
    game: "poe2",
    kind: "supports",
    mode: "forward",
    query: skillQuery,
    realm,
    skill: {
      ...(activeSkill.gemId !== undefined ? { gemId: activeSkill.gemId } : {}),
      name: activeSkill.name,
      zhCn: activeSkill.zhCn,
      zhTw: activeSkill.zhTw,
      localizedName: localizedNameForRealm(
        activeSkill.name,
        activeSkill.zhCn,
        activeSkill.zhTw,
        realm,
      ),
      isGem: activeSkill.isGem,
      fromItem: activeSkill.fromItem,
      partCount: partSummaries.length,
      parts: partSummaries,
    },
    allPartsCount,
    totalMatchedBeforeFilters,
    totalCount: filtered.length,
    count: items.length,
    items,
    ...(withSupportsSummary !== undefined ? { withSupports: withSupportsSummary } : {}),
    alternativeMatches: alternatives,
    patch10Guard: workspace.guard,
    warnings,
  };
}

/**
 * Reverse offline support query (`--by <support>`):
 * - With `--skill <skill>`: diagnose per-part support / rejection reasons for that skill.
 * - Without `--skill`: list all active skills supported by the given support gem.
 */
export function querySupportsReverse(
  supportQuery: string,
  options: SupportsReverseQueryOptions = {},
): SupportsReverseQueryResult {
  const targetSkillQuery = requireNonBlankOption(options.skill, "--skill");
  const store = options.store ?? getGameDataStore(options);
  const realm = options.realm ?? "intl";
  const limit = Math.max(1, Math.min(500, options.limit ?? 50));
  const includeUnobtainable = options.includeUnobtainable === true;
  const workspace = prepareSupportsWorkspace(store, options.runtimeDir, options.env);
  const { best: support, alternatives } = resolveSupportGem(workspace.supports, supportQuery);

  const warnings: string[] = [...workspace.guard.warnings];
  if (!support.obtainable) {
    warnings.push(
      `Support '${support.name}' is marked unobtainable (${support.unobtainableReasons.join(", ")})${
        support.patch10Note !== undefined ? `: ${support.patch10Note}` : "."
      }`,
    );
  }
  if (alternatives.length > 0) {
    warnings.push(
      `Resolved support '${support.name}' (other close matches: ${alternatives.join(", ")}).`,
    );
  }

  const supportHeader = {
    gemId: support.gemId,
    skillId: support.skillId,
    name: support.name,
    zhCn: support.zhCn,
    zhTw: support.zhTw,
    localizedName: localizedNameForRealm(support.name, support.zhCn, support.zhTw, realm),
    ...(support.tier !== undefined ? { tier: support.tier } : {}),
    isLineage: support.isLineage,
    ...(support.gemFamily !== undefined ? { gemFamily: support.gemFamily } : {}),
    requireSkillTypes: support.requireSkillTypes,
    excludeSkillTypes: support.excludeSkillTypes,
    addSkillTypes: support.addSkillTypes,
    ignoreMinionTypes: support.ignoreMinionTypes === true,
    supportGemsOnly: support.supportGemsOnly === true,
    obtainable: support.obtainable,
    unobtainableReasons: support.unobtainableReasons,
    ...(support.patch10Note !== undefined ? { patch10Note: support.patch10Note } : {}),
  };

  if (targetSkillQuery !== undefined) {
    const { best: activeSkill, alternatives: skillAlts } = resolveActiveSkill(
      workspace.activeSkills,
      targetSkillQuery,
    );
    if (skillAlts.length > 0) {
      warnings.push(
        `Resolved target skill '${activeSkill.name}' (other close matches: ${skillAlts.join(", ")}).`,
      );
    }

    const parts: SupportReversePartDiagnosis[] = activeSkill.parts.map((part) => {
      const match: SupportMatchResult = canGrantedEffectSupportActiveSkill(support, part);
      return {
        partIndex: part.partIndex,
        skillId: part.skillId,
        name: part.name,
        zhCn: part.zhCn,
        zhTw: part.zhTw,
        localizedName: localizedNameForRealm(part.name, part.zhCn, part.zhTw, realm),
        isPrimary: part.isPrimary,
        skillTypes: part.skillTypes,
        minionSkillTypes: part.minionSkillTypes,
        supported: match.supported,
        ...(match.reason !== undefined ? { reason: match.reason } : {}),
        ...(match.matchedExcludeTypes !== undefined
          ? { matchedExcludeTypes: match.matchedExcludeTypes }
          : {}),
        ...(match.expression !== undefined ? { expression: match.expression } : {}),
        ...(match.detail !== undefined
          ? { detail: match.detail }
          : match.supported
            ? {
                detail: `Supported (require=[${formatSkillTypeExpression(support.requireSkillTypes)}]).`,
              }
            : {}),
      };
    });
    const supportedPartCount = parts.filter((p) => p.supported).length;

    return {
      ok: true,
      game: "poe2",
      kind: "supports",
      mode: "reverse",
      query: supportQuery,
      skillQuery: targetSkillQuery,
      realm,
      support: supportHeader,
      targetSkill: {
        ...(activeSkill.gemId !== undefined ? { gemId: activeSkill.gemId } : {}),
        name: activeSkill.name,
        zhCn: activeSkill.zhCn,
        zhTw: activeSkill.zhTw,
        localizedName: localizedNameForRealm(
          activeSkill.name,
          activeSkill.zhCn,
          activeSkill.zhTw,
          realm,
        ),
        overallSupported: supportedPartCount > 0,
        supportsAllParts: supportedPartCount === parts.length,
        supportedPartCount,
        totalPartCount: parts.length,
        parts,
      },
      totalCount: parts.length,
      count: parts.length,
      items: [],
      alternativeMatches: alternatives,
      patch10Guard: workspace.guard,
      warnings,
    };
  }

  const matchedSkills: SupportReverseSkillEntry[] = [];
  for (const active of workspace.activeSkills) {
    if (!includeUnobtainable && !active.obtainable) {
      continue;
    }
    const supportedParts: ActiveSkillPartRecord[] = [];
    for (const part of active.parts) {
      if (canGrantedEffectSupportActiveSkill(support, part).supported) {
        supportedParts.push(part);
      }
    }
    if (supportedParts.length === 0) {
      continue;
    }
    matchedSkills.push({
      ...(active.gemId !== undefined ? { gemId: active.gemId } : {}),
      name: active.name,
      zhCn: active.zhCn,
      zhTw: active.zhTw,
      localizedName: localizedNameForRealm(active.name, active.zhCn, active.zhTw, realm),
      isGem: active.isGem,
      supportedPartIndices: supportedParts.map((p) => p.partIndex),
      supportedPartNames: supportedParts.map((p) =>
        localizedNameForRealm(p.name, p.zhCn, p.zhTw, realm),
      ),
      totalParts: active.parts.length,
      supportsAllParts: supportedParts.length === active.parts.length,
    });
  }

  matchedSkills.sort(
    (a, b) =>
      Number(b.supportsAllParts) - Number(a.supportsAllParts) ||
      b.supportedPartIndices.length - a.supportedPartIndices.length ||
      a.name.localeCompare(b.name),
  );

  const items = matchedSkills.slice(0, limit);
  return {
    ok: true,
    game: "poe2",
    kind: "supports",
    mode: "reverse",
    query: supportQuery,
    realm,
    support: supportHeader,
    totalCount: matchedSkills.length,
    count: items.length,
    items,
    alternativeMatches: alternatives,
    patch10Guard: workspace.guard,
    warnings,
  };
}
