// SPDX-License-Identifier: GPL-3.0-only
import { auditCampaignQuestRewards } from "@pob4agents/analyzer";
import { isRecord, readNonBlankString } from "@pob4agents/core";
import { CAMPAIGN_SPIRIT_QUESTS, isUnknownArray } from "@pob4agents/solvers";

const ATTACK_SKILL_NAME_RE =
  /\b(?:slam|strike|shot|arrow|boneshatter|sunder|stampede|hammer|earthquake|earthshatter|volcanic fissure|fissure|molten blast|whirling|flurry|shards|cleave|attack|armour breaker|armor breaker|shield wall|resonating shield|shockwave totem|ancestral warrior|totem|ballista|grenade|spear|lance|twister|shred|pounce|maul|rampage|fury of the mountain|rapid assault|tempest bell|falling thunder|flicker|rake|blood hunt|fangs|mace|bow|crossbow)\b/i;

const SPELL_SKILL_NAME_RE =
  /\b(?:spark|arc|fireball|comet|frostbolt|ice nova|essence drain|contagion|detonate|hexblast|conduit|eye of winter|ball lightning|flame wall|ember|incinerate|cold snap|spell|lightning warp|frost wall|firestorm|mana tempest|orb of storms|solar orb|bonestorm|bone cage|unearth|profane ritual|dark effigy|despair|enfeeble|temporal chains|conductivity|flammability|hypothermia|vulnerability)\b/i;

export function extractCampaignSpiritFlags(
  configPayload: Readonly<Record<string, unknown>>,
  isWeGameImport: boolean,
  charLevel: number | undefined,
  engineDir?: string | undefined,
): Readonly<Record<string, boolean>> {
  const rawValues = new Map<string, unknown>();
  if (isUnknownArray(configPayload.sections)) {
    for (const sec of configPayload.sections) {
      if (!isRecord(sec) || !isUnknownArray(sec.items)) continue;
      for (const item of sec.items) {
        if (!isRecord(item)) continue;
        const varName = readNonBlankString(item, "var");
        if (varName !== undefined && Object.hasOwn(item, "value")) {
          rawValues.set(varName, item.value);
        }
      }
    }
  }
  for (const bagKey of ["vars", "inputs"] as const) {
    const bag = configPayload[bagKey];
    if (isRecord(bag)) {
      for (const [k, v] of Object.entries(bag)) {
        rawValues.set(k, v);
      }
    }
  }

  const hasExplicitQuestState = CAMPAIGN_SPIRIT_QUESTS.some(([varName]) => rawValues.has(varName));
  if (!hasExplicitQuestState && !(isWeGameImport && charLevel !== undefined && charLevel >= 65)) {
    return {};
  }

  // Delegate customMods attribution to auditCampaignQuestRewards so users who already added
  // `+100 to Spirit` in customMods are not falsely flagged as missing campaign Spirit quests.
  const spiritQuestMeta = CAMPAIGN_SPIRIT_QUESTS.map(([key, label, gain]) => ({
    key,
    configKey: key,
    act: label.split(":")[0]?.trim() ?? "Campaign",
    area: label,
    stat: `+${gain} to Spirit`,
    useConfig: true,
    isPermanent: true,
  }));
  const audited = auditCampaignQuestRewards(configPayload, {
    engineDir,
    questMetadata: spiritQuestMeta,
  });
  const missedSet = new Set(audited.missedRewards.map((r) => r.key));
  const flags: Record<string, boolean> = {};
  for (const [varName] of CAMPAIGN_SPIRIT_QUESTS) {
    if (missedSet.has(varName) && (rawValues.get(varName) === false || isWeGameImport)) {
      flags[varName] = false;
    } else if (rawValues.get(varName) === true) {
      flags[varName] = true;
    }
  }
  return flags;
}

export function buildSpiritAuditWarnings(params: {
  readonly baseWarnings: readonly string[];
  readonly breakdownProbeOk: boolean;
  readonly emptyWithReserved: boolean;
  readonly breakdownDegraded: boolean;
  readonly isDeficit: boolean;
  readonly hasDeficitOptions: boolean;
  readonly spiritTotal: number;
  readonly spiritReserved: number;
  readonly spiritUnreserved: number;
  readonly expectedDemanded: number;
  readonly reservationsSum: number;
  readonly unaccountedSpirit: number;
}): string[] {
  const warnings = [...params.baseWarnings];
  if (!params.breakdownProbeOk) {
    warnings.push(
      "[spirit-breakdown-degraded] Engine get_spirit_breakdown probe failed or returned an invalid payload; active Spirit reservations could not be verified.",
    );
  } else if (params.emptyWithReserved) {
    warnings.push(
      `[spirit-breakdown-degraded] Engine reported reserved Spirit (${params.spiritReserved}/${params.spiritTotal}) but get_spirit_breakdown returned 0 active reservations (sum=${params.reservationsSum}); inspect enabled auras manually.`,
    );
  } else if (params.unaccountedSpirit !== 0) {
    const deltaStr =
      params.unaccountedSpirit > 0
        ? `+${params.unaccountedSpirit}`
        : String(params.unaccountedSpirit);
    warnings.push(
      `[spirit-breakdown-gap] Engine reports ${params.expectedDemanded} Spirit reserved (${params.spiritTotal} total, ${params.spiritUnreserved} unreserved), while listed active skills + Spirit supports sum to ${params.reservationsSum} Spirit (unaccounted delta: ${deltaStr} Spirit; inspect extra item/tree Spirit reservations or reservation-multiplier supports).`,
    );
  }
  if (params.isDeficit && !params.hasDeficitOptions && !params.breakdownDegraded) {
    warnings.push(
      `[spirit-deficit-no-removable] Spirit is in deficit (${params.spiritUnreserved} unreserved) with no removable reservation entries detected; not recommending additional Spirit reservations.`,
    );
  }
  return warnings;
}

export function detectMainSkillDamageStyle(
  groups: readonly Readonly<Record<string, unknown>>[],
  mainIdx: number,
  activeSkillDetails?: readonly Readonly<{ readonly groupIndex: number; readonly name: string }>[],
): { readonly mainSkillIsAttack: boolean; readonly mainSkillIsSpell: boolean } {
  let mainSkillIsAttack = false;
  let mainSkillIsSpell = false;
  const candidateNames: string[] = [];
  const mainGroup = groups[mainIdx - 1];
  if (mainGroup !== undefined && mainGroup.enabled !== false) {
    const grpLabel =
      readNonBlankString(mainGroup, "label") ?? readNonBlankString(mainGroup, "displayLabel");
    if (grpLabel !== undefined) {
      candidateNames.push(grpLabel);
    }
    if (isUnknownArray(mainGroup.gems)) {
      for (const g of mainGroup.gems) {
        if (!isRecord(g) || g.enabled === false || g.support === true || g.isSupport === true) {
          continue;
        }
        const gName = readNonBlankString(g, "name") ?? readNonBlankString(g, "nameSpec") ?? "";
        if (gName.length > 0) {
          candidateNames.push(gName);
        }
      }
    }
  }
  if (activeSkillDetails !== undefined) {
    for (const det of activeSkillDetails) {
      if (det.groupIndex === mainIdx && det.name.trim().length > 0) {
        candidateNames.push(det.name.trim());
      }
    }
  }
  for (const name of candidateNames) {
    if (ATTACK_SKILL_NAME_RE.test(name)) {
      mainSkillIsAttack = true;
    }
    if (SPELL_SKILL_NAME_RE.test(name)) {
      mainSkillIsSpell = true;
    }
  }
  return { mainSkillIsAttack, mainSkillIsSpell };
}
