// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { classifyImportInput } from "@pob4agents/importers/pure";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
// dist/test -> packages/importers/src
const PKG_SRC_DIR = path.resolve(THIS_DIR, "..", "..", "src");

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listTsFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("@pob4agents/importers", () => {
  it("classifies pobb.in, poe.ninja, XML, and share codes via /pure export", () => {
    const pobb = classifyImportInput("https://pobb.in/AbC123_-xyz/");
    assert.deepEqual(pobb, {
      kind: "pobb_in",
      normalized: "https://pobb.in/AbC123_-xyz",
      id: "AbC123_-xyz",
    });

    const xml = classifyImportInput("<PathOfBuilding2></PathOfBuilding2>");
    assert.equal(xml.kind, "xml");

    const code = classifyImportInput("eNqVVktv2zAM_isC_extra_base64_payload_123456");
    assert.equal(code.kind, "pob_code");
  });

  it("enforces zero node:* imports and zero Node globals across ./pure transitive graph", () => {
    const visited = new Set<string>();
    const violations: string[] = [];
    const importRe = /(?:import|export)[\s\S]*?from\s+["']([^"']+)["']/g;
    // Workspace packages that arch-lint keeps free of Node (`ISOMORPHIC_PACKAGE_DIRS`).
    const purePackages = new Set(["schema", "core", "game-data", "craft", "solvers"]);

    const walk = (filePath: string): void => {
      const norm = path.resolve(filePath);
      if (visited.has(norm)) {
        return;
      }
      visited.add(norm);
      const source = fs.readFileSync(norm, "utf8");
      const where = path.relative(PKG_SRC_DIR, norm);
      if (/from\s+["']node:/.test(source)) {
        violations.push(`node:* import in ${where}`);
      }
      if (/\bprocess\b|\bBuffer\b|\b__dirname\b|\b__filename\b/.test(source)) {
        violations.push(`Node global in ${where}`);
      }
      for (const [, spec] of source.matchAll(importRe)) {
        if (spec === undefined) continue;
        const pkg = /^@pob4agents\/([^/]+)/.exec(spec)?.[1];
        if (pkg !== undefined) {
          if (!purePackages.has(pkg)) violations.push(`@pob4agents/${pkg} import in ${where}`);
        } else if (spec.startsWith(".")) {
          const target = path.resolve(path.dirname(norm), spec.replace(/\.js$/, ".ts"));
          if (fs.existsSync(target)) walk(target);
        }
      }
    };

    walk(path.join(PKG_SRC_DIR, "pure.ts"));
    assert.ok(visited.size >= 15, `Expected >=15 pure files, got ${visited.size}`);
    assert.deepEqual(violations, []);
  });

  it("enforces single-file auth_guard.ts secret boundary and bans legacy POE2_CN_POESESSID", () => {
    const files = listTsFiles(PKG_SRC_DIR);
    const forbiddenOutsideGuard: string[] = [];
    const legacyHits: string[] = [];

    for (const file of files) {
      const rel = path.relative(PKG_SRC_DIR, file).replace(/\\/g, "/");
      const text = fs.readFileSync(file, "utf8");
      if (/POE2_CN_POESESSID/.test(text)) {
        legacyHits.push(rel);
      }
      if (rel !== "trade/live/auth_guard.ts") {
        for (const pat of [
          /POB2_POESESSID/,
          /POB2_POE_COOKIE/,
          /POB2_CN_POESESSID/,
          /secrets\.json/,
        ]) {
          if (pat.test(text)) {
            forbiddenOutsideGuard.push(`${rel} matches ${pat.source}`);
          }
        }
      }
    }

    assert.deepEqual(legacyHits, []);
    assert.deepEqual(forbiddenOutsideGuard, []);
  });
});
