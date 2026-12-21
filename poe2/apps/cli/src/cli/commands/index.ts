// SPDX-License-Identifier: GPL-3.0-only
import { AppError, CLI_NAME, EXIT_CODES, echoArg, GAME_ID } from "@pob4agents/core";
import { assertAllowedFlag } from "../global_args.js";
import { emitCommandOutput, emitPlainText } from "../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../types.js";
import {
  CORE_AND_BUILD_COMMAND_SPECS,
  type CommandGroupId,
  type LazyCommandSpec,
} from "./command_specs_core.js";
import { DOMAIN_COMMAND_SPECS } from "./command_specs_domain.js";
import { DefaultCommandRegistry } from "./registry.js";

export { DefaultCommandRegistry } from "./registry.js";

type GroupRegistrar = (registry: CliCommandRegistry) => void;

const GROUP_LOADERS: Readonly<Record<CommandGroupId, () => Promise<GroupRegistrar>>> = {
  core: async () => (await import("./core.js")).registerCoreCommands,
  lifecycle: async () => (await import("./lifecycle.js")).registerLifecycleCommands,
  build_io: async () => (await import("./builds/build_io.js")).registerBuildIoCommands,
  import_cmd: async () => (await import("./builds/import_cmd.js")).registerImportCommand,
  inspect: async () => (await import("./builds/inspect.js")).registerInspectCommands,
  compare_diff: async () => (await import("./builds/compare_diff.js")).registerCompareDiffCommands,
  tree: async () => (await import("./builds/tree.js")).registerTreeCommands,
  what_if: async () => (await import("./builds/what_if.js")).registerWhatIfCommands,
  verify: async () => (await import("./builds/verify.js")).registerVerifyCommands,
  ablate: async () => (await import("./builds/ablate.js")).registerAblateCommands,
  item: async () => (await import("./craft/item.js")).registerItemCommands,
  craft: async () => (await import("./craft/craft.js")).registerCraftCommands,
  rune_instill: async () => (await import("./craft/rune_instill.js")).registerRuneInstillCommands,
  rebalance: async () => (await import("./builds/rebalance.js")).registerRebalanceCommands,
  tablet: async () => (await import("./craft/tablet.js")).registerTabletCommands,
  regex_relic: async () => (await import("./craft/regex_relic.js")).registerRegexAndRelicCommands,
  trade: async () => (await import("./trade/trade.js")).registerTradeCommands,
  ground_data: async () => (await import("./ground_data.js")).registerGroundAndDataCommands,
  knowledge: async () => (await import("./knowledge.js")).registerKnowledgeCommands,
  cookbook: async () => (await import("./cookbook.js")).registerCookbookCommands,
};

const ALL_COMMAND_SPECS: readonly LazyCommandSpec[] = [
  ...CORE_AND_BUILD_COMMAND_SPECS,
  ...DOMAIN_COMMAND_SPECS,
];

function handleVersionInline(ctx: CliCommandContext): number {
  const payload = {
    name: CLI_NAME,
    version: ctx.version,
    runtime: "node",
    nodeVersion: process.version,
  };
  return emitCommandOutput(ctx, payload, `${CLI_NAME} ${ctx.version} (${GAME_ID})`);
}

function parseHelpSubArgs(subArgs: readonly string[]): {
  readonly brief: boolean;
  readonly topic: readonly string[];
} {
  let brief = false;
  const topic: string[] = [];
  let afterDoubleDash = false;
  for (const token of subArgs) {
    if (afterDoubleDash) {
      topic.push(token);
      continue;
    }
    if (token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!token.startsWith("-") || token === "-") {
      topic.push(token);
      continue;
    }
    assertAllowedFlag(token);
    const eqIdx = token.indexOf("=");
    const rawKey = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
    const inlineVal = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;
    if (rawKey === "--brief" || rawKey === "-b") {
      if (inlineVal !== undefined) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Flag '${rawKey}' on 'help' does not accept a value.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      brief = true;
      continue;
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unknown option '${echoArg(rawKey)}' for 'help'.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Run 'pob2 help help' to see supported flags.",
      },
    );
  }
  return { brief, topic };
}

function handleHelpInline(ctx: CliCommandContext): number {
  const { brief, topic } = parseHelpSubArgs(ctx.subArgs);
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

/**
 * Create the complete PoE2 CLI command registry from pure static metadata with lazy per-group
 * dynamic module loaders so invocations never eagerly evaluate unrelated command groups.
 */
export function createDefaultCommandRegistry(): CliCommandRegistry {
  const registry = new DefaultCommandRegistry();
  const loadedGroups = new Map<CommandGroupId, Promise<CliCommandRegistry>>();

  const loadGroupRegistry = (group: CommandGroupId): Promise<CliCommandRegistry> => {
    const existing = loadedGroups.get(group);
    if (existing !== undefined) {
      return existing;
    }
    const pending = GROUP_LOADERS[group]()
      .then((register) => {
        const subRegistry = new DefaultCommandRegistry();
        register(subRegistry);
        return subRegistry;
      })
      .catch((err) => {
        loadedGroups.delete(group);
        throw err;
      });
    loadedGroups.set(group, pending);
    return pending;
  };

  for (const spec of ALL_COMMAND_SPECS) {
    const handler =
      spec.name === "version"
        ? handleVersionInline
        : spec.name === "help"
          ? handleHelpInline
          : async (ctx: CliCommandContext): Promise<number> => {
              const groupReg = await loadGroupRegistry(spec.group);
              const target = groupReg.get(spec.name);
              if (target === undefined) {
                throw new Error(
                  `Lazy command group '${spec.group}' did not register '${spec.name}'.`,
                );
              }
              return target.handler(ctx);
            };
    registry.register({
      name: spec.name,
      summary: spec.summary,
      usage: spec.usage,
      ...(spec.subcommands !== undefined ? { subcommands: spec.subcommands } : {}),
      ...(spec.hidden === true ? { hidden: true } : {}),
      handler,
    });
  }

  return registry;
}
