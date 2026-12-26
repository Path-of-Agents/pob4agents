// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, type BridgeTransport, EXIT_CODES, ok } from "@pob4agents/core";
import {
  assertValidConfigVar,
  rankClosestConfigVars,
  resolveValidConfigVarsFromEngine,
} from "../src/audit/config_var_validation.js";
import {
  createTransportWorkerAdapter,
  parseKeyValueConfigOverrides,
  runWhatIf,
  validateConfigOverridesRecord,
  whatIfConfig,
  withShadowConfigOverrides,
} from "../src/index.js";

const SAMPLE_CONFIG_OPTIONS_LUA = `
local configSettings = {
  { section = "General", col = 1 },
  { var = "resistancePenalty", type = "list", label = "Elemental Resistance penalty:" },
  { var = "conditionFullLife", type = "check", label = "Are you always on Full Life?" },
  { var = "usePowerCharges", type = "check", label = "Do you use Power Charges?" },
  { var = "multiplierRage", type = "count", label = "Rage:" },
  { var = "buffBastionOfHope", type = "check", label = "Bastion of Hope" },
  { var = "buffAdrenaline", type = "check", label = "Adrenaline" },
  { var = "buffHeartstopper", type = "check", label = "Heartstopper" },
  { var = "enemyDistance", type = "count", label = "Enemy Distance:" },
  { var = "enemyLightningResist", type = "countAllowZero", label = "Enemy Lightning Resist:" },
}
return configSettings
`;

function createMockEngineWithConfigOptions(): {
  readonly tmp: string;
  readonly engineDir: string;
} {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cfg-valid-"));
  const engineDir = path.join(tmp, "engine");
  const modDir = path.join(engineDir, "PoE2", "Modules");
  fs.mkdirSync(modDir, { recursive: true });
  fs.writeFileSync(path.join(modDir, "ConfigOptions.lua"), SAMPLE_CONFIG_OPTIONS_LUA, "utf8");
  return { tmp, engineDir };
}

function createTrackingTransport(engineDir?: string): {
  readonly transport: BridgeTransport;
  readonly setConfigCalls: Array<Record<string, unknown>>;
} {
  const setConfigCalls: Array<Record<string, unknown>> = [];
  let level = 90;
  let fullLife = false;
  const transport: BridgeTransport = {
    async start() {
      return ok(undefined);
    },
    async request(req) {
      if (req.method === "set_config") {
        setConfigCalls.push({ ...(req.params ?? {}) });
        if (req.params?.var === "conditionFullLife") {
          const before = fullLife;
          fullLife = Boolean(req.params.value);
          return ok({
            id: req.id,
            result: {
              var: "conditionFullLife",
              before,
              after: fullLife,
              changed: before !== fullLife,
            },
            durationMs: 1,
          });
        }
        throw new Error(`unexpected Lua set_config error for ${String(req.params?.var)}`);
      }
      if (req.method === "list_config") {
        return ok({
          id: req.id,
          result: {
            sections:
              engineDir === undefined
                ? [
                    {
                      name: "General",
                      items: [
                        { var: "conditionFullLife", type: "check", label: "Full Life" },
                        { var: "multiplierRage", type: "count", label: "Rage" },
                        { var: "usePowerCharges", type: "check", label: "Power Charges" },
                        { var: "buffAdrenaline", type: "check", label: "Adrenaline" },
                      ],
                    },
                  ]
                : [],
          },
          durationMs: 1,
        });
      }
      if (req.method === "export_code") {
        return ok({ id: req.id, result: { code: "stub-code" }, durationMs: 1 });
      }
      if (req.method === "import_code") {
        return ok({ id: req.id, result: { ok: true }, durationMs: 1 });
      }
      if (req.method === "get_build_info") {
        return ok({
          id: req.id,
          result: {
            level,
            classId: 1,
            className: "Witch",
            ascendClassName: "Blood Mage",
            treeVersion: "1_0",
          },
          durationMs: 1,
        });
      }
      if (req.method === "get_stats") {
        return ok({
          id: req.id,
          result: {
            stats: {
              CombinedDPS: fullLife ? 12000 : 10000,
              TotalEHP: 8000,
              Life: 2000,
              Spirit: 100,
            },
          },
          durationMs: 1,
        });
      }
      if (req.method === "get_sidebar") {
        return ok({ id: req.id, result: { warnings: [] }, durationMs: 1 });
      }
      if (req.method === "get_build_header") {
        return ok({ id: req.id, result: {}, durationMs: 1 });
      }
      if (req.method === "set_level") {
        level = Number(req.params?.level ?? level);
        return ok({ id: req.id, result: { level }, durationMs: 1 });
      }
      return ok({ id: req.id, result: {}, durationMs: 1 });
    },
    async health() {
      return ok({ ready: true, backend: "luajit", engineVersion: "0.28.1" });
    },
    async close() {},
  };
  return { transport, setConfigCalls };
}

describe("dynamic ConfigOptions.lua config variable validation", () => {
  it("extracts dynamic var set from ConfigOptions.lua and rejects unknown or prototype keys with POE2-INVALID-FIELD and Top-3 suggestions", () => {
    const { tmp, engineDir } = createMockEngineWithConfigOptions();
    try {
      const vars = resolveValidConfigVarsFromEngine({ engineDir });
      assert.equal(vars.has("conditionFullLife"), true);
      assert.equal(vars.has("usePowerCharges"), true);
      assert.equal(vars.has("enemyDistance"), true);
      assert.equal(vars.has("useRage"), false);
      assert.equal(vars.has("buffPinnacleOfPower"), false);

      const rageCands = rankClosestConfigVars("useRage", vars, 3);
      assert.equal(rageCands.length, 3);
      assert.ok(rageCands.includes("multiplierRage"));

      for (const badKey of ["buffPinnacleOfPower", "useRage"]) {
        assert.throws(
          () => assertValidConfigVar(badKey, vars),
          (err: unknown) => {
            assert.ok(err instanceof AppError);
            assert.equal(err.code, "POE2-INVALID-FIELD");
            assert.equal(err.category, "InvalidArgs");
            assert.equal(err.exitCode, EXIT_CODES.INVALID_ARGS);
            assert.doesNotMatch(err.message, /stack traceback/i);
            const suggestions = err.details?.suggestions;
            assert.ok(Array.isArray(suggestions) && suggestions.length === 3);
            return true;
          },
        );
      }

      for (const protoKey of ["__proto__", "constructor", "toString"]) {
        assert.throws(
          () => assertValidConfigVar(protoKey, vars),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-FIELD" &&
            err.exitCode === EXIT_CODES.INVALID_ARGS,
        );
      }

      const oversizedKey = "x".repeat(200);
      assert.throws(
        () => assertValidConfigVar(oversizedKey, vars),
        (err: unknown) => {
          assert.ok(err instanceof AppError);
          assert.equal(err.code, "POE2-INVALID-FIELD");
          assert.equal(err.category, "InvalidArgs");
          assert.equal(err.exitCode, EXIT_CODES.INVALID_ARGS);
          assert.deepEqual(err.details?.suggestions, []);
          return true;
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects non-string customMods values in what-if specs with POE2-INVALID-ARGS before Lua set_config", async () => {
    const { tmp, engineDir } = createMockEngineWithConfigOptions();
    try {
      const { transport, setConfigCalls } = createTrackingTransport(engineDir);
      const worker = createTransportWorkerAdapter(transport, { engineDir });

      await assert.rejects(
        () => whatIfConfig(worker, { configKey: "customMods", configValue: true }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.category === "InvalidArgs" &&
          err.exitCode === EXIT_CODES.INVALID_ARGS,
      );

      await assert.rejects(
        () => whatIfConfig(worker, { configVars: { customMods: true } }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.exitCode === EXIT_CODES.INVALID_ARGS,
      );

      await assert.rejects(
        () =>
          runWhatIf(worker, {
            ops: [{ config_vars: { custom_mods: 42 } }],
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-ARGS" &&
          err.exitCode === EXIT_CODES.INVALID_ARGS,
      );

      assert.equal(
        setConfigCalls.length,
        0,
        "non-string customMods must never reach Lua set_config",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects leading or trailing whitespace in config var keys across validation, what-if, ops, and config_overrides", async () => {
    const { tmp, engineDir } = createMockEngineWithConfigOptions();
    try {
      const vars = resolveValidConfigVarsFromEngine({ engineDir });
      const { transport, setConfigCalls } = createTrackingTransport(engineDir);
      const worker = createTransportWorkerAdapter(transport, { engineDir });

      for (const paddedKey of [" enemyDistance", "enemyDistance "]) {
        assert.throws(
          () => assertValidConfigVar(paddedKey, vars),
          (err: unknown) => {
            assert.ok(err instanceof AppError);
            assert.equal(err.code, "POE2-INVALID-FIELD");
            assert.equal(err.exitCode, EXIT_CODES.INVALID_ARGS);
            assert.deepEqual(err.details?.suggestions, ["enemyDistance"]);
            return true;
          },
        );

        await assert.rejects(
          () => whatIfConfig(worker, { configKey: paddedKey, configValue: 10 }),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-FIELD" &&
            err.exitCode === EXIT_CODES.INVALID_ARGS &&
            Array.isArray(err.details?.suggestions) &&
            err.details.suggestions[0] === "enemyDistance",
        );

        await assert.rejects(
          () => whatIfConfig(worker, { configVars: { [paddedKey]: 10 } }),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-FIELD" &&
            err.exitCode === EXIT_CODES.INVALID_ARGS &&
            Array.isArray(err.details?.suggestions) &&
            err.details.suggestions[0] === "enemyDistance",
        );

        await assert.rejects(
          () => runWhatIf(worker, { ops: [{ config_vars: { [paddedKey]: 10 } }] }),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-FIELD" &&
            err.exitCode === EXIT_CODES.INVALID_ARGS &&
            Array.isArray(err.details?.suggestions) &&
            err.details.suggestions[0] === "enemyDistance",
        );

        assert.throws(
          () => parseKeyValueConfigOverrides([`${paddedKey}=10`], "--set"),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-FIELD" &&
            err.exitCode === EXIT_CODES.INVALID_ARGS &&
            Array.isArray(err.details?.suggestions) &&
            err.details.suggestions[0] === "enemyDistance",
        );

        assert.throws(
          () => validateConfigOverridesRecord({ [paddedKey]: 10 }, "--config"),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-FIELD" &&
            err.exitCode === EXIT_CODES.INVALID_ARGS &&
            Array.isArray(err.details?.suggestions) &&
            err.details.suggestions[0] === "enemyDistance",
        );

        await assert.rejects(
          () =>
            withShadowConfigOverrides(worker, { [paddedKey]: 10 }, async () => "should-not-run"),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-FIELD" &&
            err.exitCode === EXIT_CODES.INVALID_ARGS &&
            Array.isArray(err.details?.suggestions) &&
            err.details.suggestions[0] === "enemyDistance",
        );
      }

      // Padded invalid key must suggest real closest vars, NOT echo the bogus trimmed key.
      assert.throws(
        () => assertValidConfigVar(" useRage ", vars),
        (err: unknown) => {
          assert.ok(err instanceof AppError);
          assert.equal(err.code, "POE2-INVALID-FIELD");
          const suggestions = err.details?.suggestions;
          assert.ok(Array.isArray(suggestions) && suggestions.includes("multiplierRage"));
          assert.equal(suggestions.includes("useRage"), false);
          return true;
        },
      );

      assert.equal(
        setConfigCalls.length,
        0,
        "whitespace-padded keys must never reach Lua set_config",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("blocks invalid keys in whatIfConfig, runWhatIf ops, and withShadowConfigOverrides before calling Lua set_config", async () => {
    const { tmp, engineDir } = createMockEngineWithConfigOptions();
    try {
      const { transport, setConfigCalls } = createTrackingTransport(engineDir);
      const worker = createTransportWorkerAdapter(transport, { engineDir });

      await assert.rejects(
        () => whatIfConfig(worker, { configVars: { buffPinnacleOfPower: true } }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-FIELD" &&
          err.category === "InvalidArgs" &&
          err.exitCode === EXIT_CODES.INVALID_ARGS,
      );

      await assert.rejects(
        () => whatIfConfig(worker, { configKey: "useRage", configValue: true }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-INVALID-FIELD" &&
          err.exitCode === EXIT_CODES.INVALID_ARGS,
      );

      await assert.rejects(
        () =>
          runWhatIf(worker, {
            ops: [{ config_vars: { buffPinnacleOfPower: true } }],
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-FIELD",
      );

      await assert.rejects(
        () =>
          withShadowConfigOverrides(worker, { useRage: true }, async () => {
            return "should-not-run";
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-FIELD",
      );

      assert.equal(setConfigCalls.length, 0, "invalid config keys must never reach Lua set_config");

      // Valid key still succeeds identically.
      const okRes = await whatIfConfig(worker, { configVars: { conditionFullLife: true } });
      assert.equal(okRes.ok, true);
      assert.equal(setConfigCalls.length, 1);
      assert.equal(setConfigCalls[0]?.var, "conditionFullLife");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("falls back to list_config sections when ConfigOptions.lua path is absent", async () => {
    const { transport, setConfigCalls } = createTrackingTransport(undefined);
    const worker = createTransportWorkerAdapter(transport);
    await assert.rejects(
      () => whatIfConfig(worker, { configKey: "useRage", configValue: true }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, "POE2-INVALID-FIELD");
        const suggestions = err.details?.suggestions;
        assert.ok(Array.isArray(suggestions) && suggestions.includes("multiplierRage"));
        return true;
      },
    );
    assert.equal(setConfigCalls.length, 0);
  });
});
