// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { type DualDischargeOptions, estimateDualDischarge } from "../src/dual-discharge.js";

const options: DualDischargeOptions = {
  durationMs: 2000,
  weaponCooldownMs: 1000,
  shockCondition: "remaining",
  weapon: { base: { fire: 100, lightning: 0, cold: 0 } },
  support: { base: { fire: 10, lightning: 20, cold: 50 } },
};
const ignite = {
  at: 0,
  before: { ignited: true, shocks: 0, freezeUses: 0 },
  spent: { ignite: 1, shock: 0, freeze: 0 },
};
const fireShock = { ...ignite, weaponApplies: { shock: true } };
const triple = { ...ignite, weaponApplies: { shock: true, freezeUses: 3 } };

test("weapon Shock starts one additional support hit; host excluded", () => {
  const out = estimateDualDischarge([fireShock], options);
  assert.equal(out.hits, 3);
  assert.equal(out.weaponDamage, 100);
  assert.equal(out.supportDamage, 30);
  assert.equal(out.dps, 65);
  assert.equal(out.trace[0]?.followUp?.shocksForTaken, 0);
  assert.equal(out.trace[0]?.initial?.shocksForTaken, 0);
});

test("simultaneous applications share the first hit; only remaining Freeze gets the bonus", () => {
  const out = estimateDualDischarge([triple], {
    ...options,
    damagePerHit: ({ damage: d, frozen }) => (d.fire + d.cold + d.lightning) * (frozen ? 2 : 1),
  });
  assert.equal(out.hits, 5);
  assert.equal(out.damage, 100 + 10 + 140 + 100 + 50);
  assert.deepEqual(
    out.trace[0]?.followUp?.groups.map((g) => [g.damage.lightning, g.frozen]),
    [
      [20, true],
      [0, true],
      [0, false],
    ],
  );
});

test("weapon cooldown suppresses applications but not initial support, including ties", () => {
  const out = estimateDualDischarge(
    [0, 0, 999, 1000].map((at) => ({ ...fireShock, at })),
    options,
  );
  assert.deepEqual(
    out.trace.map((r) => r.hits),
    [3, 1, 1, 3],
  );
  assert.equal(out.weaponReadyAtMs, 2000);
  assert.equal(out.dps, 140);
  assert.equal(estimateDualDischarge([fireShock], { ...options, weaponReadyAtMs: 1 }).hits, 1);
});

test("separate conversions preserve Chaos on repeats, weapon does not require a new ailment", () => {
  const result = estimateDualDischarge([ignite, { ...triple, at: 1000 }], {
    ...options,
    weapon: {
      ...options.weapon,
      resolveHit: () => ({ fire: 0, cold: 0, lightning: 0, convertedChaos: 7 }),
    },
    support: {
      ...options.support,
      resolveHit: () => ({ fire: 0, cold: 0, lightning: 0, convertedChaos: 3 }),
    },
  });
  assert.deepEqual(
    result.trace.map((row) => row.damage),
    [10, 19],
  );
  assert.equal(result.hits, 7);
});

test("only Ignite fires the weapon; no phantom application or loss of residual Shock", () => {
  const out = estimateDualDischarge(
    [
      {
        ...fireShock,
        before: { ...ignite.before, shocks: 2 },
        spent: { ...ignite.spent, shock: 1 },
      },
      {
        ...triple,
        at: 1000,
        before: { ignited: false, shocks: 1, freezeUses: 0 },
        spent: { ignite: 0, shock: 1, freeze: 0 },
      },
    ],
    options,
  );
  assert.equal(out.trace[0]?.followUp?.shocksForTaken, 1);
  assert.equal(out.trace[1]?.weapon, null);
  assert.equal(out.trace[1]?.hits, 1);
  assert.equal(
    estimateDualDischarge([{ ...ignite, weaponApplies: { freezeUses: 4 } }], options).hits,
    6,
  );
});

test("empty windows, invalid times and invalid damage", () => {
  assert.equal(estimateDualDischarge([], options).dps, 0);
  assert.throws(() => estimateDualDischarge([], { ...options, durationMs: 0 }), RangeError);
  assert.throws(() => estimateDualDischarge([{ ...ignite, at: 2000 }], options), RangeError);
  assert.throws(() => estimateDualDischarge([{ ...ignite, at: 1 }, ignite], options), RangeError);
  assert.throws(
    () => estimateDualDischarge([ignite], { ...options, damagePerHit: () => Number.NaN }),
    RangeError,
  );
  assert.throws(
    () => estimateDualDischarge([{ ...ignite, weaponApplies: { freezeUses: -1 } }], options),
    RangeError,
  );
});
