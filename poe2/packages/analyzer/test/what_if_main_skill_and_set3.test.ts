// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createInMemorySlotHistory,
  createTransportWorkerAdapter,
  runWhatIf,
  whatIfApply,
  whatIfSkill,
} from "@pob4agents/analyzer";
import { AppError, isRecord, shareCodeToXml } from "@pob4agents/core";
import { normalizeWhatIfSpec } from "../src/what_if/spec.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

describe("what-if mainSocketGroup / mainActiveSkill switching and Set 3 bindings", () => {
  it("normalizes flat and nested skill specs for mainSocketGroup, mainActiveSkill, set3, and Set 3 equipment slots", () => {
    const flat = normalizeWhatIfSpec({
      main_socket_group: "4",
      main_active_skill: 2,
      gem_group: 4,
      set3: "true",
      slot: "主手3",
    });
    assert.equal(flat.mainSocketGroup, 4);
    assert.equal(flat.mainActiveSkill, 2);
    assert.equal(flat.gemGroup, 4);
    assert.equal(flat.set3, true);
    assert.equal(flat.slot, "Weapon 1 Set 3");

    const nested = normalizeWhatIfSpec({
      skill: {
        mainSocketGroup: 3,
        mainSkill: 2,
        group: 3,
        set3: false,
      },
    });
    assert.equal(nested.mainSocketGroup, 3);
    assert.equal(nested.mainActiveSkill, 2);
    assert.equal(nested.gemGroup, 3);
    assert.equal(nested.set3, false);

    for (const bad of [
      { mainSocketGroup: 0 },
      { mainSocketGroup: -1 },
      { mainSocketGroup: 1.5 },
      { mainSocketGroup: "abc" },
      { mainActiveSkill: 0 },
      { mainSocketGroup: 2, set3: "bad" },
      { gemGroup: 1, set1: "nope" },
      { gemGroup: 1, set2: 123 },
    ]) {
      assert.throws(
        () => normalizeWhatIfSpec(bad),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
        JSON.stringify(bad),
      );
    }

    const boolStrings = normalizeWhatIfSpec({ gemGroup: 1, set1: "1", set2: "no", set3: "yes" });
    assert.equal(boolStrings.set1, true);
    assert.equal(boolStrings.set2, false);
    assert.equal(boolStrings.set3, true);

    // Reject prototype-pollution keys in nested config and flat configVars with zero Object.prototype pollution.
    const parsedProtoPayload: unknown = JSON.parse('{"config":{"__proto__":{"polluted":1}}}');
    assert.ok(isRecord(parsedProtoPayload));
    assert.throws(
      () => normalizeWhatIfSpec(parsedProtoPayload),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    assert.equal("polluted" in Object.prototype, false);

    const parsedFlatProto: unknown = JSON.parse('{"configVars":{"constructor":"x"}}');
    assert.ok(isRecord(parsedFlatProto));
    assert.throws(
      () => normalizeWhatIfSpec(parsedFlatProto),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );

    const safeCfg = normalizeWhatIfSpec({ config: { enemyIsBoss: "Pinnacle" } });
    assert.equal(Object.getPrototypeOf(safeCfg.configVars), null);
  });

  it("switches mainSocketGroup/mainActiveSkill in CoW trial (rolls back) and persists on apply", async () => {
    const mock = createStatefulMockBridge();
    const history = createInMemorySlotHistory("main");
    const worker = createTransportWorkerAdapter(mock.transport, { slotHistory: history });

    // Trial switch: reflects group #2 DPS delta and rolls back cleanly.
    const trial = await whatIfSkill(worker, { mainSocketGroup: 2 });
    assert.equal(trial.applied, false);
    assert.equal(trial.verified, true);
    assert.equal(trial.after.primaryDps, 245000);
    assert.equal(mock.getState().mainSocketGroup ?? 1, 1);

    // No-op switch to already-active group #1 fails fast with POE2-NO-OP.
    await assert.rejects(
      () => whatIfSkill(worker, { mainSocketGroup: 1 }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-NO-OP",
    );

    // Out-of-range group or active skill fails fast with POE2-INVALID-ARGS.
    await assert.rejects(
      () => whatIfSkill(worker, { mainSocketGroup: 99 }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    await assert.rejects(
      () => whatIfSkill(worker, { mainSocketGroup: 2, mainActiveSkill: 9 }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );

    // Apply switch with both mainSocketGroup and mainActiveSkill persists to XML & slotHistory.
    const applied = await whatIfApply(worker, {
      ops: [
        { mainSocketGroup: 2, mainActiveSkill: 2 },
        { gemGroup: 2, set3: true },
      ],
    });
    assert.equal(applied.applied, true);
    assert.equal(mock.getState().mainSocketGroup, 2);
    assert.equal(mock.getState().groups[1]?.mainActiveSkill, 2);
    assert.equal(mock.getState().skillWeaponSets[1]?.set3, true);
    assert.ok(worker.lastGoodCode !== null && worker.lastGoodCode.length > 0);
    assert.ok(shareCodeToXml(worker.lastGoodCode).includes('mainSocketGroup="2"'));
    assert.equal(history.getDepths().undoDepth, 0);
    assert.equal(history.getCommittedCode(), worker.lastGoodCode);

    // Repeating set3: true on group #2 now fails fast with POE2-NO-OP.
    await assert.rejects(
      () => runWhatIf(worker, { gemGroup: 2, set3: true }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-NO-OP",
    );
  });
});
