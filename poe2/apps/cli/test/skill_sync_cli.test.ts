// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { findUpDir } from "@pob4agents/lua-bridge";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { buildPob2ManifestUrl, type HttpFetcher } from "@pob4agents/updater";
import { shouldRunStartupSkillSync } from "../src/cli/skill_startup.js";
import { SKILL_SYNCED_VERSION_FILENAME } from "../src/skill/skill_sync_stamp.js";
import { captureCli } from "./support/cli.js";

function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function createDirSymlink(target: string, linkPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  const linkType = process.platform === "win32" ? "junction" : "dir";
  fs.symlinkSync(target, linkPath, linkType);
}

function seedUpToDateEngine(runtimeDir: string): { readonly fetcher: HttpFetcher } {
  const engDir = path.join(runtimeDir, "engine");
  const poe2Dir = path.join(engDir, "PoE2");
  const treeDir = path.join(poe2Dir, "TreeData", "1_0");
  fs.mkdirSync(treeDir, { recursive: true });
  fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });

  const launch = "-- launch 1.0\n";
  const tree = 'return { tree = "1_0" }\n';
  const dll = "MZ";
  const sha1 = (s: string): string => crypto.createHash("sha1").update(s, "utf8").digest("hex");
  const manifestXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    '  <Version number="0.26.0" branch="dev" platform="win32"/>',
    '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
    '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/"/>',
    `  <File name="Launch.lua" part="program" sha1="${sha1(launch)}"/>`,
    `  <File name="TreeData/1_0/tree.lua" part="program" sha1="${sha1(tree)}"/>`,
    `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dll)}"/>`,
    `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dll)}"/>`,
    "</PoBVersion>",
  ].join("\n");

  fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), launch, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), dll, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), dll, "utf8");
  fs.writeFileSync(path.join(treeDir, "tree.lua"), tree, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), manifestXml, "utf8");
  fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

  const fetcher: HttpFetcher = async (url) => {
    if (url === buildPob2ManifestUrl("dev")) {
      return {
        status: 200,
        url,
        headers: { etag: '"dev-0260"' },
        body: Buffer.from(manifestXml, "utf8"),
      };
    }
    return { status: 404, url, headers: {}, body: new Uint8Array() };
  };
  return { fetcher };
}

describe("pob2 setup --refresh-existing and post-update skill sync CLI", () => {
  it("refreshes only existing agent skill copies in JSON and text modes, skips symlinks, and rejects conflicting flags", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-skill-sync-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    try {
      const emptyRes = await captureCli(["setup", "--refresh-existing"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(emptyRes.code, 0, emptyRes.stdout + emptyRes.stderr);
      assert.match(emptyRes.stdout, /No existing pob2 skill deployments found/);
      assert.equal(fs.existsSync(path.join(homeDir, ".agents")), false);

      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      const piDir = path.join(homeDir, ".pi", "agent", "skills", "pob2");
      const sourceSkillDir = path.join(tmp, "repo", "poe2", "skill");
      fs.mkdirSync(path.join(tmp, "repo", ".git"), { recursive: true });
      fs.mkdirSync(sourceSkillDir, { recursive: true });
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.mkdirSync(piDir, { recursive: true });

      const sourceCanary = "# SOURCE_CANARY_CLI\n";
      fs.writeFileSync(path.join(sourceSkillDir, "SKILL.md"), sourceCanary, "utf8");
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# stale v0.2.14\n", "utf8");
      fs.writeFileSync(path.join(piDir, "SKILL.md"), "# stale pi v0.2.14\n", "utf8");
      const claudeLink = path.join(homeDir, ".claude", "skills", "pob2");
      createDirSymlink(sourceSkillDir, claudeLink);

      const syncJsonRes = await captureCli(["setup", "--refresh-existing", "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(syncJsonRes.code, 0, syncJsonRes.stdout + syncJsonRes.stderr);
      const payload = parseJsonRecord(syncJsonRes.stdout);
      assert.equal(payload.ok, true);
      assert.equal(payload.mode, "refresh-existing");
      assert.ok(Array.isArray(payload.refreshed));
      assert.equal(payload.refreshed.length, 2);
      assert.ok(Array.isArray(payload.skippedSymlinks));
      assert.equal(payload.skippedSymlinks.length, 1);

      const updatedAgentsSkill = fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8");
      assert.ok(updatedAgentsSkill.includes("skills [supports]"));
      assert.equal(fs.readFileSync(path.join(piDir, "SKILL.md"), "utf8"), updatedAgentsSkill);
      assert.equal(fs.readFileSync(path.join(sourceSkillDir, "SKILL.md"), "utf8"), sourceCanary);
      assert.equal(fs.existsSync(path.join(homeDir, ".dsh")), false);
      assert.equal(fs.existsSync(path.join(homeDir, ".codex")), false);
      assert.equal(fs.existsSync(path.join(homeDir, ".gemini")), false);

      const beforeMtime = fs.statSync(path.join(agentsDir, "SKILL.md")).mtimeMs;
      const syncTextRes = await captureCli(["setup", "--refresh-existing"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(syncTextRes.code, 0, syncTextRes.stdout + syncTextRes.stderr);
      assert.match(syncTextRes.stdout, /Up to date:.*\.agents/);
      assert.match(syncTextRes.stdout, /Up to date:.*\.pi/);
      assert.match(syncTextRes.stdout, /Skipped \(target_symlink\):.*\.claude/);
      assert.equal(
        fs.statSync(path.join(agentsDir, "SKILL.md")).mtimeMs,
        beforeMtime,
        "idempotent --refresh-existing must perform zero disk writes when already up to date",
      );

      const conflictRes = await captureCli(["setup", "--refresh-existing", "--global", "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(conflictRes.code, 1);
      assert.equal(
        CliErrorEnvelopeSchema.parse(JSON.parse(conflictRes.stdout)).code,
        "POE2-INVALID-ARGS",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reports ok=false on --refresh-existing internal collisions and supports --workspace <dir>", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-skill-ws-err-"));
    const homeDir = path.join(tmp, "home");
    const wsDir = path.join(tmp, "workspace");
    const runtimeDir = path.join(tmp, "runtime");
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    try {
      // Seed a real workspace copy + a real global copy, leaving other workspace/global dirs absent.
      const wsAgentsDir = path.join(wsDir, ".agents", "skills", "pob2");
      const globalClaudeDir = path.join(homeDir, ".claude", "skills", "pob2");
      fs.mkdirSync(wsAgentsDir, { recursive: true });
      fs.mkdirSync(globalClaudeDir, { recursive: true });
      fs.writeFileSync(path.join(wsAgentsDir, "SKILL.md"), "# stale ws\n", "utf8");
      fs.writeFileSync(path.join(globalClaudeDir, "SKILL.md"), "# stale global\n", "utf8");

      const wsRefresh = await captureCli(
        ["setup", "--refresh-existing", "--workspace", wsDir, "--json"],
        { homeDir, runtimeDir, env },
      );
      assert.equal(wsRefresh.code, 0, wsRefresh.stdout + wsRefresh.stderr);
      const wsPayload = parseJsonRecord(wsRefresh.stdout);
      assert.equal(wsPayload.ok, true);
      assert.equal(wsPayload.workspaceDir, wsDir);
      assert.ok(Array.isArray(wsPayload.refreshed));
      assert.equal(wsPayload.refreshed.length, 2);
      assert.ok(
        fs.readFileSync(path.join(wsAgentsDir, "SKILL.md"), "utf8").includes("skills [supports]"),
      );
      assert.equal(fs.existsSync(path.join(wsDir, ".claude")), false);
      assert.equal(fs.existsSync(path.join(wsDir, ".dsh")), false);

      // Deduplicate when --workspace matches homeDir.
      const dedupRes = await captureCli(
        ["setup", "--refresh-existing", "--workspace", homeDir, "--json"],
        { homeDir, runtimeDir, env },
      );
      assert.equal(dedupRes.code, 0, dedupRes.stdout + dedupRes.stderr);
      const dedupPayload = parseJsonRecord(dedupRes.stdout);
      assert.ok(Array.isArray(dedupPayload.upToDate));
      assert.equal(dedupPayload.upToDate.length, 1);

      // Introduce an internal collision (SKILL.md as directory) -> JSON envelope reports ok: false.
      const brokenDir = path.join(homeDir, ".dsh", "skills", "pob2");
      fs.mkdirSync(path.join(brokenDir, "SKILL.md"), { recursive: true });
      const errRes = await captureCli(["setup", "--refresh-existing", "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(errRes.code, 0, errRes.stdout + errRes.stderr);
      const errPayload = parseJsonRecord(errRes.stdout);
      assert.equal(errPayload.ok, false);
      assert.ok(Array.isArray(errPayload.errors));
      assert.equal(errPayload.errors.length, 1);

      // Explicit `pob2 setup --workspace` also refuses to deploy through a symlinked target dir.
      const symlinkWs = path.join(tmp, "ws-symlink");
      const outsideTarget = path.join(tmp, "outside-target");
      fs.mkdirSync(outsideTarget, { recursive: true });
      fs.writeFileSync(path.join(outsideTarget, "SKILL.md"), "# DO_NOT_CLOBBER\n", "utf8");
      createDirSymlink(outsideTarget, path.join(symlinkWs, ".agents", "skills", "pob2"));
      const deployBlocked = await captureCli(["setup", "--workspace", symlinkWs, "--json"], {
        homeDir,
        runtimeDir,
        env,
      });
      assert.equal(deployBlocked.code, 1);
      assert.equal(
        CliErrorEnvelopeSchema.parse(JSON.parse(deployBlocked.stdout)).code,
        "POE2-INVALID-ARGS",
      );
      assert.equal(
        fs.readFileSync(path.join(outsideTarget, "SKILL.md"), "utf8"),
        "# DO_NOT_CLOBBER\n",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("triggers idempotent skill sync on online pob2 update, skips --check and --offline, and stays non-fatal on sync warnings", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-update-sync-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "runtime");
    const env = {
      POB2_RUNTIME_DIR: runtimeDir,
      POB2_NO_CHANGELOG_NOTICE: "1",
      POB2_USE_RELEASE_BUNDLES: "0",
    };

    try {
      const { fetcher } = seedUpToDateEngine(runtimeDir);
      const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# stale before update\n", "utf8");
      // The startup check's record; an update that writes skill files drops it.
      const stamp = path.join(runtimeDir, SKILL_SYNCED_VERSION_FILENAME);
      fs.writeFileSync(stamp, "0.0.0\n", "utf8");

      // --check and --offline (flag or env) must NOT touch deployed skills.
      for (const [argv, extraEnv] of [
        [["update", "--check", "--offline", "--json"], {}],
        [["update", "--check", "--engine-ref", "dev", "--json"], {}],
        [["update", "--offline", "--json"], {}],
        [["update", "--json"], { POB2_OFFLINE: "1" }],
      ] as const) {
        const res = await captureCli(argv, {
          homeDir,
          runtimeDir,
          env: { ...env, ...extraEnv },
          fetcher,
          platform: "win32",
        });
        assert.equal(res.code, 0, res.stdout + res.stderr);
        const parsed = parseJsonRecord(res.stdout);
        assert.equal(parsed.skillSync, undefined, `must skip skillSync for ${argv.join(" ")}`);
        assert.equal(
          fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8"),
          "# stale before update\n",
        );
        assert.equal(fs.readFileSync(stamp, "utf8"), "0.0.0\n");
      }

      // Online `pob2 update` (non---check, non---offline) automatically refreshes existing global skills.
      const updRes = await captureCli(["update", "--engine-ref", "dev", "--json"], {
        homeDir,
        runtimeDir,
        env,
        fetcher,
        platform: "win32",
      });
      assert.equal(updRes.code, 0, updRes.stdout + updRes.stderr);
      const updJson = parseJsonRecord(updRes.stdout);
      assert.ok(isRecord(updJson.skillSync));
      assert.equal(updJson.skillSync.ok, true);
      assert.ok(Array.isArray(updJson.skillSync.refreshed));
      assert.equal(updJson.skillSync.refreshed.length, 1);
      assert.ok(
        fs.readFileSync(path.join(agentsDir, "SKILL.md"), "utf8").includes("skills [supports]"),
      );
      assert.equal(fs.existsSync(stamp), false);

      fs.writeFileSync(path.join(agentsDir, "SKILL.md"), "# stale again\n", "utf8");
      const updTextRes = await captureCli(["update", "--engine-ref", "dev"], {
        homeDir,
        runtimeDir,
        env,
        fetcher,
        platform: "win32",
      });
      assert.equal(updTextRes.code, 0, updTextRes.stdout + updTextRes.stderr);
      assert.match(updTextRes.stdout, /Skill refreshed:.*\.agents/);

      // Non-fatal warning when a skill directory has a real collision or skillsSourceDir is missing.
      const brokenDir = path.join(homeDir, ".dsh", "skills", "pob2");
      fs.mkdirSync(path.join(brokenDir, "SKILL.md"), { recursive: true });
      const warnJsonRes = await captureCli(["update", "--engine-ref", "dev", "--json"], {
        homeDir,
        runtimeDir,
        env,
        fetcher,
        platform: "win32",
      });
      assert.equal(warnJsonRes.code, 0, warnJsonRes.stdout + warnJsonRes.stderr);
      const warnJson = parseJsonRecord(warnJsonRes.stdout);
      assert.ok(isRecord(warnJson.skillSync));
      assert.equal(warnJson.skillSync.ok, false);
      assert.ok(Array.isArray(warnJson.skillSync.errors));
      assert.equal(warnJson.skillSync.errors.length, 1);

      const missingSourceRes = await captureCli(["update", "--engine-ref", "dev"], {
        homeDir,
        runtimeDir,
        skillsSourceDir: path.join(tmp, "missing-skills-source"),
        env,
        fetcher,
        platform: "win32",
      });
      assert.equal(missingSourceRes.code, 0, missingSourceRes.stdout + missingSourceRes.stderr);
      assert.match(missingSourceRes.stdout, /Skill sync warning/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("auto-refreshes drifted global skills once on startup in human mode, skips structured/excluded commands, and degrades safely on read-only targets", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-startup-drift-"));
    const homeDir = path.join(tmp, "home");
    const wsDir = path.join(tmp, "workspace");
    const runtimeDir = path.join(tmp, "runtime");
    const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

    const agentsDir = path.join(homeDir, ".agents", "skills", "pob2");
    const agentsSkill = path.join(agentsDir, "SKILL.md");
    const wsAgentsDir = path.join(wsDir, ".agents", "skills", "pob2");
    const wsAgentsSkill = path.join(wsAgentsDir, "SKILL.md");
    const sourceRepoSkill = path.join(tmp, "repo", "poe2", "skill");
    let lockedPath: string | null = null;

    try {
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.mkdirSync(wsAgentsDir, { recursive: true });
      fs.mkdirSync(path.join(tmp, "repo", ".git"), { recursive: true });
      fs.mkdirSync(sourceRepoSkill, { recursive: true });

      fs.writeFileSync(agentsSkill, "# stale global skill\n", "utf8");
      fs.writeFileSync(wsAgentsSkill, "# stale workspace skill\n", "utf8");
      fs.writeFileSync(path.join(sourceRepoSkill, "SKILL.md"), "# symlink canary\n", "utf8");
      createDirSymlink(sourceRepoSkill, path.join(homeDir, ".claude", "skills", "pob2"));

      // 1. Machine/quiet/out and excluded commands must completely skip startup sync (zero writes, zero notice).
      const outFile = path.join(tmp, "about.txt");
      for (const argv of [
        ["about", "--json"],
        ["about", "--quiet"],
        ["about", "-q"],
        ["about", "--compact"],
        ["about", "--out", outFile],
        ["about", "-o", outFile],
        ["--help"],
        ["--version"],
        [],
        ["help"],
        ["changelog"],
        ["update", "--offline"],
      ] as const) {
        const res = await captureCli(argv, { homeDir, cwd: wsDir, runtimeDir, env });
        assert.equal(res.code, 0, `${argv.join(" ")}: ${res.stdout + res.stderr}`);
        assert.equal(
          fs.readFileSync(agentsSkill, "utf8"),
          "# stale global skill\n",
          `startup sync must skip for ${argv.join(" ")}`,
        );
        assert.doesNotMatch(res.stderr, /Auto-refreshed|pob2 setup --global/);
      }

      // `mcp` command and POB2_NO_SKILL_SYNC=1 must also skip cleanly.
      assert.equal(
        shouldRunStartupSkillSync(
          "mcp",
          "mcp",
          {
            json: false,
            compact: false,
            fields: undefined,
            section: undefined,
            outPath: undefined,
            redTextAck: undefined,
            offline: false,
            quiet: false,
            help: false,
            version: false,
          },
          ["mcp"],
          0,
        ),
        false,
      );
      const suppressedRes = await captureCli(["about"], {
        homeDir,
        cwd: wsDir,
        runtimeDir,
        env: { ...env, POB2_NO_SKILL_SYNC: "1" },
      });
      assert.equal(suppressedRes.code, 0);
      assert.equal(suppressedRes.stderr, "");
      assert.equal(fs.readFileSync(agentsSkill, "utf8"), "# stale global skill\n");

      // 2. Human mode detects drift, refreshes global copy, leaves workspace/symlinks/absent dirs untouched, emits 1-line stderr notice.
      const firstHuman = await captureCli(["about"], { homeDir, cwd: wsDir, runtimeDir, env });
      assert.equal(firstHuman.code, 0, firstHuman.stdout + firstHuman.stderr);
      assert.match(firstHuman.stdout, /GPL-3\.0-only/);
      assert.match(firstHuman.stderr, /Auto-refreshed global agent skill/);
      assert.equal(firstHuman.stderr.trim().includes("\n"), false, "notice must be single-line");
      assert.ok(fs.readFileSync(agentsSkill, "utf8").includes("skills [supports]"));
      assert.equal(fs.readFileSync(wsAgentsSkill, "utf8"), "# stale workspace skill\n");
      assert.equal(
        fs.readFileSync(path.join(sourceRepoSkill, "SKILL.md"), "utf8"),
        "# symlink canary\n",
      );
      assert.equal(fs.existsSync(path.join(homeDir, ".dsh")), false);
      assert.equal(fs.existsSync(path.join(homeDir, ".codex")), false);

      // 3. Second human-mode run when already up-to-date: zero disk writes and zero stderr output.
      const mtimeAfterRefresh = fs.statSync(agentsSkill).mtimeMs;
      const secondHuman = await captureCli(["about"], { homeDir, cwd: wsDir, runtimeDir, env });
      assert.equal(secondHuman.code, 0, secondHuman.stdout + secondHuman.stderr);
      assert.equal(secondHuman.stderr, "");
      assert.equal(fs.statSync(agentsSkill).mtimeMs, mtimeAfterRefresh);

      // 4. Read-only / permission-denied target degrades cleanly to 1-line `pob2 setup --global` hint with exit 0.
      // Step 2 recorded this version as synced; a new version would check again, so drop the record.
      fs.rmSync(path.join(runtimeDir, SKILL_SYNCED_VERSION_FILENAME));
      fs.writeFileSync(agentsSkill, "# stale locked skill\n", "utf8");
      const canTestPosixReadOnlyDir =
        process.platform !== "win32" && typeof process.getuid === "function"
          ? process.getuid() !== 0
          : false;
      if (process.platform === "win32") {
        fs.chmodSync(agentsSkill, 0o444);
        lockedPath = agentsSkill;
      } else if (canTestPosixReadOnlyDir) {
        fs.chmodSync(agentsDir, 0o555);
        lockedPath = agentsDir;
      }
      if (lockedPath !== null) {
        const roRes = await captureCli(["about"], { homeDir, cwd: wsDir, runtimeDir, env });
        assert.equal(roRes.code, 0, roRes.stdout + roRes.stderr);
        assert.match(roRes.stdout, /GPL-3\.0-only/);
        assert.match(roRes.stderr, /pob2 setup --global/);
        assert.equal(roRes.stderr.trim().includes("\n"), false);
        assert.equal(fs.readFileSync(agentsSkill, "utf8"), "# stale locked skill\n");
        fs.chmodSync(lockedPath, process.platform === "win32" ? 0o666 : 0o755);
        lockedPath = null;
      }

      // Also verify non-fatal degradation on missing bundled skill source (works even under root).
      const errRes = await captureCli(["about"], {
        homeDir,
        cwd: wsDir,
        runtimeDir,
        skillsSourceDir: path.join(tmp, "missing-source"),
        env,
      });
      assert.equal(errRes.code, 0, errRes.stdout + errRes.stderr);
      assert.match(errRes.stderr, /pob2 setup --global/);
      assert.equal(errRes.stderr.trim().includes("\n"), false);
    } finally {
      if (lockedPath !== null) {
        try {
          fs.chmodSync(lockedPath, process.platform === "win32" ? 0o666 : 0o755);
        } catch {
          // Best-effort cleanup.
        }
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("wires install-poe2.ps1, install-poe2.sh, and bucket/pob2.json for post-install skill refresh and setup --global hints", () => {
    const baseRoot = findUpDir("install-poe2.ps1");
    assert.ok(baseRoot !== undefined, "expected repo root containing install-poe2.ps1");
    const ps1Text = fs.readFileSync(path.join(baseRoot, "install-poe2.ps1"), "utf8");
    const shText = fs.readFileSync(path.join(baseRoot, "install-poe2.sh"), "utf8");
    const scoopRaw = fs.readFileSync(path.join(baseRoot, "bucket", "pob2.json"), "utf8");

    assert.match(ps1Text, /Sync-PostInstallSkills -ExePath \$InstalledExe/);
    assert.match(ps1Text, /@\(\s*"setup",\s*"--refresh-existing"\s*\)/);
    assert.match(ps1Text, /pob2 setup --global/);
    assert.match(shText, /sync_post_install_skills "\$installed_bin"/);
    assert.match(shText, /setup --refresh-existing/);
    assert.match(shText, /pob2 setup --global/);

    const scoopParsed: unknown = JSON.parse(scoopRaw);
    assert.ok(isRecord(scoopParsed), "bucket/pob2.json must be a valid JSON object");
    assert.equal(typeof scoopParsed.pre_install, "string");
    assert.equal(typeof scoopParsed.pre_uninstall, "string");
    assert.ok(isRecord(scoopParsed.autoupdate));

    const postInstall = scoopParsed.post_install;
    const postInstallScript =
      typeof postInstall === "string"
        ? postInstall
        : Array.isArray(postInstall) && postInstall.every((line) => typeof line === "string")
          ? postInstall.join("\n")
          : "";
    assert.ok(postInstallScript.length > 0, "bucket/pob2.json must define post_install");
    assert.match(postInstallScript, /Test-Path/);
    assert.match(postInstallScript, /setup --refresh-existing/);
    assert.match(postInstallScript, /\btry\b[\s\S]*\bcatch\b/);

    const notes = scoopParsed.notes;
    assert.ok(
      Array.isArray(notes) && notes.every((n) => typeof n === "string"),
      "bucket/pob2.json must define notes array",
    );
    assert.ok(
      notes.some((line) => line.includes("pob2 setup --global")),
      "bucket/pob2.json notes must recommend `pob2 setup --global`",
    );
  });
});
