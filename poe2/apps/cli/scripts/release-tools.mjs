// SPDX-License-Identifier: GPL-3.0-only
// Zero-dependency PoE2 release tooling: 5-platform SEA, POSIX runtimes, dual engine/zh bundles, Ed25519 sums.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  bundleProblems,
  ENGINE_BUNDLE_NAME,
  ENGINE_REQUIRED_ENTRIES,
  ZH_PACK_BUNDLE_NAME,
  ZH_PACK_REQUIRED_ENTRIES,
} from "./pack-engine-bundles.mjs";
import {
  collectTreeEntries,
  tarProblems,
  writeReproducibleTarGz,
  writeReproducibleZip,
  zipProblems,
} from "./release-pack.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const POE2_ROOT = path.resolve(__dirname, "..", "..", "..");
const REPO_ROOT = path.resolve(POE2_ROOT, "..");

const REPO_SLUG = "Path-of-Agents/pob4agents";
const GITCODE_REPO_SLUG = "exilemoulei/pob4agents";
const PRODUCT = "pob4agents2";
const TAG_PREFIX = "poe2-v";
const SCOOP_MANIFEST_REL = "bucket/pob2.json";
const SUMS_NAME = "SHA256SUMS.txt";
const SIG_NAME = "SHA256SUMS.txt.sig";
const SIGNATURE_TS_PATH = path.join(POE2_ROOT, "packages", "updater", "src", "net", "signature.ts");
const PRODUCT_PATHS = ["poe2", "install-poe2.sh", "install-poe2.ps1"];

const WINDOWS = "windows-x64";
const POSIX_PLATFORMS = ["macos-arm64", "macos-x64", "linux-x64", "linux-arm64"];
const PLATFORMS = [WINDOWS, ...POSIX_PLATFORMS];
const RUNTIME_FILES = ["bin/luajit", "bin/lua-utf8.so"];
const RUNTIME_STAMP = "bin/runtime.stamp";
const WIN_REQUIRED_ENTRIES = [
  "pob2.exe",
  "cpu_worker.cjs",
  "koffi.node",
  "assets/ssot/lua/headless_runner.lua",
];
const POSIX_REQUIRED_EXECS = ["pob2", "runtime/bin/luajit", "runtime/bin/lua-utf8.so"];
const POSIX_REQUIRED_FILES = ["cpu_worker.cjs", "assets/ssot/lua/headless_runner.lua"];

const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function platformExt(platform) {
  return platform === WINDOWS ? "zip" : "tar.gz";
}

function checkVersion(rawVersion) {
  let cleaned = String(rawVersion ?? "").trim();
  if (cleaned.startsWith(TAG_PREFIX)) {
    cleaned = cleaned.slice(TAG_PREFIX.length);
  } else if (cleaned.startsWith("v") || cleaned.startsWith("V")) {
    throw new Error(`PoE2 tags must use '${TAG_PREFIX}<version>', not bare 'v': ${rawVersion}`);
  }
  if (!VERSION_RE.test(cleaned)) {
    throw new Error(`Not a valid release version: '${rawVersion}' (expected X.Y.Z or X.Y.Z-pre)`);
  }
  return cleaned;
}

function releaseTag(version) {
  return `${TAG_PREFIX}${checkVersion(version)}`;
}

function versionedName(version, platform) {
  return `${PRODUCT}-${checkVersion(version)}-${platform}.${platformExt(platform)}`;
}

function stableName(platform) {
  return `${PRODUCT}-${platform}.${platformExt(platform)}`;
}

function platformAssetNames(version, platform) {
  return [versionedName(version, platform), stableName(platform)];
}

function runtimeName(version, platform) {
  return `${PRODUCT}-runtime-${checkVersion(version)}-${platform}.tar.gz`;
}

function expectedAssets(version, platforms) {
  const ver = checkVersion(version);
  const names = new Set([SUMS_NAME, SIG_NAME, ENGINE_BUNDLE_NAME, ZH_PACK_BUNDLE_NAME]);
  for (const plat of platforms) {
    for (const n of platformAssetNames(ver, plat)) {
      names.add(n);
    }
    if (POSIX_PLATFORMS.includes(plat)) {
      names.add(runtimeName(ver, plat));
    }
  }
  return names;
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function readReleasePublicKeys() {
  const source = fs.readFileSync(SIGNATURE_TS_PATH, "utf8");
  const match = /export\s+const\s+RELEASE_PUBLIC_KEYS[^=]*=\s*\[([\s\S]*?)\]/m.exec(source);
  if (!match?.[1]) {
    throw new Error(`Could not locate RELEASE_PUBLIC_KEYS in ${SIGNATURE_TS_PATH}`);
  }
  const keys = [];
  for (const m of match[1].matchAll(/"([A-Za-z0-9+/=]+)"/g)) {
    if (m[1]) {
      keys.push(m[1]);
    }
  }
  if (keys.length === 0) {
    throw new Error(`RELEASE_PUBLIC_KEYS is empty in ${SIGNATURE_TS_PATH}`);
  }
  return keys;
}

function ed25519VerifyRaw(pubKeyB64, messageBuf, sigB64) {
  try {
    const rawPub = Buffer.from(pubKeyB64.trim(), "base64");
    const rawSig = Buffer.from(sigB64.trim(), "base64");
    if (rawPub.length !== 32 || rawSig.length !== 64) {
      return false;
    }
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" });
    return crypto.verify(null, messageBuf, keyObj, rawSig);
  } catch {
    return false;
  }
}

function verifySumsSignature(sumsBytes, sigText, keys) {
  const effectiveKeys = keys && keys.length > 0 ? keys : readReleasePublicKeys();
  for (const keyB64 of effectiveKeys) {
    if (ed25519VerifyRaw(keyB64, sumsBytes, sigText)) {
      return true;
    }
  }
  return false;
}

function publicKeyOf(keyPemPath) {
  const privKey = crypto.createPrivateKey(fs.readFileSync(keyPemPath, "utf8"));
  const pubKey = crypto.createPublicKey(privKey);
  const der = pubKey.export({ type: "spki", format: "der" });
  return Buffer.from(der).subarray(-32).toString("base64");
}

function keygen(outPath) {
  if (fs.existsSync(outPath)) {
    throw new Error(`${outPath} exists; refusing to overwrite key`);
  }
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, String(pem), { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    fs.chmodSync(outPath, 0o600);
  }
  return publicKeyOf(outPath);
}

function signSums(assetDir, keyPemPath) {
  const sumsPath = path.join(assetDir, SUMS_NAME);
  const sumsBytes = fs.readFileSync(sumsPath);
  const privKey = crypto.createPrivateKey(fs.readFileSync(keyPemPath, "utf8"));
  const sig = crypto.sign(null, sumsBytes, privKey);
  if (sig.length !== 64) {
    throw new Error(`Expected 64-byte Ed25519 signature, got ${sig.length}`);
  }
  const sigPath = path.join(assetDir, SIG_NAME);
  fs.writeFileSync(sigPath, `${sig.toString("base64")}\n`, "ascii");
  return sigPath;
}

function writeSums(assetDir) {
  const entries = fs
    .readdirSync(assetDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name !== SUMS_NAME && d.name !== SIG_NAME)
    .map((d) => d.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const lines = entries.map((name) => `${sha256File(path.join(assetDir, name))}  ${name}`);
  const sumsPath = path.join(assetDir, SUMS_NAME);
  fs.writeFileSync(sumsPath, `${lines.join("\n")}\n`, "utf8");
  return sumsPath;
}

function parseSums(text) {
  const out = new Map();
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim().length === 0) {
      continue;
    }
    const m = /^([0-9a-f]{64}) [ *](\S.*)$/.exec(raw);
    if (!m?.[1] || !m[2]) {
      throw new Error(`Malformed ${SUMS_NAME} line: ${raw}`);
    }
    if (out.has(m[2])) {
      throw new Error(`${m[2]} is listed twice in ${SUMS_NAME}`);
    }
    out.set(m[2], m[1]);
  }
  return out;
}

function packWindows(distDir, outDir, version) {
  const ver = checkVersion(version);
  for (const req of WIN_REQUIRED_ENTRIES) {
    if (!fs.existsSync(path.join(distDir, ...req.split("/")))) {
      throw new Error(`Expected ${req} inside ${distDir}`);
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  const names = platformAssetNames(ver, WINDOWS);
  const zipPath = path.join(outDir, names[0]);
  writeReproducibleZip(zipPath, distDir);
  for (const alias of names.slice(1)) {
    fs.copyFileSync(zipPath, path.join(outDir, alias));
  }
  return { path: zipPath, sha256: sha256File(zipPath) };
}

function packPosix(distDir, runtimeDir, outDir, version, platform) {
  const ver = checkVersion(version);
  if (!POSIX_PLATFORMS.includes(platform)) {
    throw new Error(`Not a macOS/Linux platform: ${platform}`);
  }
  for (const req of [...POSIX_REQUIRED_EXECS, ...POSIX_REQUIRED_FILES]) {
    if (!fs.existsSync(path.join(distDir, ...req.split("/")))) {
      throw new Error(`Expected ${req} inside ${distDir}`);
    }
  }
  for (const req of RUNTIME_FILES) {
    if (!fs.existsSync(path.join(runtimeDir, ...req.split("/")))) {
      throw new Error(`Expected ${req} inside ${runtimeDir}`);
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  const names = platformAssetNames(ver, platform);
  const tarPath = path.join(outDir, names[0]);
  writeReproducibleTarGz(tarPath, collectTreeEntries(distDir), POSIX_REQUIRED_EXECS);
  for (const alias of names.slice(1)) {
    fs.copyFileSync(tarPath, path.join(outDir, alias));
  }
  const rtEntries = [{ rel: "bin", full: path.join(runtimeDir, "bin"), kind: "dir" }];
  for (const rel of RUNTIME_FILES) {
    rtEntries.push({ rel, full: path.join(runtimeDir, ...rel.split("/")), kind: "file" });
  }
  if (fs.existsSync(path.join(runtimeDir, ...RUNTIME_STAMP.split("/")))) {
    rtEntries.push({
      rel: RUNTIME_STAMP,
      full: path.join(runtimeDir, ...RUNTIME_STAMP.split("/")),
      kind: "file",
    });
  }
  writeReproducibleTarGz(path.join(outDir, runtimeName(ver, platform)), rtEntries, RUNTIME_FILES);
  return { path: tarPath, sha256: sha256File(tarPath) };
}

function verifyReleaseDir(assetDir, version, platforms, publicKeys) {
  const ver = checkVersion(version);
  const problems = [];
  const present = new Set(
    fs
      .readdirSync(assetDir, { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => d.name),
  );
  const expected = expectedAssets(ver, platforms);
  for (const n of [...expected].sort()) {
    if (!present.has(n)) {
      problems.push(`missing asset: ${n}`);
    }
  }
  for (const n of [...present].sort()) {
    if (!expected.has(n)) {
      problems.push(`unexpected asset: ${n}`);
    }
  }
  if (!present.has(SUMS_NAME)) {
    return problems;
  }

  let sums;
  try {
    sums = parseSums(fs.readFileSync(path.join(assetDir, SUMS_NAME), "utf8"));
  } catch (err) {
    return [...problems, err instanceof Error ? err.message : String(err)];
  }

  if (present.has(SIG_NAME)) {
    const sumsBytes = fs.readFileSync(path.join(assetDir, SUMS_NAME));
    const sigText = fs.readFileSync(path.join(assetDir, SIG_NAME), "ascii");
    if (!verifySumsSignature(sumsBytes, sigText, publicKeys)) {
      problems.push(`${SIG_NAME} does not verify ${SUMS_NAME} against release public keys`);
    }
  }

  for (const name of [...present].sort()) {
    if (name === SUMS_NAME || name === SIG_NAME) {
      continue;
    }
    const want = sums.get(name);
    if (!want) {
      problems.push(`${name} has no ${SUMS_NAME} entry`);
    } else if (want !== sha256File(path.join(assetDir, name))) {
      problems.push(`${name} does not match its ${SUMS_NAME} entry`);
    }
  }
  for (const name of [...sums.keys()].sort()) {
    if (!present.has(name)) {
      problems.push(`${SUMS_NAME} lists a file the release lacks: ${name}`);
    }
  }
  for (const plat of platforms) {
    const names = platformAssetNames(ver, plat).filter((n) => sums.has(n));
    const uniqueHashes = new Set(names.map((n) => sums.get(n)));
    if (uniqueHashes.size > 1) {
      problems.push(`${plat} aliases differ from ${names[0]}`);
    }
  }

  if (platforms.includes(WINDOWS)) {
    const winZip = path.join(assetDir, versionedName(ver, WINDOWS));
    if (fs.existsSync(winZip)) {
      problems.push(...zipProblems(winZip, WIN_REQUIRED_ENTRIES));
    }
  }
  for (const plat of platforms) {
    if (!POSIX_PLATFORMS.includes(plat)) {
      continue;
    }
    const seaTar = path.join(assetDir, versionedName(ver, plat));
    const rtTar = path.join(assetDir, runtimeName(ver, plat));
    if (fs.existsSync(seaTar)) {
      problems.push(...tarProblems(seaTar, POSIX_REQUIRED_EXECS, POSIX_REQUIRED_FILES));
    }
    if (fs.existsSync(rtTar)) {
      problems.push(...tarProblems(rtTar, RUNTIME_FILES));
    }
  }
  problems.push(...bundleProblems(assetDir));
  return problems;
}

function updateScoopManifest(manifestPath, version, sha256) {
  const ver = checkVersion(version);
  const tag = releaseTag(ver);
  const dlBase = `https://github.com/${REPO_SLUG}/releases/download`;
  const base = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    : {
        version: ver,
        description:
          "Path of Building (PoE2) headless daemon, craft solver, and high-SNR CLI for AI agents",
        homepage: `https://github.com/${REPO_SLUG}`,
        license: "GPL-3.0-only",
        architecture: { "64bit": {} },
        bin: "pob2.exe",
        pre_install:
          "if (Get-Command pob2 -ErrorAction SilentlyContinue) { try { & pob2 stop 2>$null | Out-Null } catch {} }",
        pre_uninstall:
          'if (Test-Path "$dir\\pob2.exe") { try { & "$dir\\pob2.exe" stop 2>$null | Out-Null } catch {} }',
        notes: [
          "Run `pob2 bootstrap` (or `pob2 bootstrap --proxy http://127.0.0.1:7890`) once to install the headless PoB2 slim engine.",
          "Runtime state and managed engine live in %LOCALAPPDATA%\\pob4agents2 (override with POB2_RUNTIME_DIR).",
        ],
        checkver: {
          url: `https://raw.githubusercontent.com/${REPO_SLUG}/main/${SCOOP_MANIFEST_REL}`,
          jsonpath: "$.version",
        },
        autoupdate: {
          architecture: { "64bit": {} },
          hash: { url: `$baseurl/${SUMS_NAME}` },
        },
      };
  base.version = ver;
  base.license = "GPL-3.0-only";
  base.architecture = base.architecture ?? {};
  base.architecture["64bit"] = {
    ...(base.architecture["64bit"] ?? {}),
    url: `${dlBase}/${tag}/${versionedName(ver, WINDOWS)}`,
    hash: sha256.trim().toLowerCase(),
  };
  base.autoupdate = base.autoupdate ?? {};
  base.autoupdate.architecture = base.autoupdate.architecture ?? {};
  base.autoupdate.architecture["64bit"] = {
    ...(base.autoupdate.architecture["64bit"] ?? {}),
    url: `${dlBase}/${TAG_PREFIX}$version/${PRODUCT}-$version-${WINDOWS}.zip`,
  };
  fs.mkdirSync(path.dirname(path.resolve(manifestPath)), { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(base, null, 4)}\n`, "utf8");
  return base;
}

function releaseNotes(version, since, until) {
  const ver = checkVersion(version);
  const tag = releaseTag(ver);
  let text = `### Install (\`pob2\` — Path of Exile 2, Pure Node SEA)\n\n`;
  text += `**Windows (PowerShell):**\n\`\`\`powershell\nirm https://raw.githubusercontent.com/${REPO_SLUG}/main/install-poe2.ps1 | iex\n\`\`\`\n\n`;
  text += `**macOS / Linux (Bash):**\n\`\`\`bash\ncurl -fsSL https://raw.githubusercontent.com/${REPO_SLUG}/main/install-poe2.sh | bash\n\`\`\`\n\n`;
  text += `**Scoop (\`bucket/pob2.json\`):**\n\`\`\`powershell\nscoop bucket add pob https://github.com/${REPO_SLUG}\nscoop install pob2   # later: scoop update pob2\n\`\`\`\n\n`;
  text += `**China mirror (GitCode):** set \`POB2_SOURCE=gitcode\` and fetch installers from \`https://raw.gitcode.com/${GITCODE_REPO_SLUG}/raw/main/install-poe2.{ps1,sh}\`.\n\n`;
  text += `Then run \`pob2 setup\` (deploy agent skill) and \`pob2 bootstrap\` once (add \`--proxy http://127.0.0.1:7890\` if needed) to install the PoB2 slim engine.\n\n`;
  text += `Every asset is listed in \`${SUMS_NAME}\`, signed in \`${SIG_NAME}\` (Ed25519), and tagged \`${tag}\`.\n`;

  if (since && since.trim().length > 0) {
    const out = execFileSync(
      "git",
      ["log", "--no-merges", "--format=- %s (%h)", `${since}..${until}`, "--", ...PRODUCT_PATHS],
      { cwd: REPO_ROOT, encoding: "utf8", windowsHide: true },
    ).trim();
    text += `\n### Changes since ${since}\n\n${out || "- No pob2 changes."}\n`;
  }
  return text;
}

function runSelfTest() {
  const keys = readReleasePublicKeys();
  if (keys.length === 0 || Buffer.from(keys[0], "base64").length !== 32) {
    throw new Error("Self-test: RELEASE_PUBLIC_KEYS failed validation");
  }
  const rfcVectors = [
    [
      "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=",
      Buffer.alloc(0),
      "5VZDAMNgrHKQhuLMgG6CioSHfx645dl02HPgZSJJAVVfuIIVkKM7rMYeOXAc+bRr0lv18FlbviRlUUFDjnoQCw==",
    ],
    [
      "PUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw=",
      Buffer.from([0x72]),
      "kqAJqfDUyrhyDoILX2QlQKKye1QWUD+Ps3YiI+vbadoIWsHkPhWZbkWPNhPQ8R2MOHsurrQwKu6wDSkWErsMAA==",
    ],
  ];
  for (const [pk, msg, sig] of rfcVectors) {
    if (!ed25519VerifyRaw(pk, msg, sig)) {
      throw new Error("Self-test: valid RFC 8032 vector rejected");
    }
    if (ed25519VerifyRaw(pk, Buffer.concat([msg, Buffer.from("x")]), sig)) {
      throw new Error("Self-test: tampered RFC 8032 message accepted");
    }
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-release-selftest-"));
  const writeStubs = (dir, rels) => {
    for (const rel of rels) {
      const f = path.join(dir, ...rel.split("/"));
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, `stub:${rel}\n`, "utf8");
    }
  };
  try {
    const winDist = path.join(tmp, "win-dist");
    const posixDist = path.join(tmp, "posix-dist");
    const rtDist = path.join(tmp, "rt-dist");
    const engDist = path.join(tmp, "eng-dist");
    const zhDist = path.join(tmp, "zh-dist");
    const assetsDir = path.join(tmp, "assets");
    writeStubs(winDist, WIN_REQUIRED_ENTRIES);
    writeStubs(posixDist, [...POSIX_REQUIRED_EXECS, ...POSIX_REQUIRED_FILES]);
    writeStubs(rtDist, [...RUNTIME_FILES, RUNTIME_STAMP]);
    writeStubs(engDist, ENGINE_REQUIRED_ENTRIES);
    writeStubs(zhDist, ZH_PACK_REQUIRED_ENTRIES);

    const ver = "0.1.0";
    const winPacked = packWindows(winDist, assetsDir, ver);
    for (const plat of POSIX_PLATFORMS) {
      packPosix(posixDist, rtDist, assetsDir, ver, plat);
    }
    writeReproducibleZip(path.join(assetsDir, ENGINE_BUNDLE_NAME), engDist);
    writeReproducibleZip(path.join(assetsDir, ZH_PACK_BUNDLE_NAME), zhDist);
    writeSums(assetsDir);
    const keyPath = path.join(tmp, "key.pem");
    const pubB64 = keygen(keyPath);
    signSums(assetsDir, keyPath);

    const probs = verifyReleaseDir(assetsDir, ver, PLATFORMS, [pubB64]);
    if (probs.length > 0) {
      throw new Error(`Self-test verify failed: ${probs.join("; ")}`);
    }
    if (expectedAssets(ver, PLATFORMS).size !== 18) {
      throw new Error("Self-test: expected exact 18-file PoE2 release asset set");
    }

    const sumsPath = path.join(assetsDir, SUMS_NAME);
    const origSums = fs.readFileSync(sumsPath);
    fs.writeFileSync(sumsPath, Buffer.concat([origSums, Buffer.from(" ")]));
    const tampered = verifyReleaseDir(assetsDir, ver, PLATFORMS, [pubB64]);
    if (tampered.length === 0) {
      throw new Error("Self-test: tampered SHA256SUMS.txt was accepted");
    }
    fs.writeFileSync(sumsPath, origSums);

    const scoopPath = path.join(tmp, "pob2.json");
    const manifest = updateScoopManifest(scoopPath, ver, winPacked.sha256);
    if (manifest.version !== ver || manifest.architecture["64bit"].hash !== winPacked.sha256) {
      throw new Error("Self-test: update-scoop output mismatch");
    }
    const notesText = releaseNotes(ver, "", "HEAD");
    if (notesText.includes(".whl") || notesText.includes("uv tool")) {
      throw new Error("Self-test: release notes must not contain Python/PyPI install instructions");
    }
    process.stdout.write(
      "release-tools self-test passed (18 assets incl. engine/zh bundles, Ed25519 + tamper check, scoop dry-run).\n",
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function parseFlags(argv) {
  const flags = new Map();
  const multi = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg?.startsWith("--")) {
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags.set(arg, "true");
    } else {
      flags.set(arg, next);
      const list = multi.get(arg) ?? [];
      list.push(next);
      multi.set(arg, list);
      i += 1;
    }
  }
  return { flags, multi };
}

function requireFlag(flags, name) {
  const val = flags.get(name);
  if (!val || val === "true") {
    throw new Error(`Missing required option ${name}`);
  }
  return val;
}

function main(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === "--help" || cmd === "-h") {
    process.stdout.write(
      "Usage: node release-tools.mjs <pack-windows|pack-posix|sums|sign|pubkey|keygen|verify|update-scoop|notes|--self-test> [options]\n",
    );
    return 0;
  }
  if (cmd === "--self-test" || cmd === "self-test") {
    runSelfTest();
    return 0;
  }
  const { flags, multi } = parseFlags(argv.slice(1));
  if (cmd === "pack-windows") {
    const res = packWindows(
      requireFlag(flags, "--dist"),
      requireFlag(flags, "--out"),
      requireFlag(flags, "--version"),
    );
    process.stdout.write(`zip_name=${path.basename(res.path)}\nzip_sha256=${res.sha256}\n`);
  } else if (cmd === "pack-posix") {
    const res = packPosix(
      requireFlag(flags, "--dist"),
      requireFlag(flags, "--runtime"),
      requireFlag(flags, "--out"),
      requireFlag(flags, "--version"),
      requireFlag(flags, "--platform"),
    );
    process.stdout.write(`tar_name=${path.basename(res.path)}\ntar_sha256=${res.sha256}\n`);
  } else if (cmd === "sums") {
    const sumsPath = writeSums(requireFlag(flags, "--dir"));
    process.stdout.write(fs.readFileSync(sumsPath, "utf8"));
  } else if (cmd === "sign") {
    const sigPath = signSums(requireFlag(flags, "--dir"), requireFlag(flags, "--key"));
    process.stdout.write(`${sigPath}\n`);
  } else if (cmd === "pubkey") {
    process.stdout.write(`${publicKeyOf(requireFlag(flags, "--key"))}\n`);
  } else if (cmd === "keygen") {
    const outPath = requireFlag(flags, "--out");
    const pub = keygen(outPath);
    process.stdout.write(`Private key: ${outPath}\nPublic key:  ${pub}\n`);
  } else if (cmd === "verify") {
    const dir = requireFlag(flags, "--dir");
    const ver = requireFlag(flags, "--version");
    const platsRaw = flags.get("--platforms");
    const plats = platsRaw ? platsRaw.split(",").filter(Boolean) : PLATFORMS;
    const keys = multi.get("--public-key");
    const probs = verifyReleaseDir(dir, ver, plats, keys);
    for (const p of probs) {
      process.stderr.write(`FAIL ${p}\n`);
    }
    if (probs.length > 0) {
      return 1;
    }
    process.stdout.write(`OK ${expectedAssets(ver, plats).size} files for ${releaseTag(ver)}\n`);
  } else if (cmd === "update-scoop") {
    updateScoopManifest(
      requireFlag(flags, "--manifest"),
      requireFlag(flags, "--version"),
      requireFlag(flags, "--sha256"),
    );
  } else if (cmd === "notes") {
    const text = releaseNotes(
      requireFlag(flags, "--version"),
      flags.get("--since") ?? "",
      flags.get("--until") ?? "HEAD",
    );
    process.stdout.write(text);
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
