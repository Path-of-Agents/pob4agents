// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { getAsset, isSea } from "node:sea";
import {
  AppError,
  buildChangelogPayload,
  type ChangelogLang,
  type ChangelogPayload,
  compareSemver,
  EXIT_CODES,
  echoArg,
  isTruthyEnv,
  normalizeChangelogLang,
  parseChangelogLang,
  parseSemverTuple,
  RELEASES_URL,
  readOptionalString,
} from "@pob4agents/core";
import {
  isRunningAsSea,
  locatePoe2Assets,
  resolveEngineRoot,
  resolveRealExecPath,
} from "@pob4agents/lua-bridge";
import { resolveRuntimeDir } from "@pob4agents/platform";
import { loadUpdateStateForEngine, POB2_GITCODE_RELEASES_URL } from "@pob4agents/updater";
import { resolveEffectiveAssetsDir, resolvePackagedSsotRoot } from "../assets/ssot_assets.js";
import { getActiveLang } from "../locale/locale_cfg.js";

export const CHANGELOG_SEEN_FILENAME = "changelog_seen.txt";
export const CHANGELOG_ASSET_FILENAME = "CHANGELOG.md";

const WATERMARK_EXCLUDED_COMMANDS: ReadonlySet<string> = new Set([
  "--help",
  "-h",
  "help",
  "--version",
  "-V",
  "-v",
  "version",
  "changelog",
  "bootstrap",
  "update",
  "setup",
  "_lua-host",
  "_daemon",
  "serve",
  "stop",
  "export",
  "import",
  "save",
]);

export interface ChangelogEnvOptions {
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly runtimeDir?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly assetsDir?: string | undefined;
  readonly source?: "github" | "gitcode" | undefined;
}

export interface StartupChangelogOptions extends ChangelogEnvOptions {
  readonly currentVersion: string;
  readonly lang?: ChangelogLang | undefined;
}

export interface ParsedChangelogArgs {
  readonly since?: string | undefined;
  readonly lang?: ChangelogLang | undefined;
  readonly source?: "github" | "gitcode" | undefined;
  readonly limit?: number | undefined;
  readonly announcedOnly: boolean;
  readonly markSeen: boolean;
  readonly json: boolean;
}

function resolveChangelogReleasesUrl(options: {
  readonly source?: "github" | "gitcode" | undefined;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly runtimeDir?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): string {
  if (options.source !== undefined) {
    return options.source === "gitcode" ? POB2_GITCODE_RELEASES_URL : RELEASES_URL;
  }
  const envSource = (options.env.POB2_SOURCE ?? "").trim().toLowerCase();
  if (envSource === "gitcode") {
    return POB2_GITCODE_RELEASES_URL;
  }
  if (envSource === "github") {
    return RELEASES_URL;
  }
  const explicitEngineDir = options.engineDir?.trim() ?? "";
  const activeEngineDir =
    explicitEngineDir.length > 0
      ? path.resolve(explicitEngineDir)
      : resolveEngineRoot(options.runtimeDir, { env: options.env, platform: options.platform });
  const saved = loadUpdateStateForEngine(activeEngineDir, options.runtimeDir, {
    env: options.env,
    platform: options.platform,
  });
  const persistedSource = readOptionalString(saved, "source")?.trim().toLowerCase();
  return persistedSource === "gitcode" ? POB2_GITCODE_RELEASES_URL : RELEASES_URL;
}

export function resolveSeenFilePath(runtimeDir: string): string {
  return path.join(runtimeDir, CHANGELOG_SEEN_FILENAME);
}

export function isChangelogNoticeDisabled(env: Readonly<NodeJS.ProcessEnv> = process.env): boolean {
  return isTruthyEnv(env.POB2_NO_CHANGELOG_NOTICE);
}

/** `POB2_LANG`, else the language `pob2 lang` saved, as the oracle's `current_lang()`. */
export function resolveDefaultChangelogLang(
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  runtimeDir?: string,
): ChangelogLang {
  return normalizeChangelogLang(getActiveLang(runtimeDir, env).lang);
}

export function readSeenVersion(runtimeDir: string): string | null {
  try {
    const raw = fs.readFileSync(resolveSeenFilePath(runtimeDir), "utf8").trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export function writeSeenVersion(runtimeDir: string, version: string): boolean {
  try {
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(resolveSeenFilePath(runtimeDir), `${version.trim()}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

function readFileIfPresent(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function readSeaChangelogIfPresent(): string | null {
  try {
    if (isSea()) {
      return getAsset(CHANGELOG_ASSET_FILENAME, "utf8");
    }
  } catch {
    // Asset not embedded or not running inside SEA.
  }
  if (isRunningAsSea()) {
    const packagedSsot = resolvePackagedSsotRoot();
    if (packagedSsot !== undefined) {
      const ssotChangelog = readFileIfPresent(
        path.join(packagedSsot, "data", CHANGELOG_ASSET_FILENAME),
      );
      if (ssotChangelog !== null) {
        return ssotChangelog;
      }
    }
    return readFileIfPresent(
      path.join(path.dirname(resolveRealExecPath()), "assets", CHANGELOG_ASSET_FILENAME),
    );
  }
  return null;
}

function readBundledChangelogMarkdownIfPresent(options: ChangelogEnvOptions = {}): string | null {
  const env = options.env ?? process.env;
  const hasExplicitAssets =
    (options.assetsDir !== undefined && options.assetsDir.trim().length > 0) ||
    (env.POB2_ASSETS_DIR !== undefined && env.POB2_ASSETS_DIR.trim().length > 0);
  if (!hasExplicitAssets) {
    const seaMarkdown = readSeaChangelogIfPresent();
    if (seaMarkdown !== null) {
      return seaMarkdown;
    }
  }
  try {
    const assets = locatePoe2Assets({
      assetsDir: resolveEffectiveAssetsDir({ assetsDir: options.assetsDir, env }),
      env,
    });
    return readFileIfPresent(path.join(assets.dataDir, CHANGELOG_ASSET_FILENAME));
  } catch {
    const explicitAssetsDir = options.assetsDir?.trim() || env.POB2_ASSETS_DIR?.trim();
    if (explicitAssetsDir !== undefined && explicitAssetsDir.length > 0) {
      const fallback = readFileIfPresent(
        path.join(path.resolve(explicitAssetsDir), "data", CHANGELOG_ASSET_FILENAME),
      );
      if (fallback !== null) {
        return fallback;
      }
    }
    return null;
  }
}

export function loadBundledChangelogMarkdown(options: ChangelogEnvOptions = {}): string {
  return readBundledChangelogMarkdownIfPresent(options) ?? "";
}

function requireOptionValue(flag: string, value: string | undefined): string {
  if (value === undefined || value.trim().length === 0) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `Option '${flag}' requires a value.`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  return value;
}

export function parseChangelogArgs(args: readonly string[]): ParsedChangelogArgs {
  let since: string | undefined;
  let lang: ChangelogLang | undefined;
  let source: "github" | "gitcode" | undefined;
  let limit: number | undefined;
  let announcedOnly = false;
  let markSeen = false;
  let json = false;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) {
      continue;
    }
    if (token === "--json") {
      json = true;
      continue;
    }
    if (token === "--announced-only") {
      announcedOnly = true;
      continue;
    }
    if (token === "--mark-seen") {
      markSeen = true;
      continue;
    }
    if (token === "--since" || token.startsWith("--since=")) {
      const val =
        token === "--since"
          ? requireOptionValue("--since", args[++i])
          : token.slice("--since=".length);
      since = requireOptionValue("--since", val);
      continue;
    }
    if (token === "--lang" || token.startsWith("--lang=")) {
      const rawLang =
        token === "--lang"
          ? requireOptionValue("--lang", args[++i])
          : token.slice("--lang=".length);
      const parsed = parseChangelogLang(requireOptionValue("--lang", rawLang));
      if (parsed === null) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Unsupported --lang '${echoArg(rawLang)}'. Expected one of: zh-CN, zh-TW, en.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      lang = parsed;
      continue;
    }
    if (token === "--source" || token.startsWith("--source=")) {
      const rawSource =
        token === "--source"
          ? requireOptionValue("--source", args[++i])
          : token.slice("--source=".length);
      const cleaned = requireOptionValue("--source", rawSource).trim().toLowerCase();
      if (cleaned !== "github" && cleaned !== "gitcode") {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Unsupported --source '${echoArg(rawSource)}'. Expected one of: github, gitcode.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      source = cleaned;
      continue;
    }
    if (token === "--limit" || token.startsWith("--limit=")) {
      const rawLimit =
        token === "--limit"
          ? requireOptionValue("--limit", args[++i])
          : token.slice("--limit=".length);
      const trimmed = requireOptionValue("--limit", rawLimit).trim();
      if (!/^\d+$/.test(trimmed)) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Invalid --limit '${echoArg(rawLimit)}'. Expected a positive integer.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      limit = Number.parseInt(trimmed, 10);
      continue;
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unknown changelog option: ${echoArg(token)}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Supported flags: --since <ver>, --lang <zh-CN|zh-TW|en>, --source <github|gitcode>, --limit <n>, --announced-only, --mark-seen, --json",
      },
    );
  }

  return { since, lang, source, limit, announcedOnly, markSeen, json };
}

export function executeChangelogCommand(
  args: readonly string[],
  currentVersion: string,
  options: ChangelogEnvOptions = {},
): { readonly payload: ChangelogPayload; readonly json: boolean } {
  const env = options.env ?? process.env;
  const parsed = parseChangelogArgs(args);
  const markdown = loadBundledChangelogMarkdown(options);
  const releasesUrl = resolveChangelogReleasesUrl({
    source: parsed.source ?? options.source,
    env,
    runtimeDir: options.runtimeDir,
    engineDir: options.engineDir,
    platform: options.platform,
  });
  const payload = buildChangelogPayload({
    installed: currentVersion,
    markdown,
    since: parsed.since,
    lang: parsed.lang ?? resolveDefaultChangelogLang(env, options.runtimeDir),
    limit: parsed.limit,
    announcedOnly: parsed.announcedOnly,
    releasesUrl,
  });

  if (parsed.markSeen) {
    const runtimeDir = options.runtimeDir ?? resolveRuntimeDir(undefined, { env });
    writeSeenVersion(runtimeDir, currentVersion);
  }

  return { payload, json: parsed.json };
}

const GLOBAL_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--fields",
  "--section",
  "--out",
  "-o",
  "--red-text-ack",
  "--max-output-bytes",
]);

function hasMachineOrQuietFlag(argv: readonly string[]): boolean {
  let seenCommand = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) {
      continue;
    }
    if (token === "--") {
      break;
    }
    const low = token.toLowerCase();
    if (
      low === "--json" ||
      low === "--quiet" ||
      (!seenCommand && low === "-q") ||
      low === "-o" ||
      low === "--out" ||
      low.startsWith("--out=") ||
      low === "--compact" ||
      low === "--format=json"
    ) {
      return true;
    }
    if (low === "--format" && argv[i + 1]?.toLowerCase() === "json") {
      return true;
    }
    if (!seenCommand && GLOBAL_VALUE_FLAGS.has(low)) {
      i += 1;
      continue;
    }
    if (!token.startsWith("-")) {
      seenCommand = true;
    }
  }
  return false;
}

export function shouldRunStartupChangelogNotice(
  cmd: string | undefined,
  argv: readonly string[],
  exitCode: number,
): boolean {
  if (exitCode !== EXIT_CODES.OK || cmd === undefined) {
    return false;
  }
  if (WATERMARK_EXCLUDED_COMMANDS.has(cmd)) {
    return false;
  }
  if (cmd === "ground" && !argv.includes("--verify")) {
    return false;
  }
  if (hasMachineOrQuietFlag(argv)) {
    return false;
  }
  return true;
}

export function consumeStartupChangelogNotice(options: StartupChangelogOptions): string | null {
  const env = options.env ?? process.env;
  if (isChangelogNoticeDisabled(env)) {
    return null;
  }

  const currentVersion = options.currentVersion.trim();
  if (parseSemverTuple(currentVersion) === null) {
    return null;
  }

  const runtimeDir = options.runtimeDir ?? resolveRuntimeDir(undefined, { env });
  const seen = readSeenVersion(runtimeDir);
  if (seen === null) {
    writeSeenVersion(runtimeDir, currentVersion);
    return null;
  }

  if (parseSemverTuple(seen) === null) {
    writeSeenVersion(runtimeDir, currentVersion);
    return null;
  }

  if (compareSemver(currentVersion, seen) <= 0) {
    return null;
  }

  const markdown = readBundledChangelogMarkdownIfPresent({
    env,
    assetsDir: options.assetsDir,
  });
  if (markdown === null) {
    return null;
  }

  const releasesUrl = resolveChangelogReleasesUrl({
    source: options.source,
    env,
    runtimeDir,
    engineDir: options.engineDir,
    platform: options.platform,
  });
  const lang = options.lang ?? resolveDefaultChangelogLang(env, runtimeDir);
  const payload = buildChangelogPayload({
    installed: currentVersion,
    markdown,
    since: seen,
    upTo: currentVersion,
    lang,
    announcedOnly: true,
    releasesUrl,
  });
  const hasNotes = payload.notes.length > 0 && payload.text.trim().length > 0;

  // Saved before anything is said: where it cannot be saved (a read-only runtime dir), the
  // notice would otherwise come back on every run. Such a run stays silent instead (#359).
  if (!writeSeenVersion(runtimeDir, currentVersion) || !hasNotes) {
    return null;
  }
  return formatUpgradeNotice(seen, currentVersion, lang);
}

/**
 * One plain line for stderr, in the display language the notes would have used (Chinese for
 * zh-CN and zh-TW, as the notes have one Chinese text); `pob2 changelog` prints the notes.
 */
export function formatUpgradeNotice(
  fromVersion: string,
  toVersion: string,
  lang: ChangelogLang,
): string {
  const command = `\`pob2 changelog --since ${fromVersion}\``;
  return lang === "en"
    ? `[pob2] Updated from ${fromVersion} to ${toVersion}; run ${command} to read the release notes.`
    : `[pob2] 已从 ${fromVersion} 更新到 ${toVersion}；运行 ${command} 查看更新说明。`;
}
