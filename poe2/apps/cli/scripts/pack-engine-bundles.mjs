// SPDX-License-Identifier: GPL-3.0-only
// Zero-dependency builder for PoE2 GitCode/release dual bundles:
//   - pob2-engine.zip  (slim headless PoB2 engine snapshot, commit-archive or manifest.xml mode)
//   - pob2-zh-pack.zip (PobTools-zh bridge + PoE2 zh-rCN/zh-rTW pack, ECDSA P-256 verified)
// Both bundles enforce a hard 50 MiB size cap (GitCode 51 MB attachment ceiling).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEngineUpstreamConfig, packEngineFromCommit } from "./pack-engine-archive.mjs";
import { runPackEngineSelfTests } from "./pack-engine-selftest.mjs";
import {
  fetchBufferWithRetry,
  fetchVerifiedPobToolsManifest,
  isVersionGte,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  POBTOOLS_META_FILENAME,
  parseSlimManifest,
  pickZipAsset,
  readPobToolsPublicKeys,
  resolveLatestCompatibleDataManifest,
  sha256Hex,
  UPSTREAM_PIN_FILENAME,
  validateSafeName,
  verifyPobSha1,
  ZH_PACK_APP_PREFIXES,
  ZH_PACK_PREFIXES,
} from "./pack-engine-upstream.mjs";
import { fixedAssetName, loadReleaseAssets } from "./release-assets.mjs";
import {
  assertZipSizeCap,
  collectFilesRecursive,
  extractZipEntriesSafe,
  writeReproducibleZip,
  zipProblems,
} from "./release-pack.mjs";

const __filename = fileURLToPath(import.meta.url);

export { loadEngineUpstreamConfig, packEngineFromCommit };

const RELEASE_ASSETS = loadReleaseAssets();
export const ENGINE_BUNDLE_NAME = fixedAssetName(RELEASE_ASSETS, "engine-bundle");
export const ZH_PACK_BUNDLE_NAME = fixedAssetName(RELEASE_ASSETS, "zh-pack");
export const DEFAULT_MAX_BUNDLE_BYTES = 50 * 1024 * 1024;
export const ENGINE_REQUIRED_ENTRIES = [
  "PoE2/manifest.xml",
  "PoE2/Launch.lua",
  "PoE2/lua51.dll",
  "PoE2/zlib1.dll",
];
export const ZH_PACK_REQUIRED_ENTRIES = ["Data/bridge/bridge.lua", POBTOOLS_META_FILENAME];

export function bundleProblems(assetDir, maxBytes = DEFAULT_MAX_BUNDLE_BYTES) {
  const problems = [];
  if (!fs.existsSync(assetDir) || !fs.statSync(assetDir).isDirectory()) {
    return [`missing bundle directory: ${assetDir}`];
  }
  const checks = [
    [ENGINE_BUNDLE_NAME, ENGINE_REQUIRED_ENTRIES],
    [ZH_PACK_BUNDLE_NAME, ZH_PACK_REQUIRED_ENTRIES],
  ];
  for (const [name, reqs] of checks) {
    const full = path.join(assetDir, name);
    if (!fs.existsSync(full)) {
      problems.push(`missing required bundle: ${name}`);
      continue;
    }
    if (!fs.statSync(full).isFile()) {
      problems.push(`bundle path is not a file: ${name}`);
      continue;
    }
    problems.push(...zipProblems(full, reqs));
    const size = fs.statSync(full).size;
    if (size > maxBytes) {
      problems.push(`${name} exceeds max size cap (${size} > ${maxBytes} bytes)`);
    }
  }
  return problems;
}

function finalizeBundleZip(stageDir, outZipPath, requiredEntries, bundleName, maxBytes) {
  writeReproducibleZip(outZipPath, stageDir);
  const probs = zipProblems(outZipPath, requiredEntries);
  if (probs.length > 0) {
    fs.rmSync(outZipPath, { force: true });
    throw new Error(`Invalid ${bundleName}: ${probs.join("; ")}`);
  }
  return assertZipSizeCap(outZipPath, maxBytes);
}

export async function packEngineFromDir(engineSrcDir, outZipPath, maxBytes) {
  if (!fs.existsSync(engineSrcDir) || !fs.statSync(engineSrcDir).isDirectory()) {
    throw new Error(`Missing engine source directory: ${engineSrcDir}`);
  }
  const poe2Src = fs.existsSync(path.join(engineSrcDir, "PoE2", "manifest.xml"))
    ? path.join(engineSrcDir, "PoE2")
    : engineSrcDir;
  const manifestPath = path.join(poe2Src, "manifest.xml");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.xml in ${poe2Src}`);
  }
  const manifest = parseSlimManifest(fs.readFileSync(manifestPath, "utf8"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pack-eng-"));
  try {
    const stagePoe2 = path.join(tmp, "PoE2");
    fs.mkdirSync(stagePoe2, { recursive: true });
    fs.writeFileSync(path.join(stagePoe2, "manifest.xml"), manifest.rawXml, "utf8");
    const srcPin = path.join(poe2Src, UPSTREAM_PIN_FILENAME);
    let extraFiles = 0;
    if (fs.existsSync(srcPin) && fs.statSync(srcPin).isFile()) {
      fs.copyFileSync(srcPin, path.join(stagePoe2, UPSTREAM_PIN_FILENAME));
      extraFiles += 1;
    }
    for (const entry of manifest.files) {
      const src = path.join(poe2Src, ...entry.localRel.split("/"));
      if (!fs.existsSync(src)) {
        throw new Error(`Missing slim engine file '${entry.localRel}' in ${poe2Src}`);
      }
      const data = fs.readFileSync(src);
      if (!verifyPobSha1(data, entry.sha1)) {
        throw new Error(`SHA-1 mismatch for engine file '${entry.localRel}'`);
      }
      const dst = path.join(stagePoe2, ...entry.localRel.split("/"));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, data);
    }
    const bytes = finalizeBundleZip(
      tmp,
      outZipPath,
      ENGINE_REQUIRED_ENTRIES,
      ENGINE_BUNDLE_NAME,
      maxBytes,
    );
    return { version: manifest.version, fileCount: manifest.files.length + 1 + extraFiles, bytes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export async function packEngineFromUpstream(outZipPath, maxBytes, concurrency = 12, options = {}) {
  const manifestUrl = options.manifestUrl ?? POB2_MANIFEST_URL;
  const maxAttempts = options.maxAttempts ?? 4;
  const mResp = await fetchBufferWithRetry(manifestUrl, { timeoutMs: 30_000, maxAttempts });
  const manifest = parseSlimManifest(mResp.body.toString("utf8"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pack-eng-up-"));
  try {
    const stagePoe2 = path.join(tmp, "PoE2");
    fs.mkdirSync(stagePoe2, { recursive: true });
    fs.writeFileSync(path.join(stagePoe2, "manifest.xml"), manifest.rawXml, "utf8");
    let cursor = 0;
    const controller = new AbortController();
    let firstErr = null;
    const workers = Array.from(
      { length: Math.min(concurrency, manifest.files.length) },
      async () => {
        while (!controller.signal.aborted) {
          const idx = cursor;
          cursor += 1;
          if (idx >= manifest.files.length) {
            return;
          }
          try {
            const entry = manifest.files[idx];
            const partMap = manifest.sources[entry.part];
            const baseRaw = partMap?.[manifest.platform] ?? partMap?.any;
            if (!baseRaw) {
              throw new Error(`No <Source> for part '${entry.part}' in PoB2 manifest`);
            }
            const base = baseRaw.replaceAll("{branch}", manifest.branch);
            const quoted = entry.rawName
              .split("/")
              .map((s) => encodeURIComponent(s))
              .join("/");
            const resp = await fetchBufferWithRetry(`${base}${quoted}`, {
              timeoutMs: 45_000,
              maxAttempts,
              signal: controller.signal,
            });
            if (!verifyPobSha1(resp.body, entry.sha1)) {
              throw new Error(`Upstream SHA-1 mismatch for '${entry.localRel}'`);
            }
            const dst = path.join(stagePoe2, ...entry.localRel.split("/"));
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.writeFileSync(dst, resp.body);
          } catch (err) {
            if (firstErr === null) {
              firstErr = err;
              controller.abort(err);
            }
            return;
          }
        }
      },
    );
    await Promise.allSettled(workers);
    if (firstErr !== null) {
      throw firstErr;
    }
    const bytes = finalizeBundleZip(
      tmp,
      outZipPath,
      ENGINE_REQUIRED_ENTRIES,
      ENGINE_BUNDLE_NAME,
      maxBytes,
    );
    return { version: manifest.version, fileCount: manifest.files.length + 1, bytes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export async function packZhPackFromDir(zhSrcDir, outZipPath, maxBytes) {
  if (!fs.existsSync(zhSrcDir) || !fs.statSync(zhSrcDir).isDirectory()) {
    throw new Error(`Missing zh-pack source directory: ${zhSrcDir}`);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pack-zh-"));
  try {
    for (const item of collectFilesRecursive(zhSrcDir)) {
      const low = item.rel.toLowerCase();
      const allowed =
        low === POBTOOLS_META_FILENAME.toLowerCase() ||
        ZH_PACK_PREFIXES.some((p) => {
          const pl = p.toLowerCase();
          return low === pl || low.startsWith(`${pl}/`);
        });
      if (!allowed) {
        continue;
      }
      const dst = path.join(tmp, ...item.rel.split("/"));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(item.full, dst);
    }
    const bytes = finalizeBundleZip(
      tmp,
      outZipPath,
      ZH_PACK_REQUIRED_ENTRIES,
      ZH_PACK_BUNDLE_NAME,
      maxBytes,
    );
    return { bytes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function resolveSelectedDataManifest(appManifest, appVersion, publicKeys, options) {
  const explicitTag = typeof options.zhDataTag === "string" ? options.zhDataTag.trim() : "";
  if (explicitTag.length > 0) {
    const safeTag = validateSafeName(explicitTag, true);
    const manifest = await fetchVerifiedPobToolsManifest(safeTag, "data", publicKeys, {
      downloadBase: options.downloadBase,
      maxAttempts: options.maxAttempts,
    });
    const minApp = typeof manifest.minApp === "string" ? manifest.minApp : undefined;
    if (!isVersionGte(appVersion, minApp)) {
      throw new Error(
        `PobTools-zh data tag '${safeTag}' requires app >= ${minApp}, but latest app is ${appVersion}`,
      );
    }
    return { tag: safeTag, manifest };
  }
  const rawDataTag = typeof appManifest.dataTag === "string" ? appManifest.dataTag.trim() : "";
  return resolveLatestCompatibleDataManifest(rawDataTag, appVersion, publicKeys, {
    downloadBase: options.downloadBase,
    maxAttempts: options.maxAttempts,
  });
}

export async function packZhPackFromUpstream(outZipPath, maxBytes, options = {}) {
  const publicKeys = options.publicKeys ?? readPobToolsPublicKeys();
  const latestUrl = options.latestUrl ?? POBTOOLS_LATEST_URL;
  const downloadBase = options.downloadBase ?? POBTOOLS_DOWNLOAD_BASE;
  const latestResp = await fetchBufferWithRetry(latestUrl, {
    redirect: "manual",
    timeoutMs: 30_000,
    maxAttempts: options.maxAttempts,
    acceptStatuses: new Set([200, 301, 302, 303, 307, 308]),
  });
  const loc = latestResp.headers.get("location") ?? latestResp.url ?? "";
  const idx = loc.lastIndexOf("/tag/");
  if (idx < 0) {
    throw new Error(`Could not resolve PobTools-zh latest tag from '${loc}'`);
  }
  const rawTagPart = loc.slice(idx + 5).split("?")[0] ?? "";
  let tagEnd = rawTagPart.length;
  while (tagEnd > 0 && rawTagPart.charCodeAt(tagEnd - 1) === 47) {
    tagEnd -= 1;
  }
  const tag = validateSafeName(decodeURIComponent(rawTagPart.slice(0, tagEnd)), true);
  const appManifest = await fetchVerifiedPobToolsManifest(tag, "app", publicKeys, {
    downloadBase,
    maxAttempts: options.maxAttempts,
  });
  const version = String(appManifest.version ?? tag.replace(/^v/i, "")).trim();
  const appAsset = pickZipAsset(appManifest, "app");
  if (appAsset?.sha256.length !== 64) {
    throw new Error(`PobTools-zh app manifest ${tag} missing verified zip asset`);
  }
  const appName = validateSafeName(appAsset.name, false);
  const appZipResp = await fetchBufferWithRetry(
    `${downloadBase}/${encodeURIComponent(tag)}/${encodeURIComponent(appName)}`,
    { timeoutMs: 120_000, maxAttempts: options.maxAttempts },
  );
  if (sha256Hex(appZipResp.body) !== appAsset.sha256) {
    throw new Error(`SHA-256 mismatch for PobTools-zh asset '${appName}'`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pack-zh-up-"));
  try {
    extractZipEntriesSafe(appZipResp.body, tmp, { onlyPrefixes: ZH_PACK_APP_PREFIXES });
    let dataVersion = null;
    const resolvedData = await resolveSelectedDataManifest(appManifest, version, publicKeys, {
      downloadBase,
      maxAttempts: options.maxAttempts,
      zhDataTag: options.zhDataTag,
    });
    if (resolvedData !== null) {
      const dataMinApp =
        typeof resolvedData.manifest.minApp === "string" ? resolvedData.manifest.minApp : undefined;
      if (isVersionGte(version, dataMinApp)) {
        const dataAsset = pickZipAsset(resolvedData.manifest, "data");
        if (dataAsset && dataAsset.sha256.length === 64) {
          const dataName = validateSafeName(dataAsset.name, false);
          const dataResp = await fetchBufferWithRetry(
            `${downloadBase}/${encodeURIComponent(resolvedData.tag)}/${encodeURIComponent(dataName)}`,
            { timeoutMs: 120_000, maxAttempts: options.maxAttempts },
          );
          if (sha256Hex(dataResp.body) !== dataAsset.sha256) {
            throw new Error(`SHA-256 mismatch for PobTools-zh data asset '${dataName}'`);
          }
          extractZipEntriesSafe(dataResp.body, tmp, { onlyPrefixes: ZH_PACK_PREFIXES });
          dataVersion = resolvedData.tag;
        }
      }
    }
    const transPath = path.join(tmp, "Data", "translations_version.json");
    if (fs.existsSync(transPath)) {
      const parsed = JSON.parse(fs.readFileSync(transPath, "utf8"));
      if (parsed && typeof parsed.dataVersion === "string" && parsed.dataVersion.trim()) {
        dataVersion = parsed.dataVersion.trim();
      }
    }
    const meta = {
      pobToolsVersion: version,
      pobToolsTag: tag,
      ...(dataVersion ? { dataVersion } : {}),
    };
    fs.writeFileSync(
      path.join(tmp, POBTOOLS_META_FILENAME),
      `${JSON.stringify(meta, null, 2)}\n`,
      "utf8",
    );
    const bytes = finalizeBundleZip(
      tmp,
      outZipPath,
      ZH_PACK_REQUIRED_ENTRIES,
      ZH_PACK_BUNDLE_NAME,
      maxBytes,
    );
    return { tag, version, dataVersion, bytes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function packEngineSelected(engZip, maxBytes, flags) {
  const fromEng = flags.get("--from-engine-dir");
  const cliEngineRef = flags.get("--engine-ref");
  if (fromEng && cliEngineRef) {
    throw new Error("Cannot combine --from-engine-dir with --engine-ref");
  }
  if (fromEng) {
    return packEngineFromDir(fromEng, engZip, maxBytes);
  }
  const envEngineRef = (process.env.POB2_UPSTREAM_ENGINE_REF ?? "").trim();
  const explicitRef = cliEngineRef ?? (envEngineRef.length > 0 ? envEngineRef : null);
  if (explicitRef !== null) {
    if (explicitRef === "manifest") {
      return packEngineFromUpstream(engZip, maxBytes);
    }
    return packEngineFromCommit(explicitRef, engZip, maxBytes);
  }
  const cfg = loadEngineUpstreamConfig();
  if (cfg.mode === "manifest") {
    return packEngineFromUpstream(engZip, maxBytes);
  }
  return packEngineFromCommit(cfg.ref, engZip, maxBytes, {
    repo: cfg.repo,
    branch: cfg.branch ?? undefined,
  });
}

async function main(argv) {
  if (argv[0] === "--self-test" || argv[0] === "self-test") {
    await runPackEngineSelfTests({
      engineBundleName: ENGINE_BUNDLE_NAME,
      zhPackBundleName: ZH_PACK_BUNDLE_NAME,
      maxBytes: DEFAULT_MAX_BUNDLE_BYTES,
      bundleProblems,
      packEngineFromDir,
      packEngineFromUpstream,
      packZhPackFromDir,
      packZhPackFromUpstream,
    });
    return 0;
  }
  const KNOWN_FLAGS = new Set([
    "--out",
    "--max-bytes",
    "--from-engine-dir",
    "--from-zh-dir",
    "--engine-ref",
    "--zh-data-tag",
  ]);
  const flags = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a || !KNOWN_FLAGS.has(a)) {
      throw new Error(`Unknown option: '${a ?? ""}'`);
    }
    if (flags.has(a)) {
      throw new Error(`Duplicate option: '${a}'`);
    }
    const val = argv[i + 1];
    if (!val || val.startsWith("--")) {
      throw new Error(`Option '${a}' requires a value`);
    }
    flags.set(a, val);
    i += 1;
  }
  const outDir = flags.get("--out");
  if (!outDir) {
    throw new Error(
      "Usage: node pack-engine-bundles.mjs --out <dir> [--max-bytes <n>] [--engine-ref <sha-or-ref|manifest>] [--zh-data-tag <tag>] [--from-engine-dir <dir>] [--from-zh-dir <dir>] | --self-test",
    );
  }
  const maxBytesRaw = flags.get("--max-bytes");
  const maxBytes = maxBytesRaw ? Number.parseInt(maxBytesRaw, 10) : DEFAULT_MAX_BUNDLE_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new Error(`Invalid --max-bytes value: '${maxBytesRaw}'`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const engZip = path.join(outDir, ENGINE_BUNDLE_NAME);
  const zhZip = path.join(outDir, ZH_PACK_BUNDLE_NAME);
  const fromZh = flags.get("--from-zh-dir");
  const cliZhDataTag = flags.get("--zh-data-tag");
  if (fromZh && cliZhDataTag) {
    throw new Error("Cannot combine --from-zh-dir with --zh-data-tag");
  }
  const envZhDataTag = (process.env.POB2_ZH_DATA_TAG ?? "").trim();
  const zhDataTag = cliZhDataTag ?? (envZhDataTag.length > 0 ? envZhDataTag : undefined);

  const engRes = await packEngineSelected(engZip, maxBytes, flags);
  const zhRes = fromZh
    ? await packZhPackFromDir(fromZh, zhZip, maxBytes)
    : await packZhPackFromUpstream(zhZip, maxBytes, { zhDataTag });
  const finalProbs = bundleProblems(outDir, maxBytes);
  if (finalProbs.length > 0) {
    throw new Error(`Bundle verification failed: ${finalProbs.join("; ")}`);
  }
  if (engRes.legacy05TreeRestored) {
    process.stdout.write(
      "::warning::Restored uncontaminated TreeData/0_5/tree.lua from pinned upstream baseline (PoB2 #2741 guard).\n",
    );
  }
  process.stdout.write(
    `Packed ${ENGINE_BUNDLE_NAME} (${engRes.bytes} bytes, files=${engRes.fileCount}, version=${engRes.version}, sha256=${sha256Hex(fs.readFileSync(engZip))})\n` +
      `Packed ${ZH_PACK_BUNDLE_NAME} (${zhRes.bytes} bytes, dataVersion=${zhRes.dataVersion ?? "none"}, sha256=${sha256Hex(fs.readFileSync(zhZip))})\n`,
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
