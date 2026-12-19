# `@pob4agents/arch-lint`

Architecture gate for the PoB4Agents monorepo: workspace manifests plus a TypeScript AST from `@babel/parser`.

## Enforced Rules

1. **`dag`**: Exact L0->L2 dependency allowlist across `packages/*`, `apps/*`, and `tools/*` checked in both `package.json` manifests and TypeScript `import` / `export ... from` / dynamic `import()` / `require()` AST nodes, plus workspace-boundary relative escape checks and cycle detection. A workspace package is known by the `name` in its `package.json`, scoped or not, and any `@pob4agents/*` name counts as one; a dependency that aliases a workspace (`workspace:<name>@<range>`, or `link:`, `file:` or `workspace:` with a path) is checked, with its imports, as the workspace it names. Nothing under `packages/*` or `apps/*` depends on a tool, by package name or by a relative path into `tools/` (a test that reads a fixture file there by path is not an import). A `tools/*` workspace depends only on the workspace packages `TOOL_DAG_ALLOWLIST` (`src/types.ts`) lists for it, and a tool missing from that list fails, as does a `packages/*` workspace missing from `PACKAGE_DAG_ALLOWLIST`.
2. **`isomorphic`**: `packages/{schema,core,craft,solvers}` must not import `node:*`, bare Node builtins, or `koffi` (only `node:test` / `node:assert` harness imports are allowed inside test files).
3. **`koffi-owner`**: Only `packages/lua-bridge` may depend on or import `koffi`.
4. **`type-safety`**: Zero explicit `any`, zero suppression directives, and zero `as <Type>` / `<Type>expr` assertions (only `as const` is allowed).
5. **`code-budget`**: Source `.ts/.mts/.mjs` `<= 650` lines and `<= 24,000` bytes; tests `<= 1,000` lines and `<= 38,000` bytes; functions and methods `<= 200` lines.
6. **`asset-ssot`**: Zero symlinks, zero `.lua` files, and zero duplicate PoE2 static data bundles inside `packages/`, `apps/`, or `tools/`, and no reference to the retired oracle directory. Shipped code (non-test files under `packages/*/src`, `apps/*/src` and `apps/*/scripts`, plus `apps/cli/sea-assets.json`) never names the tools that keep fixture trees, `data-pipeline` and `golden-parity`, as a whole word, in code or in a comment. Every spelling of `tools/<tool>/fixtures` contains the name, so a path, `path.join` segments, a concatenation and a template literal all fail. Runtime Lua/data assets stay in `assets/{lua,data}/`, and `assets/manifest.json` lists every file there with its size and SHA-256.
7. **`no-local-paths`**: Zero hardcoded Windows drive paths or POSIX user home paths inside `packages/`, `apps/`, or `tools/`.
8. **`skill-budget`**: `skill/SKILL.md` at most 6,500 bytes with CRLF (6,250 with LF), 160 lines, 220 code points a line and a 420-character description, with the guardrails at the top and every reference link resolving.
9. **`env-injection`**: non-test code under `packages/` reads `process.env` (or `globalThis.process.env`, `process["env"]`, `const { env } = process`) only as the default of an injectable env (`env = process.env` or `options.env ?? process.env`); the CLI and tests may read it directly.
10. **`folder-cycles`**: the top-level folders under each workspace's `src/` import each other in one direction only (no cycle such as `trade/` -> `tablet/` -> `trade/`). Type-only imports count. Files directly in `src/` and tests are exempt.
11. **`env-namespace`**: bridge scripts under `assets/lua/` (any depth) name `POB2_*` environment variables only. A string literal starting with `POB_` fails, whether it is passed to `os.getenv`, an env helper or an aliased `getenv`, and also inside a comment: that is PoE1's namespace, and a PoE2 script that reads one inherits whatever a PoE1 install left in the user's shell. Setting `POB_*` names for the engine child process is not checked, since the third-party engine bridge defines some of them.

## Usage

```bash
pnpm arch-lint
# or directly against any directory:
node tools/arch-lint/dist/src/cli.js --root .
```
