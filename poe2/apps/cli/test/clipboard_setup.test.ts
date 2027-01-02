// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { resolvePoe2BuildSource } from "@pob4agents/build-import";
import { AppError, xmlToShareCode } from "@pob4agents/core";
import { createNetHttpClient } from "@pob4agents/platform";
import {
  type ClipboardExecRunner,
  emitCliError,
  parseGlobalArgs,
  readSystemClipboard,
  resolveCliInput,
  validateClipboardPayload,
} from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { sanitizeClipboardBuildImportError } from "../src/cli/clipboard.js";
import { captureCli } from "./support/cli.js";

const SAMPLE_TABLET_TEXT = [
  "Item Class: Tablet",
  "Rarity: Magic",
  "Breach Tablet",
  "--------",
  "10 uses remaining",
  "--------",
  "Monsters have 18% increased Effectiveness",
].join("\n");

describe("#TG-TS1 bare inline guard and zero-echo --clipboard", () => {
  it("rejects >4,096-char bare inline input with POE2-INPUT-TOO-LARGE exit 1 and ZERO echo", async () => {
    const secretNeedle = "UNIQUE_INLINE_SECRET_CANARY_98765";
    const hugeInline = `${secretNeedle}_${"A".repeat(4200)}`;

    const res = await captureCli(["tablet", "inspect", "--text", hugeInline, "--json"]);
    assert.equal(res.code, 1);
    assert.equal(res.stderr, "");
    assert.equal(res.stdout.includes(secretNeedle), false, "must NOT echo inline input text");
    assert.equal(res.stdout.includes("AAAA"), false, "must NOT echo inline prefix/body");

    const parsed = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
    assert.equal(parsed.code, "POE2-INPUT-TOO-LARGE");
    assert.equal(parsed.errorKind, "InputTooLarge");
    assert.match(parsed.error, /--clipboard/);
  });

  it("distinguishes empty clipboard vs headless/sandbox permission denial across win32/darwin/linux", () => {
    const emptyWinRunner: ClipboardExecRunner = () => ({
      status: 0,
      stdout: "   \r\n",
      stderr: "",
    });
    assert.throws(
      () => readSystemClipboard({ platform: "win32", runner: emptyWinRunner }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /empty/i);
        return true;
      },
    );

    const headlessLinuxRunner: ClipboardExecRunner = (cmd) => {
      if (cmd === "wl-paste") {
        return { status: null, stdout: "", stderr: "", errorCode: "ENOENT" };
      }
      return { status: 1, stdout: "", stderr: "Error: Can't open display: (null)" };
    };
    assert.throws(
      () => readSystemClipboard({ platform: "linux", runner: headlessLinuxRunner }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /headless|display|sandbox/i);
        assert.equal(err.message.includes("Can't open display"), false, "must not leak raw stderr");
        return true;
      },
    );

    const darwinOkRunner: ClipboardExecRunner = (cmd) => {
      assert.equal(cmd, "pbpaste");
      return { status: 0, stdout: SAMPLE_TABLET_TEXT, stderr: "" };
    };
    assert.equal(
      readSystemClipboard({ platform: "darwin", runner: darwinOkRunner }),
      SAMPLE_TABLET_TEXT,
    );
  });

  it("validates clipboard content in memory and NEVER echoes clipboard plaintext on error", async () => {
    const poe2Xml = '<PathOfBuilding2><Build level="92"/></PathOfBuilding2>';
    const poe1Xml = '<PathOfBuilding><Build level="92"/></PathOfBuilding>';
    const poe2ShareCode = xmlToShareCode(poe2Xml);
    const poe1ShareCode = xmlToShareCode(poe1Xml);

    assert.equal(validateClipboardPayload(poe2Xml).kind, "xml");
    assert.equal(validateClipboardPayload(poe2ShareCode).kind, "share_code");
    assert.equal(
      validateClipboardPayload("https://www.wegame.com.cn/helper/poe2/share/abc").kind,
      "url",
    );
    assert.equal(
      validateClipboardPayload(
        "https://poe2.ninja/profile/jarovva-5539/forbiddenrites/character/demonszkieletor",
      ).kind,
      "url",
    );
    assert.equal(
      validateClipboardPayload("https://app.solvedexile.com/u/zamo/gemlingmanastacker").kind,
      "url",
    );
    assert.equal(validateClipboardPayload("https://solvedexile.com/b/9p9gqfa").kind, "url");
    assert.equal(
      validateClipboardPayload("https://www.pathofexile2.com/passive-skill-tree/AAAABg==").kind,
      "url",
    );
    assert.equal(
      validateClipboardPayload("https://pathofexile2.com/passive-skill-tree/AAAABg==").kind,
      "url",
    );
    assert.throws(
      () =>
        validateClipboardPayload("https://pathofexile2.com.evil.example/passive-skill-tree/AAA"),
      (err: unknown) => err instanceof Error && err.message.includes("not a supported"),
    );
    assert.throws(
      () => validateClipboardPayload("https://poe2.ninja.evil.example/foo"),
      (err: unknown) => err instanceof Error && err.message.includes("not a supported"),
    );
    assert.equal(validateClipboardPayload(SAMPLE_TABLET_TEXT).kind, "item_text");

    // PoE1 XML in clipboard -> POE2-CROSS-GAME-BLOCK exit 1 with zero echo
    const poe1Secret = "SECRET_POE1_XML_CANARY_42";
    const poe1Runner: ClipboardExecRunner = () => ({
      status: 0,
      stdout: `<PathOfBuilding><Notes>${poe1Secret}</Notes></PathOfBuilding>`,
      stderr: "",
    });
    const poe1Res = await captureCli(["tablet", "inspect", "--clipboard", "--json"], {
      platform: "win32",
      clipboardRunner: poe1Runner,
    });
    assert.equal(poe1Res.code, 1);
    assert.equal(poe1Res.stdout.includes(poe1Secret), false, "zero clipboard echo on PoE1 XML");
    assert.equal(
      CliErrorEnvelopeSchema.parse(JSON.parse(poe1Res.stdout)).code,
      "POE2-CROSS-GAME-BLOCK",
    );

    // PoE1 share code in clipboard -> POE2-CROSS-GAME-BLOCK
    assert.throws(
      () => validateClipboardPayload(poe1ShareCode),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /POE2-CROSS-GAME-BLOCK/);
        return true;
      },
    );

    // Random sensitive password in clipboard -> POE2-INVALID-CLIPBOARD with ZERO plaintext echo
    const sensitiveClipboard = "MY_BANK_PASSWORD_DO_NOT_ECHO_XYZ999";
    const badRunner: ClipboardExecRunner = () => ({
      status: 0,
      stdout: sensitiveClipboard,
      stderr: "",
    });
    const badRes = await captureCli(["tablet", "inspect", "--clipboard", "--json"], {
      platform: "win32",
      clipboardRunner: badRunner,
    });
    assert.equal(badRes.code, 1);
    assert.equal(badRes.stderr, "");
    assert.equal(
      badRes.stdout.includes(sensitiveClipboard),
      false,
      "MUST NEVER echo clipboard plaintext in JSON error",
    );
    assert.equal(
      badRes.stdout.includes("MY_BANK"),
      false,
      "MUST NEVER echo clipboard prefix snippets",
    );
    const badEnv = CliErrorEnvelopeSchema.parse(JSON.parse(badRes.stdout));
    assert.equal(badEnv.code, "POE2-INVALID-CLIPBOARD");

    // Valid tablet in clipboard succeeds end-to-end via CLI
    const okRunner: ClipboardExecRunner = () => ({
      status: 0,
      stdout: SAMPLE_TABLET_TEXT,
      stderr: "",
    });
    const okRes = await captureCli(["tablet", "inspect", "--clipboard", "--json"], {
      platform: "win32",
      clipboardRunner: okRunner,
    });
    assert.equal(okRes.code, 0, okRes.stdout);
    const parsedOk: unknown = JSON.parse(okRes.stdout);
    assert.equal(Reflect.get(Object(parsedOk), "canonicalBase"), "Breach Tablet");
    assert.equal(Reflect.get(Object(parsedOk), "verdict"), "UPGRADE_CANDIDATE");

    // @file and '-' stdin resolution work cleanly
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-input-"));
    try {
      const fpath = path.join(tmpDir, "tablet.txt");
      fs.writeFileSync(fpath, SAMPLE_TABLET_TEXT, "utf8");
      const fromAt = resolveCliInput({ inline: `@${fpath}` });
      assert.equal(fromAt.content, SAMPLE_TABLET_TEXT);
      const fromStdin = resolveCliInput({
        inline: "-",
        io: { stdout: () => {}, stderr: () => {}, readStdin: () => SAMPLE_TABLET_TEXT },
      });
      assert.equal(fromStdin.sourceLabel, "stdin");
      assert.equal(fromStdin.content, SAMPLE_TABLET_TEXT);

      // --offline CLI flag blocks poe.ninja import and load --clipboard even when POB2_OFFLINE is unset
      const offlineImport = await captureCli(
        [
          "--offline",
          "import",
          "https://poe.ninja/poe2/profile/jarovva-5539/forbiddenrites/character/demonszkieletor",
          "--json",
        ],
        { env: { POB2_NO_CHANGELOG_NOTICE: "1" }, runtimeDir: tmpDir },
      );
      assert.equal(offlineImport.code, 1);
      assert.equal(
        CliErrorEnvelopeSchema.parse(JSON.parse(offlineImport.stdout)).code,
        "POE2-OFFLINE-BLOCKED",
      );

      const clipboardNinjaUrl =
        "https://poe2.ninja/profile/jarovva-5539/forbiddenrites/character/demonszkieletor";
      const offlineLoadClip = await captureCli(["--offline", "load", "--clipboard", "--json"], {
        platform: "win32",
        clipboardRunner: () => ({ status: 0, stdout: clipboardNinjaUrl, stderr: "" }),
        env: { POB2_NO_CHANGELOG_NOTICE: "1" },
        runtimeDir: tmpDir,
      });
      assert.equal(offlineLoadClip.code, 1);
      assert.equal(
        CliErrorEnvelopeSchema.parse(JSON.parse(offlineLoadClip.stdout)).code,
        "POE2-OFFLINE-BLOCKED",
      );
      assert.equal(
        offlineLoadClip.stdout.includes("jarovva-5539"),
        false,
        "offline clipboard load must not echo clipboard URL",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("redacts Solved Exile clipboard errors and enforces load pre-resolution gates", async () => {
    const solvedExileProfileSecret = "SECRET_SE_HANDLE_CANARY_99";
    const seProfileRunner: ClipboardExecRunner = () => ({
      status: 0,
      stdout: `https://solvedexile.com/u/${solvedExileProfileSecret}`,
      stderr: "",
    });
    const seProfileRes = await captureCli(["load", "--clipboard", "--json"], {
      platform: "win32",
      clipboardRunner: seProfileRunner,
    });
    assert.equal(seProfileRes.code, 1);
    assert.equal(
      seProfileRes.stdout.includes(solvedExileProfileSecret),
      false,
      "must NOT echo Solved Exile clipboard URL handle",
    );
    const seProfileEnv = CliErrorEnvelopeSchema.parse(JSON.parse(seProfileRes.stdout));
    assert.equal(seProfileEnv.code, "POE2-IMPORT-ERROR");
    assert.equal(seProfileEnv.details?.reason, "solvedexile_profile_page_unsupported");
    assert.ok(seProfileEnv.error.includes("/u/<handle>/<slug>"));

    const solvedExileApiSecret = "SECRET_SE_API_TOKEN_88";
    const seApiRunner: ClipboardExecRunner = () => ({
      status: 0,
      stdout: `https://app.solvedexile.com/api/builds/${solvedExileApiSecret}`,
      stderr: "",
    });
    const seApiRes = await captureCli(["load", "--clipboard", "--json"], {
      platform: "win32",
      clipboardRunner: seApiRunner,
    });
    assert.equal(seApiRes.code, 1);
    assert.equal(
      seApiRes.stdout.includes(solvedExileApiSecret),
      false,
      "must NOT echo Solved Exile clipboard /api/ URL",
    );
    const seApiEnv = CliErrorEnvelopeSchema.parse(JSON.parse(seApiRes.stdout));
    assert.equal(seApiEnv.code, "POE2-IMPORT-ERROR");
    assert.equal(seApiEnv.details?.reason, "solvedexile_unsupported_url");

    const loadOfflineRes = await captureCli([
      "load",
      "--offline",
      "https://app.solvedexile.com/b/9p9gqfa",
      "--json",
    ]);
    assert.equal(loadOfflineRes.code, 1);
    assert.equal(
      CliErrorEnvelopeSchema.parse(JSON.parse(loadOfflineRes.stdout)).code,
      "POE2-OFFLINE-BLOCKED",
    );

    const loadProfileRes = await captureCli(["load", "https://solvedexile.com/u/zamo", "--json"]);
    assert.equal(loadProfileRes.code, 1);
    const loadProfileEnv = CliErrorEnvelopeSchema.parse(JSON.parse(loadProfileRes.stdout));
    assert.equal(loadProfileEnv.code, "POE2-IMPORT-ERROR");
    assert.equal(loadProfileEnv.details?.reason, "solvedexile_profile_page_unsupported");

    // `pob2 import --clipboard --json` also redacts Solved Exile profile URL handle
    const importProfileSecret = "SECRET_IMPORT_HANDLE_77";
    const importProfileRes = await captureCli(["import", "--clipboard", "--json"], {
      platform: "win32",
      clipboardRunner: () => ({
        status: 0,
        stdout: `https://solvedexile.com/u/${importProfileSecret}`,
        stderr: "",
      }),
    });
    assert.equal(importProfileRes.code, 1);
    assert.equal(importProfileRes.stdout.includes(importProfileSecret), false);
    const importProfileEnv = CliErrorEnvelopeSchema.parse(JSON.parse(importProfileRes.stdout));
    assert.equal(importProfileEnv.details?.reason, "solvedexile_profile_page_unsupported");

    // Solved Exile fetch/payload errors (404, 403, 500, missing payload) redact canary handle/slug and details.url
    const canaryHandle = "CANARY_CLIP_HANDLE_404";
    const canarySlug = "CANARY_CLIP_SLUG_500";
    const canaryUrl = `https://app.solvedexile.com/u/${canaryHandle}/${canarySlug}`;
    const resolveHost = async () => ["93.184.216.34"];
    const fetchCases: ReadonlyArray<readonly [number, string, string]> = [
      [404, "not found", "solvedexile_not_found"],
      [403, "blocked", "solvedexile_fetch_blocked"],
      [500, "internal error", "solvedexile_http_error"],
      [200, "<!doctype html><html><body>SPA shell</body></html>", "solvedexile_payload_missing"],
    ];

    for (const [status, body, expectedReason] of fetchCases) {
      const client = createNetHttpClient({
        offline: false,
        transport: async () => ({ status, headers: {}, body: Buffer.from(body, "utf8") }),
      });
      let caught: unknown;
      try {
        await resolvePoe2BuildSource(canaryUrl, { client, resolveHost });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof AppError);
      const sanitized = sanitizeClipboardBuildImportError(caught);
      let jsonOut = "";
      emitCliError(sanitized, {
        flags: parseGlobalArgs(["--json"]).flags,
        io: {
          stdout: (s) => {
            jsonOut += s;
          },
          stderr: () => {},
        },
      });
      assert.equal(jsonOut.includes(canaryHandle), false, `status=${status} echoed handle`);
      assert.equal(jsonOut.includes(canarySlug), false, `status=${status} echoed slug`);
      const env = CliErrorEnvelopeSchema.parse(JSON.parse(jsonOut));
      assert.equal(env.code, "POE2-IMPORT-ERROR");
      assert.equal(env.details?.reason, expectedReason);
      assert.equal(env.details?.url, undefined, `status=${status} leaked details.url`);
      if (status !== 200) {
        assert.equal(env.details?.status, status);
      }
    }
  });
});

describe("#TG-TS5 pob2 setup offline skill deployment", () => {
  it("defaults to workspace-only (home untouched), deploys all 4 dirs on --all and keeps a differing global file under the runtime dir", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-setup-test-"));
    const workspaceDir = path.join(tmpRoot, "ws");
    const homeDir = path.join(tmpRoot, "home");
    const runtimeDir = path.join(tmpRoot, "runtime");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });

    try {
      // 1. Default setup is workspace-only (home dirs untouched)
      const res = await captureCli(["setup", "--workspace", workspaceDir, "--json"], {
        homeDir,
        runtimeDir,
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(res.code, 0, res.stdout + res.stderr);
      const parsed: unknown = JSON.parse(res.stdout);
      assert.equal(Reflect.get(Object(parsed), "ok"), true);
      assert.equal(Reflect.get(Object(parsed), "game"), "poe2");
      assert.equal(Reflect.get(Object(parsed), "ssotAssetsReady"), true);

      const wsDirs = [
        path.join(workspaceDir, ".claude", "skills", "pob2"),
        path.join(workspaceDir, ".dsh", "skills", "pob2"),
        path.join(workspaceDir, ".agents", "skills", "pob2"),
      ];
      const homeDirs = [
        path.join(homeDir, ".claude", "skills", "pob2"),
        path.join(homeDir, ".dsh", "skills", "pob2"),
        path.join(homeDir, ".agents", "skills", "pob2"),
      ];
      const expectedFiles = [
        "SKILL.md",
        path.join("references", "audit-and-whatif.md"),
        path.join("references", "craft-and-items.md"),
        path.join("references", "trade-and-tablets.md"),
      ];

      for (const dir of wsDirs) {
        for (const rel of expectedFiles) {
          const full = path.join(dir, rel);
          assert.ok(fs.existsSync(full), `expected deployed workspace skill file: ${full}`);
          assert.ok(fs.readFileSync(full, "utf8").length > 20);
        }
      }
      for (const dir of homeDirs) {
        assert.equal(fs.existsSync(dir), false, `default setup must not touch global dir: ${dir}`);
      }

      // 2. Pre-seed a differing global SKILL.md, then run `setup --all`: the copy goes to
      // <runtime>/backups/skills/, and nothing new appears beside the skill files.
      const existingGlobalSkill = path.join(homeDir, ".agents", "skills", "pob2", "SKILL.md");
      fs.mkdirSync(path.dirname(existingGlobalSkill), { recursive: true });
      fs.writeFileSync(existingGlobalSkill, "# custom user skill v0\n", "utf8");

      const allRes = await captureCli(["setup", "--workspace", workspaceDir, "--all", "--json"], {
        homeDir,
        runtimeDir,
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(allRes.code, 0, allRes.stdout + allRes.stderr);
      const allObj: unknown = JSON.parse(allRes.stdout);
      const backedUp = Reflect.get(Object(allObj), "backedUpFiles");
      assert.ok(Array.isArray(backedUp), "expected backedUpFiles array on --all overwrite");
      assert.equal(backedUp.length, 1, JSON.stringify(backedUp));
      const backupPath = String(backedUp[0]);
      assert.ok(
        backupPath.startsWith(path.join(runtimeDir, "backups", "skills") + path.sep),
        backupPath,
      );
      assert.ok(backupPath.endsWith(path.join("global-agents", "SKILL.md")), backupPath);
      assert.equal(fs.readFileSync(backupPath, "utf8"), "# custom user skill v0\n");
      assert.equal(fs.existsSync(`${existingGlobalSkill}.bak`), false);

      for (const dir of [...wsDirs, ...homeDirs]) {
        for (const rel of expectedFiles) {
          const full = path.join(dir, rel);
          assert.ok(fs.existsSync(full), `expected deployed skill file: ${full}`);
          assert.ok(fs.readFileSync(full, "utf8").length > 20);
        }
      }

      // #TG-L1b: enforce SKILL.md simulated CRLF byte budget (<=6500 B), line limits, and empirical guardrails
      const skillText = fs.readFileSync(
        path.join(workspaceDir, ".agents", "skills", "pob2", "SKILL.md"),
        "utf8",
      );
      const lfText = skillText.replace(/\r\n/g, "\n");
      const crlfBytes = Buffer.byteLength(lfText.replace(/\n/g, "\r\n"), "utf8");
      const skillLines = lfText.replace(/\n$/, "").split("\n");
      assert.ok(Buffer.byteLength(lfText, "utf8") <= 6250, `SKILL.md LF bytes exceeded 6250`);
      assert.ok(crlfBytes <= 6500, `SKILL.md simulated CRLF bytes ${crlfBytes} > 6500`);
      assert.ok(skillLines.length <= 160, `SKILL.md line count ${skillLines.length} > 160`);
      for (let i = 0; i < skillLines.length; i += 1) {
        const lineLen = Array.from(skillLines[i] ?? "").length;
        assert.ok(lineLen <= 220, `SKILL.md line ${i + 1} length ${lineLen} > 220 codepoints`);
      }
      for (const token of [
        "--clipboard",
        "POB2_RUNTIME_DIR",
        "POE2-RUNTIME-DIR-PERMISSION",
        "[PoB2未模拟]",
        "restoreFallback",
        "POE2-NO-OP",
        "POE2-UNKNOWN-BASE",
        "POE2-CROSS-GAME-BLOCK",
        "Cookbook 投稿触发",
        "references/knowledge-and-verify.md",
        "pob2 cookbook draft",
        "pob2 load <src> --card vet|self-fix [--card-format md|qq]",
      ]) {
        assert.ok(skillText.includes(token), `SKILL.md missing guardrail token: ${token}`);
      }

      // --workspace-only vs --global-only conflict fails fast with exit 1
      const conflict = await captureCli(["setup", "--workspace-only", "--global-only", "--json"], {
        homeDir,
        runtimeDir,
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(conflict.code, 1);
      assert.equal(
        CliErrorEnvelopeSchema.parse(JSON.parse(conflict.stdout)).code,
        "POE2-INVALID-ARGS",
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("checks every target before the first write, so an unsafe later target deploys nothing", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-setup-unsafe-"));
    const workspaceDir = path.join(tmpRoot, "ws");
    const homeDir = path.join(tmpRoot, "home");
    const runtimeDir = path.join(tmpRoot, "runtime");
    fs.mkdirSync(workspaceDir, { recursive: true });
    // The last global target is the unsafe one: a regular file where its parent directory
    // belongs. It needs no symlink privilege, so the case is the same on every platform.
    fs.mkdirSync(path.join(homeDir, ".agents"), { recursive: true });
    fs.writeFileSync(path.join(homeDir, ".agents", "skills"), "not a directory\n", "utf8");

    try {
      const res = await captureCli(["setup", "--workspace", workspaceDir, "--all", "--json"], {
        homeDir,
        runtimeDir,
        env: { POB2_RUNTIME_DIR: runtimeDir },
      });
      assert.equal(res.code, 1, res.stdout + res.stderr);
      const envelope = CliErrorEnvelopeSchema.parse(JSON.parse(res.stdout));
      assert.equal(envelope.code, "POE2-INVALID-ARGS");
      assert.match(envelope.error, /non-directory path/);

      assert.deepEqual(fs.readdirSync(workspaceDir), [], "no workspace target may be written");
      assert.deepEqual(fs.readdirSync(homeDir), [".agents"], "no global target may be written");
      assert.deepEqual(fs.readdirSync(path.join(homeDir, ".agents")), ["skills"]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
