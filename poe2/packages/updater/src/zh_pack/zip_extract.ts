// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { UpdateAppError } from "@pob4agents/platform";
import { trimBoundarySlashes } from "../constants.js";

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const DEFAULT_MAX_ZIP_ENTRIES = 5_000;
const DEFAULT_MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024;

const UNWRAPPED_TOP_LEVELS: ReadonlySet<string> = new Set([
  "data",
  "engine",
  "fonts",
  "poe1",
  "poe2",
  "ui",
  "pobtools",
  "filters",
]);

export interface ExtractZipOptions {
  readonly skipPrefixes?: readonly string[] | undefined;
  readonly onlyPrefixes?: readonly string[] | undefined;
  readonly maxEntries?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
  readonly maxEntryBytes?: number | undefined;
}

interface ParsedCdEntry {
  readonly rawName: string;
  readonly parts: readonly string[];
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

function relMatchesPrefix(relPosixLower: string, prefix: string): boolean {
  const p = trimBoundarySlashes(prefix.replaceAll("\\", "/")).toLowerCase();
  return p.length > 0 && (relPosixLower === p || relPosixLower.startsWith(`${p}/`));
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (buf.readUInt32LE(pos) === EOCD_SIG) {
      return pos;
    }
  }
  throw new UpdateAppError("POE2-UPDATE-ERROR", "Invalid ZIP archive: missing EOCD signature.");
}

function parseZipCentralDirectory(buf: Buffer, maxEntries: number): ParsedCdEntry[] {
  if (buf.length < 22) {
    throw new UpdateAppError("POE2-UPDATE-ERROR", "Invalid ZIP archive: truncated buffer.");
  }
  const eocdOff = findEocdOffset(buf);
  const totalEntries = buf.readUInt16LE(eocdOff + 10);
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);

  if (totalEntries > maxEntries) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Refusing ZIP archive with ${totalEntries} entries (limit ${maxEntries}).`,
    );
  }
  if (cdOffset + cdSize > buf.length) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      "Invalid ZIP archive: central directory out of bounds.",
    );
  }

  const entries: ParsedCdEntry[] = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== CD_SIG) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        "Invalid ZIP archive: corrupt central directory entry.",
      );
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttr = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > buf.length) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", "Invalid ZIP archive: entry exceeds buffer.");
    }
    const rawName = buf.subarray(cursor + 46, nameEnd).toString("utf8");
    cursor = nameEnd + extraLen + commentLen;

    if (((externalAttr >>> 16) & 0o170000) === 0o120000) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", `Refusing ZIP symlink entry: ${rawName}`, {
        details: { reason: "zip_security" },
      });
    }

    if (rawName.endsWith("/") || rawName.endsWith("\\")) {
      continue;
    }
    const norm = rawName.replaceAll("\\", "/");
    if (norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", `Unsafe zip member path: ${rawName}`, {
        details: { reason: "zip_security" },
      });
    }
    const parts = norm.split("/").filter((seg) => seg.length > 0);
    if (parts.length === 0) {
      continue;
    }
    if (parts.some((seg) => seg === ".." || seg === ".")) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", `Zip Slip detected: ${rawName}`, {
        details: { reason: "zip_security" },
      });
    }
    entries.push({
      rawName,
      parts,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }
  return entries;
}

/**
 * Pure-Node safe ZIP extractor (store=0 & deflate=8 via `node:zlib`) with Zip-Slip containment,
 * single-top-level folder unwrapping, prefix filters, and decompression caps.
 */
export function extractZipSafely(
  zipBytes: Uint8Array,
  destDir: string,
  options: ExtractZipOptions = {},
): Map<string, string> {
  const buf = Buffer.isBuffer(zipBytes) ? zipBytes : Buffer.from(zipBytes);
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_ZIP_TOTAL_BYTES;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ZIP_ENTRY_BYTES;
  const onlyPrefixes = options.onlyPrefixes ?? [];
  const skipPrefixes = options.skipPrefixes ?? [];

  const entries = parseZipCentralDirectory(buf, maxEntries);
  const extracted = new Map<string, string>();
  if (entries.length === 0) {
    return extracted;
  }

  const topLevels = new Set<string>();
  for (const e of entries) {
    const first = e.parts[0];
    if (first !== undefined) {
      topLevels.add(first);
    }
  }
  const singleTop = topLevels.size === 1 ? [...topLevels][0] : undefined;
  const stripTop = singleTop !== undefined && !UNWRAPPED_TOP_LEVELS.has(singleTop.toLowerCase());

  const destResolved = path.resolve(destDir);
  fs.mkdirSync(destResolved, { recursive: true });
  let totalBytesWritten = 0;

  for (const entry of entries) {
    const parts = stripTop && entry.parts.length > 1 ? entry.parts.slice(1) : entry.parts;
    if (parts.length === 0 || parts.some((p) => p === ".." || p.length === 0)) {
      continue;
    }
    const relPosix = parts.join("/");
    const relLow = relPosix.toLowerCase();
    if (onlyPrefixes.length > 0 && !onlyPrefixes.some((op) => relMatchesPrefix(relLow, op))) {
      continue;
    }
    if (skipPrefixes.some((sp) => relMatchesPrefix(relLow, sp))) {
      continue;
    }

    const outPath = path.resolve(destResolved, ...parts);
    const relFromDest = path.relative(destResolved, outPath);
    if (relFromDest.startsWith("..") || path.isAbsolute(relFromDest)) {
      throw new UpdateAppError("POE2-UPDATE-ERROR", `Zip Slip detected: ${entry.rawName}`, {
        details: { reason: "zip_security" },
      });
    }

    const lfh = entry.localHeaderOffset;
    if (lfh + 30 > buf.length || buf.readUInt32LE(lfh) !== LFH_SIG) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Invalid ZIP local file header for '${entry.rawName}'.`,
      );
    }
    const lfhNameLen = buf.readUInt16LE(lfh + 26);
    const lfhExtraLen = buf.readUInt16LE(lfh + 28);
    const dataStart = lfh + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buf.length) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Truncated ZIP entry data for '${entry.rawName}'.`,
      );
    }
    const compSlice = buf.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (entry.method === 0) {
      if (compSlice.length > maxEntryBytes) {
        throw new UpdateAppError(
          "POE2-UPDATE-ERROR",
          `ZIP entry '${entry.rawName}' exceeds max size cap.`,
        );
      }
      content = compSlice;
    } else if (entry.method === 8) {
      try {
        content = zlib.inflateRawSync(compSlice, { maxOutputLength: maxEntryBytes });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new UpdateAppError(
          "POE2-UPDATE-ERROR",
          `Failed to inflate ZIP entry '${entry.rawName}': ${msg}`,
        );
      }
    } else {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `Unsupported ZIP compression method ${entry.method} for '${entry.rawName}'.`,
      );
    }

    totalBytesWritten += content.length;
    if (totalBytesWritten > maxTotalBytes) {
      throw new UpdateAppError(
        "POE2-UPDATE-ERROR",
        `ZIP extraction exceeded total byte cap (${maxTotalBytes} bytes).`,
      );
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content);
    extracted.set(relPosix, outPath);
  }
  return extracted;
}
