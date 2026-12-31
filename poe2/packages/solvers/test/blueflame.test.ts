// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type BlueflameEvent,
  type BlueflameRules,
  dischargeDamage,
  estimateDischargeHit,
  replayBlueflame,
} from "../src/blueflame.js";

const rules: BlueflameRules = {
  mode: "discharge",
  maxShocks: 2,
  freezeUses: 3,
  cooldownMs: 1023,
  immunityMs: 1000,
  shockConsumption: "oldest",
  protectPartialShock: true,
  freezeConsumption: "all",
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

test("a discharge that ends the whole freeze blocks refreezing for the immunity window", () => {
  const freeze = (at: number): BlueflameEvent => ({
    kind: "hit",
    at,
    triggered: false,
    durations: { ignite: 4000, freeze: 4800 },
  });
  const events = [freeze(0), pulse(67), freeze(1066), freeze(1067), pulse(1090)];
  const run = (freezeConsumption: BlueflameRules["freezeConsumption"]) =>
    replayBlueflame(events, { ...rules, freezeConsumption }).map((x) => [x.freezeUses, x.gain]);
  assert.deepEqual(run("all"), [
    [3, 11],
    [0, 0],
    [0, 0],
    [3, 11],
    [0, 0],
  ]);
  assert.deepEqual(run("one"), [
    [3, 11],
    [2, 0],
    [2, 0],
    [2, 1],
    [1, 0],
  ]);
});

test("shock consumption order decides which expiry survives", () => {
  const shock = (at: number, duration: number): BlueflameEvent => ({
    kind: "hit",
    at,
    triggered: false,
    durations: { ignite: 4000, shock: duration },
  });
  const events = [shock(0, 2000), shock(100, 4000), pulse(200), pulse(2000)];
  const left = (shockConsumption: BlueflameRules["shockConsumption"]) =>
    replayBlueflame(events, { ...rules, shockConsumption }).map((x) => x.shocks);
  assert.deepEqual(left("oldest"), [1, 2, 1, 1]);
  assert.deepEqual(left("newest"), [1, 2, 1, 0]);
});

test("spending one use at a time, a late freeze feeds three discharges for one energy gain", () => {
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
    { ...rules, freezeConsumption: "one" },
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

test("a discharge reports what it spent and the pre-event inventory", () => {
  const events: BlueflameEvent[] = [
    { at: 0, kind: "hit", triggered: false, durations: { ignite: 4000, shock: 4000 } },
    { at: 100, kind: "hit", triggered: false, durations: { shock: 4000, freeze: 4800 } },
    pulse(200),
  ];
  const last = (over: Partial<BlueflameRules>) =>
    replayBlueflame(events, { ...rules, ...over }).at(-1);
  const all = last({});
  assert.deepEqual(all?.before, { ignited: true, shocks: 2, freezeUses: 3 });
  assert.deepEqual(all?.spent, { ignite: 1, shock: 1, freeze: 3 });
  assert.deepEqual([all?.ignited, all?.shocks, all?.freezeUses], [false, 1, 0]);
  assert.deepEqual(last({ freezeConsumption: "one", shockConsumption: "all" })?.spent, {
    ignite: 1,
    shock: 2,
    freeze: 1,
  });
  assert.deepEqual(last({ mode: "frostflame" })?.spent, { ignite: 0, shock: 0, freeze: 0 });
});

test("conversion and gain see only the bases of ailments spent, then final types are gated", () => {
  const base = { fire: 100, lightning: 40, cold: 200 };
  const ignite = { ignite: 1, shock: 0, freeze: 0 };
  // Blueflame with 46% gained as Fire and 10% gained as Lightning.
  const resolve = ({ fire, lightning, cold }: typeof base) => {
    const total = fire + lightning + cold;
    return { fire: total * 0.46, lightning: lightning + total * 0.1, cold: cold + fire };
  };
  assert.deepEqual(dischargeDamage(base, ignite, resolve), { fire: 46, lightning: 0, cold: 0 });
  assert.deepEqual(
    dischargeDamage(base, ignite, ({ fire }) => ({ fire: 0, lightning: 0, cold: fire })),
    {
      fire: 0,
      lightning: 0,
      cold: 0,
    },
  );
  assert.deepEqual(dischargeDamage(base, { ...ignite, shock: 1 }, resolve), {
    fire: 64.4,
    lightning: 54,
    cold: 0,
  });
  assert.deepEqual(dischargeDamage(base, { ignite: 0, shock: 0, freeze: 1 }, resolve), {
    fire: 0,
    lightning: 0,
    cold: 200,
  });
});

test("three or four Freeze uses scale only the Cold source, including its gain to other elements", () => {
  const base = { fire: 100, lightning: 40, cold: 200 };
  const resolve = ({ fire, lightning, cold }: typeof base) => ({
    fire: (fire + lightning + cold) / 2,
    lightning: lightning + (fire + lightning + cold) / 4,
    cold: cold + fire,
  });
  for (const freeze of [3, 4]) {
    const rows = replayBlueflame(
      [
        {
          at: 0,
          kind: "hit",
          triggered: false,
          durations: { ignite: 4000, shock: 4000, freeze: 4800 },
        },
        pulse(200),
      ],
      { ...rules, freezeUses: freeze },
    );
    const last = rows.at(-1);
    assert.ok(last);
    assert.deepEqual(
      dischargeDamage(base, last.spent, resolve),
      freeze === 3
        ? { fire: 370, lightning: 225, cold: 700 }
        : { fire: 470, lightning: 275, cold: 900 },
    );
  }
});

test("independent elements keep the two-argument result and invalid damage is rejected", () => {
  const ignite = { ignite: 1, shock: 0, freeze: 0 };
  const damage = { fire: 32, lightning: 10, cold: 90 };
  assert.deepEqual(dischargeDamage(damage, { ignite: 1, shock: 2, freeze: 3 }), {
    fire: 32,
    lightning: 10,
    cold: 270,
  });
  assert.throws(() => dischargeDamage(damage, { ...ignite, freeze: -1 }), RangeError);
  assert.throws(() => dischargeDamage({ ...damage, cold: Number.NaN }, ignite), RangeError);
  assert.throws(() => dischargeDamage(damage, ignite, () => ({ ...damage, cold: -1 })), RangeError);
  assert.throws(
    () => dischargeDamage({ ...damage, cold: Number.MAX_VALUE }, { ...ignite, freeze: 3 }),
    RangeError,
  );
});

const rolls = { fire: 10, lightning: 20, cold: 50 };
const inventory = { ignited: true, shocks: 1, freezeUses: 0 };

test("a spent shock can qualify for increased damage independently of damage taken", () => {
  const event = { before: inventory, spent: { ignite: 1, shock: 1, freeze: 0 } };
  const support = estimateDischargeHit(rolls, event, "support", "before");
  assert.equal(support?.shocksForTaken, 0);
  assert.equal(support?.hasElementalAilment, true);
  assert.equal(
    estimateDischargeHit(rolls, event, "support", "remaining")?.hasElementalAilment,
    false,
  );
  const weapon = estimateDischargeHit(rolls, event, "weapon", "remaining");
  assert.equal(weapon?.shocksForTaken, 1);
  assert.equal(weapon?.hasElementalAilment, true);
  assert.equal(weapon?.damage.lightning, 0);
  const two = { ...event, before: { ...inventory, shocks: 2 } };
  assert.equal(estimateDischargeHit(rolls, two, "support", "remaining")?.shocksForTaken, 1);
  const fireOnly = { before: { ...inventory, shocks: 0 }, spent: { ...event.spent, shock: 0 } };
  assert.equal(
    estimateDischargeHit(rolls, fireOnly, "weapon", "before")?.hasElementalAilment,
    false,
  );
});

test("resolve one full roll, then gate repeated Freeze hits independently", () => {
  for (const freeze of [3, 4]) {
    const event = {
      before: { ...inventory, shocks: 0, freezeUses: freeze },
      spent: { ignite: 1, shock: 0, freeze },
    };
    const support = estimateDischargeHit(
      rolls,
      event,
      "support",
      "remaining",
      ({ fire, lightning, cold }) => ({
        fire: (fire + lightning + cold) / 2,
        lightning,
        cold: cold + fire,
      }),
    );
    assert.ok(support);
    assert.equal(support.copies, freeze);
    assert.deepEqual(support.damage, { fire: 40, cold: 60 * freeze, lightning: 0, chaos: 0 });
    assert.equal(support.shocksForTaken, 0);
    assert.deepEqual(
      support.groups.map((g) => [g.count, g.frozen, g.hasElementalAilment, g.damage.fire]),
      [
        [1, true, true, 40],
        [freeze - 2, true, true, 0],
        [1, false, false, 0],
      ],
    );
    assert.equal(estimateDischargeHit(rolls, event, "weapon", "remaining")?.copies, 1);
  }
});

test("explicit conversion to chaos survives the experimental elemental gates", () => {
  const event = { before: inventory, spent: { ignite: 0, shock: 1, freeze: 0 } };
  const result = estimateDischargeHit(
    { fire: 279, lightning: 279.5, cold: 698.5 },
    event,
    "support",
    "before",
    ({ fire, lightning, cold }) => ({
      fire: 0,
      lightning: 0,
      cold: 0,
      convertedChaos: fire + lightning + cold,
    }),
  );
  assert.equal(result?.damage.chaos, 1257);
  assert.equal(estimateDischargeHit(rolls, event, "weapon", "before"), null);
  assert.equal(
    estimateDischargeHit(
      rolls,
      { ...event, spent: { ...event.spent, shock: 0 } },
      "support",
      "before",
    ),
    null,
  );
  assert.throws(
    () =>
      estimateDischargeHit(
        rolls,
        { ...event, spent: { ...event.spent, shock: 2 } },
        "support",
        "before",
      ),
    RangeError,
  );
  assert.throws(
    () =>
      estimateDischargeHit(rolls, event, "support", "before", () => ({
        ...rolls,
        convertedChaos: -1,
      })),
    RangeError,
  );
});

test("Mana Tempest contributes Lightning once, while converted Cold and Chaos repeat", () => {
  const event = {
    before: { ...inventory, freezeUses: 3 },
    spent: { ignite: 1, shock: 1, freeze: 3 },
  };
  const run = (gain: number) =>
    estimateDischargeHit(rolls, event, "support", "remaining", ({ fire, lightning, cold }) => ({
      fire: 0,
      lightning: lightning + gain,
      cold: cold + fire,
      convertedChaos: 5,
    }));
  assert.deepEqual(run(0)?.damage, { fire: 0, lightning: 20, cold: 180, chaos: 15 });
  const result = run(17);
  assert.ok(result);
  assert.deepEqual(result.damage, { fire: 0, lightning: 37, cold: 180, chaos: 15 });
  assert.deepEqual(
    result.groups.map((g) => g.damage.lightning),
    [37, 0, 0],
  );
  const weapon = estimateDischargeHit(rolls, event, "weapon", "before");
  assert.deepEqual(weapon?.damage, { fire: 10, lightning: 0, cold: 0, chaos: 0 });
  assert.equal(weapon?.groups.length, 1);
  assert.throws(
    () => estimateDischargeHit({ ...rolls, cold: Number.MAX_VALUE }, event, "support", "remaining"),
    RangeError,
  );
});

test("partial Freeze and remaining Shock determine conditions after each spend", () => {
  const event = {
    before: { ...inventory, freezeUses: 3 },
    spent: { ignite: 1, shock: 1, freeze: 2 },
  };
  const partial = estimateDischargeHit(rolls, event, "support", "remaining");
  assert.deepEqual(
    partial?.groups.map((g) => g.frozen),
    [true, true],
  );
  for (const shocks of [1, 2]) {
    const last = estimateDischargeHit(
      rolls,
      { before: { ...inventory, shocks, freezeUses: 1 }, spent: { ...event.spent, freeze: 1 } },
      "support",
      "remaining",
    );
    assert.equal(last?.frozen, false);
    assert.equal(last?.hasElementalAilment, shocks === 2);
  }
});
