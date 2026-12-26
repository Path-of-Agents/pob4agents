// SPDX-License-Identifier: GPL-3.0-only
import {
  type BridgeHealth,
  type BridgeRequest,
  type BridgeResponse,
  type BridgeTransport,
  isRecord,
  ok,
  type Result,
  shareCodeToXml,
  xmlToShareCode,
} from "@pob4agents/core";

export interface MockBuildState {
  level: number;
  classId: number;
  className: string;
  ascendClassName: string;
  treeVersion: string;
  stats: Record<string, number>;
  notes: string;
  xml: string;
  items: Array<Record<string, unknown>>;
  slots: Array<Record<string, unknown>>;
  mainSocketGroup?: number;
  groups: Array<Record<string, unknown>>;
  skillWeaponSets: Array<Record<string, unknown>>;
  allocatedNodes: number[];
  allocMode: number;
  nodeModes: Record<string, number>;
  reallocateBlockedNodeIds?: number[];
  configSections: Array<Record<string, unknown>>;
  configInputs: Record<string, unknown>;
  customMods: string;
  simulatePersistentTributeDrift: boolean;
  simulateClearableTributeDrift: boolean;
  tooltipSupported: boolean;
  tradeEvalBatchSupported: boolean;
}

interface MockRuntimeContext {
  state: MockBuildState;
  readonly snapshots: Map<string, MockBuildState>;
  readonly codeStore: Map<string, MockBuildState>;
  snapSeq: number;
  itemIdSeq: number;
}

export const GOLDEN_MAIN_XML = `<PathOfBuilding2>
  <Build level="92" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" nodes="1,10,20,30,40">
      <WeaponSet1 nodes="20"/>
      <WeaponSet2 nodes="30"/>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE\nDoom Bow\nWarmonger Bow\nImplicits: 1\n+25% to Critical Hit Chance\n150% increased Physical Damage\n+90 to Maximum Life\n+35% to Fire Resistance</Item>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Galvanic Shards" skillId="GalvanicShards" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Martial Tempo" skillId="SupportMartialTempo" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config>
    <Input name="enemyIsBoss" string="Pinnacle"/>
  </Config>
</PathOfBuilding2>`;

export const GOLDEN_REF_XML = `<PathOfBuilding2>
  <Build level="95" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" nodes="1,10,20,50,60">
      <WeaponSet1 nodes="20,50"/>
      <WeaponSet2 nodes="60"/>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE\nMirror Bow\nWarmonger Bow\nImplicits: 1\n+30% to Critical Hit Chance\n200% increased Physical Damage</Item>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Explosive Shot" skillId="ExplosiveShot" level="21" quality="23" enabled="true"/>
        <Gem nameSpec="Primal Armament" skillId="SupportPrimalArmament" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config>
    <Input name="enemyIsBoss" string="Pinnacle"/>
  </Config>
</PathOfBuilding2>`;

export function createDefaultMockState(overrides: Partial<MockBuildState> = {}): MockBuildState {
  const base: MockBuildState = {
    level: 92,
    classId: 9,
    className: "Mercenary",
    ascendClassName: "Gemling Legionnaire",
    treeVersion: "0_5",
    stats: {
      CombinedDPS: 123729.47,
      TotalDPS: 118500.0,
      TotalDotDPS: 5229.47,
      AverageDamage: 24745.89,
      Speed: 5.0,
      CritChance: 35.0,
      CritMultiplier: 3.1,
      HitChance: 100.0,
      ManaCost: 42.0,
      TotalEHP: 10702.3,
      Life: 2409,
      LifeUnreserved: 2409,
      Mana: 620,
      ManaUnreserved: 620,
      ManaRegenRecovery: 225,
      Spirit: 160,
      SpiritUnreserved: 40,
      EnergyShield: 0,
      Armour: 6500,
      Evasion: 4200,
      PhysicalMaximumHitTaken: 6800,
      FireMaximumHitTaken: 5200,
      ColdMaximumHitTaken: 5600,
      LightningMaximumHitTaken: 4100,
      ChaosMaximumHitTaken: 9636,
      FireResist: -10,
      FireResistTotal: -10,
      ColdResist: 4,
      ColdResistTotal: 4,
      LightningResist: -50,
      LightningResistTotal: -50,
      ChaosResist: 75,
      ChaosResistTotal: 75,
      Str: 150,
      Dex: 180,
      Int: 120,
      ReqStr: 120,
      ReqDex: 140,
      ReqInt: 100,
      Tribute: 100,
    },
    notes: "^xFF8800Author Guide^7\nKeep Fire/Cold/Lightning capped with +15% overcap.",
    xml: GOLDEN_MAIN_XML,
    items: [
      {
        id: 1,
        name: "Doom Bow",
        baseName: "Warmonger Bow",
        type: "Bow",
        raw: [
          "Rarity: RARE",
          "Doom Bow",
          "Warmonger Bow",
          "Sockets: S S",
          "Implicits: 1",
          "+25% to Critical Hit Chance",
          "150% increased Physical Damage",
          "+90 to Maximum Life",
          "+35% to Fire Resistance",
        ].join("\n"),
      },
      {
        id: 2,
        name: "Aegis Mail",
        baseName: "Expert Plate",
        type: "Body Armour",
        raw: [
          "Rarity: RARE",
          "Aegis Mail",
          "Full Plate",
          "Sockets: S S",
          "Implicits: 0",
          "+110 to Maximum Life",
          "+30% to Cold Resistance",
        ].join("\n"),
      },
      {
        id: 3,
        name: "Solar Pendant",
        baseName: "Gold Amulet",
        type: "Amulet",
        raw: [
          "Rarity: RARE",
          "Solar Pendant",
          "Gold Amulet",
          "Implicits: 2",
          "{enchant}Allocates Overcharge",
          "15% increased Rarity of Items found",
          "+65 to Maximum Life",
        ].join("\n"),
      },
    ],
    slots: [
      { name: "Weapon 1", selItemId: 1 },
      { name: "Body Armour", selItemId: 2 },
      { name: "Amulet", selItemId: 3 },
      { name: "Ring 1", selItemId: 0 },
    ],
    groups: [
      {
        label: "Galvanic Shards",
        enabled: true,
        mainActiveSkill: 1,
        skills: [{ index: 1, name: "Galvanic Shards" }],
        gems: [
          { nameSpec: "Galvanic Shards", level: 20, quality: 16, enabled: true },
          { nameSpec: "Martial Tempo", level: 20, quality: 20, enabled: true, gemFamily: "speed" },
        ],
      },
      {
        label: "Herald of Thunder",
        enabled: true,
        mainActiveSkill: 1,
        skills: [
          { index: 1, name: "Herald of Thunder" },
          { index: 2, name: "Herald of Thunder Bolt" },
        ],
        gems: [
          { nameSpec: "Herald of Thunder", level: 20, quality: 10, enabled: true },
          { nameSpec: "Martial Tempo", level: 20, quality: 20, enabled: true, gemFamily: "speed" },
        ],
      },
    ],
    skillWeaponSets: [
      { index: 1, label: "Galvanic Shards", enabled: true, set1: true, set2: true, set3: false },
      { index: 2, label: "Herald of Thunder", enabled: true, set1: true, set2: false, set3: false },
    ],
    allocatedNodes: [1, 10, 20, 30, 40],
    allocMode: 0,
    nodeModes: { "1": 0, "10": 0, "20": 1, "30": 2, "40": 0 },
    configSections: [
      {
        name: "General",
        items: [
          { var: "enemyIsBoss", value: "Pinnacle", isShown: true },
          { var: "conditionUsingCharm", value: false, isShown: true },
          { var: "usePowerCharges", value: false, isShown: true },
        ],
      },
    ],
    configInputs: {
      enemyIsBoss: "Pinnacle",
      "questAct 1ClearfellBeira": true,
      "questAct 1FreythornKing In The Mists": true,
      "questAct 3Azak BogIgnagduk": true,
      "questInterlude 3Kriar VillageLythara": true,
    },
    customMods: "",
    simulatePersistentTributeDrift: false,
    simulateClearableTributeDrift: false,
    tooltipSupported: true,
    tradeEvalBatchSupported: true,
  };
  return { ...base, ...overrides };
}

function cloneState(st: MockBuildState): MockBuildState {
  return {
    ...st,
    stats: { ...st.stats },
    items: st.items.map((i) => ({ ...i })),
    slots: st.slots.map((s) => ({ ...s })),
    groups: st.groups.map((g) => ({
      ...g,
      gems: Array.isArray(g.gems) ? g.gems.map((gem) => (isRecord(gem) ? { ...gem } : gem)) : [],
    })),
    skillWeaponSets: st.skillWeaponSets.map((w) => ({ ...w })),
    allocatedNodes: [...st.allocatedNodes],
    allocMode: st.allocMode,
    nodeModes: { ...st.nodeModes },
    ...(st.reallocateBlockedNodeIds !== undefined
      ? { reallocateBlockedNodeIds: [...st.reallocateBlockedNodeIds] }
      : {}),
    configSections: st.configSections.map((s) => ({ ...s })),
    configInputs: { ...st.configInputs },
  };
}

function applyStatsForXml(state: MockBuildState, xml: string): void {
  state.xml = xml;
  if (xml.includes("Mirror Bow")) {
    state.stats.CombinedDPS = 160000;
    state.stats.TotalEHP = 12500;
  } else if (xml.includes("Explosive Shot")) {
    state.stats.CombinedDPS = 140000;
  } else if (xml.includes("Primal Armament")) {
    state.stats.CombinedDPS = 135000;
  } else if (xml.includes('nodes="1,10,20,50,60"')) {
    state.stats.CombinedDPS = 132000;
    state.stats.TotalEHP = 11500;
  }
}

function handleInspectRpc(
  ctx: MockRuntimeContext,
  method: string,
  params: Record<string, unknown>,
): Record<string, unknown> | null {
  const { state } = ctx;
  if (method === "get_stats") {
    return {
      stats: { ...state.stats },
      points: { used: state.allocatedNodes.length, usedMax: 123 },
    };
  }
  if (method === "get_sidebar") return { warnings: [] };
  if (method === "get_build_info") {
    return {
      level: state.level,
      classId: state.classId,
      className: state.className,
      ascendClassName: state.ascendClassName,
      treeVersion: state.treeVersion,
      points: { used: state.allocatedNodes.length, usedMax: 123, ascUsed: 8, ascMax: 8 },
    };
  }
  if (method === "get_build_header") return { title: `${state.className} ${state.level}` };
  if (method === "get_engine_diagnostics") return { winLuaHost: true, luaVersion: "LuaJIT 2.1" };
  if (method === "get_weapon_set_state") {
    return {
      allocMode: state.allocMode,
      activeWeaponSet: 1,
      useSecondWeaponSet: false,
      nodeModes: { ...state.nodeModes },
      skillWeaponSets: state.skillWeaponSets,
    };
  }
  if (method === "get_notes") return { text: state.notes };
  if (method === "list_items")
    return { activeItemSetId: 1, slots: state.slots, items: state.items };
  if (method === "item_raw") {
    const id = Number(params.id ?? 0);
    const found = state.items.find((it) => Number(it.id ?? 0) === id);
    return { raw: typeof found?.raw === "string" ? found.raw : "" };
  }
  if (method === "list_skills") {
    return { mainSocketGroup: state.mainSocketGroup ?? 1, groups: state.groups };
  }
  if (method === "get_tree_state")
    return { allocatedNodes: [...state.allocatedNodes], overrides: {} };
  if (method === "list_config") {
    return {
      sections: state.configSections,
      vars: state.configInputs,
      inputs: state.configInputs,
      customMods: state.customMods,
    };
  }
  if (method === "save_xml") return { xml: state.xml };
  return null;
}

function handleCowAndMutationRpc(
  ctx: MockRuntimeContext,
  method: string,
  params: Record<string, unknown>,
): Record<string, unknown> | null {
  if (method === "export_code") {
    const code = xmlToShareCode(ctx.state.xml);
    ctx.codeStore.set(code, cloneState(ctx.state));
    return { code };
  }
  if (method === "import_code") {
    const code = String(params.code ?? "");
    const saved = ctx.codeStore.get(code);
    if (saved !== undefined) {
      ctx.state = cloneState(saved);
      return { ok: true };
    }
    applyStatsForXml(ctx.state, shareCodeToXml(code));
    return { ok: true };
  }
  if (method === "cow_snapshot") {
    ctx.snapSeq += 1;
    const snapId = `snap_${ctx.snapSeq}`;
    ctx.snapshots.set(snapId, cloneState(ctx.state));
    return { snapId };
  }
  if (method === "cow_restore") {
    const snapId = String(params.snapId ?? "");
    const saved = ctx.snapshots.get(snapId);
    if (saved !== undefined) {
      ctx.state = cloneState(saved);
      if (ctx.state.simulatePersistentTributeDrift || ctx.state.simulateClearableTributeDrift) {
        ctx.state.stats.Tribute = (ctx.state.stats.Tribute ?? 100) + 17;
      }
    }
    if (params.drop === true) ctx.snapshots.delete(snapId);
    return { ok: true };
  }
  if (method === "clear_derived_cache") {
    if (ctx.state.simulateClearableTributeDrift && isRecord(params.baseline)) {
      ctx.state.stats.Tribute = Number(params.baseline.Tribute ?? 100);
    }
    return { ok: true };
  }
  if (method === "cow_drop") {
    ctx.snapshots.delete(String(params.snapId ?? ""));
    return { ok: true };
  }
  if (method === "pump") return { ok: true };
  if (method === "set_build_field") {
    if (params.field === "level") {
      const nextLv = Number(params.value ?? ctx.state.level);
      const diff = nextLv - ctx.state.level;
      ctx.state.level = nextLv;
      ctx.state.xml = ctx.state.xml.replace(/\blevel="\d+"/, `level="${nextLv}"`);
      ctx.state.stats.Life = (ctx.state.stats.Life ?? 2409) + diff * 12;
      ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) + diff * 400;
    } else if (params.field === "mainSocketGroup") {
      const nextGrp = Number(params.value ?? 1);
      ctx.state.mainSocketGroup = nextGrp;
      ctx.state.xml = ctx.state.xml.replace(
        /\bmainSocketGroup="\d+"/,
        `mainSocketGroup="${nextGrp}"`,
      );
      ctx.state.stats.CombinedDPS = nextGrp === 2 ? 245000 : 123729.47;
    } else if (params.field === "mainSkill") {
      const activeIdx = Number(params.value ?? 1);
      const curGrpIdx = ctx.state.mainSocketGroup ?? 1;
      const grp = ctx.state.groups[curGrpIdx - 1];
      if (grp !== undefined) {
        grp.mainActiveSkill = activeIdx;
      }
      ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) + activeIdx * 15000;
    }
    return { ok: true };
  }
  if (method === "add_item") {
    const raw = String(params.raw ?? "");
    const slotName = String(params.slotName ?? "Weapon 1");
    ctx.itemIdSeq += 1;
    const newId = ctx.itemIdSeq;
    const itemObj = { id: newId, name: `TestItem_${newId}`, raw, type: "Bow" };
    ctx.state.items.push(itemObj);
    const sl = ctx.state.slots.find((s) => s.name === slotName);
    if (sl !== undefined) sl.selItemId = newId;
    else ctx.state.slots.push({ name: slotName, selItemId: newId });

    if (raw.includes("200% increased Physical Damage")) {
      ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) + 18000;
    } else if (!raw.includes("150% increased Physical Damage") && slotName === "Weapon 1") {
      ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) - 35000;
    }
    if (!raw.includes("+90 to Maximum Life") && slotName === "Weapon 1") {
      ctx.state.stats.Life = (ctx.state.stats.Life ?? 2409) - 180;
      ctx.state.stats.TotalEHP = (ctx.state.stats.TotalEHP ?? 10702.3) - 900;
    }
    if (raw.includes("Iron Rune")) {
      ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) + 4200;
    }
    if (raw.includes("Allocates")) {
      ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) + 3100;
    }
    return { id: newId, item: itemObj, slots: ctx.state.slots };
  }
  if (method === "unequip_slot") {
    const slotName = String(params.slotName ?? "");
    const sl = ctx.state.slots.find((s) => s.name === slotName);
    if (sl !== undefined) sl.selItemId = 0;
    if (slotName === "Arm 1" || slotName === "Leg 1") {
      ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) * 0.85;
      ctx.state.stats.TotalEHP = (ctx.state.stats.TotalEHP ?? 10702.3) * 0.88;
      ctx.state.stats.FireResist = (ctx.state.stats.FireResist ?? 75) - 20;
      ctx.state.stats.Str = 100;
    } else {
      ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) * 0.8;
    }
    return { ok: true };
  }
  if (method === "set_skill_weapon_set") {
    const idx = Number(params.index ?? 1);
    const target = ctx.state.skillWeaponSets[idx - 1];
    if (target === undefined) return { changed: false, noOp: true, matchedCount: 0 };
    const nextS1 = typeof params.set1 === "boolean" ? params.set1 : Boolean(target.set1);
    const nextS2 = typeof params.set2 === "boolean" ? params.set2 : Boolean(target.set2);
    const nextS3 = typeof params.set3 === "boolean" ? params.set3 : Boolean(target.set3);
    const changed =
      nextS1 !== Boolean(target.set1) ||
      nextS2 !== Boolean(target.set2) ||
      nextS3 !== Boolean(target.set3);
    target.set1 = nextS1;
    target.set2 = nextS2;
    target.set3 = nextS3;
    return { set1: nextS1, set2: nextS2, set3: nextS3, changed, noOp: !changed };
  }
  if (method === "set_gem") {
    const delta = Number(params.level ?? 20) - 20;
    ctx.state.stats.ManaCost = 42 * 1.09 ** Math.max(0, delta);
    ctx.state.stats.CombinedDPS = 123729.47 * (1 + delta * 0.08);
    return { ok: true, changed: true };
  }
  if (method === "set_config") {
    const key = String(params.var ?? "");
    const prev = ctx.state.configInputs[key];
    ctx.state.configInputs[key] = params.value;
    if (key === "usePowerCharges" && params.value === true) {
      ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) + 12000;
    }
    return { ok: true, changed: prev !== params.value };
  }
  if (method === "set_custom_mods") {
    ctx.state.customMods = String(params.text ?? "");
    ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) + 5000;
    return { ok: true };
  }
  if (method === "set_alloc_mode") {
    const next = Math.trunc(Number(params.mode ?? 0));
    const changed = ctx.state.allocMode !== next;
    ctx.state.allocMode = next;
    return { ok: true, allocMode: next, changed, noOp: !changed };
  }
  if (method === "tree_click") {
    const nid = Number(params.id ?? 0);
    if (nid !== 9999) {
      const existingIdx = ctx.state.allocatedNodes.indexOf(nid);
      if (existingIdx >= 0) {
        ctx.state.allocatedNodes.splice(existingIdx, 1);
        delete ctx.state.nodeModes[String(nid)];
        ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) - 4500;
      } else if (ctx.state.reallocateBlockedNodeIds?.includes(nid) === true) {
        return { needsAttribute: true, allocatedNodes: [...ctx.state.allocatedNodes] };
      } else {
        ctx.state.allocatedNodes.push(nid);
        ctx.state.nodeModes[String(nid)] = ctx.state.allocMode;
        ctx.state.stats.CombinedDPS = (ctx.state.stats.CombinedDPS ?? 123729.47) + 4500;
      }
    }
    return { allocatedNodes: [...ctx.state.allocatedNodes] };
  }
  return null;
}

function handleAuditRpc(ctx: MockRuntimeContext, method: string): Record<string, unknown> | null {
  const { state } = ctx;
  if (method === "deep_audit_probe") {
    return {
      game: "poe2",
      pob2Version: "0.23.1",
      treeVersion: state.treeVersion,
      conversion: { table: {}, deadMods: [] },
      tabulateAttribution: [],
      armour: {
        armour: state.stats.Armour ?? 0,
        armourRatio: 10,
        physReductionCap: 90,
        physicalLadder: [
          { hitDamage: 1000, mitigationPct: 39.4 },
          { hitDamage: 5000, mitigationPct: 11.5 },
          { hitDamage: 10000, mitigationPct: 6.1 },
          { hitDamage: 20000, mitigationPct: 3.1 },
        ],
        hasElementalArmour: false,
        elementalLadders: {},
      },
      deflection: {
        chance: 0,
        chanceCap: 95,
        isIllusionRisk: false,
        totalEhp: state.stats.TotalEHP ?? 0,
      },
      block: { chance: 0, maxCap: 50, overcap: 0 },
      esChaosCi: {
        life: state.stats.Life ?? 0,
        energyShield: 0,
        isCI: false,
        chaosDoubleEsDamage: false,
        ciStunFreezeLockRisk: false,
      },
      pinnacleBuildup: { referenceThreshold: 3000000 },
      crossbow: null,
      resists: {
        Fire: {
          final: state.stats.FireResist ?? 0,
          total: state.stats.FireResistTotal ?? state.stats.FireResist ?? 0,
          cap: 75,
        },
        Cold: {
          final: state.stats.ColdResist ?? 0,
          total: state.stats.ColdResistTotal ?? state.stats.ColdResist ?? 0,
          cap: 75,
        },
        Lightning: {
          final: state.stats.LightningResist ?? 0,
          total: state.stats.LightningResistTotal ?? state.stats.LightningResist ?? 0,
          cap: 75,
        },
        Chaos: {
          final: state.stats.ChaosResist ?? 0,
          total: state.stats.ChaosResistTotal ?? state.stats.ChaosResist ?? 0,
          cap: 75,
        },
      },
      spirit: {
        total: state.stats.Spirit ?? 160,
        unreserved: state.stats.SpiritUnreserved ?? 40,
        overloaded: false,
      },
      charmBloat: { conditionUsingCharm: false, hasForUtopia: false, charms: [] },
      bondedRunes: {
        ascendClassName: state.ascendClassName,
        isShaman: false,
        canUseBonded: false,
        affectedItemCount: 0,
        affectedItems: [],
      },
      weaponSetSwapAudit: {
        checked: true,
        activeWeaponSet: 1,
        ws1Populated: true,
        ws2Populated: false,
        ws1: { dps: 123729 },
        ws2: { dps: 0 },
      },
    };
  }
  if (method === "red_text_probe") {
    return {
      game: "poe2",
      activeWeaponSet: 1,
      items: [],
      passives: [],
      customMods: [],
      unsimulatedSkills: [
        {
          tag: "[PoB2未模拟]",
          issue: "#2123",
          skillName: "Tempest Bell",
          groupIndex: 1,
          isMainGroup: true,
          label: "Tempest Bell",
          reason: "Bell strike cadence is not simulated.",
        },
      ],
      foxIdolUnsimulated: [],
    };
  }
  if (method === "eval_honest_dehydration") {
    return {
      game: "poe2",
      preservedQuestRewards: true,
      preservedResistancePenalty: true,
      strippedCharmAndUtopiaBloat: true,
      scenarios: {
        Raw: { dps: 185000, dpsKey: "CombinedDPS", totalEhp: 15000 },
        PinnacleSustained: { dps: 120000, dpsKey: "CombinedDPS", totalEhp: 10500 },
        Burst: { dps: 165000, dpsKey: "CombinedDPS", totalEhp: 10500 },
        WorstHit: { dps: 120000, dpsKey: "CombinedDPS", totalEhp: 9200 },
      },
      dpsInflationRatio: 1.54,
      ehpInflationRatio: 1.43,
    };
  }
  return null;
}

function handleEvalRpc(
  ctx: MockRuntimeContext,
  method: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const { state } = ctx;
  if (method === "eval_isolated_node") {
    const nid = Number(params.id ?? 0);
    return {
      nodeId: nid,
      name: `Notable_${nid}`,
      op: "add",
      isReachable: true,
      pathDist: 2,
      delta: {
        primaryDps: 5000 + (nid % 7) * 500,
        primaryDpsPct: 4.0 + (nid % 5) * 0.5,
        totalEhp: 400,
        totalEhpPct: 3.7,
        life: 60,
      },
    };
  }
  if (method === "toggle_isolated_node") {
    const nid = Number(params.id ?? 0);
    state.stats.CombinedDPS = (state.stats.CombinedDPS ?? 123729.47) + 5000;
    return { ok: true, nodeId: nid, op: "add", allocated: true };
  }
  if (method === "rank_uniques_slot") {
    return {
      game: "poe2",
      slot: params.slot,
      stat: params.stat ?? "CombinedDPS",
      baseStat: state.stats.CombinedDPS ?? 123729.47,
      baseDps: state.stats.CombinedDPS ?? 123729.47,
      baseEhp: state.stats.TotalEHP ?? 10702.3,
      scannedCount: 42,
      results: [
        {
          name: "Ingenuity",
          baseName: "Utility Belt",
          slot: params.slot,
          deltaDps: 24500,
          deltaDpsPct: 19.8,
          sanctifiedRollRange: { minScalar: 0.78, maxScalar: 1.22, maxDpsUpsidePct: 5.4 },
        },
      ],
      elapsedMs: 18,
    };
  }
  if (method === "eval_compare_slots") {
    const entries = Array.isArray(params.entries) ? params.entries : [];
    const baseDps = state.stats.CombinedDPS ?? 123729.47;
    const baseEhp = state.stats.TotalEHP ?? 10702.3;
    return {
      game: "poe2",
      normalizedConfig: params.normalizeConfig === true,
      activeWeaponSet: 1,
      primaryDpsKey: "CombinedDPS",
      baseDps,
      baseEhp,
      results: entries.map((entry) => {
        const rec = isRecord(entry) ? entry : {};
        const slot = String(rec.slot ?? "");
        const reps = Array.isArray(rec.replacements) ? rec.replacements : [];
        const allText = reps
          .filter(isRecord)
          .map((r) => String(r.itemText ?? ""))
          .join("\n");
        const isPair = rec.atomicWeaponPair === true || reps.length > 1;
        const grantsSkill = allText.includes("Grants Skill:");
        const dpsGainPct = allText.includes("200% increased Physical Damage")
          ? 24.5
          : allText.includes("120% increased Spell Damage")
            ? 31.2
            : 6.4;
        const ehpGainPct = allText.includes("+160 to maximum Life") ? 14.2 : 2.1;
        const unmet: Array<{ stat: string; required: number; current: number }> = [];
        const lvMatch = /LevelReq:\s*(\d+)/i.exec(allText);
        if (lvMatch?.[1] !== undefined) {
          const reqLv = Number.parseInt(lvMatch[1], 10);
          if (reqLv > state.level) {
            unmet.push({ stat: "Level", required: reqLv, current: state.level });
          }
        }
        const intMatch = /(\d+)\s+Int\b/i.exec(allText);
        if (intMatch?.[1] !== undefined) {
          const reqInt = Number.parseInt(intMatch[1], 10);
          const curInt = state.stats.Int ?? 120;
          if (reqInt > curInt) {
            unmet.push({ stat: "Int", required: reqInt, current: curInt });
          }
        }
        return {
          slot,
          valid: true,
          evalMode: isPair || grantsSkill ? "lua_cow" : "calc_func",
          atomicWeaponPair: isPair,
          dps: baseDps * (1 + dpsGainPct / 100),
          deltaDps: (baseDps * dpsGainPct) / 100,
          deltaDpsPct: dpsGainPct,
          totalEhp: baseEhp * (1 + ehpGainPct / 100),
          deltaEhp: (baseEhp * ehpGainPct) / 100,
          deltaEhpPct: ehpGainPct,
          lifeDelta: 85,
          spiritDelta: 0,
          equipable: unmet.length === 0,
          unmetRequirements: unmet,
          ...(grantsSkill
            ? {
                carriedGrantedSkills: [
                  {
                    slot,
                    skillName: "Firebolt",
                    supportCount: 2,
                    supports: ["Controlled Destruction", "Considered Casting"],
                  },
                ],
              }
            : {}),
        };
      }),
    };
  }
  if (method === "trade_eval_items") {
    if (!state.tradeEvalBatchSupported) throw new Error("trade_eval_items unsupported in mock");
    const items = Array.isArray(params.items) ? params.items : [];
    return {
      slotName: params.slotName,
      stat: "CombinedDPS",
      results: items.map((entry) => {
        const rec = isRecord(entry) ? entry : {};
        const txt = String(rec.itemText ?? "");
        const missingPhys = !txt.includes("150% increased Physical Damage");
        const missingLife = !txt.includes("+90 to Maximum Life");
        const missingCrit = !txt.includes("+25% to Critical Hit Chance");
        return {
          id: rec.id,
          valid: true,
          dpsPct: missingPhys ? -28.5 : missingCrit ? -9.2 : -1.0,
          ehpPct: missingLife ? -8.4 : -0.2,
        };
      }),
    };
  }
  if (method === "item_tooltip") {
    if (!state.tooltipSupported) throw new Error("item_tooltip unsupported in mock");
    const raw = String(params.raw ?? "");
    const bonus = raw.includes("Iron Rune")
      ? "+4,250.5 Combined DPS (+3.4%)"
      : raw.includes("Allocates")
        ? "+3,800.0 Combined DPS (+3.1%)"
        : raw.includes("Implicits: 1")
          ? "-1,200.0 Combined DPS (-1.0%)"
          : "+950.0 Combined DPS (+0.8%)";
    return {
      lines: [
        { raw: "Equipping this item will give you:" },
        { raw: bonus },
        { raw: "+150.0 Effective Hit Pool (+1.4%)" },
      ],
    };
  }
  if (method === "compute_grad_build") {
    return {
      game: "poe2",
      weights: {
        flat_phys: { relDpsPerUnit: 0.0085, relEhpPerUnit: 0 },
        flat_life: { relDpsPerUnit: 0, relEhpPerUnit: 0.0052 },
        inc_speed: { relDpsPerUnit: 0.006, relEhpPerUnit: 0 },
        inc_damage: { relDpsPerUnit: 0.004, relEhpPerUnit: 0 },
      },
    };
  }
  return { ok: true };
}

export function createStatefulMockBridge(initial?: Partial<MockBuildState>): {
  readonly transport: BridgeTransport;
  readonly getState: () => MockBuildState;
  readonly calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }>;
} {
  const ctx: MockRuntimeContext = {
    state: createDefaultMockState(initial),
    snapshots: new Map<string, MockBuildState>(),
    codeStore: new Map<string, MockBuildState>(),
    snapSeq: 0,
    itemIdSeq: 100,
  };
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];

  const transport: BridgeTransport = {
    async start(): Promise<Result<void>> {
      return ok(undefined);
    },
    async request(req: BridgeRequest): Promise<Result<BridgeResponse>> {
      const params = { ...(req.params ?? {}) };
      calls.push({ method: req.method, params });
      const result =
        handleInspectRpc(ctx, req.method, params) ??
        handleCowAndMutationRpc(ctx, req.method, params) ??
        handleAuditRpc(ctx, req.method) ??
        handleEvalRpc(ctx, req.method, params);
      return ok({ id: req.id, result, durationMs: 1 });
    },
    async health(): Promise<Result<BridgeHealth>> {
      return ok({ ready: true, backend: "luajit-mock", engineVersion: "0.23.1" });
    },
    async close(): Promise<void> {},
  };

  return { transport, getState: () => ctx.state, calls };
}
