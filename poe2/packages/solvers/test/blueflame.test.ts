// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { type BlueflameEvent, type BlueflameRules, replayBlueflame } from "../src/blueflame.js";

const rules: BlueflameRules = {
  mode: "discharge",
  maxShocks: 2,
  freezeUses: 3,
  cooldownMs: 1023,
  immunityMs: 1000,
  shockConsumption: "oldest",
  protectPartialShock: true,
  energy: { ignite: 1, shock: 2, freeze: 10 },
};
const hit = (at: number, triggered = false): BlueflameEvent => ({
  kind: "hit",
  at,
  triggered,
  durations: { ignite: 4000, shock: 4000 },
});
const pulse = (at: number): BlueflameEvent => ({ kind: "pulse", at });

test("off allows repeat ignites, Frostflame locks until natural expiry", () => {
  const events = [hit(0), hit(100), hit(200), hit(4100)];
  const gains = (mode: BlueflameRules["mode"]) =>
    replayBlueflame(events, { ...rules, mode }).map((x) => x.gain);
  assert.deepEqual(gains("off"), [3, 3, 1, 3]);
  assert.deepEqual(gains("frostflame"), [3, 2, 0, 3]);
});

test("triggered hit claims the second stack without generating energy", () => {
  const events: BlueflameEvent[] = [
    { at: 0, kind: "hit", triggered: false, durations: { shock: 4000 } },
    hit(484, true),
    pulse(517),
    hit(518),
  ];
  const rows = replayBlueflame(events, rules);
  assert.deepEqual(
    rows.map((x) => [x.shocks, x.gain]),
    [
      [1, 2],
      [2, 0],
      [1, 0],
      [1, 0],
    ],
  );
  assert.equal(replayBlueflame(events, { ...rules, protectPartialShock: false }).at(-1)?.gain, 2);
  assert.equal(replayBlueflame(events, { ...rules, shockConsumption: "all" }).at(-1)?.shocks, 0);
});

test("immunity ends before cooldown, pulses on cooldown preserve ignite", () => {
  const rows = replayBlueflame(
    [hit(0), pulse(50), hit(1049), hit(1050), pulse(1072), pulse(1073)],
    rules,
  );
  assert.deepEqual(
    rows.map((x) => x.ignited),
    [true, false, false, true, true, false],
  );
});

test("a late freeze feeds three later discharges but grants energy only once", () => {
  const rows = replayBlueflame(
    [
      hit(0),
      pulse(0),
      { at: 500, kind: "hit", triggered: false, durations: { freeze: 4800 } },
      hit(1200),
      pulse(1200),
      hit(2400),
      pulse(2400),
      hit(3600),
      pulse(3600),
    ],
    rules,
  );
  assert.deepEqual(
    rows.filter((x) => x.consumed.length).map((x) => x.freezeUses),
    [0, 2, 1, 0],
  );
  assert.equal(rows.filter((x) => x.applied.includes("freeze")).length, 1);
  assert.equal(rows.filter((x) => x.consumed.includes("freeze")).length, 3);
});

test("reject invalid input and preserve caller order at equal times", () => {
  assert.throws(() => replayBlueflame([hit(1), pulse(0)], rules), RangeError);
  assert.throws(() => replayBlueflame([hit(Number.NaN)], rules), RangeError);
  assert.equal(replayBlueflame([pulse(0), hit(0)], rules).at(-1)?.ignited, true);
});
