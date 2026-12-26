// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSummary,
  createTransportWorkerAdapter,
  diagnoseBuild,
  inspectBuildConfig,
  inspectEquippedItems,
  inspectSkillGroups,
} from "@pob4agents/analyzer";
import { type BridgeTransport, isRecord, ok } from "@pob4agents/core";
import { DiagnoseOutputSchema, SummaryOutputSchema } from "@pob4agents/schema";
import { createStatefulMockBridge } from "./mock_bridge.js";

function withMethodOverrides(
  overrides: Readonly<Record<string, Record<string, unknown>>>,
  base?: BridgeTransport,
): BridgeTransport {
  const fallback = base ?? createStatefulMockBridge().transport;
  return {
    start: () => fallback.start(),
    async request(req) {
      const hit = Object.hasOwn(overrides, req.method) ? overrides[req.method] : undefined;
      if (hit !== undefined) {
        return ok({ id: req.id, ok: true, result: hit, durationMs: 1 });
      }
      return fallback.request(req);
    },
    health: () => fallback.health(),
    close: () => fallback.close(),
  };
}

describe("@pob4agents/analyzer — default slim inspection and --full opt-in", () => {
  it("surfaces legacy and unknown Runic Ward diagnostics once in engineDiagnostics without duplicating summary.warnings, while keeping current #2146 clean", async () => {
    const legacyMessage = "This engine consumes Runic Ward before Life.";
    const legacyWorker = createTransportWorkerAdapter(
      withMethodOverrides({
        get_engine_diagnostics: {
          ok: true,
          game: "poe2",
          runicWardModel: { active: true, status: "legacy", method: "probe" },
          engineWarnings: [
            {
              code: "legacy_runic_ward",
              severity: "warning",
              status: "legacy",
              message: legacyMessage,
            },
          ],
        },
      }),
    );
    const legacySum = await buildSummary(legacyWorker);
    SummaryOutputSchema.parse(legacySum);
    assert.equal(legacySum.warnings.includes(legacyMessage), false);
    assert.equal(legacySum.engineDiagnostics?.runicWardModel?.status, "legacy");
    assert.equal(legacySum.engineDiagnostics?.engineWarnings?.[0]?.message, legacyMessage);

    const legacyDiag = await diagnoseBuild(legacyWorker);
    DiagnoseOutputSchema.parse(legacyDiag);
    assert.equal(legacyDiag.summary.warnings.includes(legacyMessage), false);
    assert.equal(legacyDiag.summary.engineDiagnostics?.runicWardModel?.status, "legacy");
    assert.equal(legacyDiag.summary.engineDiagnostics?.engineWarnings?.[0]?.message, legacyMessage);

    const unknownMessage = "Unable to verify PoE2 Runic Ward hit model (#2146).";
    const unknownWorker = createTransportWorkerAdapter(
      withMethodOverrides({
        get_engine_diagnostics: {
          ok: true,
          game: "poe2",
          runicWardModel: { active: true, status: "unknown", method: "inconclusive" },
          engineWarnings: [
            {
              code: "runic_ward_model_unknown",
              severity: "warning",
              status: "unknown",
              message: unknownMessage,
            },
          ],
        },
      }),
    );
    const unknownSum = await buildSummary(unknownWorker);
    SummaryOutputSchema.parse(unknownSum);
    assert.equal(unknownSum.warnings.includes(unknownMessage), false);
    assert.equal(unknownSum.engineDiagnostics?.runicWardModel?.status, "unknown");
    assert.equal(
      unknownSum.engineDiagnostics?.engineWarnings?.[0]?.code,
      "runic_ward_model_unknown",
    );

    // Status-only unknown diagnostic (even with empty engineWarnings) must remain visible in slim output.
    const statusOnlyUnknown = await buildSummary(
      withMethodOverrides({
        get_engine_diagnostics: {
          ok: true,
          game: "poe2",
          runicWardModel: { active: true, status: "unknown", method: "inconclusive" },
          engineWarnings: [],
        },
      }),
    );
    assert.equal(statusOnlyUnknown.engineDiagnostics?.runicWardModel?.status, "unknown");

    // Confirmed #2146 current engine remains completely clean and omitted in default slim output.
    const currentSum = await buildSummary(
      withMethodOverrides({
        get_engine_diagnostics: {
          ok: true,
          game: "poe2",
          mainOutputShield: { installed: true, triggered: false, status: "healthy" },
          missingBaseDetector: { installed: true, droppedCount: 0, droppedItems: [] },
          runicWardModel: { active: true, status: "current", method: "probe" },
          engineWarnings: [],
        },
      }),
    );
    SummaryOutputSchema.parse(currentSum);
    assert.equal(Object.hasOwn(currentSum, "engineDiagnostics"), false);
    assert.equal(currentSum.warnings.length, 0);
  });

  it("slims config by omitting sections/raw by default and restores them with full=true", async () => {
    const transport = withMethodOverrides({
      list_config: {
        rev: 4,
        activeConfigSetId: "1",
        configSets: [{ id: "1", title: "Default" }],
        customMods: "+50 to maximum Life",
        sections: [
          {
            name: "General",
            items: [
              { var: "enemyIsBoss", value: "Pinnacle", tooltip: "Boss tooltip", visible: true },
              { var: "unusedHidden", tooltip: "Huge hidden tooltip", visible: false },
            ],
          },
        ],
      },
      save_xml: {
        xml: '<PathOfBuilding2><Config activeConfigSet="1"><ConfigSet id="1"><Input name="enemyIsBoss" string="Pinnacle"/></ConfigSet></Config></PathOfBuilding2>',
      },
    });

    const slim = await inspectBuildConfig(transport);
    assert.equal(slim.inputs.enemyIsBoss, "Pinnacle");
    assert.equal(slim.vars.enemyIsBoss, "Pinnacle");
    assert.equal(slim.customMods, "+50 to maximum Life");
    assert.equal(slim.activeConfigSetId, "1");
    assert.equal(slim.rev, 4);
    assert.deepEqual(slim.configSets, [{ id: "1", title: "Default" }]);
    assert.equal(Object.hasOwn(slim, "sections"), false);
    assert.equal(Object.hasOwn(slim, "raw"), false);

    const full = await inspectBuildConfig(transport, { full: true });
    assert.ok(Array.isArray(full.sections) && full.sections.length === 1);
    assert.ok(full.raw !== undefined && Array.isArray(full.raw.sections));
  });

  it("slims items to occupied/shown slots without valid[] by default (keeping boolean valid on offhand weapon slots) and restores all with full=true", async () => {
    const transport = withMethodOverrides({
      list_items: {
        activeItemSetId: "1",
        slots: [
          { name: "Weapon 1", selItemId: 1, shown: true, valid: [1, 2, 3, 4] },
          { name: "Weapon 2", selItemId: 0, shown: true, valid: [1, 15] },
          { name: "Weapon 2 Swap", selItemId: 0, shown: true, valid: [] },
          { name: "Helmet", selItemId: 0, shown: true, valid: [5, 6] },
          { name: "Jewel 999", selItemId: 0, shown: false, valid: [7, 8, 9] },
        ],
        items: [{ id: 1, name: "Doom Bow", baseName: "Warmonger Bow" }],
      },
    });

    const slim = await inspectEquippedItems(transport);
    assert.equal(slim.slots.length, 4);
    assert.deepEqual(
      slim.slots.map((s) => s.name),
      ["Weapon 1", "Weapon 2", "Weapon 2 Swap", "Helmet"],
    );
    assert.equal(Object.hasOwn(slim.slots[0] ?? {}, "valid"), false);
    assert.equal(slim.slots[1]?.valid, true);
    assert.equal(slim.slots[2]?.valid, false);
    assert.equal(Object.hasOwn(slim.slots[3] ?? {}, "valid"), false);

    const full = await inspectEquippedItems(transport, { full: true });
    assert.equal(full.slots.length, 5);
    assert.deepEqual(full.slots[0]?.valid, [1, 2, 3, 4]);
    assert.deepEqual(full.slots[1]?.valid, [1, 15]);
    assert.deepEqual(full.slots[2]?.valid, []);
    assert.equal(full.slots[4]?.name, "Jewel 999");
  });

  it("slims skills UI-only gem fields and identical nameZh by default while keeping localized nameZh", async () => {
    const transport = withMethodOverrides({
      list_skills: {
        mainSocketGroup: 1,
        groups: [
          {
            label: "Main",
            enabled: true,
            gems: [
              {
                name: "Spark",
                nameSpec: "Spark",
                nameZh: "电球",
                level: 20,
                quality: 20,
                enabled: true,
                matchesSocket: true,
                naturalMaxLevel: 20,
                color: 3,
                fromNode: false,
                fromItem: false,
              },
              {
                name: "Unknown Gem",
                nameSpec: "Unknown Gem",
                nameZh: "Unknown Gem",
                level: 19,
                enabled: true,
                matchesSocket: false,
                naturalMaxLevel: 20,
                color: 1,
                fromNode: true,
                fromItem: false,
              },
            ],
          },
        ],
      },
    });

    const slim = await inspectSkillGroups(transport);
    const slimGems = Array.isArray(slim.groups[0]?.gems) ? slim.groups[0].gems : [];
    const g0 = isRecord(slimGems[0]) ? slimGems[0] : undefined;
    const g1 = isRecord(slimGems[1]) ? slimGems[1] : undefined;
    assert.ok(g0 !== undefined && g1 !== undefined);
    assert.equal(g0.nameZh, "电球");
    assert.equal(Object.hasOwn(g0, "matchesSocket"), false);
    assert.equal(Object.hasOwn(g0, "naturalMaxLevel"), false);
    assert.equal(Object.hasOwn(g0, "color"), false);
    assert.equal(Object.hasOwn(g0, "fromNode"), false);
    assert.equal(Object.hasOwn(g0, "fromItem"), false);
    assert.equal(Object.hasOwn(g1, "nameZh"), false);

    const full = await inspectSkillGroups(transport, { full: true });
    const fullGems = Array.isArray(full.groups[0]?.gems) ? full.groups[0].gems : [];
    const fg0 = isRecord(fullGems[0]) ? fullGems[0] : undefined;
    const fg1 = isRecord(fullGems[1]) ? fullGems[1] : undefined;
    assert.equal(fg0?.matchesSocket, true);
    assert.equal(fg0?.naturalMaxLevel, 20);
    assert.equal(fg1?.nameZh, "Unknown Gem");
    assert.equal(fg1?.fromNode, true);
  });

  it("slims summary weaponSetState/engineDiagnostics and deduplicates diagnose audit fields while keeping redTextGate 3rd", async () => {
    const healthyTransport = withMethodOverrides({
      get_engine_diagnostics: {
        ok: true,
        game: "poe2",
        mainOutputShield: { installed: true, triggered: false, triggerCount: 0 },
        missingBaseDetector: { installed: true, droppedCount: 0, droppedItems: [] },
        engineWarnings: [],
      },
      get_weapon_set_state: {
        useSecondWeaponSet: false,
        skillWeaponSets: [{ index: 1, set1: true, set2: false }],
        hashOverrides: { "1001": 1, "1002": 2 },
        nodeModes: { "2001": 1, "2002": 2 },
      },
    });
    const worker = createTransportWorkerAdapter(healthyTransport, { pobVersion: "0.23.1" });

    const slimSum = await buildSummary(worker);
    SummaryOutputSchema.parse(slimSum);
    assert.equal(Object.hasOwn(slimSum, "engineDiagnostics"), false);
    assert.equal(Object.hasOwn(slimSum.weaponSetState ?? {}, "hashOverrides"), false);
    assert.equal(Object.hasOwn(slimSum.weaponSetState ?? {}, "nodeModes"), false);
    assert.equal(slimSum.weaponSetState?.useSecondWeaponSet, false);

    const fullSum = await buildSummary(worker, { full: true });
    SummaryOutputSchema.parse(fullSum);
    assert.ok(fullSum.engineDiagnostics !== undefined);
    assert.deepEqual(fullSum.weaponSetState?.hashOverrides, { "1001": 1, "1002": 2 });
    assert.deepEqual(fullSum.weaponSetState?.nodeModes, { "2001": 1, "2002": 2 });

    // When engineDiagnostics reports real warnings/issues, keep it even in default slim summary.
    const degradedTransport = withMethodOverrides({
      get_engine_diagnostics: {
        ok: true,
        game: "poe2",
        mainOutputShield: { installed: true, triggered: true, triggerCount: 1 },
        missingBaseDetector: { installed: true, droppedCount: 0, droppedItems: [] },
        engineWarnings: [{ code: "main_output_nil_recovered" }],
      },
    });
    const degradedSum = await buildSummary(degradedTransport);
    assert.ok(degradedSum.engineDiagnostics !== undefined);

    // Unmounted shields or non-healthy status must stay visible in default slim summary/diagnose.
    const unmountedShieldTransport = withMethodOverrides({
      get_engine_diagnostics: {
        ok: true,
        game: "poe2",
        mainOutputShield: { installed: false, triggered: false, status: "healthy" },
        missingBaseDetector: { installed: true, droppedCount: 0, droppedItems: [] },
        engineWarnings: [],
      },
    });
    const unmountedShieldSum = await buildSummary(unmountedShieldTransport);
    assert.ok(unmountedShieldSum.engineDiagnostics !== undefined);

    const unhealthyStatusTransport = withMethodOverrides({
      get_engine_diagnostics: {
        ok: true,
        game: "poe2",
        mainOutputShield: {
          installed: true,
          triggered: false,
          status: "degraded_nil_main_output",
        },
        missingBaseDetector: { installed: true, droppedCount: 0, droppedItems: [] },
        engineWarnings: [],
      },
    });
    const unhealthyStatusSum = await buildSummary(unhealthyStatusTransport);
    assert.ok(unhealthyStatusSum.engineDiagnostics !== undefined);

    const unmountedDetectorTransport = withMethodOverrides({
      get_engine_diagnostics: {
        ok: true,
        game: "poe2",
        mainOutputShield: { installed: true, triggered: false, status: "healthy" },
        missingBaseDetector: { installed: false, droppedCount: 0, droppedItems: [] },
        engineWarnings: [],
      },
    });
    const unmountedDetectorSum = await buildSummary(unmountedDetectorTransport);
    assert.ok(unmountedDetectorSum.engineDiagnostics !== undefined);

    const slimDiag = await diagnoseBuild(worker, { full: false });
    DiagnoseOutputSchema.parse(slimDiag);
    assert.deepEqual(Object.keys(slimDiag).slice(0, 3), ["ok", "game", "redTextGate"]);
    assert.ok(slimDiag.findings.length > 0);
    assert.equal(Object.hasOwn(slimDiag.audit, "findings"), false);
    assert.equal(Object.hasOwn(slimDiag.audit, "engineDiagnostics"), false);
    assert.equal(Object.hasOwn(slimDiag.summary.weaponSetState ?? {}, "hashOverrides"), false);

    const fullDiag = await diagnoseBuild(worker);
    DiagnoseOutputSchema.parse(fullDiag);
    assert.deepEqual(Object.keys(fullDiag).slice(0, 3), ["ok", "game", "redTextGate"]);
    assert.ok(Array.isArray(fullDiag.audit.findings) && fullDiag.audit.findings.length > 0);
    assert.ok(fullDiag.audit.engineDiagnostics !== undefined);
    assert.deepEqual(fullDiag.summary.weaponSetState?.hashOverrides, { "1001": 1, "1002": 2 });
  });
});
