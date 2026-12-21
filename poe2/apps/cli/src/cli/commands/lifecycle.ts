// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { AppError, EXIT_CODES, isTruthyEnv } from "@pob4agents/core";
import { resolveProxy } from "@pob4agents/platform";
import { assertPackagedAssetsHealth } from "../../assets/ssot_assets.js";
import {
  callDaemon,
  getDaemonStatus,
  hasRunningDaemon,
  runDaemonUntilStopped,
  stopDaemon,
} from "../../daemon/index.js";
import { resolveSkillHomeDir, type SkillSyncResult } from "../../skill/skill_sync.js";
import { formatSkillSyncError } from "../../skill/skill_sync_guards.js";
import { clearSkillSyncedVersion } from "../../skill/skill_sync_stamp.js";
import { parseIntFlag, parseSubFlags } from "../args.js";
import { emitCommandOutput } from "../output.js";
import { clearReadyStamp } from "../ready_stamp.js";
import {
  formatBackupFailureWarning,
  refreshChangedSkills,
  refreshDeployedSkills,
} from "../setup.js";
import type { CliCommandContext, CliCommandRegistry } from "../types.js";

async function handleBootstrapCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--force"],
      strings: ["--from-dir", "--proxy", "--mirror", "--source", "--target-dir", "--engine-ref"],
    },
    "bootstrap",
  );

  const [{ bootstrapEngine, OK_STATES, resolveEngineRef }, { createCliGitCodeWaiter }] =
    await Promise.all([import("@pob4agents/updater"), import("../gitcode_wait.js")]);
  const engineRefRaw = parsed.strings.get("--engine-ref");
  if (engineRefRaw !== undefined) {
    resolveEngineRef(engineRefRaw);
  }

  const assetsHealth = assertPackagedAssetsHealth({
    assetsDir: ctx.options.assetsDir,
    metaDir: ctx.options.metaDir,
    bricksPath: ctx.options.bricksPath,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const fromDirRaw = parsed.strings.get("--from-dir");
  const targetDirRaw = parsed.strings.get("--target-dir");

  const snap = await bootstrapEngine({
    runtimeDir: ctx.runtimeDir,
    targetDir: targetDirRaw !== undefined ? path.resolve(ctx.cwd, targetDirRaw) : undefined,
    fromDir: fromDirRaw !== undefined ? path.resolve(ctx.cwd, fromDirRaw) : undefined,
    proxy: parsed.strings.get("--proxy"),
    mirror: parsed.strings.get("--mirror"),
    source: parsed.strings.get("--source"),
    engineRef: engineRefRaw,
    useReleaseBundles: engineRefRaw === undefined,
    force: parsed.booleans.get("--force") === true,
    fetcher: ctx.options.fetcher,
    publicKeys: ctx.options.publicKeys,
    platform: ctx.options.platform,
    env: ctx.env,
    gitcodeWait: createCliGitCodeWaiter(ctx),
  });

  if (!OK_STATES.has(snap.state)) {
    throw new AppError(
      "POE2-UPDATE-ERROR",
      "UpdateError",
      snap.userHint ?? snap.networkError ?? "PoB2 engine bootstrap failed.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const md = `PoB2 engine bootstrap: state=${snap.state} engineDir=${snap.engineDir} ssotAssetsReady=${String(assetsHealth.ssotAssetsReady)}`;
  return emitCommandOutput(
    ctx,
    {
      ...snap,
      ssotAssetsReady: assetsHealth.ssotAssetsReady,
      assetsHealth,
    },
    md,
  );
}

// An update downloads the engine; allow far longer than an ordinary action.
const UPDATE_RPC_TIMEOUT_MS = 15 * 60_000;

function runPostUpdateSkillSync(ctx: CliCommandContext): SkillSyncResult {
  try {
    const res = refreshDeployedSkills({
      runtimeDir: ctx.runtimeDir,
      homeDir: ctx.options.homeDir,
      sourceDir: ctx.options.skillsSourceDir,
      cwd: ctx.cwd,
      env: ctx.env,
      platform: ctx.options.platform,
    });
    if (refreshChangedSkills(res)) {
      // The startup check runs again at the next start, whatever its version (#359).
      clearSkillSyncedVersion(ctx.runtimeDir);
      clearReadyStamp(ctx.runtimeDir);
    }
    return {
      ok: res.ok,
      homeDir: res.homeDir,
      workspaceDir: res.workspaceDir,
      refreshed: res.refreshed,
      upToDate: res.upToDate,
      skippedSymlinks: res.skippedSymlinks,
      errors: res.errors,
      ...(res.backupFailure !== undefined ? { backupFailure: res.backupFailure } : {}),
    };
  } catch (err) {
    const homeDir = resolveSkillHomeDir({
      homeDir: ctx.options.homeDir,
      env: ctx.env,
      platform: ctx.options.platform,
    });
    return {
      ok: false,
      homeDir,
      workspaceDir: null,
      refreshed: [],
      upToDate: [],
      skippedSymlinks: [],
      errors: [
        {
          scope: "global",
          dir: homeDir,
          reason: formatSkillSyncError(err),
        },
      ],
    };
  }
}

function appendSkillSyncMarkdownLines(mdLines: string[], skillSync: SkillSyncResult): void {
  for (const entry of skillSync.refreshed) {
    mdLines.push(`Skill refreshed: ${entry.dir}`);
  }
  for (const entry of skillSync.skippedSymlinks) {
    mdLines.push(`Skill skipped (${entry.reason}): ${entry.dir}`);
  }
  for (const entry of skillSync.errors) {
    mdLines.push(`Skill sync warning (${entry.dir}): ${entry.reason}`);
  }
  if (skillSync.backupFailure !== undefined) {
    mdLines.push(`Skill sync warning: ${formatBackupFailureWarning(skillSync)}`);
  }
}

async function handleUpdateCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--check", "--cli", "--force"],
      strings: ["--proxy", "--mirror", "--source", "--engine-dir", "--engine-ref"],
    },
    "update",
  );

  const [
    {
      checkAndApplyUpdates,
      resolveEngineRef,
      resolveMirror,
      resolveReleaseSource,
      STATE_BOOTSTRAP_MISSING,
      STATE_UP_TO_DATE,
      waitUntilGitCodeServes,
    },
    { createCliGitCodeWaiter, retryWhileGitCodeNotReady },
    { checkCliRelease, formatCliReleaseCheck },
  ] = await Promise.all([
    import("@pob4agents/updater"),
    import("../gitcode_wait.js"),
    import("../release_check.js"),
  ]);
  const engineDirRaw = parsed.strings.get("--engine-dir");
  const engineRefRaw = parsed.strings.get("--engine-ref");
  if (engineRefRaw !== undefined) {
    resolveEngineRef(engineRefRaw);
  }
  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const checkOnly = parsed.booleans.get("--check") === true;
  const force = parsed.booleans.get("--force") === true;
  const gitcodeWait = createCliGitCodeWaiter(ctx);

  // `--cli` compares the CLI's own version with the release channel; it reads the
  // bucket manifest only and never boots, updates or locks the engine.
  if (parsed.booleans.get("--cli") === true) {
    if (engineRefRaw !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Option '--engine-ref' applies to PoB2 engine updates and cannot be combined with '--cli'.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (!checkOnly) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Option '--cli' is only valid with '--check'; run 'pob2 update --check --cli' to check the pob2 CLI version.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Without '--check', 'pob2 update' applies PoB2 engine updates instead.",
        },
      );
    }
    const release = await checkCliRelease({
      current: ctx.version,
      offline: isOffline,
      fetcher: ctx.options.fetcher,
      proxy: parsed.strings.get("--proxy"),
      mirror: parsed.strings.get("--mirror"),
      source: parsed.strings.get("--source"),
      env: ctx.env,
      gitcodeWait,
    });
    return emitCommandOutput(
      ctx,
      { cli: release, ...(isOffline ? { offline: true } : {}) },
      formatCliReleaseCheck(release, isOffline),
    );
  }
  const daemonOptions = {
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    platform: ctx.options.platform,
    autoStart: false,
    timeoutMs: UPDATE_RPC_TIMEOUT_MS,
  };

  // A running daemon has the engine loaded: let it stop its engines, swap
  // the files and drop its cached game data, as the oracle does.
  const viaDaemon =
    !checkOnly &&
    !isOffline &&
    engineDirRaw === undefined &&
    (await hasRunningDaemon(daemonOptions));
  const snap: Readonly<Record<string, unknown>> = viaDaemon
    ? await retryWhileGitCodeNotReady(
        () =>
          callDaemon(
            "update",
            {
              force,
              // Explicit, so a daemon started with --offline still goes online.
              offline: false,
              proxy: resolveProxy(parsed.strings.get("--proxy"), ctx.env),
              mirror: resolveMirror(parsed.strings.get("--mirror"), ctx.env),
              source: resolveReleaseSource(parsed.strings.get("--source"), ctx.env),
              ...(engineRefRaw !== undefined ? { engine_ref: engineRefRaw } : {}),
            },
            daemonOptions,
          ),
        (url) =>
          waitUntilGitCodeServes(url, gitcodeWait, {
            fetcher: ctx.options.fetcher,
            proxy: parsed.strings.get("--proxy"),
            env: ctx.env,
          }),
      )
    : {
        ...(await checkAndApplyUpdates({
          runtimeDir: ctx.runtimeDir,
          engineDir: engineDirRaw !== undefined ? path.resolve(ctx.cwd, engineDirRaw) : undefined,
          checkOnly,
          force,
          offline: isOffline,
          proxy: parsed.strings.get("--proxy"),
          mirror: parsed.strings.get("--mirror"),
          source: parsed.strings.get("--source"),
          engineRef: engineRefRaw,
          useReleaseBundles: engineRefRaw === undefined,
          fetcher: ctx.options.fetcher,
          publicKeys: ctx.options.publicKeys,
          platform: ctx.options.platform,
          env: ctx.env,
          gitcodeWait,
        })),
      };

  const skillSync = checkOnly || isOffline ? undefined : runPostUpdateSkillSync(ctx);

  const downgradeBlocked = snap.engineDowngradeBlocked === true;
  const skipReason =
    typeof snap.engineUpdateSkippedReason === "string" &&
    snap.engineUpdateSkippedReason.trim().length > 0
      ? snap.engineUpdateSkippedReason.trim()
      : null;
  // "up_to_date" with a pending update means nothing was installed: --check never installs, and
  // an update that cannot take the engine lock steps aside. The state alone would hide both.
  const updatePending = snap.state === STATE_UP_TO_DATE && snap.updateAvailable === true;
  const updateSkipped =
    updatePending && typeof snap.updateSkipped === "string" && snap.updateSkipped.trim().length > 0
      ? snap.updateSkipped.trim()
      : null;
  const summaryLine = [
    `PoB2 update: state=${String(snap.state)}`,
    ...(updatePending ? ["update=available"] : []),
    ...(downgradeBlocked ? ["engine=downgrade-blocked"] : []),
    `local=${String(snap.localPobVersion ?? "none")} remote=${String(snap.remotePobVersion ?? "unknown")}`,
    `engineDir=${String(snap.engineDir)}`,
  ].join(" | ");
  const userHint =
    typeof snap.userHint === "string" && snap.userHint.trim().length > 0
      ? snap.userHint.trim()
      : snap.state === STATE_BOOTSTRAP_MISSING
        ? "No runnable PoB2 slim engine found. Run `pob2 bootstrap` (add `--source gitcode` in China/domestic networks)."
        : updateSkipped !== null
          ? "The update was not installed. Clear the cause above, then run `pob2 update` again."
          : updatePending
            ? "An update is available. Run `pob2 update` to install it."
            : null;
  const mdLines = [summaryLine];
  if (updateSkipped !== null) {
    mdLines.push(`Note: Update skipped: ${updateSkipped}`);
  }
  if (downgradeBlocked && skipReason !== null) {
    mdLines.push(`Note: ${skipReason}`);
  }
  if (userHint !== null) {
    mdLines.push(`Hint: ${userHint}`);
  }
  if (skillSync !== undefined) {
    appendSkillSyncMarkdownLines(mdLines, skillSync);
  }
  const md = mdLines.join("\n");
  return emitCommandOutput(ctx, { ...snap, ...(skillSync !== undefined ? { skillSync } : {}) }, md);
}

async function handleStatusCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--no-start"],
      strings: ["--runtime-dir", "--engine-dir"],
    },
    "status",
  );

  const noStart = parsed.booleans.get("--no-start") === true;
  const rtOverride = parsed.strings.get("--runtime-dir");
  const engOverride = parsed.strings.get("--engine-dir");

  const effectiveRtDir =
    rtOverride !== undefined ? path.resolve(ctx.cwd, rtOverride) : ctx.runtimeDir;
  const statusPayload = await getDaemonStatus({
    runtimeDir: effectiveRtDir,
    engineDir: engOverride !== undefined ? path.resolve(ctx.cwd, engOverride) : undefined,
    autoStart: !noStart,
    env: ctx.env,
    platform: ctx.options.platform,
  });

  const aliveLabel =
    statusPayload.alive !== true
      ? "stopped"
      : statusPayload.compatible === false
        ? `running another version: cli ${String(statusPayload.cliVersion ?? "unknown")}, replaced on next start`
        : "running";
  const effectiveEngDir =
    typeof statusPayload.engineDir === "string" && statusPayload.engineDir.trim().length > 0
      ? statusPayload.engineDir
      : engOverride !== undefined
        ? path.resolve(ctx.cwd, engOverride)
        : undefined;
  const { detectLocalVersions, loadUpdateState } = await import("@pob4agents/updater");
  const updateState = loadUpdateState(effectiveRtDir, ctx.env);
  const localVers = detectLocalVersions(effectiveEngDir, effectiveRtDir, { env: ctx.env });
  const upstreamCommit =
    (typeof statusPayload.upstreamCommit === "string" && statusPayload.upstreamCommit.trim()) ||
    (typeof localVers.upstreamCommit === "string" && localVers.upstreamCommit.trim()) ||
    (typeof updateState.upstreamCommit === "string" && updateState.upstreamCommit.trim()) ||
    "";
  const downgradeBlocked =
    statusPayload.engineDowngradeBlocked === true || updateState.engineDowngradeBlocked === true;
  const skipReason =
    (typeof statusPayload.engineUpdateSkippedReason === "string" &&
      statusPayload.engineUpdateSkippedReason.trim()) ||
    (typeof updateState.engineUpdateSkippedReason === "string" &&
      updateState.engineUpdateSkippedReason.trim()) ||
    "";
  const pinLineParts: string[] = [];
  if (upstreamCommit.length > 0) {
    pinLineParts.push(`upstreamCommit=${upstreamCommit.slice(0, 12)}`);
  }
  if (downgradeBlocked) {
    pinLineParts.push(
      skipReason.length > 0
        ? `engineDowngradeBlocked=true (${skipReason})`
        : "engineDowngradeBlocked=true",
    );
  }
  const mdLines = [
    `## PoB2 Daemon Status (${aliveLabel}, pid=${String(statusPayload.pid ?? "none")})`,
    `- State file: ${String(statusPayload.stateFile ?? "")}`,
    `- Engine dir: ${String(statusPayload.engineDir ?? "")}`,
    `- Win Lua Host: ${String(statusPayload.winLuaHost ?? false)}`,
  ];
  if (pinLineParts.length > 0) {
    mdLines.push(`- Engine pin: ${pinLineParts.join(" | ")}`);
  }
  const md = mdLines.join("\n");
  emitCommandOutput(ctx, statusPayload, md);
  if (noStart && statusPayload.alive !== true) {
    return EXIT_CODES.ENGINE_UNAVAILABLE;
  }
  return EXIT_CODES.OK;
}

async function handleStopCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      strings: ["--runtime-dir"],
    },
    "stop",
  );

  const rtOverride = parsed.strings.get("--runtime-dir");
  const res = await stopDaemon({
    runtimeDir: rtOverride !== undefined ? path.resolve(ctx.cwd, rtOverride) : ctx.runtimeDir,
    env: ctx.env,
    platform: ctx.options.platform,
  });

  const md = res.stopped === true ? "PoB2 daemon stopped." : "PoB2 daemon was not running.";
  return emitCommandOutput(ctx, res, md);
}

async function runDaemonCommand(
  ctx: CliCommandContext,
  defaultForeground: boolean,
): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--foreground", "--skip-update-check", "--warm-engine"],
      strings: [
        "--runtime-dir",
        "--engine-dir",
        "--pob-dir",
        "--lua-dir",
        "--data-dir",
        "--host",
        "--port",
      ],
    },
    defaultForeground ? "serve" : "_daemon",
  );

  const rtRaw = parsed.strings.get("--runtime-dir");
  const engRaw = parsed.strings.get("--engine-dir") ?? parsed.strings.get("--pob-dir");
  const luaRaw = parsed.strings.get("--lua-dir");
  const dataRaw = parsed.strings.get("--data-dir");
  const port = parseIntFlag(parsed.strings.get("--port"), "--port", { min: 0, max: 65535 });
  const isForeground = defaultForeground || parsed.booleans.get("--foreground") === true;

  const warmEngine = parsed.booleans.get("--warm-engine") === true;
  await runDaemonUntilStopped({
    runtimeDir: rtRaw !== undefined ? path.resolve(ctx.cwd, rtRaw) : ctx.runtimeDir,
    engineDir: engRaw !== undefined ? path.resolve(ctx.cwd, engRaw) : undefined,
    luaDir: luaRaw !== undefined ? path.resolve(ctx.cwd, luaRaw) : undefined,
    dataDir: dataRaw !== undefined ? path.resolve(ctx.cwd, dataRaw) : undefined,
    host: parsed.strings.get("--host"),
    port,
    disableGlobalIdle: isForeground,
    offline: ctx.flags.offline,
    env: ctx.env,
    platform: ctx.options.platform,
    warmMainWorker: warmEngine,
    prewarmMainWorker: !isForeground && !warmEngine,
    announceStderr: isForeground ? ctx.io.stderr : undefined,
  });

  return EXIT_CODES.OK;
}

export function registerLifecycleCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "bootstrap",
    summary: "Install or seed the headless PoB2 Slim LuaJIT engine.",
    usage:
      "[--from-dir <dir>] [--target-dir <dir>] [--proxy <url>] [--mirror <url>] [--source <src>] [--engine-ref <branch>] [--force]",
    handler: handleBootstrapCommand,
  });

  registry.register({
    name: "update",
    summary:
      "Check for or apply PoB2 engine updates, or with '--check --cli' the CLI's own release.",
    usage:
      "[--check [--cli]] [--force] [--proxy <url>] [--mirror <url>] [--source <src>] [--engine-ref <branch>]",
    handler: handleUpdateCommand,
  });

  registry.register({
    name: "status",
    summary: "Show PoB2 daemon status, capabilities, and loaded build slots.",
    usage: "[--no-start] [--json]",
    handler: handleStatusCommand,
  });

  registry.register({
    name: "stop",
    summary: "Stop the running local PoB2 daemon cleanly.",
    usage: "[--json]",
    handler: handleStopCommand,
  });

  registry.register({
    name: "serve",
    summary: "Run the PoB2 headless HTTP daemon in the foreground.",
    usage: "[--runtime-dir <dir>] [--engine-dir <dir>] [--lua-dir <dir>] [--port <n>]",
    handler: (ctx) => runDaemonCommand(ctx, true),
  });

  registry.register({
    name: "_daemon",
    summary: "Internal hidden persistent daemon entrypoint.",
    usage: "--runtime-dir <dir> [--engine-dir <dir>] [--lua-dir <dir>] [--port <n>]",
    hidden: true,
    handler: (ctx) => runDaemonCommand(ctx, false),
  });
}
