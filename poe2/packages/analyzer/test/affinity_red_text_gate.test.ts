// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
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
import { collectUnparsedAffinityNamesFromProbeItems } from "../src/audit/affinity_red_text.js";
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
        // The cookbook resolves its item context first (the cookbook carries
        // item-triggered entries), so the gate's own fetch is the second call
        // of a phase. Failing that one is what degrades the gate.
        if (listItemsCalls === 2) {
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
    // Two fetches per phase: the cookbook's item context, then the gate's own.
    assert.equal(listItemsCalls, 4);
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

  it("degrades red_text_gate when local catalog misses a probed affinity and recovers on same-rev retry", async () => {
    const fullCatalog = loadAffinityCatalog({ assetsDir: ASSETS_DIR }).catalog;
    const partialCatalog = {
      ...fullCatalog,
      entries: fullCatalog.entries.filter((e) => e.nameEn !== "Greater Fulmination Affinity"),
    };
    const tmpAssetsDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-partial-affinity-assets-"));
    try {
      const luaDir = path.join(tmpAssetsDir, "lua");
      const dataDir = path.join(tmpAssetsDir, "data");
      fs.mkdirSync(luaDir, { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(luaDir, "headless_runner.lua"), "-- test stub\n", "utf8");
      fs.writeFileSync(path.join(dataDir, "mechanics_facts.json"), "{}\n", "utf8");
      fs.writeFileSync(path.join(dataDir, "default_weights.json"), "{}\n", "utf8");
      fs.writeFileSync(
        path.join(dataDir, "affinity_catalog.json.gz"),
        zlib.gzipSync(Buffer.from(JSON.stringify(partialCatalog), "utf8")),
      );

      const rawById = makeRawById();
      const worker = createScriptedWorker(async (action, params) => {
        if (action === "red_text_probe") {
          return { ...makeUntaggedV027Probe() };
        }
        if (action === "list_items") {
          return { ...makeListItemsFixture() };
        }
        if (action === "item_raw") {
          const id = typeof params.id === "number" ? params.id : 0;
          return { raw: rawById.get(id) ?? "" };
        }
        return {};
      });

      const rec: RedTextGateSlotState = { rev: 19 };
      const firstGate = await refreshSlotRedTextGate(rec, worker, { assetsDir: tmpAssetsDir });
      assert.equal(firstGate.required, false);
      assert.equal(readSlotGate(rec), undefined);
      assert.equal(rec.redTextProbeDegradedRev, 19);
      assert.equal(evaluateRedTextGate(rec, firstGate).warning, RED_TEXT_PROBE_DEGRADED_WARNING);

      const recovered = await ensureSlotRedTextGate(rec, worker);
      assert.equal(recovered.required, true);
      assert.ok(recovered.coreCount >= 1);
      assert.equal(rec.redTextProbeDegradedRev, undefined);
      assert.equal(readSlotGate(rec)?.rev, 19);
      assert.equal(readSlotGate(rec)?.summary.required, true);
    } finally {
      fs.rmSync(tmpAssetsDir, { recursive: true, force: true });
    }
  });

  it("reconstructs and deduplicates Chinese affinity grant lines in probe.items without degrading red_text_gate", () => {
    const cnMoltenJewelRaw = [
      "Rarity: UNIQUE",
      "苍白王谕",
      "蓝宝石",
      "Implicits: 0",
      "获得 低阶熔火亲和",
    ].join("\n");
    const moltenTriaged = triageRedTextWithCookbook(
      {
        items: [
          {
            slot: "Jewel 32671",
            itemId: 1,
            itemName: "苍白王谕",
            rarity: "UNIQUE",
            isJewel: true,
            isFlaskOrCharm: false,
            inWeaponSetActive: true,
            line: "获得 低阶熔火亲和",
            extraFragment: "获得 低阶熔火亲和",
            parseFailure: "extra",
          },
        ],
      },
      {
        equippedItemDetails: [
          {
            slotName: "Jewel 32671",
            itemName: "Pale Sovereign's Demand",
            nameZh: "苍白王谕",
            baseName: "Sapphire",
            rarity: "UNIQUE",
            type: "Jewel",
            rawText: cnMoltenJewelRaw,
          },
        ],
        assetsDir: ASSETS_DIR,
        lang: "zh-CN",
      },
    );
    assert.equal(moltenTriaged.affinityReconstructed, true);

    const cnFulminationJewelRaw = [
      "Rarity: UNIQUE",
      "苍白王谕",
      "蓝宝石",
      "Implicits: 0",
      "获得 高阶雷鸣亲和",
    ].join("\n");
    const fulminationEquipped = [
      {
        slotName: "Jewel 32671",
        itemName: "Pale Sovereign's Demand",
        nameZh: "苍白王谕",
        baseName: "Sapphire",
        rarity: "UNIQUE",
        type: "Jewel",
        rawText: cnFulminationJewelRaw,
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

    const settledCn = triageRedTextWithCookbook(
      {
        items: [
          {
            slot: "Jewel 32671",
            itemId: 1,
            itemName: "苍白王谕",
            rarity: "UNIQUE",
            isJewel: true,
            isFlaskOrCharm: false,
            inWeaponSetActive: true,
            line: "获得 高阶雷鸣亲和",
            extraFragment: "获得 高阶雷鸣亲和",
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
      { equippedItemDetails: fulminationEquipped, assetsDir: ASSETS_DIR, lang: "zh-CN" },
    );
    assert.equal(settledCn.affinityReconstructed, true);
    assert.equal(settledCn.audit.gate.required, false);
    assert.equal(settledCn.audit.coreSuspects.length, 0);

    const unsettledCn = triageRedTextWithCookbook(
      {
        items: [
          {
            slot: "Jewel 32671",
            itemId: 1,
            itemName: "苍白王谕",
            rarity: "UNIQUE",
            isJewel: true,
            isFlaskOrCharm: false,
            inWeaponSetActive: true,
            line: "获得 高阶雷鸣亲和",
            extraFragment: "获得 高阶雷鸣亲和",
            parseFailure: "extra",
          },
        ],
      },
      { equippedItemDetails: fulminationEquipped, assetsDir: ASSETS_DIR, lang: "zh-CN" },
    );
    assert.equal(unsettledCn.affinityReconstructed, true);
    assert.equal(unsettledCn.audit.gate.required, true);
    assert.equal(unsettledCn.audit.coreSuspects.length, 1);
    assert.equal(unsettledCn.audit.coreSuspects[0]?.kind, "unsimulated_mechanic");
  });

  it("ignores inactive weapon-set affinity lines in probe.items symmetrically with auditBuildAffinities", () => {
    const inactiveProbe = {
      items: [
        {
          slot: "Weapon 1 Swap",
          itemId: 9,
          itemName: "Swapped Item",
          rarity: "UNIQUE",
          isJewel: false,
          isFlaskOrCharm: false,
          inWeaponSetActive: false,
          line: "Grants Greater Fulmination Affinity",
          extraFragment: "Grants Greater Fulmination Affinity",
          parseFailure: "extra",
        },
      ],
    };
    assert.equal(collectUnparsedAffinityNamesFromProbeItems(inactiveProbe).size, 0);

    const res = triageRedTextWithCookbook(inactiveProbe, {
      equippedItemDetails: [
        {
          slotName: "Jewel 32671",
          itemName: "Pale Sovereign's Demand",
          baseName: "Sapphire",
          rarity: "UNIQUE",
          type: "Jewel",
          rawText: PALE_JEWEL_RAW,
          inactive: true,
          shown: false,
        },
      ],
      assetsDir: ASSETS_DIR,
      lang: "zh-CN",
    });
    assert.equal(res.affinityReconstructed, true);
    assert.equal(res.audit.gate.required, false);
  });
});
