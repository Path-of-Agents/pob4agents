// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  CLI_NAME,
  EXIT_CODES,
  echoArg,
  formatChangelogText,
  GAME_ID,
  GAME_NAME,
  isRecord,
  LICENSE_SPDX,
  PACKAGE_NAME,
  POE2BRAIN_ATTRIBUTION,
  TOKEN_HEADER,
} from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { assertPackagedAssetsHealth, resolveEffectiveAssetsDir } from "../../assets/ssot_assets.js";
import { callDaemon, isPidAlive, readDaemonState } from "../../daemon/index.js";
import { getActiveLang, SUPPORTED_LANGS, setActiveLang } from "../../locale/locale_cfg.js";
import { parseSubFlags } from "../args.js";
import { executeChangelogCommand } from "../changelog.js";
import { emitCommandOutput, emitPlainText } from "../output.js";
import { handleSetupCommand } from "../setup.js";
import type { CliCommandContext, CliCommandRegistry } from "../types.js";

function handleVersionCommand(ctx: CliCommandContext): number {
  const payload = {
    name: CLI_NAME,
    version: ctx.version,
    runtime: "node",
    nodeVersion: process.version,
  };
  return emitCommandOutput(ctx, payload, `${CLI_NAME} ${ctx.version} (${GAME_ID})`);
}

function handleHelpCommand(ctx: CliCommandContext): number {
  const parsed = parseSubFlags(
    ctx.subArgs,
    { positionals: Number.POSITIVE_INFINITY, booleans: ["--brief"], aliases: { "-b": "--brief" } },
    "help",
  );
  const brief = parsed.booleans.get("--brief") === true;
  const topic = parsed.positionals;

  if (topic.length > 0) {
    const rendered = ctx.registry.formatCommandHelp(topic, ctx.version);
    if (rendered === null) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown help topic '${echoArg(topic.join(" "))}'.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Run 'pob2 --help' to list available commands.",
        },
      );
    }
    if (ctx.flags.json) {
      return emitCommandOutput(ctx, {
        command: `${CLI_NAME} ${topic.join(" ")}`,
        help: rendered,
      });
    }
    return emitPlainText(ctx, rendered);
  }

  if (ctx.flags.json) {
    const commands = ctx.registry.list(false).map((def) => ({
      name: def.name,
      summary: def.summary,
      usage: def.usage,
      ...(def.subcommands !== undefined ? { subcommands: def.subcommands } : {}),
    }));
    return emitCommandOutput(ctx, {
      name: CLI_NAME,
      version: ctx.version,
      commands,
    });
  }

  const text = brief
    ? ctx.registry.formatBriefHelp(ctx.version)
    : ctx.registry.formatFullHelp(ctx.version);
  return emitPlainText(ctx, text);
}

function handleAboutCommand(ctx: CliCommandContext): number {
  const langInfo = getActiveLang(ctx.runtimeDir, ctx.env);
  const payload = {
    package: PACKAGE_NAME,
    cli: CLI_NAME,
    version: ctx.version,
    gameName: GAME_NAME,
    license: LICENSE_SPDX,
    tokenHeader: TOKEN_HEADER,
    runtimeDir: ctx.runtimeDir,
    lang: langInfo.lang,
    langSource: langInfo.source,
    attribution: [
      POE2BRAIN_ATTRIBUTION,
      "PathOfBuildingCommunity/PathOfBuilding-PoE2 (MIT)",
      "ackness/pobr (MIT)",
      "Hsiung-Shao/PobTools-zh",
      "Path-of-Agents/pob4agents contributors",
    ],
  };

  const md = [
    `${PACKAGE_NAME} (${CLI_NAME}) v${ctx.version} — ${GAME_NAME} [${GAME_ID}]`,
    `License: ${LICENSE_SPDX}`,
    `Runtime: ${ctx.runtimeDir} (lang=${langInfo.lang}, source=${langInfo.source}, header=${TOKEN_HEADER})`,
    `Attribution: ${POE2BRAIN_ATTRIBUTION}`,
    "Upstream & references: PathOfBuilding-PoE2 (MIT), ackness/pobr (MIT), PobTools-zh, pob4agents contributors",
  ].join("\n");

  return emitCommandOutput(ctx, payload, md);
}

async function handleLangCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(ctx.subArgs, { positionals: 1 }, "lang");
  const value = parsed.positionals[0];
  if (value === undefined) {
    const active = getActiveLang(ctx.runtimeDir, ctx.env);
    return emitCommandOutput(
      ctx,
      {
        lang: active.lang,
        source: active.source,
        supported: [...SUPPORTED_LANGS],
      },
      `lang=${active.lang} (source=${active.source})`,
    );
  }

  const saved = setActiveLang(value, ctx.runtimeDir, ctx.env);
  let daemonSwitched = false;
  let slotsUpdated: Record<string, unknown> = {};
  try {
    const state = readDaemonState(ctx.runtimeDir);
    if (state !== null && isPidAlive(state.pid)) {
      const rpcRes = await callDaemon(
        "lang",
        { lang: saved.lang },
        {
          runtimeDir: ctx.runtimeDir,
          env: ctx.env,
          platform: ctx.options.platform,
          autoStart: false,
          timeoutMs: 10_000,
        },
      );
      daemonSwitched = true;
      const rawSlots = rpcRes.slotsUpdated;
      if (isRecord(rawSlots)) {
        const next: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawSlots)) {
          next[k] = v;
        }
        slotsUpdated = next;
      }
    }
  } catch {
    // Best-effort live switch: a stopped or unreachable daemon is not an error.
  }

  return emitCommandOutput(
    ctx,
    {
      lang: saved.lang,
      source: "config",
      configPath: saved.configPath,
      supported: [...SUPPORTED_LANGS],
      daemonSwitched,
      ...(daemonSwitched ? { slotsUpdated } : {}),
    },
    `lang=${saved.lang} (source=config, path=${saved.configPath}${daemonSwitched ? ", daemonSwitched=true" : ""})`,
  );
}

function handleChangelogCommand(ctx: CliCommandContext): number {
  const result = executeChangelogCommand(ctx.subArgs, ctx.version, {
    env: ctx.env,
    runtimeDir: ctx.runtimeDir,
    assetsDir: ctx.options.assetsDir,
  });
  return emitCommandOutput(ctx, { ...result.payload }, formatChangelogText(result.payload));
}

function handleAssetsCommand(ctx: CliCommandContext): number {
  parseSubFlags(ctx.subArgs, {}, "assets");
  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const health = assertPackagedAssetsHealth({
    assetsDir: effectiveAssetsDir,
    metaDir: ctx.options.metaDir,
    bricksPath: ctx.options.bricksPath,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const assets = locatePoe2Assets({
    assetsDir: effectiveAssetsDir,
    startDir: ctx.cwd,
    env: ctx.env,
  });
  const md = [
    `PoE2 SSOT Assets (source=${assets.source}, ssotAssetsReady=${String(health.ssotAssetsReady)}):`,
    `- Root: ${assets.assetsRoot}`,
    `- Lua: ${assets.luaDir}`,
    `- Data: ${assets.dataDir}`,
    `- Trade2 Meta: ${health.groups.trade2Meta.path ?? "(missing)"}`,
  ].join("\n");
  return emitCommandOutput(
    ctx,
    {
      ...assets,
      ssotAssetsReady: health.ssotAssetsReady,
      assetsHealth: health,
    },
    md,
  );
}

export function registerCoreCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "help",
    summary: "Show compact 1-screen PoE2 CLI cheat-sheet (--brief) or command help.",
    usage: "[--brief|-b] [command [subcommand]]",
    handler: handleHelpCommand,
  });

  registry.register({
    name: "version",
    summary: "Show CLI version and runtime info.",
    usage: "[--json]",
    handler: handleVersionCommand,
  });

  registry.register({
    name: "about",
    summary:
      "Show version, license (GPL-3.0-only), runtime profile, and poe2brain §7(b) attribution.",
    usage: "[--json]",
    handler: handleAboutCommand,
  });

  registry.register({
    name: "lang",
    summary: "Get or set display language (zh-CN, zh-TW, en).",
    usage: "[zh-CN|zh-TW|en] [--json]",
    handler: handleLangCommand,
  });

  registry.register({
    name: "changelog",
    summary: "Show bundled bilingual PoE2 release notes and manage seen watermark.",
    usage:
      "[--since <ver>] [--lang <zh-CN|zh-TW|en>] [--source <github|gitcode>] [--limit <n>] [--announced-only] [--mark-seen]",
    handler: handleChangelogCommand,
  });

  registry.register({
    name: "assets",
    summary: "Locate PoE2 SSOT lua/ and data/ assets.",
    usage: "[--json]",
    handler: handleAssetsCommand,
  });

  registry.register({
    name: "setup",
    summary:
      "Deploy bundled skill/ offline (workspace-only by default; --global/--all for home dirs; --refresh-existing to sync installed copies).",
    usage:
      "[--workspace <dir>] [--workspace-only | --global | --global-only | --all | --refresh-existing] [--json]",
    handler: handleSetupCommand,
  });
}
