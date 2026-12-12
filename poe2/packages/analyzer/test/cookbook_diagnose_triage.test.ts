// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createTransportWorkerAdapter,
  diagnoseBuild,
  type RedTextGateSlotState,
  recordSlotRedTextAck,
  refreshSlotRedTextGate,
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

function buildNotableAndSwapFixtureBundle(): CookbookRuntimeBundle {
  return {
    schemaVersion: 1,
    generatedFrom: "test",
    counts: { total: 4, active: 4, needsReverify: 0, upstreamFixed: 0, retired: 0 },
    entries: [
      {
        slug: "regular-notable-note",
        title: "Regular Notable Note",
        title_zh: "普通天赋大点备注",
        category: "interaction",
        severity: "advisory",
        status: "active",
        triggers: { passives: ["heart of ice"] },
        misconception: "Ignores regular notable interaction.",
        misconception_zh: "忽略普通天赋大点机制。",
        summary: "Heart of Ice cold penetration edge case.",
        summary_zh: "冰霜之心冰穿透边界提醒。",
        evidence_tier: "empirical_verified",
        patch_verified: "0.5.5",
        verified_at: "2026-12-08",
        contributor: "tester",
        sources: [{ type: "ingame_test", ref: "In-game cold hit test" }],
      },
      {
        slug: "inactive-ws2-notable-gate",
        title: "Inactive WS2 Notable Gate",
        title_zh: "未激活武器组2天赋大点闸门",
        category: "interaction",
        severity: "gate",
        status: "active",
        triggers: { passives: ["heart of flame"] },
        misconception: "Should not trigger from inactive WS2-only notable.",
        misconception_zh: "不应由未激活的武器组2天赋触发。",
        summary: "Heart of Flame WS2-only gate.",
        summary_zh: "火焰之心仅武器组2生效。",
        gate_question: "Is Weapon Set 2 active?",
        gate_question_zh: "武器组2当前是否激活？",
        evidence_tier: "empirical_verified",
        patch_verified: "0.5.5",
        verified_at: "2026-12-08",
        contributor: "tester",
        sources: [{ type: "ingame_test", ref: "In-game WS2 notable test" }],
      },
      {
        slug: "compound-skill-notable-note",
        title: "Compound Skill + Notable",
        title_zh: "技能与大点组合备注",
        category: "interaction",
        severity: "advisory",
        status: "active",
        triggers: {
          all_of: [{ skills: ["frostbolt"], passives: ["heart of ice"] }],
        },
        misconception: "Assumes full scaling.",
        misconception_zh: "误以为全额生效。",
        summary: "Verify Frostbolt + Heart of Ice interaction.",
        summary_zh: "核对寒冰弹配冰霜之心实测。",
        evidence_tier: "empirical_verified",
        patch_verified: "0.5.5",
        verified_at: "2026-12-08",
        contributor: "tester",
        sources: [{ type: "ingame_test", ref: "In-game Frostbolt test" }],
      },
      {
        slug: "inactive-swap-weapon-note",
        title: "Inactive Swap Weapon",
        title_zh: "未激活副手武器",
        category: "unique",
        severity: "advisory",
        status: "active",
        triggers: { items: ["widowhail"] },
        misconception: "Should not trigger from inactive WS2 swap.",
        misconception_zh: "不应由未激活的武器组2副手触发。",
        summary: "Widowhail note.",
        summary_zh: "黑寡妇备注。",
        evidence_tier: "empirical_verified",
        patch_verified: "0.5.5",
        verified_at: "2026-12-08",
        contributor: "tester",
        sources: [{ type: "ingame_test", ref: "In-game swap test" }],
      },
    ],
    archived: [],
  };
}

/**
 * The shipped cookbook is stamped `1.0.0`, so its gates stay live on a 1.0.0 engine. These two
 * entries reproduce the old `0.5.5` stamp to keep the cross-patch auto-downgrade contract covered.
 */
function buildStaleGateFixtureBundle(): CookbookRuntimeBundle {
  return {
    schemaVersion: 1,
    generatedFrom: "test",
    counts: { total: 2, active: 2, needsReverify: 0, upstreamFixed: 0, retired: 0 },
    entries: [
      {
        slug: "glacial-bolt-crystal-overlap-500ms",
        title: "Glacial Bolt: Single-Crystal Baseline & 500ms Non-Self -80% Penalty",
        title_zh: "冰川弩箭：单冰晶面板基线与 500ms 非自身击碎 -80% 惩罚",
        category: "skill",
        severity: "gate",
        status: "active",
        triggers: { skills: ["glacial bolt", "冰川弩箭"] },
        misconception: "Assuming PoB2 multiplies overlapping Ice Crystals.",
        misconception_zh: "误以为 PoB2 已乘算多冰晶重叠伤害。",
        summary: "PoB2 calculates a single Ice Crystal explosion only.",
        summary_zh: "PoB2 仅按单颗冰晶爆炸算 DPS。",
        gate_question: "Are your Ice Crystals shattered by minions within 500ms of forming?",
        gate_question_zh: "你的冰晶会在 500ms 内被召唤物打碎吗？",
        evidence_tier: "engine_verified",
        patch_verified: "0.5.5",
        verified_at: "2026-12-08",
        contributor: "tester",
        sources: [{ type: "pob2_lua", ref: "PoB2 Data/Skills/act_str.lua:9922" }],
      },
      {
        slug: "hollow-form-shield-wall-mainhand-aps",
        title: "Martial Artist Hollow Form + Shield Wall",
        title_zh: "武圣虚空魅影内嵌盾墙",
        category: "interaction",
        severity: "gate",
        status: "active",
        triggers: {
          all_of: [
            {
              skills: ["shield wall", "盾墙"],
              passives: ["hollow form technique", "martial artist", "形虚式", "武圣"],
            },
          ],
        },
        misconception: "Comparing main-hand weapons with PoB2's Shield Wall Speed.",
        misconception_zh: "用 PoB2 盾墙面板攻速直接对比单手武器底材。",
        summary: "Shield Wall uses its own attack time while Hollow Form clones use weapon APS.",
        summary_zh: "盾墙按自身攻时结算，而分身频率由主手局地攻速决定。",
        gate_question: "Is Shield Wall socketed inside Hollow Form with a Slam detonator?",
        gate_question_zh: "盾墙是否内嵌于虚空魅影并与猛击交替引爆？",
        evidence_tier: "engine_verified",
        patch_verified: "0.5.5",
        verified_at: "2026-12-08",
        contributor: "tester",
        sources: [{ type: "pob2_lua", ref: "PoB2 Data/Skills/act_str.lua:17334" }],
      },
    ],
    archived: [],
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

  it("auto-downgrades a 0.5.5-stamped gate to a stale cookbookNote on a 1.0.0 engine, while the shipped 1.0.0 entry gates", async () => {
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
    const diag = await diagnoseBuild(worker, { cookbookBundle: buildStaleGateFixtureBundle() });

    assert.equal(diag.redTextGate.required, false);
    const glacialNote = diag.cookbookNotes.find(
      (n) => n.slug === "glacial-bolt-crystal-overlap-500ms",
    );
    assert.ok(glacialNote !== undefined);
    assert.equal(glacialNote.stale, true);
    assert.equal(glacialNote.downgradedFromGate, true);
    assert.match(glacialNote.staleNoticeZh ?? "", /0\.5\.5.*1\.0/);

    // The shipped entry is verified for 1.0.0, so the same build now trips a live gate rather
    // than a stale note: that is the behavioural change this re-verification ships.
    const shipped = await diagnoseBuild(worker);
    assert.equal(shipped.redTextGate.required, true);
    assert.equal(
      shipped.cookbookNotes.some((n) => n.slug === "glacial-bolt-crystal-overlap-500ms"),
      false,
    );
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

  it("keeps refreshSlotRedTextGate and diagnoseBuild identical on 1_0 stale downgrade and item/passive gate ack preservation", async () => {
    // (a) 1_0 build with a 0.5.5-stamped Glacial Bolt gate entry -> BOTH auto-downgrade to required=false.
    const staleGateBundle = buildStaleGateFixtureBundle();
    const baseStale = createStatefulMockBridge();
    const staleTransport = makeOverrideTransport(
      {
        get_build_info: { level: 92, className: "Mercenary", treeVersion: "1_0" },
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
              gems: [{ name: "Glacial Bolt", enabled: true, isSupport: false }],
            },
          ],
        },
        red_text_probe: {
          treeVersion: "1_0",
          activeWeaponSet: 1,
          items: [],
          passives: [],
          customMods: [],
          unsimulatedSkills: [],
          foxIdolUnsimulated: [],
        },
      },
      baseStale.transport,
    );
    const staleWorker = createTransportWorkerAdapter(staleTransport);
    const slotStateStale: RedTextGateSlotState = { rev: 1 };
    const gateFromRefresh = await refreshSlotRedTextGate(slotStateStale, staleWorker, {
      cookbookBundle: staleGateBundle,
    });
    const diagStale = await diagnoseBuild(staleWorker, { cookbookBundle: staleGateBundle });
    assert.equal(gateFromRefresh.required, false);
    assert.equal(diagStale.redTextGate.required, false);
    assert.equal(gateFromRefresh.gateKey, diagStale.redTextGate.gateKey);

    // (b) Item + passive triggered Cookbook gate -> identical gateKey & ackedGateKey preserved across refresh.
    const gateBundle: CookbookRuntimeBundle = {
      schemaVersion: 1,
      generatedFrom: "test",
      counts: { total: 1, active: 1, needsReverify: 0, upstreamFixed: 0, retired: 0 },
      entries: [
        {
          slug: "item-passive-combo-gate",
          title: "Item + Passive Combo Gate",
          title_zh: "装备与大点联动闸门",
          category: "interaction",
          severity: "gate",
          status: "active",
          triggers: {
            all_of: [{ items: ["widowhail"], passives: ["falcon dive"] }],
          },
          misconception: "Assumes PoB2 applies quiver multiplier to attack speed notable.",
          misconception_zh: "误以为 PoB2 同步放大箭袋攻速大点。",
          summary: "Confirm in-game attack speed with Widowhail + Falcon Dive.",
          summary_zh: "请确认黑寡妇配猎鹰俯冲的实测攻速。",
          gate_question: "Does your in-game attack speed match PoB2?",
          gate_question_zh: "游戏内实际攻速与 PoB2 面板一致吗？",
          evidence_tier: "empirical_verified",
          patch_verified: "0.5.5",
          verified_at: "2026-12-08",
          contributor: "tester",
          sources: [{ type: "ingame_test", ref: "In-game attack speed frame count" }],
        },
      ],
      archived: [],
    };
    const baseCombo = createStatefulMockBridge();
    const comboTransport = makeOverrideTransport(
      {
        get_build_info: { level: 90, className: "Ranger", treeVersion: "0_5" },
        deep_audit_probe: {
          treeVersion: "0_5",
          pob2Version: "0.14.0",
          resists: {
            Fire: { final: 75, total: 95, cap: 75 },
            Cold: { final: 75, total: 95, cap: 75 },
            Lightning: { final: 75, total: 95, cap: 75 },
            Chaos: { final: 25, total: 25, cap: 75 },
          },
        },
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
        get_tree_state: {
          allocatedNodes: [501],
          allocatedPassiveNames: ["Falcon Dive"],
          overrides: {},
        },
        red_text_probe: {
          treeVersion: "0_5",
          activeWeaponSet: 1,
          items: [],
          passives: [],
          customMods: [],
          unsimulatedSkills: [],
          foxIdolUnsimulated: [],
        },
      },
      baseCombo.transport,
    );
    const comboWorker = createTransportWorkerAdapter(comboTransport);
    const diagCombo = await diagnoseBuild(comboWorker, { cookbookBundle: gateBundle });
    assert.equal(diagCombo.redTextGate.required, true);
    assert.ok(diagCombo.redTextGate.gateKey !== null);

    const slotStateCombo: RedTextGateSlotState = { rev: 2 };
    const refreshed1 = await refreshSlotRedTextGate(slotStateCombo, comboWorker, {
      cookbookBundle: gateBundle,
    });
    assert.equal(refreshed1.required, true);
    assert.equal(refreshed1.gateKey, diagCombo.redTextGate.gateKey);

    // Ack the gate and re-run refreshSlotRedTextGate -> ackedGateKey must remain intact.
    recordSlotRedTextAck(slotStateCombo, refreshed1, refreshed1.gateKey ?? undefined);
    assert.equal(slotStateCombo.ackedGateKey, diagCombo.redTextGate.gateKey);
    const refreshed2 = await refreshSlotRedTextGate(slotStateCombo, comboWorker, {
      cookbookBundle: gateBundle,
    });
    assert.equal(refreshed2.gateKey, diagCombo.redTextGate.gateKey);
    assert.equal(slotStateCombo.ackedGateKey, diagCombo.redTextGate.gateKey);
  });

  it("matches regular passive notables and all_of triggers in diagnoseBuild while excluding inactive weapon-swap items", async () => {
    const tmpEngine = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cookbook-tree-"));
    try {
      const treeDir = path.join(tmpEngine, "TreeData", "0_5");
      fs.mkdirSync(treeDir, { recursive: true });
      fs.writeFileSync(path.join(tmpEngine, "Launch.lua"), "-- stub\n", "utf8");
      fs.writeFileSync(path.join(tmpEngine, "GameVersions.lua"), "-- stub\n", "utf8");
      fs.writeFileSync(
        path.join(treeDir, "tree.lua"),
        [
          "return {",
          "  nodes = {",
          '    [7001] = { name = "Heart of Ice", isNotable = true, stats = { "30% increased Cold Damage" } },',
          '    [7002] = { name = "Heart of Flame", isNotable = true, stats = { "30% increased Fire Damage" } },',
          "  },",
          "}",
        ].join("\n"),
        "utf8",
      );

      const bundle = buildNotableAndSwapFixtureBundle();

      const base = createStatefulMockBridge();
      const transport = makeOverrideTransport(
        {
          deep_audit_probe: {
            treeVersion: "0_5",
            pob2Version: "0.14.0",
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
                gems: [{ name: "Frostbolt", enabled: true, isSupport: false }],
              },
            ],
          },
          list_items: {
            slots: [
              { name: "Weapon 1", selItemId: 1 },
              { name: "Weapon 1 Swap", selItemId: 2 },
            ],
            items: [
              {
                id: 1,
                name: "Active Wand",
                baseName: "Withered Wand",
                rarity: "RARE",
                type: "Wand",
                raw: "Rarity: RARE\nActive Wand\nWithered Wand",
              },
              {
                id: 2,
                name: "Widowhail",
                baseName: "Crude Bow",
                rarity: "UNIQUE",
                type: "Bow",
                raw: "Rarity: UNIQUE\nWidowhail\nCrude Bow",
              },
            ],
          },
          get_tree_state: {
            allocatedNodes: [7001, 7002],
            nodeModes: { "7001": 0, "7002": 2 },
            overrides: {},
          },
          red_text_probe: {
            treeVersion: "0_5",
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
        engineDir: tmpEngine,
        enginePatch: "0.5.5",
        cookbookBundle: bundle,
      });

      const slugs = diag.cookbookNotes.map((n) => n.slug);
      assert.ok(
        slugs.includes("regular-notable-note"),
        `Expected regular notable hit, got ${slugs}`,
      );
      assert.ok(slugs.includes("compound-skill-notable-note"), `Expected all_of hit, got ${slugs}`);
      assert.equal(
        slugs.includes("inactive-swap-weapon-note"),
        false,
        "Inactive Weapon 1 Swap item must NOT trigger Cookbook notes under activeWeaponSet=1",
      );
      assert.equal(
        diag.redTextGate.required,
        false,
        "Inactive WS2-only notable (allocMode=2) must NOT trigger Cookbook gate under activeWeaponSet=1",
      );
      const slotStateWs: RedTextGateSlotState = { rev: 3 };
      const gateWs = await refreshSlotRedTextGate(slotStateWs, worker, {
        engineDir: tmpEngine,
        enginePatch: "0.5.5",
        cookbookBundle: bundle,
      });
      assert.equal(gateWs.required, false);
      assert.equal(gateWs.gateKey, diag.redTextGate.gateKey);
    } finally {
      fs.rmSync(tmpEngine, { recursive: true, force: true });
    }
  });

  it("prioritizes cookbook_gate (priority 0) above 3+ item/passive red-text core suspects so gate_question is never crowded out", () => {
    const res = triageRedTextWithCookbook(
      {
        activeWeaponSet: 1,
        canUseBonded: false,
        items: [
          {
            slot: "Weapon 1",
            itemName: "Unique Alpha",
            rarity: "UNIQUE",
            inWeaponSetActive: true,
            line: "Gain 25% of Damage as Extra Chaos Damage",
          },
          {
            slot: "Body Armour",
            itemName: "Unique Beta",
            rarity: "UNIQUE",
            inWeaponSetActive: true,
            line: "Gain 30% of Damage as Extra Fire Damage",
          },
          {
            slot: "Helmet",
            itemName: "Unique Gamma",
            rarity: "UNIQUE",
            inWeaponSetActive: true,
            line: "Gain 20% of Damage as Extra Cold Damage",
          },
        ],
        passives: [
          {
            nodeId: 99,
            dn: "Custom Keystone",
            nodeType: "Keystone",
            allocMode: 0,
            activeWeaponSet: 1,
            line: "Hits deal 50% more Damage against Chilled enemies",
          },
        ],
      },
      {
        enginePatch: "0.5.5",
        skillGroups: [
          {
            index: 1,
            enabled: true,
            gems: [{ name: "Glacial Bolt", enabled: true, isSupport: false }],
          },
        ],
      },
    );

    assert.equal(res.audit.gate.required, true);
    assert.equal(res.audit.coreSuspects.length, 3);
    assert.equal(res.audit.coreSuspects[0]?.kind, "cookbook_gate");
    assert.equal(res.audit.coreSuspects[0]?.cookbookSlug, "glacial-bolt-crystal-overlap-500ms");
    assert.ok(
      res.audit.confirmPrompts.some((p) => p.includes("500ms")),
      "Expected Glacial Bolt gate_question to remain in confirmPrompts despite 4 other core suspects",
    );
    assert.equal(
      res.audit.impactful.some((e) => e.cookbookSlug === "glacial-bolt-crystal-overlap-500ms"),
      false,
    );
  });

  it("degrades gracefully with an observable [cookbook-degraded] warning when mechanics_cookbook.json.gz is corrupted", () => {
    const tmpAssets = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cookbook-corrupt-"));
    try {
      const dataDir = path.join(tmpAssets, "data");
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(dataDir, "mechanics_cookbook.json.gz"), "not-valid-gzip", "utf8");

      const res = triageRedTextWithCookbook(
        { activeWeaponSet: 1 },
        {
          assetsDir: tmpAssets,
          enginePatch: "0.5.5",
          skillGroups: [
            {
              index: 1,
              enabled: true,
              gems: [{ name: "Glacial Bolt", enabled: true, isSupport: false }],
            },
          ],
        },
      );
      assert.equal(res.audit.gate.required, false);
      assert.deepEqual(res.cookbookNotes, []);
      assert.ok(
        res.cookbookWarnings.some((w) => w.startsWith("[cookbook-degraded]")),
        `Expected [cookbook-degraded] warning, got: ${JSON.stringify(res.cookbookWarnings)}`,
      );
    } finally {
      fs.rmSync(tmpAssets, { recursive: true, force: true });
    }
  });

  it("deduplicates red_text_probe unsimulatedSkills when covered by curated cookbook_gate entries", () => {
    const res = triageRedTextWithCookbook(
      {
        activeWeaponSet: 1,
        unsimulatedSkills: [
          {
            skillName: "Tempest Bell",
            isMainGroup: true,
            issue: "#2123",
            reason: "Bell cadence unsimulated.",
          },
          {
            skillName: "Cast on Critical (Meta Energy)",
            isMainGroup: true,
            issue: "#181/#2166",
            reason: "Meta energy unsimulated.",
          },
          {
            skillName: "Infernal Cry",
            isMainGroup: true,
            issue: "#714",
            reason: "Exert cadence unsimulated.",
          },
        ],
      },
      { enginePatch: "0.5.5" },
    );

    assert.equal(res.audit.gate.required, true);
    // Meta Energy is archived as upstream_fixed (PoB2 1.0 simulates it), so only Tempest Bell is
    // deduplicated against a curated gate and the Cast on Critical probe row now surfaces itself.
    assert.equal(res.audit.filteredByRule.duplicate, 1);
    assert.equal(res.audit.coreSuspects.length, 3);
    assert.equal(res.audit.coreSuspects.filter((e) => e.kind === "cookbook_gate").length, 1);
    assert.ok(
      res.audit.coreSuspects.some(
        (e) => e.cookbookSlug === "tempest-bell-shockwave-and-ailment-extra",
      ),
    );
    assert.ok(
      res.audit.coreSuspects.some(
        (e) =>
          e.kind === "unsimulated_mechanic" && e.sourceName === "Cast on Critical (Meta Energy)",
      ),
      "Expected the archived Meta Energy entry to stop suppressing the Cast on Critical probe row",
    );
    assert.equal(
      res.audit.coreSuspects.some((e) => e.cookbookSlug === "meta-energy-trigger-rate-unsimulated"),
      false,
    );
    assert.ok(
      res.audit.coreSuspects.some(
        (e) => e.kind === "unsimulated_mechanic" && e.sourceName === "Infernal Cry",
      ),
    );
  });

  it("gates Martial Artist Hollow Form + Shield Wall while avoiding false positives on plain Shield Wall builds", () => {
    // 1. Plain Shield Wall build (Warrior/Titan without Hollow Form or Martial Artist): zero cookbook_gate or note.
    const plainShieldWall = triageRedTextWithCookbook(
      { activeWeaponSet: 1, canUseBonded: false, ascendClassName: "Titan" },
      {
        enginePatch: "0.5.5",
        skillGroups: [
          {
            index: 1,
            enabled: true,
            gems: [
              { name: "Shield Wall", enabled: true, isSupport: false },
              { name: "Earthquake", enabled: true, isSupport: false },
            ],
          },
        ],
      },
    );
    assert.equal(plainShieldWall.audit.gate.required, false);
    assert.equal(
      plainShieldWall.audit.coreSuspects.some(
        (e) => e.cookbookSlug === "hollow-form-shield-wall-mainhand-aps",
      ),
      false,
    );
    assert.equal(
      plainShieldWall.cookbookNotes.some((n) => n.slug === "hollow-form-shield-wall-mainhand-aps"),
      false,
    );

    // 2. Martial Artist + Hollow Form without Shield Wall: zero false positive.
    const martialArtistNoSw = triageRedTextWithCookbook(
      { activeWeaponSet: 1, canUseBonded: false, ascendClassName: "Martial Artist" },
      {
        enginePatch: "0.5.5",
        allocatedPassives: ["Hollow Form Technique"],
        skillGroups: [
          {
            index: 1,
            enabled: true,
            gems: [{ name: "Hollow Form", enabled: true, isSupport: false }],
          },
        ],
      },
    );
    assert.equal(martialArtistNoSw.audit.gate.required, false);
    assert.equal(
      martialArtistNoSw.cookbookNotes.some(
        (n) => n.slug === "hollow-form-shield-wall-mainhand-aps",
      ),
      false,
    );

    // 3. Martial Artist + Hollow Form + Shield Wall under 0.5.5 -> triggers cookbook_gate.
    const hollowFormSw055 = triageRedTextWithCookbook(
      { activeWeaponSet: 1, canUseBonded: false, ascendClassName: "Martial Artist" },
      {
        enginePatch: "0.5.5",
        allocatedPassives: ["Hollow Form Technique"],
        skillGroups: [
          {
            index: 1,
            enabled: true,
            gems: [
              { name: "Hollow Form", enabled: true, isSupport: false },
              { name: "Shield Wall", enabled: true, isSupport: false },
              { name: "Earthquake", enabled: true, isSupport: false },
            ],
          },
        ],
      },
    );
    assert.equal(hollowFormSw055.audit.gate.required, true);
    const hfGate = hollowFormSw055.audit.coreSuspects.find(
      (e) =>
        e.kind === "cookbook_gate" && e.cookbookSlug === "hollow-form-shield-wall-mainhand-aps",
    );
    assert.ok(hfGate !== undefined);
    assert.ok((hfGate.gateQuestionZh ?? "").includes("虚空魅影"));

    // 4. Same build with a 0.5.5-stamped entry under 1.0.0 -> auto-downgrades from cookbook_gate to
    // stale cookbookNotes; the shipped 1.0.0 entry keeps gating on that same engine.
    const hfProbe = { activeWeaponSet: 1, canUseBonded: false, ascendClassName: "Martial Artist" };
    const hfSkillGroups = [
      {
        index: 1,
        enabled: true,
        gems: [
          { name: "Hollow Form", enabled: true, isSupport: false },
          { name: "Shield Wall", enabled: true, isSupport: false },
        ],
      },
    ];
    const hollowFormSw100Stale = triageRedTextWithCookbook(hfProbe, {
      enginePatch: "1.0.0",
      cookbookBundle: buildStaleGateFixtureBundle(),
      allocatedPassives: ["Hollow Form Technique"],
      skillGroups: hfSkillGroups,
    });
    assert.equal(hollowFormSw100Stale.audit.gate.required, false);
    const hfStale = hollowFormSw100Stale.cookbookNotes.find(
      (n) => n.slug === "hollow-form-shield-wall-mainhand-aps",
    );
    assert.ok(hfStale !== undefined);
    assert.equal(hfStale.stale, true);
    assert.equal(hfStale.downgradedFromGate, true);

    const hollowFormSw100 = triageRedTextWithCookbook(hfProbe, {
      enginePatch: "1.0.0",
      allocatedPassives: ["Hollow Form Technique"],
      skillGroups: hfSkillGroups,
    });
    assert.equal(hollowFormSw100.audit.gate.required, true);
    assert.ok(
      hollowFormSw100.audit.coreSuspects.some(
        (e) =>
          e.kind === "cookbook_gate" && e.cookbookSlug === "hollow-form-shield-wall-mainhand-aps",
      ),
    );
  });
});
