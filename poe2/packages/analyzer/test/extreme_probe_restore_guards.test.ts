// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canonicalizePob2XmlForHash, sha256Hex } from "../src/extreme/p0_hygiene.js";
import { calibrateMainSocketGroupInShadow } from "../src/extreme/p1_skill_calibrate.js";
import { mineSupportCandidatesWithCap } from "../src/extreme/p3_mining_helpers.js";
import { attachVersionStamp } from "../src/version_stamp.js";

function makeFiveSupportP1(): Parameters<typeof mineSupportCandidatesWithCap>[1] {
  return {
    selectedMainSocketGroup: 1,
    skills: attachVersionStamp(
      {
        ok: true as const,
        game: "poe2" as const,
        mainSocketGroup: 1,
        groups: [
          {
            enabled: true,
            gems: [
              { name: "Storm Caster", enabled: true, support: false },
              { name: "Support A", enabled: true, support: true },
              { name: "Support B", enabled: true, support: true },
              { name: "Support C", enabled: true, support: true },
              { name: "Support D", enabled: true, support: true },
              { name: "Support E", enabled: true, support: true },
            ],
          },
        ],
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [],
      },
      { pob2Version: "0.26.0", treeVersion: "1_0" },
    ),
    baseline: {
      level: 90,
      className: "Witch",
      ascendClassName: "Infernalist",
      selectedMainSocketGroup: 1,
      dps: 2000,
      ehp: 10000,
      life: 2000,
      energyShield: 2000,
      mana: 1000,
      spiritUnreserved: 50,
      hardFloorsMet: true,
      maxWeaponSets: 2,
      lockedBridgeNodeIds: [],
      buildProfileTags: ["Spell"],
      verisiumAnvilAlerts: [],
    },
  };
}

describe("extreme shadow skill-group and support probe timeout-after-write restoration guards", () => {
  it("forces finally restore when set_build_field mutates worker state before rejecting", async () => {
    const skills = attachVersionStamp(
      {
        ok: true as const,
        game: "poe2" as const,
        mainSocketGroup: 1,
        groups: [
          { enabled: true, gems: [{ name: "Shroud", enabled: true, support: false }] },
          { enabled: true, gems: [{ name: "Thunderous Impact", enabled: true, support: false }] },
        ],
        skillWeaponSets: [],
        activeSkillSetId: 1,
        skillSets: [],
        activeSkillDetails: [],
      },
      { pob2Version: "0.26.0", treeVersion: "1_0" },
    );

    // Subcase 1: write to group 2 mutates worker then rejects -> finally MUST restore back to group 1
    let activeGroup = 1;
    const setHistory: number[] = [];
    const worker1 = {
      slotName: "main",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 1,
      getCaps: () => ({}),
      lastGoodCode: "",
      async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
        if (method === "set_build_field" && params.field === "mainSocketGroup") {
          const val = Number(params.value ?? 1);
          setHistory.push(val);
          activeGroup = val;
          if (val === 2) {
            throw new Error("simulated RPC timeout after switch applied");
          }
          return { ok: true };
        }
        if (method === "get_stats") {
          return { stats: { CombinedDPS: 74, Speed: 1 } };
        }
        return {};
      },
    };
    const res = await calibrateMainSocketGroupInShadow({
      worker: worker1,
      skills,
      currentStatsMap: { CombinedDPS: 74 },
    });
    assert.equal(res.selectedGroup, 1);
    assert.equal(activeGroup, 1);
    assert.deepEqual(setHistory, [1, 2, 1]);

    // Subcase 2: write mutates worker then rejects AND restore fails -> must reject with BridgeError
    const worker2 = {
      ...worker1,
      async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
        if (method === "set_build_field" && params.field === "mainSocketGroup") {
          activeGroup = Number(params.value ?? 1);
          throw new Error("simulated RPC timeout on both write and restore");
        }
        return {};
      },
    };
    await assert.rejects(
      () =>
        calibrateMainSocketGroupInShadow({
          worker: worker2,
          skills,
          currentStatsMap: { CombinedDPS: 74 },
        }),
      /Failed to set mainSocketGroup=1/,
    );
  });

  it("forces finally re-enable when set_gem(false) mutates worker state before rejecting", async () => {
    const fakeP1 = makeFiveSupportP1();

    // Subcase 1: set_gem(false) mutates worker then rejects -> finally MUST re-enable before ranking
    const disabledGems = new Set<number>();
    let reEnableCalled = false;
    let disabledAtRankTime = -1;
    const worker1 = {
      slotName: "main",
      hasLoadedBuild: true,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 1,
      getCaps: () => ({ supportRankKernel: true }),
      lastGoodCode: "",
      async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
        if (method === "set_gem") {
          const idx = Number(params.index ?? 0);
          if (params.enabled === false) {
            disabledGems.add(idx);
            throw new Error("simulated RPC timeout after disable applied");
          }
          disabledGems.delete(idx);
          reEnableCalled = true;
          return { ok: true };
        }
        if (method === "list_skills") {
          disabledAtRankTime = disabledGems.size;
          return {
            mainSocketGroup: 1,
            groups: fakeP1.skills.groups,
          };
        }
        if (method === "rank_supports") {
          disabledAtRankTime = disabledGems.size;
          return { results: [] };
        }
        return {};
      },
    };
    await mineSupportCandidatesWithCap(
      worker1,
      fakeP1,
      [],
      { maxSeconds: 30, elapsedSecondsFn: () => 0 },
      new Set<string>(),
      [],
    );
    assert.equal(reEnableCalled, true);
    assert.equal(disabledGems.size, 0);
    assert.equal(disabledAtRankTime, 0);

    // Subcase 2: set_gem(false) mutates worker then rejects AND restore fails -> reject & skip rank
    let rankCalledOnFail = false;
    const worker2 = {
      ...worker1,
      async call(method: string, params: Readonly<Record<string, unknown>> = {}) {
        if (method === "set_gem") {
          if (params.enabled === false) {
            disabledGems.add(Number(params.index ?? 0));
          }
          throw new Error("simulated RPC timeout on both disable and restore");
        }
        if (method === "rank_supports") {
          rankCalledOnFail = true;
          return { results: [] };
        }
        return {};
      },
    };
    await assert.rejects(
      () =>
        mineSupportCandidatesWithCap(
          worker2,
          fakeP1,
          [],
          { maxSeconds: 30, elapsedSecondsFn: () => 0 },
          new Set<string>(),
          [],
        ),
      /Failed to re-enable support gem/,
    );
    assert.equal(rankCalledOnFail, false);
  });

  it("canonicalizes PoB2 v0.27.0 tostring(nil) round-trip attributes while still catching real statSet/gem/config mutations", () => {
    const firstSave = `<PathOfBuilding2><Tree><TimelessData searchList=""/></Tree><Skills><Skill includeInFullDPS="nil" mainActiveSkill="1" mainActiveSkillCalcs="nil"><Gem nameSpec="Storm Caster" level="20" skillId="ByrnabasTornadoColdPlayer"/></Skill></Skills><Config activeConfigSet="1"><ConfigSet id="1"/><ConfigSet id="1"></ConfigSet></Config></PathOfBuilding2>`;
    const secondSave = `<PathOfBuilding2><Tree><TimelessData searchList="" socketFilterDistance="0"/></Tree><Skills><Skill includeInFullDPS="false" mainActiveSkill="1" mainActiveSkillCalcs="1"><Gem nameSpec="Storm Caster" level="20" skillId="ByrnabasTornadoColdPlayer" statSetIndex="nil" statSetIndexCalcs="nil"/></Skill></Skills><Config activeConfigSet="1"><ConfigSet id="1" title="Default"/><ConfigSet id="1" title="Default"></ConfigSet></Config></PathOfBuilding2>`;
    assert.equal(
      sha256Hex(canonicalizePob2XmlForHash(firstSave)),
      sha256Hex(canonicalizePob2XmlForHash(secondSave)),
    );

    const realStatSetChange = secondSave.replace('statSetIndex="nil"', 'statSetIndex="2"');
    const realMainCalcsChange = secondSave.replace(
      'mainActiveSkillCalcs="1"',
      'mainActiveSkillCalcs="2"',
    );
    const realGemLevelChange = secondSave.replace('level="20"', 'level="21"');
    const baseHash = sha256Hex(canonicalizePob2XmlForHash(firstSave));
    assert.notEqual(sha256Hex(canonicalizePob2XmlForHash(realStatSetChange)), baseHash);
    assert.notEqual(sha256Hex(canonicalizePob2XmlForHash(realMainCalcsChange)), baseHash);
    assert.notEqual(sha256Hex(canonicalizePob2XmlForHash(realGemLevelChange)), baseHash);
  });
});
