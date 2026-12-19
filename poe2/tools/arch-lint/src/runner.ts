// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { checkCodeFileAst } from "./rules_ast.js";
import { FolderGraph } from "./rules_folders.js";
import {
  checkNoLocalPaths,
  checkNoRetiredOraclePaths,
  checkNoToolFixtureRefs,
  checkSkillMdBudget,
  isShippedCodePath,
  scanWorkspaceTrees,
  verifyAssetsSsot,
  verifySeaSkillBundling,
} from "./rules_fs.js";
import { checkAssetLuaEnvNamespace } from "./rules_lua.js";
import { checkWorkspaceManifests, discoverWorkspaces } from "./rules_manifest.js";
import { checkReleaseKeyCopies } from "./rules_release_keys.js";
import { checkTestPreload } from "./rules_test_preload.js";
import {
  type ArchLintReport,
  type ArchViolation,
  isTestFilePath,
  toPosixPath,
  type WorkspacePackage,
} from "./types.js";

function findOwnerWorkspace(
  relPosixPath: string,
  workspaces: readonly WorkspacePackage[],
): WorkspacePackage | null {
  for (const ws of workspaces) {
    if (relPosixPath === ws.relDir || relPosixPath.startsWith(`${ws.relDir}/`)) {
      return ws;
    }
  }
  return null;
}

function sortViolations(violations: ArchViolation[]): ArchViolation[] {
  return [...violations].sort((a, b) => {
    const fileCmp = a.file.localeCompare(b.file);
    if (fileCmp !== 0) {
      return fileCmp;
    }
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    const ruleCmp = a.rule.localeCompare(b.rule);
    if (ruleCmp !== 0) {
      return ruleCmp;
    }
    return a.message.localeCompare(b.message);
  });
}

export function runArchLint(rootDir: string): ArchLintReport {
  const resolvedRoot = path.resolve(rootDir);
  const violations: ArchViolation[] = [];

  const { workspaces, violations: manifestLoadViolations } = discoverWorkspaces(resolvedRoot);
  violations.push(...manifestLoadViolations);
  violations.push(...checkWorkspaceManifests(workspaces));
  violations.push(...checkTestPreload(resolvedRoot, workspaces));

  const byName = new Map<string, WorkspacePackage>();
  for (const ws of workspaces) {
    byName.set(ws.name, ws);
  }

  const { files, violations: treeViolations } = scanWorkspaceTrees(resolvedRoot);
  violations.push(...treeViolations);
  violations.push(...verifyAssetsSsot(resolvedRoot));
  violations.push(...verifySeaSkillBundling(resolvedRoot));
  violations.push(...checkSkillMdBudget(resolvedRoot));
  violations.push(...checkAssetLuaEnvNamespace(resolvedRoot));
  violations.push(...checkReleaseKeyCopies(resolvedRoot));

  const folderGraph = new FolderGraph();
  for (const file of files) {
    // Shipped code is read whatever its extension, so a shell build script is covered too.
    const isShippedCode = isShippedCodePath(file.relPosixPath);
    if (!file.isText && !file.isCode && !isShippedCode) {
      continue;
    }
    const rawBuffer = fs.readFileSync(file.absPath);
    const text = rawBuffer.toString("utf8");

    if (isShippedCode) {
      violations.push(...checkNoToolFixtureRefs(file.relPosixPath, text));
    }

    if (file.isText) {
      violations.push(...checkNoLocalPaths(file.relPosixPath, text));
      violations.push(...checkNoRetiredOraclePaths(file.relPosixPath, text));
    }

    if (file.isCode) {
      const ownerWs = findOwnerWorkspace(file.relPosixPath, workspaces);
      violations.push(
        ...checkCodeFileAst(
          file.absPath,
          file.relPosixPath,
          text,
          rawBuffer.byteLength,
          ownerWs,
          workspaces,
          byName,
          (imports) => {
            if (ownerWs !== null && !isTestFilePath(file.relPosixPath)) {
              folderGraph.addImports(ownerWs, file.relPosixPath, imports);
            }
          },
        ),
      );
    }
  }
  violations.push(...folderGraph.check());

  const sorted = sortViolations(violations);
  return {
    root: toPosixPath(resolvedRoot),
    ok: sorted.length === 0,
    filesScanned: files.length,
    workspacesScanned: workspaces.length,
    violations: sorted,
  };
}
