// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  type ArchViolation,
  ISOMORPHIC_PACKAGE_DIRS,
  ISOMORPHIC_PACKAGE_NAMES,
  isRecord,
  KOFFI_OWNER_PKG_NAME,
  KOFFI_OWNER_REL_DIR,
  PACKAGE_DAG_ALLOWLIST,
  TOOL_DAG_ALLOWLIST,
  toPosixPath,
  type WorkspaceGroup,
  type WorkspacePackage,
} from "./types.js";

const WORKSPACE_GROUPS: readonly WorkspaceGroup[] = ["packages", "apps", "tools"] as const;
const DEP_SECTIONS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

const INTERNAL_SCOPE = "@pob4agents/";
const LAYER_PACKAGE_SET: ReadonlySet<string> = new Set(Object.keys(PACKAGE_DAG_ALLOWLIST));
const FORBIDDEN_CLIPBOARD_PACKAGE_RE =
  /(?:^|\/)(?:clipboard|clipboardy|copy-paste|node-clipboardy?|pbcopy|xclip|wl-clipboard)(?:$|\/)/i;

export function isClipboardPackageSpecifier(specifier: string): boolean {
  if (specifier.startsWith(".") || specifier.startsWith(INTERNAL_SCOPE)) {
    return false;
  }
  return FORBIDDEN_CLIPBOARD_PACKAGE_RE.test(specifier);
}

function extractDepNames(manifest: Record<string, unknown>, section: string): string[] {
  const block = manifest[section];
  if (!isRecord(block)) {
    return [];
  }
  return Object.keys(block).sort();
}

export function findLineForJsonKey(text: string, key: string): number {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`"${escaped}"\\s*:`);
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line !== undefined && pattern.test(line)) {
      return i + 1;
    }
  }
  return 1;
}

export function discoverWorkspaces(repoRoot: string): {
  workspaces: WorkspacePackage[];
  violations: ArchViolation[];
} {
  const workspaces: WorkspacePackage[] = [];
  const violations: ArchViolation[] = [];

  for (const group of WORKSPACE_GROUPS) {
    const groupDir = path.join(repoRoot, group);
    if (!fs.existsSync(groupDir)) {
      continue;
    }
    const entries = fs.readdirSync(groupDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const absDir = path.join(groupDir, entry.name);
      const manifestPath = path.join(absDir, "package.json");
      if (!fs.existsSync(manifestPath)) {
        continue;
      }
      const manifestRelPath = toPosixPath(path.relative(repoRoot, manifestPath));
      const relDir = `${group}/${entry.name}`;
      const manifestText = fs.readFileSync(manifestPath, "utf8");

      let parsed: unknown;
      try {
        parsed = JSON.parse(manifestText);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        violations.push({
          rule: "dag",
          file: manifestRelPath,
          line: 1,
          message: `Invalid JSON in workspace manifest: ${msg}`,
          fix: "Fix JSON syntax in package.json.",
        });
        continue;
      }

      if (!isRecord(parsed) || typeof parsed.name !== "string" || parsed.name.length === 0) {
        violations.push({
          rule: "dag",
          file: manifestRelPath,
          line: 1,
          message: "Workspace package.json must declare a non-empty string 'name'.",
          fix: "Add a valid '@pob4agents/<name>' package name.",
        });
        continue;
      }

      const depsBySection: Record<string, readonly string[]> = {};
      const depSpecs: Record<string, ReadonlyMap<string, string>> = {};
      for (const section of DEP_SECTIONS) {
        depsBySection[section] = extractDepNames(parsed, section);
        const specs = new Map<string, string>();
        const block = parsed[section];
        for (const [dep, spec] of isRecord(block) ? Object.entries(block) : []) {
          if (typeof spec === "string") specs.set(dep, spec);
        }
        depSpecs[section] = specs;
      }

      workspaces.push({
        name: parsed.name,
        group,
        dirName: entry.name,
        relDir,
        absDir,
        manifestPath,
        manifestRelPath,
        manifestText,
        depsBySection,
        depSpecs,
      });
    }
  }

  return { workspaces, violations };
}

export function isIsomorphicWorkspace(ws: WorkspacePackage): boolean {
  return ISOMORPHIC_PACKAGE_DIRS.has(ws.relDir) || ISOMORPHIC_PACKAGE_NAMES.has(ws.name);
}

export function isKoffiOwnerWorkspace(ws: WorkspacePackage): boolean {
  return ws.relDir === KOFFI_OWNER_REL_DIR || ws.name === KOFFI_OWNER_PKG_NAME;
}

/** The workspace package names, as read from each workspace's package.json. */
export interface WorkspaceNames {
  has(name: string): boolean;
}

/** The package a bare specifier names (`@scope/name` or `name`), without its subpath. */
function barePackageName(specifier: string): string | null {
  const parts = specifier.split("/");
  const [head, second] = parts;
  if (head === undefined || head.length === 0) {
    return null;
  }
  if (!head.startsWith("@")) {
    return head;
  }
  return second !== undefined && second.length > 0 ? `${head}/${second}` : null;
}

/**
 * The workspace package an import or dependency names, or null for anything else. Every
 * `@pob4agents/*` name counts, so one that names no workspace still meets the DAG check; any
 * other name counts when it is a workspace's own, scoped or not.
 */
export function extractInternalPackageName(
  specifier: string,
  workspaceNames: WorkspaceNames,
): string | null {
  if (specifier.startsWith(INTERNAL_SCOPE)) {
    const parts = specifier.split("/");
    if (parts.length < 2 || parts[0] === undefined || parts[1] === undefined) {
      return null;
    }
    return `${parts[0]}/${parts[1]}`;
  }
  const name = barePackageName(specifier);
  return name !== null && workspaceNames.has(name) ? name : null;
}

/**
 * The workspace a dependency spec of `ws` reaches under its own name: `workspace:<name>@<range>`
 * names it, and `link:`, `file:` or `workspace:` with a path names its directory or a path inside
 * it (its `dist/`, a packed `.tgz`). Null otherwise.
 */
function aliasedWorkspace(
  ws: WorkspacePackage,
  spec: string,
  workspaces: readonly WorkspacePackage[],
  workspaceNames: WorkspaceNames,
): string | null {
  let dir: string | undefined;
  if (spec.startsWith("link:") || spec.startsWith("file:")) {
    dir = spec.slice(spec.indexOf(":") + 1);
  } else if (spec.startsWith("workspace:")) {
    const rest = spec.slice("workspace:".length);
    if (!rest.startsWith(".") && !rest.startsWith("/")) {
      // A bare range (`workspace:*`) names the dependency itself, which the caller reads.
      const at = rest.indexOf("@", 1);
      return at > 0 ? extractInternalPackageName(rest.slice(0, at), workspaceNames) : null;
    }
    dir = rest;
  }
  if (dir === undefined) {
    return null;
  }
  const ownRoot = path.resolve(ws.absDir);
  const target = path.resolve(ownRoot, dir);
  const owner = workspaces.find((other) => {
    const root = path.resolve(other.absDir);
    if (target === root) {
      return true;
    }
    // A path inside the declaring workspace itself (a vendored `file:./vendor/x`) is not a
    // dependency on it.
    return root !== ownRoot && target.startsWith(`${root}${path.sep}`);
  });
  return owner?.name ?? null;
}

/**
 * The workspace packages an import or dependency of `ws` reaches: through an alias in its
 * package.json when it has one, else by the package name itself. A dependency read from one
 * `section` follows that section's spec; an import follows the spec of every section declaring
 * it, so an alias in one section is not hidden by a plain range in another.
 */
export function resolveInternalPackageNames(
  ws: WorkspacePackage,
  specifier: string,
  workspaces: readonly WorkspacePackage[],
  workspaceNames: WorkspaceNames,
  section?: string,
): string[] {
  const own = extractInternalPackageName(specifier, workspaceNames);
  const name = barePackageName(specifier);
  const specs: string[] = [];
  for (const s of section === undefined ? DEP_SECTIONS : [section]) {
    const spec = name !== null ? ws.depSpecs[s]?.get(name) : undefined;
    if (spec !== undefined) specs.push(spec);
  }
  if (specs.length === 0) {
    return own !== null ? [own] : [];
  }
  const reached = new Set<string>();
  for (const spec of specs) {
    const target = aliasedWorkspace(ws, spec, workspaces, workspaceNames) ?? own;
    if (target !== null) reached.add(target);
  }
  return [...reached];
}

const REGISTER_TOOL_FIX =
  "Add the tool to TOOL_DAG_ALLOWLIST in tools/arch-lint/src/types.ts with the workspace packages it may depend on.";

const REGISTER_PACKAGE_FIX =
  "Add the package to PACKAGE_DAG_ALLOWLIST in tools/arch-lint/src/types.ts with the packages it may depend on.";

/** Own keys only, so a workspace named after an Object.prototype member is not read as registered. */
function toolAllowlist(toolName: string): readonly string[] | undefined {
  return Object.hasOwn(TOOL_DAG_ALLOWLIST, toolName) ? TOOL_DAG_ALLOWLIST[toolName] : undefined;
}

/** Own keys only, as for tools. */
function packageAllowlist(packageName: string): readonly string[] | undefined {
  return Object.hasOwn(PACKAGE_DAG_ALLOWLIST, packageName)
    ? PACKAGE_DAG_ALLOWLIST[packageName]
    : undefined;
}

export function isInternalDependencyAllowed(
  ws: WorkspacePackage,
  targetPkg: string,
  allWorkspacesByName: ReadonlyMap<string, WorkspacePackage>,
  allowSelfImport = false,
): { allowed: boolean; reason: string; fix: string } {
  if (targetPkg === ws.name) {
    if (allowSelfImport) {
      return { allowed: true, reason: "", fix: "" };
    }
    return {
      allowed: false,
      reason: `Workspace '${ws.name}' must not depend on itself.`,
      fix: "Use relative imports within the same workspace package.",
    };
  }

  if (ws.group === "packages") {
    const allowedList = packageAllowlist(ws.name);
    if (allowedList === undefined) {
      return {
        allowed: false,
        reason: `Package '${ws.name}' is not in the L0-L2 blueprint allowlist.`,
        fix: "Register the package in the blueprint DAG or remove the internal dependency.",
      };
    }
    if (!allowedList.includes(targetPkg)) {
      const expected = allowedList.length > 0 ? allowedList.join(", ") : "(none)";
      return {
        allowed: false,
        reason: `Disallowed DAG edge '${ws.name}' -> '${targetPkg}'. Allowed: [${expected}].`,
        fix: `Remove dependency on '${targetPkg}' to preserve the L0-L2 DAG.`,
      };
    }
    return { allowed: true, reason: "", fix: "" };
  }

  if (ws.group === "apps") {
    const targetWs = allWorkspacesByName.get(targetPkg);
    if (targetWs !== undefined && targetWs.group === "tools") {
      return {
        allowed: false,
        reason: `App '${ws.name}' must not depend on tools workspace '${targetPkg}'.`,
        fix: "Move shared runtime logic into packages/* instead of importing tools/*.",
      };
    }
    if (!LAYER_PACKAGE_SET.has(targetPkg)) {
      return {
        allowed: false,
        reason: `App '${ws.name}' may only depend on packages/* (@pob4agents/*), not '${targetPkg}'.`,
        fix: "Depend only on approved @pob4agents/* library packages.",
      };
    }
    return { allowed: true, reason: "", fix: "" };
  }

  const toolAllowedList = toolAllowlist(ws.name);
  if (toolAllowedList === undefined) {
    return {
      allowed: false,
      reason: `Tool '${ws.name}' is not registered in TOOL_DAG_ALLOWLIST, so it may not depend on '${targetPkg}'.`,
      fix: REGISTER_TOOL_FIX,
    };
  }
  if (!toolAllowedList.includes(targetPkg)) {
    const expected = toolAllowedList.length > 0 ? toolAllowedList.join(", ") : "(none)";
    return {
      allowed: false,
      reason: `Disallowed tool dependency '${ws.name}' -> '${targetPkg}'. Allowed: [${expected}].`,
      fix: `Remove the dependency on '${targetPkg}'; a tool reaches only the workspace packages TOOL_DAG_ALLOWLIST gives it.`,
    };
  }
  return { allowed: true, reason: "", fix: "" };
}

/**
 * True when a file of a `packages/*` or `apps/*` workspace resolves a relative import to
 * somewhere under the workspace-root `tools/` directory, a tool workspace or loose scripts alike.
 */
export function isRelativeImportIntoTools(ws: WorkspacePackage, resolvedAbsPath: string): boolean {
  if (ws.group === "tools") {
    return false;
  }
  const toolsDir = toPosixPath(path.resolve(ws.absDir, "..", "..", "tools"));
  const target = toPosixPath(path.resolve(resolvedAbsPath));
  return target === toolsDir || target.startsWith(`${toolsDir}/`);
}

function detectWorkspaceCycles(workspaces: readonly WorkspacePackage[]): ArchViolation[] {
  const byName = new Map<string, WorkspacePackage>();
  const adjacency = new Map<string, string[]>();
  for (const ws of workspaces) {
    byName.set(ws.name, ws);
  }
  for (const ws of workspaces) {
    const edges = new Set<string>();
    for (const section of DEP_SECTIONS) {
      const deps = ws.depsBySection[section] ?? [];
      for (const dep of deps) {
        if (dep !== ws.name && byName.has(dep)) {
          edges.add(dep);
        }
      }
    }
    adjacency.set(ws.name, [...edges].sort());
  }

  const state = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  const reported = new Set<string>();
  const violations: ArchViolation[] = [];

  function dfs(node: string): void {
    state.set(node, 1);
    stack.push(node);
    const neighbors = adjacency.get(node) ?? [];
    for (const next of neighbors) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const startIdx = stack.indexOf(next);
        const cycle = [...stack.slice(startIdx), next];
        const key = [...cycle].sort().join("->");
        if (!reported.has(key)) {
          reported.add(key);
          const ownerWs = byName.get(node);
          if (ownerWs !== undefined) {
            violations.push({
              rule: "dag",
              file: ownerWs.manifestRelPath,
              line: findLineForJsonKey(ownerWs.manifestText, next),
              message: `Workspace dependency cycle detected: ${cycle.join(" -> ")}`,
              fix: "Break the circular workspace dependency.",
            });
          }
        }
      } else if (nextState === 0) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const ws of workspaces) {
    if ((state.get(ws.name) ?? 0) === 0) {
      dfs(ws.name);
    }
  }
  return violations;
}

export function checkWorkspaceManifests(workspaces: readonly WorkspacePackage[]): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const byName = new Map<string, WorkspacePackage>();
  for (const ws of workspaces) {
    byName.set(ws.name, ws);
  }

  for (const ws of workspaces) {
    // Reported on the manifest itself: a tool or package with no workspace dependency has no edge
    // to fail on.
    if (ws.group === "tools" && toolAllowlist(ws.name) === undefined) {
      violations.push({
        rule: "dag",
        file: ws.manifestRelPath,
        line: findLineForJsonKey(ws.manifestText, "name"),
        message: `Tool '${ws.name}' is not registered in TOOL_DAG_ALLOWLIST.`,
        fix: REGISTER_TOOL_FIX,
      });
    }
    if (ws.group === "packages" && packageAllowlist(ws.name) === undefined) {
      violations.push({
        rule: "dag",
        file: ws.manifestRelPath,
        line: findLineForJsonKey(ws.manifestText, "name"),
        message: `Package '${ws.name}' is not registered in PACKAGE_DAG_ALLOWLIST.`,
        fix: REGISTER_PACKAGE_FIX,
      });
    }

    for (const section of DEP_SECTIONS) {
      const deps = ws.depsBySection[section] ?? [];
      for (const dep of deps) {
        if (dep === "koffi" && !isKoffiOwnerWorkspace(ws)) {
          violations.push({
            rule: "koffi-owner",
            file: ws.manifestRelPath,
            line: findLineForJsonKey(ws.manifestText, dep),
            message: `Only '${KOFFI_OWNER_REL_DIR}' may depend on 'koffi' (found in ${section} of '${ws.name}').`,
            fix: "Remove 'koffi' from package.json and route native FFI calls through @pob4agents/lua-bridge.",
          });
        }

        if (dep === "koffi" && isIsomorphicWorkspace(ws)) {
          violations.push({
            rule: "isomorphic",
            file: ws.manifestRelPath,
            line: findLineForJsonKey(ws.manifestText, dep),
            message: `Isomorphic package '${ws.name}' must not depend on 'koffi'.`,
            fix: "Remove 'koffi' from package.json.",
          });
        }

        if (isClipboardPackageSpecifier(dep) && isIsomorphicWorkspace(ws)) {
          violations.push({
            rule: "isomorphic",
            file: ws.manifestRelPath,
            line: findLineForJsonKey(ws.manifestText, dep),
            message: `Isomorphic package '${ws.name}' must not depend on clipboard package '${dep}'.`,
            fix: "Keep OS clipboard access strictly inside apps/cli with zero native .node deps.",
          });
        }

        const internalPkgs = resolveInternalPackageNames(ws, dep, workspaces, byName, section);
        for (const internalPkg of internalPkgs) {
          const check = isInternalDependencyAllowed(ws, internalPkg, byName);
          if (!check.allowed) {
            violations.push({
              rule: "dag",
              file: ws.manifestRelPath,
              line: findLineForJsonKey(ws.manifestText, dep),
              message: `${check.reason} (declared in ${section})`,
              fix: check.fix,
            });
          }
        }
      }
    }
  }

  violations.push(...detectWorkspaceCycles(workspaces));
  return violations;
}
