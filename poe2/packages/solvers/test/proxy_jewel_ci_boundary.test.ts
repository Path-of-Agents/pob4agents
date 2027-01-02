// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inferPoe2BuildProfile } from "../src/tree/proxy_jewel.js";

describe("Proxy jewel Chaos Inoculation detection boundary", () => {
  it("does not misclassify life === 0 or NaN as Chaos Inoculation", () => {
    const zeroLife = inferPoe2BuildProfile({
      baseStats: { Life: 0, EnergyShield: 4000, Mana: 500, TotalDPS: 100_000 },
    });
    const nanLife = inferPoe2BuildProfile({
      baseStats: { Life: Number.NaN, EnergyShield: 4000, Mana: 500, TotalDPS: 100_000 },
    });
    const realCi = inferPoe2BuildProfile({
      baseStats: { Life: 1, EnergyShield: 4000, Mana: 500, TotalDPS: 100_000 },
    });

    assert.equal(zeroLife.isCi, false);
    assert.equal(nanLife.isCi, false);
    assert.equal(realCi.isCi, true);
  });
});
