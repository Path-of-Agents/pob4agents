// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildUnlockContextFromInfo,
  collectLockedNodeIds,
  evaluateNodeUnlockConstraint,
  formatNodeUnlockConstraintError,
  isNodeUnlocked,
  type NodeUnlockConstraint,
  normalizeAscendancyIdentity,
  parseNodeUnlockConstraint,
  parseVariantOverridesFromTreeState,
} from "../src/tree/tree_unlock.js";

describe("tree unlockConstraint primitives", () => {
  it("normalizes GGG internal IDs, English names, and Chinese aliases consistently", () => {
    assert.equal(normalizeAscendancyIdentity("Druid1"), "oracle");
    assert.equal(normalizeAscendancyIdentity("Oracle"), "oracle");
    assert.equal(normalizeAscendancyIdentity("神谕者"), "oracle");
    assert.equal(normalizeAscendancyIdentity("Duelist1"), "master at arms");
    assert.equal(normalizeAscendancyIdentity("Master at Arms"), "master at arms");
    assert.equal(normalizeAscendancyIdentity("武器大师"), "master at arms");
    assert.equal(normalizeAscendancyIdentity("None"), "");
    assert.equal(normalizeAscendancyIdentity("  "), "");
    assert.equal(normalizeAscendancyIdentity(undefined), "");
  });

  it("parses raw unlockConstraint records strictly and deduplicates node IDs", () => {
    assert.deepEqual(
      parseNodeUnlockConstraint({ ascendancy: "Oracle", nodes: [5571, "5571", -1, "bad"] }),
      { ascendancy: "Oracle", nodes: [5571] },
    );
    assert.deepEqual(parseNodeUnlockConstraint({ nodes: [19195, 4914, 56156] }), {
      nodes: [19195, 4914, 56156],
    });
    assert.equal(parseNodeUnlockConstraint({ ascendancy: "None", nodes: [] }), undefined);
    assert.equal(parseNodeUnlockConstraint(null), undefined);
  });

  it("blocks Oracle hidden nodes for non-Oracle and for Oracle without The Unseen Path (5571)", () => {
    const oracleConstraint: NodeUnlockConstraint = { ascendancy: "Oracle", nodes: [5571] };

    const duelistCheck = evaluateNodeUnlockConstraint(oracleConstraint, {
      ascendancyName: "Master at Arms",
      ascendancyInternalId: "Duelist1",
      allocatedNodeIds: new Set([50986]),
    });
    assert.equal(duelistCheck.unlocked, false);
    assert.equal(duelistCheck.ascendancyMismatch, true);
    assert.deepEqual(duelistCheck.missingNodeIds, [5571]);

    // Even if 5571 somehow appeared in allocatedNodeIds, ascendancy mismatch still blocks non-Oracle.
    const duelistMismatchOnly = evaluateNodeUnlockConstraint(oracleConstraint, {
      ascendancyName: "Master at Arms",
      allocatedNodeIds: new Set([50986, 5571]),
    });
    assert.equal(duelistMismatchOnly.unlocked, false);
    assert.equal(duelistMismatchOnly.ascendancyMismatch, true);
    assert.deepEqual(duelistMismatchOnly.missingNodeIds, []);

    // Oracle without 5571 is still locked.
    const oracleWithout5571 = evaluateNodeUnlockConstraint(oracleConstraint, {
      ascendancyName: "Oracle",
      allocatedNodeIds: new Set([61525, 42761]),
    });
    assert.equal(oracleWithout5571.unlocked, false);
    assert.equal(oracleWithout5571.ascendancyMismatch, false);
    assert.deepEqual(oracleWithout5571.missingNodeIds, [5571]);

    // Oracle (or Druid1 internal ID) with 5571 allocated is unlocked.
    assert.equal(
      isNodeUnlocked(oracleConstraint, {
        ascendancyName: "Oracle",
        allocatedNodeIds: new Set([61525, 42761, 11335, 5571]),
      }),
      true,
    );
    assert.equal(
      isNodeUnlocked(
        { ascendancy: "Druid1", nodes: [5571] },
        { ascendancyName: "Oracle", allocatedNodeIds: new Set([5571]) },
      ),
      true,
    );
  });

  it("governs non-Oracle conditional nodes (3-chalice 60267 and Brotherhood chain)", () => {
    const chaliceConstraint: NodeUnlockConstraint = { nodes: [19195, 4914, 56156] };
    const partial = evaluateNodeUnlockConstraint(chaliceConstraint, {
      ascendancyName: "Master at Arms",
      allocatedNodeIds: new Set([19195]),
    });
    assert.equal(partial.unlocked, false);
    assert.equal(partial.ascendancyMismatch, false);
    assert.deepEqual(partial.missingNodeIds, [4914, 56156]);

    assert.equal(
      isNodeUnlocked(chaliceConstraint, {
        ascendancyName: "Master at Arms",
        allocatedNodeIds: new Set([19195, 4914, 56156]),
      }),
      true,
    );

    const nodes = [
      { id: 45422, unlockConstraint: { ascendancy: "Oracle", nodes: [5571] } },
      { id: 60267, unlockConstraint: chaliceConstraint },
      { id: 10451, unlockConstraint: { nodes: [20677] } },
      { id: 49819, unlockConstraint: { nodes: [10451] } },
    ];
    const locked = collectLockedNodeIds(nodes, {
      ascendancyName: "Master at Arms",
      allocatedNodeIds: new Set([20677]),
    });
    assert.equal(locked.has(45422), true);
    assert.equal(locked.has(60267), true);
    assert.equal(locked.has(10451), false);
    assert.equal(locked.has(49819), true);

    const msg = formatNodeUnlockConstraintError(
      60267,
      "The Cup Runneth Over",
      partial,
      { ascendancyName: "Master at Arms", allocatedNodeIds: new Set([19195]) },
      (id) => (id === 4914 ? "Deep Chalice" : id === 56156 ? "Tempered Chalice" : undefined),
    );
    assert.match(msg, /60267 \(The Cup Runneth Over\)/);
    assert.match(msg, /4914 \(Deep Chalice\)/);
    assert.match(msg, /56156 \(Tempered Chalice\)/);
  });

  it("parses and enforces variantRequirement (satisfied vs unsatisfied vs blank placeholder)", () => {
    const moltenUc = parseNodeUnlockConstraint({
      nodes: [],
      variantRequirement: { nodeId: 635, effectId: 19007 },
    });
    assert.deepEqual(moltenUc, {
      nodes: [],
      variantRequirement: { nodeId: 635, effectId: 19007 },
    });
    const blankUc = parseNodeUnlockConstraint({
      nodes: [],
      variantRequirement: { nodeId: 635 },
    });
    assert.deepEqual(blankUc, {
      nodes: [],
      variantRequirement: { nodeId: 635 },
    });

    const parsedVariants = parseVariantOverridesFromTreeState({
      allocatedNodes: [50986, 635],
      variantOverrides: { "635": 19007, bad: 123 },
    });
    assert.equal(parsedVariants?.get(635), 19007);
    assert.equal(parsedVariants?.size, 1);

    // Unsatisfied: parent 635 not allocated.
    const ctxUnalloc = buildUnlockContextFromInfo({
      buildInfo: { ascendClassName: "Master at Arms", ascendClassInternalId: "Duelist1" },
      treeState: { variantOverrides: { "635": 19007 } },
      allocatedNodeIds: new Set([50986]),
    });
    const unallocCheck = evaluateNodeUnlockConstraint(moltenUc, ctxUnalloc);
    assert.equal(unallocCheck.unlocked, false);
    assert.equal(unallocCheck.variantMismatch, true);
    const errMsg = formatNodeUnlockConstraintError(
      15234,
      "Molten Offering",
      unallocCheck,
      ctxUnalloc,
    );
    assert.match(errMsg, /variantRequirement/);
    assert.match(errMsg, /635/);
    assert.match(errMsg, /19007/);

    // Unsatisfied: parent 635 allocated, but different warband variant (19993 != 19007).
    const ctxWrongVariant = buildUnlockContextFromInfo({
      buildInfo: { ascendClassInternalId: "Duelist1" },
      treeState: { variantOverrides: { "635": 19993 } },
      allocatedNodeIds: new Set([50986, 635]),
    });
    assert.equal(isNodeUnlocked(moltenUc, ctxWrongVariant), false);

    // Satisfied: parent 635 allocated AND variantOverrides[635] === 19007.
    const ctxSatisfied = buildUnlockContextFromInfo({
      buildInfo: { ascendClassInternalId: "Duelist1" },
      treeState: { variantOverrides: { "635": 19007 } },
      allocatedNodeIds: new Set([50986, 635]),
    });
    assert.equal(isNodeUnlocked(moltenUc, ctxSatisfied), true);

    // Blank placeholder node (no effectId) remains permanently locked even with a variant selected.
    assert.equal(isNodeUnlocked(blankUc, ctxSatisfied), false);
  });
});
