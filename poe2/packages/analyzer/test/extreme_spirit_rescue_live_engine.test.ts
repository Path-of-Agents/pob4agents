// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ok, xmlToShareCode } from "@pob4agents/core";
import {
  BridgeClient,
  DERIVED_CACHE_STAT_KEYS,
  isValidEngineDir,
  locatePoe2Assets,
  withCowSnapshot,
} from "@pob4agents/lua-bridge";
import { spiritDeficit, statSnapshotFromPobStats } from "@pob4agents/solvers";
import { applyMutationToWorker } from "../src/extreme/p5_remediation.js";
import { buildSpiritRescueRemediationProposal } from "../src/extreme/p5_spirit.js";
import { createTransportWorkerAdapter } from "../src/index.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

function resolveLiveEngineDir(): string {
  const candidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      candidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    candidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of candidates) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function buildSpiritDeficitLiveXml(): string {
  // Base 100 Spirit vs Elemental Conflux (60) + Charge Regulation (30) + Arctic Armour (30) = 120 reserved (-20 deficit)
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes=""/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Arc Main">
        <Gem nameSpec="Arc" enabled="true" level="20" quality="20"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Elemental Conflux">
        <Gem nameSpec="Elemental Conflux" enabled="true" level="20" quality="0"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Charge Regulation">
        <Gem nameSpec="Charge Regulation" enabled="true" level="20" quality="0"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Arctic Armour">
        <Gem nameSpec="Arctic Armour" enabled="true" level="20" quality="0"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Storm Wand
Attuned Wand
Quality: 20
Implicits: 0
70% increased Spell Damage
+100 to maximum Mana
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;
}

describe("extreme P5 Spirit rescue remediation (breakdown.entries + live CoW replay)", () => {
  it("parses real Lua get_spirit_breakdown `{ entries: [...] }` payloads and emits exact skill_gem_toggle groupIndex/gemIndex", async () => {
    const base = createStatefulMockBridge({
      groups: [
        {
          enabled: true,
          label: "Arc Main",
          gems: [{ name: "Arc", nameSpec: "Arc", enabled: true }],
        },
        {
          enabled: true,
          label: "Herald of Thunder",
          gems: [
            { name: "Herald of Thunder", nameSpec: "Herald of Thunder", enabled: true },
            { name: "Clarity", nameSpec: "Clarity", enabled: true },
          ],
        },
        {
          enabled: true,
          label: "Arctic Armour",
          gems: [{ name: "Arctic Armour", nameSpec: "Arctic Armour", enabled: true }],
        },
      ],
    });

    const makeWorkerWithEntries = (entries: ReadonlyArray<Record<string, unknown>>) => {
      const transport = {
        ...base.transport,
        async request(req: Parameters<typeof base.transport.request>[0]) {
          if (req.method === "get_spirit_breakdown") {
            return ok({
              id: req.id,
              ok: true,
              durationMs: 0,
              result: {
                spiritTotal: 100,
                spiritReserved: 130,
                spiritDemanded: 130,
                spiritUnreserved: -30,
                entries,
                breakdownReservations: [],
              },
            });
          }
          return base.transport.request(req);
        },
      };
      return createTransportWorkerAdapter(transport);
    };

    // Case 1: Active Spirit aura skill at group 3, gem 1
    const activeWorker = makeWorkerWithEntries([
      {
        groupIndex: 3,
        label: "Arctic Armour",
        name: "Arctic Armour",
        reservedFlat: 30,
        totalGroupReservedFlat: 30,
        supports: [],
      },
    ]);
    const deficitSnap = statSnapshotFromPobStats(
      { Spirit: 100, SpiritReserved: 130, SpiritUnreserved: -30 },
      { level: 90, ascendancy: "Stormweaver" },
    );
    const activeProposal = await buildSpiritRescueRemediationProposal({
      worker: activeWorker,
      snap: deficitSnap,
      triedCandidateIds: new Set<string>(),
    });
    assert.ok(
      activeProposal !== null,
      "expected non-null Spirit rescue proposal from breakdown.entries",
    );
    assert.deepEqual(activeProposal.candidate.mutation, {
      kind: "skill_gem_toggle",
      groupIndex: 3,
      gemIndex: 1,
      enabled: false,
    });

    // Case 2: Linked Spirit support gem at group 2, gem 2 (Clarity reserves 10 Spirit)
    const supportWorker = makeWorkerWithEntries([
      {
        groupIndex: 2,
        label: "Herald of Thunder",
        name: "Herald of Thunder",
        reservedFlat: 30,
        totalGroupReservedFlat: 40,
        supports: [{ name: "Clarity", reservedFlat: 10 }],
      },
    ]);
    const smallDeficitSnap = statSnapshotFromPobStats(
      { Spirit: 100, SpiritReserved: 110, SpiritUnreserved: -10 },
      { level: 90, ascendancy: "Stormweaver" },
    );
    const supportProposal = await buildSpiritRescueRemediationProposal({
      worker: supportWorker,
      snap: smallDeficitSnap,
      triedCandidateIds: new Set<string>(),
    });
    assert.ok(
      supportProposal !== null,
      "expected non-null Spirit support rescue proposal from breakdown.entries",
    );
    assert.deepEqual(supportProposal.candidate.mutation, {
      kind: "skill_gem_toggle",
      groupIndex: 2,
      gemIndex: 2,
      enabled: false,
    });
  });

  const engineDir = resolveLiveEngineDir();
  it("generates skill_gem_toggle from live PoB2 v0.28.1 get_spirit_breakdown and strictly reduces Spirit deficit on CoW replay", {
    skip: engineDir.length === 0,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-spirit-rescue-live-"));
    const assets = locatePoe2Assets({});
    const client = new BridgeClient({
      engineDir,
      runtimeDir,
      assetsDir: assets.assetsRoot,
      luaDir: assets.luaDir,
      dataDir: assets.dataDir,
      slotName: "spirit-rescue-live",
    });

    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);

      const code = xmlToShareCode(buildSpiritDeficitLiveXml());
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const worker = createTransportWorkerAdapter(client, {
        engineDir,
        caps: client.getCaps(),
      });

      const beforeStatsRes = await worker.call("get_stats", {}, 20_000);
      const beforeStats = isRecord(beforeStatsRes.stats) ? beforeStatsRes.stats : beforeStatsRes;
      const beforeSnap = statSnapshotFromPobStats(beforeStats, {
        level: 90,
        ascendancy: "Stormweaver",
      });
      const beforeDeficit = spiritDeficit(beforeSnap);
      assert.ok(
        beforeDeficit > 0,
        `expected negative SpiritUnreserved baseline on deficit build, got SpiritUnreserved=${beforeSnap.spiritUnreserved}`,
      );

      // Confirm real Lua RPC returns `entries` (and not `reservations`).
      const rawBreakdown = await worker.call("get_spirit_breakdown", {}, 20_000);
      assert.ok(
        Array.isArray(rawBreakdown.entries) && rawBreakdown.entries.length >= 2,
        `expected live get_spirit_breakdown.entries to list Spirit reservations, got keys: ${Object.keys(rawBreakdown).join(", ")}`,
      );

      const proposal = await buildSpiritRescueRemediationProposal({
        worker,
        snap: beforeSnap,
        triedCandidateIds: new Set<string>(),
      });
      assert.ok(
        proposal !== null,
        "expected buildSpiritRescueRemediationProposal to return a live rescue proposal",
      );
      assert.equal(proposal.candidate.mutation?.kind, "skill_gem_toggle");
      assert.equal(proposal.candidate.mutation.enabled, false);
      assert.ok(proposal.candidate.mutation.groupIndex >= 2);
      assert.ok(proposal.candidate.mutation.gemIndex >= 1);

      const mutation = proposal.candidate.mutation;
      const cowRes = await withCowSnapshot(
        worker,
        async (w) => {
          const applied = await applyMutationToWorker(w, mutation);
          assert.equal(applied, true, "expected skill_gem_toggle CoW replay to succeed");
          const afterStatsRes = await w.call("get_stats", {}, 20_000);
          const afterStats = isRecord(afterStatsRes.stats) ? afterStatsRes.stats : afterStatsRes;
          return statSnapshotFromPobStats(afterStats, {
            level: 90,
            ascendancy: "Stormweaver",
          });
        },
        {
          apply: false,
          scope: "ACTIVE_SETS",
          verifyRestore: true,
          isolatedDerivedStats: DERIVED_CACHE_STAT_KEYS,
        },
      );
      assert.equal(cowRes.verified, true, "expected CoW restore verification to pass");

      const afterDeficit = spiritDeficit(cowRes.detail);
      assert.ok(
        afterDeficit < beforeDeficit,
        `expected CoW replay of skill_gem_toggle to strictly reduce Spirit deficit (${beforeDeficit} -> ${afterDeficit})`,
      );
      assert.ok(
        cowRes.detail.spiritUnreserved > beforeSnap.spiritUnreserved,
        `expected SpiritUnreserved to increase (${beforeSnap.spiritUnreserved} -> ${cowRes.detail.spiritUnreserved})`,
      );

      // Confirm CoW restore brought SpiritUnreserved back to the exact negative baseline.
      const restoredStatsRes = await worker.call("get_stats", {}, 20_000);
      const restoredStats = isRecord(restoredStatsRes.stats)
        ? restoredStatsRes.stats
        : restoredStatsRes;
      const restoredSnap = statSnapshotFromPobStats(restoredStats, {
        level: 90,
        ascendancy: "Stormweaver",
      });
      assert.equal(restoredSnap.spiritUnreserved, beforeSnap.spiritUnreserved);
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
