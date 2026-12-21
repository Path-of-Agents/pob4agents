// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerAblateCommands } from "../src/cli/commands/builds/ablate.js";
import { registerBuildIoCommands } from "../src/cli/commands/builds/build_io.js";
import { registerCompareDiffCommands } from "../src/cli/commands/builds/compare_diff.js";
import { registerImportCommand } from "../src/cli/commands/builds/import_cmd.js";
import { registerInspectCommands } from "../src/cli/commands/builds/inspect.js";
import { registerRebalanceCommands } from "../src/cli/commands/builds/rebalance.js";
import { registerTreeCommands } from "../src/cli/commands/builds/tree.js";
import { registerVerifyCommands } from "../src/cli/commands/builds/verify.js";
import { registerWhatIfCommands } from "../src/cli/commands/builds/what_if.js";
import { registerCookbookCommands } from "../src/cli/commands/cookbook.js";
import { registerCoreCommands } from "../src/cli/commands/core.js";
import { registerCraftCommands } from "../src/cli/commands/craft/craft.js";
import { registerItemCommands } from "../src/cli/commands/craft/item.js";
import { registerRegexAndRelicCommands } from "../src/cli/commands/craft/regex_relic.js";
import { registerRuneInstillCommands } from "../src/cli/commands/craft/rune_instill.js";
import { registerTabletCommands } from "../src/cli/commands/craft/tablet.js";
import { registerGroundAndDataCommands } from "../src/cli/commands/ground_data.js";
import { createDefaultCommandRegistry, DefaultCommandRegistry } from "../src/cli/commands/index.js";
import { registerKnowledgeCommands } from "../src/cli/commands/knowledge.js";
import { registerLifecycleCommands } from "../src/cli/commands/lifecycle.js";
import { registerTradeCommands } from "../src/cli/commands/trade/trade.js";
import {
  clearReadyStamp,
  hasReadyStamp,
  resolveReadyStampPath,
  writeReadyStamp,
} from "../src/cli/ready_stamp.js";
import type { CliCommandRegistry } from "../src/cli/types.js";
import { CLI_VERSION } from "../src/version.js";
import { captureCli } from "./support/cli.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY_PATH = path.resolve(TEST_DIR, "..", "src", "cli", "index.js");

interface TracedCliRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly loadedUrls: readonly string[];
}

function runCliWithModuleTrace(
  argv: readonly string[],
  env: Readonly<Record<string, string>>,
): TracedCliRun {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-trace-"));
  const tracePath = path.join(tmpDir, "loaded_modules.json");
  const hookPath = path.join(tmpDir, "trace_hook.mjs");
  const hookSource = [
    'import fs from "node:fs";',
    'import module from "node:module";',
    `const outPath = ${JSON.stringify(tracePath)};`,
    "const loaded = [];",
    "module.registerHooks({",
    "  load(url, context, nextLoad) {",
    "    loaded.push(url);",
    "    return nextLoad(url, context);",
    "  },",
    "});",
    'process.on("exit", () => {',
    "  fs.writeFileSync(outPath, JSON.stringify(loaded), 'utf8');",
    "});",
  ].join("\n");
  fs.writeFileSync(hookPath, hookSource, "utf8");

  try {
    const res = spawnSync(
      process.execPath,
      ["--import", pathToFileURL(hookPath).href, CLI_ENTRY_PATH, ...argv],
      {
        encoding: "utf8",
        env: { ...process.env, ...env },
        windowsHide: true,
      },
    );
    const rawTrace = fs.existsSync(tracePath) ? fs.readFileSync(tracePath, "utf8") : "[]";
    const parsed: unknown = JSON.parse(rawTrace);
    const loadedUrls = Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
    return {
      status: res.status,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      loadedUrls,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function findLoadedMatching(urls: readonly string[], patterns: readonly RegExp[]): string[] {
  return urls.filter((url) => patterns.some((re) => re.test(url)));
}

describe("@pob4agents/pob2-cli lazy command routing and readiness stamp", () => {
  it("matches every command name, summary, usage, hidden flag, and subcommand of the 20 registrars", () => {
    const eager = new DefaultCommandRegistry();
    registerCoreCommands(eager);
    registerLifecycleCommands(eager);
    registerBuildIoCommands(eager);
    registerImportCommand(eager);
    registerInspectCommands(eager);
    registerCompareDiffCommands(eager);
    registerTreeCommands(eager);
    registerWhatIfCommands(eager);
    registerVerifyCommands(eager);
    registerAblateCommands(eager);
    registerItemCommands(eager);
    registerCraftCommands(eager);
    registerRuneInstillCommands(eager);
    registerRebalanceCommands(eager);
    registerTabletCommands(eager);
    registerRegexAndRelicCommands(eager);
    registerTradeCommands(eager);
    registerGroundAndDataCommands(eager);
    registerKnowledgeCommands(eager);
    registerCookbookCommands(eager);

    const lazy = createDefaultCommandRegistry();
    const project = (reg: CliCommandRegistry) =>
      reg.list(true).map((def) => ({
        name: def.name,
        summary: def.summary,
        usage: def.usage,
        hidden: def.hidden === true,
        subcommands: def.subcommands ?? [],
      }));

    assert.deepEqual(project(lazy), project(eager));
    assert.equal(lazy.formatFullHelp(CLI_VERSION), eager.formatFullHelp(CLI_VERSION));
    assert.equal(lazy.formatBriefHelp(CLI_VERSION), eager.formatBriefHelp(CLI_VERSION));
  });

  it("short-circuits --version and --help without loading trade, craft, analyzer, zod, or node:dns", () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lazy-ver-"));
    const env = { POB2_RUNTIME_DIR: rt, POB2_OFFLINE: "1" };
    const forbiddenHeavy = [
      /\/commands\/trade\//i,
      /\/commands\/craft\//i,
      /\/packages\/market\//i,
      /\/packages\/craft\//i,
      /\/packages\/analyzer\//i,
      /\/packages\/build-import\//i,
      /\/packages\/updater\//i,
      /\/packages\/lua-bridge\//i,
      /\/daemon\/manager\.js/i,
      /\/zod\//i,
      /^node:dns/i,
    ];
    try {
      const verText = runCliWithModuleTrace(["--version"], env);
      assert.equal(verText.status, 0, verText.stderr);
      assert.equal(verText.stdout, `pob2 ${CLI_VERSION} (poe2)\n`);
      assert.deepEqual(findLoadedMatching(verText.loadedUrls, forbiddenHeavy), []);

      const verJson = runCliWithModuleTrace(["--version", "--json"], env);
      assert.equal(verJson.status, 0, verJson.stderr);
      const parsed: unknown = JSON.parse(verJson.stdout);
      assert.deepEqual(parsed, {
        ok: true,
        game: "poe2",
        name: "pob2",
        version: CLI_VERSION,
        runtime: "node",
        nodeVersion: process.version,
      });
      assert.deepEqual(findLoadedMatching(verJson.loadedUrls, forbiddenHeavy), []);

      const helpRun = runCliWithModuleTrace(["--help"], env);
      assert.equal(helpRun.status, 0, helpRun.stderr);
      assert.ok(helpRun.stdout.includes(`pob2 ${CLI_VERSION} (poe2)`));
      assert.deepEqual(findLoadedMatching(helpRun.loadedUrls, forbiddenHeavy), []);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("runs status --no-start and ground Shock without initializing trade, craft, analyzer, or node:dns", () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lazy-cmd-"));
    const env = { POB2_RUNTIME_DIR: rt, POB2_OFFLINE: "1" };
    const forbiddenForStatusAndGround = [
      /\/commands\/trade\//i,
      /\/commands\/craft\//i,
      /\/packages\/market\//i,
      /\/packages\/craft\//i,
      /\/packages\/analyzer\//i,
      /\/packages\/build-import\//i,
      /\/daemon\/manager\.js/i,
      /^node:dns/i,
    ];
    try {
      const statusRun = runCliWithModuleTrace(["status", "--no-start", "--json"], env);
      assert.equal(statusRun.status, 5, statusRun.stderr);
      assert.deepEqual(findLoadedMatching(statusRun.loadedUrls, forbiddenForStatusAndGround), []);

      const groundRun = runCliWithModuleTrace(["ground", "Shock", "--json"], env);
      assert.equal(groundRun.status, 0, groundRun.stderr);
      assert.deepEqual(
        findLoadedMatching(groundRun.loadedUrls, [
          ...forbiddenForStatusAndGround,
          /\/packages\/updater\//i,
        ]),
        [],
      );
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("writes and hits .ready-<CLI_VERSION> once per version, clears on setup, and skips under --offline", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ready-stamp-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "rt");
    const skillDir = path.join(homeDir, ".agents", "skills", "pob2");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# stale\n", "utf8");

    try {
      // Offline run creates no readiness stamp and touches no skills.
      const off = await captureCli(["lang", "--offline"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.2.99",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(off.code, 0, off.stderr);
      assert.equal(hasReadyStamp(runtimeDir, "0.2.99"), false);
      assert.equal(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), "# stale\n");

      // First online text run refreshes skills and creates .ready-0.2.99.
      const first = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.2.99",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(first.code, 0, first.stderr);
      assert.equal(hasReadyStamp(runtimeDir, "0.2.99"), true);
      assert.equal(fs.existsSync(resolveReadyStampPath(runtimeDir, "0.2.99")), true);
      assert.notEqual(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), "# stale\n");

      // Second run with same version hits .ready-0.2.99 fast-path without re-scanning skills.
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# manual-edit\n", "utf8");
      const second = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.2.99",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(second.code, 0, second.stderr);
      assert.equal(second.stderr, "");
      assert.equal(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), "# manual-edit\n");

      // Version bump misses old stamp, re-checks, and writes .ready-0.3.0.
      const upgraded = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.3.0",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(upgraded.code, 0, upgraded.stderr);
      assert.equal(hasReadyStamp(runtimeDir, "0.3.0"), true);
      assert.notEqual(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), "# manual-edit\n");

      // Explicit setup clears readiness stamps.
      const setupRun = await captureCli(["setup", "--workspace", path.join(tmp, "ws"), "--json"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.3.0",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(setupRun.code, 0, setupRun.stderr);
      assert.equal(hasReadyStamp(runtimeDir, "0.3.0"), false);

      // Unwritable stamp target degrades silently to false.
      const blocker = path.join(tmp, "not-a-dir");
      fs.writeFileSync(blocker, "x", "utf8");
      assert.equal(writeReadyStamp(blocker, "0.3.0"), false);
      clearReadyStamp(blocker);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
