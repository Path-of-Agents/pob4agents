#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  ownValue,
  redactSecrets,
  resolveSchemaErrorCode,
} from "@pob4agents/core";
import { isRunningAsSea, runLuaHostCli } from "@pob4agents/lua-bridge";
import { isOfflineEnv, resolveRuntimeDir } from "@pob4agents/platform";
import { CLI_VERSION } from "../version.js";
import { parseGlobalArgs } from "./args.js";
import { consumeStartupChangelogNotice, shouldRunStartupChangelogNotice } from "./changelog.js";
import { emitCliError } from "./output.js";
import { consumeStartupSkillSyncNotice, shouldRunStartupSkillSync } from "./skill_startup.js";
import type { CliCommandContext, CliCommandRegistry, CliIo, CliRunOptions } from "./types.js";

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
  isSea: boolean = isRunningAsSea(),
): AppError | null {
  if (isSea) {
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

export async function runCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
  options: CliRunOptions = {},
  registry?: CliCommandRegistry,
): Promise<number> {
  const first = argv[0];
  if (first === "_lua-host") {
    return runLuaHostCli(argv.slice(1));
  }

  const nodeErr = checkSupportedNodeVersion();
  if (nodeErr !== null) {
    const wantsJson = argv.includes("--json");
    const compact = argv.includes("--compact");
    return emitCliError(nodeErr, {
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

  const effectiveRegistry =
    registry ?? (await import("./commands/index.js")).createDefaultCommandRegistry();

  const env = options.env ?? process.env;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const version = options.version ?? CLI_VERSION;
  const runtimeDir = resolveRuntimeDir(options.runtimeDir, {
    env,
    platform: options.platform ?? process.platform,
    homeDir: options.homeDir,
  });

  let parsed: ReturnType<typeof parseGlobalArgs>;
  try {
    parsed = parseGlobalArgs(argv);
  } catch (err) {
    const wantsJson = argv.includes("--json");
    const compact = argv.includes("--compact");
    return emitCliError(err, {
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
    exitCode = emitCliError(err, ctx);
  }

  // An offline run neither announces an upgrade nor scans the agent skill folders: it reads and
  // writes nothing beyond what its command needs (#359).
  const offline = flags.offline || isOfflineEnv(env);

  if (
    !offline &&
    !flags.quiet &&
    !flags.json &&
    !flags.compact &&
    flags.outPath === undefined &&
    shouldRunStartupChangelogNotice(effectiveCommand, argv, exitCode)
  ) {
    const notice = consumeStartupChangelogNotice({
      currentVersion: version,
      env,
      runtimeDir,
      assetsDir: options.assetsDir,
    });
    if (notice !== null) {
      // stderr, so stdout carries the command's answer and nothing else (#359).
      io.stderr(`${redactSecrets(notice)}\n`);
    }
  }

  if (
    !offline &&
    shouldRunStartupSkillSync(parsed.command, effectiveCommand, flags, argv, exitCode)
  ) {
    const skillNotice = consumeStartupSkillSyncNotice({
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
  }

  return exitCode;
}

// import.meta.main is Node's own answer, true however the entry was named (through a symlink, or
// without `.js`), where process.argv[1] keeps the path as typed. The SEA bundle is CommonJS with
// an empty import.meta (build-sea.mjs defines `main` as false), so the SEA is recognised first.
function isDirectCliExecution(): boolean {
  return isRunningAsSea() || import.meta.main;
}

if (isDirectCliExecution()) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

export type { CliIo, CliRunOptions } from "./types.js";
