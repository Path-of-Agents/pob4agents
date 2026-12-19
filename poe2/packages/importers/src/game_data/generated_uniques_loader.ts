// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import { parseGeneratedUniquesLuaText } from "./generated_uniques_parser.js";
import { parseUniquesLuaText, type UniqueItemRecord } from "./lua_parsers.js";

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
