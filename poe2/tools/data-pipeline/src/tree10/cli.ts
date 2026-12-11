#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { convertGggTree10Data } from "./convert.js";
import { gzipTree10Lua, serializeTree10Lua } from "./serialize.js";
import type { Tree10ConversionSummary } from "./types.js";

interface ParsedTree10CliArgs {
  readonly help: boolean;
  readonly json: boolean;
  readonly inputPath: string | undefined;
  readonly outputPath: string | undefined;
}

function parseArgs(argv: readonly string[]): ParsedTree10CliArgs {
  let help = false;
  let json = false;
  let inputPath: string | undefined;
  let outputPath: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      break;
    }
    if (arg === "--json") {
      json = true;
    } else if (arg === "--input" || arg === "-i") {
      const next = argv[i + 1];
      if (next === undefined || next.trim().length === 0) {
        throw new Error(`Missing value for ${arg}`);
      }
      inputPath = next;
      i += 1;
    } else if (arg === "--output" || arg === "-o") {
      const next = argv[i + 1];
      if (next === undefined || next.trim().length === 0) {
        throw new Error(`Missing value for ${arg}`);
      }
      outputPath = next;
      i += 1;
    } else if (arg !== undefined) {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { help, json, inputPath, outputPath };
}

export interface BuildTree10Result {
  readonly outputPath: string;
  readonly diskBytes: number;
  readonly uncompressedBytes: number;
  readonly sha256: string;
  readonly summary: Tree10ConversionSummary;
}

export function buildTree10Asset(inputPath: string, outputPath: string): BuildTree10Result {
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath);
  const rawText = fs.readFileSync(absIn, "utf8");
  const parsed: unknown = JSON.parse(rawText);
  const converted = convertGggTree10Data(parsed);
  const luaText = serializeTree10Lua(converted);
  const gzipped = gzipTree10Lua(luaText);

  const verified = gunzipSync(gzipped.gzBuffer).toString("utf8");
  if (verified !== luaText) {
    throw new Error("Round-trip gunzip verification failed for tree_1_0.lua.gz");
  }

  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const tmpPath = `${absOut}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(tmpPath, gzipped.gzBuffer, { flag: "wx" });
    fs.renameSync(tmpPath, absOut);
  } finally {
    if (fs.existsSync(tmpPath)) {
      fs.rmSync(tmpPath, { force: true });
    }
  }

  return {
    outputPath: absOut,
    diskBytes: gzipped.diskBytes,
    uncompressedBytes: gzipped.uncompressedBytes,
    sha256: gzipped.sha256,
    summary: converted.summary,
  };
}

export function runTree10Cli(argv: readonly string[]): number {
  let parsed: ParsedTree10CliArgs;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`tree10 argument error: ${msg}`);
    return 1;
  }

  if (parsed.help) {
    console.log(
      "Usage: build-tree-1-0 --input <ggg-1.0-data.json> --output <tree_1_0.lua.gz> [--json]",
    );
    return 0;
  }

  if (parsed.inputPath === undefined || parsed.outputPath === undefined) {
    console.error(
      "tree10 error: both --input <data.json> and --output <tree_1_0.lua.gz> are required.",
    );
    return 1;
  }

  try {
    const res = buildTree10Asset(parsed.inputPath, parsed.outputPath);
    if (parsed.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `TREE 1.0 BUILT: nodes=${res.summary.totalNodes} notables=${res.summary.notables} keystones=${res.summary.keystones} sockets=${res.summary.jewelSockets} classes=${res.summary.classes} asc=${res.summary.ascendancies} disk=${res.diskBytes}B raw=${res.uncompressedBytes}B sha256=${res.sha256.slice(0, 12)}`,
      );
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`tree10 build failed: ${msg}`);
    return 1;
  }
}

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  process.exitCode = runTree10Cli(process.argv.slice(2));
}
