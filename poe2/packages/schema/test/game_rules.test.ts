// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS,
  MAX_CHARACTER_LEVEL,
  MAX_GEM_LEVEL,
  MAX_NODE_ALLOC_MODE,
  MAX_WEAPON_SET_POINTS,
  NODE_ALLOC_MODES,
  WEAPON_SET_POINTS_CEILING,
} from "../src/index.js";

describe("game-rule limits", () => {
  // Pinned on purpose: changing a game rule must show up as a diff here too.
  it("pins every limit to its current value", () => {
    assert.deepEqual(
      {
        NODE_ALLOC_MODES,
        MAX_NODE_ALLOC_MODE,
        MAX_GEM_LEVEL,
        MAX_CHARACTER_LEVEL,
        MAX_WEAPON_SET_POINTS,
        MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS,
        WEAPON_SET_POINTS_CEILING,
      },
      {
        NODE_ALLOC_MODES: [0, 1, 2, 3],
        MAX_NODE_ALLOC_MODE: 3,
        MAX_GEM_LEVEL: 40,
        MAX_CHARACTER_LEVEL: 100,
        MAX_WEAPON_SET_POINTS: 24,
        MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS: 30,
        WEAPON_SET_POINTS_CEILING: 124,
      },
    );
  });

  // Flag validators bound allocMode as 0..MAX while schemas list the literals:
  // both must accept the same set.
  it("lists exactly the alloc modes 0..MAX_NODE_ALLOC_MODE", () => {
    assert.deepEqual(
      NODE_ALLOC_MODES,
      Array.from({ length: MAX_NODE_ALLOC_MODE + 1 }, (_, mode) => mode),
    );
  });
});
