// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BuildInfoSchema,
  DAEMON_RPC_PARAMS,
  EvalNodePathsRequestSchema,
  MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS,
  MAX_CHARACTER_LEVEL,
  MAX_GEM_LEVEL,
  MAX_GEM_QUALITY,
  MAX_ITEM_QUALITY,
  MAX_NODE_ALLOC_MODE,
  MAX_WEAPON_SET_POINTS,
  NODE_ALLOC_MODES,
  TreeRouteSpecInputSchema,
  WEAPON_SET_POINTS_CEILING,
} from "../src/index.js";

interface Parser {
  safeParse(value: unknown): { readonly success: boolean };
}

function accepts(schema: Parser, value: unknown): boolean {
  return schema.safeParse(value).success;
}

describe("game-rule limits", () => {
  // Pinned on purpose: changing a game rule must show up as a diff here too.
  it("pins every limit to its current value", () => {
    assert.deepEqual(
      {
        NODE_ALLOC_MODES,
        MAX_NODE_ALLOC_MODE,
        MAX_GEM_LEVEL,
        MAX_GEM_QUALITY,
        MAX_ITEM_QUALITY,
        MAX_CHARACTER_LEVEL,
        MAX_WEAPON_SET_POINTS,
        MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS,
        WEAPON_SET_POINTS_CEILING,
      },
      {
        NODE_ALLOC_MODES: [0, 1, 2, 3],
        MAX_NODE_ALLOC_MODE: 3,
        MAX_GEM_LEVEL: 40,
        MAX_GEM_QUALITY: 50,
        MAX_ITEM_QUALITY: 50,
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

// Each schema must take its bound from the limit: a literal copy that drifts
// from the constant fails here.
describe("schemas bounded by the game-rule limits", () => {
  const rpc = DAEMON_RPC_PARAMS;
  const evalRequest = (allocMode: number) => ({
    candidates: [{ key: "k", mode: "add", nodeIds: [1], allocMode }],
  });
  const cases: readonly (readonly [string, Parser, (value: number) => unknown, number])[] = [
    ["skills_supports.gem_level", rpc.skills_supports, (v) => ({ gem_level: v }), MAX_GEM_LEVEL],
    [
      "skills_supports.gem_quality",
      rpc.skills_supports,
      (v) => ({ gem_quality: v }),
      MAX_GEM_QUALITY,
    ],
    [
      "tree_optimize.maxWeaponSetPoints",
      rpc.tree_optimize,
      (v) => ({ maxWeaponSetPoints: v }),
      WEAPON_SET_POINTS_CEILING,
    ],
    ["tree_apply.wsCap", rpc.tree_apply, (v) => ({ wsCap: v }), WEAPON_SET_POINTS_CEILING],
    [
      "route stage wsCap",
      TreeRouteSpecInputSchema,
      (v) => ({ wsCap: v }),
      WEAPON_SET_POINTS_CEILING,
    ],
    [
      "route batch wsCap",
      TreeRouteSpecInputSchema,
      (v) => ({ wsCap: v, stages: [{}] }),
      WEAPON_SET_POINTS_CEILING,
    ],
    ["eval_node_paths allocMode", EvalNodePathsRequestSchema, evalRequest, MAX_NODE_ALLOC_MODE],
    ["BuildInfo.level", BuildInfoSchema.shape.level, (v) => v, MAX_CHARACTER_LEVEL],
  ];

  for (const [name, schema, build, limit] of cases) {
    it(`${name} accepts ${limit} and refuses ${limit + 1}`, () => {
      assert.ok(accepts(schema, build(limit)), `${name} must accept ${limit}`);
      assert.ok(!accepts(schema, build(limit + 1)), `${name} must refuse ${limit + 1}`);
    });
  }
});
