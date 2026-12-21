// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  type AnalyzerWorker,
  createTransportWorkerAdapter,
  ensureSlotRedTextGate,
  evaluateRedTextGate,
  probeAndTriageRedText,
  RED_TEXT_PROBE_DEGRADED_WARNING,
  type RedTextGateSlotState,
  refreshSlotRedTextGate,
  triageRedTextWithCookbook,
} from "@pob4agents/analyzer";
import { loadAffinityCatalog } from "@pob4agents/game-store";
import { createStatefulMockBridge } from "./mock_bridge.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(TEST_DIR, "../../../../assets");

const PALE_JEWEL_RAW = [
  "Rarity: UNIQUE",
  "Pale Sovereign's Demand",
  "Sapphire",
  "Implicits: 0",
  "Grants Greater Fulmination Affinity",
].join("\n");

const LIGHTNING_SLOTS = [
  "Weapon 1",
  "Helmet",
  "Body Armour",
  "Gloves",
  "Boots",
  "Amulet",
  "Ring 1",
] as const;

function makeLightningItemRaw(slot: string): string {
  return [
    "Rarity: RARE",
    `Storm ${slot}`,
    "Expert Base",
    "Implicits: 0",
    "{tags:lightning,resistance}+30% to Lightning Resistance",
  ].join("\n");
}

function makeUntaggedV027Probe(): Readonly<Record<string, unknown>> {
  return {
    items: [],
    passives: [],
    customMods: [],
    unsimulatedSkills: [],
    affinityEngineStatus: [
      {
        slot: "Jewel 32671",
        itemName: "Pale Sovereign's Demand",
        affinityKey: "greater fulmination affinity",
        line: "Grants Greater Fulmination Affinity",
        engineHasAffinities: true,
        engineTag: "lightning",
        engineTagCount: 0,
        thresholds: [1, 2, 3, 4, 5, 6, 7].map((n) => ({
          minItems: n,
          parsed: n !== 6,
          engineActive: false,
          line: `tier ${n}`,
        })),
      },
    ],
  };
}

function makeListItemsFixture(): Readonly<Record<string, unknown>> {
  const slots: Array<Record<string, unknown>> = [
    { name: "Jewel 32671", selItemId: 1, shown: true },
  ];
  const items: Array<Record<string, unknown>> = [
    {
      id: 1,
      name: "Pale Sovereign's Demand",
      baseName: "Sapphire",
      rarity: "UNIQUE",
      type: "Jewel",
    },
  ];
  LIGHTNING_SLOTS.forEach((slotName, idx) => {
    const id = idx + 2;
    slots.push({ name: slotName, selItemId: id, shown: true });
    items.push({
      id,
      name: `Storm ${slotName}`,
      baseName: "Expert Base",
      rarity: "RARE",
      type: slotName,
    });
  });
  return { slots, items };
}

function makeRawById(): ReadonlyMap<number, string> {
  const map = new Map<number, string>([[1, PALE_JEWEL_RAW]]);
  LIGHTNING_SLOTS.forEach((slotName, idx) => {
    map.set(idx + 2, makeLightningItemRaw(slotName));
  });
  return map;
}

function createScriptedWorker(
  handler: (action: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>,
): AnalyzerWorker {
  const { transport } = createStatefulMockBridge();
  const baseWorker = createTransportWorkerAdapter(transport, { slotName: "affinity_gate_test" });
  return {
    ...baseWorker,
    call: async (action, params) => handler(action, params ?? {}),
    getLocale: () => "zh-CN",
  };
}

function readSlotGate(rec: RedTextGateSlotState): RedTextGateSlotState["redTextGate"] {
  return rec.redTextGate;
}

describe("affinity red-text probe degradation and self-retirement guards", () => {
  it("marks gate degraded on list_items failure and recovers core tiers on same-rev retry", async () => {
    const rawById = makeRawById();
    let listItemsCalls = 0;
    const worker = createScriptedWorker(async (action, params) => {
      if (action === "red_text_probe") {
        return { ...makeUntaggedV027Probe() };
      }
      if (action === "list_items") {
        listItemsCalls += 1;
        if (listItemsCalls === 1) {
          throw new Error("transient list_items timeout");
        }
        return { ...makeListItemsFixture() };
      }
      if (action === "item_raw") {
        const id = typeof params.id === "number" ? params.id : 0;
        return { raw: rawById.get(id) ?? "" };
      }
      return {};
    });

    const rec: RedTextGateSlotState = { rev: 7 };
    const firstRun = await probeAndTriageRedText(worker, { assetsDir: ASSETS_DIR });
    assert.equal(firstRun.probeOk, false);
    assert.equal(firstRun.audit.gate.required, false);

    // Reset call counter and run through the real gate cache lifecycle.
    listItemsCalls = 0;
    const firstGate = await refreshSlotRedTextGate(rec, worker, { assetsDir: ASSETS_DIR });
    assert.equal(firstGate.required, false);
    assert.equal(readSlotGate(rec), undefined);
    assert.equal(rec.redTextProbeDegradedRev, 7);
    const degradedDecision = evaluateRedTextGate(rec, firstGate);
    assert.equal(degradedDecision.warning, RED_TEXT_PROBE_DEGRADED_WARNING);

    // Same rev retry via ensureSlotRedTextGate must NOT hit a zero-CORE cache; it must recover [CORE].
    const secondGate = await ensureSlotRedTextGate(rec, worker);
    assert.equal(listItemsCalls, 2);
    assert.equal(secondGate.required, true);
    assert.ok(secondGate.coreCount >= 1);
    assert.equal(rec.redTextProbeDegradedRev, undefined);
    assert.equal(readSlotGate(rec)?.rev, 7);
    assert.equal(readSlotGate(rec)?.summary.required, true);
  });

  it("marks gate degraded on item_raw failure and preserves an already cached rev gate", async () => {
    const rawById = makeRawById();
    let failItemRaw = true;
    const worker = createScriptedWorker(async (action, params) => {
      if (action === "red_text_probe") {
        return { ...makeUntaggedV027Probe() };
      }
      if (action === "list_items") {
        return { ...makeListItemsFixture() };
      }
      if (action === "item_raw") {
        const id = typeof params.id === "number" ? params.id : 0;
        if (failItemRaw && id === 1) {
          throw new Error("transient item_raw RPC failure");
        }
        return { raw: rawById.get(id) ?? "" };
      }
      return {};
    });

    const rec: RedTextGateSlotState = { rev: 11 };
    const firstGate = await refreshSlotRedTextGate(rec, worker, { assetsDir: ASSETS_DIR });
    assert.equal(firstGate.required, false);
    assert.equal(readSlotGate(rec), undefined);
    assert.equal(rec.redTextProbeDegradedRev, 11);

    // Second call at same rev recovers [CORE] once item_raw succeeds.
    failItemRaw = false;
    const recovered = await ensureSlotRedTextGate(rec, worker);
    assert.equal(recovered.required, true);
    assert.ok(recovered.coreCount >= 1);
    assert.equal(readSlotGate(rec)?.summary.required, true);
    const cachedGateKey = readSlotGate(rec)?.summary.gateKey;
    assert.ok(cachedGateKey !== null && cachedGateKey !== undefined);

    // Subsequent transient item_raw failure on same rev must preserve the cached [CORE] gate.
    failItemRaw = true;
    const preserved = await refreshSlotRedTextGate(rec, worker, { assetsDir: ASSETS_DIR });
    assert.equal(preserved.required, true);
    assert.equal(preserved.gateKey, cachedGateKey);
    assert.equal(readSlotGate(rec)?.summary.gateKey, cachedGateKey);
  });

  it("suppresses residual probe.items lines when an affinity is 100% natively settled", () => {
    const equippedItemDetails = [
      {
        slotName: "Jewel 32671",
        itemName: "Pale Sovereign's Demand",
        baseName: "Sapphire",
        rarity: "UNIQUE",
        type: "Jewel",
        rawText: PALE_JEWEL_RAW,
      },
      ...LIGHTNING_SLOTS.map((slotName) => ({
        slotName,
        itemName: `Storm ${slotName}`,
        baseName: "Expert Base",
        rarity: "RARE",
        type: slotName,
        rawText: makeLightningItemRaw(slotName),
      })),
    ];

    const res = triageRedTextWithCookbook(
      {
        items: [
          {
            slot: "Jewel 32671",
            itemId: 1,
            itemName: "Pale Sovereign's Demand",
            rarity: "UNIQUE",
            isJewel: true,
            isFlaskOrCharm: false,
            inWeaponSetActive: true,
            line: "Grants Greater Fulmination Affinity",
            extraFragment: "Grants Greater Fulmination Affinity",
            parseFailure: "extra",
          },
        ],
        affinityEngineStatus: [
          {
            slot: "Jewel 32671",
            itemName: "Pale Sovereign's Demand",
            affinityKey: "greater fulmination affinity",
            line: "Grants Greater Fulmination Affinity",
            engineHasAffinities: true,
            engineTag: "lightning",
            engineTagCount: 7,
            thresholds: [1, 2, 3, 4, 5, 6, 7].map((n) => ({
              minItems: n,
              parsed: true,
              engineActive: true,
              line: `tier ${n}`,
            })),
          },
        ],
      },
      { equippedItemDetails, assetsDir: ASSETS_DIR, lang: "zh-CN" },
    );

    assert.equal(res.affinityReconstructed, true);
    assert.equal(res.audit.gate.required, false);
    assert.equal(res.audit.coreSuspects.length, 0);
    assert.equal(res.audit.impactful.length, 0);
  });

  it("resolves official Chinese grantTextCn and legacy mixed CN aliases to the same affinity entry", () => {
    const index = loadAffinityCatalog({ assetsDir: ASSETS_DIR });
    const byCnGrant = index.lookupByText("获得 低阶熔火亲和");
    const byLegacyMixed = index.lookupByText("获得 Lesser Molten Affinity");
    const byCnName = index.lookupByText("低阶熔火亲和");
    assert.ok(byCnGrant !== null);
    assert.equal(byCnGrant.statId, byLegacyMixed?.statId);
    assert.equal(byCnGrant.statId, byCnName?.statId);
    assert.equal(byCnGrant.grantTextCn, "获得 低阶熔火亲和");
  });
});
