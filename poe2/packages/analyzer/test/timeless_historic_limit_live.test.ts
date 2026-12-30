// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, isRecord, ownValue, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { buildSummary, inspectAllocatedTree, runWhatIf } from "../src/index.js";

function resolveLiveEngineDir(): string {
  const envCandidates = [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT];
  const defaultCandidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() ?? "";
    if (localAppData.length > 0) {
      defaultCandidates.push(path.join(localAppData, APP_DIR_NAME, "engine"));
    }
  } else if (process.platform === "darwin") {
    defaultCandidates.push(
      path.join(os.homedir(), "Library", "Application Support", APP_DIR_NAME, "engine"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME?.trim() ?? "";
    if (xdgData.length > 0) {
      defaultCandidates.push(path.join(xdgData, APP_DIR_NAME, "engine"));
    }
    defaultCandidates.push(path.join(os.homedir(), ".local", "share", APP_DIR_NAME, "engine"));
  }
  for (const raw of [...envCandidates, ...defaultCandidates]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

// Connected 1_0 Monk tree containing socket 61834 (Undying Hate) and branch 63618 -> socket 28475 (Heroic Tragedy).
const MONK_DUAL_SOCKET_NODES = [
  44683, 722, 4664, 5702, 8644, 9663, 11604, 13411, 14267, 15671, 15775, 16387, 17088, 19359, 24647,
  27048, 27417, 27705, 28475, 30808, 31129, 31765, 33964, 34912, 37688, 39495, 41886, 43938, 44343,
  47375, 48773, 51741, 52245, 52980, 55276, 56045, 57821, 59538, 61834, 62496, 63618, 63659, 64295,
] as const;

const UNDYING_HATE_8205_RAW = `Rarity: UNIQUE
Undying Hate
Timeless Jewel
Limited to: 1 Historic
Radius: Very Large
Implicits: 0
Glorifying the defilement of 8205 souls in tribute to Amanamu
Passives in radius are Conquered by the Abyssals
{desecrated}One Conquered Notable Passive Skill becomes Grand Tribute
{desecrated}One Conquered Notable Passive Skill becomes Ephemeral Contact
Desecration makes this item unstable
Historic`;

const HEROIC_TRAGEDY_5998_RAW = `Rarity: UNIQUE
Heroic Tragedy
Timeless Jewel
Limited to: 1 Historic
Radius: Very Large
Implicits: 0
Remembrancing 5998 songworthy deeds by the line of Olroth
Passives in radius are Conquered by the Kalguur
Historic`;

function makeMonkHistoricBuildXml(opts: {
  readonly withUndying61834: boolean;
  readonly withHeroic28475: boolean;
}): string {
  const socketLines: string[] = [];
  const itemBlocks: string[] = [];
  const slotLines: string[] = [];
  if (opts.withUndying61834) {
    socketLines.push('        <Socket nodeId="61834" itemId="3" />');
    itemBlocks.push(`    <Item id="3">\n${UNDYING_HATE_8205_RAW}\n    </Item>`);
    slotLines.push('      <Slot name="Jewel 61834" itemId="3" />');
  }
  if (opts.withHeroic28475) {
    socketLines.push('        <Socket nodeId="28475" itemId="4" />');
    itemBlocks.push(`    <Item id="4">\n${HEROIC_TRAGEDY_5998_RAW}\n    </Item>`);
    slotLines.push('      <Slot name="Jewel 28475" itemId="4" />');
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" className="Monk" ascendClassName="Invoker" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Default" treeVersion="1_0" classId="10" ascendClassId="2" nodes="${MONK_DUAL_SOCKET_NODES.join(",")}">
      <Sockets>
${socketLines.join("\n")}
      </Sockets>
      <Overrides />
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill includeInFullDPS="true" mainActiveSkill="1" enabled="true" slot="Weapon 1">
        <Gem level="20" quality="20" enabled="true" nameSpec="Tempest Flurry" skillId="TempestFlurryPlayer" count="1" />
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Test Quarterstaff
Gothic Quarterstaff
Quality: 20
Item Level: 82
Implicits: 0
Adds 45 to 90 Physical Damage
100% increased Physical Damage
15% increased Attack Speed
    </Item>
    <Item id="2">
Rarity: RARE
Test Carapace
Hexer's Robe
Quality: 20
Item Level: 82
Implicits: 0
+120 to maximum Energy Shield
80% increased Energy Shield
+90 to maximum Life
+20% to Fire Resistance
+20% to Cold Resistance
+20% to Lightning Resistance
    </Item>
${itemBlocks.join("\n")}
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1" />
      <Slot name="Body Armour" itemId="2" />
${slotLines.join("\n")}
    </ItemSet>
  </Items>
  <Config activeConfigSet="1"><ConfigSet id="1" title="Default" /></Config>
</PathOfBuilding2>`;
}

function collectConqueringSocketIds(overrides: Readonly<Record<string, unknown>>): number[] {
  const sockets = new Set<number>();
  for (const val of Object.values(overrides)) {
    if (!isRecord(val)) continue;
    if (ownValue(val, "why") !== "conquered") continue;
    const sock = ownValue(val, "conqueredSocket");
    if (typeof sock === "number" && Number.isSafeInteger(sock) && sock > 0) {
      sockets.add(sock);
    }
  }
  return [...sockets].sort((a, b) => a - b);
}

describe("Limited to: 1 Historic timeless jewel synchronization on live PoB2 engine", () => {
  it("enforces single Historic conquest on load, prevents dual-jewel stacking in what-if equip, and restores sole jewel after removing the earlier socket", {
    skip: LIVE_ENGINE_DIR.length === 0 ? "PoB2 live engine not installed" : false,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-historic-limit-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      slotName: "historic_limit",
    });
    await client.start();
    try {
      // Scenario (a): Loading dual Historic jewels (61834 Undying Hate + 28475 Heroic Tragedy)
      // must allow strictly 1 conquering socket (matching CalcSetup orderedSlots order), never both.
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(
            makeMonkHistoricBuildXml({ withUndying61834: true, withHeroic28475: true }),
          ),
          mode: "replace",
        },
        30_000,
      );
      const dualTree = await inspectAllocatedTree(client, {
        full: true,
        engineDir: LIVE_ENGINE_DIR,
      });
      const dualActiveSockets = collectConqueringSocketIds(dualTree.overrides);
      assert.equal(
        dualActiveSockets.length,
        1,
        `Expected strictly 1 active Historic conquering socket, got ${JSON.stringify(dualActiveSockets)}`,
      );
      const winnerSocket = dualActiveSockets[0];
      assert.ok(winnerSocket === 28475 || winnerSocket === 61834);
      if (winnerSocket === 28475) {
        assert.equal(
          ownValue(dualTree.overrides, "63659"),
          undefined,
          "Disabled second Historic jewel (61834) must not conquer Grand Tribute",
        );
        const firedancer = ownValue(dualTree.overrides, "31129");
        assert.ok(isRecord(firedancer) && ownValue(firedancer, "conqueredSocket") === 28475);
      } else {
        assert.equal(
          ownValue(dualTree.overrides, "31129"),
          undefined,
          "Disabled second Historic jewel (28475) must not conquer Firedancer",
        );
      }

      // Scenario (c): Removing the winning socket's branch (63618 -> 28475) must clear stale
      // limitDisabled on the sole remaining legal Historic jewel (61834 Undying Hate) immediately.
      if (winnerSocket === 28475) {
        const pruneRes = await runWhatIf(client, {
          treeNode: 63618,
          treeAction: "remove",
          apply: true,
        });
        assert.equal(pruneRes.applied, true);
        const afterRemoveTree = await inspectAllocatedTree(client, {
          full: true,
          engineDir: LIVE_ENGINE_DIR,
        });
        assert.equal(afterRemoveTree.allocatedNodes.includes(28475), false);
        assert.equal(afterRemoveTree.allocatedNodes.includes(61834), true);
        assert.deepEqual(collectConqueringSocketIds(afterRemoveTree.overrides), [61834]);
        const grandTribute = ownValue(afterRemoveTree.overrides, "63659");
        const ephemeralContact = ownValue(afterRemoveTree.overrides, "37688");
        assert.ok(
          isRecord(grandTribute) &&
            ownValue(grandTribute, "name") === "Grand Tribute" &&
            ownValue(grandTribute, "desecrated") === true,
          "Sole remaining Undying Hate (61834) must immediately restore desecrated Grand Tribute",
        );
        assert.ok(
          isRecord(ephemeralContact) &&
            ownValue(ephemeralContact, "name") === "Ephemeral Contact" &&
            ownValue(ephemeralContact, "desecrated") === true,
          "Sole remaining Undying Hate (61834) must immediately restore desecrated Ephemeral Contact",
        );
      }

      // Scenario (b): Single Undying Hate baseline -> what-if equip second Historic jewel into 28475
      // (both dry-run and --apply). Must never stack both jewels' bonuses and dry-run must restore 100%.
      await client.call(
        "import_code",
        {
          code: xmlToShareCode(
            makeMonkHistoricBuildXml({ withUndying61834: true, withHeroic28475: false }),
          ),
          mode: "replace",
        },
        30_000,
      );
      const baseSummary = await buildSummary(client);
      const baseTree = await inspectAllocatedTree(client, {
        full: true,
        engineDir: LIVE_ENGINE_DIR,
      });
      assert.deepEqual(collectConqueringSocketIds(baseTree.overrides), [61834]);

      // Reference summary of Heroic Tragedy alone at 28475 (so we verify dual equip never stacks both).
      const refClient = new BridgeClient({
        engineDir: LIVE_ENGINE_DIR,
        runtimeDir,
        slotName: "historic_ref",
      });
      await refClient.start();
      let heroicAloneFireRes: number | null | undefined;
      let heroicAloneEvasion: number | null | undefined;
      try {
        await refClient.call(
          "import_code",
          {
            code: xmlToShareCode(
              makeMonkHistoricBuildXml({ withUndying61834: false, withHeroic28475: true }),
            ),
            mode: "replace",
          },
          30_000,
        );
        const refSummary = await buildSummary(refClient);
        heroicAloneFireRes = ownValue(refSummary.defence, "FireResist");
        heroicAloneEvasion = ownValue(refSummary.defence, "Evasion");
      } finally {
        await refClient.close();
      }

      const dryRun = await runWhatIf(client, {
        slot: "Jewel 28475",
        itemText: HEROIC_TRAGEDY_5998_RAW,
        apply: false,
      });
      assert.equal(dryRun.applied, false);
      // After dry-run rollback, baseline Undying Hate must be 100% lossless.
      const postDryTree = await inspectAllocatedTree(client, {
        full: true,
        engineDir: LIVE_ENGINE_DIR,
      });
      const postDrySummary = await buildSummary(client);
      assert.deepEqual(collectConqueringSocketIds(postDryTree.overrides), [61834]);
      assert.equal(postDrySummary.primaryDps, baseSummary.primaryDps);
      assert.equal(postDrySummary.totalEhp, baseSummary.totalEhp);
      assert.equal(
        ownValue(postDrySummary.defence, "FireResist"),
        ownValue(baseSummary.defence, "FireResist"),
      );

      // Apply equipping Heroic Tragedy at 28475 on top of Undying Hate at 61834:
      // strictly 1 Historic jewel may be active, and stats must match the single winner (no stacking).
      const applyRes = await runWhatIf(client, {
        slot: "Jewel 28475",
        itemText: HEROIC_TRAGEDY_5998_RAW,
        apply: true,
      });
      assert.equal(applyRes.applied, true);
      const postApplyTree = await inspectAllocatedTree(client, {
        full: true,
        engineDir: LIVE_ENGINE_DIR,
      });
      const postApplySockets = collectConqueringSocketIds(postApplyTree.overrides);
      assert.equal(
        postApplySockets.length,
        1,
        `what-if equip --apply must never activate 2 Historic jewels, got ${JSON.stringify(postApplySockets)}`,
      );
      const postApplySummary = await buildSummary(client);
      if (postApplySockets[0] === 28475) {
        assert.equal(ownValue(postApplySummary.defence, "FireResist"), heroicAloneFireRes);
        assert.equal(ownValue(postApplySummary.defence, "Evasion"), heroicAloneEvasion);
        assert.equal(ownValue(postApplyTree.overrides, "63659"), undefined);
      } else {
        assert.equal(
          ownValue(postApplySummary.defence, "FireResist"),
          ownValue(baseSummary.defence, "FireResist"),
        );
        assert.equal(
          ownValue(postApplySummary.defence, "Evasion"),
          ownValue(baseSummary.defence, "Evasion"),
        );
        assert.equal(ownValue(postApplyTree.overrides, "31129"), undefined);
      }
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
