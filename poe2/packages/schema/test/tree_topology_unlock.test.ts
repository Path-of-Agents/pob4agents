// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SCHEMA_REGISTRY, toJsonSchema } from "../src/json_schema.js";
import { type TreeTopologyPayload, TreeTopologyPayloadSchema } from "../src/tree_topology.js";

describe("TreeTopologyPayloadSchema ascendancyName & unlockConstraint", () => {
  it("accepts plain nodes (absent keys) alongside Oracle hidden, multi-prereq, and Master at Arms variantRequirement nodes", () => {
    const payload: TreeTopologyPayload = {
      game: "poe2",
      treeVersion: "1_0",
      nodeCount: 5,
      nodes: [
        {
          id: 50986,
          name: "Duelist Start",
          type: "ClassStart",
          x: 0,
          y: 0,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: false,
          isClassStart: true,
          classStartFor: ["Duelist", "Mercenary"],
          isAscendancyStart: false,
          isAscendancy: false,
          switchable: false,
          group: 1,
          stats: [],
          neighbors: [100],
        },
        {
          id: 45422,
          name: "Anger Management",
          type: "Notable",
          x: 120,
          y: -40,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: true,
          isClassStart: false,
          isAscendancyStart: false,
          isAscendancy: false,
          unlockConstraint: { ascendancy: "Oracle", nodes: [5571] },
          group: 541,
          stats: ["+15 to Maximum Rage"],
          neighbors: [100],
        },
        {
          id: 60267,
          name: "The Cup Runneth Over",
          type: "Notable",
          x: 240,
          y: 80,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: true,
          isClassStart: false,
          isAscendancyStart: false,
          isAscendancy: false,
          unlockConstraint: { nodes: [19195, 4914, 56156] },
          group: 300,
          stats: ["25% increased Damage"],
          neighbors: [4914],
        },
        {
          id: 15234,
          name: "Molten Offering",
          type: "Notable",
          x: -500,
          y: 300,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: true,
          isClassStart: false,
          isAscendancyStart: false,
          isAscendancy: true,
          ascendancyName: "Master at Arms",
          unlockConstraint: {
            nodes: [],
            variantRequirement: { nodeId: 635, effectId: 19007 },
          },
          group: 77,
          stats: ["Gain 15% of Damage as Extra Fire Damage"],
          neighbors: [635],
        },
        {
          id: 2350,
          name: "Unrevealed Warband Passive",
          type: "Notable",
          x: -520,
          y: 320,
          isJewelSocket: false,
          isKeystone: false,
          isNotable: true,
          isClassStart: false,
          isAscendancyStart: false,
          isAscendancy: true,
          ascendancyName: "Master at Arms",
          unlockConstraint: {
            nodes: [],
            variantRequirement: { nodeId: 635 },
          },
          group: 77,
          stats: ["Select a Warband to reveal new Passive Skills"],
          neighbors: [635],
        },
      ],
    };

    const res = TreeTopologyPayloadSchema.safeParse(payload);
    assert.equal(res.success, true);
    if (res.success) {
      assert.deepEqual(res.data, payload);
    }
  });

  it("rejects empty ascendancyName and unrecognized keys inside unlockConstraint/variantRequirement", () => {
    const baseNode = {
      id: 15234,
      name: "Molten Offering",
      type: "Notable",
      x: 0,
      y: 0,
      isJewelSocket: false,
      isKeystone: false,
      isNotable: true,
      isClassStart: false,
      isAscendancyStart: false,
      isAscendancy: true,
      group: 77,
      stats: [],
      neighbors: [],
    };
    const makePayload = (node: Record<string, unknown>) => ({
      game: "poe2",
      treeVersion: "1_0",
      nodeCount: 1,
      nodes: [node],
    });

    assert.equal(
      TreeTopologyPayloadSchema.safeParse(makePayload({ ...baseNode, ascendancyName: "" })).success,
      false,
    );
    assert.equal(
      TreeTopologyPayloadSchema.safeParse(makePayload({ ...baseNode, classStartFor: [] })).success,
      false,
    );
    assert.equal(
      TreeTopologyPayloadSchema.safeParse(makePayload({ ...baseNode, classStartFor: [""] }))
        .success,
      false,
    );
    assert.equal(
      TreeTopologyPayloadSchema.safeParse(makePayload({ ...baseNode, switchable: true })).success,
      true,
    );
    assert.equal(
      TreeTopologyPayloadSchema.safeParse(
        makePayload({
          ...baseNode,
          unlockConstraint: { nodes: [5571], extraKey: true },
        }),
      ).success,
      false,
    );
    assert.equal(
      TreeTopologyPayloadSchema.safeParse(
        makePayload({
          ...baseNode,
          unlockConstraint: {
            nodes: [],
            variantRequirement: { nodeId: 635, effectId: 19007, rogue: 1 },
          },
        }),
      ).success,
      false,
    );
    assert.equal(
      TreeTopologyPayloadSchema.safeParse(
        makePayload({
          ...baseNode,
          unlockConstraint: {
            nodes: [],
            variantRequirement: { nodeId: 0 },
          },
        }),
      ).success,
      false,
    );
  });

  it("emits optional ascendancyName and unlockConstraint (incl. variantRequirement) in JSON Schema mirror", () => {
    const js = toJsonSchema(SCHEMA_REGISTRY.TreeTopologyPayload);
    const props = js.properties;
    assert.ok(typeof props === "object" && props !== null && !Array.isArray(props));
    const nodesProp = Reflect.get(props, "nodes");
    assert.ok(typeof nodesProp === "object" && nodesProp !== null && !Array.isArray(nodesProp));
    const nodeSchema = Reflect.get(nodesProp, "items");
    assert.ok(typeof nodeSchema === "object" && nodeSchema !== null && !Array.isArray(nodeSchema));
    const nodeProps = Reflect.get(nodeSchema, "properties");
    assert.ok(typeof nodeProps === "object" && nodeProps !== null && !Array.isArray(nodeProps));
    assert.ok(Object.hasOwn(nodeProps, "ascendancyName"));
    assert.ok(Object.hasOwn(nodeProps, "unlockConstraint"));
    assert.ok(Object.hasOwn(nodeProps, "classStartFor"));
    assert.ok(Object.hasOwn(nodeProps, "switchable"));

    const required = Reflect.get(nodeSchema, "required");
    assert.ok(Array.isArray(required));
    assert.equal(required.includes("ascendancyName"), false);
    assert.equal(required.includes("unlockConstraint"), false);
    assert.equal(required.includes("classStartFor"), false);
    assert.equal(required.includes("switchable"), false);

    const ucSchema = Reflect.get(nodeProps, "unlockConstraint");
    assert.ok(typeof ucSchema === "object" && ucSchema !== null && !Array.isArray(ucSchema));
    const ucProps = Reflect.get(ucSchema, "properties");
    assert.ok(typeof ucProps === "object" && ucProps !== null && !Array.isArray(ucProps));
    assert.ok(Object.hasOwn(ucProps, "ascendancy"));
    assert.ok(Object.hasOwn(ucProps, "nodes"));
    assert.ok(Object.hasOwn(ucProps, "variantRequirement"));
  });
});
