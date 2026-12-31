// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DAEMON_RPC_PARAMS,
  type DaemonRpcAction,
  isDaemonRpcAction,
  safeParseDaemonRpcParams,
} from "../src/index.js";

describe("DAEMON_RPC_PARAMS strict schema contract", () => {
  it("accepts load.strict, uniques/item_db search+include_raw, extreme.full, and spirit.apply", () => {
    const loadOk = safeParseDaemonRpcParams("load", {
      target: "main",
      source: "<PathOfBuilding2/>",
      strict: true,
    });
    assert.equal(loadOk.success, true);
    if (loadOk.success) {
      assert.equal(loadOk.data.strict, true);
    }
    assert.equal(safeParseDaemonRpcParams("slot_load", { strict: false }).success, true);
    assert.equal(safeParseDaemonRpcParams("load", { strict: "yes" }).success, false);

    for (const action of ["uniques", "item_db"] as const) {
      const okRes = safeParseDaemonRpcParams(action, {
        target: "main",
        slot: "Helmet",
        search: "Crown",
        include_raw: true,
        top: 10,
      });
      assert.equal(okRes.success, true);
      if (okRes.success) {
        assert.equal(okRes.data.slot, "Helmet");
        assert.equal(okRes.data.search, "Crown");
        assert.equal(okRes.data.include_raw, true);
      }
      assert.equal(safeParseDaemonRpcParams(action, { target: "main" }).success, false);
      assert.equal(safeParseDaemonRpcParams(action, { slot: "   " }).success, false);
      assert.equal(
        safeParseDaemonRpcParams(action, { slot: "Helmet", include_raw: "yes" }).success,
        false,
      );
    }

    const extremeOk = safeParseDaemonRpcParams("extreme", {
      target: "main",
      full: true,
      profile: "balanced",
    });
    assert.equal(extremeOk.success, true);
    if (extremeOk.success) {
      assert.equal(extremeOk.data.full, true);
    }
    assert.equal(safeParseDaemonRpcParams("extreme", { full: 1 }).success, false);

    const spiritOk = safeParseDaemonRpcParams("spirit", {
      target: "main",
      metric: "CombinedDPS",
      full_repack: false,
      apply: false,
    });
    assert.equal(spiritOk.success, true);
    if (spiritOk.success) {
      assert.equal(spiritOk.data.apply, false);
    }
  });

  it("rejects unknown keys on every ordinary action while preserving extension keys on what_if", () => {
    const validMinimal: Partial<Record<DaemonRpcAction, Readonly<Record<string, unknown>>>> = {
      bridge_rpc: { method: "version" },
      rpc: { method: "version" },
      uniques: { slot: "Helmet" },
      item_db: { slot: "Helmet" },
    };

    for (const key of Object.keys(DAEMON_RPC_PARAMS)) {
      assert.equal(isDaemonRpcAction(key), true);
      if (!isDaemonRpcAction(key)) {
        continue;
      }
      const base = validMinimal[key] ?? {};
      const withExtra = { ...base, __unexpected_key__: true };
      if (key === "what_if") {
        const parsed = safeParseDaemonRpcParams("what_if", withExtra);
        assert.equal(parsed.success, true, "what_if must preserve dynamic mutation keys");
        if (parsed.success) {
          assert.equal(parsed.data.__unexpected_key__, true);
        }
      } else {
        const parsed = safeParseDaemonRpcParams(key, withExtra);
        assert.equal(parsed.success, false, `action '${key}' must reject unknown keys`);
      }
    }

    const whatIfSpec = safeParseDaemonRpcParams("what_if", {
      target: "main",
      apply: false,
      configVars: { enemyIsBoss: "Pinnacle" },
      addNodes: [12345],
    });
    assert.equal(whatIfSpec.success, true);
    if (whatIfSpec.success) {
      assert.deepEqual(whatIfSpec.data.configVars, { enemyIsBoss: "Pinnacle" });
      assert.deepEqual(whatIfSpec.data.addNodes, [12345]);
    }
    assert.equal(safeParseDaemonRpcParams("what_if", { apply: "nope" }).success, false);
  });

  it("rejects own prototype-pollution keys inside config_overrides parsed from raw JSON", () => {
    for (const action of ["ablate", "skills_supports"] as const) {
      for (const rawJson of [
        '{"target":"main","config_overrides":{"__proto__":{"a":1}}}',
        '{"target":"main","config_overrides":{"__proto__":"polluted"}}',
        '{"target":"main","config_overrides":{"constructor":"bad"}}',
        '{"target":"main","config_overrides":{"prototype":true}}',
      ]) {
        const parsedInput: unknown = JSON.parse(rawJson);
        assert.ok(
          typeof parsedInput === "object" && parsedInput !== null && !Array.isArray(parsedInput),
        );
        const res = DAEMON_RPC_PARAMS[action].safeParse(parsedInput);
        assert.equal(res.success, false, `Expected ${action} to reject ${rawJson}`);
      }

      const cleanInput: unknown = JSON.parse(
        '{"target":"main","config_overrides":{"enemyIsBoss":"Pinnacle","shockValue":20,"usePowerCharges":true}}',
      );
      const okRes = DAEMON_RPC_PARAMS[action].safeParse(cleanInput);
      assert.equal(okRes.success, true);
      if (okRes.success) {
        assert.deepEqual(okRes.data.config_overrides, {
          enemyIsBoss: "Pinnacle",
          shockValue: 20,
          usePowerCharges: true,
        });
      }
    }
  });
});
