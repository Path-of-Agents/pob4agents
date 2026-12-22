// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { resolveFullPoe2BuildSource } from "@pob4agents/analyzer";
import { POB2_ENV_KEYS, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir, locatePoe2Assets } from "@pob4agents/lua-bridge";
import { readFiniteNumber, readRecord } from "../src/worker_adapter.js";

function resolveLiveEngineDir(): string {
  const candidates = [
    process.env[POB2_ENV_KEYS.ENGINE_DIR],
    process.env.LOCALAPPDATA !== undefined
      ? path.join(process.env.LOCALAPPDATA, "pob4agents2", "engine")
      : undefined,
    path.join(os.homedir(), ".local", "share", "pob4agents2", "engine"),
  ];
  for (const cand of candidates) {
    const trimmed = cand?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

const LIVE_ENGINE_DIR = resolveLiveEngineDir();

const SANITIZED_LEGACY_NINJA_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
\t<Build ascendClassName="Infernalist" className="Witch" level="91" mainSocketGroup="1" targetVersion="0_1"/>
\t<Tree activeSpec="1">
\t\t<Spec ascendClassId="1" classId="1" masteryEffects="" nodes="517" treeVersion="1_0">
\t\t\t<Overrides>
\t\t\t\t<AttributeOverride dexNodes="" intNodes="" strNodes=""/>
\t\t\t</Overrides>
\t\t</Spec>
\t</Tree>
\t<Skills activeSkillSet="1">
\t\t<SkillSet id="1"/>
\t</Skills>
\t<Items activeItemSet="1">
\t\t<ItemSet id="1"/>
\t</Items>
\t<Config activeConfigSet="1">
\t\t<ConfigSet id="1">
\t\t\t<Input name="questAct 2Valley of the TitansMedallion" string="30% increased Charm Effect Duration
\t+1 Charm Slot"/>
\t\t\t<Input name="questAct 3Venom CryptsVenom Draught" string="25% increased Stun Threshold"/>
\t\t\t<Input name="questAct 4Abandoned PrisonGoddess of Justice" string="30% increased Life Recovery from Flasks"/>
\t\t\t<Input name="questAct 4Eye of HinekoraTribal Medicine" string="30% increased Global Armour, Evasion and Energy Shield"/>
\t\t\t<Input name="questAct 4Halls Of The DeadNgamahu&apos;s Test" string="+5% to Fire Resistance"/>
\t\t\t<Input name="questAct 4Halls Of The DeadTasalio&apos;s Test" string="+5% to Cold Resistance"/>
\t\t\t<Input name="questAct 4Halls Of The DeadTawhoa&apos;s Test" string="+5% to Lightning Resistance"/>
\t\t</ConfigSet>
\t</Config>
</PathOfBuilding2>`;

describe("legacy Config quest rewards live PoB2 engine restoration", {
  skip: LIVE_ENGINE_DIR.length === 0,
}, () => {
  it("restores +100 campaign Spirit and +15% elemental resistances in live v0.27.0 engine and re-imports idempotently", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-legacy-quest-live-"));
    const runtimeDir = path.join(tmpDir, "runtime");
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
      const started = await client.start();
      assert.equal(started.ok, true);

      // 1. Raw unmigrated legacy XML loses campaign Spirit and resists in v0.27.0
      await client.call(
        "import_code",
        { code: xmlToShareCode(SANITIZED_LEGACY_NINJA_XML), mode: "replace" },
        30_000,
      );
      const rawStats = readRecord(await client.call("get_stats", {}, 20_000), "stats");
      const rawSpirit = readFiniteNumber(rawStats, "Spirit", 0);
      const rawFire = readFiniteNumber(rawStats, "FireResist", 0);
      const rawCold = readFiniteNumber(rawStats, "ColdResist", 0);
      const rawLightning = readFiniteNumber(rawStats, "LightningResist", 0);

      // 2. Imported through resolveFullPoe2BuildSource migrates legacy quest inputs -> TreeData/1_0 nodes
      const resolved = await resolveFullPoe2BuildSource(SANITIZED_LEGACY_NINJA_XML, {
        engineDir: LIVE_ENGINE_DIR,
      });
      assert.ok(resolved.warnings.some((w) => w.startsWith("[legacy-quest-migrated]")));

      await client.call("import_code", { code: resolved.code, mode: "replace" }, 30_000);
      const migratedStats = readRecord(await client.call("get_stats", {}, 20_000), "stats");
      const migratedSpirit = readFiniteNumber(migratedStats, "Spirit", 0);
      const migratedFire = readFiniteNumber(migratedStats, "FireResist", 0);
      const migratedCold = readFiniteNumber(migratedStats, "ColdResist", 0);
      const migratedLightning = readFiniteNumber(migratedStats, "LightningResist", 0);

      assert.equal(migratedSpirit - rawSpirit, 100);
      assert.equal(migratedFire - rawFire, 15);
      assert.equal(migratedCold - rawCold, 15);
      assert.equal(migratedLightning - rawLightning, 15);

      // 3. Re-importing exported migrated XML is idempotent (zero double-counting, zero extra migration)
      const exported = await client.call("export_code", {}, 20_000);
      const exportedCode = String(exported.code ?? "");
      const reResolved = await resolveFullPoe2BuildSource(exportedCode, {
        engineDir: LIVE_ENGINE_DIR,
      });
      assert.equal(
        reResolved.warnings.some((w) => w.startsWith("[legacy-quest-migrated]")),
        false,
      );
      await client.call("import_code", { code: reResolved.code, mode: "replace" }, 30_000);
      const reStats = readRecord(await client.call("get_stats", {}, 20_000), "stats");
      assert.equal(readFiniteNumber(reStats, "Spirit", 0), migratedSpirit);
      assert.equal(readFiniteNumber(reStats, "FireResist", 0), migratedFire);
      assert.equal(readFiniteNumber(reStats, "ColdResist", 0), migratedCold);
      assert.equal(readFiniteNumber(reStats, "LightningResist", 0), migratedLightning);

      // 4. After migration + engine save, if the user removes all quest tree nodes and re-imports,
      // stripped legacy Config quest inputs must NOT resurrect fixed campaign rewards.
      const exportedXml = shareCodeToXml(exportedCode);
      assert.equal(exportedXml.includes('name="questAct 2Valley of the TitansMedallion"'), false);
      const userDeallocatedXml = exportedXml
        .replace(/nodes="[^"]*"/i, 'nodes="517"')
        .replace(/<VariantOverride\b[^>]*\/>/gi, "");
      const afterDeallocResolved = await resolveFullPoe2BuildSource(userDeallocatedXml, {
        engineDir: LIVE_ENGINE_DIR,
      });
      assert.equal(
        afterDeallocResolved.warnings.some((w) => w.startsWith("[legacy-quest-migrated]")),
        false,
      );
      await client.call(
        "import_code",
        { code: afterDeallocResolved.code, mode: "replace" },
        30_000,
      );
      const deallocStats = readRecord(await client.call("get_stats", {}, 20_000), "stats");
      assert.equal(readFiniteNumber(deallocStats, "Spirit", 0), rawSpirit);
      assert.equal(readFiniteNumber(deallocStats, "FireResist", 0), rawFire);
      assert.equal(readFiniteNumber(deallocStats, "ColdResist", 0), rawCold);
      assert.equal(readFiniteNumber(deallocStats, "LightningResist", 0), rawLightning);
    } finally {
      await client.close().catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
