// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, GAME_ID, readOptionalString, readStringOr } from "@pob4agents/core";
import {
  formatEntwinedRealitiesOverrideNotice,
  hasEntwinedRealitiesAllocated,
  resolveLocalizedPoe2ClassName,
  resolvePoe2ClassLocale,
} from "@pob4agents/game-data";
import { cleanPointsRecord } from "@pob4agents/lua-bridge";
import type {
  ActiveSkillDetail,
  AllocatedTreeNotableEntry,
  BuildSetEntry,
  SquireSummary,
  TreeSpecEntry,
} from "@pob4agents/schema";
import type { TreeGraph, TreeHealthHints } from "@pob4agents/solvers";
import { normalizeBuildSetEntries, normalizeTreeSpecEntries } from "./build_sets.js";
import { resolveActiveSkillDetails } from "./inspect_active_skills.js";
import {
  type AllocatedQualitySourceNode,
  resolveAllocatedTreeHighlights,
  resolveUseAltGemQualityFromPayloads,
} from "./inspect_details.js";
import { slimSkillGroup, slimWeaponSetState } from "./inspect_slim.js";
import { slimTreeOverrides, TREE_INSPECT_SUGGESTED_FIELDS } from "./output_slim.js";
import { skillGroupsContainSquire } from "./squire.js";
import { inspectSquireWithLivePayloads } from "./squire_worker.js";
import {
  extractAlternateStartIdsFromTreeState,
  resolveTreeHealthHintsLive,
} from "./tree/health_hints.js";
import { attachVersionStamp, type VersionStampMeta } from "./version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  fetchBuildInfoOrEmpty,
  readInteger,
  readNumberArray,
  readRecord,
  readRecordArray,
  workerStampOptions,
} from "./worker_adapter.js";

export interface InspectSkillsOptions {
  readonly full?: boolean | undefined;
  readonly engineDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly lang?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

export interface SkillGroupsResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly mainSocketGroup: number;
  readonly groups: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly skillWeaponSets: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly activeSkillSetId: number | string | null;
  readonly skillSets: readonly BuildSetEntry[];
  readonly useAltGemQualityStats?: boolean | undefined;
  readonly activeSkillDetails: readonly ActiveSkillDetail[];
  readonly squire?: SquireSummary | undefined;
}

export interface InspectTreeOptions {
  readonly full?: boolean | undefined;
  readonly engineDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly lang?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly treeLuaText?: string | undefined;
  readonly passivesZh?: ReadonlyMap<string, string> | undefined;
  readonly graphOverride?: TreeGraph | undefined;
  readonly includeHealthHints?: boolean | undefined;
}

export interface AllocatedTreeResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly classId: number;
  readonly className: string;
  readonly classNameZh?: string | undefined;
  readonly ascendClassName: string;
  readonly ascendClassInternalId?: string | undefined;
  readonly ascendClassNameZh?: string | undefined;
  readonly points: Readonly<Record<string, unknown>>;
  readonly allocatedCount: number;
  readonly allocatedNodes: readonly number[];
  readonly alternateClassStartNodes?: readonly number[] | undefined;
  readonly ascendancyNotables: readonly AllocatedTreeNotableEntry[];
  readonly keystones: readonly AllocatedTreeNotableEntry[];
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly overridesTotal?: number | undefined;
  readonly truncatedCount?: number | undefined;
  readonly suggestedFields?: readonly string[] | undefined;
  readonly variantOverrides?: Readonly<Record<string, number>> | undefined;
  readonly weaponSetState: Readonly<Record<string, unknown>>;
  readonly activeSpecId: number | null;
  readonly specs: readonly TreeSpecEntry[];
  readonly entwinedRealitiesOverrideActive?: boolean | undefined;
  readonly entwinedRealitiesNotice?: string | undefined;
  readonly treeHealthHints?: TreeHealthHints | undefined;
  readonly engineWarnings?: readonly Readonly<Record<string, unknown>>[] | undefined;
}

export async function inspectSkillGroups(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: InspectSkillsOptions = {},
): Promise<SkillGroupsResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const res = await worker.call("list_skills", {});
  let ws: Record<string, unknown> = {};
  try {
    ws = await worker.call("get_weapon_set_state", {});
  } catch {
    ws = {};
  }
  const info = await fetchBuildInfoOrEmpty(worker);
  const rawGroups = readRecordArray(res, "groups");
  const groups = options.full === true ? rawGroups : rawGroups.map(slimSkillGroup);
  const mainSocketGroup = readInteger(res, "mainSocketGroup", 1);

  const rawSkillSetId = res.activeSkillSetId;
  const activeSkillSetId =
    typeof rawSkillSetId === "number" || typeof rawSkillSetId === "string" ? rawSkillSetId : null;
  const skillSets = normalizeBuildSetEntries(
    readRecordArray(res, "skillSets"),
    activeSkillSetId,
    "Skill Set",
  );

  const engineDir = options.engineDir ?? worker.engineDir;
  let allocatedAscendancyNotables: readonly AllocatedTreeNotableEntry[] | undefined;
  let allocatedQualitySourceNodes: readonly AllocatedQualitySourceNode[] | undefined;
  let treeCatalogAvailable: boolean | undefined;
  if (engineDir !== undefined && engineDir.trim().length > 0) {
    try {
      const treeState = await worker.call("get_tree_state", {});
      const allocNodes = readNumberArray(treeState, "allocatedNodes").map((n) => Math.trunc(n));
      const highlights = resolveAllocatedTreeHighlights({
        allocatedNodes: allocNodes,
        overrides: readRecord(treeState, "overrides"),
        className: readOptionalString(info, "className"),
        ascendClassName: readStringOr(info, "ascendClassName") || undefined,
        treeVersion: readStringOr(info, "treeVersion") || undefined,
        engineDir,
        dataDir: options.dataDir,
        lang: options.lang,
        env: options.env,
      });
      allocatedAscendancyNotables = highlights.ascendancyNotables;
      allocatedQualitySourceNodes = highlights.qualitySourceNodes;
      treeCatalogAvailable = highlights.catalogAvailable;
    } catch {
      allocatedAscendancyNotables = undefined;
      allocatedQualitySourceNodes = undefined;
      treeCatalogAvailable = false;
    }
  }

  const effectiveUseAltQuality = resolveUseAltGemQualityFromPayloads({
    skillsPayload: res,
    qualitySourceNodes: allocatedQualitySourceNodes,
    treeCatalogAvailable,
  });

  const activeSkillDetails = resolveActiveSkillDetails({
    groups: rawGroups,
    mainSocketGroup,
    engineDir,
    dataDir: options.dataDir,
    lang: options.lang,
    env: options.env,
    useAltGemQualityStats: effectiveUseAltQuality,
    allocatedAscendancyNotables,
    allocatedQualitySourceNodes,
  });

  const shouldCheckSquire =
    skillGroupsContainSquire(rawGroups) ||
    readStringOr(info, "ascendClassName").trim().toLowerCase() === "knight";
  const squire = shouldCheckSquire
    ? await inspectSquireWithLivePayloads(worker, {
        buildInfo: info,
        skillsPayload: res,
      }).catch(() => undefined)
    : undefined;

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      mainSocketGroup,
      groups,
      skillWeaponSets: readRecordArray(ws, "skillWeaponSets"),
      activeSkillSetId,
      skillSets,
      ...(effectiveUseAltQuality !== undefined
        ? { useAltGemQualityStats: effectiveUseAltQuality }
        : {}),
      activeSkillDetails,
      ...(squire !== undefined ? { squire } : {}),
    },
    workerStampOptions(worker, info),
  );
}

export async function inspectAllocatedTree(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: InspectTreeOptions = {},
): Promise<AllocatedTreeResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const state = await worker.call("get_tree_state", {});
  let ws: Record<string, unknown> = {};
  try {
    ws = await worker.call("get_weapon_set_state", {});
  } catch {
    ws = {};
  }
  const effectiveLang = options.lang ?? worker.getLocale?.();
  let activeSpecId: number | null = null;
  let specs: readonly TreeSpecEntry[] = [];
  try {
    const specsRes = await worker.call("list_specs", {});
    const rawActive = readInteger(specsRes, "activeSpec", 0);
    activeSpecId = rawActive > 0 ? rawActive : null;
    specs = normalizeTreeSpecEntries(
      readRecordArray(specsRes, "specs"),
      activeSpecId,
      effectiveLang,
    );
  } catch {
    activeSpecId = null;
    specs = [];
  }
  const info = await fetchBuildInfoOrEmpty(worker);

  const allocatedNodes = readNumberArray(state, "allocatedNodes").map((n) => Math.trunc(n));
  const overrides = readRecord(state, "overrides");
  const rawClassName = readOptionalString(info, "className")?.trim() ?? "";
  const className = rawClassName || "Unknown";
  const ascendClassName = readStringOr(info, "ascendClassName");
  const { ascendancyNotables, keystones } = resolveAllocatedTreeHighlights({
    allocatedNodes,
    overrides,
    className: rawClassName || undefined,
    ascendClassName: ascendClassName || undefined,
    treeVersion: readStringOr(info, "treeVersion") || undefined,
    engineDir: options.engineDir ?? worker.engineDir,
    dataDir: options.dataDir,
    lang: effectiveLang,
    env: options.env,
    treeLuaText: options.treeLuaText,
    passivesZh: options.passivesZh,
  });
  const ascendClassInternalId = readStringOr(info, "ascendClassInternalId").trim() || undefined;
  const rawVariantOverrides = readRecord(state, "variantOverrides");
  const variantOverridesRec: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawVariantOverrides)) {
    if (/^\d+$/.test(k) && typeof v === "number" && Number.isInteger(v) && v > 0) {
      variantOverridesRec[k] = v;
    }
  }
  const variantOverrides =
    Object.keys(variantOverridesRec).length > 0 ? variantOverridesRec : undefined;
  const classLocale = resolvePoe2ClassLocale(effectiveLang);
  const classNameZh =
    classLocale !== null
      ? resolveLocalizedPoe2ClassName(
          rawClassName.toLowerCase() === "unknown" ? "" : rawClassName,
          readOptionalString(info, "classNameZh"),
          classLocale,
        )
      : readStringOr(info, "classNameZh").trim() || undefined;
  const ascendClassNameZh =
    classLocale !== null
      ? resolveLocalizedPoe2ClassName(
          ascendClassName,
          readOptionalString(info, "ascendClassNameZh"),
          classLocale,
        )
      : readStringOr(info, "ascendClassNameZh").trim() || undefined;
  const points = cleanPointsRecord(info.points);
  const altStarts = extractAlternateStartIdsFromTreeState(state);
  const alternateClassStartNodes =
    altStarts !== undefined ? [...altStarts].sort((a, b) => a - b) : undefined;
  const charLevel = readInteger(info, "level", 0);
  const treeHealthHints =
    options.includeHealthHints === false
      ? undefined
      : await resolveTreeHealthHintsLive(worker, {
          treeState: state,
          allocatedNodes,
          points,
          ...(charLevel > 0 ? { charLevel } : {}),
          className: rawClassName || undefined,
          ascendClassName: ascendClassName || undefined,
          engineDir: options.engineDir ?? worker.engineDir,
          treeVersion: readStringOr(info, "treeVersion") || undefined,
          treeLuaText: options.treeLuaText,
          graphOverride: options.graphOverride,
        });
  const resolvedTreeVersion = readStringOr(info, "treeVersion").trim();
  const erOverrideActive =
    resolvedTreeVersion === "1_0" &&
    state.entwinedRealitiesOverrideActive === true &&
    hasEntwinedRealitiesAllocated(allocatedNodes);
  const full = options.full !== false;
  const effectiveWeaponSetState = full
    ? ws
    : slimWeaponSetState(ws, { keepNonZeroNodeModes: true });
  const slimmedOverrides = slimTreeOverrides(overrides, allocatedNodes, full);
  const engineWarnings = readRecordArray(state, "engineWarnings");
  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      classId: readInteger(info, "classId", 0),
      className,
      ...(classNameZh !== undefined ? { classNameZh } : {}),
      ascendClassName,
      ...(ascendClassInternalId !== undefined ? { ascendClassInternalId } : {}),
      ...(ascendClassNameZh !== undefined ? { ascendClassNameZh } : {}),
      points,
      allocatedCount: allocatedNodes.length,
      allocatedNodes,
      ...(alternateClassStartNodes !== undefined ? { alternateClassStartNodes } : {}),
      ascendancyNotables,
      keystones,
      overrides: slimmedOverrides.overrides,
      ...(slimmedOverrides.truncatedCount > 0
        ? {
            overridesTotal: slimmedOverrides.overridesTotal,
            truncatedCount: slimmedOverrides.truncatedCount,
          }
        : {}),
      ...(!full ? { suggestedFields: TREE_INSPECT_SUGGESTED_FIELDS } : {}),
      ...(variantOverrides !== undefined ? { variantOverrides } : {}),
      weaponSetState: effectiveWeaponSetState,
      activeSpecId,
      specs,
      ...(erOverrideActive
        ? {
            entwinedRealitiesOverrideActive: true,
            entwinedRealitiesNotice: formatEntwinedRealitiesOverrideNotice(effectiveLang),
          }
        : {}),
      ...(treeHealthHints?.hasIssues === true ? { treeHealthHints } : {}),
      ...(engineWarnings.length > 0 ? { engineWarnings } : {}),
    },
    workerStampOptions(worker, info),
  );
}
