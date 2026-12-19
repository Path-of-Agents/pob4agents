// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findLineForJsonKey } from "./rules_manifest.js";
import { type ArchViolation, isRecord, toPosixPath, type WorkspacePackage } from "./types.js";

/** The preload, at the workspace root, that gives each test process a temporary home. */
export const TEST_PRELOAD_FILE = "test-home.mjs";

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
// Shell expansion this reader does not evaluate.
const EXPANSION_RE = /[$`]/;
const words = (list: readonly string[]): ReadonlySet<string> => new Set(list.join(" ").split(" "));
// Every node option `node --help` (Node 26) shows with a required value, which `--opt value` may
// also pass as the next word. `--config-file` is not one: without `=` it reads node.config.json.
const VALUE_OPTIONS = words([
  "-C --conditions -e --eval -r --require --import --input-type --loader --experimental-loader",
  "--env-file --env-file-if-exists --title --run",
  "--test-concurrency --test-coverage-branches --test-coverage-exclude --test-coverage-functions",
  "--test-coverage-include --test-coverage-lines --test-global-setup --test-isolation",
  "--experimental-test-isolation --test-name-pattern --test-random-seed --test-reporter",
  "--test-reporter-destination --test-rerun-failures --test-shard --test-skip-pattern",
  "--test-timeout --experimental-test-tag-filter --watch-path --watch-kill-signal",
  "--allow-fs-read --allow-fs-write --bench-isolation --bench-name-pattern --bench-reporter",
  "--bench-reporter-destination --bench-samples --bench-warmup --build-sea --build-snapshot-config",
  "--cpu-prof-dir --cpu-prof-interval --cpu-prof-name --diagnostic-dir --disable-proto",
  "--disable-warning --dns-result-order --experimental-package-map --experimental-sea-config",
  "--heap-prof-dir --heap-prof-interval --heap-prof-name --heapsnapshot-near-heap-limit",
  "--heapsnapshot-signal --icu-data-dir --inspect-port --debug-port --inspect-publish-uid",
  "--localstorage-file --max-http-header-size --max-old-space-size-percentage",
  "--network-family-autoselection-attempt-timeout --openssl-config --process-timeout",
  "--redirect-warnings --report-dir --report-directory --report-filename --report-signal",
  "--secure-heap --secure-heap-min --snapshot-blob --tls-cipher-list --tls-keylog",
  "--trace-event-categories --trace-event-file-pattern --trace-require-module",
  "--unhandled-rejections --use-largepages --v8-pool-size --vfs-load",
]);
// Node options known to take no value (besides every `--no-*`). Before a script, an option in
// neither list may have taken the next word as its value, so that command is unreadable.
const FLAG_OPTIONS = words([
  "--test --test-only --test-force-exit --test-forbid-only --test-randomize",
  "--test-update-snapshots --test-coverage-include-all --experimental-test-coverage",
  "--experimental-test-module-mocks --enable-source-maps --expose-gc --frozen-intrinsics",
  "--abort-on-uncaught-exception --jitless --zero-fill-buffers --preserve-symlinks",
  "--preserve-symlinks-main --experimental-vm-modules --experimental-strip-types",
  "--experimental-default-config-file --watch --watch-preserve-output --inspect --inspect-brk",
  "--inspect-wait --pending-deprecation --throw-deprecation --trace-deprecation --trace-exit",
  "--trace-sigint --trace-uncaught --trace-warnings --trace-promises --permission --allow-addons",
  "--allow-child-process --allow-ffi --allow-inspector --allow-net --allow-wasi --allow-worker",
  "--cpu-prof --heap-prof --prof --use-bundled-ca --use-env-proxy --use-openssl-ca --use-system-ca",
]);

/** One script command: not `node --test`, `node --test` with its `--import`s, or unreadable. */
type NodeTestCommand =
  | { readonly kind: "other" }
  | { readonly kind: "test"; readonly imports: readonly string[] }
  | { readonly kind: "unreadable" };

function scriptsOf(ws: WorkspacePackage): [string, string][] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(ws.manifestText);
  } catch {
    return []; // discoverWorkspaces already reports the invalid manifest
  }
  if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
    return [];
  }
  const scripts: [string, string][] = [];
  for (const [name, command] of Object.entries(parsed.scripts)) {
    if (typeof command === "string") {
      scripts.push([name, command]);
    }
  }
  return scripts;
}

/** The index just past the `)` that closes the `(` at `open`, or -1 when it never closes. */
function substitutionEnd(script: string, open: number): number {
  let depth = 1;
  for (let i = open + 1; i < script.length; i += 1) {
    if (script[i] === "(") {
      depth += 1;
    } else if (script[i] === ")") {
      depth -= 1;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

/**
 * Splits a script into commands of words, shell-style: quotes group a word and are removed,
 * `$(...)` and backticks stay inside their word, and `&&`, `||`, `;`, `&`, `|`, `(` and `)` end a
 * command outside quotes. Null when a quote or a substitution never closes.
 */
function splitCommands(script: string): string[][] | null {
  const commands: string[][] = [];
  let current: string[] = [];
  let word: string | null = null;
  let i = 0;
  while (i < script.length) {
    const ch = script[i] ?? "";
    let end = i + 1;
    if (ch === '"' || ch === "'" || ch === "`") {
      end = script.indexOf(ch, i + 1) + 1;
      if (end === 0) {
        return null;
      }
      // A backtick substitution keeps its marks, so the word reads as an expansion.
      word = `${word ?? ""}${ch === "`" ? script.slice(i, end) : script.slice(i + 1, end - 1)}`;
    } else if (ch === "$" && script[i + 1] === "(") {
      end = substitutionEnd(script, i + 1);
      if (end < 0) {
        return null;
      }
      word = `${word ?? ""}${script.slice(i, end)}`;
    } else if (/\s/.test(ch) || "&|;()".includes(ch)) {
      if (word !== null) {
        current.push(word);
        word = null;
      }
      if (!/\s/.test(ch) && current.length > 0) {
        commands.push(current);
        current = [];
      }
    } else {
      word = `${word ?? ""}${ch}`;
    }
    i = end;
  }
  if (word !== null) {
    current.push(word);
  }
  if (current.length > 0) {
    commands.push(current);
  }
  return commands;
}

/** The words after leading `NAME=value` words and `cross-env`, `env`, `npx`, `pnpm exec|dlx`. */
function dropWrappers(command: readonly string[]): readonly string[] {
  let i = 0;
  for (;;) {
    const word = command[i] ?? "";
    if (ENV_ASSIGNMENT_RE.test(word) || ["cross-env", "env", "npx"].includes(word)) {
      i += 1;
    } else if (word === "pnpm" && ["exec", "dlx"].includes(command[i + 1] ?? "")) {
      i += 2;
    } else {
      return command.slice(i);
    }
  }
}

const programName = (word: string): string => (word.split(/[\\/]/).pop() ?? "").toLowerCase();
const isTsx = (word: string): boolean => ["tsx", "tsx.cmd"].includes(programName(word));

/** Node, or tsx, which starts node with the same options (and `--test`) plus its own loader. */
function isNodeProgram(word: string): boolean {
  return ["node", "node.exe"].includes(programName(word)) || isTsx(word);
}

/** Reads one command; a node command with `--test` that cannot be read is "unreadable". */
function readNodeTestCommand(command: readonly string[]): NodeTestCommand {
  if (!command.includes("--test")) {
    return { kind: "other" };
  }
  const [program = "", ...programArgs] = dropWrappers(command);
  if (EXPANSION_RE.test(program)) {
    return { kind: "unreadable" };
  }
  if (!isNodeProgram(program)) {
    // A wrapper this reader does not know (`c8`, `time`, `env -u X`) may still run node.
    const node = programArgs.findIndex(isNodeProgram);
    return node >= 0 && programArgs.slice(node + 1).includes("--test")
      ? { kind: "unreadable" }
      : { kind: "other" };
  }
  // `tsx watch` is a subcommand, not a script: node's options follow it.
  const args = isTsx(program) && programArgs[0] === "watch" ? programArgs.slice(1) : programArgs;
  const imports: string[] = [];
  let isTest = false;
  let mayHaveTakenValue = false;
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] ?? "";
    if (EXPANSION_RE.test(word)) {
      return { kind: "unreadable" };
    }
    if (!word.startsWith("-")) {
      // Node's options end here. After `--test` this is a test file; before it, the script, and
      // a later `--test` is the script's own argument, unless the word may be an option's value.
      if (isTest) {
        break;
      }
      return mayHaveTakenValue ? { kind: "unreadable" } : { kind: "other" };
    }
    const eq = word.indexOf("=");
    const flag = eq < 0 ? word : word.slice(0, eq);
    let value = eq < 0 ? undefined : word.slice(eq + 1);
    mayHaveTakenValue = false;
    // Node never takes a dash word as a separate value ("--import requires an argument"), so a
    // wrong list entry cannot swallow `--test`.
    if (value === undefined && VALUE_OPTIONS.has(flag) && !(args[i + 1] ?? "-").startsWith("-")) {
      i += 1;
      value = args[i] ?? "";
      if (EXPANSION_RE.test(value)) {
        return { kind: "unreadable" };
      }
    } else if (value === undefined) {
      mayHaveTakenValue = !FLAG_OPTIONS.has(flag) && !flag.startsWith("--no-");
    }
    if (flag === "--import" && value !== undefined) {
      imports.push(value);
    }
    isTest ||= flag === "--test";
  }
  return isTest ? { kind: "test", imports } : { kind: "unreadable" };
}

function resolveImport(spec: string, wsDir: string): string {
  if (spec.startsWith("file:")) {
    try {
      return toPosixPath(fileURLToPath(new URL(spec, pathToFileURL(`${wsDir}${path.sep}`))));
    } catch {
      return spec;
    }
  }
  return toPosixPath(path.resolve(wsDir, spec));
}

function readScript(script: string): NodeTestCommand[] {
  const commands = splitCommands(script);
  if (commands === null) {
    return script.includes("--test") ? [{ kind: "unreadable" }] : [];
  }
  return commands.map(readNodeTestCommand);
}

/**
 * Every `node --test` command in a workspace script preloads the workspace root's
 * `test-home.mjs`, so no test resolves a default path into the developer's real home.
 */
export function checkTestPreload(
  repoRoot: string,
  workspaces: readonly WorkspacePackage[],
): ArchViolation[] {
  const preload = toPosixPath(path.resolve(repoRoot, TEST_PRELOAD_FILE));
  const violations: ArchViolation[] = [];
  for (const ws of workspaces) {
    const expected = toPosixPath(path.relative(ws.absDir, path.join(repoRoot, TEST_PRELOAD_FILE)));
    const fix = `Run it as 'node --import ${expected} --test ...'; only leading NAME=value words and a bare cross-env, env, npx or pnpm exec may come before node.`;
    for (const [name, script] of scriptsOf(ws)) {
      for (const read of readScript(script)) {
        if (read.kind === "other") {
          continue;
        }
        if (
          read.kind === "test" &&
          read.imports.some((s) => resolveImport(s, ws.absDir) === preload)
        ) {
          continue;
        }
        violations.push({
          rule: "test-preload",
          file: ws.manifestRelPath,
          line: findLineForJsonKey(ws.manifestText, name),
          message:
            read.kind === "test"
              ? `Script '${name}' runs node --test without preloading ${TEST_PRELOAD_FILE}, so its tests can resolve home, cache and skill paths into the developer's real folders.`
              : `Script '${name}' runs node with --test in a form arch-lint cannot read (a variable, a substitution, an unterminated quote, an unknown option before a script, or an unknown wrapper before node), so it cannot tell whether the tests preload ${TEST_PRELOAD_FILE}.`,
          fix,
        });
      }
    }
  }
  return violations;
}
