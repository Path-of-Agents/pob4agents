// SPDX-License-Identifier: GPL-3.0-only

export {
  loadCraftEngine,
  loadRuneInstillCatalog,
  loadTrade2MetaBundle,
  loadWaystoneBricks,
  parseJsonOrFile,
  resolveTrade2MetaDir,
} from "./assets/data_loader.js";
export {
  assertPackagedAssetsHealth,
  resolveEffectiveAssetsDir,
  resolvePackagedSsotRoot,
} from "./assets/ssot_assets.js";
export { parseGlobalArgs, parseIntFlag } from "./cli/args.js";
export {
  CHANGELOG_SEEN_FILENAME,
  consumeStartupChangelogNotice,
  readSeenVersion,
  shouldRunStartupChangelogNotice,
  writeSeenVersion,
} from "./cli/changelog.js";
export {
  readSystemClipboard,
  resolveCliInput,
  validateClipboardPayload,
} from "./cli/clipboard.js";
export { registerBuildIoCommands } from "./cli/commands/builds/build_io.js";
export { registerCompareDiffCommands } from "./cli/commands/builds/compare_diff.js";
export { registerImportCommand } from "./cli/commands/builds/import_cmd.js";
export { registerInspectCommands } from "./cli/commands/builds/inspect.js";
export { registerRebalanceCommands } from "./cli/commands/builds/rebalance.js";
export { registerTreeCommands } from "./cli/commands/builds/tree.js";
export { registerWhatIfCommands } from "./cli/commands/builds/what_if.js";
export { registerCoreCommands } from "./cli/commands/core.js";
export { registerCraftCommands } from "./cli/commands/craft/craft.js";
export { registerItemCommands } from "./cli/commands/craft/item.js";
export { registerRegexAndRelicCommands } from "./cli/commands/craft/regex_relic.js";
export { registerRuneInstillCommands } from "./cli/commands/craft/rune_instill.js";
export { registerTabletCommands } from "./cli/commands/craft/tablet.js";
export { registerGroundAndDataCommands } from "./cli/commands/ground_data.js";
export { createDefaultCommandRegistry, DefaultCommandRegistry } from "./cli/commands/index.js";
export { registerLifecycleCommands } from "./cli/commands/lifecycle.js";
export { registerTradeCommands } from "./cli/commands/trade/trade.js";
export { CLI_VERSION, type CliRunOptions, runCli } from "./cli/index.js";
export {
  emitCliError,
  emitCommandOutput,
  emitPlainText,
  normalizeCliEnvelope,
} from "./cli/output.js";
export { deployBundledSkills } from "./cli/setup.js";
export type {
  CliCommandContext,
  CliCommandRegistry,
  ClipboardExecRunner,
} from "./cli/types.js";
export {
  acquireDaemonStartLock,
  callDaemon,
  getDaemonStatus,
  hasRunningDaemon,
  httpPostRpc,
  isPidAlive,
  readDaemonState,
  releaseDaemonStartLock,
  resolveSlotRecoveryPath,
  spawnHiddenDaemon,
  startDaemonServer,
  stopDaemon,
  writeDaemonBootError,
  writeDaemonState,
} from "./daemon/index.js";
export { DaemonManager } from "./daemon/manager.js";
