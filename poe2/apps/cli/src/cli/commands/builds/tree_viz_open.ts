// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  encodePoe2DbTreeUrl,
  inspectBuildXmlWeaponSets,
  type Poe2DbLocale,
  type Poe2DbTreeUrlResult,
  type Poe2DbVisualFeature,
  type TreeAttrOverrideKind,
  type TreeScene,
} from "@pob4agents/analyzer";
import { type Poe2DbPageLang, shareBuildToPoe2Db } from "@pob4agents/build-import";
import {
  AppError,
  EXIT_CODES,
  echoPath,
  hasForbiddenSubmissionControlChars,
  isTruthyEnv,
  readStringOr,
  shareCodeToXml,
} from "@pob4agents/core";
import { callDaemon, hasRunningDaemon } from "../../../daemon/index.js";
import type {
  BrowserOpener,
  BrowserOpenRequest,
  BrowserOpenResult,
  CliCommandContext,
} from "../../types.js";

const ATTR_OVERRIDE_CODE: Readonly<Record<TreeAttrOverrideKind, number>> = {
  str: 1,
  dex: 2,
  int: 3,
} as const;

export const ALLOWED_HTML_EXTENSIONS: ReadonlySet<string> = new Set([".html", ".htm"]);
export const ALLOWED_SVG_EXTENSIONS: ReadonlySet<string> = new Set([".svg"]);
export const ALLOWED_BROWSER_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".html",
  ".htm",
  ".svg",
]);

function isUncOrRemoteFilePath(raw: string): boolean {
  return raw.startsWith("\\\\") || raw.startsWith("//") || /^file:\/\//i.test(raw);
}

/**
 * Validate a local HTML/SVG file path for writing or browser launch:
 * - non-empty and free of forbidden control characters
 * - not a UNC path (`\\host\share`, `//host/share`, `file://...`, or non-empty file URL hostname)
 * - extension matches `allowedExtensions` (case-insensitive)
 */
export function validateSafeVizFilePath(
  rawTarget: string,
  allowedExtensions: ReadonlySet<string>,
  options: {
    readonly cwd?: string | undefined;
    readonly label?: string | undefined;
  } = {},
): string {
  const label = options.label ?? "File path";
  const trimmed = rawTarget.trim();
  if (trimmed.length === 0 || hasForbiddenSubmissionControlChars(trimmed, false)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `${label} must be a non-empty single-line path without control characters.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (isUncOrRemoteFilePath(trimmed)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Refusing to use UNC or remote file path '${echoPath(trimmed)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const absPath =
    options.cwd !== undefined ? path.resolve(options.cwd, trimmed) : path.resolve(trimmed);
  const fileUrl = pathToFileURL(absPath);
  if (fileUrl.hostname.length > 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Refusing to use UNC or remote file path '${echoPath(trimmed)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const ext = path.extname(absPath).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    const allowedList = [...allowedExtensions].join(", ");
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `${label} '${echoPath(trimmed)}' has disallowed extension '${ext || "(none)"}' (expected: ${allowedList}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return absPath;
}

function assertRegularNonSymlinkFile(absPath: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(absPath);
  } catch {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Refusing to open missing or unreadable file '${echoPath(absPath)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Refusing to open non-regular or symlinked file '${echoPath(absPath)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
}

/**
 * Build an argv-only OS browser launcher command with zero shell interpolation.
 * - `win32`: `rundll32.exe url.dll,FileProtocolHandler <targetUrl>` (never `cmd /c start`)
 * - `darwin`: `open <target>`
 * - `linux` / POSIX: `xdg-open <target>`
 */
export function buildBrowserOpenCommand(
  target: string,
  kind: "file" | "url",
  platform: NodeJS.Platform,
  allowedExtensions: ReadonlySet<string> = ALLOWED_BROWSER_FILE_EXTENSIONS,
): { readonly command: string; readonly args: readonly string[] } {
  const trimmed = target.trim();
  if (trimmed.length === 0 || hasForbiddenSubmissionControlChars(trimmed, false)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Browser open target must be a non-empty single-line path or HTTPS URL without control characters.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  let launchArg: string;
  if (kind === "url") {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Browser open URL is not a valid URL.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (parsed.protocol !== "https:") {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Refusing to open non-HTTPS URL protocol '${parsed.protocol}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    launchArg = parsed.href;
  } else {
    const absPath = validateSafeVizFilePath(trimmed, allowedExtensions, {
      label: "Browser open file target",
    });
    launchArg = platform === "win32" ? pathToFileURL(absPath).href : absPath;
  }

  if (platform === "win32") {
    return {
      command: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", launchArg],
    };
  }
  if (platform === "darwin") {
    return {
      command: "open",
      args: [launchArg],
    };
  }
  return {
    command: "xdg-open",
    args: [launchArg],
  };
}

/**
 * Open a local HTML/SVG file or HTTPS URL in the OS browser via argv-only `spawn(..., { shell: false })`,
 * or delegate to an injected `browserOpener` seam in tests.
 */
export function openTargetInBrowser(
  target: string,
  kind: "file" | "url",
  options: {
    readonly platform?: NodeJS.Platform | undefined;
    readonly browserOpener?: BrowserOpener | undefined;
    readonly allowedExtensions?: ReadonlySet<string> | undefined;
  } = {},
): BrowserOpenResult {
  const platform = options.platform ?? process.platform;
  const allowedExts = options.allowedExtensions ?? ALLOWED_BROWSER_FILE_EXTENSIONS;
  const spec = buildBrowserOpenCommand(target, kind, platform, allowedExts);
  const resolvedTarget =
    kind === "file"
      ? validateSafeVizFilePath(target, allowedExts, { label: "Browser open file target" })
      : target.trim();
  if (kind === "file") {
    assertRegularNonSymlinkFile(resolvedTarget);
  }
  const request: BrowserOpenRequest = {
    target: resolvedTarget,
    kind,
    platform,
    command: spec.command,
    args: spec.args,
  };
  if (options.browserOpener !== undefined) {
    return options.browserOpener(request);
  }
  try {
    const child = spawn(spec.command, [...spec.args], {
      detached: true,
      stdio: "ignore",
      shell: false,
      windowsHide: true,
    });
    child.on("error", () => {
      // Detached launcher errors (e.g. missing xdg-open on headless Linux) must never crash the CLI.
    });
    child.unref();
    return {
      opened: true,
      command: spec.command,
      args: spec.args,
    };
  } catch (err) {
    return {
      opened: false,
      command: spec.command,
      args: spec.args,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function mapDisplayLangToPoe2DbLocale(lang: string): {
  readonly locale: Poe2DbLocale;
  readonly pageLang: Poe2DbPageLang;
} {
  const low = lang.trim().toLowerCase();
  if (low === "zh-tw" || low === "tw") {
    return { locale: "tw", pageLang: "zh-TW" };
  }
  if (low === "en" || low === "us" || low === "en-us") {
    return { locale: "us", pageLang: "en" };
  }
  return { locale: "cn", pageLang: "zh-CN" };
}

export interface TreeViewPoe2DbOutput {
  readonly mode: "online_full_build" | "offline_tree_url";
  readonly url: string;
  readonly locale: Poe2DbLocale;
  readonly version?: 6 | 7 | undefined;
  readonly nodeCount: number;
  readonly weaponSetCounts: Readonly<{
    readonly ws1: number;
    readonly ws2: number;
    readonly ws3: number;
  }>;
  readonly overrideCount: number;
  readonly omittedVisualFeatures: readonly Poe2DbVisualFeature[];
  readonly recommendLocalHtml: boolean;
  readonly degradationNotes: readonly string[];
  readonly fallbackReason?: string | undefined;
  readonly adviseHtmlCommand?: string | undefined;
}

function buildOfflineAttrOverridesMap(scene: TreeScene): ReadonlyMap<number, number> | undefined {
  if (scene.attrOverrides.size === 0) {
    return undefined;
  }
  const out = new Map<number, number>();
  for (const [nodeId, kind] of scene.attrOverrides.entries()) {
    out.set(nodeId, ATTR_OVERRIDE_CODE[kind]);
  }
  return out;
}

function encodeOfflineSceneUrl(scene: TreeScene, locale: Poe2DbLocale): Poe2DbTreeUrlResult {
  const effectiveNodes =
    scene.allocated.length > 0
      ? scene.allocated
      : scene.diff !== undefined
        ? [...scene.diff.kept, ...scene.diff.added]
        : scene.focusNodeIds;
  const attrMap = buildOfflineAttrOverridesMap(scene);
  return encodePoe2DbTreeUrl({
    classId: scene.classId ?? 0,
    ...(scene.ascendClassId !== undefined ? { ascendClassId: scene.ascendClassId } : {}),
    ...(scene.secondaryAscendClassId !== undefined
      ? { secondaryAscendClassId: scene.secondaryAscendClassId }
      : {}),
    nodes: effectiveNodes,
    weaponSets: scene.weaponSets,
    ...(attrMap !== undefined ? { attrOverrides: attrMap } : {}),
    ...(scene.variantOverrides.size > 0 ? { variantOverrides: scene.variantOverrides } : {}),
    locale,
    scene,
  });
}

/**
 * Resolve Tier 3 PoE2DB link for `pob2 tree view --poe2db`:
 * - Reuses `shareBuildToPoe2Db` for online non-WS3 full builds when a live build is loaded and no
 *   offline node override replaces it.
 * - Otherwise encodes an offline v6/v7 `poe2db.tw/<locale>/passive-skill-tree/<payload>` URL.
 * - Always consumes `recommendLocalHtml` & `omittedVisualFeatures` to advise `--html --open`.
 */
export async function resolvePoe2DbLinkForScene(
  ctx: CliCommandContext,
  scene: TreeScene,
  options: {
    readonly targetSlot: string;
    readonly allowOnlineFullBuild: boolean;
    readonly lang: string;
  },
): Promise<TreeViewPoe2DbOutput> {
  const { locale, pageLang } = mapDisplayLangToPoe2DbLocale(options.lang);
  const offlineEncoded = encodeOfflineSceneUrl(scene, locale);
  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const hasSceneWs3 = scene.weaponSets.ws3.length > 0;
  const adviseHtmlCommand = offlineEncoded.recommendLocalHtml
    ? "pob2 tree view --html --open"
    : undefined;

  let fallbackReason: string | undefined;
  if (options.allowOnlineFullBuild && !isOffline && !hasSceneWs3) {
    const daemonUp = await hasRunningDaemon({
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      platform: ctx.options.platform,
    }).catch(() => false);
    if (daemonUp) {
      try {
        const expRes = await callDaemon(
          "export",
          { target: options.targetSlot, include_xml: false, format: "code" },
          { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
        );
        const code = readStringOr(expRes, "code").trim();
        if (code.length > 0) {
          let hasXmlWs3 = false;
          try {
            const xml = shareCodeToXml(code);
            hasXmlWs3 = inspectBuildXmlWeaponSets(xml).hasWeaponSet3;
          } catch {
            hasXmlWs3 = false;
          }
          if (!hasXmlWs3) {
            const shared = await shareBuildToPoe2Db(code, {
              lang: pageLang,
              env: ctx.env,
              offline: false,
              transport: ctx.options.httpTransport,
            });
            return {
              mode: "online_full_build",
              url: shared.url,
              locale,
              nodeCount: offlineEncoded.nodeCount,
              weaponSetCounts: offlineEncoded.weaponSetCounts,
              overrideCount: offlineEncoded.overrideCount,
              omittedVisualFeatures: offlineEncoded.omittedVisualFeatures,
              recommendLocalHtml: offlineEncoded.recommendLocalHtml,
              degradationNotes: offlineEncoded.degradationNotes,
              ...(adviseHtmlCommand !== undefined ? { adviseHtmlCommand } : {}),
            };
          }
          fallbackReason = "build_contains_ws3";
        }
      } catch (err) {
        fallbackReason = err instanceof Error ? err.message : "online_share_unavailable";
      }
    }
  } else if (hasSceneWs3) {
    fallbackReason = "scene_contains_ws3";
  } else if (isOffline) {
    fallbackReason = "offline_mode";
  }

  return {
    mode: "offline_tree_url",
    url: offlineEncoded.url,
    locale: offlineEncoded.locale,
    version: offlineEncoded.version,
    nodeCount: offlineEncoded.nodeCount,
    weaponSetCounts: offlineEncoded.weaponSetCounts,
    overrideCount: offlineEncoded.overrideCount,
    omittedVisualFeatures: offlineEncoded.omittedVisualFeatures,
    recommendLocalHtml: offlineEncoded.recommendLocalHtml,
    degradationNotes: offlineEncoded.degradationNotes,
    ...(fallbackReason !== undefined ? { fallbackReason } : {}),
    ...(adviseHtmlCommand !== undefined ? { adviseHtmlCommand } : {}),
  };
}
