#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { isLuaTable, luaNumber, luaString, parseLuaReturnTable } from "../lua/lua_reader.js";
import { gzipTree10Lua, serializeTree10Lua } from "./serialize.js";
import {
  parseUpstreamClasses,
  parseUpstreamGroups,
  parseUpstreamNode,
  readNumList,
} from "./sync_upstream_parse.js";
import {
  diffTreeLuaTopology,
  formatTopologyDiffSummary,
  type TreeTopologyDiff,
} from "./topology_diff.js";
import type { ConvertedTree10, Tree10Node } from "./types.js";

/**
 * Slim an upstream PoB2 `TreeData/1_0/tree.lua` by stripping UI rendering fields
 * while retaining all calculation, routing, dual-ABI, and `.build` (`stringId`) metadata.
 */
export function slimUpstreamTree10Lua(upstreamLuaText: string): ConvertedTree10 {
  const e = parseLuaReturnTable(upstreamLuaText).entries;
  const classes = parseUpstreamClasses(e.classes);
  const groups = parseUpstreamGroups(e.groups);
  const jewelSlots = readNumList(e.jewelSlots);
  const nodes: Tree10Node[] = [];
  if (isLuaTable(e.nodes)) {
    for (const [k, val] of Object.entries(e.nodes.entries)) {
      if (/^\d+$/.test(k) && isLuaTable(val)) {
        nodes.push(parseUpstreamNode(Number.parseInt(k, 10), val));
      }
    }
  }
  nodes.sort((a, b) => a.skill - b.skill);
  return {
    tree: luaString(e.tree) ?? "Default",
    min_x: luaNumber(e.min_x) ?? -22597,
    max_x: luaNumber(e.max_x) ?? 21814,
    min_y: luaNumber(e.min_y) ?? -18720,
    max_y: luaNumber(e.max_y) ?? 20053,
    classes,
    groups,
    nodes,
    skillOverrides: [],
    jewelSlots,
    summary: {
      totalNodes: nodes.length,
      treeNodes: nodes.length,
      overrideNodes: 0,
      notables: nodes.filter((n) => n.isNotable).length,
      keystones: nodes.filter((n) => n.isKeystone).length,
      jewelSockets: nodes.filter((n) => n.isJewelSocket || n.containJewelSocket).length,
      jewelSlots: jewelSlots.length,
      groups: groups.length,
      classes: classes.length,
      playableClasses: classes.filter((c) => c.ascendancies.length > 0).length,
      ascendancies: classes.reduce((acc, c) => acc + c.ascendancies.length, 0),
      unlockConstraintNodes: nodes.filter((n) => n.unlockConstraint || n.variantRequirement).length,
      skippedPlaceholderNodes: 0,
    },
  };
}

export interface SyncUpstreamTreeResult {
  readonly outputPath: string;
  readonly diskBytes: number;
  readonly uncompressedBytes: number;
  readonly sha256: string;
  readonly diff: TreeTopologyDiff | null;
}

export function syncUpstreamTree10Asset(
  upstreamLuaPath: string,
  outputGzPath: string,
  baselineGzPath?: string,
): SyncUpstreamTreeResult {
  const upstreamText = fs.readFileSync(path.resolve(upstreamLuaPath), "utf8");
  const luaText = serializeTree10Lua(slimUpstreamTree10Lua(upstreamText));
  const gzipped = gzipTree10Lua(luaText);
  if (gunzipSync(gzipped.gzBuffer).toString("utf8") !== luaText) {
    throw new Error("Round-trip gunzip verification failed for synced tree_1_0.lua.gz");
  }
  const absOut = path.resolve(outputGzPath);
  const diff =
    baselineGzPath !== undefined && fs.existsSync(baselineGzPath)
      ? diffTreeLuaTopology(gunzipSync(fs.readFileSync(baselineGzPath)).toString("utf8"), luaText)
      : null;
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
  return { outputPath: absOut, ...gzipped, diff };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let inputPath: string | undefined;
  let outputPath: string | undefined;
  let baselinePath: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--input" || arg === "-i") inputPath = args[++i];
    else if (arg === "--output" || arg === "-o") outputPath = args[++i];
    else if (arg === "--baseline" || arg === "-b") baselinePath = args[++i];
    else if (arg !== "--") throw new Error(`Unknown argument: ${String(arg)}`);
  }
  if (!inputPath || !outputPath) {
    throw new Error(
      "Usage: sync_upstream_tree --input <tree.lua> --output <tree_1_0.lua.gz> [--baseline <old.lua.gz>]",
    );
  }
  const res = syncUpstreamTree10Asset(inputPath, outputPath, baselinePath);
  const suffix = res.diff ? ` | ${formatTopologyDiffSummary(res.diff)}` : "";
  console.log(
    `SYNCED tree_1_0.lua.gz: disk=${res.diskBytes}B raw=${res.uncompressedBytes}B sha256=${res.sha256.slice(0, 12)}${suffix}`,
  );
}
