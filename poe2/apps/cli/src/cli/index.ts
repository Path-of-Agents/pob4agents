#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import os from "node:os";
import path from "node:path";
import { isSea } from "node:sea";
import {
  APP_DIR_NAME,
  AppError,
  CLI_NAME,
  compareSemver,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  isTruthyEnv,
  ownValue,
  POB2_ENV_KEYS,
  parseSemverTuple,
  redactSecrets,
  resolveSchemaErrorCode,
} from "@pob4agents/core";
import { CLI_VERSION } from "../version.js";
import { parseGlobalArgs } from "./global_args.js";
import {
  hasReadyStamp,
  shouldConsiderStartupChangelog,
  shouldConsiderStartupSkillSync,
  writeReadyStamp,
} from "./ready_stamp.js";
import type {
  CliCommandContext,
  CliCommandRegistry,
  CliIo,
  CliRunOptions,
  GlobalCliFlags,
} from "./types.js";

interface LegacyMigrationRule {
  readonly ruleId: string;
  readonly message: string;
  readonly hint: string;
  readonly equivalentCommand: string;
}

const LEGACY_TOP_LEVEL_MIGRATIONS: Readonly<Record<string, LegacyMigrationRule>> = {
  uniques: {
    ruleId: "POE2_CLI_UNIQUES_TO_ITEM_DB",
    message: "Removed top-level command 'pob2 uniques'. Use 'pob2 item db --slot <Slot>' instead.",
    hint: "Use 'pob2 item db --slot <Slot>' instead of removed 'pob2 uniques'.",
    equivalentCommand: "pob2 item db --slot <Slot>",
  },
  "rank-instill": {
    ruleId: "POE2_CLI_RANK_INSTILL_TO_INSTILL_RANK",
    message: "Removed top-level command 'pob2 rank-instill'. Use 'pob2 instill rank ...' instead.",
    hint: "Use 'pob2 instill rank ...' instead of removed 'pob2 rank-instill'.",
    equivalentCommand: "pob2 instill rank",
  },
};

export { CLI_VERSION };

const MIN_SUPPORTED_NODE_MAJOR = 26;

export function checkSupportedNodeVersion(
  nodeVersion: string = process.versions.node,
  isSeaMode: boolean = isSea(),
): AppError | null {
  if (isSeaMode) {
    return null;
  }
  const major = Number.parseInt(nodeVersion, 10);
  if (Number.isFinite(major) && major >= MIN_SUPPORTED_NODE_MAJOR) {
    return null;
  }
  return new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `pob2 requires Node.js >= ${MIN_SUPPORTED_NODE_MAJOR} when running from source (detected v${nodeVersion}).`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: `Upgrade Node.js to >= ${MIN_SUPPORTED_NODE_MAJOR} LTS or use the standalone pob2 SEA binary.`,
    },
  );
}

const DEFAULT_IO: CliIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

function resolveRuntimeDirLight(
  runtimeDir: string | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform,
  homeDir: string | undefined,
): string {
  if (runtimeDir !== undefined && runtimeDir.trim().length > 0) {
    return path.resolve(runtimeDir.trim());
  }
  const envRt = (env.POB2_RUNTIME_DIR ?? "").trim();
  if (envRt.length > 0) {
    return path.resolve(envRt);
  }
  const envHome = (env.POB2_HOME ?? "").trim();
  if (envHome.length > 0) {
    return path.join(path.resolve(envHome), ".runtime");
  }
  const home = homeDir ?? os.homedir();
  if (platform === "win32") {
    const localAppData = (env.LOCALAPPDATA ?? "").trim();
    if (localAppData.length > 0) {
      return path.join(localAppData, APP_DIR_NAME);
    }
    return path.join(home, `.${APP_DIR_NAME}`);
  }
  const xdgData = (env.XDG_DATA_HOME ?? "").trim();
  if (xdgData.length > 0) {
    return path.join(xdgData, APP_DIR_NAME);
  }
  return path.join(home, ".local", "share", APP_DIR_NAME);
}

function bypassesFastVersion(flags: GlobalCliFlags): boolean {
  return (
    (flags.fields !== undefined && flags.fields.trim().length > 0) ||
    (flags.section !== undefined && flags.section.trim().length > 0) ||
    (flags.outPath !== undefined && flags.outPath.trim().length > 0) ||
    flags.maxOutputBytes !== undefined
  );
}

function emitFastVersion(flags: GlobalCliFlags, version: string, io: CliIo): number {
  if (flags.json) {
    const payload = {
      ok: true,
      game: GAME_ID,
      name: CLI_NAME,
      version,
      runtime: "node",
      nodeVersion: process.version,
    };
    const serialized = flags.compact ? JSON.stringify(payload) : JSON.stringify(payload, null, 2);
    io.stdout(`${serialized}\n`);
    return EXIT_CODES.OK;
  }
  io.stdout(`${CLI_NAME} ${version} (${GAME_ID})\n`);
  return EXIT_CODES.OK;
}

async function emitErrorLazy(
  err: unknown,
  ctx: Pick<CliCommandContext, "flags" | "io">,
): Promise<number> {
  const { emitCliError } = await import("./output.js");
  return emitCliError(err, ctx);
}

async function runStartupReadinessNotices(params: {
  readonly parsedCommand: string | undefined;
  readonly effectiveCommand: string;
  readonly flags: GlobalCliFlags;
  readonly argv: readonly string[];
  readonly exitCode: number;
  readonly version: string;
  readonly runtimeDir: string;
  readonly cwd: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly options: CliRunOptions;
  readonly io: CliIo;
}): Promise<void> {
  const {
    parsedCommand,
    effectiveCommand,
    flags,
    argv,
    exitCode,
    version,
    runtimeDir,
    cwd,
    env,
    options,
    io,
  } = params;
  const offline = flags.offline || isTruthyEnv(env.POB2_OFFLINE);
  if (offline) {
    return;
  }

  const wantsChangelog = shouldConsiderStartupChangelog(effectiveCommand, flags, argv, exitCode);
  const wantsSkillSync = shouldConsiderStartupSkillSync(
    parsedCommand,
    effectiveCommand,
    flags,
    argv,
    exitCode,
  );
  if (!wantsChangelog && !wantsSkillSync) {
    return;
  }

  const changelogDisabled = isTruthyEnv(env.POB2_NO_CHANGELOG_NOTICE);
  const skillSyncDisabled = isTruthyEnv(env[POB2_ENV_KEYS.NO_SKILL_SYNC]);
  const normalizedVersion = version.trim();

  // Single `.ready-version` fast path (~0.08ms) when this version already passed startup readiness.
  if (!changelogDisabled && !skillSyncDisabled && hasReadyStamp(runtimeDir, normalizedVersion)) {
    return;
  }

  let changelogSettled = false;
  if (wantsChangelog && !changelogDisabled) {
    const changelogMod = await import("./changelog.js");
    if (changelogMod.shouldRunStartupChangelogNotice(effectiveCommand, argv, exitCode)) {
      const notice = changelogMod.consumeStartupChangelogNotice({
        currentVersion: version,
        env,
        runtimeDir,
        platform: options.platform,
        assetsDir: options.assetsDir,
      });
      if (notice !== null) {
        // stderr, so stdout carries the command's answer and nothing else (#359).
        io.stderr(`${redactSecrets(notice)}\n`);
      }
      const seenAfter = changelogMod.readSeenVersion(runtimeDir);
      changelogSettled =
        seenAfter !== null &&
        (seenAfter === normalizedVersion ||
          (parseSemverTuple(normalizedVersion) !== null &&
            parseSemverTuple(seenAfter) !== null &&
            compareSemver(normalizedVersion, seenAfter) <= 0));
    }
  }

  let skillSyncSettled = false;
  if (wantsSkillSync && !skillSyncDisabled) {
    const skillStartupMod = await import("./skill_startup.js");
    if (
      skillStartupMod.shouldRunStartupSkillSync(
        parsedCommand,
        effectiveCommand,
        flags,
        argv,
        exitCode,
      )
    ) {
      const skillNotice = skillStartupMod.consumeStartupSkillSyncNotice({
        runtimeDir,
        version,
        homeDir: options.homeDir,
        sourceDir: options.skillsSourceDir,
        cwd,
        env,
        platform: options.platform,
      });
      if (skillNotice !== null) {
        io.stderr(`${redactSecrets(skillNotice)}\n`);
      }
      const { readSkillSyncedVersion } = await import("../skill/skill_sync_stamp.js");
      skillSyncSettled = readSkillSyncedVersion(runtimeDir) === normalizedVersion;
    }
  }

  const readyToStamp = wantsChangelog && changelogSettled && (!wantsSkillSync || skillSyncSettled);
  if (readyToStamp) {
    let assetsReady = true;
    if (isSea()) {
      const { checkPackagedAssetsHealth } = await import("../assets/ssot_assets.js");
      assetsReady = checkPackagedAssetsHealth({
        assetsDir: options.assetsDir,
        metaDir: options.metaDir,
        bricksPath: options.bricksPath,
        cwd,
        env,
      }).ssotAssetsReady;
    }
    if (assetsReady) {
      writeReadyStamp(runtimeDir, normalizedVersion);
    }
  }
}

function extractArgFlagValue(argv: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === flag) {
      const next = argv[i + 1];
      return next !== undefined && next.trim().length > 0 ? next.trim() : undefined;
    }
    if (arg?.startsWith(`${flag}=`)) {
      const val = arg.slice(flag.length + 1).trim();
      return val.length > 0 ? val : undefined;
    }
  }
  return undefined;
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
  options: CliRunOptions = {},
  registry?: CliCommandRegistry,
): Promise<number> {
  const first = argv[0];
  if (first === "_lua-host") {
    const { runLuaHostCli } = await import("@pob4agents/lua-bridge");
    return runLuaHostCli(argv.slice(1));
  }

  let earlyDaemonLog: {
    recordFatal(
      reason: unknown,
      source: "uncaughtException" | "unhandledRejection" | "startup",
    ): void;
    cleanup(): void;
  } | null = null;
  if (first === "_daemon" && !argv.includes("--foreground")) {
    const env = options.env ?? process.env;
    const cwd = path.resolve(options.cwd ?? process.cwd());
    const platform = options.platform ?? process.platform;
    const rtFlag = extractArgFlagValue(argv.slice(1), "--runtime-dir");
    const earlyRt = resolveRuntimeDirLight(
      rtFlag !== undefined ? path.resolve(cwd, rtFlag) : options.runtimeDir,
      env,
      platform,
      options.homeDir,
    );
    const { installDaemonProcessLogging } = await import("../daemon/process_logging.js");
    earlyDaemonLog = installDaemonProcessLogging(earlyRt, {
      platform,
      exitOnFatal: isDirectCliExecution(),
    });
  }

  try {
    return await runCliInner(argv, io, options, registry, earlyDaemonLog);
  } finally {
    earlyDaemonLog?.cleanup();
  }
}

async function runCliInner(
  argv: readonly string[],
  io: CliIo,
  options: CliRunOptions,
  registry: CliCommandRegistry | undefined,
  earlyDaemonLog: {
    recordFatal(
      reason: unknown,
      source: "uncaughtException" | "unhandledRejection" | "startup",
    ): void;
  } | null,
): Promise<number> {
  const nodeErr = checkSupportedNodeVersion();
  if (nodeErr !== null) {
    const wantsJson = argv.includes("--json");
    const compact = argv.includes("--compact");
    return emitErrorLazy(nodeErr, {
      flags: {
        json: wantsJson,
        compact,
        fields: undefined,
        section: undefined,
        outPath: undefined,
        redTextAck: undefined,
        autonomous: false,
        offline: false,
        quiet: false,
        help: false,
        version: false,
      },
      io,
    });
  }

  let parsed: ReturnType<typeof parseGlobalArgs>;
  try {
    parsed = parseGlobalArgs(argv);
  } catch (err) {
    if (earlyDaemonLog !== null) {
      earlyDaemonLog.recordFatal(err, "startup");
    }
    const wantsJson = argv.includes("--json");
    const compact = argv.includes("--compact");
    return emitErrorLazy(err, {
      flags: {
        json: wantsJson,
        compact,
        fields: undefined,
        section: undefined,
        outPath: undefined,
        redTextAck: undefined,
        autonomous: false,
        offline: false,
        quiet: false,
        help: false,
        version: false,
      },
      io,
    });
  }

  const { flags } = parsed;
  const version = options.version ?? CLI_VERSION;

  // Zero-dependency short-circuit for `--version` / `-V` / `version` before loading any registry.
  if (
    registry === undefined &&
    !flags.help &&
    !bypassesFastVersion(flags) &&
    ((flags.version && parsed.command === undefined) ||
      (parsed.command === "version" && parsed.subArgs.length === 0))
  ) {
    return emitFastVersion(flags, version, io);
  }

  const effectiveRegistry =
    registry ?? (await import("./commands/index.js")).createDefaultCommandRegistry();

  const env = options.env ?? process.env;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const platform = options.platform ?? process.platform;
  const runtimeDir = resolveRuntimeDirLight(options.runtimeDir, env, platform, options.homeDir);

  let effectiveCommand = parsed.command;
  let effectiveSubArgs = parsed.subArgs;

  if (flags.version && effectiveCommand === undefined) {
    effectiveCommand = "version";
    effectiveSubArgs = [];
  } else if (flags.help) {
    if (effectiveCommand !== undefined && effectiveCommand !== "help") {
      effectiveSubArgs = [effectiveCommand, ...effectiveSubArgs.filter((a) => !a.startsWith("-"))];
    }
    effectiveCommand = "help";
  } else if (effectiveCommand === undefined) {
    effectiveCommand = "help";
    effectiveSubArgs = [];
  }

  const ctx: CliCommandContext = {
    command: effectiveCommand,
    rawArgv: argv,
    subArgs: effectiveSubArgs,
    flags,
    version,
    io,
    options,
    env,
    cwd,
    runtimeDir,
    registry: effectiveRegistry,
  };

  let exitCode: number;
  try {
    const def = effectiveRegistry.get(effectiveCommand);
    if (def === undefined) {
      const migration = ownValue(LEGACY_TOP_LEVEL_MIGRATIONS, effectiveCommand.toLowerCase());
      if (migration !== undefined) {
        throw new AppError(
          resolveSchemaErrorCode("POE2-CLI-MIGRATION", "POE2-INVALID-ARGS"),
          "InvalidArgs",
          migration.message,
          {
            exitCode: EXIT_CODES.INVALID_ARGS,
            hint: migration.hint,
            equivalentCommand: migration.equivalentCommand,
            ruleId: migration.ruleId,
          },
        );
      }
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown command or option: ${echoArg(effectiveCommand)}`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Run 'pob2 --help' to inspect available commands.",
        },
      );
    }
    exitCode = await def.handler(ctx);
  } catch (err) {
    if (earlyDaemonLog !== null) {
      earlyDaemonLog.recordFatal(err, "startup");
    }
    exitCode = await emitErrorLazy(err, ctx);
  }

  // An offline run neither announces an upgrade nor scans the agent skill folders: it reads and
  // writes nothing beyond what its command needs (#359).
  await runStartupReadinessNotices({
    parsedCommand: parsed.command,
    effectiveCommand,
    flags,
    argv,
    exitCode,
    version,
    runtimeDir,
    cwd,
    env,
    options,
    io,
  });

  return exitCode;
}

// import.meta.main is Node's own answer, true however the entry was named (through a symlink, or
// without `.js`), where process.argv[1] keeps the path as typed. The SEA bundle is CommonJS with
// an empty import.meta (build-sea.mjs defines `main` as false), so the SEA is recognised first.
function isDirectCliExecution(): boolean {
  return isSea() || import.meta.main;
}

if (isDirectCliExecution()) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

export type { CliIo, CliRunOptions } from "./types.js";
