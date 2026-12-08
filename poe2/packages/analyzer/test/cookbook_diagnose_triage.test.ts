// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createTransportWorkerAdapter,
  diagnoseBuild,
  triageRedTextWithCookbook,
} from "@pob4agents/analyzer";
import { type BridgeTransport, ok } from "@pob4agents/core";
import type { CookbookRuntimeBundle } from "@pob4agents/schema";
import { createStatefulMockBridge } from "./mock_bridge.js";

function makeOverrideTransport(
  overrides: Readonly<Record<string, Record<string, unknown>>>,
  fallback: BridgeTransport,
): BridgeTransport {
  return {
    async start() {
      return fallback.start();
    },
    async request(req) {
      if (Object.hasOwn(overrides, req.method)) {
        const hit = overrides[req.method];
        if (hit !== undefined) {
          return ok({ id: req.id, ok: true, result: hit, durationMs: 0.1 });
        }
      }
      return fallback.request(req);
    },
    async health() {
      return fallback.health();
    },
    async close() {
      return fallback.close();
    },
  };
}

describe("Cookbook diagnose triage: migrated rules & cross-patch auto-downgrade", () => {
  it("routes Glacial Bolt to redTextGate (cookbook_gate) and Verglas / Verisium Manifestations to cookbookNotes", () => {
    const res = triageRedTextWithCookbook(
      { activeWeaponSet: 1, canUseBonded: false },
      {
        enginePatch: "0.5.5",
        skillGroups: [
          {
            index: 1,
            enabled: true,
            gems: [
              { name: "Glacial Bolt", enabled: true, isSupport: false },
              { name: "Verglas", enabled: true, isSupport: true },
            ],
          },
          {
            index: 2,
            enabled: true,
            gems: [{ name: "Verisium Manifestations", enabled: true, isSupport: false }],
          },
        ],
      },
    );

    assert.equal(res.audit.gate.required, true);
    assert.equal(res.audit.coreSuspects.length, 1);
    const gateEntry = res.audit.coreSuspects[0];
    assert.equal(gateEntry?.kind, "cookbook_gate");
    assert.equal(gateEntry?.cookbookSlug, "glacial-bolt-crystal-overlap-500ms");
    assert.ok((gateEntry?.gateQuestionZh ?? "").includes("500ms"));
    assert.ok(res.audit.confirmPrompts.some((p) => p.includes("500ms")));

    const noteSlugs = res.cookbookNotes.map((n) => n.slug);
    assert.deepEqual(noteSlugs, [
      "verglas-ice-crystal-extra-cold",
      "verisium-manifestations-unsimulated",
    ]);
    assert.equal(
      res.cookbookNotes.every((n) => n.stale === false),
      true,
    );
  });

  it("does NOT trigger redTextGate when only advisory Cookbook skills (Verglas, Verisium) are present", () => {
    const res = triageRedTextWithCookbook(
      { activeWeaponSet: 1, canUseBonded: false },
      {
        enginePatch: "0.5.5",
        skillGroups: [
          {
            index: 1,
            enabled: true,
            gems: [
              { name: "Verglas", enabled: true, isSupport: true },
              { name: "Verisium Manifestations", enabled: true, isSupport: false },
            ],
          },
        ],
      },
    );

    assert.equal(res.audit.gate.required, false);
    assert.equal(res.audit.coreSuspects.length, 0);
    assert.equal(res.cookbookNotes.length, 2);
  });

  it("auto-downgrades Glacial Bolt from redTextGate to stale cookbookNotes under 1.0.0 patch in diagnoseBuild", async () => {
    const base = createStatefulMockBridge({
      stats: {
        CombinedDPS: 42000,
        TotalEHP: 18000,
        Life: 2400,
        Spirit: 100,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 25,
      },
    });
    const transport = makeOverrideTransport(
      {
        deep_audit_probe: {
          treeVersion: "1_0",
          pob2Version: "0.15.0",
          resists: {
            Fire: { final: 75, total: 95, cap: 75 },
            Cold: { final: 75, total: 95, cap: 75 },
            Lightning: { final: 75, total: 95, cap: 75 },
            Chaos: { final: 25, total: 25, cap: 75 },
          },
        },
        list_skills: {
          mainSocketGroup: 1,
          groups: [
            {
              index: 1,
              enabled: true,
              gems: [
                { name: "Glacial Bolt", enabled: true, isSupport: false },
                { name: "Verglas", enabled: true, isSupport: true },
              ],
            },
          ],
        },
        red_text_probe: {
          activeWeaponSet: 1,
          canUseBonded: false,
          items: [],
          passives: [],
          customMods: [],
          unsimulatedSkills: [],
          foxIdolUnsimulated: [],
        },
      },
      base.transport,
    );
    const worker = createTransportWorkerAdapter(transport);
    const diag = await diagnoseBuild(worker);

    assert.equal(diag.redTextGate.required, false);
    const glacialNote = diag.cookbookNotes.find(
      (n) => n.slug === "glacial-bolt-crystal-overlap-500ms",
    );
    assert.ok(glacialNote !== undefined);
    assert.equal(glacialNote.stale, true);
    assert.equal(glacialNote.downgradedFromGate, true);
    assert.match(glacialNote.staleNoticeZh ?? "", /0\.5\.5.*1\.0/);
  });

  it("matches equipped unique item triggers via diagnoseBuild", async () => {
    const customBundle: CookbookRuntimeBundle = {
      schemaVersion: 1,
      generatedFrom: "test",
      counts: { total: 1, active: 1, needsReverify: 0, upstreamFixed: 0, retired: 0 },
      entries: [
        {
          slug: "custom-unique-note",
          title: "Custom Unique Note",
          title_zh: "自定义暗金备注",
          category: "unique",
          severity: "advisory",
          status: "active",
          triggers: { items: ["widowhail"] },
          misconception: "Ignores quiver bonus scaling.",
          misconception_zh: "忽略箭袋加成。",
          summary: "Verify quiver explicit roll scaling.",
          summary_zh: "核对箭袋显式词缀加成。",
          evidence_tier: "empirical_verified",
          patch_verified: "0.5.5",
          verified_at: "2026-12-08",
          contributor: "tester",
          sources: [{ type: "ingame_test", ref: "In-game bow test" }],
        },
      ],
      archived: [],
    };
    const base = createStatefulMockBridge();
    const transport = makeOverrideTransport(
      {
        list_items: {
          slots: [{ name: "Weapon 1", selItemId: 1 }],
          items: [
            {
              id: 1,
              name: "Widowhail",
              baseName: "Crude Bow",
              rarity: "UNIQUE",
              type: "Bow",
              raw: "Rarity: UNIQUE\nWidowhail\nCrude Bow",
            },
          ],
        },
        red_text_probe: {
          activeWeaponSet: 1,
          items: [],
          passives: [],
          customMods: [],
          unsimulatedSkills: [],
          foxIdolUnsimulated: [],
        },
      },
      base.transport,
    );
    const worker = createTransportWorkerAdapter(transport);
    const diag = await diagnoseBuild(worker, {
      cookbookBundle: customBundle,
      enginePatch: "0.5.5",
    });
    assert.equal(diag.cookbookNotes.length, 1);
    assert.equal(diag.cookbookNotes[0]?.slug, "custom-unique-note");
  });
});
