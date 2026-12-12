// SPDX-License-Identifier: GPL-3.0-only
// Pack pob2-engine.zip directly from an upstream GitHub commit SHA / ref archive
// without relying on upstream manifest.xml's file list (synthesizes a self-consistent
// PoE2/manifest.xml + PoE2/.pob2_upstream_pin.json).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  fetchBufferWithRetry,
  isSlimEngineFile,
  parseSlimManifest,
  SLIM_WIN32_RUNTIME_DLLS,
  sha1Hex,
  UPSTREAM_PIN_FILENAME,
} from "./pack-engine-upstream.mjs";
import {
  assertZipSizeCap,
  extractZipEntriesSafe,
  pathEscapes,
  writeReproducibleZip,
  zipProblems,
} from "./release-pack.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_UPSTREAM_REPO = "PathOfBuildingCommunity/PathOfBuilding-PoE2";
export const DEFAULT_ENGINE_UPSTREAM_CONFIG_PATH = path.resolve(
  __dirname,
  "..",
  "engine-upstream.json",
);
export const ARCHIVE_ENGINE_REQUIRED_ENTRIES = [
  "PoE2/manifest.xml",
  `PoE2/${UPSTREAM_PIN_FILENAME}`,
  "PoE2/Launch.lua",
  "PoE2/lua51.dll",
  "PoE2/zlib1.dll",
];

const SAFE_REF_RE = /^[A-Za-z0-9._/-]+$/;
const SAFE_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const HEX_SHA_RE = /^[0-9a-fA-F]{7,40}$/;
const MAX_REF_LENGTH = 128;
const VERSION_NUMBER_RE = /<Version\b[^>]*\bnumber\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const TREE_LUA_REL_RE = /^TreeData\/(\d+)_(\d+)(?:_([a-z0-9]+))?\/tree\.lua$/i;
const SUFFIX_SEG_RE = /\d+|[a-z]+/g;

function sanitizeForError(raw) {
  return String(raw ?? "")
    .replace(/[\r\n\u2028\u2029]/g, " ")
    .slice(0, 80);
}

function hasControlOrWhitespace(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return /\s/.test(text);
}

export function validateUpstreamEngineRef(rawRef) {
  if (typeof rawRef !== "string") {
    throw new Error(`Invalid upstream engine ref: expected string, got ${typeof rawRef}`);
  }
  if (
    rawRef.length === 0 ||
    rawRef.length > MAX_REF_LENGTH ||
    hasControlOrWhitespace(rawRef) ||
    !SAFE_REF_RE.test(rawRef) ||
    rawRef.startsWith("-") ||
    rawRef.startsWith("/") ||
    rawRef.endsWith("/") ||
    rawRef.includes("//") ||
    rawRef.includes("..") ||
    rawRef === "." ||
    rawRef.startsWith(".") ||
    rawRef.endsWith(".") ||
    rawRef.includes("/.") ||
    rawRef.includes("./") ||
    rawRef.split("/").some((seg) => seg.toLowerCase().endsWith(".lock"))
  ) {
    throw new Error(
      `Invalid upstream engine ref '${sanitizeForError(rawRef)}': expected a git commit SHA or safe ref matching [A-Za-z0-9._/-].`,
    );
  }
  return rawRef;
}

function validateRepoSlug(rawRepo) {
  const repo = typeof rawRepo === "string" ? rawRepo.trim() : "";
  if (!SAFE_REPO_RE.test(repo) || repo.includes("..")) {
    throw new Error(`Invalid upstream repo '${sanitizeForError(rawRepo)}'`);
  }
  return repo;
}

export function loadEngineUpstreamConfig(configPath = DEFAULT_ENGINE_UPSTREAM_CONFIG_PATH) {
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid engine-upstream.json at ${configPath}: expected JSON object`);
  }
  const mode = typeof raw.mode === "string" ? raw.mode.trim() : "";
  if (mode !== "commit" && mode !== "manifest") {
    throw new Error(`Invalid mode '${sanitizeForError(mode)}' in ${configPath}`);
  }
  const repo = validateRepoSlug(raw.repo ?? DEFAULT_UPSTREAM_REPO);
  const ref =
    mode === "commit"
      ? validateUpstreamEngineRef(raw.ref)
      : typeof raw.ref === "string" && raw.ref.trim().length > 0
        ? validateUpstreamEngineRef(raw.ref.trim())
        : null;
  const branch =
    typeof raw.branch === "string" && raw.branch.trim().length > 0
      ? validateUpstreamEngineRef(raw.branch.trim())
      : null;
  const note = typeof raw.note === "string" ? raw.note.trim() : "";
  return { mode, repo, ref, branch, note };
}

function escapeXmlAttr(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function compareTreeSuffixes(a, b) {
  const partsA = a.match(SUFFIX_SEG_RE) ?? [];
  const partsB = b.match(SUFFIX_SEG_RE) ?? [];
  const len = Math.min(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const sa = partsA[i] ?? "";
    const sb = partsB[i] ?? "";
    if (sa === sb) continue;
    const aNum = sa.charCodeAt(0) >= 48 && sa.charCodeAt(0) <= 57;
    const bNum = sb.charCodeAt(0) >= 48 && sb.charCodeAt(0) <= 57;
    if (aNum && bNum) {
      const na = sa.replace(/^0+/, "") || "0";
      const nb = sb.replace(/^0+/, "") || "0";
      if (na.length !== nb.length) return na.length < nb.length ? -1 : 1;
      if (na !== nb) return na < nb ? -1 : 1;
      if (sa.length !== sb.length) return sa.length < sb.length ? -1 : 1;
      continue;
    }
    return sa < sb ? -1 : 1;
  }
  return partsA.length < partsB.length ? -1 : partsA.length > partsB.length ? 1 : 0;
}

function compareParsedTreeVer(a, b) {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.suffix === b.suffix) return 0;
  if (a.suffix === null) return 1;
  if (b.suffix === null) return -1;
  return compareTreeSuffixes(a.suffix, b.suffix);
}

function detectLatestTreeVersionFromRels(rels) {
  let best = null;
  for (const rel of rels) {
    const m = TREE_LUA_REL_RE.exec(rel);
    if (!m?.[1] || !m[2]) continue;
    const ver = m[3] ? `${m[1]}_${m[2]}_${m[3]}` : `${m[1]}_${m[2]}`;
    const parsed = {
      ver,
      major: Number.parseInt(m[1], 10),
      minor: Number.parseInt(m[2], 10),
      suffix: m[3] ? m[3].toLowerCase() : null,
    };
    if (best === null || compareParsedTreeVer(parsed, best) > 0) {
      best = parsed;
    }
  }
  return best?.ver ?? null;
}

export function mapArchiveRelToEngineEntry(rel) {
  const posix = rel.replaceAll("\\", "/");
  if (posix.startsWith("src/")) {
    const candidate = posix.slice(4);
    if (!candidate || pathEscapes(candidate)) {
      return null;
    }
    if (!candidate.includes("/") && SLIM_WIN32_RUNTIME_DLLS.has(candidate.toLowerCase())) {
      return null;
    }
    if (!isSlimEngineFile(candidate)) {
      return null;
    }
    return { engineRel: candidate, part: "program", runtime: null };
  }
  if (posix.startsWith("runtime/")) {
    const candidate = posix.slice(8);
    if (!candidate || pathEscapes(candidate)) {
      return null;
    }
    const low = candidate.toLowerCase();
    if (!candidate.includes("/") && SLIM_WIN32_RUNTIME_DLLS.has(low)) {
      return { engineRel: candidate, part: "runtime", runtime: "win32" };
    }
    if (low.startsWith("lua/") && low.endsWith(".lua") && isSlimEngineFile(candidate)) {
      return { engineRel: candidate, part: "runtime", runtime: null };
    }
    return null;
  }
  return null;
}

function deriveShortRefId(ref) {
  if (HEX_SHA_RE.test(ref)) {
    return ref.slice(0, 12).toLowerCase();
  }
  const cleaned = ref
    .replace(/[^0-9A-Za-z-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 12);
  return cleaned.length > 0 ? cleaned : "ref";
}

function readOptionalBaseManifestVersion(manifestPath) {
  if (!manifestPath || !fs.existsSync(manifestPath)) {
    return "0.25.0";
  }
  try {
    const xml = fs.readFileSync(manifestPath, "utf8");
    const m = VERSION_NUMBER_RE.exec(xml);
    const val = (m?.[1] ?? m?.[2] ?? "").trim();
    return val.length > 0 ? val : "0.25.0";
  } catch {
    return "0.25.0";
  }
}

function buildSynthesizedManifestXml(meta, entries) {
  const verAttrs = [
    `number="${escapeXmlAttr(meta.version)}"`,
    `branch="${escapeXmlAttr(meta.branch)}"`,
    'platform="win32"',
    `commit="${escapeXmlAttr(meta.commit)}"`,
    'source="pob4agents-archive"',
    ...(meta.latestTreeVersion
      ? [`latestTreeVersion="${escapeXmlAttr(meta.latestTreeVersion)}"`]
      : []),
  ].join(" ");
  const rawBase = `https://raw.githubusercontent.com/${meta.repo}/{branch}`;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    `  <Version ${verAttrs} />`,
    `  <Source part="default" url="${escapeXmlAttr(`${rawBase}/`)}" />`,
    `  <Source part="runtime" url="${escapeXmlAttr(`${rawBase}/runtime/`)}" />`,
    `  <Source part="program" url="${escapeXmlAttr(`${rawBase}/src/`)}" />`,
    `  <Source part="tree" url="${escapeXmlAttr(`${rawBase}/src/`)}" />`,
  ];
  for (const e of entries) {
    const rawName = escapeXmlAttr(e.engineRel.replaceAll(" ", "{space}"));
    const rtAttr = e.runtime ? ` runtime="${escapeXmlAttr(e.runtime)}"` : "";
    lines.push(
      `  <File name="${rawName}" part="${escapeXmlAttr(e.part)}"${rtAttr} sha1="${e.sha1}" />`,
    );
  }
  lines.push("</PoBVersion>", "");
  return lines.join("\n");
}

function trimTrailingSlashes(url) {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === url.length ? url : url.slice(0, end);
}

export async function packEngineFromCommit(commitOrRef, outZipPath, maxBytes, options = {}) {
  const ref = validateUpstreamEngineRef(commitOrRef);
  const repo = validateRepoSlug(options.repo ?? DEFAULT_UPSTREAM_REPO);
  const branch =
    typeof options.branch === "string" && options.branch.trim().length > 0
      ? validateUpstreamEngineRef(options.branch.trim())
      : ref;
  const archiveBase = options.archiveBaseUrl
    ? trimTrailingSlashes(String(options.archiveBaseUrl))
    : `https://codeload.github.com/${repo}/zip`;
  const encodedRef = ref
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
  const archiveUrl = `${archiveBase}/${encodedRef}`;
  const resp = await fetchBufferWithRetry(archiveUrl, {
    timeoutMs: options.timeoutMs ?? 60_000,
    idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
    maxAttempts: options.maxAttempts ?? 4,
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pack-commit-"));
  try {
    const extractDir = path.join(tmp, "extracted");
    const stageRoot = path.join(tmp, "stage");
    const stagePoe2 = path.join(stageRoot, "PoE2");
    fs.mkdirSync(stagePoe2, { recursive: true });

    const extracted = extractZipEntriesSafe(resp.body, extractDir, {
      filterEntry: (rel) => rel === "manifest.xml" || mapArchiveRelToEngineEntry(rel) !== null,
      maxTotalBytes: options.maxTotalBytes ?? 256 * 1024 * 1024,
      maxEntryBytes: options.maxEntryBytes ?? 64 * 1024 * 1024,
    });

    const baseManifestVersion = readOptionalBaseManifestVersion(extracted.get("manifest.xml"));
    const stagedMap = new Map();
    for (const [rel, extractedPath] of extracted.entries()) {
      const mapped = mapArchiveRelToEngineEntry(rel);
      if (mapped === null) {
        continue;
      }
      const data = fs.readFileSync(extractedPath);
      const dst = path.join(stagePoe2, ...mapped.engineRel.split("/"));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, data);
      stagedMap.set(mapped.engineRel, {
        ...mapped,
        sha1: sha1Hex(data),
      });
    }

    const entries = [...stagedMap.values()].sort((a, b) =>
      a.engineRel < b.engineRel ? -1 : a.engineRel > b.engineRel ? 1 : 0,
    );
    if (entries.length === 0) {
      throw new Error(
        `Upstream archive for '${ref}' yielded 0 slim engine files (expected src/ and runtime/).`,
      );
    }
    const latestTreeVersion = detectLatestTreeVersionFromRels(entries.map((e) => e.engineRel));
    const version = `${baseManifestVersion}+dev.${deriveShortRefId(ref)}`;
    const manifestXml = buildSynthesizedManifestXml(
      { version, branch, commit: ref, repo, latestTreeVersion },
      entries,
    );
    // Self-verify synthesized manifest matches our own parser contract.
    parseSlimManifest(manifestXml);

    const pinMeta = {
      schemaVersion: 1,
      source: "pob4agents-archive",
      upstreamRepo: repo,
      upstreamRef: ref,
      upstreamBranch: branch,
      baseManifestVersion,
      latestTreeVersion,
    };
    fs.writeFileSync(path.join(stagePoe2, "manifest.xml"), manifestXml, "utf8");
    fs.writeFileSync(
      path.join(stagePoe2, UPSTREAM_PIN_FILENAME),
      `${JSON.stringify(pinMeta, null, 2)}\n`,
      "utf8",
    );

    writeReproducibleZip(outZipPath, stageRoot);
    const probs = zipProblems(outZipPath, ARCHIVE_ENGINE_REQUIRED_ENTRIES);
    if (probs.length > 0) {
      fs.rmSync(outZipPath, { force: true });
      throw new Error(`Invalid pob2-engine.zip: ${probs.join("; ")}`);
    }
    const bytes = assertZipSizeCap(outZipPath, maxBytes);
    return {
      version,
      baseManifestVersion,
      upstreamRef: ref,
      upstreamBranch: branch,
      latestTreeVersion,
      fileCount: entries.length + 2,
      bytes,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
