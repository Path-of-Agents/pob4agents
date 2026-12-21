// SPDX-License-Identifier: GPL-3.0-only

export {
  type DataLoadOptions,
  loadCraftEngine,
  loadRelicPoolDoc,
  loadRuneInstillCatalog,
  loadTrade2MetaBundle,
  loadWaystoneBricks,
  parseJsonOrFile,
  resolveTrade2MetaDir,
} from "./assets/data_loader.js";
export {
  assertPackagedAssetsHealth,
  checkPackagedAssetsHealth,
  getPackagedSsotCandidateDirs,
  type PackagedAssetsHealthReport,
  resolveEffectiveAssetsDir,
  resolvePackagedSsotRoot,
  type SsotDiscoveryOptions,
  type SsotGroupHealth,
} from "./assets/ssot_assets.js";
export {
  type FlagSchemaSpec,
  type ParsedGlobalArgs,
  type ParsedSubFlags,
  parseFloatFlag,
  parseGlobalArgs,
  parseIntFlag,
  parseSubFlags,
  resolveTargetSlot,
} from "./cli/args.js";
export {
  CHANGELOG_ASSET_FILENAME,
  CHANGELOG_SEEN_FILENAME,
  type ChangelogEnvOptions,
  consumeStartupChangelogNotice,
  executeChangelogCommand,
  isChangelogNoticeDisabled,
  loadBundledChangelogMarkdown,
  type ParsedChangelogArgs,
  parseChangelogArgs,
  readSeenVersion,
  resolveDefaultChangelogLang,
  resolveSeenFilePath,
  type StartupChangelogOptions,
  shouldRunStartupChangelogNotice,
  writeSeenVersion,
} from "./cli/changelog.js";
export {
  type ReadClipboardOptions,
  type RecognizedPayloadKind,
  type ResolvedCliInput,
  type ResolveInputOptions,
  readSystemClipboard,
  resolveCliInput,
  type ValidatedClipboardPayload,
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
export { CLI_VERSION, type CliIo, type CliRunOptions, runCli } from "./cli/index.js";
export {
  emitCliError,
  emitCommandOutput,
  emitPlainText,
  normalizeCliEnvelope,
  normalizeCliExitCode,
} from "./cli/output.js";
export {
  type DeploySkillsOptions,
  deployBundledSkills,
  formatSetupMarkdown,
  handleSetupCommand,
  type LoadedSkillBundle,
  loadBundledSkillAssets,
  type SetupCommandPayload,
  type SetupTargetReport,
  SKILL_ASSET_PREFIX,
  type SkillAssetEntry,
} from "./cli/setup.js";
export type {
  CliCommandContext,
  CliCommandDef,
  CliCommandRegistry,
  ClipboardExecResult,
  ClipboardExecRunner,
  CliSubcommandSummary,
  GlobalCliFlags,
} from "./cli/types.js";
export {
  acquireDaemonStartLock,
  buildDaemonSpawnCommand,
  callDaemon,
  clearDaemonBootError,
  type DaemonClientOptions,
  type DaemonConfig,
  type DaemonManagerOptions,
  type DaemonRpcHandler,
  type DaemonServerOptions,
  type DaemonSlotRecord,
  type DaemonSpawnCommandSpec,
  type DaemonStatus,
  getDaemonStatus,
  guardForeignDaemonState,
  type HttpRpcReply,
  hasRunningDaemon,
  httpPostRpc,
  isPidAlive,
  type RunningDaemonServer,
  readDaemonBootError,
  readDaemonState,
  releaseDaemonStartLock,
  removeDaemonStateIfOwned,
  resolveDaemonBootErrorPath,
  resolveDaemonHost,
  resolveDaemonIdleSec,
  resolveDaemonLockPath,
  resolveDaemonLogPath,
  resolveDaemonPort,
  resolveDaemonStatePath,
  resolveSlotRecoveryPath,
  runDaemonUntilStopped,
  type SlotSnapshotEntry,
  spawnHiddenDaemon,
  startDaemonServer,
  stopDaemon,
  writeDaemonBootError,
  writeDaemonState,
} from "./daemon/index.js";
export { DaemonManager } from "./daemon/manager.js";
