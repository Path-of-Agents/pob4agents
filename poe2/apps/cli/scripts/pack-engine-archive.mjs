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
  sha256Hex,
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
export const LEGACY_05_TREE_REL = "TreeData/0_5/tree.lua";
const LEGACY_05_TREE_CLEAN_COMMIT = "b9e4a10212dead152ee8e8227425c417513f821c";
const LEGACY_05_TREE_CLEAN_SHA1 = "68e8e942cd779eae2555402b28b146be5fd0e746";
const LEGACY_05_TREE_CLEAN_SHA256 =
  "59d7176895454322b0e3f8f7616425a09f787f1eb7da8e885c6cb0063165d89a";

const TREE_1_0_REL = "TreeData/1_0/tree.lua";
const POE2_1_0_ONLY_ASCENDANCIES = ["Assassin", "Infiltrator", "Knight", "Master at Arms"];
const POE2_1_0_ONLY_KEYSTONES = [
  "Arcane Archery",
  "Embrace the Night",
  "Emergency Aid",
  "Indomitable Will",
  "Trarthan Ingenuity",
  "Withering Disintegration",
];
const POE2_0_5_ONLY_KEYSTONE = "Dance with Death";
const TOPOLOGY_MIN_NODES = 100;
const TOPOLOGY_JACCARD_CONTAMINATION_THRESHOLD = 0.96;

const VERSION_NUMBER_RE = /<Version\b[^>]*\bnumber\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const TREE_LUA_REL_RE = /^TreeData\/(\d+)_(\d+)(?:_([a-z0-9]+))?\/tree\.lua$/i;
const SUFFIX_SEG_RE = /\d+|[a-z]+/g;
const NODE_BLOCK_START_RE = /\n[ \t]*\[(\d+)\]\s*=\s*\{/g;
const NODE_NAME_RE = /(?:\["name"\]|\bname)\s*=\s*"([^"]+)"/;
const NODE_ASC_RE = /(?:\["ascendancyName"\]|\bascendancyName)\s*=\s*"([^"]+)"/;
const NODE_KEYSTONE_RE = /(?:\["isKeystone"\]|\bisKeystone)\s*=\s*true\b/;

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

const NODES_TABLE_START_RE = /(?:^|\n)([ \t]*)(?:\["nodes"\]|nodes)\s*=\s*\{/g;

function sliceTopLevelNodesBlock(fullText) {
  NODES_TABLE_START_RE.lastIndex = 0;
  let best = null;
  let match = NODES_TABLE_START_RE.exec(fullText);
  while (match !== null) {
    const indent = match[1] ?? "";
    if (best === null || indent.length < best.indent.length) {
      best = { indent, bodyStart: match.index + match[0].length };
    }
    match = NODES_TABLE_START_RE.exec(fullText);
  }
  if (best === null) {
    return fullText;
  }
  const after = fullText.slice(best.bodyStart);
  const closeMarker = `\n${best.indent}}`;
  let searchFrom = 0;
  while (searchFrom < after.length) {
    const idx = after.indexOf(closeMarker, searchFrom);
    if (idx < 0) {
      return after;
    }
    const afterBrace = idx + closeMarker.length;
    const ch = after[afterBrace];
    if (
      ch === undefined ||
      ch === "\n" ||
      (ch === "," && (after[afterBrace + 1] === undefined || after[afterBrace + 1] === "\n"))
    ) {
      return after.slice(0, idx);
    }
    searchFrom = afterBrace;
  }
  return after;
}

function extractTreeLuaSignature(treeText) {
  const full = String(treeText ?? "").replaceAll("\r\n", "\n");
  const normalized = sliceTopLevelNodesBlock(full);
  const nodeIds = new Set();
  const ascendancies = new Set();
  const keystones = new Set();

  const starts = [];
  NODE_BLOCK_START_RE.lastIndex = 0;
  let m = NODE_BLOCK_START_RE.exec(normalized);
  while (m !== null) {
    if (m[1]) {
      starts.push({ id: Number.parseInt(m[1], 10), pos: m.index + m[0].length });
    }
    m = NODE_BLOCK_START_RE.exec(normalized);
  }

  for (let i = 0; i < starts.length; i += 1) {
    const cur = starts[i];
    const nextPos = i + 1 < starts.length ? starts[i + 1].pos : normalized.length;
    const block = normalized.slice(cur.pos, Math.min(nextPos, cur.pos + 4096));
    nodeIds.add(cur.id);
    const ascMatch = NODE_ASC_RE.exec(block);
    if (ascMatch?.[1]) {
      ascendancies.add(ascMatch[1]);
    }
    if (NODE_KEYSTONE_RE.test(block)) {
      const nameMatch = NODE_NAME_RE.exec(block);
      if (nameMatch?.[1]) {
        keystones.add(nameMatch[1]);
      }
    }
  }
  return { nodeIds, ascendancies, keystones };
}

/**
 * Structurally detect PoB2 #2741 contamination (1.0 passive tree overwriting TreeData/0_5/tree.lua)
 * using three independent signals: 1.0-only ascendancies, 1.0-only keystones vs 0.5 baseline, and
 * node-ID Jaccard topology overlap with TreeData/1_0/tree.lua.
 */
export function inspectLegacy05TreeContamination(tree05Text, tree10Text = null) {
  const sig05 = extractTreeLuaSignature(tree05Text);
  const reasons = [];

  const found10Asc = POE2_1_0_ONLY_ASCENDANCIES.filter((name) => sig05.ascendancies.has(name));
  if (found10Asc.length >= 2) {
    reasons.push(`contains PoE2 1.0-only ascendancies (${found10Asc.join(", ")})`);
  }

  const found10Keystones = POE2_1_0_ONLY_KEYSTONES.filter((name) => sig05.keystones.has(name));
  if (found10Keystones.length >= 2 && !sig05.keystones.has(POE2_0_5_ONLY_KEYSTONE)) {
    reasons.push(
      `contains PoE2 1.0-only keystones (${found10Keystones.join(", ")}) without 0.5 '${POE2_0_5_ONLY_KEYSTONE}'`,
    );
  }

  let jaccardWith10 = null;
  if (
    typeof tree10Text === "string" &&
    tree10Text.length > 0 &&
    sig05.nodeIds.size >= TOPOLOGY_MIN_NODES
  ) {
    const sig10 = extractTreeLuaSignature(tree10Text);
    if (sig10.nodeIds.size >= TOPOLOGY_MIN_NODES) {
      let intersection = 0;
      for (const id of sig05.nodeIds) {
        if (sig10.nodeIds.has(id)) {
          intersection += 1;
        }
      }
      const union = sig05.nodeIds.size + sig10.nodeIds.size - intersection;
      jaccardWith10 = union > 0 ? intersection / union : 0;
      if (jaccardWith10 >= TOPOLOGY_JACCARD_CONTAMINATION_THRESHOLD) {
        reasons.push(
          `node-ID Jaccard overlap with ${TREE_1_0_REL} is ${jaccardWith10.toFixed(4)} (${intersection}/${union})`,
        );
      }
    }
  }

  return {
    contaminated: reasons.length > 0,
    reasons,
    nodeCount: sig05.nodeIds.size,
    jaccardWith10,
  };
}

async function healLegacy05TreeIfContaminated(stagePoe2, stagedMap, repo, options) {
  const entry05 = stagedMap.get(LEGACY_05_TREE_REL);
  if (!entry05) {
    return { restored: false, reasons: [] };
  }
  const tree05Path = path.join(stagePoe2, ...LEGACY_05_TREE_REL.split("/"));
  const tree10Path = path.join(stagePoe2, ...TREE_1_0_REL.split("/"));
  const tree05Text = fs.readFileSync(tree05Path, "utf8");
  const tree10Text = fs.existsSync(tree10Path) ? fs.readFileSync(tree10Path, "utf8") : null;

  const initialCheck = inspectLegacy05TreeContamination(tree05Text, tree10Text);
  if (!initialCheck.contaminated) {
    return { restored: false, reasons: [] };
  }

  const cleanUrl =
    typeof options.legacy05TreeUrl === "string" && options.legacy05TreeUrl.trim().length > 0
      ? options.legacy05TreeUrl.trim()
      : `https://raw.githubusercontent.com/${repo}/${LEGACY_05_TREE_CLEAN_COMMIT}/src/${LEGACY_05_TREE_REL}`;
  const expectedSha1 = String(options.legacy05TreeExpectedSha1 ?? LEGACY_05_TREE_CLEAN_SHA1)
    .trim()
    .toLowerCase();
  const expectedSha256 = String(options.legacy05TreeExpectedSha256 ?? LEGACY_05_TREE_CLEAN_SHA256)
    .trim()
    .toLowerCase();

  const resp = await fetchBufferWithRetry(cleanUrl, {
    timeoutMs: options.timeoutMs ?? 60_000,
    idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
    maxAttempts: options.maxAttempts ?? 4,
  });
  const actualSha1 = sha1Hex(resp.body);
  const actualSha256 = sha256Hex(resp.body);
  if (actualSha1 !== expectedSha1 || actualSha256 !== expectedSha256) {
    throw new Error(
      `Clean ${LEGACY_05_TREE_REL} hash mismatch from ${sanitizeForError(cleanUrl)} (expected sha1=${expectedSha1} sha256=${expectedSha256}, got sha1=${actualSha1} sha256=${actualSha256})`,
    );
  }

  const restoredCheck = inspectLegacy05TreeContamination(resp.body.toString("utf8"), tree10Text);
  if (restoredCheck.contaminated) {
    throw new Error(
      `Refusing to pack contaminated ${LEGACY_05_TREE_REL} after restoration: ${restoredCheck.reasons.join("; ")}`,
    );
  }

  fs.writeFileSync(tree05Path, resp.body);
  stagedMap.set(LEGACY_05_TREE_REL, {
    ...entry05,
    sha1: actualSha1,
  });
  return { restored: true, reasons: initialCheck.reasons };
}

function assertFinalLegacy05TreeClean(stagePoe2, stagedMap) {
  if (!stagedMap.has(LEGACY_05_TREE_REL)) {
    return;
  }
  const tree05Path = path.join(stagePoe2, ...LEGACY_05_TREE_REL.split("/"));
  const tree10Path = path.join(stagePoe2, ...TREE_1_0_REL.split("/"));
  const tree05Text = fs.readFileSync(tree05Path, "utf8");
  const tree10Text = fs.existsSync(tree10Path) ? fs.readFileSync(tree10Path, "utf8") : null;
  const check = inspectLegacy05TreeContamination(tree05Text, tree10Text);
  if (check.contaminated) {
    throw new Error(
      `Refusing to pack contaminated ${LEGACY_05_TREE_REL}: ${check.reasons.join("; ")}`,
    );
  }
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

    const legacy05Heal = await healLegacy05TreeIfContaminated(stagePoe2, stagedMap, repo, options);
    assertFinalLegacy05TreeClean(stagePoe2, stagedMap);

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
      legacy05TreeRestored: legacy05Heal.restored,
      fileCount: entries.length + 2,
      bytes,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
