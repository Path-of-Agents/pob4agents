// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, isRecord } from "@pob4agents/core";
import { parseIntFlag } from "../../args.js";

export const UNEQUIP_USE_SLOT_SENTINEL = "__USE_SLOT__";
export const REMOVE_USE_TREE_NODE_SENTINEL = "__USE_TREE_NODE__";

export function preprocessTreeRemoveArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === undefined) continue;
    if (tok === "--remove") {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("-")) {
        out.push("--remove", REMOVE_USE_TREE_NODE_SENTINEL);
        continue;
      }
    }
    out.push(tok);
  }
  return out;
}

export function parseRemoveNodeIds(raw: string): number[] {
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--remove' requires a positive integer node ID (or comma-separated IDs), or pair '--remove' with '--tree-node <id>'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const ids: number[] = [];
  for (const part of parts) {
    const id = parseIntFlag(part, "--remove", { min: 1 });
    if (id !== undefined) ids.push(id);
  }
  return ids;
}

export function parseBoolOption(raw: string | undefined, flagName: string): boolean | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const low = raw.trim().toLowerCase();
  if (low === "true" || low === "1" || low === "yes") {
    return true;
  }
  if (low === "false" || low === "0" || low === "no") {
    return false;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Option '${flagName}' expects true|false (got '${echoArg(raw)}').`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

export function preprocessUnequipArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === undefined) continue;
    if (tok === "--unequip") {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("-")) {
        out.push("--unequip", UNEQUIP_USE_SLOT_SENTINEL);
        continue;
      }
    }
    out.push(tok);
  }
  return out;
}

export function formatWhatIfMarkdown(res: Readonly<Record<string, unknown>>): string {
  const mode = typeof res.mode === "string" ? res.mode : "cow";
  const applied = res.applied === true;
  const target = typeof res.target === "string" ? res.target : "main";
  const lines = [`### PoE2 CoW What-If (${mode} | slot=\`${target}\` | applied=${applied})`];
  if (typeof res.label === "string" && res.label.length > 0) {
    lines.push(`> ${res.label}`);
  }
  if (Array.isArray(res.results)) {
    for (let i = 0; i < res.results.length; i += 1) {
      const entry = res.results[i];
      if (isRecord(entry) && typeof entry.label === "string" && entry.label.length > 0) {
        lines.push(`- Variant #${i + 1}: ${entry.label}`);
      }
    }
  }

  const delta = isRecord(res.delta) ? res.delta : {};
  for (const [metric, entry] of Object.entries(delta)) {
    if (!isRecord(entry)) continue;
    const before = typeof entry.before === "number" ? entry.before : 0;
    const after = typeof entry.after === "number" ? entry.after : 0;
    const d = typeof entry.delta === "number" ? entry.delta : 0;
    const pct =
      typeof entry.deltaPct === "number" ? ` (${d >= 0 ? "+" : ""}${entry.deltaPct}%)` : "";
    lines.push(`- ${metric}: ${before} -> ${after} (${d >= 0 ? "+" : ""}${d}${pct})`);
  }
  if (typeof res.restoreFallback === "string" && res.restoreFallback.length > 0) {
    lines.push(`- [restoreFallback] ${res.restoreFallback}`);
  }
  const topSeen = new Set<string>();
  const warnings = Array.isArray(res.warnings) ? res.warnings : [];
  for (const w of warnings) {
    if (typeof w === "string" && w.length > 0 && !topSeen.has(w)) {
      topSeen.add(w);
      lines.push(`- [warning] ${w}`);
    }
  }
  if (Array.isArray(res.results)) {
    const variantWarnings = new Map<string, number[]>();
    for (let i = 0; i < res.results.length; i += 1) {
      const entry = res.results[i];
      if (!isRecord(entry) || !Array.isArray(entry.warnings)) continue;
      for (const w of entry.warnings) {
        if (typeof w !== "string" || w.length === 0 || topSeen.has(w)) continue;
        const list = variantWarnings.get(w);
        if (list === undefined) {
          variantWarnings.set(w, [i + 1]);
        } else if (!list.includes(i + 1)) {
          list.push(i + 1);
        }
      }
    }
    for (const [w, indices] of variantWarnings) {
      if (indices.length === res.results.length && res.results.length > 1) {
        lines.push(`- [warning] ${w}`);
      } else {
        const tag = indices.map((n) => `#${n}`).join(",");
        lines.push(`- [warning] Variant ${tag}: ${w}`);
      }
    }
  }
  return lines.join("\n");
}
