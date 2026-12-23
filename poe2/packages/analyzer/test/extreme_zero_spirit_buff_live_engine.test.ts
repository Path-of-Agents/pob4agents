// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createBridgeClientWorkerAdapter, runExtremePipeline } from "@pob4agents/analyzer";
import { xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { ExtremeOutputSchema } from "@pob4agents/schema";

function countGemsInSkillGroupXml(xml: string, oneBasedGroupIndex: number): number {
  const skillMatches = [...xml.matchAll(/<Skill\b[^>]*>([\s\S]*?)<\/Skill>/gi)];
  const body = skillMatches[oneBasedGroupIndex - 1]?.[1] ?? "";
  return [...body.matchAll(/<Gem\b/gi)].length;
}

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

describe("extreme zero-spirit buff support live PoB2 engine integration", {
  skip: LIVE_ENGINE_DIR.length === 0,
}, () => {
  it("mines data-driven zero-spirit buff supports for open persistent buffs, skips full 6-link buff groups, preserves SpiritUnreserved >= 0, and leaves source unmodified", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-extreme-buff-live-"));
    const runtimeDir = path.join(tmpDir, "runtime");
    const outDir = path.join(tmpDir, "out");
    fs.mkdirSync(runtimeDir, { recursive: true });

    const assets = locatePoe2Assets({});
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      runtimeDir,
      assetsDir: assets.assetsRoot,
      luaDir: assets.luaDir,
      dataDir: assets.dataDir,
    });

    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true);

      const liveBuildXml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" targetVersion="0_1" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="7" ascendClassId="1" nodes=""/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1" label="Arc Setup">
        <Gem nameSpec="Arc" enabled="true" level="20" quality="20"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Elemental Conflux Buff">
        <Gem nameSpec="Elemental Conflux" enabled="true" level="20" quality="20"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Charge Regulation Buff">
        <Gem nameSpec="Charge Regulation" enabled="true" level="19" quality="20"/>
      </Skill>
      <Skill enabled="true" mainActiveSkill="1" label="Full Arctic Armour">
        <Gem nameSpec="Arctic Armour" enabled="true" level="20" quality="20"/>
        <Gem nameSpec="Cold Mastery" enabled="true" level="20" quality="0"/>
        <Gem nameSpec="Cold Attunement" enabled="true" level="20" quality="0"/>
        <Gem nameSpec="Deep Freeze" enabled="true" level="20" quality="0"/>
        <Gem nameSpec="Freeze" enabled="true" level="20" quality="0"/>
        <Gem nameSpec="Biting Frost I" enabled="true" level="20" quality="0"/>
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
+2 to Level of all Lightning Spell Skills
+140 to maximum Mana
</Item>
    <Item id="2">Rarity: RARE
Spirit Mantle
Hexer's Robe
Quality: 20
Implicits: 0
+300 to Spirit
+180 to maximum Mana
+120 to maximum Energy Shield
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Body Armour" itemId="2"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="enemyIsBoss" string="Pinnacle"/>
      <Input name="usePowerCharges" boolean="true"/>
      <Input name="useFrenzyCharges" boolean="true"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

      const code = xmlToShareCode(liveBuildXml);
      await client.call("import_code", { code, mode: "replace" }, 30_000);
      const beforeStats = await client.call("get_stats", {}, 20_000);

      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });
      worker.lastGoodCode = code;

      const result = await runExtremePipeline(worker, {
        targetSlot: "main",
        profile: "all",
        chaosFloor: 75,
        maxRounds: 1,
        maxSeconds: 120,
        outDir,
        offline: true,
        autonomous: true,
        engineDir: LIVE_ENGINE_DIR,
        assetsDir: assets.assetsRoot,
      });

      const parsed = ExtremeOutputSchema.parse(result);
      assert.equal(parsed.hygiene.sourceUnmodified, true);
      assert.equal(parsed.hygiene.sourceSha256Before, parsed.hygiene.sourceSha256After);
      const afterStats = await client.call("get_stats", {}, 20_000);
      assert.deepEqual(afterStats.stats, beforeStats.stats);

      const endgameTier = parsed.tiers.find((t) => t.tier === "endgame");
      const bossTier = parsed.tiers.find((t) => t.tier === "boss");
      assert.ok(endgameTier !== undefined);
      assert.ok(bossTier !== undefined);

      // Both open persistent buff groups (SkillGroup#2 and SkillGroup#3) get distinct zero-spirit upgrades
      const endgameBuffCands = endgameTier.selectedCandidates.filter((c) =>
        c.id.startsWith("buff_support:"),
      );
      assert.ok(
        endgameBuffCands.length >= 2,
        `Expected endgame tier to select zero-spirit buff supports for both open persistent buff groups, got: ${JSON.stringify(endgameTier.selectedCandidates.map((c) => c.label))}`,
      );
      const buffSlots = new Set(endgameBuffCands.map((c) => c.slot));
      assert.ok(buffSlots.has("SkillGroup#2"));
      assert.ok(buffSlots.has("SkillGroup#3"));

      for (const tier of parsed.tiers) {
        assert.ok(
          !tier.selectedCandidates.some((c) => c.slot === "SkillGroup#4"),
          `Full 6-link SkillGroup#4 must not be mined in tier ${tier.tier}`,
        );
        const supportLabels = tier.selectedCandidates
          .filter((c) => c.kind === "support")
          .map((c) =>
            c.label
              .replace(/^.*:\s*/, "")
              .trim()
              .toLowerCase(),
          );
        assert.equal(
          new Set(supportLabels).size,
          supportLabels.length,
          `Duplicate support selected across groups in tier ${tier.tier}: ${supportLabels.join(", ")}`,
        );
      }

      for (const tier of [endgameTier, bossTier]) {
        assert.ok(tier.exportXmlPath !== undefined && fs.existsSync(tier.exportXmlPath));
        const tierXml = fs.readFileSync(tier.exportXmlPath, "utf8");
        assert.equal(countGemsInSkillGroupXml(tierXml, 2), 2);
        assert.equal(countGemsInSkillGroupXml(tierXml, 3), 2);
        assert.equal(countGemsInSkillGroupXml(tierXml, 4), 6);

        await client.call(
          "import_code",
          { code: xmlToShareCode(tierXml), mode: "replace" },
          30_000,
        );
        const reStatsPayload = await client.call("get_stats", {}, 20_000);
        const rawStats =
          typeof reStatsPayload.stats === "object" && reStatsPayload.stats !== null
            ? reStatsPayload.stats
            : {};
        const reDps = Number(
          Reflect.get(rawStats, "CombinedDPS") ?? Reflect.get(rawStats, "TotalDPS") ?? 0,
        );
        const reSpirit = Number(Reflect.get(rawStats, "SpiritUnreserved") ?? -999);
        assert.ok(
          reSpirit >= 0 && reSpirit >= parsed.baseline.spiritUnreserved,
          `Tier ${tier.tier}: expected SpiritUnreserved (${reSpirit}) >= 0 and >= baseline (${parsed.baseline.spiritUnreserved})`,
        );
        assert.ok(
          reDps > parsed.baseline.dps,
          `Tier ${tier.tier}: expected CombinedDPS (${reDps}) > baseline (${parsed.baseline.dps})`,
        );
      }
    } finally {
      await client.close().catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
