// SPDX-License-Identifier: GPL-3.0-only
import { isUnknownArray } from "../types.js";

export const TREE_1_0_SKILLS_PER_ORBIT = [1, 12, 24, 24, 72, 72, 72, 24, 72, 144] as const;
export const TREE_1_0_ORBIT_RADII = [0, 82, 164, 334, 488, 657, 839, 250, 1076, 1320] as const;

/**
 * PoE2 1.0 jewel radii (-30% across all radius tiers vs 0.1..0.5).
 * Matches Modules/Data.lua `data.jewelRadii` shape (`inner`, `outer`, `col`, `label`).
 */
export const TREE_1_0_JEWEL_RADIUS = [
  { inner: 0, outer: 700, col: "^xBB6600", label: "Small" },
  { inner: 0, outer: 805, col: "^x66FFCC", label: "Medium" },
  { inner: 0, outer: 910, col: "^x2222CC", label: "Large" },
  { inner: 0, outer: 1050, col: "^xC100FF", label: "Very Large" },
  { inner: 455, outer: 665, col: "^xD35400", label: "Variable" },
  { inner: 560, outer: 770, col: "^x66FFCC", label: "Variable" },
  { inner: 665, outer: 875, col: "^x2222CC", label: "Variable" },
  { inner: 770, outer: 980, col: "^xC100FF", label: "Variable" },
  { inner: 875, outer: 1085, col: "^x0B9300", label: "Variable" },
  { inner: 980, outer: 1190, col: "^xFFCC00", label: "Variable" },
  { inner: 1155, outer: 1365, col: "^xFF6600", label: "Variable" },
  { inner: 1260, outer: 1470, col: "^x0099FF", label: "Variable" },
] as const;

export interface Tree10Ascendancy {
  readonly id: string;
  readonly internalId: string;
  readonly name: string;
}

export interface Tree10Class {
  readonly integerId: number;
  readonly name: string;
  readonly base_str: number;
  readonly base_dex: number;
  readonly base_int: number;
  readonly ascendancies: readonly Tree10Ascendancy[];
}

export interface Tree10Group {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly orbits: readonly number[];
  readonly nodes: readonly number[];
  readonly isProxy?: boolean;
}

export interface Tree10Connection {
  readonly id: number;
  readonly orbit: number;
}

export interface Tree10NodeOption {
  readonly id?: number;
  readonly effectId?: number;
  readonly name?: string;
  readonly ascendancyName?: string;
  readonly stats?: readonly string[];
}

export interface Tree10UnlockConstraint {
  readonly ascendancy?: string;
  readonly nodes: readonly number[];
}

export interface Tree10VariantRequirement {
  readonly nodeId: number;
  readonly effectId?: number;
}

export interface Tree10VariantEffect {
  readonly stats: readonly string[];
}

export interface Tree10Node {
  readonly skill: number;
  readonly name: string;
  readonly stringId?: string;
  readonly stats: readonly string[];
  readonly group?: number;
  readonly orbit?: number;
  readonly orbitIndex?: number;
  readonly connections: readonly Tree10Connection[];
  readonly classesStart?: readonly string[];
  readonly ascendancyName?: string;
  readonly isAscendancyStart?: boolean;
  readonly isNotable?: boolean;
  readonly isKeystone?: boolean;
  readonly isJewelSocket?: boolean;
  readonly containJewelSocket?: boolean;
  readonly noRadius?: boolean;
  readonly sinister?: boolean;
  readonly isMastery?: boolean;
  readonly isOnlyImage?: boolean;
  readonly isBlighted?: boolean;
  readonly isProxy?: boolean;
  readonly isAttribute?: boolean;
  readonly isFreeAllocate?: boolean;
  readonly isQuestFlagNode?: boolean;
  readonly isQuestReward?: boolean;
  readonly isOnlyWeaponSet?: boolean;
  readonly isHideConnection?: boolean;
  readonly applyToArmour?: boolean;
  readonly aliasPassiveSocket?: string;
  readonly isSwitchable?: boolean;
  readonly isMultipleChoice?: boolean;
  readonly isMultipleChoiceOption?: boolean;
  readonly isMultipleChoiceVariant?: boolean;
  readonly isSkillOverride?: boolean;
  readonly grantedStrength?: number;
  readonly grantedDexterity?: number;
  readonly grantedIntelligence?: number;
  readonly grantedPassivePoints?: number;
  readonly unlockConstraint?: Tree10UnlockConstraint;
  readonly variantRequirement?: Tree10VariantRequirement;
  readonly variantEffects?: readonly Tree10VariantEffect[];
  readonly attributeOptions?: readonly Tree10NodeOption[];
  readonly switchOptions?: ReadonlyMap<string, Tree10NodeOption>;
}

export interface Tree10SkillOverride {
  readonly skill: number;
  readonly name: string;
  readonly ascendancyName?: string;
  readonly isNotable?: boolean;
  readonly stats: readonly string[];
  readonly grantedSkillName?: string;
}

export interface Tree10ConversionSummary {
  readonly totalNodes: number;
  readonly treeNodes: number;
  readonly overrideNodes: number;
  readonly notables: number;
  readonly keystones: number;
  readonly jewelSockets: number;
  readonly jewelSlots: number;
  readonly groups: number;
  readonly classes: number;
  readonly playableClasses: number;
  readonly ascendancies: number;
  readonly unlockConstraintNodes: number;
  readonly skippedPlaceholderNodes: number;
}

export interface ConvertedTree10 {
  readonly tree: string;
  readonly min_x: number;
  readonly max_x: number;
  readonly min_y: number;
  readonly max_y: number;
  readonly classes: readonly Tree10Class[];
  readonly groups: readonly Tree10Group[];
  readonly nodes: readonly Tree10Node[];
  readonly skillOverrides: readonly Tree10SkillOverride[];
  readonly jewelSlots: readonly number[];
  readonly summary: Tree10ConversionSummary;
}

const BRACKET_PIPE_RE = /\[[^|\]]+\|([^\]]+)\]/g;
const BRACKET_PLAIN_RE = /\[([^\]]+)\]/g;
const TAG_CURLY_RE = /<[a-zA-Z0-9_]+>\{([^}]*)\}/g;

/** Strip PoE2 rich tooltip markup (`[Key|Display]`, `[Display]`, `<underline>{Name}`). */
export function cleanTreeText(raw: string): string {
  return raw
    .replace(BRACKET_PIPE_RE, "$1")
    .replace(BRACKET_PLAIN_RE, "$1")
    .replace(TAG_CURLY_RE, "$1");
}

export function readNum(obj: Record<string, unknown>, key: string): number | undefined {
  const val = Object.hasOwn(obj, key) ? obj[key] : undefined;
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

export function readInt(obj: Record<string, unknown>, key: string): number | undefined {
  const val = readNum(obj, key);
  return val !== undefined && Number.isInteger(val) ? val : undefined;
}

export function readStr(obj: Record<string, unknown>, key: string): string | undefined {
  const val = Object.hasOwn(obj, key) ? obj[key] : undefined;
  return typeof val === "string" ? val : undefined;
}

export function readBool(obj: Record<string, unknown>, key: string): boolean {
  const val = Object.hasOwn(obj, key) ? obj[key] : undefined;
  return val === true;
}

export function parseIntId(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

export function readCleanStats(raw: unknown): string[] {
  if (!isUnknownArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const cleaned = cleanTreeText(item);
      if (cleaned.length > 0) {
        out.push(cleaned);
      }
    }
  }
  return out;
}
