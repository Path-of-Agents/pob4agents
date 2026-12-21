// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { CliErrorEnvelopeSchema } from "@pob4agents/schema";
import { captureCli } from "./support/cli.js";

const OFFLINE = { POB2_OFFLINE: "1" } as const;

function parseEnvelope(stdout: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(stdout);
  assert.ok(isRecord(raw), "expected a JSON object on stdout");
  return raw;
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

  it("writes the answer when it fits the budget", async () => {
    const { code, stdout } = await captureCli(
      ["data", "gem", "Fireball", "--json", "--max-output-bytes", "1048576"],
      { env: OFFLINE },
    );
    assert.equal(code, 0);
    const envelope = parseEnvelope(stdout);
    assert.equal(envelope.ok, true);
    assert.equal(envelope.game, "poe2");
  });

  it("leaves the answer untouched when no budget is set", async () => {
    const withBudget = await captureCli(
      ["data", "gem", "Fireball", "--json", "--max-output-bytes", "1048576"],
      { env: OFFLINE },
    );
    const withoutBudget = await captureCli(["data", "gem", "Fireball", "--json"], { env: OFFLINE });
    assert.equal(withBudget.code, withoutBudget.code);
    assert.equal(withBudget.stdout, withoutBudget.stdout);
  });

  it("rejects a budget that is not a positive integer", async () => {
    for (const bad of ["abc", "0", "-1", "1.5", ""]) {
      const { code, stdout } = await captureCli(
        ["data", "gem", "Fireball", "--json", "--max-output-bytes", bad],
        { env: OFFLINE },
      );
      assert.equal(code, 1, `expected a refusal for ${JSON.stringify(bad)}`);
      const envelope = CliErrorEnvelopeSchema.parse(parseEnvelope(stdout));
      assert.equal(envelope.code, "POE2-INVALID-ARGS");
    }
  });

  it("budgets the human-readable answer too", async () => {
    const { code, stdout } = await captureCli(
      ["data", "gem", "Fireball", "--max-output-bytes", "32"],
      { env: OFFLINE },
    );
    assert.equal(code, 1);
    // Without --json the refusal goes to stderr and stdout stays empty.
    assert.equal(stdout, "");
  });
});
