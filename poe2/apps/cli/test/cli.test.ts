// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  countCodepoints,
  DEFAULT_HIGH_WATER_PREVIEW_CHARS,
  escapeRegExp,
  OUTPUT_HIGH_WATER_CHARS,
  sliceCodepoints,
} from "@pob4agents/core";
import { findUpDir } from "@pob4agents/lua-bridge";
import {
  CLI_VERSION,
  createDefaultCommandRegistry,
  emitCommandOutput,
  emitPlainText,
  runCli,
} from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

describe("@pob4agents/pob2-cli unified CLI kernel", () => {
  it("lists every command under a help group and refuses a second registration", () => {
    const registry = createDefaultCommandRegistry();
    const help = registry.formatFullHelp(CLI_VERSION);
    assert.doesNotMatch(help, /Other Commands:/);
    const first = registry.list(true)[0];
    assert.ok(first !== undefined);
    assert.throws(() => registry.register(first), /registered twice/);
  });

  it("documents every command and subcommand in docs/guides/commands.md", () => {
    const root = findUpDir("pnpm-workspace.yaml");
    assert.ok(root !== undefined);
    const lines = fs
      .readFileSync(path.join(root, "docs", "guides", "commands.md"), "utf8")
      // A Windows checkout may have CRLF, and `.` in the usage regex stops at `\r`.
      .split(/\r?\n/);
    // A command is listed as `pob2 <name> ...`, also after `| ` (`pob2 undo | pob2 redo`); a
    // subcommand is any word of the usage before its flags (`data gem|unique`, `tree [inspect]`).
    const usages = (name: string): string[] => {
      const re = new RegExp(`(?:^|\\| )pob2 ${escapeRegExp(name)}(?=\\s|$)(.*)$`);
      return lines.flatMap((line) => {
        const rest = re.exec(line)?.[1];
        return rest === undefined ? [] : [rest.split(/\s(?:--|#|\|\s+pob2\s)/)[0] ?? ""];
      });
    };
    const missing: string[] = [];
    for (const command of createDefaultCommandRegistry().list(false)) {
      const found = usages(command.name);
      if (found.length === 0) missing.push(command.name);
      for (const sub of command.subcommands ?? []) {
        if (!found.some((usage) => usage.split(/[\s|[\]]+/).includes(sub.name))) {
          missing.push(`${command.name} ${sub.name}`);
        }
      }
    }
    assert.deepEqual(missing, []);
  });

  it("documents every flag a command parses in docs/guides", () => {
    const root = findUpDir("pnpm-workspace.yaml");
    assert.ok(root !== undefined);
    const guidesDir = path.join(root, "docs", "guides");
    const guides = fs
      .readdirSync(guidesDir)
      .filter((name) => name.endsWith(".md"))
      .map((name) => fs.readFileSync(path.join(guidesDir, name), "utf8"))
      .join("\n");
    // Never advertised. `serve` accepts three for scripts written against the Python CLI
    // (--pob-dir is --engine-dir, --foreground is serve's default, --skip-update-check does
    // nothing); --gem only names the old flat `what-if` syntax in its migration error.
    const compatOnly = new Set(["--pob-dir", "--foreground", "--skip-update-check", "--gem"]);
    const flags = new Set<string>();
    const commandsDir = path.join(root, "apps", "cli", "src", "cli", "commands");
    for (const entry of fs.readdirSync(commandsDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const source = fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8");
      for (const match of source.matchAll(/"(--[a-z][a-z0-9-]*)"/g)) {
        if (match[1] !== undefined) flags.add(match[1]);
      }
    }
    assert.ok(flags.size > 100, `found only ${flags.size} flags; the scan is broken`);
    const undocumented = [...flags]
      .filter((flag) => !compatOnly.has(flag))
      .filter((flag) => !new RegExp(`${escapeRegExp(flag)}(?![a-z0-9-])`).test(guides))
      .sort();
    assert.deepEqual(undocumented, []);
  });

  it("refuses positional arguments a command does not read instead of dropping them", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-positional-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: runtimeDir,
        POB2_OFFLINE: "1",
        POB2_NO_CHANGELOG_NOTICE: "1",
      };
      const stray = await captureCli(
        ["craft", "plan", "--base", "Sapphire", "Ring", "--want", "Cold Resistance", "--json"],
        { env },
      );
      assert.equal(stray.code, 1, stray.stdout + stray.stderr);
      assert.match(
        stray.stdout + stray.stderr,
        /'craft plan' takes no positional arguments; got: Ring/,
      );

      const tooMany = await captureCli(["lang", "zh-CN", "en", "--json"], { env });
      assert.equal(tooMany.code, 1, tooMany.stdout + tooMany.stderr);
      assert.match(tooMany.stdout + tooMany.stderr, /takes at most 1 positional argument;/);

      // A pasted build is never echoed back, whichever check rejects it first.
      const pasted = `CANARY${"x".repeat(5_000)}`;
      for (const argv of [
        ["load", pasted, "extra", "--json"],
        ["summary", pasted, "--json"],
        ["craft", "inspect", "--json", `--${pasted}`],
        [pasted, "--json"],
        ["craft", pasted, "--json"],
        ["data", pasted, "--json"],
        ["help", pasted, "--json"],
        ["item", "inspect", "--ilvl", pasted, "--json"],
        ["what-if", "skill", "--gem-group", "1", `--gem-enabled=${pasted}`, "--json"],
        ["what-if", "set", "--item-set", pasted, "--json"],
        ["what-if", "set", "--spec-id", pasted, "--json"],
        ["what-if", "set", "--list", "--item-set", "2", "--json"],
        ["what-if", pasted, "--json"],
        ["changelog", pasted, "--json"],
        ["changelog", "--lang", pasted, "--json"],
        ["changelog", "--limit", pasted, "--json"],
        ["changelog", "--since", pasted, "--json"],
        ["relic", "plan", "--currency", pasted, "--json"],
        ["relic", "plan", "--shape", pasted, "--json"],
        ["relic", "plan", "--pool", pasted, "--json"],
        ["trade", "price", "--currency", pasted, "--json"],
        ["trade", "shopping-list", "--focus", pasted, "--json"],
        ["craft", "odds", "--base", "Sapphire Ring", "--want", "Life", "--realm", pasted, "--json"],
        ["craft", "odds", "--base", pasted, "--want", "Life", "--json"],
        ["craft", "odds", "--base", `Vaal Regalia ${pasted}`, "--want", "Life", "--json"],
        ["craft", "odds", "--base", "Sapphire Ring", "--want", pasted, "--json"],
        ["export", "--format", pasted, "--json"],
        ["rune", "inspect", pasted, "--json"],
        ["lang", pasted, "--json"],
        ["summary", "--target", pasted, "--json"],
        ["item", "inspect", "--slot", pasted, "--json"],
        ["instill", "lookup", "--emotions", `${pasted},Ire,Guilt`, "--json"],
        ["regex", "waystone", "--avoid", pasted, "--json"],
        ["regex", "waystone", "--realm", pasted, "--json"],
        ["tablet", "plan", "--strategy", pasted, "--json"],
        ["tablet", "regex", "--strategy", "breach", "--preset", pasted, "--json"],
        ["load", "--file", pasted, "--json"],
        ["fix-gaps", "--build-summary", pasted, "--json"],
        ["fix-gaps", "--build", `${pasted}=`, "--json"],
        ["tablet", "plan", "--strategy", "breach", "--build", `${pasted}=`, "--json"],
        ["bootstrap", "--source", pasted, "--json"],
        ["bootstrap", "--proxy", pasted, "--json"],
        ["bootstrap", "--from-dir", pasted, "--json"],
        ["bootstrap", "--engine-ref", pasted, "--json"],
        ["update", "--engine-ref", pasted, "--json"],
        ["version", "--fields", pasted, "--json"],
        ["about", "--section", pasted, "--json"],
        ["craft", "odds", "--base", "Sapphire Ring", "--want", "Life", "--lever", pasted, "--json"],
      ]) {
        const res = await captureCli(argv, { env, cwd: runtimeDir });
        assert.equal(res.code, 1, argv.slice(0, 3).join(" "));
        assert.doesNotMatch(res.stdout + res.stderr, /canary/i, argv.slice(0, 3).join(" "));
      }
      // Not exit 1, but the same promise: an OS error on the path, no-match replies.
      for (const [argv, code] of [
        [["setup", "--workspace", pasted, "--json"], 5],
        [["instill", "lookup", pasted, "--json"], 0],
        [["data", "base", `Expert ${pasted}`], 0],
      ] as const) {
        const res = await captureCli(argv, { env, cwd: runtimeDir });
        assert.equal(res.code, code, argv.slice(0, 3).join(" "));
        assert.doesNotMatch(res.stdout + res.stderr, /canary/i, argv.slice(0, 3).join(" "));
      }
      // A short value is still repeated as given.
      const shortFormat = await captureCli(["export", "--format", "yaml", "--json"], { env });
      assert.match(shortFormat.stdout + shortFormat.stderr, /Unsupported --format 'yaml'/);
      // A URL or mod name someone must fix stays readable past echoArg's 40 characters.
      const mirror = "https://mirror.ghproxy.example.com/https://github.com?x=1";
      const badMirror = await captureCli(["bootstrap", "--mirror", mirror, "--json"], { env });
      assert.ok(badMirror.stdout.includes(mirror), badMirror.stdout);
      // The odds input is read before its base is checked.
      const oddsOrder = await captureCli(
        [
          "craft",
          "odds",
          "--base",
          "NotABase",
          "--want",
          "Life",
          "--file",
          "missing.txt",
          "--json",
        ],
        { env, cwd: runtimeDir },
      );
      assert.match(oddsOrder.stdout, /Input file not found/);

      const query = await captureCli(["rune", "inspect", "Iron", "Rune", "--json"], { env });
      assert.doesNotMatch(query.stdout + query.stderr, /positional/);
    } finally {
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("prints help, help --brief, version, about (GPL-3.0-only & poe2brain), and lang", async () => {
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-core-"));
    try {
      const env = {
        POB2_RUNTIME_DIR: tmpRuntime,
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_NO_SKILL_SYNC: "1",
      };

      const help = await captureCli(["--help"], { env });
      assert.equal(help.code, 0);
      assert.match(help.stdout, /Usage:/);

      const brief = await captureCli(["help", "--brief"], { env });
      assert.equal(brief.code, 0);
      assert.match(brief.stdout, /tablet plan/);
      assert.match(brief.stdout, /craft sweetspot/);

      const verText = await captureCli(["--version"], { env });
      assert.equal(verText.code, 0);
      assert.equal(verText.stdout.trim(), `pob2 ${CLI_VERSION} (poe2)`);

      const verShort = await captureCli(["-V", "--json"], { env });
      assert.equal(verShort.code, 0);
      const verJson: unknown = JSON.parse(verShort.stdout);
      assert.ok(
        typeof verJson === "object" &&
          verJson !== null &&
          Reflect.get(verJson, "ok") === true &&
          Reflect.get(verJson, "game") === "poe2" &&
          Reflect.get(verJson, "name") === "pob2" &&
          Reflect.get(verJson, "version") === CLI_VERSION,
      );

      const about = await captureCli(["about", "--json"], { env });
      assert.equal(about.code, 0);
      assert.match(about.stdout, /GPL-3\.0-only/);
      assert.match(about.stdout, /poe2brain/i);

      const setLang = await captureCli(["lang", "zh-TW", "--json"], { env });
      assert.equal(setLang.code, 0);
      const langJson: unknown = JSON.parse(setLang.stdout);
      assert.equal(Reflect.get(Object(langJson), "lang"), "zh-TW");

      const getLang = await captureCli(["lang", "--json"], { env });
      assert.equal(getLang.code, 0);
      assert.equal(Reflect.get(Object(JSON.parse(getLang.stdout)), "lang"), "zh-TW");
    } finally {
      fs.rmSync(tmpRuntime, { recursive: true, force: true });
    }
  });

  it("supports --fields, --section, --compact, --out, and fails fast with POE2-INVALID-FIELD exit 1", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-proj-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      const validProj = await captureCli(
        ["about", "--json", "--compact", "--fields", "license,cli"],
        { env },
      );
      assert.equal(validProj.code, 0);
      assert.equal(
        validProj.stdout.trim().includes("\n"),
        false,
        "compact JSON must be single-line",
      );
      const parsed: unknown = JSON.parse(validProj.stdout);
      assert.equal(Reflect.get(Object(parsed), "ok"), true);
      assert.equal(Reflect.get(Object(parsed), "game"), "poe2");
      assert.equal(Reflect.get(Object(parsed), "license"), "GPL-3.0-only");
      assert.equal(Reflect.get(Object(parsed), "cli"), "pob2");
      assert.equal(Reflect.get(Object(parsed), "runtimeDir"), undefined);

      const invalidProj = await captureCli(["about", "--json", "--fields", "does.not.exist"], {
        env,
      });
      assert.equal(invalidProj.code, 1);
      assert.equal(invalidProj.stderr, "");
      const errEnv = CliErrorEnvelopeSchema.parse(JSON.parse(invalidProj.stdout));
      assert.equal(errEnv.code, "POE2-INVALID-FIELD");
      assert.equal(errEnv.errorKind, "InvalidField");

      const invalidSec = await captureCli(["about", "--json", "--section", "nonexistent_sec"], {
        env,
      });
      assert.equal(invalidSec.code, 1);
      const secErr = CliErrorEnvelopeSchema.parse(JSON.parse(invalidSec.stdout));
      assert.equal(secErr.code, "POE2-INVALID-SECTION");

      const outFile = path.join(tmpDir, "out.json");
      const outRes = await captureCli(["--version", "--json", "--out", outFile], { env });
      assert.equal(outRes.code, 0);
      assert.equal(outRes.stdout, "");
      assert.match(outRes.stderr, /Wrote/);
      const fileJson: unknown = JSON.parse(fs.readFileSync(outFile, "utf8"));
      assert.equal(Reflect.get(Object(fileJson), "version"), CLI_VERSION);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks forbidden --cookie / --poesessid / --status flags and redacts secrets including :notaport", async () => {
    const cookieRes = await captureCli(["about", "--cookie", "POESESSID=SuperSecret123", "--json"]);
    assert.equal(cookieRes.code, 1);
    assert.equal(cookieRes.stderr, "");
    assert.equal(cookieRes.stdout.includes("SuperSecret123"), false);
    const cookieErr = CliErrorEnvelopeSchema.parse(JSON.parse(cookieRes.stdout));
    assert.equal(cookieErr.code, "POE2-COOKIE-LEAK-BLOCK");

    const statusFlagRes = await captureCli(["tablet", "plan", "--status", "online", "--json"]);
    assert.equal(statusFlagRes.code, 1);
    const statusErr = CliErrorEnvelopeSchema.parse(JSON.parse(statusFlagRes.stdout));
    assert.equal(statusErr.code, "POE2-INVALID-ARGS");

    // Malformed proxy port + cookie secret passed in unknown command must be redacted without
    // throwing TypeError; kept under the echo limit so the error still repeats it.
    const leakProbe = await captureCli(["http://a:TopSecret@p:x/POESESSID=dead9", "--json"]);
    assert.equal(leakProbe.code, 1);
    assert.equal(leakProbe.stdout.includes("TopSecret"), false);
    assert.equal(leakProbe.stdout.includes("dead9"), false);
    assert.match(leakProbe.stdout, /\*\*\*@/);
    assert.match(leakProbe.stdout, /POESESSID=<REDACTED>/);
  });

  it("enforces #TG-TS4 stateless 16,000-codepoint text valve on stdout only while keeping --out and --json untouched with zero auto spill", async () => {
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-valve-"));
    const tmpExport = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-out-"));
    try {
      const registry = createDefaultCommandRegistry();
      const atLimitText = "测🔥".repeat(OUTPUT_HIGH_WATER_CHARS / 2);
      const overLimitText = `${atLimitText}字`;
      registry.register({
        name: "_test-at-limit",
        summary: "Test exact high-water boundary",
        usage: "",
        hidden: true,
        handler: (ctx) => emitCommandOutput(ctx, { atLimitText }, atLimitText),
      });
      registry.register({
        name: "_test-over-limit",
        summary: "Test over high-water boundary",
        usage: "",
        hidden: true,
        handler: (ctx) => emitCommandOutput(ctx, { overLimitText }, overLimitText),
      });
      registry.register({
        name: "_test-plain-over",
        summary: "Test plain text over high-water boundary",
        usage: "",
        hidden: true,
        handler: (ctx) => emitPlainText(ctx, overLimitText),
      });

      const env = {
        POB2_RUNTIME_DIR: tmpRuntime,
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_NO_SKILL_SYNC: "1",
      };

      // Exact 16,000 codepoints passes through unaltered
      let atLimitOut = "";
      const atCode = await runCli(
        ["_test-at-limit"],
        {
          stdout: (c) => {
            atLimitOut += c;
          },
          stderr: () => {},
        },
        { env },
        registry,
      );
      assert.equal(atCode, 0);
      assert.equal(atLimitOut.includes("[POE2-OUTPUT-VALVE]"), false);
      assert.equal(atLimitOut.trimEnd(), atLimitText);

      // 16,001 codepoints to stdout triggers bounded preview without splitting surrogate pairs or spilling files
      let overOut = "";
      const overCode = await runCli(
        ["_test-over-limit"],
        {
          stdout: (c) => {
            overOut += c;
          },
          stderr: () => {},
        },
        { env },
        registry,
      );
      assert.equal(overCode, 0);
      const expectedHeader = `[POE2-OUTPUT-VALVE] Human-readable output (${OUTPUT_HIGH_WATER_CHARS + 1} chars) exceeded the ${OUTPUT_HIGH_WATER_CHARS}-char high-water limit.`;
      assert.ok(overOut.startsWith(`${expectedHeader}\n`));
      assert.ok(overOut.includes("--limit"));
      assert.ok(overOut.includes("--out <file>"));
      const previewMarker = "\n--- Preview ---\n";
      const omittedMarker = `\n... [omitted ${OUTPUT_HIGH_WATER_CHARS + 1 - DEFAULT_HIGH_WATER_PREVIEW_CHARS} chars;`;
      const previewStart = overOut.indexOf(previewMarker);
      const previewEnd = overOut.indexOf(omittedMarker);
      assert.ok(previewStart > 0 && previewEnd > previewStart, overOut.slice(0, 300));
      const previewBody = overOut.slice(previewStart + previewMarker.length, previewEnd);
      assert.equal(countCodepoints(previewBody), DEFAULT_HIGH_WATER_PREVIEW_CHARS);
      assert.equal(
        previewBody,
        sliceCodepoints(overLimitText, DEFAULT_HIGH_WATER_PREVIEW_CHARS).trimEnd(),
      );
      assert.ok(overOut.length < overLimitText.length);
      assert.equal(overOut.includes("\ufffd"), false);
      assert.equal(
        /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(overOut),
        false,
      );
      assert.deepEqual(
        fs.readdirSync(tmpRuntime),
        [],
        "must write ZERO spill files to runtime dir",
      );

      // Explicit --out writes complete >16,000-codepoint Markdown & plain text untouched (no valve)
      const mdOutFile = path.join(tmpExport, "full.md");
      let mdFileStdout = "";
      let mdFileStderr = "";
      const mdFileCode = await runCli(
        ["_test-over-limit", "--out", mdOutFile],
        {
          stdout: (c) => {
            mdFileStdout += c;
          },
          stderr: (c) => {
            mdFileStderr += c;
          },
        },
        { env },
        registry,
      );
      assert.equal(mdFileCode, 0);
      assert.equal(mdFileStdout, "");
      assert.match(mdFileStderr, /Wrote/);
      const mdWritten = fs.readFileSync(mdOutFile, "utf8");
      assert.equal(mdWritten.includes("[POE2-OUTPUT-VALVE]"), false);
      assert.equal(mdWritten, `${overLimitText}\n`);

      const plainOutFile = path.join(tmpExport, "plain.txt");
      const plainFileCode = await runCli(
        ["_test-plain-over", "-o", plainOutFile],
        { stdout: () => {}, stderr: () => {} },
        { env },
        registry,
      );
      assert.equal(plainFileCode, 0);
      const plainWritten = fs.readFileSync(plainOutFile, "utf8");
      assert.equal(plainWritten.includes("[POE2-OUTPUT-VALVE]"), false);
      assert.equal(plainWritten, `${overLimitText}\n`);

      // --json above 16,000 codepoints is NEVER altered
      let jsonOut = "";
      const jsonCode = await runCli(
        ["_test-over-limit", "--json"],
        {
          stdout: (c) => {
            jsonOut += c;
          },
          stderr: () => {},
        },
        { env },
        registry,
      );
      assert.equal(jsonCode, 0);
      const parsed: unknown = JSON.parse(jsonOut);
      assert.equal(
        Reflect.get(Object(parsed), "overLimitText"),
        overLimitText,
        "--json must NEVER be altered",
      );
    } finally {
      fs.rmSync(tmpRuntime, { recursive: true, force: true });
      fs.rmSync(tmpExport, { recursive: true, force: true });
    }
  });

  it("locates PoE2 SSOT assets and emits CliErrorEnvelope on unknown commands", async () => {
    const res = await captureCli(["assets", "--json"]);
    assert.equal(res.code, 0);
    assert.match(res.stdout, /headless_runner\.lua/);

    const unknown = await captureCli(["nonexistent-cmd", "--json"]);
    assert.equal(unknown.code, 1);
    assert.equal(unknown.stderr, "");
    const parsed = CliErrorEnvelopeSchema.parse(JSON.parse(unknown.stdout));
    assert.equal(parsed.code, "POE2-INVALID-ARGS");
    assert.equal(parsed.game, "poe2");
  });
});
