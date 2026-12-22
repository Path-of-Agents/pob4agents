// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { verifyAssetsManifest } from "./rules_assets_manifest.js";
import {
  type ArchViolation,
  isRecord,
  isTestFilePath,
  SKIP_DIR_NAMES,
  toPosixPath,
} from "./types.js";

const SCAN_ROOTS = ["packages", "apps", "tools"] as const;

const BINARY_OR_BUNDLE_SUFFIXES: readonly string[] = [
  ".json.gz",
  ".sqlite",
  ".db",
  ".ggpk",
  ".dat",
  ".datc64",
] as const;

const KNOWN_POE2_STATIC_DATA_BASENAMES: ReadonlySet<string> = new Set([
  "modsview_weights.json",
  "modsview_weights.json.gz",
  "poe2_craft_l10n.json",
  "poe2_craft_l10n.json.gz",
  "poe2_en_bases.json",
  "poe2_en_bases.json.gz",
  "rune_instill_catalog.json",
  "rune_instill_catalog.json.gz",
  "wegame_runes_gems.json",
  "wegame_runes_gems.json.gz",
  "wegame_cn_stat_patch.json",
  "wegame_cn_stat_patch.json.gz",
  "mechanics_facts.json",
  "mechanics_cookbook.json",
  "mechanics_cookbook.json.gz",
  "poe2db_reference.json",
  "poe2db_reference.json.gz",
  "han_fold.json",
  "weights_overrides.json",
  "craft_jackpot_whitelist.json",
  "affix_families.json",
]);

const TEXT_SCAN_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".js",
  ".json",
  ".md",
  ".yml",
  ".yaml",
  ".txt",
]);

const CODE_SCAN_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".js",
]);

// Matches hardcoded Windows drive-letter paths and POSIX user home paths.
const LOCAL_PATH_RE =
  /(?<![A-Za-z0-9_\]])(?:[A-Za-z]:[/\\][A-Za-z0-9_.\u4e00-\u9fff]|(?<![A-Za-z0-9_.-])\/(?:Users|home)\/[A-Za-z0-9_.-]+\/)/;

// Split literal so layout/retired-path scanners never self-match on this rule definition.
const RETIRED_ORACLE_DIR = ["ora", "cle"].join("");
const RETIRED_ORACLE_PATH_RE = new RegExp(
  `(?:poe2[/\\\\]${RETIRED_ORACLE_DIR}(?![A-Za-z0-9_-])|(?<![A-Za-z0-9_.-])${RETIRED_ORACLE_DIR}[/\\\\]src[/\\\\]pob2_cli)`,
  "i",
);

// The tools that keep fixture trees, matched by name alone. A pattern for the whole path
// (`tools/<tool>/fixtures`) is easy to miss by accident: a comment between `path.join` arguments,
// a join in two steps, a concatenation, a constant for one segment or a template literal all get
// past it, and every one of them still has to spell the tool's name. The name must stand alone:
// `\b` would also match it as a part of a longer hyphenated name, so the edges exclude `-` too.
const FIXTURE_TOOL_NAME_RE = /(?<![\w-])(data-pipeline|golden-parity)(?![\w-])/g;
const SHIPPED_CODE_PATH_RE = /^(?:packages\/[^/]+\/src|apps\/[^/]+\/(?:src|scripts))\//;
const SEA_ASSETS_MANIFEST_REL = "apps/cli/sea-assets.json";

const PHASE2_SKILL_SEA_OPT_IN_RE = /["'`]skill\/|["']assets["']\s*:|\bassets\s*:\s*\{/;

export { checkSkillMdBudget, SKILL_MD_BUDGET_LIMITS } from "./rules_skill.js";

export interface DiscoveredFile {
  readonly absPath: string;
  readonly relPosixPath: string;
  readonly isCode: boolean;
  readonly isText: boolean;
}

function isAllowedToolFixture(relPosixPath: string): boolean {
  return (
    relPosixPath.startsWith("tools/data-pipeline/fixtures/") ||
    relPosixPath.startsWith("tools/golden-parity/fixtures/")
  );
}

function isDuplicateStaticDataBundle(relPosixPath: string): string | null {
  const lower = relPosixPath.toLowerCase();
  const baseName = path.posix.basename(lower);

  for (const suffix of BINARY_OR_BUNDLE_SUFFIXES) {
    if (baseName.endsWith(suffix)) {
      return `Duplicate or embedded PoE2 static data bundle '${baseName}' is forbidden in TS workspaces.`;
    }
  }

  if (!isAllowedToolFixture(relPosixPath) && KNOWN_POE2_STATIC_DATA_BASENAMES.has(baseName)) {
    return `Duplicate PoE2 static data file '${baseName}' must stay in the assets/data/ SSOT directory.`;
  }

  if (!isAllowedToolFixture(relPosixPath)) {
    if (
      baseName === "skill.md" ||
      lower.includes("/skill/references/") ||
      lower.includes("/skills/pob2/")
    ) {
      return `Duplicate skill asset '${relPosixPath}' is forbidden; workspace-root 'skill/' is the sole SSOT.`;
    }
    const parts = lower.split("/");
    const rootGroup = parts[0];
    if (
      (rootGroup === "packages" || rootGroup === "apps") &&
      parts.includes("data") &&
      baseName.endsWith(".json")
    ) {
      return `Runtime data JSON '${relPosixPath}' under '${rootGroup}/**/data/' duplicates PoE2 static data SSOT.`;
    }
  }

  return null;
}

function collectSkillFiles(
  repoRoot: string,
  skillsPob2Dir: string,
  violations: ArchViolation[],
): string[] {
  const discovered: string[] = [];

  function walk(dir: string): void {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (SKIP_DIR_NAMES.has(entry.name)) {
        continue;
      }
      const absPath = path.join(dir, entry.name);
      const relPosix = toPosixPath(path.relative(repoRoot, absPath));
      const stat = fs.lstatSync(absPath);
      if (stat.isSymbolicLink()) {
        violations.push({
          rule: "asset-ssot",
          file: relPosix,
          line: 1,
          message: "Symlinks are forbidden inside workspace-root 'skill/**'.",
          fix: "Replace the symlink with a real file in 'skill/'.",
        });
        continue;
      }
      if (stat.isDirectory()) {
        walk(absPath);
      } else if (stat.isFile()) {
        discovered.push(relPosix);
      }
    }
  }

  walk(skillsPob2Dir);
  return discovered;
}

/**
 * Verify workspace-root `skill/**` SSOT and Phase 2 SEA bundling (`#TG-TS5`).
 * Zero false positives during Phase 1 (before `build-sea.mjs` or `sea-assets.json` opts into
 * bundling `skill/**`).
 */
export function verifySeaSkillBundling(repoRoot: string): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const skillsDir = path.join(repoRoot, "skill");
  const skillsExist = fs.existsSync(skillsDir);
  let skillFiles: string[] = [];

  if (skillsExist) {
    const rootStat = fs.lstatSync(skillsDir);
    if (rootStat.isSymbolicLink()) {
      violations.push({
        rule: "asset-ssot",
        file: "skill",
        line: 1,
        message: "Workspace-root 'skill' must not be a symlink.",
        fix: "Store 'skill' as a real directory at the workspace root.",
      });
    } else if (rootStat.isDirectory()) {
      skillFiles = collectSkillFiles(repoRoot, skillsDir, violations);
    }
  }

  const buildSeaPath = path.join(repoRoot, "apps", "cli", "scripts", "build-sea.mjs");
  const seaAssetsManifestPath = path.join(repoRoot, "apps", "cli", "sea-assets.json");
  const hasBuildSea = fs.existsSync(buildSeaPath);
  const hasManifest = fs.existsSync(seaAssetsManifestPath);

  const buildSeaText = hasBuildSea ? fs.readFileSync(buildSeaPath, "utf8") : "";
  const phase2Active = hasManifest || PHASE2_SKILL_SEA_OPT_IN_RE.test(buildSeaText);
  if (!phase2Active) {
    return violations;
  }

  if (!skillsExist || !skillFiles.includes("skill/SKILL.md")) {
    violations.push({
      rule: "asset-ssot",
      file: hasBuildSea ? "apps/cli/scripts/build-sea.mjs" : "skill/SKILL.md",
      line: 1,
      message:
        "Phase 2 SEA skill bundling is enabled, but workspace-root 'skill/SKILL.md' is missing.",
      fix: "Restore 'skill/SKILL.md' at the workspace root before bundling SEA assets.",
    });
  }

  if (hasManifest) {
    const manifestRel = "apps/cli/sea-assets.json";
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(seaAssetsManifestPath, "utf8"));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      violations.push({
        rule: "asset-ssot",
        file: manifestRel,
        line: 1,
        message: `Invalid JSON in '${manifestRel}': ${msg}`,
        fix: "Fix JSON syntax in apps/cli/sea-assets.json.",
      });
      return violations;
    }

    const declaredRaw =
      isRecord(parsed) && Array.isArray(parsed.skills)
        ? parsed.skills.filter((item): item is string => typeof item === "string")
        : [];
    const declaredSet = new Set(declaredRaw.map((p) => toPosixPath(p)));
    const actualSet = new Set(skillFiles);

    for (const declared of declaredSet) {
      if (!declared.startsWith("skill/")) {
        violations.push({
          rule: "asset-ssot",
          file: manifestRel,
          line: 1,
          message: `SEA skill entry '${declared}' must reference workspace-root 'skill/**' SSOT.`,
          fix: "Point SEA skill assets strictly to workspace-root 'skill/**'.",
        });
      } else if (!actualSet.has(declared)) {
        violations.push({
          rule: "asset-ssot",
          file: manifestRel,
          line: 1,
          message: `SEA skill manifest references missing SSOT file '${declared}'.`,
          fix: "Remove the stale entry or restore the missing file under 'skill/'.",
        });
      }
    }

    for (const actual of actualSet) {
      if (!declaredSet.has(actual)) {
        violations.push({
          rule: "asset-ssot",
          file: manifestRel,
          line: 1,
          message: `Repo-root SSOT skill file '${actual}' is omitted from '${manifestRel}'.`,
          fix: "Include every file in 'skill/**' in the Phase 2 SEA asset manifest.",
        });
      }
    }

    if (isRecord(parsed) && isRecord(parsed.ssot)) {
      const luaVal = typeof parsed.ssot.lua === "string" ? toPosixPath(parsed.ssot.lua) : undefined;
      const dataVal =
        typeof parsed.ssot.data === "string" ? toPosixPath(parsed.ssot.data) : undefined;
      if (luaVal !== undefined && luaVal !== "assets/lua") {
        violations.push({
          rule: "asset-ssot",
          file: manifestRel,
          line: 1,
          message: `SEA ssot.lua must point to 'assets/lua' (found '${luaVal}').`,
          fix: "Set ssot.lua to 'assets/lua' in apps/cli/sea-assets.json.",
        });
      }
      if (dataVal !== undefined && dataVal !== "assets/data") {
        violations.push({
          rule: "asset-ssot",
          file: manifestRel,
          line: 1,
          message: `SEA ssot.data must point to 'assets/data' (found '${dataVal}').`,
          fix: "Set ssot.data to 'assets/data' in apps/cli/sea-assets.json.",
        });
      }
    }
  }

  return violations;
}

export function verifyAssetsSsot(repoRoot: string): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const retiredDir = path.join(repoRoot, RETIRED_ORACLE_DIR);
  if (fs.existsSync(retiredDir)) {
    violations.push({
      rule: "asset-ssot",
      file: RETIRED_ORACLE_DIR,
      line: 1,
      message: `Retired directory '${RETIRED_ORACLE_DIR}/' must not exist after Phase 2 cutover.`,
      fix: "Keep PoE2 SSOT assets under 'assets/{lua,data}/' and remove the retired directory.",
    });
  }

  const assetsDir = path.join(repoRoot, "assets");
  if (!fs.existsSync(assetsDir)) {
    return violations;
  }
  const rootStat = fs.lstatSync(assetsDir);
  if (rootStat.isSymbolicLink()) {
    violations.push({
      rule: "asset-ssot",
      file: "assets",
      line: 1,
      message: "Workspace-root 'assets' must not be a symlink.",
      fix: "Store 'assets/{lua,data}' as real directories.",
    });
    return violations;
  }
  if (!rootStat.isDirectory()) {
    return violations;
  }

  const requiredAssets = [
    "assets/lua/headless_runner.lua",
    "assets/data/mechanics_facts.json",
    "assets/data/modsview_weights.json.gz",
  ];
  for (const rel of requiredAssets) {
    const abs = path.join(repoRoot, ...rel.split("/"));
    if (!fs.existsSync(abs)) {
      violations.push({
        rule: "asset-ssot",
        file: rel,
        line: 1,
        message: `Missing required PoE2 SSOT asset '${rel}'.`,
        fix: "Restore the SSOT asset under 'assets/{lua,data}/'.",
      });
    }
  }

  function walkAssets(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = toPosixPath(path.relative(repoRoot, abs));
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) {
        violations.push({
          rule: "asset-ssot",
          file: rel,
          line: 1,
          message: "Symlinks are forbidden inside 'assets/**'.",
          fix: "Replace the symlink with a real file under 'assets/'.",
        });
      } else if (st.isDirectory()) {
        walkAssets(abs);
      }
    }
  }
  walkAssets(assetsDir);
  violations.push(...verifyAssetsManifest(assetsDir));
  return violations;
}

export function checkNoRetiredOraclePaths(relPosixPath: string, text: string): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    const match = RETIRED_ORACLE_PATH_RE.exec(line);
    if (match !== null) {
      violations.push({
        rule: "asset-ssot",
        file: relPosixPath,
        line: i + 1,
        message: `Retired Python path reference '${match[0]}' is forbidden in poe2/.`,
        fix: "Use 'assets/{lua,data}' or @pob4agents/lua-bridge locatePoe2Assets() instead.",
      });
    }
  }
  return violations;
}

/**
 * Files the shipped binary is built from: package and app sources, app build scripts and the SEA
 * asset list. Tests are not shipped and may read fixtures freely.
 */
export function isShippedCodePath(relPosixPath: string): boolean {
  if (isTestFilePath(relPosixPath)) {
    return false;
  }
  return relPosixPath === SEA_ASSETS_MANIFEST_REL || SHIPPED_CODE_PATH_RE.test(relPosixPath);
}

/**
 * Runtime data ships from `assets/{lua,data}/` only. A fixture tree under `tools/` exists for
 * tests, is not in the SEA, and must never become a second place the binary reads data from.
 * Shipped code has no other reason to name those tools, so any mention of one fails, in code or
 * in a comment: that leaves no spelling of the path for the rule to miss.
 */
export function checkNoToolFixtureRefs(relPosixPath: string, text: string): ArchViolation[] {
  if (!isShippedCodePath(relPosixPath)) {
    return [];
  }
  const violations: ArchViolation[] = [];
  for (const match of text.matchAll(FIXTURE_TOOL_NAME_RE)) {
    violations.push({
      rule: "asset-ssot",
      file: relPosixPath,
      line: text.slice(0, match.index).split("\n").length,
      message: `Shipped code must not name the tool '${match[1] ?? "*"}': its fixtures are not runtime data.`,
      fix: "Ship the data in 'assets/{lua,data}/' and find it through @pob4agents/lua-bridge locatePoe2Assets(); fixtures are for tests. In a comment, describe the tool without its directory name.",
    });
  }
  return violations;
}

export function scanWorkspaceTrees(repoRoot: string): {
  files: DiscoveredFile[];
  violations: ArchViolation[];
} {
  const files: DiscoveredFile[] = [];
  const violations: ArchViolation[] = [];

  function walkDir(dirPath: string): void {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (SKIP_DIR_NAMES.has(entry.name)) {
        continue;
      }
      const absPath = path.join(dirPath, entry.name);
      const relPosixPath = toPosixPath(path.relative(repoRoot, absPath));
      const stat = fs.lstatSync(absPath);

      if (stat.isSymbolicLink()) {
        violations.push({
          rule: "asset-ssot",
          file: relPosixPath,
          line: 1,
          message: "Symlinks are forbidden inside packages/, apps/, and tools/.",
          fix: "Remove the symlink and resolve shared PoE2 assets dynamically via @pob4agents/lua-bridge.",
        });
        continue;
      }

      if (stat.isDirectory()) {
        walkDir(absPath);
        continue;
      }

      if (!stat.isFile()) {
        continue;
      }

      const lowerName = entry.name.toLowerCase();
      if (lowerName.endsWith(".lua")) {
        violations.push({
          rule: "asset-ssot",
          file: relPosixPath,
          line: 1,
          message: "Duplicate '.lua' files are forbidden inside packages/, apps/, and tools/.",
          fix: "Keep Lua bridge scripts in assets/lua/.",
        });
      }

      const bundleReason = isDuplicateStaticDataBundle(relPosixPath);
      if (bundleReason !== null) {
        violations.push({
          rule: "asset-ssot",
          file: relPosixPath,
          line: 1,
          message: bundleReason,
          fix: "Resolve PoE2 static data from assets/data/ (or workspace-root skill/ for skills).",
        });
      }

      const ext = path.extname(lowerName);
      files.push({
        absPath,
        relPosixPath,
        isCode: CODE_SCAN_EXTENSIONS.has(ext),
        isText: TEXT_SCAN_EXTENSIONS.has(ext),
      });
    }
  }

  for (const rootName of SCAN_ROOTS) {
    const absRoot = path.join(repoRoot, rootName);
    if (!fs.existsSync(absRoot)) {
      continue;
    }
    const stat = fs.lstatSync(absRoot);
    if (stat.isSymbolicLink()) {
      violations.push({
        rule: "asset-ssot",
        file: rootName,
        line: 1,
        message: `Top-level workspace directory '${rootName}' must not be a symlink.`,
        fix: "Replace the symlink with a real directory.",
      });
      continue;
    }
    if (stat.isDirectory()) {
      walkDir(absRoot);
    }
  }

  return { files, violations };
}

export function checkNoLocalPaths(relPosixPath: string, text: string): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    const match = LOCAL_PATH_RE.exec(line);
    if (match !== null) {
      violations.push({
        rule: "no-local-paths",
        file: relPosixPath,
        line: i + 1,
        message: `Hardcoded local machine path detected: '${match[0]}...'`,
        fix: "Use repo-relative paths, environment variables, or os.tmpdir().",
      });
    }
  }

  return violations;
}
