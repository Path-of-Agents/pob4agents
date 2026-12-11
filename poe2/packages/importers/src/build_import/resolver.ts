// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  echoPath,
  err,
  MAX_SHARE_XML_BYTES,
  ok,
  type Result,
  validateBuildXml,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  discoverLatestTreeVersion,
  findTreeLua,
  loadClassSpecsFromTree,
} from "@pob4agents/lua-bridge";
import type { GameDataStore } from "../game_data/store.js";
import { assertNotOffline, createNetHttpClient, type NetHttpClient } from "../http/net_http.js";
import {
  classifyImportInput,
  decodeBuildPayloadPure,
  isPoeNinjaOverviewPageUrl,
  isWeGameShareUrl,
  looksLikeLocalFilePath,
  type ParsedImportSource,
  parsePoeNinjaCharacterUrl,
  parseShareUrl,
  validateImportUrlGate,
} from "./classify.js";
import {
  classifyPassiveTreeUrl,
  createPassiveTreeUrlError,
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
import {
  checkPublicHttpsUrl,
  fetchPublicHttps,
  isBlockedFetchResponse,
  type UrlGuardOptions,
} from "./url_guard.js";
import { convertWeGameBundleToPob2Xml } from "./wegame/convert.js";
import {
  buildWeGameConvertOptionsFromEngine,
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
  if (fileName.toLowerCase().endsWith(".json") || content.trimStart().startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (err) {
      throw new AppError("POE2-IMPORT-ERROR", "ImportError", `Invalid JSON bundle '${fileName}'.`, {
        exitCode: EXIT_CODES.INVALID_ARGS,
        cause: err,
      });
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
  if (options.engineDir !== undefined && options.engineDir.trim().length > 0) {
    const treeOpts = { env: options.env };
    const discovered =
      passiveTree.treeVersionHint !== undefined
        ? findTreeLua(options.engineDir, passiveTree.treeVersionHint, treeOpts)?.version
        : undefined;
    resolvedTreeVersion =
      discovered ?? discoverLatestTreeVersion(options.engineDir, "1_0", treeOpts);
    const loadedClasses = loadClassSpecsFromTree(options.engineDir, resolvedTreeVersion, treeOpts);
    if (loadedClasses !== null) {
      dynamicClassSpecs = loadedClasses;
    }
  }
  return synthesizePassiveTreeBuild(raw, passiveTree, {
    treeVersion: resolvedTreeVersion,
    dynamicClassSpecs,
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
