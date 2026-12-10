// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  compareStatMaps,
  discoverBuildFiles,
  formatMarkdownSummary,
  loadBuildCodeFromFile,
  percentile,
} from "./metrics.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(HERE, "..", "..");

function requireFlagValue(argv, index, flag) {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("--")) {
    throw new Error(`Option '${flag}' requires a value.`);
  }
  return next;
}

function parseCliArgs(argv) {
  const opts = {
    tsEntry: process.env.POB2_TS_ENGINE_ENTRY,
    snapshotsDir: process.env.POB2_TS_SNAPSHOTS_DIR,
    dbPath: process.env.POB2_TS_DB_PATH,
    dbEntry: process.env.POB2_TS_DB_ENTRY,
    luaEngineDir: process.env.POB2_ENGINE_DIR,
    buildsDir: undefined,
    buildFiles: [],
    hotRuns: 5,
    compareBeyondUpstream: false,
    skipLua: false,
    outPath: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--ts-entry") {
      opts.tsEntry = requireFlagValue(argv, i, arg);
      i += 1;
    } else if (arg === "--snapshots-dir") {
      opts.snapshotsDir = requireFlagValue(argv, i, arg);
      i += 1;
    } else if (arg === "--db-path") {
      opts.dbPath = requireFlagValue(argv, i, arg);
      i += 1;
    } else if (arg === "--db-entry") {
      opts.dbEntry = requireFlagValue(argv, i, arg);
      i += 1;
    } else if (arg === "--lua-engine-dir") {
      opts.luaEngineDir = requireFlagValue(argv, i, arg);
      i += 1;
    } else if (arg === "--builds-dir") {
      opts.buildsDir = requireFlagValue(argv, i, arg);
      i += 1;
    } else if (arg === "--build") {
      opts.buildFiles.push(requireFlagValue(argv, i, arg));
      i += 1;
    } else if (arg === "--hot-runs") {
      const raw = requireFlagValue(argv, i, arg);
      const parsed = Number.parseInt(raw, 10);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed) || parsed < 1) {
        throw new Error(`Option '--hot-runs' must be a positive integer, got '${raw}'.`);
      }
      opts.hotRuns = parsed;
      i += 1;
    } else if (arg === "--compare-beyond-upstream") {
      opts.compareBeyondUpstream = true;
    } else if (arg === "--skip-lua") {
      opts.skipLua = true;
    } else if (arg === "--out") {
      opts.outPath = requireFlagValue(argv, i, arg);
      i += 1;
    } else {
      throw new Error(`Unknown CLI argument '${arg}'.`);
    }
  }
  return opts;
}

function defaultLuaEngineDir() {
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const winCandidate = path.join(localAppData, "pob4agents2", "engine");
    if (fs.existsSync(winCandidate)) return winCandidate;
  }
  const home = os.homedir();
  const xdg = process.env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const posixCandidate = path.join(xdg, "pob4agents2", "engine");
  return fs.existsSync(posixCandidate) ? posixCandidate : undefined;
}

async function runSingleEnginePass(client, code, hotRuns, withNodePower, isTs) {
  const tImp0 = performance.now();
  const impRes = await client.call("import_code", { code, mode: "replace" });
  const tImp1 = performance.now();

  const statsRes = await client.call("get_stats", {});
  const tFirstEval = performance.now();

  // Repeated evaluate on the same immutable handle hits @pob2/engine's internal WeakMap cache.
  const memoizedHotTimes = [];
  for (let i = 0; i < hotRuns; i += 1) {
    const t0 = performance.now();
    if (isTs) {
      await client.callRaw("ts_evaluate", {
        mode: "MAIN",
        stage: "final",
        partial: true,
        breakdowns: false,
      });
    } else {
      await client.call("get_stats", {});
    }
    memoizedHotTimes.push(performance.now() - t0);
  }
  memoizedHotTimes.sort((a, b) => a - b);

  // Measure CoW what-if (level toggle + fresh uncached recalculation + rollback).
  const info = await client.call("get_build_info", {});
  const curLevel = typeof info.level === "number" ? info.level : 90;
  const targetLevel = curLevel < 100 ? curLevel + 1 : curLevel - 1;
  const tWi0 = performance.now();
  const snap = await client.call("cow_snapshot", { isolateDerivedStats: ["Tribute", "Devotion"] });
  await client.call("set_build_field", { field: "level", value: targetLevel });
  const tRecomp0 = performance.now();
  await client.call("get_stats", {});
  const tRecomp1 = performance.now();
  if (typeof snap.snapId === "string" && snap.snapId.length > 0) {
    await client.call("cow_restore", {
      snapId: snap.snapId,
      clearDerivedStats: ["Tribute", "Devotion"],
      drop: true,
    });
  }
  const tWi1 = performance.now();

  let nodePowerMs = null;
  let nodePowerCount = 0;
  if (withNodePower) {
    const tNp0 = performance.now();
    try {
      const np = await client.call("node_power", { maxDepth: 2 }, 60_000);
      nodePowerMs = Number((performance.now() - tNp0).toFixed(2));
      nodePowerCount = Array.isArray(np.report) ? np.report.length : 0;
    } catch {
      nodePowerMs = null;
    }
  }

  let redTextCount = 0;
  try {
    const rt = await client.call("red_text_probe", {});
    const items = Array.isArray(rt.items) ? rt.items.length : 0;
    const passives = Array.isArray(rt.passives) ? rt.passives.length : 0;
    redTextCount = items + passives;
  } catch {
    redTextCount = 0;
  }

  return {
    stats: statsRes.stats && typeof statsRes.stats === "object" ? statsRes.stats : {},
    notPorted: statsRes.notPorted ?? null,
    unparsedCount: Array.isArray(impRes.unparsedLines) ? impRes.unparsedLines.length : redTextCount,
    beyondUpstreamCount: Array.isArray(impRes.beyondUpstream) ? impRes.beyondUpstream.length : 0,
    redTextCount,
    timings: {
      coldEvalMs: Number((tFirstEval - tImp0).toFixed(2)),
      importMs: Number((tImp1 - tImp0).toFixed(2)),
      firstEvalMs: Number((tFirstEval - tImp1).toFixed(2)),
      memoizedHotEvalP50Ms: percentile(memoizedHotTimes, 50),
      memoizedHotEvalP95Ms: percentile(memoizedHotTimes, 95),
      uncachedRecomputeMs: Number((tRecomp1 - tRecomp0).toFixed(2)),
      whatIfMs: Number((tWi1 - tWi0).toFixed(2)),
      nodePowerMs,
      nodePowerCount,
    },
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const coreMod = await import(
    pathToFileURL(path.join(POE2_ROOT, "packages", "core", "dist", "src", "index.js")).href
  );
  const bridgeMod = await import(
    pathToFileURL(path.join(POE2_ROOT, "packages", "lua-bridge", "dist", "src", "index.js")).href
  );

  const files = discoverBuildFiles(opts.buildsDir, opts.buildFiles);
  if (files.length === 0) {
    throw new Error("No build fixtures provided. Pass --builds-dir <dir> or --build <file>.");
  }

  const tsConfig = bridgeMod.resolveTsEngineConfig({
    engineEntry: opts.tsEntry,
    snapshotsDir: opts.snapshotsDir,
    dbPath: opts.dbPath,
    dbEntry: opts.dbEntry,
    beyondUpstream: false,
  });

  const startRss = Number((process.memoryUsage().rss / 1048576).toFixed(1));
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bench-"));
  const luaDir = opts.skipLua ? undefined : (opts.luaEngineDir ?? defaultLuaEngineDir());
  const useLua = !opts.skipLua && luaDir !== undefined && bridgeMod.isValidEngineDir(luaDir);

  const tsClient = new bridgeMod.TsEngineClient({ slotName: "bench-ts", config: tsConfig });
  const tsBeyondClient = opts.compareBeyondUpstream
    ? new bridgeMod.TsEngineClient({
        slotName: "bench-ts-beyond",
        config: { ...tsConfig, beyondUpstream: true },
      })
    : null;
  const luaClient = useLua
    ? new bridgeMod.BridgeClient({
        slotName: "bench-lua",
        engineDir: luaDir,
        runtimeDir,
        assetsDir: path.join(POE2_ROOT, "assets"),
        cliEntryArgs: [path.join(POE2_ROOT, "apps", "cli", "dist", "src", "cli", "index.js")],
      })
    : null;

  const coldStartMs = { lua: null, ts: null };
  const buildReports = [];

  try {
    for (let i = 0; i < files.length; i += 1) {
      const fixture = loadBuildCodeFromFile(files[i], coreMod.xmlToShareCode);
      const tsPass = await runSingleEnginePass(tsClient, fixture.code, opts.hotRuns, i === 0, true);
      if (i === 0) coldStartMs.ts = tsPass.timings.coldEvalMs;

      let beyondDiff = null;
      if (tsBeyondClient !== null) {
        const beyondPass = await runSingleEnginePass(tsBeyondClient, fixture.code, 1, false, true);
        beyondDiff = {
          beyondUpstreamLines: beyondPass.beyondUpstreamCount,
          deltaVsFaithful: compareStatMaps(tsPass.stats, beyondPass.stats),
        };
      }

      let luaPass = null;
      if (luaClient !== null) {
        luaPass = await runSingleEnginePass(luaClient, fixture.code, opts.hotRuns, i === 0, false);
        if (i === 0) coldStartMs.lua = luaPass.timings.coldEvalMs;
      }

      buildReports.push({
        name: fixture.name,
        parity:
          luaPass !== null
            ? compareStatMaps(luaPass.stats, tsPass.stats)
            : { compared: 0, matched: 0, maxRelErr: 0, rows: [] },
        tsTimings: tsPass.timings,
        luaTimings: luaPass?.timings ?? null,
        coverage: {
          tsNotPorted: tsPass.notPorted ? JSON.stringify(tsPass.notPorted) : null,
          tsUnparsedCount: tsPass.unparsedCount,
          luaRedTextCount: luaPass?.redTextCount ?? null,
        },
        ...(beyondDiff !== null ? { beyondUpstreamComparison: beyondDiff } : {}),
      });
    }

    const afterTsRss = Number((process.memoryUsage().rss / 1048576).toFixed(1));
    const report = {
      tsConfig: {
        dataSource: tsConfig.dataSource,
        beyondUpstream: tsConfig.beyondUpstream,
      },
      luaEnabled: useLua,
      coldStartMs,
      rssMiB: {
        start: startRss,
        afterTs: afterTsRss,
        delta: Number((afterTsRss - startRss).toFixed(1)),
      },
      builds: buildReports,
    };

    if (opts.outPath) {
      fs.writeFileSync(path.resolve(opts.outPath), JSON.stringify(report, null, 2), "utf8");
    }
    console.log(formatMarkdownSummary(report));
    console.log("\nJSON_REPORT_START");
    console.log(JSON.stringify(report));
  } finally {
    await tsClient.close();
    if (tsBeyondClient !== null) await tsBeyondClient.close();
    if (luaClient !== null) await luaClient.close();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
}

await main();
