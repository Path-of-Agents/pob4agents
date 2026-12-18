// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ENGINE_SUBDIR, EXIT_CODES, ownValue } from "@pob4agents/core";
import { UpdateAppError } from "@pob4agents/platform";
import { POB2_DEFAULT_BRANCH, rewriteGithubUrl } from "../constants.js";

export const SLIM_IMAGE_EXTS: ReadonlySet<string> = new Set([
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

export const SLIM_WIN32_RUNTIME_DLLS: ReadonlySet<string> = new Set([
  "lua51.dll",
  "zlib1.dll",
  "lua-utf8.dll",
  "vcruntime140.dll",
  "msvcp140.dll",
]);

const TREE_DATA_LUA_RE = /^treedata\/\d+_\d+(?:_[a-z0-9]+)?\/(?:tree|sprites|assets)\.lua$/i;
const EMPTY_SHA1 = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
const TAG_ATTR_RE = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const VERSION_TAG_RE = /<Version\b([^>]*)\/?>/i;
const SOURCE_TAG_RE = /<Source\b([^>]*)\/?>/gi;
const FILE_TAG_RE = /<File\b([^>]*)\/?>/gi;
const ROOT_TAG_RE = /<([A-Za-z_][A-Za-z0-9_:-]*)\b/;

export interface ManifestFileEntry {
  readonly rawName: string;
  readonly localRel: string;
  readonly part: string;
  readonly sha1: string;
  readonly runtime: string | null;
  readonly platform: string | null;
}

export interface PobManifest {
  readonly version: string;
  readonly branch: string;
  readonly platform: string;
  readonly sources: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly files: Readonly<Record<string, ManifestFileEntry>>;
  readonly rawXml: string;
}

export interface ParseManifestOptions {
  readonly includeWin32Runtime?: boolean | undefined;
  readonly slim?: boolean | undefined;
}

export interface ManifestDiffResult {
  readonly toDownload: readonly ManifestFileEntry[];
  readonly toDelete: readonly string[];
}

function createNullProtoRecord<T>(): Record<string, T> {
  const out: Record<string, T> = Object.create(null);
  return out;
}

function parseXmlAttrs(attrText: string): Record<string, string> {
  const out = createNullProtoRecord<string>();
  TAG_ATTR_RE.lastIndex = 0;
  let match = TAG_ATTR_RE.exec(attrText);
  while (match !== null) {
    const key = match[1];
    const val = match[2] ?? match[3] ?? "";
    if (key !== undefined) {
      out[key] = val;
    }
    match = TAG_ATTR_RE.exec(attrText);
  }
  return out;
}

export function isSlimManifestEntry(
  localRel: string,
  options: { readonly keepWin32: boolean },
): boolean {
  const posix = localRel.replaceAll("\\", "/");
  const low = posix.toLowerCase();
  for (const ext of SLIM_IMAGE_EXTS) {
    if (low.endsWith(ext)) {
      return false;
    }
  }
  const parts = posix.split("/");
  if (parts.length === 1) {
    if (low.endsWith(".lua")) {
      return true;
    }
    return options.keepWin32 && SLIM_WIN32_RUNTIME_DLLS.has(low);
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
    // Keep every tree version's Lua table (0_1..latest) so PoB2 TreeTab:Load never
    // crashes in PassiveTree.lua on builds with legacy specs or omitted treeVersion.
    return TREE_DATA_LUA_RE.test(low);
  }
  return false;
}

function sha1Hex(buf: Uint8Array): string {
  return crypto.createHash("sha1").update(buf).digest("hex").toLowerCase();
}

function replaceLfToCrlf(data: Buffer): Buffer {
  return Buffer.from(data.toString("latin1").replaceAll("\n", "\r\n"), "latin1");
}

function replaceCrlfToLf(data: Buffer): Buffer {
  return Buffer.from(data.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
}

/**
 * Verify bytes against PoB2 manifest SHA-1 (with official LF/CRLF tolerance).
 */
export function verifyPobSha1(data: Uint8Array, expectedSha1: string): boolean {
  const exp = expectedSha1.trim().toLowerCase();
  if (exp.length !== 40) {
    return false;
  }
  const buf = Buffer.from(data);
  if (sha1Hex(buf) === exp) {
    return true;
  }
  const hasLf = buf.includes(0x0a);
  const hasCrlf = buf.includes(Buffer.from("\r\n"));
  if (hasLf && !hasCrlf) {
    if (sha1Hex(replaceLfToCrlf(buf)) === exp) {
      return true;
    }
  }
  if (hasCrlf) {
    if (sha1Hex(replaceCrlfToLf(buf)) === exp) {
      return true;
    }
  }
  return false;
}

function isUnsafeManifestPath(localRel: string): boolean {
  const posix = localRel.replaceAll("\\", "/");
  if (posix.startsWith("/") || path.isAbsolute(localRel) || /^[A-Za-z]:/.test(localRel)) {
    return true;
  }
  const parts = posix.split("/");
  return parts.some((p) => p === "..");
}

function stripXmlComments(text: string): string {
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf("<!--", cursor);
    if (start < 0) {
      out += text.slice(cursor);
      break;
    }
    out += text.slice(cursor, start);
    const end = text.indexOf("-->", start + 4);
    if (end < 0) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        "Malformed PoB2 manifest: unterminated XML comment.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    cursor = end + 3;
  }
  return out;
}

function hasClosingRootTag(stripped: string, tagName: string): boolean {
  if (!stripped.endsWith(">")) {
    return false;
  }
  const openIdx = stripped.lastIndexOf("</");
  if (openIdx < 0) {
    return false;
  }
  return stripped.slice(openIdx + 2, -1).trim() === tagName;
}

export function parsePobManifest(xmlText: string, options: ParseManifestOptions = {}): PobManifest {
  const stripped = stripXmlComments(xmlText.replace(/<\?xml[\s\S]*?\?>/gi, "")).trim();
  const rootMatch = ROOT_TAG_RE.exec(stripped);
  if (rootMatch === null || rootMatch[1] !== "PoBVersion") {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Invalid PoB2 manifest root element: ${rootMatch?.[1] ?? "<empty>"}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (!hasClosingRootTag(stripped, "PoBVersion")) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      "Truncated or malformed PoB2 manifest: missing closing </PoBVersion> tag.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const verMatch = VERSION_TAG_RE.exec(stripped);
  const verAttrs = verMatch?.[1] ? parseXmlAttrs(verMatch[1]) : createNullProtoRecord<string>();
  const version = (ownValue(verAttrs, "number") ?? "").trim();
  if (version.length === 0) {
    throw new UpdateAppError("POE2-UPDATE-ERROR", "PoB2 manifest is missing <Version number=...>", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }

  const branch =
    (ownValue(verAttrs, "branch") ?? POB2_DEFAULT_BRANCH).trim() || POB2_DEFAULT_BRANCH;
  const platform = (ownValue(verAttrs, "platform") ?? "win32").trim() || "win32";
  const keepWin32 = options.includeWin32Runtime ?? process.platform === "win32";
  const slim = options.slim ?? false;

  const sources = createNullProtoRecord<Record<string, string>>();
  SOURCE_TAG_RE.lastIndex = 0;
  let srcMatch = SOURCE_TAG_RE.exec(stripped);
  while (srcMatch !== null) {
    const attrs = parseXmlAttrs(srcMatch[1] ?? "");
    const part = (ownValue(attrs, "part") ?? "").trim();
    const url = (ownValue(attrs, "url") ?? "").trim();
    const plat = (ownValue(attrs, "platform") ?? "any").trim() || "any";
    if (part.length > 0 && url.length > 0) {
      const partMap = ownValue(sources, part) ?? createNullProtoRecord<string>();
      partMap[plat] = url;
      sources[part] = partMap;
    }
    srcMatch = SOURCE_TAG_RE.exec(stripped);
  }

  const rawEntries: Array<Record<string, string>> = [];
  FILE_TAG_RE.lastIndex = 0;
  let fileMatch = FILE_TAG_RE.exec(stripped);
  while (fileMatch !== null) {
    const attrs = parseXmlAttrs(fileMatch[1] ?? "");
    const rawName = (ownValue(attrs, "name") ?? "").trim();
    const sha1 = (ownValue(attrs, "sha1") ?? "").trim().toLowerCase();
    const plat = ownValue(attrs, "platform")?.trim() ?? "";
    const runtime = ownValue(attrs, "runtime")?.trim() ?? "";
    if (rawName.length > 0 && sha1.length > 0) {
      const eligible = keepWin32
        ? !((plat.length > 0 && plat !== "win32") || (runtime.length > 0 && runtime !== "win32"))
        : plat !== "win32" && runtime !== "win32" && (plat === "" || plat === "any");
      if (eligible) {
        rawEntries.push(attrs);
      }
    }
    fileMatch = FILE_TAG_RE.exec(stripped);
  }

  const files = createNullProtoRecord<ManifestFileEntry>();
  for (const attrs of rawEntries) {
    const rawName = (ownValue(attrs, "name") ?? "").trim();
    const part = (ownValue(attrs, "part") ?? "program").trim() || "program";
    const sha1 = (ownValue(attrs, "sha1") ?? "").trim().toLowerCase();
    const localRel = rawName.replaceAll("{space}", " ");
    if (isUnsafeManifestPath(localRel)) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", `Unsafe manifest path: ${rawName}`, {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
    if (slim && !isSlimManifestEntry(localRel, { keepWin32 })) {
      continue;
    }
    files[rawName] = {
      rawName,
      localRel,
      part,
      sha1,
      runtime: ownValue(attrs, "runtime")?.trim() || null,
      platform: ownValue(attrs, "platform")?.trim() || null,
    };
  }

  if (Object.keys(sources).length === 0 || Object.keys(files).length === 0) {
    throw new UpdateAppError("POE2-UPDATE-ERROR", "PoB2 manifest contains no sources or files.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }

  return { version, branch, platform, sources, files, rawXml: xmlText };
}

export function buildManifestFileUrl(
  manifest: PobManifest,
  entry: ManifestFileEntry,
  options: {
    readonly mirror?: string | null | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly skipRawMirror?: boolean | undefined;
    readonly branchOverride?: string | undefined;
  } = {},
): string {
  const partSources = ownValue(manifest.sources, entry.part);
  if (!partSources) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `No <Source> defined in PoB2 manifest for part='${entry.part}'`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const baseRaw = ownValue(partSources, manifest.platform) ?? ownValue(partSources, "any");
  if (!baseRaw) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `No matching platform source for part='${entry.part}'`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const base = baseRaw.replaceAll("{branch}", options.branchOverride ?? manifest.branch);
  const quoted = entry.rawName
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return rewriteGithubUrl(`${base}${quoted}`, options.mirror, options.env, {
    skipRawMirror: options.skipRawMirror,
  });
}

function joinManifestRel(rootDir: string, localRel: string): string {
  const parts = localRel
    .replaceAll("\\", "/")
    .split("/")
    .filter((seg) => seg.length > 0);
  return path.join(rootDir, ...parts);
}

export function diffPobManifest(
  poe2Dir: string,
  remoteManifest: PobManifest,
  options: {
    readonly verifyLocalSha1?: boolean | undefined;
    readonly slim?: boolean | undefined;
    readonly includeWin32Runtime?: boolean | undefined;
    readonly gameSubdir?: string | undefined;
  } = {},
): ManifestDiffResult {
  const poe2 = path.resolve(poe2Dir);
  const verifyLocalSha1 = options.verifyLocalSha1 ?? true;
  const slim = options.slim ?? false;
  const gameSubdir = options.gameSubdir ?? ENGINE_SUBDIR;

  let localManifest: PobManifest | null = null;
  const localManifestPath = path.join(poe2, "manifest.xml");
  if (fs.existsSync(localManifestPath)) {
    try {
      localManifest = parsePobManifest(fs.readFileSync(localManifestPath, "utf8"), {
        slim: false,
        includeWin32Runtime: options.includeWin32Runtime,
      });
    } catch {
      localManifest = null;
    }
  }

  const toDownload: ManifestFileEntry[] = [];
  for (const entry of Object.values(remoteManifest.files)) {
    const localPath = joinManifestRel(poe2, entry.localRel);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(localPath);
    } catch {
      toDownload.push(entry);
      continue;
    }
    if (!stat.isFile()) {
      toDownload.push(entry);
      continue;
    }
    if (verifyLocalSha1) {
      try {
        const data = fs.readFileSync(localPath);
        if (!verifyPobSha1(data, entry.sha1)) {
          toDownload.push(entry);
        }
      } catch {
        toDownload.push(entry);
      }
    } else if (localManifest !== null) {
      const localEntry = ownValue(localManifest.files, entry.rawName);
      if (!localEntry || localEntry.sha1 !== entry.sha1) {
        toDownload.push(entry);
      }
    } else {
      toDownload.push(entry);
    }
  }

  const toDelete: string[] = [];
  if (localManifest !== null) {
    const remoteRels = new Set(
      Object.values(remoteManifest.files).map((e) =>
        e.localRel.replaceAll("\\", "/").toLowerCase(),
      ),
    );
    if (slim && remoteManifest.rawXml.length > 0) {
      try {
        const full = parsePobManifest(remoteManifest.rawXml, {
          slim: false,
          includeWin32Runtime: options.includeWin32Runtime,
        });
        for (const e of Object.values(full.files)) {
          remoteRels.add(e.localRel.replaceAll("\\", "/").toLowerCase());
        }
      } catch {
        // Ignore full manifest re-parse error.
      }
    }
    for (const oldEntry of Object.values(localManifest.files)) {
      const normRel = oldEntry.localRel.replaceAll("\\", "/");
      if (
        !remoteRels.has(normRel.toLowerCase()) &&
        fs.existsSync(joinManifestRel(poe2, oldEntry.localRel))
      ) {
        toDelete.push(gameSubdir.length > 0 ? path.posix.join(gameSubdir, normRel) : normRel);
      }
    }
  }

  return { toDownload, toDelete };
}

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isNonEmptyRegularFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function isTreeDataRel(localRel: string): boolean {
  return localRel.replaceAll("\\", "/").toLowerCase().startsWith("treedata/");
}

function isTreeDataLuaRel(localRel: string): boolean {
  return TREE_DATA_LUA_RE.test(localRel.replaceAll("\\", "/").toLowerCase());
}

/**
 * Returns true when `manifest.xml` is missing/empty/corrupt/truncated, any slim
 * file listed in the local manifest is missing, any non-empty manifest entry is
 * truncated to 0 bytes on disk (entries whose SHA-1 is the empty-byte digest may
 * legitimately be 0 bytes), any `TreeData/` file is empty, or any
 * `TreeData/<ver>/*.lua` file fails its SHA-1 check.
 */
export function hasIncompleteLocalSlimFiles(
  poe2Dir: string,
  options: { readonly includeWin32Runtime?: boolean | undefined } = {},
): boolean {
  const poe2 = path.resolve(poe2Dir);
  const localManifestPath = path.join(poe2, "manifest.xml");
  if (!isNonEmptyRegularFile(localManifestPath)) {
    return true;
  }
  try {
    const localManifest = parsePobManifest(fs.readFileSync(localManifestPath, "utf8"), {
      includeWin32Runtime: options.includeWin32Runtime,
      slim: true,
    });
    for (const entry of Object.values(localManifest.files)) {
      const localPath = joinManifestRel(poe2, entry.localRel);
      if (isTreeDataRel(entry.localRel)) {
        if (!isNonEmptyRegularFile(localPath)) {
          return true;
        }
        if (
          isTreeDataLuaRel(entry.localRel) &&
          entry.sha1.length > 0 &&
          !verifyPobSha1(fs.readFileSync(localPath), entry.sha1)
        ) {
          return true;
        }
      } else {
        const expectEmpty = entry.sha1.trim().toLowerCase() === EMPTY_SHA1;
        if (expectEmpty ? !isRegularFile(localPath) : !isNonEmptyRegularFile(localPath)) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return true;
  }
}
