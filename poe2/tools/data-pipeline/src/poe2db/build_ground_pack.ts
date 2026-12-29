// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { echoText } from "@pob4agents/core";
import { z } from "zod";
import { resolveDefaultSsotDataDir } from "../assets/emit_ssot.js";
import { canonicalizeJson, deterministicGzip, writeGzipAtomic } from "../assets/gzip_io.js";
import { readGzJsonFile } from "../assets/ssot_staging.js";
import { loadPobToolsZhDir } from "../common/pobtools_zh.js";
import { WegameCnStatPatchDocSchema, WegameRunesGemsDocSchema } from "../common/schemas.js";
import {
  buildGroundReferencePack,
  type CuratedGroundFacts,
  CuratedGroundFactsSchema,
  type GroundReferencePack,
  summarizeGroundPack,
} from "./ground_pack_builder.js";
import { readGroundSkillFacts, readGroundUniqueFacts } from "./ground_pack_engine.js";
import { Poe2ReferenceBundleDocSchema } from "./l10n_overlay.js";

const MAX_COMPRESSED_BYTES = 2 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

export interface GroundPackBuildOptions {
  readonly dataDir: string;
  readonly engineDataDir: string;
  readonly engineRef: string;
  readonly zhDir?: string | undefined;
  readonly dictionaryRef?: string | undefined;
  readonly factsFile?: string | undefined;
  readonly output?: string | undefined;
  readonly dryRun?: boolean | undefined;
}

function readFacts(file: string | undefined): CuratedGroundFacts {
  if (file === undefined) return { schemaVersion: 1, entries: [] };
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) {
    throw new Error("Curated facts input must be a regular file <= 1 MiB.");
  }
  const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  return CuratedGroundFactsSchema.parse(raw);
}

function hashCanonicalEntry(entry: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalizeJson(entry)))
    .digest("hex");
}

function resolveRealPathAllowMissing(targetPath: string): string {
  const missingSegments: string[] = [];
  let current = path.resolve(targetPath);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return path.resolve(targetPath);
    }
    missingSegments.unshift(path.basename(current));
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...missingSegments);
}

function deltaFromExisting(output: string | undefined, pack: GroundReferencePack) {
  if (output === undefined || !fs.existsSync(output)) {
    return { added: pack.entries.length, updated: 0, removed: 0, unchanged: 0 };
  }
  const stat = fs.lstatSync(output);
  if (!stat.isFile() || stat.size > MAX_COMPRESSED_BYTES) throw new Error("Invalid existing pack.");
  const previousRaw: unknown = JSON.parse(
    gunzipSync(fs.readFileSync(output), { maxOutputLength: MAX_DECOMPRESSED_BYTES }).toString(
      "utf8",
    ),
  );
  const previous = z
    .object({
      schemaVersion: z.literal(1),
      entries: z.array(z.object({ slug: z.string().min(1) }).passthrough()).max(8000),
    })
    .passthrough()
    .parse(previousRaw);
  const before = new Map(previous.entries.map((e) => [e.slug, hashCanonicalEntry(e)]));
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const entry of pack.entries) {
    const old = before.get(entry.slug);
    if (old === undefined) added++;
    else if (old === hashCanonicalEntry(entry)) unchanged++;
    else updated++;
    before.delete(entry.slug);
  }
  return { added, updated, removed: before.size, unchanged };
}

export function buildLocalGroundPack(options: GroundPackBuildOptions) {
  const dataDir = path.resolve(options.dataDir);
  const output = options.output !== undefined ? path.resolve(options.output) : undefined;
  if (output !== undefined) {
    if (path.basename(output) !== "ground-reference-pack.json.gz") {
      throw new Error("Output must be named ground-reference-pack.json.gz.");
    }
    const realOutput = resolveRealPathAllowMissing(output);
    const realDataDir = fs.realpathSync(dataDir);
    const cmpOutput = process.platform === "win32" ? realOutput.toLowerCase() : realOutput;
    const cmpDataDir = process.platform === "win32" ? realDataDir.toLowerCase() : realDataDir;
    const insideData = path.relative(cmpDataDir, cmpOutput);
    if (insideData === "" || (!insideData.startsWith("..") && !path.isAbsolute(insideData))) {
      throw new Error("Do not write this optional pack into core assets/data.");
    }
  }
  if (!options.dryRun && output === undefined)
    throw new Error("--out is required unless --dry-run.");
  const catalog = WegameRunesGemsDocSchema.parse(
    readGzJsonFile(path.join(dataDir, "wegame_runes_gems.json.gz")),
  );
  const core = Poe2ReferenceBundleDocSchema.parse(
    readGzJsonFile(path.join(dataDir, "poe2db_reference.json.gz")),
  );
  const l10n = WegameCnStatPatchDocSchema.parse(
    readGzJsonFile(path.join(dataDir, "wegame_cn_stat_patch.json.gz")),
  );
  const zh = options.zhDir !== undefined ? loadPobToolsZhDir(options.zhDir) : undefined;
  const facts = readFacts(options.factsFile);
  const pack = buildGroundReferencePack({
    catalog,
    core,
    zhToUnique: l10n.zh_to_unique,
    twUniques: zh?.twUniques ?? {},
    skills: readGroundSkillFacts(options.engineDataDir),
    uniques: readGroundUniqueFacts(options.engineDataDir),
    engineRef: options.engineRef,
    dictionaryRef: options.dictionaryRef,
    facts,
  });
  const compressed = deterministicGzip(pack);
  if (
    compressed.gzBuffer.byteLength > MAX_COMPRESSED_BYTES ||
    compressed.uncompressedBytes > MAX_DECOMPRESSED_BYTES
  ) {
    throw new Error("Optional ground pack exceeds size budget.");
  }
  const delta = deltaFromExisting(output, pack);
  const audit = summarizeGroundPack(pack, core);
  if (!options.dryRun && output !== undefined) writeGzipAtomic(output, pack);
  return {
    ...audit,
    delta,
    patch: pack.patch,
    engineRef: pack.engineRef,
    diskBytes: compressed.gzBuffer.byteLength,
    rawBytes: compressed.uncompressedBytes,
    sha256: compressed.sha256,
    dryRun: options.dryRun === true,
  };
}

function main(argv: readonly string[]): void {
  const args = new Map<string, string>();
  let dryRun = false;
  const supported = new Set([
    "--data-dir",
    "--engine-data",
    "--engine-ref",
    "--zh-dir",
    "--zh-ref",
    "--facts",
    "--out",
  ]);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (key === "--help") {
      console.log(
        "build-ground-pack --engine-data <pinned Data directory> --engine-ref <40-char SHA> [--data-dir <core assets/data>] [--zh-dir <PobTools Data/poe2> --zh-ref <SHA>] [--facts <curated JSON>] [--out <runtime>/ground-reference-pack.json.gz] [--dry-run]",
      );
      return;
    }
    const val = argv[i + 1];
    if (
      key === undefined ||
      !supported.has(key) ||
      val === undefined ||
      val.startsWith("--") ||
      args.has(key)
    ) {
      throw new Error("Invalid or duplicate build-ground-pack argument.");
    }
    args.set(key, val);
    i++;
  }
  const engineDataDir = args.get("--engine-data");
  const engineRef = args.get("--engine-ref");
  if (!engineDataDir || !engineRef) throw new Error("--engine-data and --engine-ref are required.");
  const result = buildLocalGroundPack({
    dataDir: args.get("--data-dir") ?? resolveDefaultSsotDataDir(),
    engineDataDir,
    engineRef,
    zhDir: args.get("--zh-dir"),
    dictionaryRef: args.get("--zh-ref"),
    factsFile: args.get("--facts"),
    output: args.get("--out"),
    dryRun,
  });
  console.log(JSON.stringify(result, null, 2));
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? echoText(error.message) : "Ground pack build failed.");
    process.exitCode = 1;
  }
}
