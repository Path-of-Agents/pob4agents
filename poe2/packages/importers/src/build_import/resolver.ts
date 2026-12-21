// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  echoPath,
  err,
  isRecord,
  MAX_SHARE_XML_BYTES,
  ok,
  ownValue,
  type Result,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  extractLuaTableBody,
  forEachLuaIdBlock,
  parseTreeVersionTuple,
  validateBuildXml,
} from "@pob4agents/game-data";
import type { GameDataStore } from "@pob4agents/game-store";
import { findTreeLua, loadClassSpecsFromTree } from "@pob4agents/lua-bridge";
import {
  assertNotOffline,
  checkPublicHttpsUrl,
  createNetHttpClient,
  fetchPublicHttps,
  isBlockedFetchResponse,
  type NetHttpClient,
  type UrlGuardOptions,
} from "@pob4agents/platform";
import {
  classifyImportInput,
  decodeBuildPayloadPure,
  INLINE_SHARE_CODE_WRAPPER_KEYS,
  isPoeNinjaOverviewPageUrl,
  isWeGameShareUrl,
  looksLikeLocalFilePath,
  type ParsedImportSource,
  parsePoeNinjaCharacterUrl,
  parseShareUrl,
  validateImportUrlGate,
} from "./classify.js";
import type { D2CoreEndpointPoster } from "./d2core/client.js";
import { resolveD2CoreBuild } from "./d2core/convert.js";
import { classifyD2CoreUrl, createD2CoreUnsupportedUrlError } from "./d2core/url.js";
import {
  classifyPassiveTreeUrl,
  createPassiveTreeUrlError,
  isUnversionedPathofexileComUrl,
  type PassiveTreeClassSpec,
  synthesizePassiveTreeBuild,
  type ValidPassiveTreeUrl,
} from "./passive_tree_url.js";
import {
  createPoeNinjaOverviewUnsupportedError,
  resolvePoeNinjaCharacterBuild,
} from "./poe_ninja.js";
import { resolveSolvedExileBuild } from "./solved_exile.js";
import {
  classifySolvedExileUrl,
  createSolvedExileUnsupportedUrlError,
} from "./solved_exile_pure.js";
import { convertWeGameBundleToPob2Xml } from "./wegame/convert.js";
import { buildWeGameConvertOptionsFromEngine } from "./wegame/engine_options.js";
import {
  fetchWeGameShare,
  parseWeGameShareUrl,
  type WeGameEndpointPoster,
} from "./wegame/fetch.js";

export interface ResolvedBuildSource {
  readonly xml: string;
  readonly code: string;
  readonly sourceKind: string;
  readonly sourceLabel: string;
  readonly downloadUrl?: string | undefined;
  readonly warnings: readonly string[];
  readonly stats: Readonly<Record<string, number>>;
  readonly summary: Readonly<Record<string, unknown>>;
}

export interface ResolveBuildSourceOptions extends UrlGuardOptions {
  readonly client?: NetHttpClient | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly disableLocalBuilds?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly engineDir?: string | undefined;
  readonly store?: GameDataStore | undefined;
  readonly textFetcher?: ((url: string, timeoutMs: number) => Promise<string>) | undefined;
  readonly wegamePoster?: WeGameEndpointPoster | undefined;
  readonly wegameApiBaseUrl?: string | undefined;
  readonly poeNinjaBaseUrl?: string | undefined;
  readonly solvedExileBaseUrl?: string | undefined;
  readonly d2corePoster?: D2CoreEndpointPoster | undefined;
  readonly d2coreApiBaseUrl?: string | undefined;
  readonly d2coreSoulCoreMetadataToEn?: ReadonlyMap<string, string> | undefined;
}

const DEFAULT_FETCH_HEADERS: Readonly<Record<string, string>> = {
  Accept: "text/plain, application/json, */*;q=0.8",
  "Accept-Encoding": "identity",
};

async function fetchRemoteBuildText(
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

function assertNotInlineBuildPlannerJson(raw: string): void {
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

function resolveLocalFileBuildSource(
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
    validateBuildXml(res.xml, { expectedGame: "poe2", sourceHint: fileName });
    return {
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
      },
    };
  }
  const decoded = decodeBuildPayloadPure(content, fileName, fileName);
  return {
    xml: decoded.xml,
    code: decoded.code,
    sourceKind: "pob2_xml_file",
    sourceLabel: fileName,
    warnings: [],
    stats: {},
    summary: {},
  };
}

function resolvePassiveTreeUrlSource(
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
  return synthesizePassiveTreeBuild(raw, passiveTree, {
    treeVersion: resolvedTreeVersion,
    dynamicClassSpecs,
    validTreeNodeIds,
  });
}

/**
 * Multi-source PoE2 build resolver supporting:
 * - PoB2 share codes (zlib/gzip/raw base64url) & `<PathOfBuilding2>` XML (rejecting `<PathOfBuilding>` PoE1 XML!)
 * - Local XML & sanitized WeGame JSON files
 * - CN WeGame zero-auth 5-endpoint share links
 * - SSRF-guarded remote URLs (`pobb.in`, `poe2db`, `poe.ninja`, `maxroll`, `mobalytics`, `solvedexile`, `pastebin`, `rentry`, `pob2://`)
 */
export async function resolvePoe2BuildSource(
  rawInput: string,
  options: ResolveBuildSourceOptions = {},
): Promise<ResolvedBuildSource> {
  const raw = rawInput.trim();
  if (raw.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Provide a PoE2 share URL, WeGame link, local XML/JSON file, or PoB2 share code.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  validateImportUrlGate(raw);

  // 1. CN WeGame cookie-free 5-endpoint share link
  if (isWeGameShareUrl(raw)) {
    parseWeGameShareUrl(raw);
    const wegameClient =
      options.client ??
      (options.env !== undefined || options.proxy !== undefined || options.offline !== undefined
        ? createNetHttpClient({
            env: options.env,
            proxy: options.proxy,
            offline: options.offline,
          })
        : undefined);
    const bundle = await fetchWeGameShare(raw, {
      timeoutMs: options.timeoutMs,
      client: wegameClient,
      poster: options.wegamePoster,
      apiBaseUrl: options.wegameApiBaseUrl,
      allowLoopbackForTest: options.allowLoopbackForTest,
    });
    const convOpts = buildWeGameConvertOptionsFromEngine({
      engineDir: options.engineDir,
      store: options.store,
      env: options.env,
    });
    const res = convertWeGameBundleToPob2Xml(bundle, convOpts);
    validateBuildXml(res.xml, { expectedGame: "poe2", sourceHint: raw });
    return {
      xml: res.xml,
      code: xmlToShareCode(res.xml),
      sourceKind: "wegame_url",
      sourceLabel: raw,
      downloadUrl: raw,
      warnings: res.warnings,
      stats: res.stats,
      summary: {
        className: res.className,
        ascendancyName: res.ascendancyName,
        level: res.level,
      },
    };
  }

  // 1.5 poe.ninja PoE2 character pages (/builds/.../character/... and /profile/.../character/...)
  const ninjaCharacter = parsePoeNinjaCharacterUrl(raw);
  if (ninjaCharacter !== null) {
    return resolvePoeNinjaCharacterBuild(raw, ninjaCharacter, {
      client: options.client,
      env: options.env,
      proxy: options.proxy,
      offline: options.offline,
      timeoutMs: options.timeoutMs,
      poeNinjaBaseUrl: options.poeNinjaBaseUrl,
      allowLoopbackForTest: options.allowLoopbackForTest,
      resolveHost: options.resolveHost,
    });
  }

  if (isPoeNinjaOverviewPageUrl(raw)) {
    throw createPoeNinjaOverviewUnsupportedError(raw);
  }

  // 1.6 Solved Exile build share pages (/u/<handle>/<slug> and /b/<id>)
  const solvedExile = classifySolvedExileUrl(raw);
  if (solvedExile !== null) {
    if (solvedExile.status === "unsupported") {
      throw createSolvedExileUnsupportedUrlError(raw, solvedExile);
    }
    return resolveSolvedExileBuild(raw, solvedExile, {
      client: options.client,
      env: options.env,
      proxy: options.proxy,
      offline: options.offline,
      timeoutMs: options.timeoutMs,
      textFetcher: options.textFetcher,
      solvedExileBaseUrl: options.solvedExileBaseUrl,
      allowLoopbackForTest: options.allowLoopbackForTest,
      resolveHost: options.resolveHost,
    });
  }

  // 1.65 d2core.com PoE2 planner build share pages (zero-auth CloudBase + local PoB2 Data)
  const d2core = classifyD2CoreUrl(raw);
  if (d2core !== null) {
    if (d2core.status === "unsupported") throw createD2CoreUnsupportedUrlError(raw, d2core);
    return resolveD2CoreBuild(raw, d2core, {
      ...options,
      poster: options.d2corePoster,
      soulCoreMetadataToEn: options.d2coreSoulCoreMetadataToEn,
    });
  }

  // 1.7 Official GGG / PoE2DB passive skill tree URLs (100% offline binary decode, zero HTTP)
  const passiveTree = classifyPassiveTreeUrl(raw);
  if (passiveTree !== null) {
    if (passiveTree.status !== "valid") {
      throw createPassiveTreeUrlError(raw, passiveTree);
    }
    return resolvePassiveTreeUrlSource(raw, passiveTree, options);
  }

  // 2. Supported remote share sites & generic public HTTPS URLs (anti-SSRF guarded)
  const parsedShare = parseShareUrl(raw);
  if (parsedShare !== null) {
    const body = await fetchRemoteBuildText(parsedShare.downloadUrl, options);
    const decoded = decodeBuildPayloadPure(body, parsedShare.kind, raw);
    return {
      xml: decoded.xml,
      code: decoded.code,
      sourceKind: `${parsedShare.kind}_url`,
      sourceLabel: raw,
      downloadUrl: parsedShare.downloadUrl,
      warnings: [],
      stats: {},
      summary: {},
    };
  }

  if (!raw.startsWith("<") && !raw.includes("\n") && /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) {
    const body = await fetchRemoteBuildText(raw, options);
    const decoded = decodeBuildPayloadPure(body, "https_share", raw);
    return {
      xml: decoded.xml,
      code: decoded.code,
      sourceKind: "https_share_url",
      sourceLabel: raw,
      downloadUrl: raw,
      warnings: [],
      stats: {},
      summary: {},
    };
  }

  // 3. Local file (XML or sanitized WeGame JSON bundle)
  if (
    options.disableLocalBuilds !== true &&
    !raw.startsWith("<") &&
    raw.length < 260 &&
    !raw.includes("\n") &&
    fs.existsSync(raw)
  ) {
    return resolveLocalFileBuildSource(raw, options);
  }

  // 4. Inline XML or PoB2 share code
  if (raw.startsWith("<")) {
    const decoded = decodeBuildPayloadPure(raw, "inline_xml");
    return {
      xml: decoded.xml,
      code: decoded.code,
      sourceKind: "pob2_xml",
      sourceLabel: "inline_xml",
      warnings: [],
      stats: {},
      summary: {},
    };
  }

  if (looksLikeLocalFilePath(raw)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      options.disableLocalBuilds === true
        ? "Local filesystem build paths are disabled."
        : `Build file not found: ${echoPath(raw)}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }

  assertNotInlineBuildPlannerJson(raw);
  const decoded = decodeBuildPayloadPure(raw, "inline_code");
  return {
    xml: decoded.xml,
    code: decoded.code,
    sourceKind: "pob2_code",
    sourceLabel: "inline_code",
    warnings: [],
    stats: {},
    summary: {},
  };
}

export interface ImportedBuildPayload {
  readonly source: ParsedImportSource;
  readonly xml: string;
  readonly code?: string | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface BuildImporter {
  importBuild(rawInput: string): Promise<Result<ImportedBuildPayload>>;
}

export function createBuildImporter(options: ResolveBuildSourceOptions = {}): BuildImporter {
  return {
    async importBuild(rawInput: string): Promise<Result<ImportedBuildPayload>> {
      const source = classifyImportInput(rawInput);
      try {
        const resolved = await resolvePoe2BuildSource(rawInput, options);
        return ok({
          source,
          xml: resolved.xml,
          code: resolved.code,
          warnings: resolved.warnings,
        });
      } catch (error) {
        if (error instanceof AppError) {
          return err(error);
        }
        return err(
          new AppError(
            "POE2-IMPORT-ERROR",
            "ImportError",
            error instanceof Error ? error.message : String(error),
            { exitCode: EXIT_CODES.INVALID_ARGS, cause: error },
          ),
        );
      }
    },
  };
}
