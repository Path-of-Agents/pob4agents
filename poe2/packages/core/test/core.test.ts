// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AppError,
  type BridgeTransport,
  CrossGameError,
  EXIT_CODES,
  err,
  isTruthyEnv,
  LegacyPatchError,
  mapResult,
  matchingBraceEnd,
  ok,
  ownValue,
  parseCsvTokens,
  projectFields,
  projectPayload,
  renderProjectedMarkdown,
  toAppError,
  unwrapOr,
  validateUrl,
} from "@pob4agents/core";
import { CliErrorEnvelopeSchema, ErrorEnvelopeSchema } from "@pob4agents/schema";

describe("@pob4agents/core", () => {
  it("serializes AppError, CrossGameError, and LegacyPatchError to schema-valid envelopes", () => {
    const error = new AppError("POE2-ENGINE-NOT-FOUND", "EngineUnavailable", "Engine missing", {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      hint: "Set POB2_ENGINE_DIR",
    });
    const envelope = error.toErrorEnvelope("status", 3.2);
    const parsed = ErrorEnvelopeSchema.parse(envelope);
    assert.equal(parsed.error.exitCode, 5);
    assert.equal(parsed.error.hint, "Set POB2_ENGINE_DIR");
    assert.equal(toAppError(error), error);
    assert.equal(toAppError(new Error("boom")).code, "POE2-INTERNAL-ERROR");

    const cliErr = CliErrorEnvelopeSchema.parse(error.toCliErrorEnvelope());
    assert.equal(cliErr.game, "poe2");
    assert.equal(cliErr.code, "POE2-ENGINE-NOT-FOUND");

    const crossErr = new CrossGameError({
      trigger: "<PathOfBuilding>",
      error: "PoE1 root detected",
      remediation: "Use pob for PoE1 builds",
      ruleId: "XML_POE1_ROOT_IN_POB2",
    });
    assert.equal(crossErr.code, "POE2-CROSS-GAME-BLOCK");
    assert.equal(crossErr.exitCode, EXIT_CODES.INVALID_ARGS);

    // CrossGameError and validateUrl must redact URL credentials from message & details.trigger
    const secretUrl = "https://user:supersecret@pathofexile.com/passive-skill-tree/3.25.0/AAAABg==";
    const directCross = new CrossGameError({
      trigger: secretUrl,
      error: `Blocked ${secretUrl}`,
      remediation: "Use a PoE2 URL.",
      ruleId: "URL_POE1_PASSIVE_TREE",
    });
    assert.equal(directCross.message.includes("supersecret"), false);
    assert.equal(directCross.trigger.includes("supersecret"), false);
    assert.equal(String(directCross.details?.trigger ?? "").includes("supersecret"), false);
    assert.ok(directCross.trigger.includes("://***@"));

    for (const credUrl of [
      secretUrl,
      "https://user:p@ss@pathofexile.com/passive-skill-tree/3.25.0/AAAABg==",
      "https://alice:hunter2@poedb.tw/us/Vaal_Regalia",
    ]) {
      assert.throws(
        () => validateUrl(credUrl),
        (caught: unknown) => {
          assert.ok(caught instanceof CrossGameError);
          assert.equal(caught.code, "POE2-CROSS-GAME-BLOCK");
          for (const leaked of ["supersecret", "hunter2", "p@ss", "@ss"]) {
            assert.equal(caught.message.includes(leaked), false, `leaked '${leaked}' in message`);
            assert.equal(
              String(caught.details?.trigger ?? "").includes(leaked),
              false,
              `leaked '${leaked}' in details.trigger`,
            );
          }
          assert.ok(String(caught.details?.trigger ?? "").includes("://***@"));
          return true;
        },
        credUrl,
      );
    }

    const legacyErr = new LegacyPatchError({
      trigger: "recombinator",
      patchVersion: "0.5.0",
      error: "Removed in 0.5.0",
      remediation: "Use fracturing orbs",
    });
    assert.equal(legacyErr.code, "POE2-LEGACY-PATCH-BLOCK");
    assert.equal(legacyErr.exitCode, EXIT_CODES.INVALID_ARGS);
  });

  it("supports Result combinators", () => {
    const doubled = mapResult(ok(21), (n) => n * 2);
    assert.equal(unwrapOr(doubled, 0), 42);

    const failure = err(new AppError("POE2-INVALID-ARGS", "InvalidArgs", "bad"));
    assert.equal(
      unwrapOr(
        mapResult(failure, () => 1),
        99,
      ),
      99,
    );
  });

  it("projects case-insensitive dot paths, arrays, and sections while preserving ok/game", () => {
    const sample = {
      ok: true,
      game: "poe2",
      name: "Monk",
      stats: { primaryDps: 125000, ehp: 42000, internal: "skip" },
      items: [
        { name: "Attuned Wand", rarity: "Rare", mods: [{ text: "Spell Damage" }] },
        { name: "Vile Robe", rarity: "Rare", mods: [{ text: "Energy Shield" }] },
      ],
    };

    const projected = projectFields(sample, ["NAME", "stats.PRIMARYDPS", "items.name"]);
    assert.deepEqual(projected, {
      ok: true,
      game: "poe2",
      name: "Monk",
      stats: { primaryDps: 125000 },
      items: { name: ["Attuned Wand", "Vile Robe"] },
    });

    const sectionOnly = projectPayload(sample, { sectionsRaw: "STATS" });
    assert.deepEqual(sectionOnly, {
      ok: true,
      game: "poe2",
      stats: sample.stats,
    });

    assert.deepEqual(parseCsvTokens(" stats.dps, name , stats.dps "), ["stats.dps", "name"]);

    const md = renderProjectedMarkdown(projected, { fieldsRaw: "name,stats.primaryDps" });
    assert.ok(md.includes("### Projected View"));
    assert.ok(md.includes("primaryDps"));
  });

  it("throws POE2-INVALID-FIELD (exit 1) on unknown paths and prototype pollution attempts", () => {
    const sample = {
      ok: true,
      game: "poe2",
      stats: { dps: 125000 },
      items: [{ name: "Wand" }],
    };

    for (const badPath of [
      "stats.missing",
      "__proto__.polluted",
      "constructor.prototype.x",
      "items.nonexistent",
      "stats.dps.sub",
    ]) {
      assert.throws(
        () => projectFields(sample, [badPath]),
        (caught: unknown) => {
          assert.ok(caught instanceof AppError);
          assert.equal(caught.code, "POE2-INVALID-FIELD");
          assert.equal(caught.exitCode, EXIT_CODES.INVALID_ARGS);
          return true;
        },
      );
    }

    assert.throws(
      () => projectPayload(sample, { sectionsRaw: "unknown_section" }),
      (caught: unknown) => {
        assert.ok(caught instanceof AppError);
        assert.equal(caught.code, "POE2-INVALID-SECTION");
        assert.equal(caught.exitCode, EXIT_CODES.INVALID_ARGS);
        return true;
      },
    );
  });

  it("allows implementing pure BridgeTransport interface", async () => {
    const mockTransport: BridgeTransport = {
      async start() {
        return ok(undefined);
      },
      async request(req) {
        return ok({ id: req.id, result: { pong: true }, durationMs: 0.5 });
      },
      async health() {
        return ok({ ready: true, backend: "mock" });
      },
      async close() {},
    };
    const health = await mockTransport.health();
    assert.equal(health.ok, true);
    if (health.ok) {
      assert.equal(health.value.backend, "mock");
    }
  });

  it("reads every boolean env switch the same way", () => {
    for (const on of ["1", "true", "YES", " on "]) {
      assert.equal(isTruthyEnv(on), true, on);
    }
    for (const off of [undefined, "", "0", "false", "no", "off", "2"]) {
      assert.equal(isTruthyEnv(off), false, String(off));
    }
  });
});

describe("ownValue", () => {
  it("reads own keys only", () => {
    const table: Readonly<Record<string, number>> = { a: 1 };
    assert.equal(ownValue(table, "a"), 1);
    for (const key of ["constructor", "__proto__", "toString", "b"]) {
      assert.equal(ownValue(table, key), undefined, key);
    }
  });
});

describe("@pob4agents/core matchingBraceEnd", () => {
  it("skips braces inside strings and comments", () => {
    const text = `{ a = "}", b = '{', -- stray } in a comment\n c = { d = 1 } } tail`;
    assert.equal(matchingBraceEnd(text, 0), text.lastIndexOf("}"));
    assert.equal(matchingBraceEnd("{ open", 0), -1);
    const escapedNewline = '{ a = "x\\\n}", b = 1 }';
    assert.equal(matchingBraceEnd(escapedNewline, 0), escapedNewline.length - 1);
    const longBracket = `{ tooltip = [[players' character } still inside]], --[[ comment { ' ]] ok = 1 }`;
    assert.equal(matchingBraceEnd(longBracket, 0), longBracket.length - 1);
  });
});
