// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { runCli } from "@pob4agents/pob2-cli";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const OFFLINE = { POB2_OFFLINE: "1" } as const;

function parseEnvelope(stdout: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(stdout);
  assert.ok(isRecord(raw), "expected a JSON object on stdout");
  return raw;
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-output-budget-"));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("--max-output-bytes output budget", () => {
  it("refuses an answer over the budget and names the projection targets", async () => {
    const { code, stdout } = await captureCli(
      ["data", "gem", "Fireball", "--json", "--max-output-bytes", "64"],
      { env: OFFLINE },
    );
    assert.equal(code, 1);
    const envelope = CliErrorEnvelopeSchema.parse(parseEnvelope(stdout));
    assert.equal(envelope.ok, false);
    assert.equal(envelope.code, "POE2-OUTPUT-BUDGET");
    assert.equal(envelope.errorKind, "OutputBudget");
    assert.match(envelope.error, /--max-output-bytes/);
    // The refusal names the top-level keys, so the caller can narrow without a second read.
    assert.ok(envelope.hint?.includes("--section"), "expected a --section hint");
    assert.ok(envelope.hint?.includes("items"), "expected the payload's top-level keys");
  });

  it("writes the answer when it fits the budget and leaves unset behavior untouched", async () => {
    const withBudget = await captureCli(
      ["data", "gem", "Fireball", "--json", "--max-output-bytes", "1048576"],
      { env: OFFLINE },
    );
    const withoutBudget = await captureCli(["data", "gem", "Fireball", "--json"], { env: OFFLINE });
    assert.equal(withBudget.code, 0);
    assert.equal(withBudget.code, withoutBudget.code);
    assert.equal(withBudget.stdout, withoutBudget.stdout);
    const envelope = parseEnvelope(withBudget.stdout);
    assert.equal(envelope.ok, true);
    assert.equal(envelope.game, "poe2");
  });

  it("exempts explicit --out files in both JSON and text modes", async () => {
    await withTempDir(async (dir) => {
      const jsonOut = path.join(dir, "full.json");
      const jsonRes = await captureCli(
        ["data", "gem", "Fireball", "--json", "--out", jsonOut, "--max-output-bytes", "16"],
        { env: OFFLINE, cwd: dir },
      );
      assert.equal(jsonRes.code, 0);
      assert.equal(jsonRes.stdout, "");
      assert.match(jsonRes.stderr, /^Wrote /);
      const writtenJson = fs.readFileSync(jsonOut, "utf8");
      assert.ok(Buffer.byteLength(writtenJson, "utf8") > 16);
      assert.equal(parseEnvelope(writtenJson).ok, true);

      const textOut = path.join(dir, "full.txt");
      const textRes = await captureCli(
        ["data", "gem", "Fireball", "--out", textOut, "--max-output-bytes", "16"],
        { env: OFFLINE, cwd: dir },
      );
      assert.equal(textRes.code, 0);
      assert.equal(textRes.stdout, "");
      assert.match(textRes.stderr, /^Wrote /);
      const writtenText = fs.readFileSync(textOut, "utf8");
      assert.ok(Buffer.byteLength(writtenText, "utf8") > 16);
      assert.match(writtenText, /Fireball/);
    });
  });

  it("enforces exact UTF-8 byte boundaries including multi-byte Chinese text and trailing newline", async () => {
    for (const extraFlags of [["--json"], []] as const) {
      const baseArgs = ["data", "gem", "火球术护甲测试", ...extraFlags];
      const baseline = await captureCli(baseArgs, { env: OFFLINE });
      assert.equal(baseline.code, 0);
      assert.ok(baseline.stdout.endsWith("\n"), "expected trailing newline");
      const exactBytes = Buffer.byteLength(baseline.stdout, "utf8");
      assert.ok(
        exactBytes > baseline.stdout.length,
        "expected multi-byte UTF-8 characters so byte length exceeds UTF-16 length",
      );

      const atCharCount = await captureCli(
        [...baseArgs, "--max-output-bytes", String(baseline.stdout.length)],
        { env: OFFLINE },
      );
      assert.equal(atCharCount.code, 1, "UTF-8 byte length must be enforced, not string length");

      const underByOne = await captureCli(
        [...baseArgs, "--max-output-bytes", String(exactBytes - 1)],
        { env: OFFLINE },
      );
      assert.equal(
        underByOne.code,
        1,
        "N-1 budget must fail because the trailing newline is part of written bytes",
      );
      if (extraFlags.length > 0) {
        const errEnv = CliErrorEnvelopeSchema.parse(parseEnvelope(underByOne.stdout));
        assert.equal(errEnv.code, "POE2-OUTPUT-BUDGET");
        assert.equal(errEnv.errorKind, "OutputBudget");
      } else {
        assert.equal(underByOne.stdout, "");
        assert.match(underByOne.stderr, /POE2-OUTPUT-BUDGET/);
      }

      const exactFit = await captureCli([...baseArgs, "--max-output-bytes", String(exactBytes)], {
        env: OFFLINE,
      });
      assert.equal(exactFit.code, 0);
      assert.equal(exactFit.stdout, baseline.stdout);

      const overByOne = await captureCli(
        [...baseArgs, "--max-output-bytes", String(exactBytes + 1)],
        { env: OFFLINE },
      );
      assert.equal(overByOne.code, 0);
      assert.equal(overByOne.stdout, baseline.stdout);
    }
  });

  it("formats 1025B over 1024B budget unambiguously with exact byte counts", async () => {
    const seed = await captureCli(["data", "gem", "budget_probe_", "--json"], { env: OFFLINE });
    assert.equal(seed.code, 0);
    const seedBytes = Buffer.byteLength(seed.stdout, "utf8");
    assert.ok(seedBytes < 1025, `expected seed output < 1025B, got ${seedBytes}B`);
    const paddedQuery = `budget_probe_${"a".repeat(1025 - seedBytes)}`;

    const exact = await captureCli(["data", "gem", paddedQuery, "--json"], { env: OFFLINE });
    assert.equal(exact.code, 0);
    assert.equal(Buffer.byteLength(exact.stdout, "utf8"), 1025);

    const refused = await captureCli(
      ["data", "gem", paddedQuery, "--json", "--max-output-bytes", "1024"],
      { env: OFFLINE },
    );
    assert.equal(refused.code, 1);
    const envelope = CliErrorEnvelopeSchema.parse(parseEnvelope(refused.stdout));
    assert.equal(envelope.code, "POE2-OUTPUT-BUDGET");
    assert.equal(envelope.errorKind, "OutputBudget");
    assert.ok(envelope.error.includes("1025B"), `expected 1025B in error: ${envelope.error}`);
    assert.ok(envelope.error.includes("1024B"), `expected 1024B in error: ${envelope.error}`);
    assert.doesNotMatch(envelope.error, /\b1KB, over .* \b1KB\b/);
    assert.ok(envelope.hint?.includes("1025B"), "expected 1025B in hint");
    assert.ok(envelope.hint?.includes("1024B"), "expected 1024B in hint");

    const allowed = await captureCli(
      ["data", "gem", paddedQuery, "--json", "--max-output-bytes", "1025"],
      { env: OFFLINE },
    );
    assert.equal(allowed.code, 0);
    assert.equal(allowed.stdout, exact.stdout);
  });

  it("allows an over-budget payload to pass after narrowing with --compact, --section, or --fields", async () => {
    const pretty = await captureCli(["data", "gem", "Fireball", "--json"], { env: OFFLINE });
    const compact = await captureCli(["data", "gem", "Fireball", "--json", "--compact"], {
      env: OFFLINE,
    });
    const bySection = await captureCli(
      ["data", "gem", "Fireball", "--json", "--section", "count"],
      { env: OFFLINE },
    );
    const byFields = await captureCli(
      ["data", "gem", "Fireball", "--json", "--fields", "items.name"],
      { env: OFFLINE },
    );

    const prettyBytes = Buffer.byteLength(pretty.stdout, "utf8");
    const compactBytes = Buffer.byteLength(compact.stdout, "utf8");
    const sectionBytes = Buffer.byteLength(bySection.stdout, "utf8");
    const fieldsBytes = Buffer.byteLength(byFields.stdout, "utf8");

    assert.ok(compactBytes < prettyBytes, "expected --compact to shrink output");
    assert.ok(sectionBytes < prettyBytes, "expected --section to shrink output");
    assert.ok(fieldsBytes < prettyBytes, "expected --fields to shrink output");

    const prettyBlocked = await captureCli(
      ["data", "gem", "Fireball", "--json", "--max-output-bytes", String(compactBytes)],
      { env: OFFLINE },
    );
    assert.equal(prettyBlocked.code, 1);
    assert.equal(
      CliErrorEnvelopeSchema.parse(parseEnvelope(prettyBlocked.stdout)).code,
      "POE2-OUTPUT-BUDGET",
    );

    const compactPassed = await captureCli(
      [
        "data",
        "gem",
        "Fireball",
        "--json",
        "--compact",
        "--max-output-bytes",
        String(compactBytes),
      ],
      { env: OFFLINE },
    );
    assert.equal(compactPassed.code, 0);
    assert.equal(compactPassed.stdout, compact.stdout);

    const sectionPassed = await captureCli(
      [
        "data",
        "gem",
        "Fireball",
        "--json",
        "--section",
        "count",
        "--max-output-bytes",
        String(sectionBytes),
      ],
      { env: OFFLINE },
    );
    assert.equal(sectionPassed.code, 0);
    assert.equal(sectionPassed.stdout, bySection.stdout);

    const fieldsPassed = await captureCli(
      [
        "data",
        "gem",
        "Fireball",
        "--json",
        "--fields",
        "items.name",
        "--max-output-bytes",
        String(fieldsBytes),
      ],
      { env: OFFLINE },
    );
    assert.equal(fieldsPassed.code, 0);
    assert.equal(fieldsPassed.stdout, byFields.stdout);
  });

  it("returns exit code 1 when ground --verify or status exceeds the budget", async () => {
    await withTempDir(async (dir) => {
      const missingEngine = path.join(dir, "missing-engine");

      const groundNormal = await captureCli(
        [
          "ground",
          "armour",
          "--verify",
          "--json",
          "--engine-dir",
          missingEngine,
          "--max-output-bytes",
          "32",
        ],
        { env: OFFLINE, runtimeDir: dir },
      );
      assert.equal(groundNormal.code, 1);
      const groundNormalEnv = CliErrorEnvelopeSchema.parse(parseEnvelope(groundNormal.stdout));
      assert.equal(groundNormalEnv.code, "POE2-OUTPUT-BUDGET");
      assert.equal(groundNormalEnv.errorKind, "OutputBudget");

      const groundStrict = await captureCli(
        [
          "ground",
          "armour",
          "--verify",
          "--strict",
          "--json",
          "--engine-dir",
          missingEngine,
          "--max-output-bytes",
          "32",
        ],
        { env: OFFLINE, runtimeDir: dir },
      );
      assert.equal(groundStrict.code, 1);
      const groundStrictEnv = CliErrorEnvelopeSchema.parse(parseEnvelope(groundStrict.stdout));
      assert.equal(groundStrictEnv.code, "POE2-OUTPUT-BUDGET");

      const statusJson = await captureCli(
        ["status", "--no-start", "--json", "--max-output-bytes", "32"],
        { env: OFFLINE, runtimeDir: dir },
      );
      assert.equal(statusJson.code, 1);
      const statusEnv = CliErrorEnvelopeSchema.parse(parseEnvelope(statusJson.stdout));
      assert.equal(statusEnv.code, "POE2-OUTPUT-BUDGET");
      assert.equal(statusEnv.errorKind, "OutputBudget");

      const statusText = await captureCli(["status", "--no-start", "--max-output-bytes", "16"], {
        env: OFFLINE,
        runtimeDir: dir,
      });
      assert.equal(statusText.code, 1);
      assert.equal(statusText.stdout, "");
      assert.match(statusText.stderr, /POE2-OUTPUT-BUDGET/);
    });
  });

  it("enforces budgets on help, --help, no-arg help, and --version through default runCli", async () => {
    for (const helpArgv of [
      ["help", "--max-output-bytes", "32"],
      ["--help", "--max-output-bytes", "32"],
      ["--max-output-bytes", "32"],
    ] as const) {
      const res = await captureCli(helpArgv, { env: OFFLINE });
      assert.equal(res.code, 1, `expected budget refusal for ${helpArgv.join(" ")}`);
      assert.equal(res.stdout, "");
      assert.match(res.stderr, /POE2-OUTPUT-BUDGET/);
      assert.match(res.stderr, /--section/);
    }

    const helpJson = await captureCli(["--help", "--json", "--max-output-bytes", "32"], {
      env: OFFLINE,
    });
    assert.equal(helpJson.code, 1);
    const helpJsonEnv = CliErrorEnvelopeSchema.parse(parseEnvelope(helpJson.stdout));
    assert.equal(helpJsonEnv.code, "POE2-OUTPUT-BUDGET");

    await withTempDir(async (dir) => {
      const helpOut = path.join(dir, "help.txt");
      const res = await captureCli(["--help", "--out", helpOut, "--max-output-bytes", "32"], {
        env: OFFLINE,
        cwd: dir,
      });
      assert.equal(res.code, 0);
      assert.equal(res.stdout, "");
      assert.ok(fs.readFileSync(helpOut, "utf8").includes("Global Options:"));
    });

    // Direct runCli without custom registry exercises the real fast-version bypass path.
    const runDefaultCli = async (argv: readonly string[]) => {
      let stdout = "";
      let stderr = "";
      const code = await runCli(
        argv,
        {
          stdout: (chunk) => {
            stdout += chunk;
          },
          stderr: (chunk) => {
            stderr += chunk;
          },
        },
        { env: { ...OFFLINE, POB2_NO_SKILL_SYNC: "1" } },
      );
      return { code, stdout, stderr };
    };

    const verBase = await runDefaultCli(["--version"]);
    assert.equal(verBase.code, 0);
    const verBytes = Buffer.byteLength(verBase.stdout, "utf8");

    const verUnder = await runDefaultCli(["--version", "--max-output-bytes", String(verBytes - 1)]);
    assert.equal(verUnder.code, 1);
    assert.equal(verUnder.stdout, "");
    assert.match(verUnder.stderr, /POE2-OUTPUT-BUDGET/);

    const verExact = await runDefaultCli(["--version", "--max-output-bytes", String(verBytes)]);
    assert.equal(verExact.code, 0);
    assert.equal(verExact.stdout, verBase.stdout);

    const verCmdUnder = await runDefaultCli(["version", "--max-output-bytes", "8"]);
    assert.equal(verCmdUnder.code, 1);
    assert.equal(verCmdUnder.stdout, "");
    assert.match(verCmdUnder.stderr, /POE2-OUTPUT-BUDGET/);

    const verJsonUnder = await runDefaultCli(["--version", "--json", "--max-output-bytes", "16"]);
    assert.equal(verJsonUnder.code, 1);
    const verJsonEnv = CliErrorEnvelopeSchema.parse(parseEnvelope(verJsonUnder.stdout));
    assert.equal(verJsonEnv.code, "POE2-OUTPUT-BUDGET");
    assert.equal(verJsonEnv.errorKind, "OutputBudget");
  });

  it("writes text-mode refusals to stderr with code and --section hint while keeping stdout empty", async () => {
    const { code, stdout, stderr } = await captureCli(
      ["data", "gem", "Fireball", "--max-output-bytes", "32"],
      { env: OFFLINE },
    );
    assert.equal(code, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /POE2-OUTPUT-BUDGET/);
    assert.match(stderr, /--section/);
    assert.match(stderr, /items/);
  });

  it("rejects invalid and missing --max-output-bytes values", async () => {
    const invalidValues = [
      "0",
      "-1",
      "NaN",
      "1.5",
      "Infinity",
      String(Number.MAX_SAFE_INTEGER + 1),
      "99999999999999999999",
      "",
      "abc",
    ];
    for (const bad of invalidValues) {
      const { code, stdout } = await captureCli(
        ["data", "gem", "Fireball", "--json", "--max-output-bytes", bad],
        { env: OFFLINE },
      );
      assert.equal(code, 1, `expected a refusal for ${JSON.stringify(bad)}`);
      const envelope = CliErrorEnvelopeSchema.parse(parseEnvelope(stdout));
      assert.equal(envelope.code, "POE2-INVALID-ARGS");
      assert.equal(envelope.errorKind, "InvalidArgs");
    }

    const inlineEmpty = await captureCli(
      ["data", "gem", "Fireball", "--json", "--max-output-bytes="],
      { env: OFFLINE },
    );
    assert.equal(inlineEmpty.code, 1);
    assert.equal(
      CliErrorEnvelopeSchema.parse(parseEnvelope(inlineEmpty.stdout)).code,
      "POE2-INVALID-ARGS",
    );

    const missingValue = await captureCli(
      ["data", "gem", "Fireball", "--json", "--max-output-bytes"],
      { env: OFFLINE },
    );
    assert.equal(missingValue.code, 1);
    const missingEnv = CliErrorEnvelopeSchema.parse(parseEnvelope(missingValue.stdout));
    assert.equal(missingEnv.code, "POE2-INVALID-ARGS");
    assert.equal(missingEnv.errorKind, "InvalidArgs");
  });
});
