// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { ablateItemAffixes, createBridgeClientWorkerAdapter } from "@pob4agents/analyzer";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

function makeLifeSpiritAmuletBuildXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="85" targetVersion="0_1" className="Witch" ascendClassName="Infernalist" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="1" ascendClassId="1" nodes="54447"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="" label="Main">
        <Gem nameSpec="Spark" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Soul Pendant
Solar Amulet
Item Level: 82
Implicits: 0
+80 to maximum Life
+30 to Spirit
+25% to Fire Resistance
    </Item>
    <ItemSet id="1" useSecondWeaponSet="false">
      <Slot name="Amulet" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

describe("live PoB2 engine trade_eval_items lifeDelta/spiritDelta & ablateItemAffixes", () => {
  it("emits real lifeDelta and spiritDelta from trade_eval_items and flags Spirit >= 15 as load-bearing", {
    skip: LIVE_ENGINE_DIR.length === 0,
    timeout: 90_000,
  }, async () => {
    const assets = locatePoe2Assets();
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-trade-life-spirit-"));
    const client = new BridgeClient({
      engineDir: LIVE_ENGINE_DIR,
      luaDir: assets.luaDir,
      runtimeDir: tmpRuntime,
      slotName: "live_trade_life_spirit",
      startupTimeoutMs: 45_000,
    });
    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true, startRes.ok ? undefined : startRes.error.message);

      const code = xmlToShareCode(makeLifeSpiritAmuletBuildXml());
      await client.call("import_code", { code, mode: "replace" }, 30_000);

      const worker = createBridgeClientWorkerAdapter(client, { engineDir: LIVE_ENGINE_DIR });

      // 1. Direct live trade_eval_items RPC removing both +80 Life and +30 Spirit.
      const strippedAmulet = [
        "Rarity: RARE",
        "Soul Pendant",
        "Solar Amulet",
        "Item Level: 82",
        "Implicits: 0",
        "+25% to Fire Resistance",
      ].join("\n");
      const directRes = await worker.call("trade_eval_items", {
        slotName: "Amulet",
        items: [{ id: "no_life_spirit", itemText: strippedAmulet }],
      });
      assert.ok(Array.isArray(directRes.results));
      const row0 = directRes.results[0];
      assert.ok(isRecord(row0));
      assert.equal(row0.valid, true);
      assert.equal(typeof row0.lifeDelta, "number");
      assert.equal(typeof row0.spiritDelta, "number");
      const lifeDelta = typeof row0.lifeDelta === "number" ? row0.lifeDelta : Number.NaN;
      const spiritDelta = typeof row0.spiritDelta === "number" ? row0.spiritDelta : Number.NaN;
      assert.ok(lifeDelta < -40, `expected negative lifeDelta, got ${lifeDelta}`);
      assert.ok(spiritDelta <= -25, `expected negative spiritDelta <= -25, got ${spiritDelta}`);

      // 2. End-to-end ablateItemAffixes via live trade_eval_batch.
      const ablateRes = await ablateItemAffixes(worker, { slot: "Amulet" });
      assert.equal(ablateRes.evaluationMode, "trade_eval_batch");
      const lifeRow = ablateRes.ablations.find((a) => a.affixLine.includes("maximum Life"));
      const spiritRow = ablateRes.ablations.find((a) => a.affixLine.includes("to Spirit"));
      assert.ok(lifeRow !== undefined, "expected Life affix row");
      assert.ok(spiritRow !== undefined, "expected Spirit affix row");
      assert.ok(
        lifeRow.marginalLife > 40,
        `expected marginalLife > 40, got ${lifeRow.marginalLife}`,
      );
      assert.ok(
        spiritRow.marginalSpirit >= 25,
        `expected marginalSpirit >= 25, got ${spiritRow.marginalSpirit}`,
      );
      assert.equal(spiritRow.isLoadBearing, true);
      assert.ok(ablateRes.sacrificeAnalysis !== undefined);
    } finally {
      await client.close().catch(() => {});
      fs.rmSync(tmpRuntime, { recursive: true, force: true });
    }
  });
});
