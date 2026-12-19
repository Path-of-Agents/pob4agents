// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { matchingBraceEnd } from "@pob4agents/game-data";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import { parseUniquesLuaText, type UniqueItemRecord, unescapeLuaString } from "./lua_parsers.js";

const GENERATED_METADATA_PREFIXES: readonly string[] = [
  "Variant:",
  "Has Variants:",
  "Selected Variant:",
  "Selected Variants:",
  "Has Alt Variant",
  "Selected Alt Variant",
  "Allow Duplicate Variants:",
  "Limited to:",
  "Radius:",
  "Requires ",
  "LevelReq:",
  "Sockets:",
  "Unreleased:",
  "Upgrade:",
  "Implicits:",
];

function extractDoubleQuotedStrings(body: string): string[] {
  const out: string[] = [];
  let i = 0;
  const len = body.length;
  while (i < len) {
    const start = body.indexOf('"', i);
    if (start === -1) {
      break;
    }
    let j = start + 1;
    let escaped = false;
    while (j < len) {
      const ch = body.charCodeAt(j);
      if (escaped) {
        escaped = false;
      } else if (ch === 92) {
        escaped = true;
      } else if (ch === 34) {
        break;
      }
      j += 1;
    }
    if (j >= len) {
      break;
    }
    const text = unescapeLuaString(body.slice(start + 1, j)).trim();
    if (text.length > 0) {
      out.push(text);
    }
    i = j + 1;
  }
  return out;
}

/**
 * Extract all `UniqueHeart*` desecrated modifiers from PoB2 `Data/ModVeiled.lua`.
 * Each entry yields `{desecrated}<mod text>` sorted deterministically by mod key.
 */
export function extractModVeiledHeartMods(modVeiledSource: string): string[] {
  const mods: Array<{ readonly key: string; readonly text: string }> = [];
  const entryRe = /\[\s*"(UniqueHeart[^"]{1,120})"\s*\]\s*=\s*\{/g;
  let pos = 0;
  while (pos < modVeiledSource.length) {
    entryRe.lastIndex = pos;
    const match = entryRe.exec(modVeiledSource);
    if (match === null || match[1] === undefined) {
      break;
    }
    const key = match[1];
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = matchingBraceEnd(modVeiledSource, openIdx);
    if (closeIdx <= openIdx) {
      break;
    }
    const block = modVeiledSource.slice(openIdx + 1, closeIdx);
    const affixIdx = block.indexOf("affix");
    const commaIdx = affixIdx >= 0 ? block.indexOf(",", affixIdx) : -1;
    const tail = commaIdx >= 0 ? block.slice(commaIdx + 1) : block;
    const quoted = extractDoubleQuotedStrings(tail);
    const firstMod = quoted[0];
    if (firstMod !== undefined && firstMod.length > 0) {
      mods.push({ key, text: firstMod });
    }
    pos = closeIdx + 1;
  }
  mods.sort((a, b) => a.key.localeCompare(b.key));
  return mods.map((m) => `{desecrated}${m.text}`);
}

/**
 * Pure parser for PoB2 `Data/Uniques/Special/Generated.lua` paired with optional
 * `Data/ModVeiled.lua`. Expands `Heart of the Well` with all 73 `UniqueHeart*` desecrated
 * modifiers when `ModVeiled.lua` is provided.
 */
export function parseGeneratedUniquesLuaText(
  generatedSource: string,
  modVeiledSource?: string | undefined,
): UniqueItemRecord[] {
  const out: UniqueItemRecord[] = [];
  const targetVars = new Set<string>();
  const insertRe =
    /table\.insert\(\s*data\.uniques\.generated\s*,\s*table\.concat\(\s*([A-Za-z_]\w*)\b/g;
  for (const m of generatedSource.matchAll(insertRe)) {
    if (m[1] !== undefined) {
      targetVars.add(m[1]);
    }
  }

  const seenNames = new Set<string>();
  const headerRe = /local\s+([A-Za-z_]\w*)\s*=\s*\{/g;
  let match = headerRe.exec(generatedSource);
  while (match !== null) {
    const varName = match[1];
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = matchingBraceEnd(generatedSource, openIdx);
    if (closeIdx <= openIdx) {
      break;
    }
    headerRe.lastIndex = closeIdx + 1;
    if (varName === undefined || (targetVars.size > 0 && !targetVars.has(varName))) {
      match = headerRe.exec(generatedSource);
      continue;
    }
    const body = generatedSource.slice(openIdx + 1, closeIdx);
    const lines = extractDoubleQuotedStrings(body);
    const name = lines[0] ?? "";
    const baseType = lines[1] ?? "";
    if (
      name.length === 0 ||
      baseType.length === 0 ||
      seenNames.has(name.toLowerCase()) ||
      name.startsWith("Variant:") ||
      name.startsWith("Source:")
    ) {
      match = headerRe.exec(generatedSource);
      continue;
    }
    seenNames.add(name.toLowerCase());
    let league: string | undefined;
    let sourceRef: string | undefined;
    const mods: string[] = [];
    for (const ln of lines.slice(2)) {
      if (ln.startsWith("League:")) {
        league = ln.slice("League:".length).trim();
      } else if (ln.startsWith("Source:")) {
        sourceRef = ln.slice("Source:".length).trim();
      } else if (!GENERATED_METADATA_PREFIXES.some((prefix) => ln.startsWith(prefix))) {
        mods.push(ln);
      }
    }
    if (name.toLowerCase() === "heart of the well" && modVeiledSource !== undefined) {
      mods.push(...extractModVeiledHeartMods(modVeiledSource));
    }
    // Skip dynamic generated templates whose mods are populated only at runtime in PoB2 Lua
    // (e.g. Against the Darkness, From Nothing, Prism of Belief, Megalomaniac) so they never
    // shadow richer `poe2db_reference.json.gz` entries with empty `mods: []`.
    if (mods.length === 0) {
      match = headerRe.exec(generatedSource);
      continue;
    }
    const baseLow = baseType.toLowerCase();
    const itemClass =
      baseLow.includes("diamond") || baseLow.includes("jewel") ? "jewel" : "generated";
    out.push({
      name,
      baseType,
      itemClass,
      ...(league !== undefined && league.length > 0 ? { league } : {}),
      ...(sourceRef !== undefined && sourceRef.length > 0 ? { source: sourceRef } : {}),
      mods,
    });
    match = headerRe.exec(generatedSource);
  }
  return out;
}

/**
 * Load all PoB2 engine uniques from `Data/Uniques/*.lua` plus `Data/Uniques/Special/Generated.lua`
 * (paired with `Data/ModVeiled.lua` when present), deduplicating by lowercase unique name.
 */
export function loadEngineUniques(engineDir: string): UniqueItemRecord[] {
  const gameDir = resolveGameDir(engineDir);
  const uniquesDir = path.join(gameDir, "Data", "Uniques");
  if (!fs.existsSync(uniquesDir) || !fs.statSync(uniquesDir).isDirectory()) {
    return [];
  }
  const out: UniqueItemRecord[] = [];
  const files = fs
    .readdirSync(uniquesDir)
    .filter((f) => f.endsWith(".lua"))
    .sort();
  for (const f of files) {
    const itemClass = f.replace(/\.lua$/i, "");
    out.push(...parseUniquesLuaText(fs.readFileSync(path.join(uniquesDir, f), "utf8"), itemClass));
  }
  const generatedPath = path.join(uniquesDir, "Special", "Generated.lua");
  if (fs.existsSync(generatedPath) && fs.statSync(generatedPath).isFile()) {
    const modVeiledPath = path.join(gameDir, "Data", "ModVeiled.lua");
    const modVeiledSrc =
      fs.existsSync(modVeiledPath) && fs.statSync(modVeiledPath).isFile()
        ? fs.readFileSync(modVeiledPath, "utf8")
        : undefined;
    const seenNames = new Set(out.map((u) => u.name.toLowerCase()));
    for (const gen of parseGeneratedUniquesLuaText(
      fs.readFileSync(generatedPath, "utf8"),
      modVeiledSrc,
    )) {
      if (!seenNames.has(gen.name.toLowerCase())) {
        seenNames.add(gen.name.toLowerCase());
        out.push(gen);
      }
    }
  }
  return out;
}
