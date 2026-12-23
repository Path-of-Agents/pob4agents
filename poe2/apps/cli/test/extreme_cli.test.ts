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
