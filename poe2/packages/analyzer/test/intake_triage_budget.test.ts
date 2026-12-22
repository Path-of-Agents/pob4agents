// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type DiagnoseResult, diagnoseBuild } from "../src/audit/deep_audit.js";
import { buildCompactIntakePayload, INTAKE_MAX_JSON_BYTES } from "../src/audit/intake_triage.js";
import { RED_TEXT_PROBE_DEGRADED_WARNING } from "../src/audit/red_text_gate.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

async function buildOversizedDiagnoseResult(
  extraWarnings: readonly string[],
): Promise<DiagnoseResult> {
  const { transport } = createStatefulMockBridge({
    items: [
      {
        id: 1,
        slot: "Weapon 1",
        name: `Oversized Unique Weapon ${"Lightning Stormweaver ".repeat(12)}`,
        baseName: "Crackling Quarterstaff",
        rarity: "UNIQUE",
        type: "Quarterstaff",
        raw: "Rarity: UNIQUE\nOversized Unique Weapon\nCrackling Quarterstaff\n+120 to maximum Mana\n",
      },
      {
        id: 2,
        slot: "Helmet",
        name: `Oversized Helmet ${"Pale Sovereign ".repeat(12)}`,
        baseName: "Kamasan Tiara",
        rarity: "UNIQUE",
        type: "Helmet",
        raw: "Rarity: UNIQUE\nPale Sovereign's Demand\nKamasan Tiara\nGrants Elemental Affinity for each equipped Elemental item\n",
      },
    ],
  });
  const base = await diagnoseBuild(transport, { include: ["items", "skills", "spirit"] });
  return {
    ...base,
    findings: Array.from({ length: 24 }, (_, i) => ({
      category: "audit",
      severity: "warning" as const,
      message: `finding-${i}-${"verbose diagnostic detail ".repeat(10)}`,
    })),
    warnings: [
      ...extraWarnings,
      ...Array.from({ length: 12 }, (_, i) => `non-pinned-warning-${i}-${"x".repeat(160)}`),
    ],
    audit: {
      ...base.audit,
      unsupportedMods: {
        ...base.audit.unsupportedMods,
        coreSuspects: Array.from({ length: 8 }, (_, i) => ({
          kind: "unsimulated_mechanic" as const,
          tier: "core_suspect" as const,
          sourceKind: "unique_item" as const,
          slot: "Weapon 1",
          sourceName: `Suspect Item ${i} ${"LongName".repeat(8)}`,
          line: `Unsimulated modifier ${i} ${"text ".repeat(30)}`,
          affectedDimensions: ["dps" as const],
          directionHint: "likely_understated" as const,
          impactSummary: "High impact",
          gateQuestionZh: `待确认问题 ${i} ${"描述".repeat(40)}`,
        })),
      },
    },
  };
}

describe("intake_triage overflow budget guard", () => {
  it("trims secondary sections before warnings and preserves pinned gate and probe-degraded alerts under 5500B", async () => {
    const gateWarn =
      "[RED-TEXT-GATE] 2 core red-text lines unconfirmed (gateKey=abcdef123456; see pob2 audit)";
    const oversized = await buildOversizedDiagnoseResult([RED_TEXT_PROBE_DEGRADED_WARNING]);
    const payload = buildCompactIntakePayload({
      loadResult: {
        target: "main",
        sourceKind: "url",
        sourceLabel: `https://example.invalid/builds/${"very-long-segment/".repeat(250)}`,
        rev: 4,
      },
      diagnoseResult: oversized,
      redTextGate: { required: true, coreCount: 2, gateKey: "abcdef123456", state: "BLOCKED" },
      warnings: [gateWarn],
      maxBytes: INTAKE_MAX_JSON_BYTES,
    });

    const bytes = Buffer.byteLength(JSON.stringify(payload, null, 2), "utf8");
    assert.ok(
      bytes <= INTAKE_MAX_JSON_BYTES,
      `Expected overflow-guarded intake payload <= ${INTAKE_MAX_JSON_BYTES}B, got ${bytes}B`,
    );
    assert.ok(
      Array.isArray(payload.warnings),
      "Expected pinned warnings array to survive overflow guard",
    );
    const warns = payload.warnings.filter((w): w is string => typeof w === "string");
    assert.ok(
      warns.some((w) => w.startsWith("[RED-TEXT-GATE") && w.includes("abcdef123456")),
      `Expected [RED-TEXT-GATE] alert to survive, got: ${JSON.stringify(warns)}`,
    );
    assert.ok(
      warns.some(
        (w) => w.startsWith("[red-text-probe-degraded]") && w.includes("red_text_probe failed"),
      ),
      `Expected [red-text-probe-degraded] alert to survive, got: ${JSON.stringify(warns)}`,
    );
  });

  it("drops non-pinned warnings cleanly under extreme overflow when no pinned alerts exist", async () => {
    const oversized = await buildOversizedDiagnoseResult([]);
    const payload = buildCompactIntakePayload({
      loadResult: {
        target: "main",
        sourceKind: "url",
        sourceLabel: `https://example.invalid/builds/${"very-long-segment/".repeat(250)}`,
        rev: 5,
      },
      diagnoseResult: oversized,
      redTextGate: { required: false, coreCount: 0, gateKey: null, state: "CLEAR" },
      maxBytes: 2_600,
    });

    const bytes = Buffer.byteLength(JSON.stringify(payload, null, 2), "utf8");
    assert.ok(bytes <= 2_600, `Expected tight payload <= 2600B, got ${bytes}B`);
    assert.equal(payload.warnings, undefined);
    assert.equal(payload.ok, true);
  });
});
