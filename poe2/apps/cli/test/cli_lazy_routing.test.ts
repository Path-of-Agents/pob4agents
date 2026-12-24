// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerAtlasCommands } from "../src/cli/commands/atlas/index.js";
import { registerAblateCommands } from "../src/cli/commands/builds/ablate.js";
import { registerBuildIoCommands } from "../src/cli/commands/builds/build_io.js";
import { registerCompareDiffCommands } from "../src/cli/commands/builds/compare_diff.js";
import { registerExtremeCommand } from "../src/cli/commands/builds/extreme.js";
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
import { readSkillSyncedVersion } from "../src/skill/skill_sync_stamp.js";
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
  it("matches every command name, summary, usage, hidden flag, and subcommand of the 22 registrars", () => {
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
    registerExtremeCommand(eager);
    registerItemCommands(eager);
    registerCraftCommands(eager);
    registerRuneInstillCommands(eager);
    registerRebalanceCommands(eager);
    registerTabletCommands(eager);
    registerAtlasCommands(eager);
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
        helpNotice: def.helpNotice ?? null,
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
      /\/commands\/atlas\//i,
      /\/commands\/trade\//i,
      /\/commands\/craft\//i,
      /\/packages\/atlas\//i,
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

      const extremeHelpRun = runCliWithModuleTrace(["extreme", "--help"], env);
      assert.equal(extremeHelpRun.status, 0, extremeHelpRun.stderr);
      assert.ok(extremeHelpRun.stdout.includes("Beta (xQc Mode):"));
      assert.deepEqual(findLoadedMatching(extremeHelpRun.loadedUrls, forbiddenHeavy), []);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("runs status --no-start and ground Shock without initializing trade, craft, analyzer, or node:dns", () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-lazy-cmd-"));
    const env = { POB2_RUNTIME_DIR: rt, POB2_OFFLINE: "1" };
    const forbiddenForStatusAndGround = [
      /\/commands\/atlas\//i,
      /\/commands\/trade\//i,
      /\/commands\/craft\//i,
      /\/packages\/atlas\//i,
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

  it("writes and hits single .ready-version, handles A->B->A downgrade, preserves unrelated files, and survives concurrency", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ready-stamp-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "rt");
    const skillDir = path.join(homeDir, ".agents", "skills", "pob2");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# stale\n", "utf8");

    const userNotesPath = path.join(runtimeDir, ".ready-notes");
    const peerTmpPath = path.join(runtimeDir, ".ready-version.tmp.99999.abcd");
    fs.writeFileSync(userNotesPath, "keep-user-notes\n", "utf8");
    fs.writeFileSync(peerTmpPath, "peer-in-flight\n", "utf8");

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

      // First online text run (A = 0.2.99) refreshes skills and writes .ready-version.
      const first = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: " 0.2.99 ",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(first.code, 0, first.stderr);
      assert.equal(hasReadyStamp(runtimeDir, "0.2.99"), true);
      assert.equal(hasReadyStamp(runtimeDir, " 0.2.99 "), true);
      assert.equal(fs.readFileSync(resolveReadyStampPath(runtimeDir), "utf8"), "0.2.99\n");
      assert.notEqual(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), "# stale\n");

      // Second run with same version hits .ready-version fast-path without re-scanning skills.
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# manual-edit-A\n", "utf8");
      const second = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.2.99",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(second.code, 0, second.stderr);
      assert.equal(second.stderr, "");
      assert.equal(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), "# manual-edit-A\n");

      // Upgrade A -> B (0.3.0) misses old stamp content, re-checks, and overwrites .ready-version.
      const upgraded = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.3.0",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(upgraded.code, 0, upgraded.stderr);
      assert.equal(hasReadyStamp(runtimeDir, "0.3.0"), true);
      assert.equal(hasReadyStamp(runtimeDir, "0.2.99"), false);
      assert.notEqual(
        fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"),
        "# manual-edit-A\n",
      );

      // Downgrade B -> A (0.2.99) MUST re-sync skills instead of hitting a stale per-version stamp.
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), "# drifted-on-B\n", "utf8");
      const downgraded = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.2.99",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(downgraded.code, 0, downgraded.stderr);
      assert.equal(hasReadyStamp(runtimeDir, "0.2.99"), true);
      assert.equal(hasReadyStamp(runtimeDir, "0.3.0"), false);
      assert.notEqual(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), "# drifted-on-B\n");

      // Explicit setup clears only .ready-version and NEVER deletes .ready-notes or peer .tmp.* files.
      const setupRun = await captureCli(["setup", "--workspace", path.join(tmp, "ws"), "--json"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.2.99",
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(setupRun.code, 0, setupRun.stderr);
      assert.equal(hasReadyStamp(runtimeDir, "0.2.99"), false);
      assert.equal(fs.readFileSync(userNotesPath, "utf8"), "keep-user-notes\n");
      assert.equal(fs.readFileSync(peerTmpPath, "utf8"), "peer-in-flight\n");

      // Direct clearReadyStamp also leaves unrelated files untouched.
      assert.equal(writeReadyStamp(runtimeDir, "0.3.1"), true);
      clearReadyStamp(runtimeDir);
      assert.equal(hasReadyStamp(runtimeDir, "0.3.1"), false);
      assert.equal(fs.readFileSync(userNotesPath, "utf8"), "keep-user-notes\n");
      assert.equal(fs.readFileSync(peerTmpPath, "utf8"), "peer-in-flight\n");

      // Concurrent stamp writes and setup runs do not throw.
      const concurrentResults = await Promise.all([
        Promise.resolve(writeReadyStamp(runtimeDir, "0.3.2")),
        Promise.resolve(writeReadyStamp(runtimeDir, "0.3.2")),
        Promise.resolve(writeReadyStamp(runtimeDir, "0.3.2")),
        captureCli(["setup", "--workspace", path.join(tmp, "ws-c1"), "--json"], {
          homeDir,
          runtimeDir,
          cwd: tmp,
          version: "0.3.2",
          env: { POB2_RUNTIME_DIR: runtimeDir },
        }),
        captureCli(["setup", "--workspace", path.join(tmp, "ws-c2"), "--json"], {
          homeDir,
          runtimeDir,
          cwd: tmp,
          version: "0.3.2",
          env: { POB2_RUNTIME_DIR: runtimeDir },
        }),
      ]);
      assert.equal(concurrentResults[3].code, 0, concurrentResults[3].stderr);
      assert.equal(concurrentResults[4].code, 0, concurrentResults[4].stderr);
      assert.equal(fs.readFileSync(userNotesPath, "utf8"), "keep-user-notes\n");
      assert.equal(fs.readFileSync(peerTmpPath, "utf8"), "peer-in-flight\n");

      // Unwritable stamp target degrades silently to false.
      const blocker = path.join(tmp, "not-a-dir");
      fs.writeFileSync(blocker, "x", "utf8");
      assert.equal(writeReadyStamp(blocker, "0.3.0"), false);
      clearReadyStamp(blocker);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("clears both stamps before startup auto-refresh mutates skills (A->B no-changelog->A and partial-write retry)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-startup-invalidate-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "rt");
    const bundleADir = path.join(tmp, "skills-A");
    const bundleBDir = path.join(tmp, "skills-B");
    const agentsSkillDir = path.join(homeDir, ".agents", "skills", "pob2");
    const claudeSkillDir = path.join(homeDir, ".claude", "skills", "pob2");

    const skillAContent = "# PoB2 Skill Bundle A\nversion-a-marker\n";
    const skillBContent = "# PoB2 Skill Bundle B\nversion-b-marker\n";

    fs.mkdirSync(bundleADir, { recursive: true });
    fs.mkdirSync(bundleBDir, { recursive: true });
    fs.mkdirSync(agentsSkillDir, { recursive: true });
    fs.writeFileSync(path.join(bundleADir, "SKILL.md"), skillAContent, "utf8");
    fs.writeFileSync(path.join(bundleBDir, "SKILL.md"), skillBContent, "utf8");
    fs.writeFileSync(path.join(agentsSkillDir, "SKILL.md"), "# initial-stale\n", "utf8");

    try {
      // 1. Version A runs with default env -> deploys bundle A and records both stamps = A.
      const runA1 = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.2.99",
        skillsSourceDir: bundleADir,
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(runA1.code, 0, runA1.stderr);
      assert.equal(fs.readFileSync(path.join(agentsSkillDir, "SKILL.md"), "utf8"), skillAContent);
      assert.equal(hasReadyStamp(runtimeDir, "0.2.99"), true);
      assert.equal(readSkillSyncedVersion(runtimeDir), "0.2.99");

      // 2. Version B runs with POB2_NO_CHANGELOG_NOTICE=1 -> mutates skills to B and clears stale .ready-version=A.
      const runBNoChangelog = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.3.0",
        skillsSourceDir: bundleBDir,
        env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(runBNoChangelog.code, 0, runBNoChangelog.stderr);
      assert.equal(fs.readFileSync(path.join(agentsSkillDir, "SKILL.md"), "utf8"), skillBContent);
      assert.equal(fs.existsSync(resolveReadyStampPath(runtimeDir)), false);
      assert.equal(hasReadyStamp(runtimeDir, "0.2.99"), false);
      assert.equal(readSkillSyncedVersion(runtimeDir), "0.3.0");

      // 3. Returning to Version A under default env MUST NOT hit stale A stamp; resyncs back to bundle A.
      const runA2 = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.2.99",
        skillsSourceDir: bundleADir,
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(runA2.code, 0, runA2.stderr);
      assert.equal(fs.readFileSync(path.join(agentsSkillDir, "SKILL.md"), "utf8"), skillAContent);
      assert.equal(hasReadyStamp(runtimeDir, "0.2.99"), true);
      assert.equal(fs.readFileSync(resolveReadyStampPath(runtimeDir), "utf8"), "0.2.99\n");
      assert.equal(readSkillSyncedVersion(runtimeDir), "0.2.99");

      // 4. Partial-write failure during B startup refresh: target 1 mutates, target 2 fails on non-regular SKILL.md dir.
      fs.mkdirSync(path.join(claudeSkillDir, "SKILL.md"), { recursive: true });
      const runBPartial = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.3.0",
        skillsSourceDir: bundleBDir,
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(runBPartial.code, 0, runBPartial.stderr);
      assert.equal(fs.readFileSync(path.join(agentsSkillDir, "SKILL.md"), "utf8"), skillBContent);
      assert.equal(fs.existsSync(resolveReadyStampPath(runtimeDir)), false);
      assert.equal(readSkillSyncedVersion(runtimeDir), null);

      // 5. Fix target 2 and re-run B -> retries cleanly, overwrites both targets to B, and settles both stamps = B.
      fs.rmSync(path.join(claudeSkillDir, "SKILL.md"), { recursive: true, force: true });
      fs.writeFileSync(path.join(claudeSkillDir, "SKILL.md"), "# recovered-stale\n", "utf8");
      const runBRecovered = await captureCli(["lang"], {
        homeDir,
        runtimeDir,
        cwd: tmp,
        version: "0.3.0",
        skillsSourceDir: bundleBDir,
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(runBRecovered.code, 0, runBRecovered.stderr);
      assert.equal(fs.readFileSync(path.join(agentsSkillDir, "SKILL.md"), "utf8"), skillBContent);
      assert.equal(fs.readFileSync(path.join(claudeSkillDir, "SKILL.md"), "utf8"), skillBContent);
      assert.equal(hasReadyStamp(runtimeDir, "0.3.0"), true);
      assert.equal(fs.readFileSync(resolveReadyStampPath(runtimeDir), "utf8"), "0.3.0\n");
      assert.equal(readSkillSyncedVersion(runtimeDir), "0.3.0");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("writes tree_1_0 v8 cache only into caller runtimeDir without leaking into process POB2_RUNTIME_DIR", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-tree-rt-iso-"));
    const dirA = path.join(tmp, "ambient-rt-A");
    const dirB = path.join(tmp, "caller-rt-B");
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    const prevRuntime = process.env.POB2_RUNTIME_DIR;
    const prevCache = process.env.POB2_CACHE_DIR;
    process.env.POB2_RUNTIME_DIR = dirA;
    delete process.env.POB2_CACHE_DIR;

    try {
      const dataTreeRes = await captureCli(["data", "tree", "Chaos Inoculation", "--json"], {
        runtimeDir: dirB,
        cwd: tmp,
        env: { POB2_OFFLINE: "1" },
      });
      assert.equal(dataTreeRes.code, 0, dataTreeRes.stderr);

      const routeRes = await captureCli(
        ["tree", "route", "--class", "Witch", "--validate", "--json"],
        {
          runtimeDir: dirB,
          cwd: tmp,
          env: { POB2_OFFLINE: "1" },
        },
      );
      assert.equal(routeRes.code, 0, routeRes.stderr);

      const dirBCache = path.join(dirB, "cache");
      assert.equal(fs.existsSync(dirBCache), true);
      const dirBV8Files = fs.readdirSync(dirBCache).filter((name) => name.endsWith(".v8"));
      assert.ok(dirBV8Files.length >= 1, `expected .v8 cache file in ${dirBCache}`);
      assert.deepEqual(fs.readdirSync(dirA), []);
    } finally {
      if (prevRuntime === undefined) {
        delete process.env.POB2_RUNTIME_DIR;
      } else {
        process.env.POB2_RUNTIME_DIR = prevRuntime;
      }
      if (prevCache === undefined) {
        delete process.env.POB2_CACHE_DIR;
      } else {
        process.env.POB2_CACHE_DIR = prevCache;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
