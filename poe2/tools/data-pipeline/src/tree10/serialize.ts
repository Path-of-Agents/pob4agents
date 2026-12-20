// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  type ConvertedTree10,
  TREE_1_0_JEWEL_RADIUS,
  TREE_1_0_ORBIT_RADII,
  TREE_1_0_SKILLS_PER_ORBIT,
  type Tree10Class,
  type Tree10Group,
  type Tree10Node,
  type Tree10NodeOption,
  type Tree10SkillOverride,
} from "./types.js";

const LUA_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LUA_KEYWORDS: ReadonlySet<string> = new Set([
  "and",
  "break",
  "do",
  "else",
  "elseif",
  "end",
  "false",
  "for",
  "function",
  "goto",
  "if",
  "in",
  "local",
  "nil",
  "not",
  "or",
  "repeat",
  "return",
  "then",
  "true",
  "until",
  "while",
]);

function quoteLuaString(value: string): string {
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t");
  return `"${escaped}"`;
}

function luaKey(key: string): string {
  if (LUA_IDENT_RE.test(key) && !LUA_KEYWORDS.has(key)) {
    return key;
  }
  return `[${quoteLuaString(key)}]`;
}

function formatNum(value: number): string {
  if (Number.isInteger(value)) {
    return String(value);
  }
  return Number(value.toPrecision(12)).toString();
}

function serializeStringArray(values: readonly string[]): string {
  return `{${values.map((v, i) => `[${i + 1}]=${quoteLuaString(v)}`).join(",")}}`;
}

function serializeNumArray(values: readonly number[]): string {
  return `{${values.map((v, i) => `[${i + 1}]=${formatNum(v)}`).join(",")}}`;
}

function buildMinimalHeadlessAssets(): string {
  const keys: string[] = [
    "",
    "Background2",
    "BGTree",
    "BGTreeActive",
    "KeystoneFrameAllocated",
    "KeystoneFrameCanAllocate",
    "KeystoneFrameUnallocated",
    "NotableFrameAllocated",
    "NotableFrameCanAllocate",
    "NotableFrameUnallocated",
    "PSSkillFrameActive",
    "PSSkillFrameHighlighted",
    "PSSkillFrame",
    "JewelFrameAllocated",
    "JewelFrameCanAllocate",
    "JewelFrameUnallocated",
    "CharacterLineConnectorNormal",
    "CharacterLineConnectorIntermediate",
    "CharacterLineConnectorActive",
    "CharacterAscendancyLineConnectorNormal",
    "CharacterAscendancyLineConnectorIntermediate",
    "CharacterAscendancyLineConnectorActive",
  ];
  for (const prefix of ["Character", "CharacterAscendancy"]) {
    for (let orbit = 1; orbit <= 9; orbit += 1) {
      for (const state of ["Normal", "Intermediate", "Active"]) {
        keys.push(`${prefix}Orbit${orbit}${state}`);
      }
    }
  }
  keys.sort();
  return `{${keys.map((k) => `${luaKey(k)}={[1]=""}`).join(",")}}`;
}

function serializeConstants(): string {
  const orbitAngles: string[] = [];
  for (let o = 0; o < TREE_1_0_SKILLS_PER_ORBIT.length; o += 1) {
    const count = TREE_1_0_SKILLS_PER_ORBIT[o] ?? 1;
    const angles: string[] = [];
    for (let i = 0; i <= count; i += 1) {
      const rad = (2 * Math.PI * i) / count;
      angles.push(`[${i + 1}]=${formatNum(rad)}`);
    }
    orbitAngles.push(`[${o + 1}]={${angles.join(",")}}`);
  }
  const radiiEntries = TREE_1_0_JEWEL_RADIUS.map(
    (r, idx) =>
      `[${idx + 1}]={inner=${r.inner},outer=${r.outer},col=${quoteLuaString(r.col)},label=${quoteLuaString(r.label)}}`,
  );
  return [
    "{",
    "PSSCentreInnerRadius=130,",
    "characterAttributes={Dexterity=1,Intelligence=2,Strength=0},",
    "classes={DexClass=2,DexIntClass=6,IntClass=3,StrClass=1,StrDexClass=4,StrDexIntClass=0,StrIntClass=5},",
    `jewelRadius={${radiiEntries.join(",")}},`,
    `orbitAnglesByOrbit={${orbitAngles.join(",")}},`,
    `orbitRadii=${serializeNumArray(TREE_1_0_ORBIT_RADII)},`,
    `skillsPerOrbit=${serializeNumArray(TREE_1_0_SKILLS_PER_ORBIT)}`,
    "}",
  ].join("");
}

function serializeClass(cls: Tree10Class): string {
  const ascs = cls.ascendancies.map(
    (a, i) =>
      `[${i + 1}]={id=${quoteLuaString(a.id)},internalId=${quoteLuaString(a.internalId)},name=${quoteLuaString(a.name)}}`,
  );
  return `{ascendancies={${ascs.join(",")}},["base_dex"]=${cls.base_dex},["base_int"]=${cls.base_int},["base_str"]=${cls.base_str},integerId=${cls.integerId},name=${quoteLuaString(cls.name)}}`;
}

function serializeGroup(grp: Tree10Group): string {
  const fields: string[] = [];
  if (grp.isProxy) {
    fields.push("isProxy=true");
  }
  fields.push(`nodes=${serializeNumArray(grp.nodes)}`);
  fields.push(`orbits=${serializeNumArray(grp.orbits)}`);
  fields.push(`x=${formatNum(grp.x)}`);
  fields.push(`y=${formatNum(grp.y)}`);
  return `[${grp.id}]={${fields.join(",")}}`;
}

function serializeOption(opt: Tree10NodeOption): string {
  const fields: string[] = [];
  if (opt.ascendancyName !== undefined) {
    fields.push(`ascendancyName=${quoteLuaString(opt.ascendancyName)}`);
  }
  if (opt.effectId !== undefined) {
    fields.push(`effectId=${opt.effectId}`);
  }
  if (opt.id !== undefined) {
    fields.push(`id=${opt.id}`);
  }
  if (opt.name !== undefined) {
    fields.push(`name=${quoteLuaString(opt.name)}`);
  }
  if (opt.stats !== undefined) {
    fields.push(`stats=${serializeStringArray(opt.stats)}`);
  }
  return `{${fields.join(",")}}`;
}

function serializeNode(node: Tree10Node): string {
  const fields: string[] = [];
  if (node.aliasPassiveSocket !== undefined) {
    fields.push(`aliasPassiveSocket=${quoteLuaString(node.aliasPassiveSocket)}`);
  }
  if (node.applyToArmour) fields.push("applyToArmour=true");
  if (node.ascendancyName !== undefined) {
    fields.push(`ascendancyName=${quoteLuaString(node.ascendancyName)}`);
  }
  if (node.classesStart !== undefined) {
    fields.push(`classesStart=${serializeStringArray(node.classesStart)}`);
  }
  if (node.connections.length > 0) {
    const conns = node.connections.map((c, i) => `[${i + 1}]={id=${c.id},orbit=${c.orbit}}`);
    fields.push(`connections={${conns.join(",")}}`);
  }
  if (node.containJewelSocket) fields.push("containJewelSocket=true");
  if (node.grantedDexterity) fields.push(`grantedDexterity=${node.grantedDexterity}`);
  if (node.grantedIntelligence) fields.push(`grantedIntelligence=${node.grantedIntelligence}`);
  if (node.grantedPassivePoints) fields.push(`grantedPassivePoints=${node.grantedPassivePoints}`);
  if (node.grantedStrength) fields.push(`grantedStrength=${node.grantedStrength}`);
  if (node.group !== undefined) fields.push(`group=${node.group}`);
  if (node.isAscendancyStart) fields.push("isAscendancyStart=true");
  if (node.isAttribute) fields.push("isAttribute=true");
  if (node.isBlighted) fields.push("isBlighted=true");
  if (node.isFreeAllocate) fields.push("isFreeAllocate=true");
  if (node.isHideConnection) fields.push("isHideConnection=true");
  if (node.isJewelSocket) fields.push("isJewelSocket=true");
  if (node.isKeystone) fields.push("isKeystone=true");
  if (node.isMastery) fields.push("isMastery=true");
  if (node.isMultipleChoice) fields.push("isMultipleChoice=true");
  if (node.isMultipleChoiceOption) fields.push("isMultipleChoiceOption=true");
  if (node.isMultipleChoiceVariant) fields.push("isMultipleChoiceVariant=true");
  if (node.isNotable) fields.push("isNotable=true");
  if (node.isOnlyImage) fields.push("isOnlyImage=true");
  if (node.isOnlyWeaponSet) fields.push("isOnlyWeaponSet=true");
  if (node.isProxy) fields.push("isProxy=true");
  if (node.isQuestReward) fields.push("isQuestReward=true");
  if (node.isSkillOverride) fields.push("isSkillOverride=true");
  if (node.isSwitchable) fields.push("isSwitchable=true");
  if (node.isOnlyImage) {
    fields.push('activeEffectImage=""');
  } else {
    fields.push('icon=""');
  }
  fields.push(`name=${quoteLuaString(node.name)}`);
  if (node.noRadius) fields.push("noRadius=true");
  if (node.attributeOptions !== undefined) {
    const opts = node.attributeOptions.map((o, i) => `[${i + 1}]=${serializeOption(o)}`);
    fields.push(`options={${opts.join(",")}}`);
  } else if (node.switchOptions !== undefined) {
    const opts = [...node.switchOptions.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, o]) => `${luaKey(k)}=${serializeOption(o)}`);
    fields.push(`options={${opts.join(",")}}`);
  }
  if (node.orbit !== undefined) fields.push(`orbit=${node.orbit}`);
  if (node.orbitIndex !== undefined) fields.push(`orbitIndex=${node.orbitIndex}`);
  if (node.sinister) fields.push("sinister=true");
  fields.push(`skill=${node.skill}`);
  if (node.stats.length > 0) {
    fields.push(`stats=${serializeStringArray(node.stats)}`);
  }
  if (node.stringId !== undefined && node.stringId.length > 0) {
    fields.push(`stringId=${quoteLuaString(node.stringId)}`);
  }
  if (node.unlockConstraint !== undefined) {
    const ucFields: string[] = [];
    if (node.unlockConstraint.ascendancy !== undefined) {
      ucFields.push(`ascendancy=${quoteLuaString(node.unlockConstraint.ascendancy)}`);
    }
    ucFields.push(`nodes=${serializeNumArray(node.unlockConstraint.nodes)}`);
    fields.push(`unlockConstraint={${ucFields.join(",")}}`);
  }
  if (node.variantEffects !== undefined) {
    const vEntries = node.variantEffects.map(
      (v, i) => `[${i + 1}]={stats=${serializeStringArray(v.stats)}}`,
    );
    fields.push(`variantEffects={${vEntries.join(",")}}`);
  }
  if (node.variantRequirement !== undefined) {
    const vrFields: string[] = [];
    if (node.variantRequirement.effectId !== undefined) {
      vrFields.push(`effectId=${node.variantRequirement.effectId}`);
    }
    vrFields.push(`nodeId=${node.variantRequirement.nodeId}`);
    fields.push(`variantRequirement={${vrFields.join(",")}}`);
  }
  return `[${node.skill}]={${fields.join(",")}}`;
}

function serializeSkillOverride(ovr: Tree10SkillOverride): string {
  const fields: string[] = [];
  if (ovr.ascendancyName !== undefined) {
    fields.push(`ascendancyName=${quoteLuaString(ovr.ascendancyName)}`);
  }
  if (ovr.grantedSkillName !== undefined) {
    fields.push(`grantedSkill=${quoteLuaString(ovr.grantedSkillName)}`);
  }
  if (ovr.isNotable) {
    fields.push("isNotable=true");
  }
  fields.push(`name=${quoteLuaString(ovr.name)}`);
  fields.push(`skill=${ovr.skill}`);
  if (ovr.stats.length > 0) {
    fields.push(`stats=${serializeStringArray(ovr.stats)}`);
  }
  return `[${ovr.skill}]={${fields.join(",")}}`;
}

export function serializeTree10Lua(converted: ConvertedTree10): string {
  const lines: string[] = [
    "return {",
    `assets=${buildMinimalHeadlessAssets()},`,
    "classes={",
    ...converted.classes.map((cls, i) => `[${i + 1}]=${serializeClass(cls)},`),
    "},",
    'connectionArt={ascendancy="CharacterAscendancy",default="Character"},',
    `constants=${serializeConstants()},`,
    "groups={",
    ...converted.groups.map((grp) => `${serializeGroup(grp)},`),
    "},",
    `jewelSlots=${serializeNumArray(converted.jewelSlots)},`,
    `["max_x"]=${formatNum(converted.max_x)},`,
    `["max_y"]=${formatNum(converted.max_y)},`,
    `["min_x"]=${formatNum(converted.min_x)},`,
    `["min_y"]=${formatNum(converted.min_y)},`,
    'nodeOverlay={Keystone={alloc="KeystoneFrameAllocated",path="KeystoneFrameCanAllocate",unalloc="KeystoneFrameUnallocated"},Normal={alloc="PSSkillFrameActive",path="PSSkillFrameHighlighted",unalloc="PSSkillFrame"},Notable={alloc="NotableFrameAllocated",path="NotableFrameCanAllocate",unalloc="NotableFrameUnallocated"},Socket={alloc="JewelFrameAllocated",path="JewelFrameCanAllocate",unalloc="JewelFrameUnallocated"}},',
    "nodes={",
    ...converted.nodes.map((node) => `${serializeNode(node)},`),
    "},",
    "skillOverrides={",
    ...converted.skillOverrides.map((ovr) => `${serializeSkillOverride(ovr)},`),
    "},",
    "sprites={},",
    `tree=${quoteLuaString(converted.tree)}`,
    "}",
  ];
  return `${lines.join("\n")}\n`;
}

export interface GzippedTree10Artifact {
  readonly gzBuffer: Buffer;
  readonly diskBytes: number;
  readonly uncompressedBytes: number;
  readonly sha256: string;
}

/** Deterministic level-9 gzip (`mtime = 0`, `OS = 255`) for reproducible `tree_1_0.lua.gz`. */
export function gzipTree10Lua(luaText: string): GzippedTree10Artifact {
  const rawBuf = Buffer.from(luaText, "utf8");
  const gzBuffer = Buffer.from(gzipSync(rawBuf, { level: 9 }));
  if (gzBuffer.byteLength >= 10) {
    gzBuffer.writeUInt32LE(0, 4);
    gzBuffer[9] = 255;
  }
  const sha256 = createHash("sha256").update(gzBuffer).digest("hex");
  return {
    gzBuffer,
    diskBytes: gzBuffer.byteLength,
    uncompressedBytes: rawBuf.byteLength,
    sha256,
  };
}
