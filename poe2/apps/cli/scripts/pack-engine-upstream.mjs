// SPDX-License-Identifier: GPL-3.0-only
// Upstream manifest parsing, slim filtering, SHA-1 checking, and PobTools-zh ECDSA P-256
// signature verification helpers for pack-engine-bundles.mjs (zero external dependencies).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pathEscapes } from "./release-pack.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const POE2_ROOT = path.resolve(__dirname, "..", "..", "..");
const POBTOOLS_TRUST_TS_PATH = path.join(
  POE2_ROOT,
  "packages",
  "updater",
  "src",
  "zh_pack",
  "trust.ts",
);

export const POB2_MANIFEST_URL =
  "https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/master/manifest.xml";
export const POBTOOLS_LATEST_URL = "https://github.com/Hsiung-Shao/PobTools-zh/releases/latest";
export const POBTOOLS_DOWNLOAD_BASE =
  "https://github.com/Hsiung-Shao/PobTools-zh/releases/download";
export const POBTOOLS_META_FILENAME = ".pobtools_poe2_version.json";
export const ZH_PACK_PREFIXES = [
  "Data/bridge",
  "Data/poe2/zh-rCN",
  "Data/poe2/zh-rTW",
  "Data/translations_version.json",
];

const SLIM_IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".bmp",
  ".ico",
  ".gif",
  ".dds",
  ".zst",
  ".tga",
]);
const SLIM_WIN32_RUNTIME_DLLS = new Set([
  "lua51.dll",
  "zlib1.dll",
  "lua-utf8.dll",
  "vcruntime140.dll",
  "msvcp140.dll",
]);
const TREE_DATA_LUA_RE = /^treedata\/\d+_\d+(?:_[a-z0-9]+)?\/(?:tree|sprites|assets)\.lua$/i;
const TAG_ATTR_RE = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const SAFE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const SAFE_ASSET_RE = /^[A-Za-z0-9][A-Za-z0-9._+()[\]-]{0,199}$/;
const P256_HEX_RE = /^[0-9a-fA-F]{128}$/;

export function sha1Hex(buf) {
  return crypto.createHash("sha1").update(buf).digest("hex").toLowerCase();
}

export function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex").toLowerCase();
}

export function verifyPobSha1(buf, expectedSha1) {
  const exp = expectedSha1.trim().toLowerCase();
  if (exp.length !== 40) {
    return false;
  }
  if (sha1Hex(buf) === exp) {
    return true;
  }
  const hasLf = buf.includes(0x0a);
  const hasCrlf = buf.includes(Buffer.from("\r\n"));
  if (hasLf && !hasCrlf) {
    const crlf = Buffer.from(buf.toString("latin1").replaceAll("\n", "\r\n"), "latin1");
    if (sha1Hex(crlf) === exp) {
      return true;
    }
  }
  if (hasCrlf) {
    const lf = Buffer.from(buf.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
    if (sha1Hex(lf) === exp) {
      return true;
    }
  }
  return false;
}

function parseXmlAttrs(attrText) {
  const out = Object.create(null);
  TAG_ATTR_RE.lastIndex = 0;
  let m = TAG_ATTR_RE.exec(attrText);
  while (m !== null) {
    if (m[1]) {
      out[m[1]] = m[2] ?? m[3] ?? "";
    }
    m = TAG_ATTR_RE.exec(attrText);
  }
  return out;
}

function isSlimEngineFile(localRel) {
  const posix = localRel.replaceAll("\\", "/");
  const low = posix.toLowerCase();
  for (const ext of SLIM_IMAGE_EXTS) {
    if (low.endsWith(ext)) {
      return false;
    }
  }
  const parts = posix.split("/");
  if (parts.length === 1) {
    return low.endsWith(".lua") || SLIM_WIN32_RUNTIME_DLLS.has(low);
  }
  const top = (parts[0] ?? "").toLowerCase();
  if (top === "simplegraphic" || top === "assets") {
    return false;
  }
  if (top === "modules" || top === "classes") {
    return true;
  }
  if (top === "lua") {
    return low.endsWith(".lua");
  }
  if (top === "data") {
    const last = (parts[parts.length - 1] ?? "").toLowerCase();
    return !(low.startsWith("data/timelessjeweldata/") && last.includes(".zip"));
  }
  if (top === "treedata") {
    if (low.endsWith(".lua") && parts.length === 3 && (parts[1] ?? "").toLowerCase() === "legion") {
      return true;
    }
    return TREE_DATA_LUA_RE.test(low);
  }
  return false;
}

export function parseSlimManifest(xmlText) {
  const stripped = xmlText.replace(/<\?xml[\s\S]*?\?>/gi, "").trim();
  const rootMatch = /<([A-Za-z_][A-Za-z0-9_:-]*)\b/.exec(stripped);
  if (rootMatch?.[1] !== "PoBVersion") {
    throw new Error(`Invalid PoB2 manifest root: ${rootMatch?.[1] ?? "<empty>"}`);
  }
  const verMatch = /<Version\b([^>]*)\/?>/i.exec(stripped);
  const verAttrs = verMatch?.[1] ? parseXmlAttrs(verMatch[1]) : Object.create(null);
  const version = (verAttrs.number ?? "").trim();
  if (!version) {
    throw new Error("PoB2 manifest missing <Version number=...>");
  }
  const branch = (verAttrs.branch ?? "master").trim() || "master";
  const platform = (verAttrs.platform ?? "win32").trim() || "win32";
  const sources = Object.create(null);
  for (const sm of stripped.matchAll(/<Source\b([^>]*)\/?>/gi)) {
    const a = parseXmlAttrs(sm[1] ?? "");
    const part = (a.part ?? "").trim();
    const url = (a.url ?? "").trim();
    const plat = (a.platform ?? "any").trim() || "any";
    if (part && url) {
      sources[part] = sources[part] ?? Object.create(null);
      sources[part][plat] = url;
    }
  }
  const rawEntries = [];
  for (const fm of stripped.matchAll(/<File\b([^>]*)\/?>/gi)) {
    const a = parseXmlAttrs(fm[1] ?? "");
    const rawName = (a.name ?? "").trim();
    const sha1 = (a.sha1 ?? "").trim().toLowerCase();
    const plat = (a.platform ?? "").trim();
    const runtime = (a.runtime ?? "").trim();
    if (!rawName || !sha1) {
      continue;
    }
    if ((plat && plat !== "win32") || (runtime && runtime !== "win32")) {
      continue;
    }
    rawEntries.push({
      rawName,
      localRel: rawName.replaceAll("{space}", " "),
      part: (a.part ?? "program").trim() || "program",
      sha1,
    });
  }
  const files = [];
  for (const e of rawEntries) {
    if (pathEscapes(e.localRel)) {
      throw new Error(`Unsafe manifest path: ${e.rawName}`);
    }
    if (isSlimEngineFile(e.localRel)) {
      files.push(e);
    }
  }
  if (Object.keys(sources).length === 0 || files.length === 0) {
    throw new Error("PoB2 manifest has no sources or slim files.");
  }
  return { version, branch, platform, sources, files, rawXml: xmlText };
}

export function readPobToolsPublicKeys() {
  const source = fs.readFileSync(POBTOOLS_TRUST_TS_PATH, "utf8");
  const match = /export\s+const\s+POBTOOLS_UPDATE_PUBLIC_KEYS[^=]*=\s*\[([\s\S]*?)\]/m.exec(source);
  if (!match?.[1]) {
    throw new Error(`Could not locate POBTOOLS_UPDATE_PUBLIC_KEYS in ${POBTOOLS_TRUST_TS_PATH}`);
  }
  const keys = [];
  for (const m of match[1].matchAll(/"([0-9a-fA-F]{128})"/g)) {
    if (m[1]) {
      keys.push(m[1]);
    }
  }
  if (keys.length === 0) {
    throw new Error("POBTOOLS_UPDATE_PUBLIC_KEYS is empty.");
  }
  return keys;
}

export function verifyP256Signature(payload, sigHex, publicKeys) {
  const sig = sigHex.trim();
  if (!P256_HEX_RE.test(sig)) {
    return false;
  }
  const sigBytes = Buffer.from(sig, "hex");
  for (const keyHex of publicKeys) {
    const clean = keyHex.trim();
    if (!P256_HEX_RE.test(clean)) {
      continue;
    }
    const raw = Buffer.from(clean, "hex");
    const key = crypto.createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: raw.subarray(0, 32).toString("base64url"),
        y: raw.subarray(32).toString("base64url"),
      },
      format: "jwk",
    });
    if (crypto.verify("sha256", payload, { key, dsaEncoding: "ieee-p1363" }, sigBytes)) {
      return true;
    }
  }
  return false;
}

export function pickZipAsset(manifest, prefer) {
  const raw = Array.isArray(manifest.assets) ? manifest.assets : [];
  const zips = raw
    .filter((a) => a && typeof a.name === "string" && a.name.toLowerCase().endsWith(".zip"))
    .map((a) => ({
      name: a.name.trim(),
      sha256: String(a.sha256 ?? "")
        .trim()
        .toLowerCase(),
    }));
  if (zips.length === 0) {
    return null;
  }
  if (prefer === "data") {
    return zips.find((a) => a.name.toLowerCase().includes("datav2")) ?? zips[0];
  }
  return (
    zips.find((a) => a.name.toLowerCase().includes("update")) ??
    zips.find((a) => {
      const l = a.name.toLowerCase();
      return !l.includes("update") && !l.includes("datav2");
    }) ??
    zips[0]
  );
}

export function validateSafeName(name, isTag) {
  const clean = String(name ?? "").trim();
  const ok = isTag
    ? clean.length > 0 && !clean.includes("..") && SAFE_TAG_RE.test(clean)
    : clean.length > 0 &&
      !clean.includes("..") &&
      path.basename(clean) === clean &&
      SAFE_ASSET_RE.test(clean) &&
      clean.toLowerCase().endsWith(".zip");
  if (!ok) {
    throw new Error(`Unsafe PobTools-zh ${isTag ? "tag" : "asset"}: '${clean}'`);
  }
  return clean;
}

class NonRetryableHttpError extends Error {
  constructor(message) {
    super(message);
    this.name = "NonRetryableHttpError";
  }
}

function sleepAbortable(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function fetchBufferWithRetry(url, options = {}) {
  const maxAttempts = options.maxAttempts ?? 4;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const acceptStatuses = options.acceptStatuses ?? new Set([200]);
  const redirect = options.redirect ?? "follow";
  const extSignal = options.signal;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (extSignal?.aborted) {
      throw extSignal.reason instanceof Error ? extSignal.reason : new Error("Aborted");
    }
    try {
      const sig = extSignal
        ? AbortSignal.any([AbortSignal.timeout(timeoutMs), extSignal])
        : AbortSignal.timeout(timeoutMs);
      const resp = await fetch(url, {
        redirect,
        signal: sig,
        headers: { "User-Agent": "pob4agents2-bundle-packer/1.0" },
      });
      if (acceptStatuses.has(resp.status)) {
        const buf = Buffer.from(await resp.arrayBuffer());
        return { status: resp.status, url: resp.url, headers: resp.headers, body: buf };
      }
      const retryable = resp.status === 429 || resp.status >= 500;
      if (!retryable) {
        throw new NonRetryableHttpError(`HTTP ${resp.status} fetching ${url}`);
      }
      lastErr = new Error(`HTTP ${resp.status} fetching ${url}`);
      if (attempt === maxAttempts) {
        throw lastErr;
      }
      const ra = Number.parseInt(resp.headers.get("retry-after") ?? "", 10);
      const waitMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 15_000) : attempt * 1000;
      await sleepAbortable(waitMs, extSignal);
    } catch (err) {
      if (extSignal?.aborted || err instanceof NonRetryableHttpError) {
        throw err;
      }
      lastErr = err;
      if (attempt === maxAttempts) {
        throw err;
      }
      await sleepAbortable(attempt * 1000, extSignal);
    }
  }
  throw lastErr ?? new Error(`Failed fetching ${url}`);
}
