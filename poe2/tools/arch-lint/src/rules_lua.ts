// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import type { ArchViolation } from "./types.js";

// `POB_*` is the PoE1 product's environment namespace. A PoE2 bridge script that reads one
// picks up whatever a PoE1 install left in the user's shell (its language, its engine root).
// Matching the string literal rather than the `os.getenv(...)` call also covers the env helper
// wrappers the scripts define, an aliased `getenv`, and the call forms without parentheses.
// Comments are scanned as well: telling code from comment needs a Lua lexer (long brackets nest
// by level, and code may follow a block comment's close), and a miss here is a silent pass.
const FOREIGN_ENV_NAME_RE = /(?:["']|\[=*\[)(POB_[A-Z0-9_]*)/g;

function listLuaFiles(dir: string, relDir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...listLuaFiles(path.join(dir, entry.name), rel));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".lua")) {
      found.push(rel);
    }
  }
  return found.sort();
}

/**
 * Bridge scripts under `assets/lua/` name only `POB2_*` environment variables.
 *
 * Setting a `POB_*` variable for the engine child process is a different matter and is not
 * checked here: the third-party engine bridge defines some of those names itself.
 */
export function checkAssetLuaEnvNamespace(repoRoot: string): ArchViolation[] {
  const luaDir = path.join(repoRoot, "assets", "lua");
  if (!fs.existsSync(luaDir)) {
    return [];
  }
  const violations: ArchViolation[] = [];
  for (const relFile of listLuaFiles(luaDir, "assets/lua")) {
    const lines = fs.readFileSync(path.join(repoRoot, relFile), "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line === undefined) {
        continue;
      }
      for (const match of line.matchAll(FOREIGN_ENV_NAME_RE)) {
        const envName = match[1] ?? "POB_*";
        violations.push({
          rule: "env-namespace",
          file: relFile,
          line: i + 1,
          message: `Bridge script names '${envName}', a variable in the PoE1 'POB_*' namespace.`,
          fix: "Read the 'POB2_*' variable the launcher sets instead (see packages/lua-bridge/src/engine_command.ts).",
        });
      }
    }
  }
  return violations;
}
