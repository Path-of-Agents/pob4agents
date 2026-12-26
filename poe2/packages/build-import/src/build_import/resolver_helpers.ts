// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  echoUrl,
  isRecord,
  MAX_SHARE_XML_BYTES,
  ownValue,
  redactSecrets,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  extractLuaTableBody,
  forEachLuaIdBlock,
  parseTreeVersionTuple,
  validateBuildXml,
} from "@pob4agents/game-data";
import { findTreeLua, loadClassSpecsFromTree } from "@pob4agents/lua-bridge";
import {
  assertNotOffline,
  checkPublicHttpsUrl,
  createNetHttpClient,
  fetchPublicHttps,
  isBlockedFetchResponse,
} from "@pob4agents/platform";
import { decodeBuildPayloadPure, INLINE_SHARE_CODE_WRAPPER_KEYS } from "./classify.js";
import { migrateLegacyQuestRewardsXml } from "./legacy_quest_migrate.js";
import {
  isUnversionedPathofexileComUrl,
  type PassiveTreeClassSpec,
  synthesizePassiveTreeBuild,
  type ValidPassiveTreeUrl,
} from "./passive_tree_url.js";
import type { ResolveBuildSourceOptions, ResolvedBuildSource } from "./resolver.js";
import { detectStalePre10BuildWarnings } from "./stale_build_guard.js";
import { scanXmlUnparsedCnFloorModWarnings } from "./unparsed_floor_mod_guard.js";
import { convertWeGameBundleToPob2Xml } from "./wegame/convert.js";
import { buildWeGameConvertOptionsFromEngine } from "./wegame/engine_options.js";

const DEFAULT_FETCH_HEADERS: Readonly<Record<string, string>> = {
  Accept: "text/plain, application/json, */*;q=0.8",
  "Accept-Encoding": "identity",
};

export function createMaxrollPlannerUnsupportedError(rawUrl: string): AppError {
  return new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `Maxroll PoE2 planner URL '${echoUrl(redactSecrets(rawUrl))}' is an interactive web planner page, not a direct PoB2 export. Open the build on Maxroll, click Export -> Path of Building (or export PoB / .build), and pass the PoB2 share code to 'pob2 load' or 'pob2 import'.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: "On Maxroll PoE2 planner, use Export -> Path of Building to copy a PoB2 share code (or export .build), then run `pob2 load <share-code>` or `pob2 load --clipboard`.",
      details: { reason: "maxroll_planner_unsupported" },
    },
  );
}

export function appendStalePre10Warnings(resolved: ResolvedBuildSource): ResolvedBuildSource {
  const migrated = migrateLegacyQuestRewardsXml(resolved.xml);
  const xml = migrated.changed ? migrated.xml : resolved.xml;
  const code = migrated.changed ? xmlToShareCode(xml) : resolved.code;
  const stale = detectStalePre10BuildWarnings(xml);
  const unparsedFloor = scanXmlUnparsedCnFloorModWarnings(xml);
  if (
    !migrated.changed &&
    migrated.warnings.length === 0 &&
    stale.length === 0 &&
    unparsedFloor.length === 0
  ) {
    return resolved;
  }
  const merged = [...resolved.warnings];
  for (const w of [...migrated.warnings, ...stale, ...unparsedFloor]) {
    if (!merged.includes(w)) {
      merged.push(w);
    }
  }
  return { ...resolved, xml, code, warnings: merged };
}

export function enforceStrictWeGameFidelity(
  sourceKind: string,
  warnings: readonly string[],
  stats: Readonly<Record<string, number>>,
  strict: boolean | undefined,
): void {
  if (strict !== true) {
    return;
  }
  const untranslatedMods = stats.untranslatedMods ?? 0;
  const equippedItemsCount = stats.equippedItemsCount ?? stats.equipments ?? 0;
  const hasEmptyHighLevelGearWarning = warnings.some((w) => w.includes("[wegame-empty-equipment]"));
  if (untranslatedMods > 0 || hasEmptyHighLevelGearWarning) {
    const reasons: string[] = [];
    if (untranslatedMods > 0) {
      const totalMods = stats.totalMods ?? untranslatedMods;
      const pct = totalMods > 0 ? ((untranslatedMods / totalMods) * 100).toFixed(1) : "100.0";
      reasons.push(`${untranslatedMods}/${totalMods} untranslated mod(s) (${pct}%)`);
    }
    if (hasEmptyHighLevelGearWarning) {
      reasons.push(`equippedItemsCount=${equippedItemsCount} on high-level character`);
    }
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `[wegame-strict-fidelity] Strict WeGame import gate rejected '${sourceKind}': ${reasons.join("; ")}. Re-run without --strict to inspect warnings and translated output.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: {
          reason: "wegame_strict_fidelity_failed",
          strictFidelity: true,
          untranslatedMods,
          totalMods: stats.totalMods ?? 0,
          unresolvedRate: stats.unresolvedRate ?? 0,
          equippedItemsCount,
        },
      },
    );
  }
}

export async function fetchRemoteBuildText(
  url: string,
  options: ResolveBuildSourceOptions,
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (options.textFetcher !== undefined) {
    await checkPublicHttpsUrl(url, options);
    return options.textFetcher(url, timeoutMs);
  }
  const client =
    options.client ??
    createNetHttpClient({
      env: options.env,
      proxy: options.proxy,
      offline: options.offline,
    });
  assertNotOffline(client, url);
  const resp = await fetchPublicHttps(client, url, {
    allowLoopbackForTest: options.allowLoopbackForTest,
    resolveHost: options.resolveHost,
    headers: DEFAULT_FETCH_HEADERS,
    timeoutMs,
    maxBytes: MAX_SHARE_XML_BYTES,
  });
  if (isBlockedFetchResponse(resp)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `[POE2-FETCH-BLOCKED] PoE2 build URL '${client.redact(url)}' returned HTTP ${resp.status} (anti-bot / Cloudflare challenge). Open in browser, export PoB2 share code, and pass to 'pob2 load'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (resp.status !== 200) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `[POE2-FETCH-HTTP-ERROR] PoE2 build URL '${client.redact(url)}' returned HTTP ${resp.status}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return resp.body.toString("utf8");
}

interface CachedTreeNodeIds {
  readonly mtimeMs: number;
  readonly nodeIds: ReadonlySet<number>;
}

const treeNodeIdsCache = new Map<string, CachedTreeNodeIds>();

function loadValidNodeIdsFromTreeFile(filePath: string): ReadonlySet<number> | undefined {
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(filePath).mtimeMs;
  } catch {
    return undefined;
  }
  const cached = treeNodeIdsCache.get(filePath);
  if (cached !== undefined && cached.mtimeMs === mtimeMs) {
    return cached.nodeIds.size > 0 ? cached.nodeIds : undefined;
  }
  let luaText: string;
  try {
    luaText = fs.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
  // Use lightweight extractLuaTableBody + forEachLuaIdBlock instead of readTreeLuaNodes
  // to avoid constructing 7,000+ full node objects when only a Set<number> check is needed.
  const nodesBody = extractLuaTableBody(luaText, "nodes", { topLevelReturn: true });
  const ids = new Set<number>();
  if (nodesBody !== null) {
    forEachLuaIdBlock(nodesBody, (id) => {
      ids.add(id);
    });
  }
  if (treeNodeIdsCache.size >= 16) {
    const oldest = treeNodeIdsCache.keys().next().value;
    if (oldest !== undefined) {
      treeNodeIdsCache.delete(oldest);
    }
  }
  treeNodeIdsCache.set(filePath, { mtimeMs, nodeIds: ids });
  return ids.size > 0 ? ids : undefined;
}

function isPoe2BuildPlannerJson(parsed: unknown, fileName: string): boolean {
  if (!isRecord(parsed)) {
    return false;
  }
  const isWeGameLike =
    parsed.format === "wegame" ||
    isRecord(parsed.role) ||
    isRecord(parsed.talent_tree) ||
    Array.isArray(parsed.equipments) ||
    isRecord(parsed.character) ||
    Array.isArray(parsed.items);
  if (isWeGameLike) {
    return false;
  }
  if (fileName.toLowerCase().endsWith(".build")) {
    return true;
  }
  const hasName = typeof parsed.name === "string";
  const hasStringPassives =
    Array.isArray(parsed.passives) &&
    (parsed.passives.length === 0 || parsed.passives.every((entry) => typeof entry === "string"));
  const hasPlannerSections =
    hasStringPassives ||
    Array.isArray(parsed.skills) ||
    isRecord(parsed.skills) ||
    Array.isArray(parsed.inventory_slots) ||
    isRecord(parsed.inventory_slots);
  return hasName && hasPlannerSections;
}

function createBuildPlannerJsonError(sourceLabel: string): AppError {
  return new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `File '${sourceLabel}' is a PoE2 1.0 in-game Build Planner (.build) JSON file whose 'passives' field uses internal game-client string IDs (direct import requires unpacked 1.0 passive ID mappings). Import a web passive tree URL (poe2db.tw or pathofexile.com) or a PoB2 share code instead.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: "Export a PoE2 passive tree URL (poe2db.tw / pathofexile.com) or a Path of Building 2 share code.",
      details: { format: "poe2_build_planner_json" },
    },
  );
}

function hasNonEmptyShareCodeWrapperKey(parsed: Readonly<Record<string, unknown>>): boolean {
  for (const key of INLINE_SHARE_CODE_WRAPPER_KEYS) {
    const val = ownValue(parsed, key);
    if (typeof val === "string" && val.trim().length > 0) {
      return true;
    }
  }
  return false;
}

export function assertNotInlineBuildPlannerJson(raw: string): void {
  const inlineHead = raw.replace(/^\ufeff/, "").trimStart();
  if (!inlineHead.startsWith("{")) {
    return;
  }
  let parsedInline: unknown;
  try {
    parsedInline = JSON.parse(inlineHead);
  } catch {
    return;
  }
  if (isRecord(parsedInline) && hasNonEmptyShareCodeWrapperKey(parsedInline)) {
    return;
  }
  if (isPoe2BuildPlannerJson(parsedInline, "inline")) {
    throw createBuildPlannerJsonError("inline.build");
  }
}

export function resolveLocalFileBuildSource(
  raw: string,
  options: ResolveBuildSourceOptions,
): ResolvedBuildSource {
  const stat = fs.statSync(raw);
  if (stat.isDirectory()) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Build file not found (path is a directory): ${path.basename(raw)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (stat.size > MAX_SHARE_XML_BYTES) {
    throw new AppError(
      "POE2-ZIP-BOMB",
      "SecurityBlock",
      `Build file '${path.basename(raw)}' exceeds ${Math.floor(MAX_SHARE_XML_BYTES / (1024 * 1024))} MiB limit.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const content = fs.readFileSync(raw, "utf8");
  const fileName = path.basename(raw);
  const lowName = fileName.toLowerCase();
  const trimmedHead = content.replace(/^\ufeff/, "").trimStart();
  if (lowName.endsWith(".json") || lowName.endsWith(".build") || trimmedHead.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content.replace(/^\ufeff/, ""));
    } catch (err) {
      throw new AppError("POE2-IMPORT-ERROR", "ImportError", `Invalid JSON bundle '${fileName}'.`, {
        exitCode: EXIT_CODES.INVALID_ARGS,
        cause: err,
      });
    }
    if (isPoe2BuildPlannerJson(parsed, fileName)) {
      throw createBuildPlannerJsonError(fileName);
    }
    const convOpts = buildWeGameConvertOptionsFromEngine({
      engineDir: options.engineDir,
      store: options.store,
      env: options.env,
    });
    const res = convertWeGameBundleToPob2Xml(parsed, convOpts);
    enforceStrictWeGameFidelity("wegame_bundle", res.warnings, res.stats, options.strict);
    validateBuildXml(res.xml, { expectedGame: "poe2", sourceHint: fileName });
    return appendStalePre10Warnings({
      xml: res.xml,
      code: xmlToShareCode(res.xml),
      sourceKind: "wegame_bundle",
      sourceLabel: fileName,
      warnings: res.warnings,
      stats: res.stats,
      summary: {
        className: res.className,
        ascendancyName: res.ascendancyName,
        level: res.level,
        wegameChecklist: res.checklist,
      },
    });
  }
  const decoded = decodeBuildPayloadPure(content, fileName, fileName, { isHttpSource: false });
  return appendStalePre10Warnings({
    xml: decoded.xml,
    code: decoded.code,
    sourceKind: "pob2_xml_file",
    sourceLabel: fileName,
    warnings: [],
    stats: {},
    summary: {},
  });
}

export function resolvePassiveTreeUrlSource(
  raw: string,
  passiveTree: ValidPassiveTreeUrl,
  options: ResolveBuildSourceOptions,
): ResolvedBuildSource {
  let resolvedTreeVersion = passiveTree.treeVersionHint ?? "1_0";
  let dynamicClassSpecs: readonly PassiveTreeClassSpec[] | undefined;
  let validTreeNodeIds: ReadonlySet<number> | undefined;
  if (options.engineDir !== undefined && options.engineDir.trim().length > 0) {
    const treeOpts = { env: options.env };
    let foundTreeFile: string | undefined;
    if (passiveTree.treeVersionHint !== undefined) {
      const found = findTreeLua(options.engineDir, passiveTree.treeVersionHint, treeOpts);
      if (found === null || found.version !== passiveTree.treeVersionHint) {
        const availableNote =
          found !== null
            ? ` (local engine only has TreeData '${found.version}')`
            : " (no matching TreeData found)";
        const reqTuple = parseTreeVersionTuple(passiveTree.treeVersionHint);
        const availVersion = found?.version ?? null;
        const availTuple = availVersion !== null ? parseTreeVersionTuple(availVersion) : null;
        const isOlderThanEngine =
          availVersion !== null &&
          reqTuple !== null &&
          availTuple !== null &&
          (reqTuple[0] < availTuple[0] ||
            (reqTuple[0] === availTuple[0] && reqTuple[1] < availTuple[1]));
        const message =
          isOlderThanEngine && availVersion !== null
            ? `PoE2 passive tree version '${passiveTree.treeVersionHint}' requested by URL is older than the TreeData installed in the local engine${availableNote}. Export a '${availVersion}' passive tree URL or PoB2 share code instead.`
            : `PoE2 passive tree version '${passiveTree.treeVersionHint}' requested by URL is not ready in the local engine${availableNote}. Update the local PoB2 engine or unset POB2_DISABLE_TREE_1_0_OVERLAY.`;
        const hint =
          isOlderThanEngine && availVersion !== null
            ? `Re-export the build on patch '${availVersion}' (or pass a PoB2 share code) rather than an older '${passiveTree.treeVersionHint}' tree URL.`
            : "Run 'pob2 update' to fetch the latest TreeData, or unset POB2_DISABLE_TREE_1_0_OVERLAY if disabled.";
        throw new AppError("POE2-IMPORT-ERROR", "ImportError", message, {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint,
          details: {
            requestedTreeVersion: passiveTree.treeVersionHint,
            availableTreeVersion: found?.version ?? null,
          },
        });
      }
      resolvedTreeVersion = found.version;
      foundTreeFile = found.filePath;
    } else {
      const found = findTreeLua(options.engineDir, undefined, treeOpts);
      resolvedTreeVersion = found?.version ?? "1_0";
      foundTreeFile = found?.filePath;
    }
    const loadedClasses = loadClassSpecsFromTree(options.engineDir, resolvedTreeVersion, treeOpts);
    if (loadedClasses !== null) {
      dynamicClassSpecs = loadedClasses;
    }
    if (isUnversionedPathofexileComUrl(passiveTree) && foundTreeFile !== undefined) {
      validTreeNodeIds = loadValidNodeIdsFromTreeFile(foundTreeFile);
    }
  }
  return appendStalePre10Warnings(
    synthesizePassiveTreeBuild(raw, passiveTree, {
      treeVersion: resolvedTreeVersion,
      dynamicClassSpecs,
      validTreeNodeIds,
    }),
  );
}
