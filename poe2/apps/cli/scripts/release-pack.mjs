// SPDX-License-Identifier: GPL-3.0-only
// Zero-dependency reproducible archive writer and safety verifier (.zip & .tar.gz) for pob4agents2.

import fs from "node:fs";
import path from "node:path";
import posixPath from "node:path/posix";
import zlib from "node:zlib";

// Fixed DOS timestamp: 2020-01-01 00:00:00 -> date=(40<<9)|(1<<5)|1=0x5021, time=0x0000
const DOS_TIME = 0x0000;
const DOS_DATE = ((2020 - 1980) << 9) | (1 << 5) | 1;
const UTF8_FLAG = 0x0800;

export function pathEscapes(rawName) {
  if (rawName.startsWith("/") || rawName.startsWith("\\") || /^[A-Za-z]:/.test(rawName)) {
    return true;
  }
  const norm = posixPath.normalize(rawName.replaceAll("\\", "/"));
  return norm === ".." || norm.startsWith("../");
}

function linkEscapes(name, linkname, isSymlink) {
  if (linkname.startsWith("/") || linkname.startsWith("\\")) {
    return true;
  }
  if (isSymlink) {
    return pathEscapes(posixPath.join(posixPath.dirname(name), linkname));
  }
  return pathEscapes(linkname);
}

export function collectFilesRecursive(rootDir) {
  const results = [];
  function walk(curDir) {
    const entries = fs.readdirSync(curDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(curDir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`Refusing to package symlink entry: ${full}`);
      }
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, full).replaceAll("\\", "/");
        results.push({ rel, full });
      } else {
        throw new Error(`Refusing to package special filesystem entry: ${full}`);
      }
    }
  }
  walk(rootDir);
  results.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return results;
}

export function collectTreeEntries(rootDir) {
  const results = [];
  function walk(curDir) {
    const entries = fs.readdirSync(curDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(curDir, entry.name);
      const rel = path.relative(rootDir, full).replaceAll("\\", "/");
      if (entry.isSymbolicLink()) {
        throw new Error(`Refusing to package symlink entry: ${full}`);
      }
      if (entry.isDirectory()) {
        results.push({ rel, full, kind: "dir" });
        walk(full);
      } else if (entry.isFile()) {
        results.push({ rel, full, kind: "file" });
      } else {
        throw new Error(`Refusing to package special filesystem entry: ${full}`);
      }
    }
  }
  walk(rootDir);
  results.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return results;
}

function isExecutableEntry(rel, fullPath, forcedExecSet) {
  if (forcedExecSet.has(rel)) {
    return true;
  }
  if (process.platform !== "win32") {
    try {
      const st = fs.statSync(fullPath);
      return (st.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  }
  return false;
}

export function writeReproducibleZip(outPath, rootDir) {
  const files = collectFilesRecursive(rootDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const item of files) {
    const nameBuf = Buffer.from(item.rel, "utf8");
    const rawData = fs.readFileSync(item.full);
    const compressed = zlib.deflateRawSync(rawData, { level: 9 });
    const crc = zlib.crc32(rawData) >>> 0;

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(UTF8_FLAG, 6);
    localHdr.writeUInt16LE(8, 8);
    localHdr.writeUInt16LE(DOS_TIME, 10);
    localHdr.writeUInt16LE(DOS_DATE, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(compressed.length, 18);
    localHdr.writeUInt32LE(rawData.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE((3 << 8) | 20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(UTF8_FLAG, 8);
    centralHdr.writeUInt16LE(8, 10);
    centralHdr.writeUInt16LE(DOS_TIME, 12);
    centralHdr.writeUInt16LE(DOS_DATE, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(compressed.length, 20);
    centralHdr.writeUInt32LE(rawData.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHdr.writeUInt32LE(offset, 42);

    localParts.push(localHdr, nameBuf, compressed);
    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.concat([...localParts, centralBuf, eocd]));
}

export function inspectZipEntries(bufOrPath) {
  const buf = typeof bufOrPath === "string" ? fs.readFileSync(bufOrPath) : bufOrPath;
  const label = typeof bufOrPath === "string" ? path.basename(bufOrPath) : "archive.zip";
  const minEocd = 22;
  if (buf.length < minEocd) {
    throw new Error(`${label} is too small to be a valid .zip`);
  }
  const searchStart = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let i = buf.length - minEocd; i >= searchStart; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error(`${label} has no zip End-of-Central-Directory record`);
  }
  const entryCount = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  if (cdOffset + cdSize > eocdPos) {
    throw new Error(`${label} has a corrupt central directory offset/size`);
  }
  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error(`${label} has a corrupt central directory entry at index ${i}`);
    }
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttr = buf.readUInt32LE(pos + 38);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      externalAttr,
      localHeaderOffset,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function zipProblems(zipPath, requiredNames) {
  const base = path.basename(zipPath);
  let entries;
  try {
    entries = inspectZipEntries(zipPath);
  } catch (err) {
    return [err instanceof Error ? err.message : `${base}: ${String(err)}`];
  }
  const names = new Set();
  const problems = [];
  for (const e of entries) {
    if (((e.externalAttr >>> 16) & 0o170000) === 0o120000) {
      problems.push(`${base} contains symlink entry: ${e.name}`);
    }
    names.add(e.name);
  }
  for (const req of requiredNames) {
    if (!names.has(req)) {
      problems.push(`${base} is missing required entry ${req}`);
    }
  }
  for (const name of names) {
    if (pathEscapes(name)) {
      problems.push(`${base} has an unsafe path: ${name}`);
    }
  }
  return problems;
}

export function assertZipSizeCap(zipPath, maxBytes, options = {}) {
  const base = path.basename(zipPath);
  const actualBytes = fs.statSync(zipPath).size;
  if (actualBytes <= maxBytes) {
    return actualBytes;
  }
  const topN = options.topN ?? 10;
  let topLines = "";
  try {
    const entries = inspectZipEntries(zipPath)
      .sort(
        (a, b) => b.compressedSize - a.compressedSize || b.uncompressedSize - a.uncompressedSize,
      )
      .slice(0, topN);
    topLines = entries
      .map(
        (e, idx) =>
          `  #${idx + 1} ${e.name} (compressed=${e.compressedSize}B, uncompressed=${e.uncompressedSize}B)`,
      )
      .join("\n");
  } catch (err) {
    topLines = `  (failed to inspect entries: ${err instanceof Error ? err.message : String(err)})`;
  }
  if (options.removeOnFail !== false) {
    fs.rmSync(zipPath, { force: true });
  }
  throw new Error(
    `${base} exceeds size cap: actual=${actualBytes} bytes > max=${maxBytes} bytes.\nTop-${topN} largest entries:\n${topLines}`,
  );
}

const UNWRAPPED_ZIP_TOPS = new Set([
  "data",
  "engine",
  "fonts",
  "poe1",
  "poe2",
  "ui",
  "pobtools",
  "filters",
]);

function trimSlashes(value, trimLeading) {
  let start = 0;
  let end = value.length;
  if (trimLeading) {
    while (start < end && value.charCodeAt(start) === 47) {
      start += 1;
    }
  }
  while (end > start && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

function matchesZipPrefix(relLow, prefix) {
  const p = trimSlashes(prefix.replaceAll("\\", "/"), true).toLowerCase();
  return p.length > 0 && (relLow === p || relLow.startsWith(`${p}/`));
}

export function extractZipEntriesSafe(zipBuf, destDir, options = {}) {
  const onlyPrefixes = options.onlyPrefixes ?? [];
  const filterEntry = typeof options.filterEntry === "function" ? options.filterEntry : null;
  const maxTotalBytes = options.maxTotalBytes ?? 256 * 1024 * 1024;
  const maxEntryBytes = options.maxEntryBytes ?? 64 * 1024 * 1024;
  const rawEntries = inspectZipEntries(zipBuf);
  const parsed = [];
  for (const e of rawEntries) {
    if (((e.externalAttr >>> 16) & 0o170000) === 0o120000) {
      throw new Error(`Refusing ZIP symlink entry: ${e.name}`);
    }
    if (e.name.endsWith("/") || e.name.endsWith("\\")) {
      continue;
    }
    if (pathEscapes(e.name)) {
      throw new Error(`Zip Slip detected: ${e.name}`);
    }
    const parts = e.name
      .replaceAll("\\", "/")
      .split("/")
      .filter((s) => s.length > 0);
    if (parts.some((s) => s === ".." || s === ".")) {
      throw new Error(`Zip Slip detected: ${e.name}`);
    }
    if (parts.length > 0) {
      parsed.push({ ...e, parts });
    }
  }
  const tops = new Set(parsed.map((e) => e.parts[0]));
  const singleTop = tops.size === 1 ? [...tops][0] : undefined;
  const stripTop = singleTop !== undefined && !UNWRAPPED_ZIP_TOPS.has(singleTop.toLowerCase());
  const destResolved = path.resolve(destDir);
  fs.mkdirSync(destResolved, { recursive: true });
  const extracted = new Map();
  let totalBytes = 0;

  for (const e of parsed) {
    const parts = stripTop && e.parts.length > 1 ? e.parts.slice(1) : e.parts;
    const rel = parts.join("/");
    const low = rel.toLowerCase();
    if (onlyPrefixes.length > 0 && !onlyPrefixes.some((p) => matchesZipPrefix(low, p))) {
      continue;
    }
    if (filterEntry !== null && !filterEntry(rel)) {
      continue;
    }
    const outPath = path.resolve(destResolved, ...parts);
    const relFromDest = path.relative(destResolved, outPath);
    if (relFromDest.startsWith("..") || path.isAbsolute(relFromDest)) {
      throw new Error(`Zip Slip detected: ${e.name}`);
    }
    const lfh = e.localHeaderOffset;
    if (lfh + 30 > zipBuf.length || zipBuf.readUInt32LE(lfh) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header for '${e.name}'`);
    }
    const dataStart = lfh + 30 + zipBuf.readUInt16LE(lfh + 26) + zipBuf.readUInt16LE(lfh + 28);
    const dataEnd = dataStart + e.compressedSize;
    if (dataEnd > zipBuf.length) {
      throw new Error(`Truncated ZIP data for '${e.name}'`);
    }
    const comp = zipBuf.subarray(dataStart, dataEnd);
    let data;
    if (e.method === 0) {
      if (comp.length > maxEntryBytes) {
        throw new Error(`ZIP entry '${e.name}' exceeds max entry size`);
      }
      data = comp;
    } else if (e.method === 8) {
      data = zlib.inflateRawSync(comp, { maxOutputLength: maxEntryBytes });
    } else {
      throw new Error(`Unsupported ZIP method ${e.method} for '${e.name}'`);
    }
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw new Error(`ZIP extraction exceeded total cap (${maxTotalBytes} bytes)`);
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, data);
    extracted.set(rel, outPath);
  }
  return extracted;
}

function writeOctal(buf, offset, length, value) {
  const oct = value.toString(8).padStart(length - 1, "0");
  buf.write(oct.slice(-(length - 1)), offset, length - 1, "ascii");
  buf[offset + length - 1] = 0;
}

export function buildTarHeader(nameStr, mode, size, typeflag) {
  const hdr = Buffer.alloc(512, 0);
  const nameBuf = Buffer.from(nameStr, "utf8");
  nameBuf.copy(hdr, 0, 0, Math.min(100, nameBuf.length));
  writeOctal(hdr, 100, 8, mode);
  writeOctal(hdr, 108, 8, 0);
  writeOctal(hdr, 116, 8, 0);
  writeOctal(hdr, 124, 12, size);
  writeOctal(hdr, 136, 12, 0);
  hdr.fill(0x20, 148, 156);
  hdr.write(typeflag, 156, 1, "ascii");
  hdr.write("ustar\0", 257, 6, "ascii");
  hdr.write("00", 263, 2, "ascii");

  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += hdr[i] ?? 0;
  }
  const chk = `${sum.toString(8).padStart(6, "0")}\0 `;
  hdr.write(chk, 148, 8, "ascii");
  return hdr;
}

function buildPaxPathRecord(relPath) {
  const tail = ` path=${relPath}\n`;
  let total = Buffer.byteLength(tail, "utf8") + 1;
  while (true) {
    const candidate = `${total}${tail}`;
    const bytes = Buffer.byteLength(candidate, "utf8");
    if (bytes === total) {
      return Buffer.from(candidate, "utf8");
    }
    total = bytes;
  }
}

function padTarBlock(buf) {
  const rem = buf.length % 512;
  if (rem === 0) {
    return buf;
  }
  return Buffer.concat([buf, Buffer.alloc(512 - rem, 0)]);
}

export function writeReproducibleTarGz(outPath, entries, forcedExec = []) {
  const forcedExecSet = new Set(forcedExec);
  const blocks = [];

  for (const item of entries) {
    const relName = item.kind === "dir" ? `${trimSlashes(item.rel, false)}/` : item.rel;
    const relBytes = Buffer.byteLength(relName, "utf8");
    if (relBytes > 99) {
      const paxPayload = buildPaxPathRecord(relName);
      const paxName = `PaxHeader/${posixPath.basename(item.rel)}`.slice(0, 99);
      blocks.push(buildTarHeader(paxName, 0o644, paxPayload.length, "x"));
      blocks.push(padTarBlock(paxPayload));
    }

    if (item.kind === "dir") {
      blocks.push(buildTarHeader(relName, 0o755, 0, "5"));
    } else {
      const data = fs.readFileSync(item.full);
      const mode = isExecutableEntry(item.rel, item.full, forcedExecSet) ? 0o755 : 0o644;
      blocks.push(buildTarHeader(relName, mode, data.length, "0"));
      if (data.length > 0) {
        blocks.push(padTarBlock(data));
      }
    }
  }

  blocks.push(Buffer.alloc(1024, 0));
  const tarBuf = Buffer.concat(blocks);
  const gzBuf = zlib.gzipSync(tarBuf, { level: 9 });
  // Zero gzip header mtime (bytes 4..7) and set OS byte 9 to Unix (0x03) for reproducibility.
  gzBuf[4] = 0;
  gzBuf[5] = 0;
  gzBuf[6] = 0;
  gzBuf[7] = 0;
  gzBuf[9] = 3;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, gzBuf);
}

function readTarString(buf, start, len) {
  let end = start;
  const max = start + len;
  while (end < max && buf[end] !== 0) {
    end += 1;
  }
  return buf.subarray(start, end).toString("utf8");
}

function parseTarOctal(buf, start, len) {
  const text = readTarString(buf, start, len).trim();
  if (text.length === 0) {
    return 0;
  }
  return Number.parseInt(text, 8);
}

function parsePaxRecords(buf) {
  const out = {};
  let pos = 0;
  while (pos < buf.length) {
    const sp = buf.indexOf(0x20, pos);
    if (sp < 0) {
      break;
    }
    const recLen = Number.parseInt(buf.subarray(pos, sp).toString("ascii"), 10);
    if (!Number.isFinite(recLen) || recLen <= 0 || pos + recLen > buf.length) {
      break;
    }
    const line = buf.subarray(sp + 1, pos + recLen - 1).toString("utf8");
    const eq = line.indexOf("=");
    if (eq > 0) {
      out[line.slice(0, eq)] = line.slice(eq + 1);
    }
    pos += recLen;
  }
  return out;
}

// Every member in archive order, a repeated name included: a check of the whole member list has
// to see a name the archive holds twice. Throws when the archive cannot be read to its end.
export function listTarMembers(tarGzPath) {
  const base = path.basename(tarGzPath);
  let tarBuf;
  try {
    tarBuf = zlib.gunzipSync(fs.readFileSync(tarGzPath));
  } catch (err) {
    throw new Error(
      `${base} is not a readable .tar.gz: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const members = [];
  let paxOverrides = null;
  let pos = 0;

  while (pos + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(pos, pos + 512);
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (hdr[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) {
      break;
    }

    const rawName = readTarString(hdr, 0, 100);
    const prefix = readTarString(hdr, 345, 155);
    const mode = parseTarOctal(hdr, 100, 8);
    const size = parseTarOctal(hdr, 124, 12);
    if (!Number.isFinite(size) || size < 0) {
      throw new Error(`${base} has invalid entry size for ${rawName}`);
    }
    const typeflag = String.fromCharCode(hdr[156] ?? 0);
    const rawLink = readTarString(hdr, 157, 100);
    const dataStart = pos + 512;
    const dataEnd = dataStart + size;
    const nextPos = dataStart + Math.ceil(size / 512) * 512;
    if (dataEnd > tarBuf.length) {
      throw new Error(`${base} is truncated inside entry ${rawName}`);
    }

    if (typeflag === "x") {
      paxOverrides = parsePaxRecords(tarBuf.subarray(dataStart, dataEnd));
      pos = nextPos;
      continue;
    }

    const defaultName = prefix.length > 0 ? `${prefix}/${rawName}` : rawName;
    const name = paxOverrides?.path ?? defaultName;
    const linkname = paxOverrides?.linkpath ?? rawLink;
    paxOverrides = null;

    members.push({ name, mode, typeflag, linkname });
    pos = nextPos;
  }
  return members;
}

export function tarProblems(tarGzPath, requiredExecutables, requiredFiles = []) {
  const base = path.basename(tarGzPath);
  const members = new Map();
  try {
    for (const member of listTarMembers(tarGzPath)) {
      members.set(member.name, member);
    }
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }

  const problems = [];
  for (const req of requiredExecutables) {
    const m = members.get(req);
    const isReg = m !== undefined && (m.typeflag === "0" || m.typeflag === "\0");
    if (!isReg || (m.mode & 0o111) === 0) {
      problems.push(`${base} has no executable ${req}`);
    }
  }
  for (const req of requiredFiles) {
    const m = members.get(req);
    const isReg = m !== undefined && (m.typeflag === "0" || m.typeflag === "\0");
    if (!isReg) {
      problems.push(`${base} is missing required file ${req}`);
    }
  }
  for (const m of members.values()) {
    if (pathEscapes(m.name)) {
      problems.push(`${base} has an unsafe path: ${m.name}`);
    }
    if (
      (m.typeflag === "1" || m.typeflag === "2") &&
      linkEscapes(m.name, m.linkname, m.typeflag === "2")
    ) {
      problems.push(`${base} has a link leaving the archive: ${m.name} -> ${m.linkname}`);
    }
  }
  return problems;
}
