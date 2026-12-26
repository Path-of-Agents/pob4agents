// SPDX-License-Identifier: GPL-3.0-only
import { escapeXmlText, pob2XmlAttr } from "../xml_text.js";
import type { WeGameCompletionChecklistItem } from "./checklist.js";
import type { ParsedWeGameTree } from "./quest_passives.js";
import type { RenderedSkillGroup } from "./skill_binding.js";
import { buildWeGameNotesText } from "./skill_notes.js";
import { selectDefaultMainSocketGroup } from "./skill_selection.js";
import type { ClassSpec } from "./tables.js";
import type { WeGameTranslator } from "./translate.js";

export interface FormatWeGamePob2XmlParams {
  readonly spec: ClassSpec;
  readonly level: number;
  readonly treeVersion: string;
  readonly tree: ParsedWeGameTree;
  readonly jewelSockets: ReadonlyArray<readonly [number, number]>;
  readonly items: ReadonlyArray<readonly [number, string]>;
  readonly slotBindings: ReadonlyArray<readonly [string, number]>;
  readonly runeSlots: ReadonlyArray<readonly [string, string]>;
  readonly skillGroups: readonly RenderedSkillGroup[];
  readonly questBoolEntries: ReadonlyArray<readonly [string, boolean]>;
  readonly questOptEntries: ReadonlyArray<readonly [string, string]>;
  readonly customMods: readonly string[];
  readonly warnings: readonly string[];
  readonly checklist?: readonly WeGameCompletionChecklistItem[] | undefined;
  readonly existingNotes?: string | undefined;
  readonly preservedSkillNotes: readonly string[];
  readonly resolvedRawRunes: ReadonlySet<string>;
  readonly translator: WeGameTranslator;
}

export function formatWeGamePob2Xml(params: FormatWeGamePob2XmlParams): string {
  const csv = (nums: readonly number[]): string => nums.join(",");
  const ascInternal = params.spec.ascendancyInternalId || "nil";
  const mainGroupNum = selectDefaultMainSocketGroup(params.skillGroups);
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    `\t<Build level="${params.level}" targetVersion="0_1" mainSocketGroup="${mainGroupNum}" className=${pob2XmlAttr(params.spec.className)} ascendClassName=${pob2XmlAttr(params.spec.ascendancyName)} characterLevelAutoMode="false"/>`,
    '\t<Tree activeSpec="1">',
    `\t\t<Spec treeVersion=${pob2XmlAttr(params.treeVersion)} classId="${params.spec.classId}" classInternalId="${params.spec.classId}" ascendClassId="${params.spec.ascendId}" secondaryAscendClassId="nil" ascendancyInternalId=${pob2XmlAttr(ascInternal)} nodes="${csv(params.tree.nodes)}" masteryEffects="">`,
    `\t\t\t<WeaponSet1 nodes="${csv(params.tree.ws1)}"/>`,
    `\t\t\t<WeaponSet2 nodes="${csv(params.tree.ws2)}"/>`,
    ...(params.tree.ws3.length > 0 ? [`\t\t\t<WeaponSet3 nodes="${csv(params.tree.ws3)}"/>`] : []),
    "\t\t\t<Sockets>",
    ...params.jewelSockets.map(([nid, iid]) => `\t\t\t\t<Socket nodeId="${nid}" itemId="${iid}"/>`),
    "\t\t\t</Sockets>",
    "\t\t\t<Overrides>",
    `\t\t\t\t<AttributeOverride strNodes="${csv(params.tree.attrNodes.str)}" dexNodes="${csv(params.tree.attrNodes.dex)}" intNodes="${csv(params.tree.attrNodes.int)}"/>`,
    ...params.tree.variantOverrides.map(
      (ov) => `\t\t\t\t<VariantOverride nodeId="${ov.nodeId}" effectId="${ov.effectId}"/>`,
    ),
    "\t\t\t</Overrides>",
    "\t\t</Spec>",
    "\t</Tree>",
    '\t<Skills activeSkillSet="1" defaultGemLevel="normalMaximum" defaultGemQuality="0">',
    '\t\t<SkillSet id="1">',
  ];

  for (let idx = 0; idx < params.skillGroups.length; idx += 1) {
    const grp = params.skillGroups[idx];
    if (grp === undefined) {
      continue;
    }
    const isEnabled = grp.enabled !== false;
    const mainAttr =
      idx === mainGroupNum - 1
        ? ' mainActiveSkill="1" mainActiveSkillCalcs="1"'
        : ' mainActiveSkill="nil"';
    const slotAttr = grp.slot !== undefined ? ` slot=${pob2XmlAttr(grp.slot)}` : "";
    const sourceAttr = grp.source !== undefined ? ` source=${pob2XmlAttr(grp.source)}` : "";
    const labelAttr = ` label=${pob2XmlAttr(grp.label ?? "")}`;
    lines.push(
      `\t\t\t<Skill enabled="${isEnabled ? "true" : "false"}"${mainAttr} includeInFullDPS="nil"${labelAttr}${slotAttr}${sourceAttr}>`,
    );
    for (const g of grp.gems) {
      const corr = g.corrupted ? "true" : "nil";
      const xmlGemId = g.cand.gameId ?? g.cand.gemId;
      // PoB2 SkillsTab.lua checks `if child.attrib.gemId` (empty string is truthy in Lua!) before
      // falling back to `elseif child.attrib.skillId`; omit empty gemId/variantId so engine-only
      // `Data/Skills/other.lua` skills resolve directly via `data.skills[skillId]`.
      const gemIdAttr = xmlGemId.length > 0 ? ` gemId=${pob2XmlAttr(xmlGemId)}` : "";
      const variantIdAttr =
        g.cand.variantId.length > 0 ? ` variantId=${pob2XmlAttr(g.cand.variantId)}` : "";
      lines.push(
        `\t\t\t\t<Gem count="1" skillId=${pob2XmlAttr(g.cand.skillId)}${gemIdAttr}${variantIdAttr} nameSpec=${pob2XmlAttr(g.cand.name)} level="${g.level}" quality="${g.quality}" enabled="true" enableGlobal1="true" enableGlobal2="true" corrupted="${corr}"/>`,
      );
    }
    lines.push("\t\t\t</Skill>");
  }
  lines.push(
    "\t\t</SkillSet>",
    "\t</Skills>",
    '\t<Config activeConfigSet="1">',
    '\t\t<ConfigSet id="1" title="Default">',
  );
  for (const [qKey, qVal] of params.questBoolEntries) {
    lines.push(`\t\t\t<Input name=${pob2XmlAttr(qKey)} boolean="${qVal ? "true" : "false"}"/>`);
  }
  for (const [qKey, qVal] of params.questOptEntries) {
    lines.push(`\t\t\t<Input name=${pob2XmlAttr(qKey)} string=${pob2XmlAttr(qVal)}/>`);
  }
  if (params.customMods.length > 0) {
    const annotated = ["# [import:wegame-quest]", ...params.customMods].join("\n");
    lines.push(`\t\t\t<Input name="customMods" string=${pob2XmlAttr(annotated)}/>`);
  }
  lines.push(
    "\t\t</ConfigSet>",
    "\t</Config>",
    '\t<Items activeItemSet="1" useSecondWeaponSet="false" weaponSet="1" showStatDifferences="true">',
  );
  for (const [iid, body] of params.items) {
    lines.push(`\t\t<Item id="${iid}">`, escapeXmlText(body), "\t\t</Item>");
  }
  lines.push('\t\t<ItemSet id="1" useSecondWeaponSet="false" weaponSet="1" title="Default">');
  for (const [sname, iid] of params.slotBindings) {
    lines.push(`\t\t\t<Slot name=${pob2XmlAttr(sname)} itemId="${iid}"/>`);
  }
  for (const [sname, rname] of params.runeSlots) {
    lines.push(`\t\t\t<RuneSlot slotName=${pob2XmlAttr(sname)} runeName=${pob2XmlAttr(rname)}/>`);
  }
  for (const [nid] of params.jewelSockets) {
    lines.push(`\t\t\t<SocketIdURL nodeId="${nid}" name="Jewel ${nid}" itemPbURL=""/>`);
  }
  const notesText = buildWeGameNotesText({
    existingNotes: params.existingNotes,
    warnings: params.warnings,
    checklist: params.checklist,
    preservedSkillNotes: params.preservedSkillNotes,
    resolvedRunes: params.resolvedRawRunes,
    translator: params.translator,
  });
  lines.push(
    "\t\t</ItemSet>",
    "\t</Items>",
    `\t<Notes>${escapeXmlText(notesText)}</Notes>`,
    "</PathOfBuilding2>",
  );
  return `${lines.join("\n")}\n`;
}
