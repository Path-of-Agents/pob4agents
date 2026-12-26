// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import {
  EXTREME_EXPERIMENTAL_WARNING_EN,
  EXTREME_EXPERIMENTAL_WARNING_ZH,
} from "@pob4agents/schema";
import { runCli } from "../src/cli/index.js";

function captureCliRun(argv: readonly string[]): Promise<{
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  let stdout = "";
  let stderr = "";
  return runCli(
    argv,
    {
      stdout: (t) => {
        stdout += t;
      },
      stderr: (t) => {
        stderr += t;
      },
    },
    { env: { ...process.env, POB2_OFFLINE: "1" } },
  ).then((code) => ({ code, stdout, stderr }));
}

describe("pob2 extreme CLI contract and experimental warnings", () => {
  it("prints prominent EN + ZH xQc Mode (Beta) two-tier notices on `pob2 extreme --help`", async () => {
    const res = await captureCliRun(["extreme", "--help"]);
    assert.equal(res.code, 0);
    assert.ok(res.stdout.includes(EXTREME_EXPERIMENTAL_WARNING_EN));
    assert.ok(res.stdout.includes(EXTREME_EXPERIMENTAL_WARNING_ZH));
    assert.ok(res.stdout.includes("Beta (xQc Mode)"));
    assert.ok(res.stdout.includes("xQc 模式（公测中）"));
    assert.ok(res.stdout.includes("4K-7K"));
    assert.ok(!res.stdout.includes("狂爆消耗"));
    assert.ok(!res.stdout.includes("高度实验性"));
    assert.ok(res.stdout.includes("--autonomous"));
    assert.ok(res.stdout.includes("--inject-allocates"));
    assert.ok(res.stdout.includes("--override-json"));
    assert.ok(res.stdout.includes("--out-dir"));
    assert.ok(res.stdout.includes("--export-format"));
    assert.ok(res.stdout.includes("--apply"));
    assert.ok(res.stdout.includes("--apply-tier"));
    assert.ok(res.stdout.includes("--clipboard"));
    assert.ok(res.stdout.includes("--realm"));
    assert.ok(!/POE2-[A-Z0-9-]+/.test(res.stdout), "help output must contain zero POE2-* codes");
    assert.ok(
      !res.stdout.includes("Lua error"),
      "help output must contain zero Lua error literals",
    );
  });

  it("validates --export-format, --apply-tier, --realm, and blocks poe2db under offline mode", async () => {
    const offlinePoe2Db = await captureCliRun([
      "extreme",
      "--export-format",
      "poe2db",
      "--offline",
      "--json",
    ]);
    assert.equal(offlinePoe2Db.code, 1);
    assert.equal(offlinePoe2Db.stderr, "");
    const parsedOffline: unknown = JSON.parse(offlinePoe2Db.stdout);
    assert.ok(isRecord(parsedOffline));
    assert.equal(parsedOffline.code, "POE2-INVALID-ARGS");

    const badFmt = await captureCliRun(["extreme", "--export-format", "xml,bogus", "--json"]);
    assert.equal(badFmt.code, 1);
    const parsedBadFmt: unknown = JSON.parse(badFmt.stdout);
    assert.ok(isRecord(parsedBadFmt));
    assert.equal(parsedBadFmt.code, "POE2-INVALID-ARGS");

    const tierNoApply = await captureCliRun(["extreme", "--apply-tier", "balanced", "--json"]);
    assert.equal(tierNoApply.code, 1);
    const parsedTierNoApply: unknown = JSON.parse(tierNoApply.stdout);
    assert.ok(isRecord(parsedTierNoApply));
    assert.equal(parsedTierNoApply.code, "POE2-INVALID-ARGS");

    const conflictTier = await captureCliRun([
      "extreme",
      "--profile",
      "budget",
      "--apply",
      "--apply-tier",
      "boss",
      "--json",
    ]);
    assert.equal(conflictTier.code, 1);
    const parsedConflict: unknown = JSON.parse(conflictTier.stdout);
    assert.ok(isRecord(parsedConflict));
    assert.equal(parsedConflict.code, "POE2-INVALID-ARGS");

    const badRealm = await captureCliRun(["extreme", "--realm", "mars", "--json"]);
    assert.equal(badRealm.code, 1);
    const parsedRealm: unknown = JSON.parse(badRealm.stdout);
    assert.ok(isRecord(parsedRealm));
    assert.equal(parsedRealm.code, "POE2-INVALID-ARGS");

    const posWithClipboard = await captureCliRun([
      "extreme",
      "@build.xml",
      "--clipboard",
      "--json",
    ]);
    assert.equal(posWithClipboard.code, 1);
    assert.equal(posWithClipboard.stderr, "");
    const parsedPosClip: unknown = JSON.parse(posWithClipboard.stdout);
    assert.ok(isRecord(parsedPosClip));
    assert.equal(parsedPosClip.code, "POE2-INVALID-ARGS");

    const directApplyNoTarget = await captureCliRun(["extreme", "@build.xml", "--apply", "--json"]);
    assert.equal(directApplyNoTarget.code, 1);
    assert.equal(directApplyNoTarget.stderr, "");
    const parsedDirectApply: unknown = JSON.parse(directApplyNoTarget.stdout);
    assert.ok(isRecord(parsedDirectApply));
    assert.equal(parsedDirectApply.code, "POE2-INVALID-ARGS");

    const clipApplyNoTarget = await captureCliRun(["extreme", "--clipboard", "--apply", "--json"]);
    assert.equal(clipApplyNoTarget.code, 1);
    assert.equal(clipApplyNoTarget.stderr, "");
    const parsedClipApply: unknown = JSON.parse(clipApplyNoTarget.stdout);
    assert.ok(isRecord(parsedClipApply));
    assert.equal(parsedClipApply.code, "POE2-INVALID-ARGS");
  });

  it("emits clean JSON error with zero stderr noise on invalid --profile", async () => {
    const res = await captureCliRun(["extreme", "--profile", "bogus", "--json"]);
    assert.equal(res.code, 1);
    assert.equal(res.stderr, "");
    const parsed: unknown = JSON.parse(res.stdout);
    assert.ok(isRecord(parsed));
    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, "POE2-INVALID-ARGS");
  });

  it("rejects malformed --inject-allocates and unknown keys in --override-json before touching daemon", async () => {
    const badAlloc = await captureCliRun([
      "extreme",
      "--inject-allocates",
      "MissingColon",
      "--json",
    ]);
    assert.equal(badAlloc.code, 1);
    assert.equal(badAlloc.stderr, "");
    const parsedAlloc: unknown = JSON.parse(badAlloc.stdout);
    assert.ok(isRecord(parsedAlloc));
    assert.equal(parsedAlloc.code, "POE2-INVALID-ARGS");

    const badOverride = await captureCliRun([
      "extreme",
      "--override-json",
      '{"unknownStrictKey":true}',
      "--json",
    ]);
    assert.equal(badOverride.code, 1);
    assert.equal(badOverride.stderr, "");
    const parsedOverride: unknown = JSON.parse(badOverride.stdout);
    assert.ok(isRecord(parsedOverride));
    assert.equal(parsedOverride.code, "POE2-INVALID-ARGS");
  });

  it("forbids session cookies via CLI flags on extreme and enforces CLI/RPC numeric bounds", async () => {
    const res = await captureCliRun(["extreme", "--poesessid", "secret123", "--json"]);
    assert.equal(res.code, 1);
    assert.equal(res.stderr, "");
    const parsed: unknown = JSON.parse(res.stdout);
    assert.ok(isRecord(parsed));
    assert.equal(parsed.code, "POE2-COOKIE-LEAK-BLOCK");

    const overMaxSec = await captureCliRun(["extreme", "--max-seconds", "3601", "--json"]);
    assert.equal(overMaxSec.code, 1);
    assert.equal(overMaxSec.stderr, "");
    const parsedSec: unknown = JSON.parse(overMaxSec.stdout);
    assert.ok(isRecord(parsedSec));
    assert.equal(parsedSec.code, "POE2-INVALID-ARGS");

    const negBudget = await captureCliRun(["extreme", "--budget-div", "-5", "--json"]);
    assert.equal(negBudget.code, 1);
    assert.equal(negBudget.stderr, "");
    const parsedBudget: unknown = JSON.parse(negBudget.stdout);
    assert.ok(isRecord(parsedBudget));
    assert.equal(parsedBudget.code, "POE2-INVALID-ARGS");
  });
});
