// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanPointsRecord } from "../src/index.js";

describe("cleanPointsRecord 2-WS and 3-WS pointDisplay normalization", () => {
  it("preserves standard 4-pair (2 weapon set) pointDisplay payloads", () => {
    const cleaned = cleanPointsRecord({
      display: "^7115 / 124  24 / 24  24 / 24  8 / 8",
      used: 115,
      usedMax: 124,
      weaponSets: [
        { used: 24, max: 24 },
        { used: 24, max: 24 },
      ],
      ascUsed: 8,
      ascMax: 8,
      sockets: 3,
    });
    assert.ok(cleaned !== null);
    assert.equal(cleaned.used, 115);
    assert.equal(cleaned.usedMax, 124);
    assert.equal(cleaned.ascUsed, 8);
    assert.equal(cleaned.ascMax, 8);
    assert.equal(cleaned.sockets, 3);
    assert.deepEqual(cleaned.weaponSets, [
      { used: 24, max: 24 },
      { used: 24, max: 24 },
    ]);
  });

  it("repairs 5-pair Master at Arms pointDisplay where upstream bridge.lua mapped WS3 (24/30) onto ascUsed/ascMax", () => {
    const cleaned = cleanPointsRecord({
      display: "117 / 124 | 30 / 30 | 29 / 30 | 24 / 30 | 8 / 8",
      used: 117,
      usedMax: 124,
      weaponSets: [
        { used: 30, max: 30 },
        { used: 29, max: 30 },
      ],
      ascUsed: 24,
      ascMax: 30,
      sockets: 3,
    });
    assert.ok(cleaned !== null);
    assert.equal(cleaned.used, 117);
    assert.equal(cleaned.usedMax, 124);
    assert.equal(cleaned.ascUsed, 8);
    assert.equal(cleaned.ascMax, 8);
    assert.deepEqual(cleaned.weaponSets, [
      { used: 30, max: 30 },
      { used: 29, max: 30 },
      { used: 24, max: 30 },
    ]);
  });

  it("repairs 5-pair Master at Arms pointDisplay after clearing WS3 (0/30) so Ascendancy stays 8/8 instead of 0/30", () => {
    const cleaned = cleanPointsRecord({
      display: "117 / 124  30 / 30  29 / 30  0 / 30  8 / 8",
      used: 117,
      usedMax: 124,
      weaponSets: [
        { used: 30, max: 30 },
        { used: 29, max: 30 },
      ],
      ascUsed: 0,
      ascMax: 30,
      sockets: 3,
    });
    assert.ok(cleaned !== null);
    assert.equal(cleaned.ascUsed, 8);
    assert.equal(cleaned.ascMax, 8);
    assert.deepEqual(cleaned.weaponSets, [
      { used: 30, max: 30 },
      { used: 29, max: 30 },
      { used: 0, max: 30 },
    ]);
  });
});
