// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError, isRecord, ownValue } from "@pob4agents/core";
import { GameDataStore, queryGameData } from "@pob4agents/game-store";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";

const ASSETS_DIR = locatePoe2Assets().assetsRoot;

function readSwitchVariant(
  item: Readonly<Record<string, unknown>>,
  key: string,
): Record<string, unknown> | undefined {
  const variants = ownValue(item, "switchVariants");
  if (!isRecord(variants)) return undefined;
  const entry = ownValue(variants, key);
  return isRecord(entry) ? entry : undefined;
}

describe("@pob4agents/game-store data tree switchable class resolution & shared starts", () => {
  const store = new GameDataStore({ assetsDir: ASSETS_DIR });

  it("resolves Duelist/Mercenary switchable starting nodes (#59915, #2455, #44605, #41210) with default switchVariants and --class overrides", () => {
    const cases: ReadonlyArray<{
      readonly id: number;
      readonly mercName: string;
      readonly mercStat: string;
      readonly duelistName: string;
      readonly duelistStat: string;
    }> = [
      {
        id: 59915,
        mercName: "Projectile Damage",
        mercStat: "10% increased Projectile Damage",
        duelistName: "Attack Damage",
        duelistStat: "10% increased Attack Damage",
      },
      {
        id: 2455,
        mercName: "Projectile Damage",
        mercStat: "8% increased Projectile Damage",
        duelistName: "Attack Damage",
        duelistStat: "8% increased Attack Damage",
      },
      {
        id: 44605,
        mercName: "Remorseless",
        mercStat: "15% increased Projectile Damage",
        duelistName: "Guts and Glory",
        duelistStat: "15% increased Attack Damage",
      },
      {
        id: 41210,
        mercName: "Ricochet",
        mercStat: "15% increased Projectile Damage",
        duelistName: "Armed to the Teeth",
        duelistStat: "15% increased Melee Damage",
      },
    ];

    const ids = cases.map((c) => c.id);

    // 1. Default (no --class): returns base Mercenary fields plus prototype-safe switchVariants.Duelist.
    const defaultRes = queryGameData("tree", "", {
      store,
      treeNodeIds: ids,
      preferBundledTree: true,
    });
    assert.equal(defaultRes.resolvedClass, undefined);
    const defaultById = new Map(defaultRes.items.map((it) => [Number(it.nodeId), it]));
    for (const tc of cases) {
      const item = defaultById.get(tc.id);
      assert.ok(item !== undefined, `missing #${tc.id}`);
      assert.equal(item.name, tc.mercName);
      assert.ok(Array.isArray(item.stats) && item.stats.includes(tc.mercStat));
      assert.equal(item.resolvedClass, undefined);
      const rawVariants = ownValue(item, "switchVariants");
      assert.ok(isRecord(rawVariants), `#${tc.id} must expose switchVariants`);
      assert.equal(Object.getPrototypeOf(rawVariants), null, "switchVariants must be null-proto");
      assert.equal(ownValue(rawVariants, "default"), undefined);
      const duelistVar = readSwitchVariant(item, "Duelist");
      assert.ok(duelistVar !== undefined, `#${tc.id} missing Duelist switchVariant`);
      assert.equal(duelistVar.name, tc.duelistName);
      assert.ok(Array.isArray(duelistVar.stats) && duelistVar.stats.includes(tc.duelistStat));
    }

    // 2. --class Duelist, Chinese 决斗者 / 決鬥者, and Duelist ascendancy Master at Arms all resolve Duelist text.
    for (const rawClass of ["Duelist", "决斗者", "決鬥者", "Master at Arms", "武器大师"] as const) {
      const expectedResolved =
        rawClass === "Master at Arms" || rawClass === "武器大师" ? "Master at Arms" : "Duelist";
      const res = queryGameData("tree", "", {
        store,
        treeNodeIds: ids,
        treeClass: rawClass,
        preferBundledTree: true,
      });
      assert.equal(res.resolvedClass, expectedResolved);
      const byId = new Map(res.items.map((it) => [Number(it.nodeId), it]));
      for (const tc of cases) {
        const item = byId.get(tc.id);
        assert.ok(item !== undefined);
        assert.equal(item.name, tc.duelistName);
        assert.ok(Array.isArray(item.stats) && item.stats.includes(tc.duelistStat));
        assert.equal(item.resolvedClass, expectedResolved);
        const baseVar = readSwitchVariant(item, "default");
        assert.ok(baseVar !== undefined, `#${tc.id} switched must preserve default variant`);
        assert.equal(baseVar.name, tc.mercName);
        const duelistVar = readSwitchVariant(item, "Duelist");
        assert.equal(duelistVar?.name, tc.duelistName);
      }
    }

    // 3. --class Mercenary / 佣兵 stays on Mercenary base fields and still exposes switchVariants.Duelist.
    for (const rawClass of ["Mercenary", "佣兵"] as const) {
      const res = queryGameData("tree", "", {
        store,
        treeNodeIds: ids,
        treeClass: rawClass,
        preferBundledTree: true,
      });
      assert.equal(res.resolvedClass, "Mercenary");
      const byId = new Map(res.items.map((it) => [Number(it.nodeId), it]));
      for (const tc of cases) {
        const item = byId.get(tc.id);
        assert.ok(item !== undefined);
        assert.equal(item.name, tc.mercName);
        assert.ok(Array.isArray(item.stats) && item.stats.includes(tc.mercStat));
        assert.equal(item.resolvedClass, "Mercenary");
        assert.equal(readSwitchVariant(item, "Duelist")?.name, tc.duelistName);
      }
    }
  });

  it("resolves Shadow/Monk, Witch/Sorceress, and Abyssal Lich ascendancy switchable nodes", () => {
    // Shadow/Monk #7344: Reaping vs Life from Death
    const shadow = queryGameData("tree", "", {
      store,
      treeNodeIds: [7344],
      treeClass: "Shadow",
      preferBundledTree: true,
    });
    assert.equal(shadow.items[0]?.name, "Reaping");
    assert.equal(shadow.items[0]?.resolvedClass, "Shadow");
    assert.equal(readSwitchVariant(shadow.items[0] ?? {}, "default")?.name, "Life from Death");

    const monk = queryGameData("tree", "", {
      store,
      treeNodeIds: [7344],
      treeClass: "武僧",
      preferBundledTree: true,
    });
    assert.equal(monk.items[0]?.name, "Life from Death");
    assert.equal(monk.items[0]?.resolvedClass, "Monk");
    assert.equal(readSwitchVariant(monk.items[0] ?? {}, "Shadow")?.name, "Reaping");

    // Witch/Sorceress #3823: Power of the Dead vs Elemental Force
    const witch = queryGameData("tree", "", {
      store,
      treeNodeIds: [3823],
      treeClass: "女巫",
      preferBundledTree: true,
    });
    assert.equal(witch.items[0]?.name, "Power of the Dead");
    assert.equal(witch.items[0]?.resolvedClass, "Witch");

    const sorc = queryGameData("tree", "", {
      store,
      treeNodeIds: [3823],
      treeClass: "Sorceress",
      preferBundledTree: true,
    });
    assert.equal(sorc.items[0]?.name, "Elemental Force");
    assert.equal(readSwitchVariant(sorc.items[0] ?? {}, "Witch")?.name, "Power of the Dead");

    // Abyssal Lich #2516 (name + stats + ascendancyName override) & #59 (ascendancyName-only override)
    const abyssal = queryGameData("tree", "", {
      store,
      treeNodeIds: [2516, 59],
      treeClass: "深渊巫妖",
      preferBundledTree: true,
    });
    assert.equal(abyssal.resolvedClass, "Abyssal Lich");
    assert.equal(abyssal.items[0]?.name, "Steward of Kulemak");
    assert.equal(abyssal.items[0]?.ascendancyName, "Abyssal Lich");
    assert.equal(readSwitchVariant(abyssal.items[0] ?? {}, "default")?.name, "Price of Power");
    assert.equal(abyssal.items[1]?.name, "Incessant Cacophony");
    assert.equal(abyssal.items[1]?.ascendancyName, "Abyssal Lich");
    assert.equal(readSwitchVariant(abyssal.items[1] ?? {}, "default")?.ascendancyName, "Lich");
  });

  it("searches switchable variant names/stats with and without --class while preserving base ranking", () => {
    // 1. Without --class: variant-only names hit #44605 and #41210 and annotate matchedSwitchVariants.
    const gutsDefault = queryGameData("tree", "Guts and Glory", { store });
    assert.equal(gutsDefault.count, 1);
    assert.equal(gutsDefault.items[0]?.nodeId, 44605);
    assert.equal(gutsDefault.items[0]?.name, "Remorseless");
    assert.deepEqual(gutsDefault.items[0]?.matchedSwitchVariants, ["Duelist"]);
    assert.equal(readSwitchVariant(gutsDefault.items[0] ?? {}, "Duelist")?.name, "Guts and Glory");

    const armedDefault = queryGameData("tree", "Armed to the Teeth", { store });
    assert.equal(armedDefault.count, 1);
    assert.equal(armedDefault.items[0]?.nodeId, 41210);
    assert.deepEqual(armedDefault.items[0]?.matchedSwitchVariants, ["Duelist"]);
    assert.equal(
      readSwitchVariant(armedDefault.items[0] ?? {}, "Duelist")?.name,
      "Armed to the Teeth",
    );

    // Without --class: stat search hits #59915 via Duelist variant.
    const attack10Default = queryGameData("tree", "10% increased Attack Damage", {
      store,
      limit: 50,
    });
    const hit59915 = attack10Default.items.find((it) => it.nodeId === 59915);
    assert.ok(hit59915 !== undefined, "expected #59915 via Duelist switchVariant");
    assert.deepEqual(hit59915.matchedSwitchVariants, ["Duelist"]);
    assert.equal(readSwitchVariant(hit59915, "Duelist")?.name, "Attack Damage");

    // 2. With --class Duelist: "Attack Damage" immediately surfaces Duelist's switched nodes (#44605, #2455, #59915).
    const attackDuelist = queryGameData("tree", "Attack Damage", {
      store,
      treeClass: "Duelist",
      limit: 20,
    });
    assert.equal(attackDuelist.resolvedClass, "Duelist");
    const duelistHitIds = new Set(attackDuelist.items.map((it) => Number(it.nodeId)));
    assert.ok(duelistHitIds.has(44605), "Duelist Attack Damage search must surface #44605");
    assert.ok(duelistHitIds.has(2455), "Duelist Attack Damage search must surface #2455");
    assert.ok(duelistHitIds.has(59915), "Duelist Attack Damage search must surface #59915");
    const d59915 = attackDuelist.items.find((it) => it.nodeId === 59915);
    assert.equal(d59915?.name, "Attack Damage");
    assert.equal(d59915?.resolvedClass, "Duelist");

    // With --class Duelist, Mercenary-only name "Remorseless" does NOT match; with --class Mercenary, "Guts and Glory" does NOT match.
    const remorselessAsDuelist = queryGameData("tree", "Remorseless", {
      store,
      treeClass: "Duelist",
    });
    assert.equal(remorselessAsDuelist.count, 0);
    const gutsAsMerc = queryGameData("tree", "Guts and Glory", {
      store,
      treeClass: "Mercenary",
    });
    assert.equal(gutsAsMerc.count, 0);
    const remorselessAsMerc = queryGameData("tree", "Remorseless", {
      store,
      treeClass: "Mercenary",
    });
    assert.equal(remorselessAsMerc.items[0]?.nodeId, 44605);

    // Base ranking preserved for generic Chaos query (top 2 instills stay Agonising Calamity & Blackfire Brew).
    const chaosRes = queryGameData("tree", "Chaos", { store, limit: 2 });
    assert.deepEqual(
      chaosRes.items.map((it) => it.nodeId),
      [43088, 143],
    );
  });

  it("emits classesStart for all 6 shared ClassStart nodes and resolves neighbors under --class", () => {
    const expectedStarts: ReadonlyArray<readonly [number, readonly string[]]> = [
      [50986, ["Duelist", "Mercenary"]],
      [44683, ["Shadow", "Monk"]],
      [47175, ["Marauder", "Warrior"]],
      [50459, ["Ranger", "Huntress"]],
      [54447, ["Witch", "Sorceress"]],
      [61525, ["Templar", "Druid"]],
    ];
    const res = queryGameData("tree", "", {
      store,
      treeNodeIds: expectedStarts.map(([id]) => id),
      preferBundledTree: true,
    });
    assert.equal(res.count, 6);
    for (let i = 0; i < expectedStarts.length; i += 1) {
      const [id, classes] = expectedStarts[i] ?? [0, []];
      const item = res.items[i];
      assert.equal(item?.nodeId, id);
      assert.equal(item?.entryType, "class_start");
      assert.deepEqual(item?.classesStart, classes);
    }

    // Neighbor resolution under --class Duelist resolves #59915 from Projectile Damage -> Attack Damage.
    const startWithNb = queryGameData("tree", "", {
      store,
      treeNodeIds: [50986],
      treeClass: "Duelist",
      includeNeighbors: true,
      preferBundledTree: true,
    });
    const neighbors = startWithNb.items[0]?.neighbors;
    assert.ok(Array.isArray(neighbors));
    const nb59915 = neighbors.find((n) => isRecord(n) && n.nodeId === 59915);
    assert.ok(isRecord(nb59915));
    assert.equal(nb59915.name, "Attack Damage");
  });

  it("rejects invalid class names and prototype-pollution keys cleanly", () => {
    for (const bad of [
      "",
      "   ",
      "NonExistentClass",
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "Duelist\nForgedLine",
    ]) {
      assert.throws(
        () => queryGameData("tree", "Attack Damage", { store, treeClass: bad }),
        (err: unknown) => {
          assert.ok(err instanceof AppError);
          assert.equal(err.code, "POE2-INVALID-ARGS");
          assert.ok(!err.message.includes("\n"), "error message must sanitize newlines");
          return true;
        },
        `expected InvalidArgs for treeClass=${JSON.stringify(bad)}`,
      );
    }
    assert.equal(Object.hasOwn(Object.prototype, "Duelist"), false);
  });
});
