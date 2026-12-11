// SPDX-License-Identifier: GPL-3.0-only
// Zero-dependency builder for PoE2 GitCode/release dual bundles:
//   - pob2-engine.zip  (slim headless PoB2 engine snapshot, SHA-1 verified against manifest.xml)
//   - pob2-zh-pack.zip (PobTools-zh bridge + PoE2 zh-rCN/zh-rTW pack, ECDSA P-256 verified)
// Both bundles enforce a hard 50 MiB size cap (GitCode 51 MB attachment ceiling).

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
  runPobToolsDataAdvanceSelfTest,
  sha1Hex,
  sha256Hex,
  validateSafeName,
  verifyP256Signature,
  verifyPobSha1,
  ZH_PACK_APP_PREFIXES,
  ZH_PACK_PREFIXES,
} from "./pack-engine-upstream.mjs";
import {
  assertZipSizeCap,
  collectFilesRecursive,
  extractZipEntriesSafe,
  writeReproducibleZip,
  zipProblems,
} from "./release-pack.mjs";

const __filename = fileURLToPath(import.meta.url);

export const ENGINE_BUNDLE_NAME = "pob2-engine.zip";
export const ZH_PACK_BUNDLE_NAME = "pob2-zh-pack.zip";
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
    return { version: manifest.version, fileCount: manifest.files.length + 1, bytes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export async function packEngineFromUpstream(outZipPath, maxBytes, concurrency = 12) {
  const mResp = await fetchBufferWithRetry(POB2_MANIFEST_URL, { timeoutMs: 30_000 });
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
    const rawDataTag = typeof appManifest.dataTag === "string" ? appManifest.dataTag.trim() : "";
    let dataVersion = null;
    const resolvedData = await resolveLatestCompatibleDataManifest(
      rawDataTag,
      version,
      publicKeys,
      { downloadBase, maxAttempts: options.maxAttempts },
    );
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

async function runUpstreamHttpSelfTest(tmp, pubHex, privateKey) {
  const sign = (buf) =>
    crypto.sign("sha256", buf, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("hex");
  const appStage = path.join(tmp, "http-app");
  fs.mkdirSync(path.join(appStage, "Data", "bridge"), { recursive: true });
  fs.writeFileSync(path.join(appStage, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
  const appZipPath = path.join(tmp, "app-fixture.zip");
  writeReproducibleZip(appZipPath, appStage);
  const appZipBytes = fs.readFileSync(appZipPath);

  const specialAsset = "PobTools+Update(1)[zh].zip";
  const encodedAsset = encodeURIComponent(specialAsset);
  const appManifestBuf = Buffer.from(
    JSON.stringify({
      tag: "v1.2.3",
      line: "app",
      version: "1.2.3",
      dataTag: "data-missing-404",
      assets: [{ name: specialAsset, sha256: sha256Hex(appZipBytes) }],
    }),
    "utf8",
  );
  let notFoundHits = 0;
  let encodedAssetHits = 0;
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const u = req.url ?? "/";
    if (u === "/always-404") {
      notFoundHits += 1;
      res.writeHead(404);
      res.end("nope");
      return;
    }
    if (u === "/releases/latest") {
      res.writeHead(302, { Location: "/releases/tag/v1.2.3" });
      res.end();
      return;
    }
    if (u === "/releases/download/v1.2.3/PobTools-manifest-v1.2.3.json") {
      res.writeHead(200);
      res.end(appManifestBuf);
      return;
    }
    if (u === "/releases/download/v1.2.3/PobTools-manifest-v1.2.3.json.sig") {
      res.writeHead(200);
      res.end(sign(appManifestBuf));
      return;
    }
    if (u === `/releases/download/v1.2.3/${encodedAsset}`) {
      encodedAssetHits += 1;
      res.writeHead(200);
      res.end(appZipBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    let failed404 = false;
    try {
      await fetchBufferWithRetry(`${baseUrl}/always-404`, { maxAttempts: 4, timeoutMs: 5_000 });
    } catch {
      failed404 = true;
    }
    if (!failed404 || notFoundHits !== 1) {
      throw new Error(`Self-test: non-retryable 404 retried (hits=${notFoundHits}, expected 1)`);
    }
    const outZh = path.join(tmp, "http-zh-out.zip");
    const res = await packZhPackFromUpstream(outZh, DEFAULT_MAX_BUNDLE_BYTES, {
      latestUrl: `${baseUrl}/releases/latest`,
      downloadBase: `${baseUrl}/releases/download`,
      publicKeys: [pubHex],
    });
    if (encodedAssetHits !== 1 || res.tag !== "v1.2.3" || res.dataVersion !== null) {
      throw new Error("Self-test: URL-encoded asset or 404 dataTag fallback failed");
    }
  } finally {
    for (const s of sockets) {
      s.destroy();
    }
    await new Promise((r) => server.close(() => r()));
  }
}

async function runSelfTest() {
  const keys = readPobToolsPublicKeys();
  if (keys.length < 2) {
    throw new Error("Self-test: expected pinned PobTools-zh P-256 public keys");
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const pubHex = Buffer.concat([
    Buffer.from(String(jwk.x), "base64url"),
    Buffer.from(String(jwk.y), "base64url"),
  ]).toString("hex");
  const sample = Buffer.from('{"tag":"v1.0.0","line":"app"}', "utf8");
  const sigHex = crypto
    .sign("sha256", sample, { key: privateKey, dsaEncoding: "ieee-p1363" })
    .toString("hex");
  if (!verifyP256Signature(sample, sigHex, [pubHex])) {
    throw new Error("Self-test: valid ECDSA P-256 signature rejected");
  }
  if (verifyP256Signature(Buffer.concat([sample, Buffer.from("x")]), sigHex, [pubHex])) {
    throw new Error("Self-test: tampered ECDSA P-256 payload accepted");
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pack-bundles-selftest-"));
  try {
    const engSrc = path.join(tmp, "eng-src", "PoE2");
    const zhSrc = path.join(tmp, "zh-src");
    const outDir = path.join(tmp, "out");
    fs.mkdirSync(engSrc, { recursive: true });
    const launch = "-- launch\n";
    const dll = "MZ";
    const manifestXml = `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="0.25.0" branch="master" platform="win32"/>
  <Source part="program" url="https://example.invalid/{branch}/src/"/>
  <File name="Launch.lua" part="program" sha1="${sha1Hex(Buffer.from(launch))}"/>
  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1Hex(Buffer.from(dll))}"/>
  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1Hex(Buffer.from(dll))}"/>
</PoBVersion>\n`;
    fs.writeFileSync(path.join(engSrc, "manifest.xml"), manifestXml, "utf8");
    fs.writeFileSync(path.join(engSrc, "Launch.lua"), launch, "utf8");
    fs.writeFileSync(path.join(engSrc, "lua51.dll"), dll, "utf8");
    fs.writeFileSync(path.join(engSrc, "zlib1.dll"), dll, "utf8");

    fs.mkdirSync(path.join(zhSrc, "Data", "bridge"), { recursive: true });
    fs.mkdirSync(path.join(zhSrc, "Data", "poe2", "zh-rCN"), { recursive: true });
    fs.writeFileSync(path.join(zhSrc, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
    fs.writeFileSync(path.join(zhSrc, "Data", "poe2", "zh-rCN", "stat.lua"), "-- zh\n", "utf8");
    fs.writeFileSync(
      path.join(zhSrc, POBTOOLS_META_FILENAME),
      `${JSON.stringify({ pobToolsVersion: "1.0.0", pobToolsTag: "v1.0.0" })}\n`,
      "utf8",
    );

    const engZip = path.join(outDir, ENGINE_BUNDLE_NAME);
    const zhZip = path.join(outDir, ZH_PACK_BUNDLE_NAME);
    await packEngineFromDir(engSrc, engZip, DEFAULT_MAX_BUNDLE_BYTES);
    await packZhPackFromDir(zhSrc, zhZip, DEFAULT_MAX_BUNDLE_BYTES);
    const probs = bundleProblems(outDir);
    if (probs.length > 0) {
      throw new Error(`Self-test: bundleProblems failed: ${probs.join("; ")}`);
    }
    const expectReject = async (fn, substr, label) => {
      try {
        await fn();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes(substr)) {
          return;
        }
        throw new Error(`Self-test (${label}): unexpected error: ${msg}`);
      }
      throw new Error(`Self-test (${label}): expected rejection containing '${substr}'`);
    };

    const emptyOut = path.join(tmp, "empty-out");
    fs.mkdirSync(emptyOut, { recursive: true });
    if (bundleProblems(emptyOut).length !== 2) {
      throw new Error("Self-test: bundleProblems silently skipped missing bundles");
    }
    await expectReject(
      () =>
        packZhPackFromDir(
          path.join(tmp, "no-zh"),
          path.join(tmp, "z.zip"),
          DEFAULT_MAX_BUNDLE_BYTES,
        ),
      "Missing zh-pack source",
      "missing source dir",
    );
    const tinyZip = path.join(tmp, "tiny.zip");
    await expectReject(() => packEngineFromDir(engSrc, tinyZip, 64), "Top-", "50 MiB cap");
    if (fs.existsSync(tinyZip)) {
      throw new Error("Self-test: oversized zip was not cleaned up");
    }
    fs.writeFileSync(path.join(engSrc, "Launch.lua"), "-- tampered\n", "utf8");
    await expectReject(
      () => packEngineFromDir(engSrc, path.join(tmp, "bad.zip"), DEFAULT_MAX_BUNDLE_BYTES),
      "SHA-1 mismatch",
      "SHA-1 check",
    );
    await runUpstreamHttpSelfTest(tmp, pubHex, privateKey);
    await runPobToolsDataAdvanceSelfTest(
      tmp,
      pubHex,
      privateKey,
      packZhPackFromUpstream,
      DEFAULT_MAX_BUNDLE_BYTES,
    );
    process.stdout.write(
      "pack-engine-bundles self-test passed (engine+zh pack, P-256 sig, SHA-1 guard, 50 MiB cap, 404/encoding/dataTag advance).\n",
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main(argv) {
  if (argv[0] === "--self-test" || argv[0] === "self-test") {
    await runSelfTest();
    return 0;
  }
  const KNOWN_FLAGS = new Set(["--out", "--max-bytes", "--from-engine-dir", "--from-zh-dir"]);
  const flags = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a || !KNOWN_FLAGS.has(a)) {
      throw new Error(`Unknown option: '${a ?? ""}'`);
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
      "Usage: node pack-engine-bundles.mjs --out <dir> [--max-bytes <n>] [--from-engine-dir <dir>] [--from-zh-dir <dir>] | --self-test",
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
  const fromEng = flags.get("--from-engine-dir");
  const fromZh = flags.get("--from-zh-dir");
  const engRes = fromEng
    ? await packEngineFromDir(fromEng, engZip, maxBytes)
    : await packEngineFromUpstream(engZip, maxBytes);
  const zhRes = fromZh
    ? await packZhPackFromDir(fromZh, zhZip, maxBytes)
    : await packZhPackFromUpstream(zhZip, maxBytes);
  const finalProbs = bundleProblems(outDir, maxBytes);
  if (finalProbs.length > 0) {
    throw new Error(`Bundle verification failed: ${finalProbs.join("; ")}`);
  }
  process.stdout.write(
    `Packed ${ENGINE_BUNDLE_NAME} (${engRes.bytes} bytes, sha256=${sha256Hex(fs.readFileSync(engZip))})\n` +
      `Packed ${ZH_PACK_BUNDLE_NAME} (${zhRes.bytes} bytes, sha256=${sha256Hex(fs.readFileSync(zhZip))})\n`,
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
