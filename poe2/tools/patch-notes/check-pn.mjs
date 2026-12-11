// SPDX-License-Identifier: GPL-3.0-only
// Verifies the archived PoE2 1.0.0 patch notes against the `source` record that
// assets/data/patch-notes/1.0.0/facts.json carries. No third-party dependencies.
//
//   node tools/patch-notes/check-pn.mjs             # offline gate (default): sha256,
//                                                   # bytes, lines and item count of the
//                                                   # gunzipped archive vs facts.json
//   node tools/patch-notes/check-pn.mjs --remote    # best effort: ask the official API for
//                                                   # the current publishedAt / item count
//   node tools/patch-notes/check-pn.mjs --facts <path> --archive <path>
//
// Exit codes: `--check` exits 1 on any mismatch (usable as a gate). `--remote` always exits
// 0 and only prints 一致 / 官方已更新 / 网络不可用, because a missing network or a changed
// upstream must not fail an offline CI run.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const SCRIPTS_DIR = import.meta.dirname;
const POE2_ROOT = path.resolve(SCRIPTS_DIR, "..", "..");
const DEFAULT_FACTS = path.join(POE2_ROOT, "assets", "data", "patch-notes", "1.0.0", "facts.json");
const DEFAULT_ARCHIVE = path.join(POE2_ROOT, "docs", "patch-notes", "1.0.0", "pn-1.0.0.en.md.gz");
const REMOTE_TIMEOUT_MS = 15_000;
const ITEM_LINE_RE = /^[ \t]*- /;
const MAX_WALK_DEPTH = 12;

const USAGE = `Usage: node tools/patch-notes/check-pn.mjs [--check | --remote]
                                   [--facts <facts.json>] [--archive <pn.md.gz>]

  --check     (default) offline: compare the gunzipped archive against facts.json's source
  --remote    best effort: fetch the official API and report 一致 / 官方已更新 / 网络不可用`;

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function countLines(text) {
  const normalized = text.replace(/\r?\n$/, "");
  return normalized.length === 0 ? 0 : normalized.split(/\r?\n/).length;
}

function countItems(text) {
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (ITEM_LINE_RE.test(line)) {
      count += 1;
    }
  }
  return count;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record, key, where) {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${where}.${key} must be a non-empty string`);
  }
  return value;
}

function readInteger(record, key, where) {
  const value = record[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${where}.${key} must be a non-negative integer`);
  }
  return value;
}

/** Reads `source` out of facts.json and rejects a malformed record instead of guessing. */
function readSource(factsPath) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(factsPath, "utf8"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`cannot read ${factsPath}: ${message}`);
  }
  if (!isRecord(parsed) || !isRecord(parsed.source)) {
    throw new Error(`${factsPath} has no 'source' object`);
  }
  const source = parsed.source;
  const where = "source";
  const facts = Array.isArray(parsed.facts) ? parsed.facts : [];
  return {
    factsCount: facts.length,
    source: {
      url: readString(source, "url", where),
      apiUrl: readString(source, "apiUrl", where),
      publishedAt: readString(source, "publishedAt", where),
      retrievedAt: readString(source, "retrievedAt", where),
      stagedFile: readString(source, "stagedFile", where),
      stagedSha256: readString(source, "stagedSha256", where).toLowerCase(),
      stagedBytes: readInteger(source, "stagedBytes", where),
      stagedLines: readInteger(source, "stagedLines", where),
      itemCount: readInteger(source, "itemCount", where),
    },
  };
}

function report(label, ok, expected, actual) {
  const mark = ok ? "OK  " : "FAIL";
  console.log(`${mark} ${label}: expected ${expected}, got ${actual}`);
  return ok;
}

/** Default gate: the archive must decompress to exactly the bytes facts.json recorded. */
function runLocalCheck(options) {
  let source;
  let factsCount;
  try {
    const facts = readSource(options.factsPath);
    source = facts.source;
    factsCount = facts.factsCount;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`FAIL ${message}`);
    return false;
  }

  const archiveName = path.basename(options.archivePath).replace(/\.gz$/i, "");
  console.log(`facts   ${path.relative(POE2_ROOT, options.factsPath)} (${factsCount} entries)`);
  console.log(`archive ${path.relative(POE2_ROOT, options.archivePath)}`);
  console.log(`source  ${source.url}`);

  let compressed;
  try {
    compressed = fs.readFileSync(options.archivePath);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`FAIL cannot read the archive: ${message}`);
    return false;
  }

  // Hash the raw decompressed bytes: re-encoding the text as UTF-8 would hide a BOM or a
  // stray invalid byte and quietly pass a corrupted archive.
  let decompressed;
  try {
    decompressed = gunzipSync(compressed);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`FAIL the archive does not gunzip: ${message}`);
    return false;
  }
  const text = decompressed.toString("utf8");

  const results = [
    report("stagedFile", archiveName === source.stagedFile, source.stagedFile, archiveName),
    report(
      "content sha256",
      sha256(decompressed) === source.stagedSha256,
      source.stagedSha256,
      sha256(decompressed),
    ),
    report(
      "content bytes",
      decompressed.byteLength === source.stagedBytes,
      source.stagedBytes,
      decompressed.byteLength,
    ),
    report(
      "content lines",
      countLines(text) === source.stagedLines,
      source.stagedLines,
      countLines(text),
    ),
    report("item count", countItems(text) === source.itemCount, source.itemCount, countItems(text)),
  ];

  const ok = results.every(Boolean);
  console.log(`gz bytes ${compressed.byteLength} (sha256 ${sha256(compressed)})`);
  console.log(ok ? "PASS offline check" : "FAIL offline check");
  return ok;
}

/** Walks an unknown JSON payload and collects the metadata the remote check needs. */
function scanPayload(value, acc, depth = 0) {
  if (depth > MAX_WALK_DEPTH || acc.visited > 200_000) {
    return acc;
  }
  acc.visited += 1;
  if (typeof value === "string") {
    if (value.length > acc.longestString.length) {
      acc.longestString = value;
    }
    return acc;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      scanPayload(item, acc, depth + 1);
    }
    return acc;
  }
  if (!isRecord(value)) {
    return acc;
  }
  for (const [key, item] of Object.entries(value)) {
    if ((key === "publishedAt" || key === "updatedAt") && typeof item === "string") {
      if (acc.timestamps[key] === undefined) {
        acc.timestamps[key] = item;
      }
    }
    scanPayload(item, acc, depth + 1);
  }
  return acc;
}

/** Counts list items in a plain-text or HTML body, or returns null when neither fits. */
function countBodyItems(body) {
  if (typeof body !== "string" || body.length < 2_000) {
    return null;
  }
  const bulletLines = countItems(body);
  if (bulletLines > 100) {
    return bulletLines;
  }
  const htmlItems = body.match(/<li\b/gi);
  if (htmlItems !== null && htmlItems.length > 100) {
    return htmlItems.length;
  }
  return null;
}

function compareTimestamps(source, timestamps) {
  const published = timestamps.publishedAt;
  const updated = timestamps.updatedAt;
  if (published === undefined && updated === undefined) {
    return null;
  }
  const publishedOk = published === undefined || published === source.publishedAt;
  const updatedAt = updated === undefined ? 0 : Date.parse(updated);
  const retrievedAt = Date.parse(source.retrievedAt);
  const updatedOk =
    Number.isNaN(updatedAt) || Number.isNaN(retrievedAt) || updatedAt <= retrievedAt;
  return publishedOk && updatedOk;
}

async function runRemoteCheck(options) {
  let source;
  try {
    source = readSource(options.factsPath).source;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`网络不可用 (facts.json 读不出来，无法比对: ${message})`);
    return;
  }

  console.log(`remote  ${source.apiUrl}`);
  let payload;
  try {
    const response = await fetch(source.apiUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
    });
    if (!response.ok) {
      const status = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
      console.log(`网络不可用 (${status})`);
      return;
    }
    payload = await response.json();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`网络不可用 (${message})`);
    return;
  }

  const scan = scanPayload(payload, { timestamps: {}, longestString: "", visited: 0 });
  const timestampsOk = compareTimestamps(source, scan.timestamps);
  const remoteItems = countBodyItems(scan.longestString);
  console.log(
    `记录值 publishedAt ${source.publishedAt} / updatedAt 记录时点 ${source.retrievedAt}`,
  );
  console.log(
    `API 值 publishedAt ${scan.timestamps.publishedAt ?? "缺失"} / updatedAt ${scan.timestamps.updatedAt ?? "缺失"}`,
  );
  console.log(
    `记录值 条目数 ${source.itemCount} / API 正文条目数 ${remoteItems ?? "不可数（跳过）"}`,
  );

  if (timestampsOk === true && (remoteItems === null || remoteItems === source.itemCount)) {
    console.log("一致");
    return;
  }
  if (timestampsOk === false || (remoteItems !== null && remoteItems !== source.itemCount)) {
    console.log("官方已更新");
    return;
  }
  console.log("网络不可用 (API 可达但未取到可比对的 publishedAt / 条目数，无法判定)");
}

function parseArgs(argv) {
  const options = { mode: "check", factsPath: DEFAULT_FACTS, archivePath: DEFAULT_ARCHIVE };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check" || arg === "--remote") {
      options.mode = arg.slice(2);
    } else if (arg === "--facts" || arg === "--archive") {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error(`${arg} needs a path`);
      }
      if (arg === "--facts") {
        options.factsPath = path.resolve(value);
      } else {
        options.archivePath = path.resolve(value);
      }
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      options.mode = "help";
    } else {
      throw new Error(`unknown argument '${arg}'`);
    }
  }
  return options;
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`FAIL ${message}\n\n${USAGE}`);
    return 2;
  }
  if (options.mode === "help") {
    console.log(USAGE);
    return 0;
  }
  if (options.mode === "remote") {
    await runRemoteCheck(options);
    return 0;
  }
  return runLocalCheck(options) ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
