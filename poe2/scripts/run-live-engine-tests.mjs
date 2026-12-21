// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_POE2_ROOT = path.resolve(__dirname, "..");

const LIVE_ENGINE_SYMBOL_RE =
  /\b(?:hasRealEngine|canRunLua|LIVE_ENGINE_DIR|liveEngineDir|resolveRealEngine|findRealEngine|findLiveEngine)\b/;
const ENV_ENGINE_DIR_RE =
  /process\.env(?:\.POB2_ENGINE_DIR|\[\s*["']POB2_ENGINE_DIR["']\s*\]|\[\s*POB2_ENV_KEYS\.ENGINE_DIR\s*\])/;
const SKIP_OR_EARLY_RETURN_RE = /(?:skip\s*:|\bt\.skip\b|return\s*;)/;
const RESOLVE_ENGINE_ROOT_RE = /resolveEngineRoot\s*\(/;
const EXISTS_GUARD_RE = /(?:skip\s*:|\bt\.skip\b|if\s*\(\s*!fs\.existsSync)/;

function walkTestFiles(dir, out) {
  if (!fs.existsSync(dir)) {
    return;
  }
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTestFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
}

export function isLiveEngineTestSource(sourceText) {
  if (LIVE_ENGINE_SYMBOL_RE.test(sourceText)) {
    return true;
  }
  if (ENV_ENGINE_DIR_RE.test(sourceText) && SKIP_OR_EARLY_RETURN_RE.test(sourceText)) {
    return true;
  }
  if (RESOLVE_ENGINE_ROOT_RE.test(sourceText) && EXISTS_GUARD_RE.test(sourceText)) {
    return true;
  }
  return false;
}

export function sourceTestToDistJs(relPosixTsPath) {
  const parts = relPosixTsPath.split("/");
  if (parts.length < 4 || parts[2] !== "test" || !relPosixTsPath.endsWith(".test.ts")) {
    throw new Error(`Unexpected workspace test path layout: ${relPosixTsPath}`);
  }
  const rest = parts.slice(3).join("/").replace(/\.test\.ts$/, ".test.js");
  return `${parts[0]}/${parts[1]}/dist/test/${rest}`;
}

export function discoverLiveEngineTests(poe2Root = DEFAULT_POE2_ROOT, options = {}) {
  const excludeSet = new Set(
    (options.exclude ?? []).map((item) => item.trim().replaceAll("\\", "/")).filter(Boolean),
  );
  const discovered = [];
  for (const group of ["packages", "apps"]) {
    const groupDir = path.join(poe2Root, group);
    if (!fs.existsSync(groupDir)) {
      continue;
    }
    const pkgDirs = fs
      .readdirSync(groupDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const pkg of pkgDirs) {
      const testDir = path.join(groupDir, pkg.name, "test");
      const files = [];
      walkTestFiles(testDir, files);
      for (const filePath of files) {
        const relTs = path.relative(poe2Root, filePath).replaceAll("\\", "/");
        const content = fs.readFileSync(filePath, "utf8");
        if (!isLiveEngineTestSource(content)) {
          continue;
        }
        const relJs = sourceTestToDistJs(relTs);
        const baseTs = path.posix.basename(relTs);
        const baseJs = path.posix.basename(relJs);
        if (
          excludeSet.has(relTs) ||
          excludeSet.has(relJs) ||
          excludeSet.has(baseTs) ||
          excludeSet.has(baseJs)
        ) {
          continue;
        }
        discovered.push({ relTs, relJs });
      }
    }
  }
  return discovered;
}

export function parseTapSummary(tapText) {
  const readCount = (label) => {
    const m = new RegExp(`^# ${label} (\\d+)\\r?$`, "m").exec(tapText);
    return m?.[1] !== undefined ? Number.parseInt(m[1], 10) : -1;
  };
  return {
    tests: readCount("tests"),
    suites: readCount("suites"),
    pass: readCount("pass"),
    fail: readCount("fail"),
    cancelled: readCount("cancelled"),
    skipped: readCount("skipped"),
    todo: readCount("todo"),
  };
}

function parseCliArgs(argv) {
  const opts = {
    list: false,
    selfTest: false,
    requireZeroSkips: false,
    allowFailure: false,
    noStdout: false,
    tapOut: null,
    exclude: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--list") {
      opts.list = true;
    } else if (arg === "--self-test") {
      opts.selfTest = true;
    } else if (arg === "--require-zero-skips") {
      opts.requireZeroSkips = true;
    } else if (arg === "--allow-failure") {
      opts.allowFailure = true;
    } else if (arg === "--no-stdout") {
      opts.noStdout = true;
    } else if (arg === "--exclude") {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) {
        throw new Error("Missing value for --exclude");
      }
      opts.exclude.push(val);
      i += 1;
    } else if (arg === "--tap-out") {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) {
        throw new Error("Missing value for --tap-out");
      }
      opts.tapOut = val;
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function runSelfTest() {
  const all = discoverLiveEngineTests(DEFAULT_POE2_ROOT);
  assert.ok(all.length >= 44, `Expected >= 44 discovered live-engine test files, got ${all.length}`);
  const rels = new Set(all.map((entry) => entry.relJs));
  for (const required of [
    "packages/lua-bridge/dist/test/live_engine_rpcs.test.js",
    "packages/lua-bridge/dist/test/live_engine_locale_and_gemling.test.js",
    "packages/lua-bridge/dist/test/switchable_tree_nodes.test.js",
    "packages/game-store/dist/test/gem_obtainability.test.js",
    "packages/analyzer/dist/test/item_skill_carry_shield.test.js",
    "packages/build-import/dist/test/wegame_engine_coverage_gate.test.js",
    "apps/cli/dist/test/split_personality_1_0_live_engine.test.js",
    "apps/cli/dist/test/class_i18n_1_0_live_engine.test.js",
  ]) {
    assert.equal(rels.has(required), true, `Expected ${required} in auto-discovered live tests`);
  }

  const filtered = discoverLiveEngineTests(DEFAULT_POE2_ROOT, {
    exclude: ["wegame_engine_coverage_gate.test.js"],
  });
  assert.equal(filtered.length, all.length - 1);
  assert.equal(
    filtered.some((entry) => entry.relJs.endsWith("wegame_engine_coverage_gate.test.js")),
    false,
  );

  const summary = parseTapSummary(
    "TAP version 13\r\n# tests 120\r\n# suites 46\r\n# pass 120\r\n# fail 0\r\n# cancelled 0\r\n# skipped 0\r\n# todo 0\r\n",
  );
  assert.deepEqual(summary, {
    tests: 120,
    suites: 46,
    pass: 120,
    fail: 0,
    cancelled: 0,
    skipped: 0,
    todo: 0,
  });

  console.log(
    `run-live-engine-tests self-test OK: discovered ${all.length} live-engine test files (${filtered.length} without wegame_engine_coverage_gate).`,
  );
}

async function runNodeTests(testFiles, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", ...testFiles], {
      cwd: DEFAULT_POE2_ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks = [];
    child.stdout.on("data", (chunk) => {
      stdoutChunks.push(chunk);
      if (!options.noStdout) {
        process.stdout.write(chunk);
      }
    });
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      const tapText = Buffer.concat(stdoutChunks).toString("utf8");
      if (options.tapOut !== null) {
        fs.mkdirSync(path.dirname(path.resolve(options.tapOut)), { recursive: true });
        fs.writeFileSync(options.tapOut, tapText, "utf8");
      }
      resolve({ exitCode: code ?? (signal ? 1 : 0), tapText });
    });
  });
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.selfTest) {
    runSelfTest();
    return 0;
  }

  const discovered = discoverLiveEngineTests(DEFAULT_POE2_ROOT, { exclude: opts.exclude });
  if (discovered.length === 0) {
    console.error("No live-engine test files discovered.");
    return 1;
  }
  if (opts.list) {
    for (const entry of discovered) {
      console.log(entry.relJs);
    }
    return 0;
  }

  const missingCompiled = discovered.filter(
    (entry) => !fs.existsSync(path.join(DEFAULT_POE2_ROOT, entry.relJs)),
  );
  if (missingCompiled.length > 0) {
    console.error(
      `Missing ${missingCompiled.length} compiled live-engine test file(s); run 'pnpm typecheck' first:\n${missingCompiled.map((e) => `  - ${e.relJs}`).join("\n")}`,
    );
    return 1;
  }

  const jsFiles = discovered.map((entry) => entry.relJs);
  if (!opts.noStdout) {
    console.log(`Discovered ${jsFiles.length} live-engine test files.`);
  }
  const { exitCode, tapText } = await runNodeTests(jsFiles, opts);
  const summary = parseTapSummary(tapText);
  if (!opts.noStdout) {
    console.log(
      `Live PoB2 engine summary (${jsFiles.length} files): pass=${summary.pass}, fail=${summary.fail}, skipped=${summary.skipped}, cancelled=${summary.cancelled}`,
    );
  }
  if (opts.requireZeroSkips) {
    if (
      exitCode !== 0 ||
      !(summary.pass >= 1) ||
      summary.fail !== 0 ||
      summary.skipped !== 0 ||
      summary.cancelled > 0
    ) {
      console.error(
        `Live engine gate failed: expected exitCode=0, pass>=1, fail=0, skipped=0, cancelled=0; got exitCode=${exitCode}, pass=${summary.pass}, fail=${summary.fail}, skipped=${summary.skipped}, cancelled=${summary.cancelled}`,
      );
      return 1;
    }
    return 0;
  }
  return opts.allowFailure ? 0 : exitCode;
}

if (import.meta.main) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
