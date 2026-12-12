// SPDX-License-Identifier: GPL-3.0-only
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveKoffiAddonPath } from "@pob4agents/lua-bridge";
import { build } from "esbuild";
import { inject } from "postject";
import {
  REQUIRED_SSOT_DATA_FILES,
  REQUIRED_SSOT_LUA_FILES,
  REQUIRED_SSOT_TRADE2_META_FILES,
  REQUIRED_SSOT_WORKLOAD_BUILD_FILES,
} from "../src/assets/ssot_required.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(APP_ROOT, "..", "..");
const SEA_MANIFEST_PATH = path.join(APP_ROOT, "sea-assets.json");

function parseCliArgs(argv) {
  let outDir = path.join(APP_ROOT, "dist", "sea");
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

  // 2. Data files: assets/data/*.{json,json.gz,lua.gz} + CHANGELOG.md -> <outDir>/assets/ssot/data/
  const dataRel = typeof ssotCfg.data === "string" ? ssotCfg.data : "assets/data";
  const dataSrc = path.join(REPO_ROOT, ...dataRel.split("/"));
  const dataDest = path.join(ssotDist, "data");
  const dataFiles = copyFilteredDir(dataSrc, dataDest, ssotDist, (name) => {
    const low = name.toLowerCase();
    return (
      low.endsWith(".json") ||
      low.endsWith(".json.gz") ||
      low.endsWith(".lua.gz") ||
      name === "CHANGELOG.md"
    );
  });

  // 3. Trade2 metadata fixtures (including drifted_1_0/ subdir) -> <outDir>/assets/ssot/trade2_meta/
  const metaRel =
    typeof ssotCfg.trade2_meta === "string"
      ? ssotCfg.trade2_meta
      : "tools/data-pipeline/fixtures/trade2_meta";
  const metaSrc = path.join(REPO_ROOT, ...metaRel.split("/"));
  const metaDest = path.join(ssotDist, "trade2_meta");
  const metaFiles = copyFilteredDir(
    metaSrc,
    metaDest,
    ssotDist,
    (name) => name.toLowerCase().endsWith(".json"),
    true,
  );

  // 4. Workloads (relic_pool_45.json) & Builds (waystone_bricks.json) -> <outDir>/assets/ssot/{workloads,builds}/
  const singleFileSpecs = Array.isArray(ssotCfg.files)
    ? ssotCfg.files
    : [
        {
          src: "tools/golden-parity/fixtures/workloads/relic_pool_45.json",
          dest: "workloads/relic_pool_45.json",
        },
        {
          src: "tools/golden-parity/fixtures/builds/waystone_bricks.json",
          dest: "builds/waystone_bricks.json",
        },
      ];
  const workloadAndBuildFiles = [];
  for (const spec of singleFileSpecs) {
    if (!spec || typeof spec.src !== "string" || typeof spec.dest !== "string") {
      continue;
    }
    const srcAbs = path.join(REPO_ROOT, ...spec.src.split("/"));
    if (!fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) {
      throw new Error(`Missing required SSOT fixture file: ${spec.src}`);
    }
    const destAbs = path.join(ssotDist, ...spec.dest.split("/"));
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });
    fs.copyFileSync(srcAbs, destAbs);
    workloadAndBuildFiles.push(spec.dest);
  }

  // Mandatory post-staging completeness check across ALL 4 SSOT asset groups
  // The CLI's required lists, plus what only the SEA ships: the changelog and the drift fixture.
  const requiredStaged = [
    ...REQUIRED_SSOT_LUA_FILES.map((f) => `lua/${f}`),
    ...REQUIRED_SSOT_DATA_FILES.map((f) => `data/${f}`),
    "data/mechanics_cookbook.json.gz",
    "data/poe2db_reference.json.gz",
    "data/craft_jackpot_whitelist.json",
    "data/CHANGELOG.md",
    ...REQUIRED_SSOT_TRADE2_META_FILES.map((f) => `trade2_meta/${f}`),
    "trade2_meta/drifted_1_0/intl_stats.json",
    ...REQUIRED_SSOT_WORKLOAD_BUILD_FILES,
  ];
  const missingStaged = requiredStaged.filter(
    (rel) => !fs.existsSync(path.join(ssotDist, ...rel.split("/"))),
  );
  if (
    missingStaged.length > 0 ||
    luaFiles.length === 0 ||
    dataFiles.length === 0 ||
    metaFiles.length === 0 ||
    workloadAndBuildFiles.length < 2
  ) {
    throw new Error(
      `Incomplete SEA SSOT asset staging under ${ssotDist}; missing: ${missingStaged.join(", ") || "empty asset group"}`,
    );
  }

  return {
    lua: luaFiles.length,
    data: dataFiles.length,
    trade2Meta: metaFiles.length,
    workloadsAndBuilds: workloadAndBuildFiles.length,
    totalFiles:
      luaFiles.length + dataFiles.length + metaFiles.length + workloadAndBuildFiles.length,
  };
}

function stageSeaAssets(seaDist) {
  const assetsDist = path.join(seaDist, "assets");
  const ssotDist = path.join(assetsDist, "ssot");
  fs.rmSync(assetsDist, { recursive: true, force: true });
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

  // Stage ALL 4 runtime SSOT asset groups into <outDir>/assets/ssot/
  const ssotSummary = stageSsotRuntimeAssets(manifest.ssot, ssotDist);

  return { seaAssetsMap, bundledFiles, ssotSummary };
}

function stagePosixRuntime(posixRuntimeDir, seaDist) {
  const destRoot = path.join(seaDist, "runtime");
  fs.rmSync(destRoot, { recursive: true, force: true });
  if (!posixRuntimeDir) {
    return null;
  }
  const srcRoot = path.resolve(posixRuntimeDir);
  const srcBin = path.join(srcRoot, "bin");
  const required = ["luajit", "lua-utf8.so"];
  for (const name of required) {
    const srcFile = path.join(srcBin, name);
    if (!fs.existsSync(srcFile) || !fs.statSync(srcFile).isFile()) {
      throw new Error(`build-sea: missing POSIX runtime file ${srcFile}`);
    }
  }
  const destBin = path.join(destRoot, "bin");
  fs.mkdirSync(destBin, { recursive: true });
  const staged = [];
  for (const name of [...required, "runtime.stamp"]) {
    const srcFile = path.join(srcBin, name);
    if (!fs.existsSync(srcFile) || !fs.statSync(srcFile).isFile()) {
      continue;
    }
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
  fs.mkdirSync(seaDist, { recursive: true });

  const bundlePath = path.join(seaDist, "cli.cjs");
  await build({
    entryPoints: [path.join(APP_ROOT, "src", "cli", "index.ts")],
    bundle: true,
    platform: "node",
    target: "node26",
    format: "cjs",
    minify: true,
    external: ["koffi"],
    outfile: bundlePath,
  });

  const workerBundlePath = path.join(seaDist, "cpu_worker.cjs");
  await build({
    entryPoints: [path.join(APP_ROOT, "src", "workers", "cpu_worker.ts")],
    bundle: true,
    platform: "node",
    target: "node26",
    format: "cjs",
    minify: true,
    outfile: workerBundlePath,
  });

  const koffiAddonSrc = locateKoffiNativeAddon();
  const koffiDistPath = path.join(seaDist, "koffi.node");
  let hasKoffiAddon = false;
  if (koffiAddonSrc && fs.existsSync(koffiAddonSrc)) {
    fs.copyFileSync(koffiAddonSrc, koffiDistPath);
    hasKoffiAddon = true;
  } else if (process.platform === "win32") {
    throw new Error(
      `Native koffi addon not found for ${process.platform}-${process.arch}. Run 'pnpm install' first.`,
    );
  } else if (fs.existsSync(koffiDistPath)) {
    fs.unlinkSync(koffiDistPath);
  }

  const { seaAssetsMap, bundledFiles, ssotSummary } = stageSeaAssets(seaDist);
  const posixRuntimeFiles = stagePosixRuntime(posixRuntimeDir, seaDist);

  const seaBlobPath = path.join(seaDist, "sea-prep.blob");
  const seaConfigPath = path.join(seaDist, "sea-config.json");
  const seaConfig = {
    main: bundlePath,
    output: seaBlobPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: true,
    assets: seaAssetsMap,
  };
  fs.writeFileSync(seaConfigPath, `${JSON.stringify(seaConfig, null, 2)}\n`, "utf8");

  execFileSync(process.execPath, ["--experimental-sea-config", seaConfigPath], {
    cwd: APP_ROOT,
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

  const probe = execFileSync(exePath, ["--version", "--json"], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  const parsedProbe = JSON.parse(probe);
  if (parsedProbe?.ok !== true || typeof parsedProbe.version !== "string") {
    throw new Error(`Unexpected SEA --version --json probe output: ${probe}`);
  }

  const reportedNames = [exeName, "cpu_worker.cjs", ...(hasKoffiAddon ? ["koffi.node"] : [])];
  const files = reportedNames.map((name) => {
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
}

main().catch((err) => {
  process.stderr.write(
    `SEA build failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
});
