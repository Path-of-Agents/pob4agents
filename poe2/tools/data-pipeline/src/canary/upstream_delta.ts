#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { echoPath } from "@pob4agents/core";
import { z } from "zod";
import {
  diffTreeLuaTopology,
  formatTopologyDiffSummary,
  type TreeTopologyDiff,
} from "../tree10/topology_diff.js";
import { appendGithubOutputs, parseCanaryCliFlags, writeFileWithParent } from "./cli_io.js";
import {
  extractItemsTabSlotContract,
  extractMetaGemConfigKeys,
  type ItemsTabSlotContract,
} from "./lua_contract_scan.js";

export {
  extractItemsTabSlotContract,
  extractMetaGemConfigKeys,
  type ItemsTabSlotContract,
} from "./lua_contract_scan.js";

const EngineUpstreamPinSchema = z
  .object({
    mode: z.string().min(1),
    repo: z.string().min(1),
    ref: z.string().min(1),
    branch: z.string().min(1),
    note: z.string(),
  })
  .strict();

export type EngineUpstreamPin = z.infer<typeof EngineUpstreamPinSchema>;

export interface UpstreamEngineSnapshot {
  readonly ref: string;
  readonly dataFiles: ReadonlyMap<string, string>;
  readonly treeLuaText: string | null;
  readonly calcTriggersLuaText: string | null;
  readonly itemsTabLuaText: string | null;
}

export interface UpstreamDeltaReport {
  readonly schemaVersion: 1;
  readonly repo: string;
  readonly pinnedRef: string;
  readonly candidateRef: string;
  readonly candidateLabel?: string | undefined;
  readonly hasDelta: boolean;
  readonly severity: "none" | "info" | "breaking";
  readonly breakingReasons: readonly string[];
  readonly dataFiles: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
    readonly modified: readonly string[];
    readonly keyModified: readonly string[];
  };
  readonly treeTopology: TreeTopologyDiff | null;
  readonly treeSummary: string | null;
  readonly metaGemConfigs: {
    readonly baselineKeys: readonly string[];
    readonly candidateKeys: readonly string[];
    readonly addedKeys: readonly string[];
    readonly removedKeys: readonly string[];
  };
  readonly itemsTabSlots: {
    readonly baseline: ItemsTabSlotContract;
    readonly candidate: ItemsTabSlotContract;
    readonly addedBaseSlots: readonly string[];
    readonly removedBaseSlots: readonly string[];
    readonly addedRuneSlots: readonly string[];
    readonly removedRuneSlots: readonly string[];
    readonly charmSlotCountChanged: boolean;
    readonly coinSlotCountChanged: boolean;
    readonly maxWeaponSetsChanged: boolean;
  };
}

const KEY_DATA_FILES = new Set([
  "Data/QuestRewards.lua",
  "Data/Misc.lua",
  "Data/Gems.lua",
  "Data/Essence.lua",
  "Data/ModRunes.lua",
  "Data/ModItem.lua",
  "Data/Affinities.lua",
  "Data/ModBloodmarked.lua",
  "Data/RenamedBases_1_0.lua",
  "Data/CharmEmpowerments.lua",
]);

function isKeyDataFile(rel: string): boolean {
  return KEY_DATA_FILES.has(rel) || rel.startsWith("Data/Skills/") || rel.startsWith("Data/Bases/");
}

function diffLists(base: readonly string[], cand: readonly string[]) {
  const [bSet, cSet] = [new Set(base), new Set(cand)];
  return {
    added: cand.filter((x) => !bSet.has(x)).sort((a, b) => a.localeCompare(b)),
    removed: base.filter((x) => !cSet.has(x)).sort((a, b) => a.localeCompare(b)),
  };
}

function collectDataLuaHashes(sourceRoot: string): Map<string, string> {
  const dataDir = path.join(sourceRoot, "Data");
  const out = new Map<string, string>();
  if (!fs.existsSync(dataDir)) return out;
  const walk = (dir: string): void => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile() && entry.name.endsWith(".lua")) {
        const rel = path.relative(sourceRoot, abs).replaceAll("\\", "/");
        out.set(rel, crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex"));
      }
    }
  };
  walk(dataDir);
  return out;
}

function readOpt(p: string): string | null {
  return fs.existsSync(p) && fs.statSync(p).isFile() ? fs.readFileSync(p, "utf8") : null;
}

/** Load a PoB2 source snapshot from either a git checkout (`<dir>/src/`) or installed `PoE2/` dir. */
export function readUpstreamSnapshotDir(rootDir: string, ref: string): UpstreamEngineSnapshot {
  const absRoot = path.resolve(rootDir);
  if (!fs.existsSync(absRoot) || !fs.statSync(absRoot).isDirectory()) {
    throw new Error(`Engine snapshot directory not found: ${echoPath(rootDir)}`);
  }
  const srcDir = path.join(absRoot, "src");
  const sourceRoot = fs.existsSync(path.join(srcDir, "Data")) ? srcDir : absRoot;
  return {
    ref,
    dataFiles: collectDataLuaHashes(sourceRoot),
    treeLuaText: readOpt(path.join(sourceRoot, "TreeData", "1_0", "tree.lua")),
    calcTriggersLuaText: readOpt(path.join(sourceRoot, "Modules", "CalcTriggers.lua")),
    itemsTabLuaText: readOpt(path.join(sourceRoot, "Classes", "ItemsTab.lua")),
  };
}

export function loadEngineUpstreamPin(pinPath: string): EngineUpstreamPin {
  const parsed: unknown = JSON.parse(fs.readFileSync(path.resolve(pinPath), "utf8"));
  return EngineUpstreamPinSchema.parse(parsed);
}

/** Compute deterministic structural delta between pinned and candidate PoB2 engine snapshots. */
export function computeUpstreamDelta(
  baseline: UpstreamEngineSnapshot,
  candidate: UpstreamEngineSnapshot,
  repo = "PathOfBuildingCommunity/PathOfBuilding-PoE2",
  candidateLabel?: string,
): UpstreamDeltaReport {
  const [added, removed, modified]: [string[], string[], string[]] = [[], [], []];
  for (const [file, hash] of candidate.dataFiles) {
    const prev = baseline.dataFiles.get(file);
    if (prev === undefined) added.push(file);
    else if (prev !== hash) modified.push(file);
  }
  for (const file of baseline.dataFiles.keys()) {
    if (!candidate.dataFiles.has(file)) removed.push(file);
  }
  for (const list of [added, removed, modified]) list.sort((a, b) => a.localeCompare(b));

  const tree =
    baseline.treeLuaText !== null && candidate.treeLuaText !== null
      ? diffTreeLuaTopology(baseline.treeLuaText, candidate.treeLuaText)
      : null;
  const baseMeta = baseline.calcTriggersLuaText
    ? extractMetaGemConfigKeys(baseline.calcTriggersLuaText)
    : [];
  const candMeta = candidate.calcTriggersLuaText
    ? extractMetaGemConfigKeys(candidate.calcTriggersLuaText)
    : [];
  const metaDiff = diffLists(baseMeta, candMeta);

  const empty: ItemsTabSlotContract = {
    baseSlots: [],
    characterRuneSlots: [],
    charmSlotCount: 0,
    coinSlotCount: 0,
    maxWeaponSets: 2,
  };
  const bSlots = baseline.itemsTabLuaText
    ? extractItemsTabSlotContract(baseline.itemsTabLuaText)
    : empty;
  const cSlots = candidate.itemsTabLuaText
    ? extractItemsTabSlotContract(candidate.itemsTabLuaText)
    : empty;
  const baseSlotDiff = diffLists(bSlots.baseSlots, cSlots.baseSlots);
  const runeSlotDiff = diffLists(bSlots.characterRuneSlots, cSlots.characterRuneSlots);
  const charmChanged = bSlots.charmSlotCount !== cSlots.charmSlotCount;
  const coinChanged = bSlots.coinSlotCount !== cSlots.coinSlotCount;
  const wsChanged = bSlots.maxWeaponSets !== cSlots.maxWeaponSets;

  const breaking: string[] = [];
  if (removed.length > 0) breaking.push(`Removed Data/*.lua: ${removed.join(", ")}`);
  if (metaDiff.removed.length > 0)
    breaking.push(`Removed metaGemConfigs: ${metaDiff.removed.join(", ")}`);
  if (baseSlotDiff.removed.length > 0)
    breaking.push(`Removed baseSlots: ${baseSlotDiff.removed.join(", ")}`);
  if (runeSlotDiff.removed.length > 0)
    breaking.push(`Removed rune slots: ${runeSlotDiff.removed.join(", ")}`);
  if (tree !== null) {
    if (tree.removedNodes.length > 0)
      breaking.push(`Removed 1.0 tree nodes: ${tree.removedNodes.length}`);
    if (tree.removedEdges.length > 0)
      breaking.push(`Removed 1.0 tree edges: ${tree.removedEdges.length}`);
    if (tree.flagChanges.length > 0)
      breaking.push(`Tree node flag changes: ${tree.flagChanges.length}`);
  }

  const treeChanged =
    tree !== null &&
    tree.addedNodes.length +
      tree.removedNodes.length +
      tree.addedEdges.length +
      tree.removedEdges.length +
      tree.flagChanges.length >
      0;
  const hasDelta =
    baseline.ref !== candidate.ref ||
    added.length +
      removed.length +
      modified.length +
      metaDiff.added.length +
      metaDiff.removed.length +
      baseSlotDiff.added.length +
      baseSlotDiff.removed.length +
      runeSlotDiff.added.length +
      runeSlotDiff.removed.length >
      0 ||
    charmChanged ||
    coinChanged ||
    wsChanged ||
    treeChanged;

  const trimmedLabel = candidateLabel?.trim();
  return {
    schemaVersion: 1,
    repo,
    pinnedRef: baseline.ref,
    candidateRef: candidate.ref,
    ...(trimmedLabel !== undefined && trimmedLabel.length > 0
      ? { candidateLabel: trimmedLabel }
      : {}),
    hasDelta,
    severity: breaking.length > 0 ? "breaking" : hasDelta ? "info" : "none",
    breakingReasons: breaking,
    dataFiles: { added, removed, modified, keyModified: modified.filter(isKeyDataFile) },
    treeTopology: tree,
    treeSummary: tree !== null ? formatTopologyDiffSummary(tree) : null,
    metaGemConfigs: {
      baselineKeys: baseMeta,
      candidateKeys: candMeta,
      addedKeys: metaDiff.added,
      removedKeys: metaDiff.removed,
    },
    itemsTabSlots: {
      baseline: bSlots,
      candidate: cSlots,
      addedBaseSlots: baseSlotDiff.added,
      removedBaseSlots: baseSlotDiff.removed,
      addedRuneSlots: runeSlotDiff.added,
      removedRuneSlots: runeSlotDiff.removed,
      charmSlotCountChanged: charmChanged,
      coinSlotCountChanged: coinChanged,
      maxWeaponSetsChanged: wsChanged,
    },
  };
}

function mdSafe(text: string): string {
  return text
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replaceAll("<!--", "&lt;!--")
    .replaceAll("-->", "--&gt;");
}

function joinMdSafe(items: readonly string[], limit?: number): string {
  const slice = limit !== undefined ? items.slice(0, limit) : items;
  return slice.map(mdSafe).join(", ") || "none";
}

export function formatUpstreamDeltaMarkdown(report: UpstreamDeltaReport): string {
  const df = report.dataFiles;
  const s = report.itemsTabSlots;
  const candDisplay =
    report.candidateLabel !== undefined && report.candidateLabel !== report.candidateRef
      ? `\`${mdSafe(report.candidateLabel)}\` (\`${mdSafe(report.candidateRef)}\`)`
      : `\`${mdSafe(report.candidateRef)}\``;
  const lines = [
    "## PoB2 Upstream Delta",
    "",
    `- **Repo**: \`${mdSafe(report.repo)}\``,
    `- **Pinned**: \`${mdSafe(report.pinnedRef)}\` -> **Candidate**: ${candDisplay}`,
    `- **Delta**: \`${String(report.hasDelta)}\` | **Severity**: \`${report.severity}\``,
    ...(report.breakingReasons.length > 0
      ? ["", "### Breaking Signals", ...report.breakingReasons.map((r) => `- ${mdSafe(r)}`)]
      : []),
    "",
    "### `Data/*.lua` Changes",
    `- Added (${df.added.length}): ${joinMdSafe(df.added, 20)}`,
    `- Removed (${df.removed.length}): ${joinMdSafe(df.removed)}`,
    `- Modified (${df.modified.length}, key=${df.keyModified.length}): ${joinMdSafe(df.keyModified)}`,
    "",
    "### `TreeData/1_0/tree.lua` Topology",
    `- ${report.treeSummary !== null ? mdSafe(report.treeSummary) : "tree.lua not present in one or both snapshots"}`,
    ...(report.treeTopology?.flagChanges
      .slice(0, 15)
      .map(
        (fc) =>
          `  - Node ${fc.id} (${mdSafe(fc.name)}): \`${mdSafe(fc.field)}\` ${String(fc.before)} -> ${String(fc.after)}`,
      ) ?? []),
    "",
    "### `CalcTriggers.lua` `metaGemConfigs` & `ItemsTab.lua` Slots",
    `- metaGemConfigs: +${report.metaGemConfigs.addedKeys.length} (${joinMdSafe(report.metaGemConfigs.addedKeys)}) / -${report.metaGemConfigs.removedKeys.length} (${joinMdSafe(report.metaGemConfigs.removedKeys)})`,
    `- baseSlots: +${s.addedBaseSlots.length} (${joinMdSafe(s.addedBaseSlots)}) / -${s.removedBaseSlots.length} (${joinMdSafe(s.removedBaseSlots)})`,
    `- Charms: ${s.baseline.charmSlotCount}->${s.candidate.charmSlotCount} | Coins: ${s.baseline.coinSlotCount}->${s.candidate.coinSlotCount} | WeaponSets: ${s.baseline.maxWeaponSets}->${s.candidate.maxWeaponSets}`,
  ];
  return `${lines.join("\n")}\n`;
}

const VALUE_FLAGS = new Set([
  "--baseline-dir",
  "--candidate-dir",
  "--pin-file",
  "--pinned-ref",
  "--candidate-ref",
  "--candidate-label",
  "--json-out",
  "--md-out",
  "--github-output",
]);

export function runUpstreamDeltaCli(argv: readonly string[]): number {
  let parsed: ReturnType<typeof parseCanaryCliFlags>;
  try {
    parsed = parseCanaryCliFlags(argv, VALUE_FLAGS);
  } catch (err) {
    process.stderr.write(`InvalidArgs: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const { values, printJson } = parsed;
  const baselineDir = values.get("--baseline-dir");
  const candidateDir = values.get("--candidate-dir");
  if (baselineDir === undefined || candidateDir === undefined) {
    process.stderr.write("InvalidArgs: Both --baseline-dir and --candidate-dir are required.\n");
    return 2;
  }
  const pinFile = values.get("--pin-file");
  const pin = pinFile !== undefined ? loadEngineUpstreamPin(pinFile) : undefined;
  const report = computeUpstreamDelta(
    readUpstreamSnapshotDir(baselineDir, values.get("--pinned-ref") ?? pin?.ref ?? "pinned"),
    readUpstreamSnapshotDir(candidateDir, values.get("--candidate-ref") ?? "candidate"),
    pin?.repo ?? "PathOfBuildingCommunity/PathOfBuilding-PoE2",
    values.get("--candidate-label"),
  );
  const markdown = formatUpstreamDeltaMarkdown(report);
  const jsonText = `${JSON.stringify(report, null, 2)}\n`;
  writeFileWithParent(values.get("--json-out"), jsonText);
  writeFileWithParent(values.get("--md-out"), markdown);
  appendGithubOutputs(values.get("--github-output"), {
    has_delta: String(report.hasDelta),
    severity: report.severity,
    pinned_ref: report.pinnedRef,
    candidate_ref: report.candidateRef,
  });
  process.stdout.write(printJson ? jsonText : markdown);
  return 0;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  process.exitCode = runUpstreamDeltaCli(process.argv.slice(2));
}
