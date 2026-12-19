// SPDX-License-Identifier: GPL-3.0-only
import { builtinModules } from "node:module";
import path from "node:path";
import { type ParserPlugin, parse } from "@babel/parser";
import type { Comment, Node } from "@babel/types";
import { isNonReferenceIdentifier, type Visit, walk } from "./ast_walk.js";
import {
  isClipboardPackageSpecifier,
  isInternalDependencyAllowed,
  isIsomorphicWorkspace,
  isKoffiOwnerWorkspace,
  isRelativeImportIntoTools,
  resolveInternalPackageNames,
} from "./rules_manifest.js";
import {
  type ArchViolation,
  CODE_BUDGET_LIMITS,
  isTestFilePath,
  KOFFI_OWNER_REL_DIR,
  toPosixPath,
  type WorkspacePackage,
} from "./types.js";

const BARE_NODE_BUILTINS: ReadonlySet<string> = new Set([
  ...builtinModules.map((mod) => mod.replace(/^node:/, "").split("/")[0] ?? mod),
  "fs",
  "path",
  "child_process",
  "os",
  "crypto",
  "worker_threads",
  "net",
  "http",
  "https",
  "url",
  "module",
  "stream",
  "util",
  "zlib",
]);

/**
 * Node builtins allowed ONLY inside `test/**` of isomorphic packages for test runner &
 * offline fixture loading (NEVER allowed in `src/**`; `node:os`, `node:child_process`,
 * and `koffi` remain forbidden even in `test/**`).
 */
const ALLOWED_TEST_HARNESS_IMPORTS: ReadonlySet<string> = new Set([
  "node:test",
  "node:assert",
  "node:assert/strict",
  "assert",
  "assert/strict",
  "node:fs",
  "node:fs/promises",
  "node:path",
  "node:url",
  "node:zlib",
  "node:util",
]);

const FORBIDDEN_ISOMORPHIC_GLOBALS: ReadonlySet<string> = new Set([
  "process",
  "Buffer",
  "__dirname",
  "__filename",
]);

const FORBIDDEN_GLOBAL_THIS_PROPS: ReadonlySet<string> = new Set([
  "process",
  "Buffer",
  "navigator",
]);

const FORBIDDEN_TS_DIRECTIVE_RE = /@ts-(?:ignore|expect-error|nocheck)\b/;

export interface ExtractedImport {
  readonly specifier: string;
  readonly line: number;
}

function startLine(node: Node | Comment): number {
  return node.loc?.start.line ?? 1;
}

function sourceText(text: string, node: Node): string {
  return text.slice(node.start ?? 0, node.end ?? 0);
}

// `namespace A.B {}` then `export { A }`: Babel does not register `A`.
const SCOPE_ONLY_ERROR_CODES: ReadonlySet<string> = new Set(["ModuleExportUndefined"]);

// Syntax TypeScript accepts beyond the `typescript` plugin itself.
const SHARED_PARSER_PLUGINS: readonly ParserPlugin[] = [
  "decorators",
  "decoratorAutoAccessors",
  "deferredImportEvaluation",
  "sourcePhaseImports",
];

function parserPlugins(relPosixPath: string): ParserPlugin[] {
  if (/\.tsx$/i.test(relPosixPath)) {
    return ["typescript", "jsx", ...SHARED_PARSER_PLUGINS];
  }
  if (isTypeScriptFile(relPosixPath)) {
    return ["typescript", ...SHARED_PARSER_PLUGINS];
  }
  return ["jsx", ...SHARED_PARSER_PLUGINS];
}

function isTypeScriptFile(relPosixPath: string): boolean {
  return /\.(?:ts|mts|cts|tsx)$/i.test(relPosixPath);
}

function isBudgetCheckedFile(relPosixPath: string): boolean {
  return /\.(?:ts|mts|mjs)$/i.test(relPosixPath);
}

function countLines(content: string): number {
  if (content.length === 0) {
    return 0;
  }
  const normalized = content.replace(/\r?\n$/, "");
  return normalized.length === 0 ? 1 : normalized.split(/\r?\n/).length;
}

function isConstAssertion(typeAnnotation: Node): boolean {
  return (
    typeAnnotation.type === "TSTypeReference" &&
    typeAnnotation.typeName.type === "Identifier" &&
    typeAnnotation.typeName.name === "const"
  );
}

function isSuiteWrapperCallback({ parent, key }: Visit): boolean {
  if (parent?.type !== "CallExpression" || key !== "arguments") {
    return false;
  }
  const callee = parent.callee;
  if (callee.type === "Identifier") {
    return callee.name === "describe" || callee.name === "suite";
  }
  if (callee.type === "MemberExpression" && callee.object.type === "Identifier") {
    return callee.object.name === "describe" || callee.object.name === "suite";
  }
  return false;
}

function describeFunctionNode({ node, parent }: Visit, text: string): string {
  if (node.type === "FunctionDeclaration" && node.id) {
    return node.id.name;
  }
  if (
    node.type === "ObjectMethod" ||
    node.type === "ClassMethod" ||
    node.type === "ClassPrivateMethod"
  ) {
    if (node.kind === "constructor") {
      return "constructor";
    }
    return node.key.type === "Identifier" ? node.key.name : sourceText(text, node.key);
  }
  if (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier") {
    return parent.id.name;
  }
  if (parent?.type === "ObjectProperty" && parent.key.type === "Identifier") {
    return parent.key.name;
  }
  return "<anonymous>";
}

function stringArgument(node: Node | undefined): Node | null {
  return node !== undefined && node.type === "StringLiteral" ? node : null;
}

function collectImports(program: Node): ExtractedImport[] {
  const imports: ExtractedImport[] = [];
  const add = (literal: Node | null | undefined): void => {
    if (literal?.type === "StringLiteral") {
      imports.push({ specifier: literal.value, line: startLine(literal) });
    }
  };
  walk(program, ({ node }) => {
    if (
      node.type === "ImportDeclaration" ||
      node.type === "ExportNamedDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "ImportExpression"
    ) {
      add(node.source);
    } else if (node.type === "CallExpression") {
      const first = stringArgument(node.arguments[0]);
      const isRequire = node.callee.type === "Identifier" && node.callee.name === "require";
      if (first !== null && (isRequire || node.callee.type === "Import")) {
        add(first);
      }
    }
  });
  return imports;
}

function checkForbiddenComments(
  comments: readonly Comment[],
  relPosixPath: string,
): ArchViolation[] {
  const violations: ArchViolation[] = [];
  for (const comment of comments) {
    const match = FORBIDDEN_TS_DIRECTIVE_RE.exec(comment.value);
    if (match !== null) {
      const linesBefore = comment.value.slice(0, match.index).split("\n").length - 1;
      violations.push({
        rule: "type-safety",
        file: relPosixPath,
        line: startLine(comment) + linesBefore,
        message: `Forbidden TypeScript suppression comment '${match[0]}'.`,
        fix: "Fix the underlying type error instead of suppressing the compiler.",
      });
    }
  }
  return violations;
}

const FUNCTION_NODE_TYPES: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ObjectMethod",
  "ClassMethod",
  "ClassPrivateMethod",
]);

function isKoffiSpecifier(specifier: string): boolean {
  return specifier === "koffi" || specifier.startsWith("koffi/");
}

function isNodeBuiltinSpecifier(specifier: string): boolean {
  if (specifier.startsWith("node:")) {
    return true;
  }
  const rootSegment = specifier.split("/")[0] ?? specifier;
  return BARE_NODE_BUILTINS.has(rootSegment);
}

function findWorkspaceForFile(
  absPath: string,
  workspaces: readonly WorkspacePackage[],
): WorkspacePackage | null {
  const normalized = toPosixPath(path.resolve(absPath));
  for (const ws of workspaces) {
    const wsPrefix = `${toPosixPath(path.resolve(ws.absDir))}/`;
    if (normalized.startsWith(wsPrefix)) {
      return ws;
    }
  }
  return null;
}

function checkImportRules(
  absPath: string,
  relPosixPath: string,
  imports: readonly ExtractedImport[],
  ownerWs: WorkspacePackage | null,
  workspaces: readonly WorkspacePackage[],
  byName: ReadonlyMap<string, WorkspacePackage>,
): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const isTest = isTestFilePath(relPosixPath);

  for (const imp of imports) {
    const spec = imp.specifier;

    // Rule 3: koffi-owner
    if (isKoffiSpecifier(spec) && (ownerWs === null || !isKoffiOwnerWorkspace(ownerWs))) {
      violations.push({
        rule: "koffi-owner",
        file: relPosixPath,
        line: imp.line,
        message: `Forbidden 'koffi' import '${spec}' outside '${KOFFI_OWNER_REL_DIR}'.`,
        fix: "Use @pob4agents/lua-bridge for all native FFI access.",
      });
    }

    // Rule 2: isomorphic
    if (ownerWs !== null && isIsomorphicWorkspace(ownerWs)) {
      if (isKoffiSpecifier(spec)) {
        violations.push({
          rule: "isomorphic",
          file: relPosixPath,
          line: imp.line,
          message: `Isomorphic package '${ownerWs.name}' must not import '${spec}'.`,
          fix: "Keep L0/L1 pure isomorphic packages free of native FFI modules.",
        });
      } else if (isClipboardPackageSpecifier(spec)) {
        violations.push({
          rule: "isomorphic",
          file: relPosixPath,
          line: imp.line,
          message: `Isomorphic package '${ownerWs.name}' must not import clipboard module '${spec}'.`,
          fix: "Keep OS clipboard access strictly inside apps/cli.",
        });
      } else if (isNodeBuiltinSpecifier(spec)) {
        const allowedInTest = isTest && ALLOWED_TEST_HARNESS_IMPORTS.has(spec);
        if (!allowedInTest) {
          violations.push({
            rule: "isomorphic",
            file: relPosixPath,
            line: imp.line,
            message: `Isomorphic package '${ownerWs.name}' must not import Node builtin '${spec}'.`,
            fix: "Remove Node-specific imports or inject platform capabilities via @pob4agents/core interfaces.",
          });
        }
      }
    }

    // Rule 1: dag (workspace package imports + cross-workspace relative escapes)
    if (ownerWs !== null) {
      const internalPkgs = resolveInternalPackageNames(ownerWs, spec, workspaces, byName);
      if (internalPkgs.length > 0) {
        for (const internalPkg of internalPkgs) {
          const check = isInternalDependencyAllowed(ownerWs, internalPkg, byName, isTest);
          if (!check.allowed) {
            violations.push({
              rule: "dag",
              file: relPosixPath,
              line: imp.line,
              message: `${check.reason} (imported as '${spec}')`,
              fix: check.fix,
            });
          }
        }
      } else if (spec.startsWith(".")) {
        const resolved = path.resolve(path.dirname(absPath), spec);
        const targetWs = findWorkspaceForFile(resolved, workspaces);
        if (targetWs !== null && targetWs.relDir !== ownerWs.relDir) {
          violations.push({
            rule: "dag",
            file: relPosixPath,
            line: imp.line,
            message: `Relative import '${spec}' crosses workspace boundary into '${targetWs.name}'.`,
            fix: "Import via the workspace package name if permitted by the L0-L2 DAG.",
          });
        } else if (isRelativeImportIntoTools(ownerWs, resolved)) {
          violations.push({
            rule: "dag",
            file: relPosixPath,
            line: imp.line,
            message: `Relative import '${spec}' reaches into 'tools/'; nothing under packages/ or apps/ may depend on a tool.`,
            fix: "Move the shared logic into packages/* and import it by package name.",
          });
        }
      }
    }
  }

  return violations;
}

/** `process` or `globalThis.process`. */
function isProcessObject(node: Node): boolean {
  if (node.type === "Identifier") {
    return node.name === "process";
  }
  return (
    (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") &&
    !node.computed &&
    node.object.type === "Identifier" &&
    node.object.name === "globalThis" &&
    node.property.type === "Identifier" &&
    node.property.name === "process"
  );
}

/** `process.env`, `process["env"]`, `globalThis.process.env`, or `const { env } = process`. */
function isProcessEnv(node: Node): boolean {
  if (node.type === "VariableDeclarator") {
    return (
      node.init !== null &&
      node.init !== undefined &&
      isProcessObject(node.init) &&
      node.id.type === "ObjectPattern" &&
      node.id.properties.some(
        (prop) =>
          prop.type === "ObjectProperty" &&
          ((prop.key.type === "Identifier" && prop.key.name === "env") ||
            (prop.key.type === "StringLiteral" && prop.key.value === "env")),
      )
    );
  }
  if (node.type !== "MemberExpression" && node.type !== "OptionalMemberExpression") {
    return false;
  }
  const isEnvKey = node.computed
    ? node.property.type === "StringLiteral" && node.property.value === "env"
    : node.property.type === "Identifier" && node.property.name === "env";
  return isEnvKey && isProcessObject(node.object);
}

/** `process.env` as the fallback of an injectable env: a parameter default or `x ?? process.env`. */
function isEnvDefault({ parent, key }: Visit): boolean {
  if (parent === null || key !== "right") {
    return false;
  }
  return (
    parent.type === "AssignmentPattern" ||
    (parent.type === "LogicalExpression" && parent.operator === "??")
  );
}

export function checkCodeFileAst(
  absPath: string,
  relPosixPath: string,
  text: string,
  byteLength: number,
  ownerWs: WorkspacePackage | null,
  workspaces: readonly WorkspacePackage[],
  byName: ReadonlyMap<string, WorkspacePackage>,
  onImports?: (imports: readonly ExtractedImport[]) => void,
): ArchViolation[] {
  const violations: ArchViolation[] = [];
  const isTs = isTypeScriptFile(relPosixPath);
  const isTest = isTestFilePath(relPosixPath);
  const enforceIsomorphicGlobals = ownerWs !== null && isIsomorphicWorkspace(ownerWs) && !isTest;
  const enforceEnvInjection = ownerWs !== null && ownerWs.group === "packages" && !isTest;

  // Rule 5: file-level code budget
  if (isBudgetCheckedFile(relPosixPath)) {
    const lineCount = countLines(text);
    const maxLines = isTest ? CODE_BUDGET_LIMITS.testMaxLines : CODE_BUDGET_LIMITS.sourceMaxLines;
    const maxBytes = isTest ? CODE_BUDGET_LIMITS.testMaxBytes : CODE_BUDGET_LIMITS.sourceMaxBytes;
    const kindLabel = isTest ? "test" : "source";
    if (lineCount > maxLines) {
      violations.push({
        rule: "code-budget",
        file: relPosixPath,
        line: lineCount,
        message: `${kindLabel} file has ${lineCount} lines (max ${maxLines}).`,
        fix: "Split cohesive responsibilities into smaller modules.",
      });
    }
    if (byteLength > maxBytes) {
      violations.push({
        rule: "code-budget",
        file: relPosixPath,
        line: 1,
        message: `${kindLabel} file size is ${byteLength} bytes (max ${maxBytes}).`,
        fix: "Split the file to stay within the byte budget.",
      });
    }
  }

  let program: Node;
  let comments: readonly Comment[];
  try {
    const file = parse(text, {
      sourceType: /\.c[jt]s$/i.test(relPosixPath) ? "unambiguous" : "module",
      plugins: parserPlugins(relPosixPath),
      errorRecovery: true,
    });
    // Recovered errors still mean a partial AST that could hide violations;
    // scope-only checks Babel gets wrong for merged namespaces are left to tsc.
    const firstError = file.errors?.find(
      (e) => !SCOPE_ONLY_ERROR_CODES.has(String(Reflect.get(e, "reasonCode"))),
    );
    if (firstError !== undefined) {
      throw firstError;
    }
    program = file.program;
    comments = file.comments ?? [];
  } catch (err) {
    violations.push({
      rule: "type-safety",
      file: relPosixPath,
      line: 1,
      message: `Cannot parse file: ${err instanceof Error ? err.message : String(err)}`,
      fix: "Fix the syntax error so the architecture gate can check this file.",
    });
    return violations;
  }

  // Rule 1, 2, 3: imports
  const imports = collectImports(program);
  onImports?.(imports);
  violations.push(...checkImportRules(absPath, relPosixPath, imports, ownerWs, workspaces, byName));

  // Rule 4: comment suppressions
  if (isTs) {
    violations.push(...checkForbiddenComments(comments, relPosixPath));
  }

  // Rule 2 (isomorphic globals in src/), Rule 4 (type-safety AST) & Rule 5 (function length budget)
  walk(program, (visit) => {
    const { node } = visit;
    if (enforceIsomorphicGlobals && ownerWs !== null) {
      if (
        node.type === "Identifier" &&
        FORBIDDEN_ISOMORPHIC_GLOBALS.has(node.name) &&
        !isNonReferenceIdentifier(visit)
      ) {
        violations.push({
          rule: "isomorphic",
          file: relPosixPath,
          line: startLine(node),
          message: `Isomorphic package '${ownerWs.name}' src/ must not reference Node/OS global '${node.name}'.`,
          fix: "Keep packages/{schema,core,game-data,craft,solvers}/src free of process/Buffer/__dirname/__filename globals.",
        });
      } else if (
        (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") &&
        !node.computed &&
        node.object.type === "Identifier" &&
        node.property.type === "Identifier"
      ) {
        const objName = node.object.name;
        const propName = node.property.name;
        if (objName === "navigator" && propName === "clipboard") {
          violations.push({
            rule: "isomorphic",
            file: relPosixPath,
            line: startLine(node),
            message: `Isomorphic package '${ownerWs.name}' src/ must not access 'navigator.clipboard'.`,
            fix: "Keep clipboard access strictly inside apps/cli.",
          });
        } else if (objName === "globalThis" && FORBIDDEN_GLOBAL_THIS_PROPS.has(propName)) {
          violations.push({
            rule: "isomorphic",
            file: relPosixPath,
            line: startLine(node),
            message: `Isomorphic package '${ownerWs.name}' src/ must not access 'globalThis.${propName}'.`,
            fix: "Inject platform capabilities via @pob4agents/core interfaces instead of reading host globals.",
          });
        }
      }
    }

    if (enforceEnvInjection && isProcessEnv(node) && !isEnvDefault(visit)) {
      violations.push({
        rule: "env-injection",
        file: relPosixPath,
        line: startLine(node),
        message: "Library code reads 'process.env' directly.",
        fix: "Take an 'env' parameter or option and use 'process.env' only as its default ('env = process.env' or 'options.env ?? process.env').",
      });
    }

    if (isTs) {
      if (node.type === "TSAnyKeyword") {
        violations.push({
          rule: "type-safety",
          file: relPosixPath,
          line: startLine(node),
          message: "Explicit 'any' type is forbidden.",
          fix: "Use 'unknown' with type guards or explicit domain interfaces.",
        });
      } else if (node.type === "TSAsExpression" && !isConstAssertion(node.typeAnnotation)) {
        violations.push({
          rule: "type-safety",
          file: relPosixPath,
          line: startLine(node),
          message: `Unsafe type assertion 'as ${sourceText(text, node.typeAnnotation)}' is forbidden (only 'as const' is allowed).`,
          fix: "Narrow values with type guards, Zod schemas, or 'satisfies'.",
        });
      } else if (node.type === "TSTypeAssertion") {
        violations.push({
          rule: "type-safety",
          file: relPosixPath,
          line: startLine(node),
          message: `Angle-bracket type assertion '<${sourceText(text, node.typeAnnotation)}>' is forbidden.`,
          fix: "Narrow values with type guards or Zod schemas.",
        });
      }
    }

    if (isBudgetCheckedFile(relPosixPath) && FUNCTION_NODE_TYPES.has(node.type)) {
      if (!(isTest && isSuiteWrapperCallback(visit))) {
        const fnStart = startLine(node);
        const fnLines = (node.loc?.end.line ?? fnStart) - fnStart + 1;
        if (fnLines > CODE_BUDGET_LIMITS.functionMaxLines) {
          violations.push({
            rule: "code-budget",
            file: relPosixPath,
            line: fnStart,
            message: `Function '${describeFunctionNode(visit, text)}' spans ${fnLines} lines (max ${CODE_BUDGET_LIMITS.functionMaxLines}).`,
            fix: "Extract helper functions so each function stays <= 200 lines.",
          });
        }
      }
    }
  });

  return violations;
}
