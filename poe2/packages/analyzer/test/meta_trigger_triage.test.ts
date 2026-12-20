// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { triageRedTextProbe } from "@pob4agents/analyzer";
import { EMPTY_COOKBOOK_RUNTIME_BUNDLE } from "@pob4agents/game-data";
import { UnsupportedModsAuditSchema } from "@pob4agents/schema";

describe("meta trigger severity triage in red-text audit", () => {
  it("routes yellow-severity assumption-modeled meta triggers to impactful instead of tripping the red-text core gate", () => {
    const audit = triageRedTextProbe(
      {
        items: [],
        passives: [],
        customMods: [],
        unsimulatedSkills: [
          {
            tag: "[PoB2假设建模]",
            severity: "yellow",
            issue: "meta_trigger_assumed",
            skillName: "Cast on Dodge",
            groupIndex: 1,
            isMainGroup: true,
            reason: "PoB2 assumes continuous non-stop dodge rolling.",
          },
        ],
      },
      { cookbookBundle: EMPTY_COOKBOOK_RUNTIME_BUNDLE },
    );
    UnsupportedModsAuditSchema.parse(audit);
    assert.equal(audit.gate.required, false);
    assert.equal(audit.coreSuspects.length, 0);
    assert.equal(audit.impactful.length, 1);
    assert.equal(audit.impactful[0]?.sourceName, "Cast on Dodge");
  });

  it("keeps red-severity unmodeled main-group meta triggers in coreSuspects and requires the red-text gate", () => {
    const audit = triageRedTextProbe(
      {
        items: [],
        passives: [],
        customMods: [],
        unsimulatedSkills: [
          {
            tag: "[PoB2未模拟]",
            severity: "red",
            issue: "meta_trigger_unmodeled",
            skillName: "Barrier Invocation",
            groupIndex: 1,
            isMainGroup: true,
            reason: "Barrier Invocation is not supported yet (DPS reported assuming Self-Cast)",
          },
        ],
      },
      { cookbookBundle: EMPTY_COOKBOOK_RUNTIME_BUNDLE },
    );
    UnsupportedModsAuditSchema.parse(audit);
    assert.equal(audit.gate.required, true);
    assert.equal(audit.coreSuspects.length, 1);
    assert.equal(audit.coreSuspects[0]?.sourceName, "Barrier Invocation");
  });
});
