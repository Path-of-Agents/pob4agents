// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type BridgeTransport,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  readNumberOr,
  readOptionalString,
  readStringOr,
  shareCodeToXml,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  hasSquireBuildSignal,
  resolveLocalizedPoe2ClassName,
  resolvePoe2ClassLocale,
  SQUIRE_ANTI_PRUNING_ADVISORY,
  validateBuildXml,
} from "@pob4agents/game-data";
import {
  BuildTransaction,
  captureDigest,
  type DigestDiff,
  diffDigest,
  loadTreeNodeCatalog,
  type TreeNodeMeta,
} from "@pob4agents/lua-bridge";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  pctDelta,
  readInteger,
  roundTo,
  workerStampOptions,
} from "../worker_adapter.js";
import { type CompareDimensionKey, spliceDimensionXml } from "../xml_splice.js";
import { parseActiveTreeSpecFromXml } from "../xml_utils.js";
import {
  type CompareConfigNormalizationReport,
  computeConfigNormalization,
} from "./compare_normalize.js";
import { type ComparePrereqDiffReport, computeComparePrereqDiff } from "./compare_prereqs.js";
import { type CompareSlotAttributionReport, evaluateCompareSlotGaps } from "./compare_slots.js";
import { computeTreeDiff, type TreeDiffReport } from "./tree_diff.js";

export interface ResolvedBuildSource {
  readonly xml: string;
  readonly code?: string | undefined;
  readonly sourceLabel: string;
  readonly sourceKind: string;
  readonly warnings?: readonly string[] | undefined;
  readonly stats?: Readonly<Record<string, number>> | undefined;
}

export interface BuildSourceResolver {
  resolve(source: string): Promise<ResolvedBuildSource>;
}

export function resolveLocalBuildSource(rawSource: string): ResolvedBuildSource {
  const trimmed = rawSource.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Reference build source cannot be empty.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  if (trimmed.startsWith("<")) {
    validateBuildXml(trimmed, { sourceHint: "compare" });
    return {
      xml: trimmed,
      code: xmlToShareCode(trimmed),
      sourceLabel: "inline_xml",
      sourceKind: "xml",
    };
  }
  const decoded = shareCodeToXml(trimmed);
  validateBuildXml(decoded, { sourceHint: "compare" });
  return {
    xml: decoded,
    code: trimmed,
    sourceLabel: "share_code",
    sourceKind: "pob_code",
  };
}

export const DEFAULT_BUILD_SOURCE_RESOLVER: BuildSourceResolver = {
  async resolve(source: string): Promise<ResolvedBuildSource> {
    return resolveLocalBuildSource(source);
  },
};

const DIMENSION_SPECS: ReadonlyArray<{
  readonly key: CompareDimensionKey;
  readonly label: string;
  readonly labelZh: string;
}> = [
  { key: "items", label: "Items", labelZh: "装备" },
  { key: "tree", label: "Passive Tree", labelZh: "天赋树" },
  { key: "main_skill", label: "Main Active Skill", labelZh: "主技能" },
  { key: "supports", label: "Support Gems", labelZh: "辅助宝石" },
  { key: "config", label: "Config & Custom Mods", labelZh: "配置" },
];

export interface CompareDimensionRow {
  readonly dimension: CompareDimensionKey;
  readonly label: string;
  readonly labelZh: string;
  readonly rank: number;
  readonly dps?: number | undefined;
  readonly deltaDps: number;
  readonly deltaDpsPct: number;
  readonly totalEhp?: number | undefined;
  readonly deltaEhp: number;
  readonly deltaEhpPct: number;
  readonly life?: number | undefined;
  readonly deltaLife?: number | undefined;
  readonly impactScore: number;
  readonly error?: string | undefined;
}

export interface CompareBuildsOptions {
  readonly refWorker?: AnalyzerWorker | BridgeTransport | undefined;
  readonly refSource?: string | undefined;
  readonly refXml?: string | undefined;
  readonly sourceResolver?: BuildSourceResolver | undefined;
  readonly engineDir?: string | undefined;
  readonly catalog?: ReadonlyMap<number, TreeNodeMeta> | null | undefined;
  readonly goldPrices?: ReadonlyMap<number, number> | null | undefined;
  readonly normalizeConfig?: boolean | undefined;
  readonly includeSlotGaps?: boolean | undefined;
}

export interface CompareBuildsResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly reference: string;
  readonly main: {
    readonly className: string;
    readonly classNameZh?: string | undefined;
    readonly ascendClassNameZh?: string | undefined;
    readonly level: number;
    readonly primaryDpsKey: string;
    readonly primaryDps: number;
    readonly totalEhp: number;
    readonly life: number;
  };
  readonly ref: {
    readonly className: string;
    readonly classNameZh?: string | undefined;
    readonly ascendClassNameZh?: string | undefined;
    readonly level: number;
    readonly primaryDpsKey: string;
    readonly primaryDps: number;
    readonly totalEhp: number;
    readonly life: number;
  };
  readonly gap: {
    readonly deltaDps: number;
    readonly deltaDpsPct: number;
    readonly deltaEhp: number;
    readonly deltaEhpPct: number;
  };
  readonly topBottleneck: CompareDimensionKey | null;
  readonly dimensions: readonly CompareDimensionRow[];
  readonly treeDiff: TreeDiffReport;
  readonly configNormalization?: CompareConfigNormalizationReport | undefined;
  readonly slotAttribution?: CompareSlotAttributionReport | undefined;
  readonly prereqDiff: ComparePrereqDiffReport;
  readonly warnings?: readonly string[] | undefined;
}

export interface DiffBuildsOptions {
  readonly source?: string | undefined;
  readonly xml?: string | undefined;
  readonly sourceResolver?: BuildSourceResolver | undefined;
  readonly engineDir?: string | undefined;
  readonly catalog?: ReadonlyMap<number, TreeNodeMeta> | null | undefined;
  readonly goldPrices?: ReadonlyMap<number, number> | null | undefined;
}

export interface DiffBuildsResult extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly targetSource: string;
  readonly targetSourceKind: string;
  readonly before: {
    readonly primaryDpsKey: string;
    readonly primaryDps: number | string;
    readonly totalEhp: number | string;
    readonly life: number | string;
    readonly spirit: number | string;
  };
  readonly after: {
    readonly primaryDpsKey: string;
    readonly primaryDps: number | string;
    readonly totalEhp: number | string;
    readonly life: number | string;
    readonly spirit: number | string;
  };
  readonly diff: DigestDiff;
  readonly treeDiff: TreeDiffReport;
}

async function exportWorkerXml(worker: AnalyzerWorker): Promise<string> {
  try {
    const res = await worker.call("save_xml", {});
    const xmlTxt = readStringOr(res, "xml").trim();
    if (xmlTxt.startsWith("<")) {
      return xmlTxt;
    }
  } catch {
    // Fall through to export_code.
  }
  const codeRes = await worker.call("export_code", {});
  const code = readStringOr(codeRes, "code");
  if (code.length > 0) {
    try {
      const decoded = shareCodeToXml(code);
      if (decoded.trim().startsWith("<")) {
        return decoded;
      }
    } catch {
      // Fall through to structured error.
    }
  }
  throw new AppError(
    "POE2-BRIDGE-ERROR",
    "BridgeError",
    "Failed exporting PoB2 XML from worker for comparison/diff.",
    { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
  );
}

function asFinite(val: number | string): number {
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

const DEHYDRATION_RPC_TIMEOUT_MS = 45_000;

async function readPinnacleSustainedStats(
  worker: AnalyzerWorker,
  fallbackDps: number,
  fallbackEhp: number,
): Promise<{ readonly dps: number; readonly ehp: number }> {
  const raw = await worker.call("eval_honest_dehydration", {}, DEHYDRATION_RPC_TIMEOUT_MS);
  const scenarios = isRecord(raw.scenarios) ? raw.scenarios : null;
  const pin =
    scenarios !== null && isRecord(scenarios.PinnacleSustained)
      ? scenarios.PinnacleSustained
      : null;
  if (pin === null) {
    return { dps: fallbackDps, ehp: fallbackEhp };
  }
  return {
    dps: readNumberOr(pin, "dps", fallbackDps),
    ehp: readNumberOr(pin, "totalEhp", fallbackEhp),
  };
}

async function resolveCompareRefXml(
  options: CompareBuildsOptions,
): Promise<{ readonly refXml: string; readonly refLabel: string }> {
  const resolver = options.sourceResolver ?? DEFAULT_BUILD_SOURCE_RESOLVER;
  if (options.refXml !== undefined && options.refXml.trim().length > 0) {
    validateBuildXml(options.refXml, { sourceHint: "compare" });
    return { refXml: options.refXml.trim(), refLabel: "inline_xml" };
  }
  if (options.refSource !== undefined && options.refSource.trim().length > 0) {
    const resolved = await resolver.resolve(options.refSource);
    return { refXml: resolved.xml, refLabel: resolved.sourceLabel };
  }
  if (options.refWorker !== undefined) {
    const rw = ensureAnalyzerWorker(options.refWorker);
    return { refXml: await exportWorkerXml(rw), refLabel: `slot:${rw.slotName}` };
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    "`compare` requires a reference build (`refXml`, `refSource`, or `refWorker`).",
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function buildCompareSideSummary(
  buildInfo: Readonly<Record<string, unknown>>,
  level: number,
  primaryDpsKey: string,
  primaryDps: number,
  totalEhp: number,
  life: number,
  classLocale: ReturnType<typeof resolvePoe2ClassLocale>,
): CompareBuildsResult["main"] {
  const rawClassName = readOptionalString(buildInfo, "className")?.trim() ?? "";
  const className = rawClassName || "Unknown";
  const ascName = readStringOr(buildInfo, "ascendClassName");
  const classNameZh =
    classLocale !== null
      ? resolveLocalizedPoe2ClassName(
          rawClassName.toLowerCase() === "unknown" ? "" : rawClassName,
          readOptionalString(buildInfo, "classNameZh"),
          classLocale,
        )
      : readStringOr(buildInfo, "classNameZh").trim() || undefined;
  const ascendClassNameZh =
    classLocale !== null
      ? resolveLocalizedPoe2ClassName(
          ascName,
          readOptionalString(buildInfo, "ascendClassNameZh"),
          classLocale,
        )
      : readStringOr(buildInfo, "ascendClassNameZh").trim() || undefined;
  return {
    className,
    ...(classNameZh !== undefined ? { classNameZh } : {}),
    ...(ascendClassNameZh !== undefined ? { ascendClassNameZh } : {}),
    level,
    primaryDpsKey,
    primaryDps: roundTo(primaryDps, 2),
    totalEhp: roundTo(totalEhp, 2),
    life: roundTo(life, 2),
  };
}

function resolveCompareTreeCatalog(
  options: CompareBuildsOptions,
  effEngineDir: string | undefined,
  mainXml: string,
  refXml: string,
): ReadonlyMap<number, TreeNodeMeta> | null {
  if (options.catalog !== undefined) return options.catalog;
  if (effEngineDir === undefined) return null;
  const tv =
    parseActiveTreeSpecFromXml(mainXml).treeVersion ??
    parseActiveTreeSpecFromXml(refXml).treeVersion ??
    undefined;
  return loadTreeNodeCatalog(effEngineDir, tv);
}

function buildCompareSquireWarnings(mainXml: string, refXml: string): readonly string[] {
  const mainHas = hasSquireBuildSignal(mainXml);
  const refHas = hasSquireBuildSignal(refXml);
  if (!mainHas && !refHas) return [];
  const scope = mainHas && refHas ? "main & ref" : mainHas ? "main" : "ref";
  return [`[${scope}] ${SQUIRE_ANTI_PRUNING_ADVISORY}`];
}

export async function compareBuilds(
  mainWorkerOrTransport: AnalyzerWorker | BridgeTransport,
  options: CompareBuildsOptions,
): Promise<CompareBuildsResult> {
  const mainWorker = ensureAnalyzerWorker(mainWorkerOrTransport);
  const { refXml, refLabel } = await resolveCompareRefXml(options);

  const mainDigest = await captureDigest(mainWorker);
  const mainXml = await exportWorkerXml(mainWorker);
  const baseDps = asFinite(mainDigest.primaryDps);
  const baseEhp = asFinite(mainDigest.totalEhp);
  const baseLife = asFinite(mainDigest.life);
  const normalizeConfig = options.normalizeConfig === true;
  const includeSlotGaps = options.includeSlotGaps === true || normalizeConfig;

  let mainPinnacle: { readonly dps: number; readonly ehp: number } | undefined;
  let refPinnacle: { readonly dps: number; readonly ehp: number } | undefined;
  if (normalizeConfig) {
    mainPinnacle = await readPinnacleSustainedStats(mainWorker, baseDps, baseEhp);
  }

  const tx = new BuildTransaction(mainWorker, { scope: "REPLACES_BUILD", willCommit: false });
  await tx.begin(mainDigest);

  let refDigest = mainDigest;
  const rawDims: Array<Omit<CompareDimensionRow, "rank">> = [];

  try {
    await mainWorker.call("import_code", { code: xmlToShareCode(refXml), mode: "replace" });
    refDigest = await captureDigest(mainWorker);
    if (normalizeConfig) {
      refPinnacle = await readPinnacleSustainedStats(
        mainWorker,
        asFinite(refDigest.primaryDps),
        asFinite(refDigest.totalEhp),
      );
    }

    for (const dim of DIMENSION_SPECS) {
      try {
        const hybridXml = spliceDimensionXml(mainXml, refXml, dim.key, {
          engineDir: options.engineDir ?? mainWorker.engineDir,
        });
        await mainWorker.call("import_code", { code: xmlToShareCode(hybridXml), mode: "replace" });
        const dDig = await captureDigest(mainWorker);
        const dDps = asFinite(dDig.primaryDps);
        const dEhp = asFinite(dDig.totalEhp);
        const dLife = asFinite(dDig.life);
        const deltaDps = roundTo(dDps - baseDps, 2);
        const deltaEhp = roundTo(dEhp - baseEhp, 2);
        const dpsPct = pctDelta(deltaDps, baseDps);
        const ehpPct = pctDelta(deltaEhp, baseEhp);
        rawDims.push({
          dimension: dim.key,
          label: dim.label,
          labelZh: dim.labelZh,
          dps: roundTo(dDps, 2),
          deltaDps,
          deltaDpsPct: dpsPct,
          totalEhp: roundTo(dEhp, 2),
          deltaEhp,
          deltaEhpPct: ehpPct,
          life: roundTo(dLife, 2),
          deltaLife: roundTo(dLife - baseLife, 2),
          impactScore: roundTo(Math.abs(dpsPct) + 0.5 * Math.abs(ehpPct), 1),
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        rawDims.push({
          dimension: dim.key,
          label: dim.label,
          labelZh: dim.labelZh,
          deltaDps: 0,
          deltaDpsPct: 0,
          deltaEhp: 0,
          deltaEhpPct: 0,
          impactScore: 0,
          error: msg,
        });
      }
    }
  } finally {
    await tx.rollbackVerified(mainDigest);
  }

  rawDims.sort(
    (a, b) =>
      b.deltaDpsPct - a.deltaDpsPct ||
      b.deltaEhpPct - a.deltaEhpPct ||
      b.impactScore - a.impactScore,
  );
  const dimensions: CompareDimensionRow[] = rawDims.map((row, idx) => ({
    ...row,
    rank: idx + 1,
  }));

  const refDps = asFinite(refDigest.primaryDps);
  const refEhp = asFinite(refDigest.totalEhp);
  const refLife = asFinite(refDigest.life);
  const mainLevel = readInteger(mainDigest.buildInfo, "level", 1);
  const refLevel = readInteger(refDigest.buildInfo, "level", 1);
  const effEngineDir = options.engineDir ?? mainWorker.engineDir;

  const resolvedCatalog = resolveCompareTreeCatalog(options, effEngineDir, mainXml, refXml);

  const treeDiff = computeTreeDiff(mainXml, refXml, {
    engineDir: effEngineDir,
    charLevel: mainLevel,
    catalog: resolvedCatalog,
    goldPrices: options.goldPrices,
  });

  const configNormalization =
    normalizeConfig && mainPinnacle !== undefined && refPinnacle !== undefined
      ? computeConfigNormalization({
          mainRawDps: baseDps,
          mainNormDps: mainPinnacle.dps,
          mainRawEhp: baseEhp,
          mainNormEhp: mainPinnacle.ehp,
          refRawDps: refDps,
          refNormDps: refPinnacle.dps,
          refRawEhp: refEhp,
          refNormEhp: refPinnacle.ehp,
          mainXml,
          refXml,
        })
      : undefined;

  const slotAttribution = includeSlotGaps
    ? await evaluateCompareSlotGaps(mainWorker, mainXml, refXml, {
        normalizeConfig,
        engineDir: effEngineDir,
        mainLevel,
        mainStats: mainDigest.stats,
      })
    : undefined;

  const prereqDiff = computeComparePrereqDiff(mainXml, refXml, {
    catalog: resolvedCatalog,
    mainLevel,
    refLevel,
    mainStats: mainDigest.stats,
    refStats: refDigest.stats,
    slotAttribution,
  });

  const classLocale = resolvePoe2ClassLocale(mainWorker.getLocale?.());
  const warnings = buildCompareSquireWarnings(mainXml, refXml);

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      reference: refLabel,
      main: buildCompareSideSummary(
        mainDigest.buildInfo,
        mainLevel,
        mainDigest.primaryDpsKey,
        baseDps,
        baseEhp,
        baseLife,
        classLocale,
      ),
      ref: buildCompareSideSummary(
        refDigest.buildInfo,
        refLevel,
        refDigest.primaryDpsKey,
        refDps,
        refEhp,
        refLife,
        classLocale,
      ),
      gap: {
        deltaDps: roundTo(refDps - baseDps, 2),
        deltaDpsPct: pctDelta(refDps - baseDps, baseDps),
        deltaEhp: roundTo(refEhp - baseEhp, 2),
        deltaEhpPct: pctDelta(refEhp - baseEhp, baseEhp),
      },
      topBottleneck: dimensions[0]?.dimension ?? null,
      dimensions,
      treeDiff,
      ...(configNormalization !== undefined ? { configNormalization } : {}),
      ...(slotAttribution !== undefined ? { slotAttribution } : {}),
      prereqDiff,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    workerStampOptions(mainWorker, mainDigest.buildInfo),
  );
}

export function diffBuildXmls(
  beforeXml: string,
  afterXml: string,
  options: {
    readonly engineDir?: string | undefined;
    readonly charLevel?: number | undefined;
    readonly catalog?: ReadonlyMap<number, TreeNodeMeta> | null | undefined;
    readonly goldPrices?: ReadonlyMap<number, number> | null | undefined;
  } = {},
): {
  readonly ok: true;
  readonly game: "poe2";
  readonly mode: "pure_xml";
  readonly treeDiff: TreeDiffReport;
} {
  validateBuildXml(beforeXml, { sourceHint: "diff" });
  validateBuildXml(afterXml, { sourceHint: "diff" });
  return {
    ok: true,
    game: GAME_ID,
    mode: "pure_xml",
    treeDiff: computeTreeDiff(beforeXml, afterXml, options),
  };
}

export async function diffBuilds(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: DiffBuildsOptions,
): Promise<DiffBuildsResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const resolver = options.sourceResolver ?? DEFAULT_BUILD_SOURCE_RESOLVER;

  let resolved: ResolvedBuildSource;
  if (options.xml !== undefined && options.xml.trim().length > 0) {
    validateBuildXml(options.xml, { sourceHint: "diff" });
    resolved = {
      xml: options.xml.trim(),
      code: xmlToShareCode(options.xml.trim()),
      sourceLabel: "inline_xml",
      sourceKind: "xml",
    };
  } else if (options.source !== undefined && options.source.trim().length > 0) {
    resolved = await resolver.resolve(options.source);
  } else {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "`diff` requires `source` or `xml`.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }

  const targetCode = resolved.code ?? xmlToShareCode(resolved.xml);
  const beforeDigest = await captureDigest(worker);
  let beforeXml = "";
  try {
    beforeXml = await exportWorkerXml(worker);
  } catch {
    beforeXml = "";
  }

  const tx = new BuildTransaction(worker, { scope: "REPLACES_BUILD", willCommit: false });
  await tx.begin(beforeDigest);
  let afterDigest = beforeDigest;
  try {
    await worker.call("import_code", { code: targetCode, mode: "replace" });
    afterDigest = await captureDigest(worker);
  } finally {
    await tx.rollbackVerified(beforeDigest);
  }

  const diff = diffDigest(beforeDigest, afterDigest);
  const charLevel = readInteger(beforeDigest.buildInfo, "level", 0) || undefined;
  const treeDiff = computeTreeDiff(beforeXml, resolved.xml, {
    engineDir: options.engineDir ?? worker.engineDir,
    charLevel,
    catalog: options.catalog,
    goldPrices: options.goldPrices,
  });

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      targetSource: resolved.sourceLabel,
      targetSourceKind: resolved.sourceKind,
      before: {
        primaryDpsKey: beforeDigest.primaryDpsKey,
        primaryDps: beforeDigest.primaryDps,
        totalEhp: beforeDigest.totalEhp,
        life: beforeDigest.life,
        spirit: beforeDigest.spirit,
      },
      after: {
        primaryDpsKey: afterDigest.primaryDpsKey,
        primaryDps: afterDigest.primaryDps,
        totalEhp: afterDigest.totalEhp,
        life: afterDigest.life,
        spirit: afterDigest.spirit,
      },
      diff,
      treeDiff,
    },
    workerStampOptions(worker, beforeDigest.buildInfo),
  );
}
