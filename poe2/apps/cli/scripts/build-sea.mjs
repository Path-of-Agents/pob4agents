// SPDX-License-Identifier: GPL-3.0-only
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveKoffiAddonPath, SEA_LUA_WORKER_ASSET_KEY } from "@pob4agents/lua-bridge";
import { build } from "esbuild";
import { inject } from "postject";
import {
  REQUIRED_SSOT_DATA_FILES,
  REQUIRED_SSOT_LUA_FILES,
  REQUIRED_SSOT_TRADE2_META_FILES,
  SSOT_TRADE2_META_SUBDIR,
  SSOT_WAYSTONE_BRICKS_FILE,
} from "../src/assets/ssot_required.ts";
import {
  assertSeaDir,
  emptySeaDir,
  expectedSeaFiles,
  renderSeaFileList,
  SEA_BUILD_SCRATCH,
  SEA_DEFAULT_DIR,
  SEA_FILE_LIST_NAME,
} from "./sea-file-set.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(APP_ROOT, "..", "..");
const SEA_MANIFEST_PATH = path.join(APP_ROOT, "sea-assets.json");

function parseCliArgs(argv) {
  let outDir = SEA_DEFAULT_DIR;
  let posixRuntimeDir = (process.env.POB2_BUNDLE_RUNTIME ?? "").trim() || undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out-dir" && argv[i + 1]) {
      outDir = path.resolve(argv[++i]);
    } else if (arg?.startsWith("--out-dir=")) {
      outDir = path.resolve(arg.slice("--out-dir=".length));
    } else if ((arg === "--posix-runtime" || arg === "--posix-runtime-dir") && argv[i + 1]) {
      posixRuntimeDir = path.resolve(argv[++i]);
    } else if (arg?.startsWith("--posix-runtime=")) {
      posixRuntimeDir = path.resolve(arg.slice("--posix-runtime=".length));
    } else if (arg?.startsWith("--posix-runtime-dir=")) {
      posixRuntimeDir = path.resolve(arg.slice("--posix-runtime-dir=".length));
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/build-sea.mjs [--out-dir <dir>] [--posix-runtime <dir>]\n",
      );
      process.exit(0);
    } else if (arg !== undefined) {
      throw new Error(`Unknown build-sea option: ${arg}`);
    }
  }

  return { outDir, posixRuntimeDir };
}

function loadSeaManifest() {
  const raw = JSON.parse(fs.readFileSync(SEA_MANIFEST_PATH, "utf8"));
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.skills)) {
    throw new Error(`Invalid sea-assets.json manifest at ${SEA_MANIFEST_PATH}`);
  }
  const skills = raw.skills.filter((item) => typeof item === "string" && item.length > 0);
  const ssot = raw.ssot && typeof raw.ssot === "object" ? raw.ssot : {};
  return { skills, ssot };
}

function copyFilteredDir(srcDir, destDir, ssotRoot, predicate, recursive = false) {
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    throw new Error(`Missing required SSOT source directory: ${srcDir}`);
  }
  fs.mkdirSync(destDir, { recursive: true });
  const copied = [];
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const srcAbs = path.join(srcDir, entry.name);
    const destAbs = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      if (recursive) {
        copied.push(...copyFilteredDir(srcAbs, destAbs, ssotRoot, predicate, true));
      }
      continue;
    }
    if (entry.isFile() && predicate(entry.name)) {
      fs.copyFileSync(srcAbs, destAbs);
      copied.push(path.relative(ssotRoot, destAbs).replace(/\\/g, "/"));
    }
  }
  return copied;
}

function stageSsotRuntimeAssets(ssotCfg, ssotDist) {
  fs.mkdirSync(ssotDist, { recursive: true });

  // 1. Lua scripts: assets/lua/*.lua -> <outDir>/assets/ssot/lua/
  const luaRel = typeof ssotCfg.lua === "string" ? ssotCfg.lua : "assets/lua";
  const luaSrc = path.join(REPO_ROOT, ...luaRel.split("/"));
  const luaDest = path.join(ssotDist, "lua");
  const luaFiles = copyFilteredDir(luaSrc, luaDest, ssotDist, (name) =>
    name.toLowerCase().endsWith(".lua"),
  );

  // 2. Data files: assets/data/**/*.{json,json.gz,lua.gz} + CHANGELOG.md -> <outDir>/assets/ssot/data/
  //    Recursive, so the Trade2 snapshots in data/trade2_meta/ ship with the rest of the data.
  const dataRel = typeof ssotCfg.data === "string" ? ssotCfg.data : "assets/data";
  const dataSrc = path.join(REPO_ROOT, ...dataRel.split("/"));
  const dataDest = path.join(ssotDist, "data");
  const dataFiles = copyFilteredDir(
    dataSrc,
    dataDest,
    ssotDist,
    (name) => {
      const low = name.toLowerCase();
      return (
        low.endsWith(".json") ||
        low.endsWith(".json.gz") ||
        low.endsWith(".lua.gz") ||
        name === "CHANGELOG.md"
      );
    },
    true,
  );

  // Mandatory post-staging completeness check.
  // The CLI's required lists, plus what only the SEA must ship: the bundles no health check
  // names and the data changelog.
  const requiredStaged = [
    ...REQUIRED_SSOT_LUA_FILES.map((f) => `lua/${f}`),
    ...REQUIRED_SSOT_DATA_FILES.map((f) => `data/${f}`),
    "data/mechanics_cookbook.json.gz",
    "data/poe2db_reference.json.gz",
    "data/craft_jackpot_whitelist.json",
    "data/CHANGELOG.md",
    `data/${SSOT_WAYSTONE_BRICKS_FILE}`,
    ...REQUIRED_SSOT_TRADE2_META_FILES.map((f) => `data/${SSOT_TRADE2_META_SUBDIR}/${f}`),
  ];
  const missingStaged = requiredStaged.filter(
    (rel) => !fs.existsSync(path.join(ssotDist, ...rel.split("/"))),
  );
  if (missingStaged.length > 0 || luaFiles.length === 0 || dataFiles.length === 0) {
    throw new Error(
      `Incomplete SEA SSOT asset staging under ${ssotDist}; missing: ${missingStaged.join(", ") || "empty asset group"}`,
    );
  }

  return {
    lua: luaFiles.length,
    data: dataFiles.length,
    totalFiles: luaFiles.length + dataFiles.length,
  };
}

function stageSeaAssets(seaDist) {
  const assetsDist = path.join(seaDist, "assets");
  const ssotDist = path.join(assetsDist, "ssot");
  fs.mkdirSync(assetsDist, { recursive: true });

  const seaAssetsMap = {};
  const bundledFiles = [];

  // Stage and register workspace-root skill/** SSOT (without copying into tracked folders)
  const manifest = loadSeaManifest();
  for (const relPosix of manifest.skills) {
    const srcAbs = path.join(REPO_ROOT, ...relPosix.split("/"));
    if (!fs.existsSync(srcAbs)) {
      throw new Error(`Missing repo-root SSOT skill asset: ${relPosix}`);
    }
    const stagedAbs = path.join(assetsDist, ...relPosix.split("/"));
    fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
    fs.copyFileSync(srcAbs, stagedAbs);
    seaAssetsMap[relPosix] = stagedAbs;
    bundledFiles.push(relPosix);
  }

  // The GPL text and attribution ship next to the binary, outside the blob, so they stay readable.
  for (const [src, name] of [
    [path.join(REPO_ROOT, "LICENSE"), "LICENSE"],
    [path.join(REPO_ROOT, "ATTRIBUTION.md"), "ATTRIBUTION.md"],
  ]) {
    if (!fs.existsSync(src)) {
      throw new Error(`build-sea: missing ${src}`);
    }
    fs.mkdirSync(seaDist, { recursive: true });
    fs.copyFileSync(src, path.join(seaDist, name));
  }

  // Stage and register SSOT CHANGELOG.md (preferring poe2/CHANGELOG.md, fallback poe2/assets/data/CHANGELOG.md)
  const rootChangelog = path.join(REPO_ROOT, "CHANGELOG.md");
  const assetChangelog = path.join(REPO_ROOT, "assets", "data", "CHANGELOG.md");
  const changelogSrc = fs.existsSync(rootChangelog) ? rootChangelog : assetChangelog;
  if (!fs.existsSync(changelogSrc)) {
    throw new Error(`build-sea: missing CHANGELOG.md at ${rootChangelog} or ${assetChangelog}`);
  }
  const stagedChangelog = path.join(assetsDist, "CHANGELOG.md");
  fs.copyFileSync(changelogSrc, stagedChangelog);
  seaAssetsMap["CHANGELOG.md"] = stagedChangelog;
  bundledFiles.push("CHANGELOG.md");

  // Stage the runtime SSOT assets (lua and data) into <outDir>/assets/ssot/
  const ssotSummary = stageSsotRuntimeAssets(manifest.ssot, ssotDist);

  return { seaAssetsMap, bundledFiles, ssotSummary };
}

function stagePosixRuntime(posixRuntimeDir, seaDist) {
  if (!posixRuntimeDir) {
    return null;
  }
  const srcRoot = path.resolve(posixRuntimeDir);
  const srcBin = path.join(srcRoot, "bin");
  // The stamp is part of a bundled runtime: without it the CLI takes the runtime for stale.
  const required = ["luajit", "lua-utf8.so", "runtime.stamp"];
  for (const name of required) {
    const srcFile = path.join(srcBin, name);
    if (!fs.existsSync(srcFile) || !fs.statSync(srcFile).isFile()) {
      throw new Error(`build-sea: missing POSIX runtime file ${srcFile}`);
    }
  }
  const destBin = path.join(seaDist, "runtime", "bin");
  fs.mkdirSync(destBin, { recursive: true });
  const staged = [];
  for (const name of required) {
    const srcFile = path.join(srcBin, name);
    const destFile = path.join(destBin, name);
    fs.copyFileSync(srcFile, destFile);
    if (process.platform !== "win32" && name !== "runtime.stamp") {
      fs.chmodSync(destFile, 0o755);
    }
    staged.push(`runtime/bin/${name}`);
  }
  return staged;
}

function locateKoffiNativeAddon() {
  const fromBridge = resolveKoffiAddonPath();
  if (fromBridge && fs.existsSync(fromBridge)) {
    return fromBridge;
  }
  const pkgName = `koffi-${process.platform}-${process.arch}`;
  const triplet = `${process.platform}_${process.arch}`;
  const pnpmDir = path.join(REPO_ROOT, "node_modules", ".pnpm");
  if (fs.existsSync(pnpmDir)) {
    const prefix = `@koromix+${pkgName}@`;
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (!entry.startsWith(prefix)) {
        continue;
      }
      const candidate = path.join(
        pnpmDir,
        entry,
        "node_modules",
        "@koromix",
        pkgName,
        triplet,
        "koffi.node",
      );
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

async function main() {
  const { outDir: seaDist, posixRuntimeDir } = parseCliArgs(process.argv.slice(2));
  const fileSet = {
    windows: process.platform === "win32",
    posixRuntime: posixRuntimeDir !== undefined,
  };
  // Computed before anything is removed: lists that cannot be read must not cost the last build.
  const fileList = renderSeaFileList(expectedSeaFiles(fileSet));
  // --out-dir can name any directory, so whether this one may be emptied is not decided here:
  // the file-set module knows the build's own directory and refuses what no build left.
  emptySeaDir(seaDist);
  // Written first, because the list is also what lets a later build empty this directory.
  fs.writeFileSync(path.join(seaDist, SEA_FILE_LIST_NAME), fileList, "utf8");

  const bundlePath = path.join(seaDist, SEA_BUILD_SCRATCH.bundle);
  const seaBlobPath = path.join(seaDist, SEA_BUILD_SCRATCH.blob);
  const seaConfigPath = path.join(seaDist, SEA_BUILD_SCRATCH.config);
  await build({
    entryPoints: [path.join(APP_ROOT, "src", "cli", "index.ts")],
    bundle: true,
    platform: "node",
    target: "node26",
    format: "cjs",
    minify: true,
    external: ["koffi"],
    // CommonJS has no import.meta. The CLI entry asks isRunningAsSea() before import.meta.main,
    // so in the SEA that branch is dead; defining it keeps esbuild from warning about it.
    define: { "import.meta.main": "false" },
    outfile: bundlePath,
  });

  // Only Windows loads lua51.dll through koffi, so only its file set has the addon. A Windows
  // build without it stops here, with the way to fix it, and not at the comparison below.
  if (fileSet.windows) {
    const koffiAddonSrc = locateKoffiNativeAddon();
    if (!koffiAddonSrc || !fs.existsSync(koffiAddonSrc)) {
      throw new Error(
        `Native koffi addon not found for ${process.platform}-${process.arch}. Run 'pnpm install' first.`,
      );
    }
    fs.copyFileSync(koffiAddonSrc, path.join(seaDist, "koffi.node"));
  }

  const { seaAssetsMap, bundledFiles, ssotSummary } = stageSeaAssets(seaDist);
  const posixRuntimeFiles = stagePosixRuntime(posixRuntimeDir, seaDist);

  // On Windows, build the self-contained in-process Lua worker bundle in an OS temp dir and embed
  // it ONLY inside the SEA blob (zero extra files emitted into dist/sea/). POSIX uses child-process
  // luajit replicas, so skipping the worker bundle on POSIX keeps POSIX SEA binaries lean.
  let workerScratchDir = null;
  let workerBundlePath = null;
  try {
    if (fileSet.windows) {
      workerScratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-sea-worker-"));
      workerBundlePath = path.join(workerScratchDir, SEA_LUA_WORKER_ASSET_KEY);
      await build({
        entryPoints: [
          path.join(REPO_ROOT, "packages", "lua-bridge", "src", "win", "lua_worker_entry.ts"),
        ],
        bundle: true,
        platform: "node",
        target: "node26",
        format: "cjs",
        minify: true,
        external: ["koffi"],
        define: { "import.meta.main": "false" },
        outfile: workerBundlePath,
      });
      seaAssetsMap[SEA_LUA_WORKER_ASSET_KEY] = workerBundlePath;
    }

    const seaConfig = {
      main: bundlePath,
      output: seaBlobPath,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: true,
      assets: seaAssetsMap,
    };
    fs.writeFileSync(seaConfigPath, `${JSON.stringify(seaConfig, null, 2)}\n`, "utf8");

    // V8 keys the code cache to its flags. A V8 flag in NODE_OPTIONS while the blob is made would be
    // baked into the cache, and every user without that flag would get "Code cache data rejected."
    // and a slower start on each run. The probe below runs under the same environment, with warnings
    // shown, so a rejected cache fails the build.
    const seaToolEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !["NODE_OPTIONS", "NODE_NO_WARNINGS"].includes(key.toUpperCase()),
      ),
    );
    execFileSync(process.execPath, ["--experimental-sea-config", seaConfigPath], {
      cwd: APP_ROOT,
      env: seaToolEnv,
      stdio: "inherit",
      windowsHide: true,
    });

    const exeName = process.platform === "win32" ? "pob2.exe" : "pob2";
    const exePath = path.join(seaDist, exeName);
    fs.copyFileSync(process.execPath, exePath);

    // macOS kills a Mach-O whose signature no longer matches its contents, and
    // Node only looks for the blob in the NODE_SEA segment there, so strip the
    // copied node signature, inject into that segment, then ad-hoc re-sign.
    const isMac = process.platform === "darwin";
    if (isMac) {
      execFileSync("codesign", ["--remove-signature", exePath], { stdio: "inherit" });
    }

    const blobData = fs.readFileSync(seaBlobPath);
    await inject(exePath, "NODE_SEA_BLOB", blobData, {
      sentinelFuse: "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
      overwrite: true,
      ...(isMac ? { machoSegmentName: "NODE_SEA" } : {}),
    });

    if (isMac) {
      execFileSync("codesign", ["--sign", "-", exePath], { stdio: "inherit" });
    } else if (process.platform !== "win32") {
      fs.chmodSync(exePath, 0o755);
    }

    // Remove intermediate SEA build files so dist/sea/ contains only shippable artifacts.
    fs.unlinkSync(seaBlobPath);
    fs.unlinkSync(seaConfigPath);
    fs.unlinkSync(bundlePath);

    const probeRun = spawnSync(exePath, ["--version", "--json"], {
      encoding: "utf8",
      env: seaToolEnv,
      windowsHide: true,
    });
    const probeStderr = probeRun.stderr ?? "";
    if (probeRun.status !== 0) {
      const cause = probeRun.error?.message ?? probeRun.signal ?? `exit ${probeRun.status}`;
      throw new Error(`SEA --version --json probe failed (${cause}): ${probeStderr.trim()}`);
    }
    if (probeStderr.includes("Code cache data rejected")) {
      throw new Error(`SEA code cache rejected by the built binary: ${probeStderr.trim()}`);
    }
    process.stderr.write(probeStderr);
    const probe = probeRun.stdout.trim();
    const parsedProbe = JSON.parse(probe);
    if (parsedProbe?.ok !== true || typeof parsedProbe.version !== "string") {
      throw new Error(`Unexpected SEA --version --json probe output: ${probe}`);
    }

    // Last, on what would ship: the intermediate files are gone and the binary has run once.
    assertSeaDir(seaDist, fileSet);

    const shipped = [exeName, ...(fileSet.windows ? ["koffi.node"] : [])];
    const files = shipped.map((name) => {
      const st = fs.statSync(path.join(seaDist, name));
      return { name, bytes: st.size, mb: Number((st.size / (1024 * 1024)).toFixed(2)) };
    });

    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          sea: true,
          outDir: seaDist,
          probe,
          bundledAssets: bundledFiles,
          ssotAssets: ssotSummary,
          ...(posixRuntimeFiles !== null ? { posixRuntimeFiles } : {}),
          files,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    if (workerBundlePath !== null) {
      try {
        fs.unlinkSync(workerBundlePath);
      } catch {
        // Ignore already cleaned scratch file.
      }
    }
    if (workerScratchDir !== null) {
      try {
        fs.rmdirSync(workerScratchDir);
      } catch {
        // Ignore non-empty or already removed scratch dir.
      }
    }
  }
}

main().catch((err) => {
  process.stderr.write(
    `SEA build failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
});
