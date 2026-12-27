// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import {
  AppError,
  EXIT_CODES,
  echoPath,
  err,
  ok,
  type Result,
  xmlToShareCode,
} from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import type { GameDataStore } from "@pob4agents/game-store";
import {
  createNetHttpClient,
  type NetHttpClient,
  type UrlGuardOptions,
} from "@pob4agents/platform";
import {
  classifyImportInput,
  decodeBuildPayloadPure,
  isMaxrollPlannerUrl,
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
import { classifyPassiveTreeUrl, createPassiveTreeUrlError } from "./passive_tree_url.js";
import {
  createPoeNinjaOverviewUnsupportedError,
  resolvePoeNinjaCharacterBuild,
} from "./poe_ninja.js";
import { sanitizePoe2DbImportedXml } from "./poe2db_sanitize.js";
import {
  appendStalePre10Warnings,
  assertNotInlineBuildPlannerJson,
  createMaxrollPlannerUnsupportedError,
  enforceStrictWeGameFidelity,
  fetchRemoteBuildText,
  resolveLocalFileBuildSource,
  resolvePassiveTreeUrlSource,
} from "./resolver_helpers.js";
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
  readonly strict?: boolean | undefined;
  readonly disableLocalBuilds?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly engineDir?: string | undefined;
  readonly sourceHint?: string | undefined;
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

async function resolveWeGameShareSource(
  raw: string,
  options: ResolveBuildSourceOptions,
): Promise<ResolvedBuildSource> {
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
  enforceStrictWeGameFidelity("wegame_url", res.warnings, res.stats, options.strict);
  validateBuildXml(res.xml, { expectedGame: "poe2", sourceHint: raw });
  return appendStalePre10Warnings({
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
      wegameChecklist: res.checklist,
    },
  });
}

async function resolveShareSiteBuildSource(
  raw: string,
  parsedShare: NonNullable<ReturnType<typeof parseShareUrl>>,
  options: ResolveBuildSourceOptions,
): Promise<ResolvedBuildSource> {
  const body = await fetchRemoteBuildText(parsedShare.downloadUrl, options);
  const decoded = decodeBuildPayloadPure(body, parsedShare.kind, raw, { isHttpSource: true });
  let finalXml = decoded.xml;
  let finalCode = decoded.code;
  const warnings: string[] = [];
  if (parsedShare.kind === "poe2db") {
    const sanitized = sanitizePoe2DbImportedXml(decoded.xml);
    if (sanitized.changed) {
      finalXml = sanitized.xml;
      finalCode = xmlToShareCode(sanitized.xml);
    }
    warnings.push(...sanitized.warnings);
  }
  return appendStalePre10Warnings({
    xml: finalXml,
    code: finalCode,
    sourceKind: `${parsedShare.kind}_url`,
    sourceLabel: raw,
    downloadUrl: parsedShare.downloadUrl,
    warnings,
    stats: {},
    summary: {},
  });
}

/**
 * Multi-source PoE2 build resolver supporting:
 * - PoB2 share codes (zlib/gzip/raw base64url) & `<PathOfBuilding2>` XML (rejecting `<PathOfBuilding>` PoE1 XML!)
 * - Local XML & sanitized WeGame JSON files
 * - CN WeGame zero-auth 5-endpoint share links
 * - SSRF-guarded remote URLs (`pobb.in`, `pob.codes`, `poe2db`, `poe.ninja`, `maxroll`, `mobalytics`, `solvedexile`, `pastebin`, `rentry`, `pob2://`)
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
    return resolveWeGameShareSource(raw, options);
  }

  // 1.4 Maxroll interactive PoE2 planner URLs (not raw PoB export endpoints; guide user to Export PoB / .build)
  if (isMaxrollPlannerUrl(raw)) {
    throw createMaxrollPlannerUnsupportedError(raw);
  }

  // 1.5 poe.ninja PoE2 character pages (/builds/.../character/... and /profile/.../character/...)
  const ninjaCharacter = parsePoeNinjaCharacterUrl(raw);
  if (ninjaCharacter !== null) {
    return appendStalePre10Warnings(
      await resolvePoeNinjaCharacterBuild(raw, ninjaCharacter, {
        client: options.client,
        env: options.env,
        proxy: options.proxy,
        offline: options.offline,
        timeoutMs: options.timeoutMs,
        poeNinjaBaseUrl: options.poeNinjaBaseUrl,
        allowLoopbackForTest: options.allowLoopbackForTest,
        resolveHost: options.resolveHost,
      }),
    );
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
    return appendStalePre10Warnings(
      await resolveSolvedExileBuild(raw, solvedExile, {
        client: options.client,
        env: options.env,
        proxy: options.proxy,
        offline: options.offline,
        timeoutMs: options.timeoutMs,
        textFetcher: options.textFetcher,
        solvedExileBaseUrl: options.solvedExileBaseUrl,
        allowLoopbackForTest: options.allowLoopbackForTest,
        resolveHost: options.resolveHost,
      }),
    );
  }

  // 1.65 d2core.com PoE2 planner build share pages (zero-auth CloudBase + local PoB2 Data)
  const d2core = classifyD2CoreUrl(raw);
  if (d2core !== null) {
    if (d2core.status === "unsupported") throw createD2CoreUnsupportedUrlError(raw, d2core);
    return appendStalePre10Warnings(
      await resolveD2CoreBuild(raw, d2core, {
        ...options,
        poster: options.d2corePoster,
        soulCoreMetadataToEn: options.d2coreSoulCoreMetadataToEn,
      }),
    );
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
    return resolveShareSiteBuildSource(raw, parsedShare, options);
  }

  if (!raw.startsWith("<") && !raw.includes("\n") && /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) {
    const body = await fetchRemoteBuildText(raw, options);
    const decoded = decodeBuildPayloadPure(body, "https_share", raw, { isHttpSource: true });
    return appendStalePre10Warnings({
      xml: decoded.xml,
      code: decoded.code,
      sourceKind: "https_share_url",
      sourceLabel: raw,
      downloadUrl: raw,
      warnings: [],
      stats: {},
      summary: {},
    });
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
    const xmlHint = options.sourceHint?.trim();
    const decoded = decodeBuildPayloadPure(raw, xmlHint || "inline_xml", xmlHint, {
      isHttpSource: false,
    });
    return appendStalePre10Warnings({
      xml: decoded.xml,
      code: decoded.code,
      sourceKind: "pob2_xml",
      sourceLabel: "inline_xml",
      warnings: [],
      stats: {},
      summary: {},
    });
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
  const codeHint = options.sourceHint?.trim();
  const decoded = decodeBuildPayloadPure(raw, codeHint || "inline_code", codeHint, {
    isHttpSource: false,
  });
  return appendStalePre10Warnings({
    xml: decoded.xml,
    code: decoded.code,
    sourceKind: "pob2_code",
    sourceLabel: "inline_code",
    warnings: [],
    stats: {},
    summary: {},
  });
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
