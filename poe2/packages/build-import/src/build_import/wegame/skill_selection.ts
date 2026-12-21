// SPDX-License-Identifier: GPL-3.0-only
import type { RenderedGem, RenderedSkillGroup } from "./skill_binding.js";
import type { GemCandidate } from "./translate.js";

/**
 * Curated PoE2 persistent Spirit buffs, auras, curses, marks, travel/guard utilities, and
 * trigger-only ascendancy skills that should yield to a genuine damaging active skill when
 * picking the default `<Build mainSocketGroup>` on WeGame import.
 *
 * This is strictly a soft priority tier (never a hard exclusion): if a build only contains
 * skills in this set, selection gracefully falls back to the highest-linked enabled group.
 */
const SECONDARY_UTILITY_SKILLS: ReadonlySet<string> = new Set([
  "alchemist's boon",
  "archmage",
  "attrition",
  "berserk",
  "blasphemy",
  "blink",
  "cannibalism",
  "charge infusion",
  "clarity",
  "combat frenzy",
  "conductivity",
  "convalescence",
  "dash",
  "despair",
  "dodge roll",
  "elemental weakness",
  "enfeeble",
  "flame dash",
  "flammability",
  "frostblink",
  "ghost dance",
  "grim feast",
  "herbalism",
  "hypothermia",
  "into the shadows",
  "leap slam",
  "lingering illusion",
  "magma barrier",
  "mana drain",
  "meditate",
  "mysticism",
  "overwhelming presence",
  "precision",
  "raise shield",
  "sand of the dunes",
  "scavenged plating",
  "shield charge",
  "siphon elements",
  "summon squire",
  "temporal chains",
  "temporal rift",
  "time of need",
  "time snap",
  "trinity",
  "virtuous barrier",
  "vitality",
  "void illusion",
  "vulnerability",
  "wind dancer",
  "withering presence",
]);

const SECONDARY_UTILITY_RE =
  /^(?:herald|purity|banner|covenant)\s+of\s+|(?:\bmark|\bbanner|\bstandard|\bpresence|\bremnants)$/i;

function gemCanonicalKey(cand: GemCandidate): string {
  const sid = cand.skillId.trim().toLowerCase();
  return sid.length > 0 ? sid : cand.name.trim().toLowerCase();
}

function partitionGroupGems(group: RenderedSkillGroup): {
  readonly actives: readonly RenderedGem[];
  readonly supports: readonly RenderedGem[];
} {
  const actives: RenderedGem[] = [];
  const supports: RenderedGem[] = [];
  for (const gem of group.gems) {
    if (gem.cand.isSupport) {
      supports.push(gem);
    } else {
      actives.push(gem);
    }
  }
  return { actives, supports };
}

function isSecondaryUtilitySkill(cand: GemCandidate): boolean {
  const nameLow = cand.name.trim().toLowerCase();
  if (nameLow.length === 0) {
    return false;
  }
  return SECONDARY_UTILITY_SKILLS.has(nameLow) || SECONDARY_UTILITY_RE.test(nameLow);
}

function buildCompanionSupportMap(
  groups: readonly RenderedSkillGroup[],
): ReadonlyMap<string, readonly string[]> {
  const map = new Map<string, string[]>();
  for (const g of groups) {
    if (g.enabled === false || g.source !== undefined || g.slot === undefined) {
      continue;
    }
    const { actives, supports } = partitionGroupGems(g);
    if (actives.length > 0 || supports.length === 0) {
      continue;
    }
    const label = (g.label ?? "").trim();
    const key = `${g.slot.trim().toLowerCase()}::${label.toLowerCase()}`;
    const existing = map.get(key) ?? [];
    for (const sup of supports) {
      existing.push(gemCanonicalKey(sup.cand));
    }
    map.set(key, existing);
  }
  return map;
}

function companionSupportKeysFor(
  group: RenderedSkillGroup,
  primaryActive: RenderedGem,
  companionMap: ReadonlyMap<string, readonly string[]>,
): readonly string[] {
  if (group.slot === undefined || !(group.source ?? "").startsWith("Item:")) {
    return [];
  }
  const expectedLabel = `${primaryActive.cand.name} (Supports)`.toLowerCase();
  const key = `${group.slot.trim().toLowerCase()}::${expectedLabel}`;
  return companionMap.get(key) ?? [];
}

function isSupportSubset(sub: readonly string[], sup: readonly string[]): boolean {
  if (sub.length === 0) {
    return true;
  }
  if (sub.length > sup.length) {
    return false;
  }
  const counts = new Map<string, number>();
  for (const id of sup) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  for (const id of sub) {
    const rem = counts.get(id) ?? 0;
    if (rem <= 0) {
      return false;
    }
    counts.set(id, rem - 1);
  }
  return true;
}

function isTreeSupportsCompanionGroup(group: RenderedSkillGroup): boolean {
  return (group.label ?? "").endsWith(" (Tree Supports)");
}

/**
 * Deterministically deduplicate redundant WeGame skill groups without dropping:
 * - distinct equipment slots granting the same skill (e.g. Weapon 1 vs Weapon 1 Swap),
 * - distinct support link setups for the same active skill,
 * - disabled `Tree:<nodeId>` dedup anchors or companion `(Supports)` groups.
 */
export function dedupeWeGameSkillGroups(
  groups: readonly RenderedSkillGroup[],
): RenderedSkillGroup[] {
  const companionMap = buildCompanionSupportMap(groups);

  // Index authoritative sourced (Item: / Tree:) or (Tree Supports) enabled active groups by skill key.
  const authoritativeSupportsBySkill = new Map<string, Array<readonly string[]>>();
  for (const g of groups) {
    if (g.enabled === false) {
      continue;
    }
    const { actives, supports } = partitionGroupGems(g);
    if (actives.length !== 1 || actives[0] === undefined) {
      continue;
    }
    const isAuthoritative =
      (g.source !== undefined && g.source.trim().length > 0) || isTreeSupportsCompanionGroup(g);
    if (!isAuthoritative) {
      continue;
    }
    const actKey = gemCanonicalKey(actives[0].cand);
    const effSupports = [
      ...supports.map((s) => gemCanonicalKey(s.cand)),
      ...companionSupportKeysFor(g, actives[0], companionMap),
    ].sort();
    const list = authoritativeSupportsBySkill.get(actKey) ?? [];
    list.push(effSupports);
    authoritativeSupportsBySkill.set(actKey, list);
  }

  const out: RenderedSkillGroup[] = [];
  const seenExactSig = new Map<string, number>();

  for (const g of groups) {
    if (g.enabled === false) {
      out.push(g);
      continue;
    }
    const { actives, supports } = partitionGroupGems(g);
    if (actives.length === 0) {
      out.push(g);
      continue;
    }

    const activeKeys = actives.map((a) => gemCanonicalKey(a.cand)).sort();
    const supportKeys = supports.map((s) => gemCanonicalKey(s.cand)).sort();
    const isSourced = g.source !== undefined && g.source.trim().length > 0;
    const hasSlot = g.slot !== undefined && g.slot.trim().length > 0;

    // Pass 1: drop bare/unsourced duplicate of an authoritative Item:/Tree: granted skill
    // whenever every support in the unsourced copy is already covered by the authoritative group.
    if (
      !isSourced &&
      !hasSlot &&
      !isTreeSupportsCompanionGroup(g) &&
      activeKeys.length === 1 &&
      activeKeys[0] !== undefined
    ) {
      const authLists = authoritativeSupportsBySkill.get(activeKeys[0]);
      if (authLists?.some((authSup) => isSupportSubset(supportKeys, authSup))) {
        continue;
      }
    }

    // Pass 2: drop exact duplicate enabled groups (same slot, source, label, active skills, and supports).
    const sig = [
      (g.slot ?? "").trim().toLowerCase(),
      (g.source ?? "").trim().toLowerCase(),
      (g.label ?? "").trim().toLowerCase(),
      activeKeys.join(","),
      supportKeys.join(","),
    ].join("||");
    const prevIdx = seenExactSig.get(sig);
    if (prevIdx !== undefined) {
      const prev = out[prevIdx];
      const prevTopLvl = prev?.gems[0]?.level ?? 0;
      const curTopLvl = g.gems[0]?.level ?? 0;
      if (prev !== undefined && curTopLvl > prevTopLvl) {
        out[prevIdx] = g;
      }
      continue;
    }

    seenExactSig.set(sig, out.length);
    out.push(g);
  }

  return out;
}

/**
 * Pick the default 1-based `<Build mainSocketGroup>` for a WeGame import.
 * Ranks enabled active-skill groups deterministically by:
 * 1. Primary attack/spell over aura/herald/curse/mark/travel/utility skills,
 * 2. Effective linked support count (including companion `(Supports)` groups for Item: skills),
 * 3. Regular socketed gems over item/tree-granted skills on equal support counts,
 * 4. Original input order (deterministic tie-breaker).
 */
export function selectDefaultMainSocketGroup(groups: readonly RenderedSkillGroup[]): number {
  const companionMap = buildCompanionSupportMap(groups);

  let bestIdx = -1;
  let bestPrimary = -1;
  let bestSupports = -1;
  let bestRegular = -1;
  let bestLevel = -1;

  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (g === undefined || g.enabled === false) {
      continue;
    }
    const { actives, supports } = partitionGroupGems(g);
    const primaryActive = actives[0];
    if (primaryActive === undefined) {
      continue;
    }

    const isPrimary = isSecondaryUtilitySkill(primaryActive.cand) ? 0 : 1;
    const effSupports =
      supports.length + companionSupportKeysFor(g, primaryActive, companionMap).length;
    const isRegular = g.source === undefined && !primaryActive.cand.isItemGranted ? 1 : 0;
    const activeLevel = primaryActive.level;

    const better =
      bestIdx < 0 ||
      isPrimary > bestPrimary ||
      (isPrimary === bestPrimary && effSupports > bestSupports) ||
      (isPrimary === bestPrimary && effSupports === bestSupports && isRegular > bestRegular) ||
      (isPrimary === bestPrimary &&
        effSupports === bestSupports &&
        isRegular === bestRegular &&
        activeLevel > bestLevel);

    if (better) {
      bestIdx = i;
      bestPrimary = isPrimary;
      bestSupports = effSupports;
      bestRegular = isRegular;
      bestLevel = activeLevel;
    }
  }

  if (bestIdx >= 0) {
    return bestIdx + 1;
  }
  const firstEnabledIdx = groups.findIndex((g) => g.enabled !== false);
  return firstEnabledIdx >= 0 ? firstEnabledIdx + 1 : 1;
}
