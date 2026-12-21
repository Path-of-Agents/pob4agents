// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import {
  type AnalyzerWorker,
  collectCandidates,
  enforceSlotRedTextGate,
  evaluateRedTextGate,
  NEEDS_IN_GAME_CHECK_TAG,
  parseKeyValueConfigOverrides,
  type RedTextGateSlotState,
  runAblate,
  stampRedTextGateDecision,
  updateSlotRedTextGate,
  validateConfigOverridesRecord,
  withShadowConfigOverrides,
} from "../src/index.js";
import { inferSkillProfileHints } from "../src/tree/plan_helpers.js";

describe("shadow config override parsing, validation & zero-residue CoW restoration", () => {
  it("parses typed --set / --config key=val entries and rejects invalid or prototype-polluting keys", () => {
    const parsed = parseKeyValueConfigOverrides(
      [
        "enemyDistance=1",
        "enemyLightningResist=0",
        "enemyAllElementalResist=-42",
        "conditionShocked=true",
        "conditionChilled=false",
        "multiplierEffect=1.5",
        "enemyIsBoss=Pinnacle",
      ],
      "--set",
    );
    assert.deepEqual(parsed, {
      enemyDistance: 1,
      enemyLightningResist: 0,
      enemyAllElementalResist: -42,
      conditionShocked: true,
      conditionChilled: false,
      multiplierEffect: 1.5,
      enemyIsBoss: "Pinnacle",
    });

    for (const bad of [
      "noEqualsSign",
      "=123",
      "enemyDistance=",
      "123badKey=1",
      "__proto__=polluted",
      "constructor=bad",
      "prototype=bad",
    ]) {
      assert.throws(
        () => parseKeyValueConfigOverrides([bad], "--set"),
        (err: unknown) => err instanceof Error && "code" in err && err.code === "POE2-INVALID-ARGS",
        `Expected POE2-INVALID-ARGS for '${bad}'`,
      );
    }

    assert.throws(
      () =>
        parseKeyValueConfigOverrides(["customMods=+100% more Damage"], "--config", {
          allowCustomMods: false,
        }),
      (err: unknown) => err instanceof Error && "code" in err && err.code === "POE2-INVALID-ARGS",
    );

    assert.throws(
      () => validateConfigOverridesRecord({ enemyLightningResist: Number.NaN }, "--config"),
      (err: unknown) => err instanceof Error && "code" in err && err.code === "POE2-INVALID-ARGS",
    );
  });

  it("applies shadow config overrides and restores original state even when callback throws", async () => {
    const liveConfig: Record<string, unknown> = {
      enemyLightningResist: 50,
      enemyDistance: 30,
    };
    const calls: string[] = [];
    const worker: AnalyzerWorker = {
      slotName: "main",
      lastGoodCode: "ORIG_CODE",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => calls.length,
      call: async (method, params) => {
        calls.push(method);
        if (method === "export_code") {
          return { code: `CODE_RES_${String(liveConfig.enemyLightningResist)}` };
        }
        if (method === "list_config") {
          return {
            sections: [
              {
                name: "Combat",
                items: Object.entries(liveConfig).map(([k, v]) => ({ var: k, value: v })),
              },
            ],
          };
        }
        const rawParams: unknown = params;
        if (method === "set_config" && isRecord(rawParams)) {
          const cfgKey =
            typeof rawParams.var === "string"
              ? rawParams.var
              : typeof rawParams.key === "string"
                ? rawParams.key
                : undefined;
          if (cfgKey !== undefined) {
            liveConfig[cfgKey] = rawParams.value;
          }
          return { ok: true };
        }
        if (method === "import_code") {
          liveConfig.enemyLightningResist = 50;
          liveConfig.enemyDistance = 30;
          return { ok: true };
        }
        return { ok: true };
      },
      callBatch: async () => [],
      getCaps: () => ({}),
    };

    const run = await withShadowConfigOverrides(
      worker,
      { enemyLightningResist: 0, enemyDistance: 1 },
      async (shadowWorker) => {
        assert.equal(liveConfig.enemyLightningResist, 0);
        assert.equal(liveConfig.enemyDistance, 1);
        assert.equal(shadowWorker.lastGoodCode, "CODE_RES_0");
        return { measured: liveConfig.enemyLightningResist };
      },
    );
    assert.deepEqual(run.result, { measured: 0 });
    assert.equal(run.shadowVerified, true);
    assert.equal(liveConfig.enemyLightningResist, 50);
    assert.equal(liveConfig.enemyDistance, 30);

    // Rollback on failure must also leave zero residue.
    await assert.rejects(
      () =>
        withShadowConfigOverrides(worker, { enemyLightningResist: -20 }, async () => {
          assert.equal(liveConfig.enemyLightningResist, -20);
          throw new Error("boom");
        }),
      /boom/,
    );
    assert.equal(liveConfig.enemyLightningResist, 50);
  });

  it("runAblate rejects on unverified shadow restore drift and propagates shadowRestoreFallback warning on reload recovery", async () => {
    const makeShadowAblateWorker = (
      mode: "drift_fail" | "fallback_recover",
    ): {
      readonly worker: AnalyzerWorker;
      readonly getResist: () => number;
    } => {
      let resist = 50;
      let shocked = true;
      let driftedAfterRestore = false;
      let savedTokens = 0;

      const worker: AnalyzerWorker = {
        slotName: "main",
        lastGoodCode: "ORIG_CODE",
        hasLoadedBuild: true,
        isAlive: () => true,
        getGeneration: () => 1,
        getRequestCount: () => 1,
        call: async (method, params) => {
          const raw: unknown = params;
          if (method === "get_build_info") {
            return { className: "Witch", ascendClassName: "Stormweaver", treeVersion: "0_5" };
          }
          if (method === "export_code") {
            return { code: resist === 50 ? "ORIG_CODE" : "SHADOW_CODE" };
          }
          if (method === "cow_snapshot") {
            savedTokens += 1;
            return { snapId: `snap_${savedTokens}` };
          }
          if (method === "cow_restore") {
            if (isRecord(raw) && raw.snapId === "snap_1") {
              // Simulate outer CoW restore failing to cleanly revert resist.
              driftedAfterRestore = true;
              resist = 15;
            } else {
              shocked = true;
            }
            return { ok: true };
          }
          if (method === "cow_drop") {
            return { ok: true };
          }
          if (method === "import_code") {
            const code = isRecord(raw) && typeof raw.code === "string" ? raw.code : "";
            if (code === "ORIG_CODE" && mode === "fallback_recover") {
              resist = 50;
              shocked = true;
              driftedAfterRestore = false;
            } else if (code === "SHADOW_CODE") {
              resist = 0;
              shocked = true;
            }
            return { ok: true };
          }
          if (method === "set_config" && isRecord(raw)) {
            if (raw.var === "enemyLightningResist" && typeof raw.value === "number") {
              resist = raw.value;
            }
            if (raw.var === "conditionShocked" && typeof raw.value === "boolean") {
              shocked = raw.value;
            }
            return { ok: true };
          }
          if (method === "list_config") {
            return {
              sections: [
                {
                  name: "Combat",
                  items: [
                    { var: "enemyLightningResist", type: "integer", value: resist, visible: true },
                    { var: "conditionShocked", type: "check", value: shocked, visible: true },
                  ],
                },
              ],
            };
          }
          if (method === "get_stats") {
            const base = driftedAfterRestore ? 1200 : resist === 0 ? 1500 : 1000;
            const dps = shocked ? base : base * 0.8;
            return { stats: { CombinedDPS: dps, TotalEHP: 5000, Life: 2000, EnergyShield: 500 } };
          }
          if (method === "red_text_probe") {
            return { activeWeaponSet: 1, canUseBonded: false };
          }
          return { ok: true };
        },
        callBatch: async () => [],
        getCaps: () => ({ cowSnapshot: true }),
      };
      return { worker, getResist: () => resist };
    };

    // 1. Unverified drift after outer shadow restore must throw BridgeError (exit 5), never return dirty state silently.
    const failing = makeShadowAblateWorker("drift_fail");
    await assert.rejects(
      () =>
        runAblate(failing.worker, {
          kind: "config",
          configOverrides: { enemyLightningResist: 0 },
        }),
      (err: unknown) =>
        isRecord(err) &&
        err.code === "POE2-BRIDGE-ERROR" &&
        err.exitCode === 5 &&
        typeof err.message === "string" &&
        err.message.includes("Shadow --config restore verification failed"),
    );

    // 2. Fallback reload recovery succeeds, attaches shadowRestoreFallback + warning, and restores source slot config.
    const recovering = makeShadowAblateWorker("fallback_recover");
    const report = await runAblate(recovering.worker, {
      kind: "config",
      configOverrides: { enemyLightningResist: 0 },
    });
    assert.equal(report.ok, true);
    assert.equal(recovering.getResist(), 50);
    assert.ok(
      typeof report.shadowRestoreFallback === "string" && report.shadowRestoreFallback.length > 0,
    );
    assert.ok(
      Array.isArray(report.warnings) &&
        report.warnings.some((w) => w.startsWith("[shadow-config-restore-fallback]")),
    );
  });
});

describe("ablate --kind config candidate filtering (enum list & hidden controls)", () => {
  it("skips dropdown list enums, text inputs, hidden/inactive controls, and shadow-overridden keys", () => {
    const candidates = collectCandidates("config", {
      config: {
        sections: [
          {
            name: "Combat",
            items: [
              {
                var: "elementalConfluxElement",
                type: "list",
                value: 1,
                visible: true,
                list: [
                  { val: 1, label: "Fire" },
                  { val: 2, label: "Cold" },
                  { val: 3, label: "Lightning" },
                ],
              },
              {
                var: "implicitListNoType",
                type: "integer",
                value: 2,
                visible: true,
                list: [{ val: 1 }, { val: 2 }],
              },
              {
                var: "inactiveToggle",
                type: "check",
                value: true,
                visible: false,
              },
              {
                var: "hiddenMultiplier",
                type: "count",
                value: 5,
                shown: false,
              },
              {
                var: "textNoteField",
                type: "text",
                value: "foo",
                visible: true,
              },
              {
                var: "enemyLightningResist",
                type: "integer",
                value: 25,
                visible: true,
              },
              {
                var: "conditionShocked",
                type: "check",
                value: true,
                visible: true,
              },
              {
                var: "multiplierRage",
                type: "count",
                value: 30,
                visible: true,
              },
            ],
          },
        ],
      },
      excludedConfigKeys: new Set(["enemyLightningResist"]),
    });

    const ids = candidates.map((c) => c.id);
    assert.deepEqual(ids, ["config:conditionShocked", "config:multiplierRage"]);
  });
});

describe("unified red-text gate state machine (CLEAR / BLOCKED / ACKNOWLEDGED / AUTONOMOUS)", () => {
  it("transitions cleanly across BLOCKED -> AUTONOMOUS / ACKNOWLEDGED and enforces exit 2", () => {
    const slot: RedTextGateSlotState = { rev: 1 };
    const rawGate = { required: true, coreCount: 1, gateKey: "abcdef012345" } as const;
    const suspects = [
      {
        sourceKind: "skill_loop" as const,
        sourceName: "Storm Caster",
        line: "[baseFlags] Storm Caster missing spell flag",
        impactSummary: "PoB2 未设置 baseFlags.spell",
        severity: "core" as const,
      },
    ];
    updateSlotRedTextGate(slot, rawGate, suspects);

    // 1. Unacked -> BLOCKED, enforce throws exitCode=2 RED_TEXT_GATE_REQUIRED with coreSuspects.
    const blocked = evaluateRedTextGate(slot, rawGate);
    assert.equal(blocked.state, "BLOCKED");
    assert.equal(blocked.summary.state, "BLOCKED");
    assert.throws(
      () => enforceSlotRedTextGate(slot, rawGate),
      (err: unknown) => {
        if (!isRecord(err)) {
          return false;
        }
        const details = isRecord(err.details) ? err.details : {};
        return (
          err.code === "RED_TEXT_GATE_REQUIRED" &&
          err.exitCode === 2 &&
          details.gateKey === "abcdef012345" &&
          Array.isArray(details.coreSuspects) &&
          details.coreSuspects.length === 1
        );
      },
    );

    // 2. Explicit --autonomous -> AUTONOMOUS with NEEDS-IN-GAME-CHECK + unsimulated summary.
    const autonomous = enforceSlotRedTextGate(slot, rawGate, { autonomous: true });
    assert.equal(autonomous.state, "AUTONOMOUS");
    assert.equal(autonomous.summary.autonomous, true);
    assert.ok(autonomous.warning?.includes(NEEDS_IN_GAME_CHECK_TAG));
    assert.ok(autonomous.warning?.includes("Storm Caster"));
    const stamped = stampRedTextGateDecision({ ok: true, warnings: [] }, autonomous);
    assert.ok(
      Array.isArray(stamped.warnings) &&
        stamped.warnings.some(
          (w) => typeof w === "string" && w.includes("[RED-TEXT-GATE: AUTONOMOUS]"),
        ),
    );

    // 3. Valid --red-text-ack -> ACKNOWLEDGED and persisted on slot.
    const acked = enforceSlotRedTextGate(slot, rawGate, { ack: "abcdef012345" });
    assert.equal(acked.state, "ACKNOWLEDGED");
    assert.equal(acked.summary.acknowledged, true);
    assert.equal(acked.warning, null);
    assert.equal(slot.ackedGateKey, "abcdef012345");

    // Subsequent call without --red-text-ack stays ACKNOWLEDGED for the same gateKey.
    const persisted = enforceSlotRedTextGate(slot, rawGate);
    assert.equal(persisted.state, "ACKNOWLEDGED");
  });
});

describe("inferSkillProfileHints with skillTypes", () => {
  it("identifies Storm Caster as Spell via activeSkillDetails.skillTypes even with broken baseFlags", () => {
    const hints = inferSkillProfileHints({
      ok: true,
      game: "poe2",
      pob2Version: "0.26.0",
      gamePatch: "1.0",
      mainSocketGroup: 1,
      skillWeaponSets: [],
      activeSkillSetId: 1,
      skillSets: [],
      groups: [
        {
          index: 1,
          enabled: true,
          mainActiveSkill: 1,
          gems: [{ name: "Storm Caster", level: 20, quality: 0, enabled: true, support: false }],
        },
      ],
      activeSkillDetails: [
        {
          groupIndex: 1,
          gemIndex: 1,
          isMainGroup: true,
          name: "Storm Caster",
          level: 20,
          gemQuality: 0,
          skillTypes: ["Spell", "Area", "Cold", "Damage"],
          inherentQualityStats: [],
          gemlingAltQualityStats: [],
          qualitySourceNote: "none",
        },
      ],
      versionStamp: {
        pob2Version: "0.26.0",
        gamePatch: "1.0",
        targetGamePatch: "1.0",
        treeVersion: "0_5",
        patchMismatch: false,
        reviewStatus: "ok",
      },
    });
    assert.ok(hints !== undefined);
    assert.equal(hints.isSpell, true);
    assert.equal(hints.isAttack, false);
    assert.equal(hints.primaryDamageType, "cold");
    assert.deepEqual(hints.skillTypes, ["Spell", "Area", "Cold", "Damage"]);
  });
});
