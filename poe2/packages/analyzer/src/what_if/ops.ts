// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { checkInput, normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import type { EngineMethodParams, SnapshotWorker } from "@pob4agents/lua-bridge";
import { makeNoOpError, readInteger, readRecordArray } from "../worker_adapter.js";
import {
  extractNormalizedCustomMods,
  fetchEquippedSlotRaw,
  isConfigRpcNoOp,
  normalizeCanonicalBuildRaw,
  normalizeMultilineText,
} from "./helpers.js";
import type { WhatIfModEdit, WhatIfMutationSpec } from "./spec.js";
import { applyEquipAndTreeOps, type InternalOpOutcome } from "./tree_equip.js";

export { applyTreeNodeOp, type InternalOpOutcome } from "./tree_equip.js";

export async function applySkillWeaponSetOp(
  worker: SnapshotWorker,
  spec: WhatIfMutationSpec,
): Promise<InternalOpOutcome> {
  const grpIdx = spec.gemGroup ?? 1;
  if (grpIdx < 1) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid gemGroup ${grpIdx}; skill socket group index is 1-based (>= 1).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  let preMatchedGroup = true;
  let preNoOp = false;
  try {
    const wsState = await worker.call("get_weapon_set_state", {});
    const bindings = readRecordArray(wsState, "skillWeaponSets");
    if (bindings.length > 0) {
      const existing = bindings[grpIdx - 1];
      if (existing === undefined) {
        preMatchedGroup = false;
      } else {
        const curSet1 = typeof existing.set1 === "boolean" ? existing.set1 : undefined;
        const curSet2 = typeof existing.set2 === "boolean" ? existing.set2 : undefined;
        const curSet3 = typeof existing.set3 === "boolean" ? existing.set3 : undefined;
        const set1Same = spec.set1 === undefined || curSet1 === spec.set1;
        const set2Same = spec.set2 === undefined || curSet2 === spec.set2;
        const set3Same = spec.set3 === undefined || curSet3 === spec.set3;
        const allRequestedKnown =
          (spec.set1 === undefined || curSet1 !== undefined) &&
          (spec.set2 === undefined || curSet2 !== undefined) &&
          (spec.set3 === undefined || curSet3 !== undefined);
        if (allRequestedKnown && set1Same && set2Same && set3Same) {
          preNoOp = true;
        }
      }
    }
  } catch {
    // Fallback to bridge RPC result flags.
  }

  if (!preMatchedGroup) {
    return {
      changed: false,
      noOpReason: `set_skill_weapon_set matched 0 skill groups for index ${grpIdx} (POE2-NO-OP).`,
      op: {
        op: "set_skill_weapon_set",
        applied: false,
        noOp: true,
        detail: `group #${grpIdx} not found`,
      },
    };
  }

  if (spec.gemIndex !== undefined && spec.gemIndex < 1) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid gemIndex ${spec.gemIndex}; must be >= 1.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const wsp: EngineMethodParams["set_skill_weapon_set"] = {
    index: grpIdx,
    ...(spec.gemIndex !== undefined ? { gemIndex: spec.gemIndex } : {}),
    ...(spec.set1 !== undefined ? { set1: spec.set1 } : {}),
    ...(spec.set2 !== undefined ? { set2: spec.set2 } : {}),
    ...(spec.set3 !== undefined ? { set3: spec.set3 } : {}),
  };

  const wsRes = await worker.call("set_skill_weapon_set", wsp);
  const rpcNoOp =
    wsRes.noOp === true ||
    wsRes.changed === false ||
    (wsRes.matchedCount !== undefined && readInteger(wsRes, "matchedCount", 1) === 0);
  const isNoOp = rpcNoOp || (wsRes.changed !== true && preNoOp);
  const set3Suffix = spec.set3 !== undefined ? ` set3=${String(spec.set3)}` : "";

  return {
    changed: !isNoOp,
    noOpReason: isNoOp
      ? `set_skill_weapon_set on group #${grpIdx} produced no binding change (target equals existing binding or 0 matching skills).`
      : undefined,
    op: {
      op: "set_skill_weapon_set",
      applied: !isNoOp,
      noOp: isNoOp,
      detail: `group #${grpIdx} set1=${String(spec.set1 ?? "keep")} set2=${String(spec.set2 ?? "keep")}${set3Suffix}`,
    },
  };
}

export async function applyModEditOp(
  worker: SnapshotWorker,
  edit: WhatIfModEdit,
): Promise<InternalOpOutcome> {
  const matchLow = edit.match.toLowerCase();
  const isCustom = edit.target === "custom_mods" || edit.slot === undefined;

  if (isCustom) {
    const cfg = await worker.call("list_config", {});
    const existing = extractNormalizedCustomMods(cfg);
    const lines = existing.length > 0 ? existing.split("\n") : [];
    let matchCount = 0;
    const updated: string[] = [];
    for (const ln of lines) {
      if (ln.toLowerCase().includes(matchLow)) {
        matchCount += 1;
        if (!edit.remove) updated.push(edit.replace ?? ln);
      } else {
        updated.push(ln);
      }
    }
    const nextText = normalizeMultilineText(updated.join("\n"));
    if (matchCount === 0 || nextText === existing) {
      return {
        changed: false,
        noOpReason: `modEdit on customMods matched 0 lines for pattern ${JSON.stringify(edit.match)} (POE2-NO-OP).`,
        op: {
          op: "mod_edit",
          applied: false,
          noOp: true,
          detail: `customMods match=${JSON.stringify(edit.match)} (0 matches)`,
        },
      };
    }
    const cmRes = await worker.call("set_custom_mods", {
      text: nextText,
      list: [{ title: "Default", enabled: true, text: nextText }],
    });
    const noOp = cmRes.noOp === true || cmRes.changed === false;
    return {
      changed: !noOp,
      noOpReason: noOp ? "set_custom_mods reported no-op (POE2-NO-OP)." : undefined,
      op: {
        op: "mod_edit",
        applied: !noOp,
        noOp,
        detail: `customMods edited ${matchCount} line(s)`,
      },
    };
  }

  const canonSlot = normalizePoe2EquipmentSlot(edit.slot, { command: "what-if" });
  const prev = await fetchEquippedSlotRaw(worker, canonSlot);
  if (prev.raw.length === 0) {
    return {
      changed: false,
      noOpReason: `modEdit on slot '${canonSlot}' found no equipped item text (0 matches; POE2-NO-OP).`,
      op: { op: "mod_edit", applied: false, noOp: true, detail: `slot=${canonSlot} empty` },
    };
  }

  const lines = prev.raw.split(/\r?\n/);
  let matchCount = 0;
  const updated: string[] = [];
  for (const ln of lines) {
    if (ln.toLowerCase().includes(matchLow)) {
      matchCount += 1;
      if (!edit.remove) updated.push(edit.replace ?? ln);
    } else {
      updated.push(ln);
    }
  }
  const nextRaw = updated.join("\n");
  if (
    matchCount === 0 ||
    normalizeCanonicalBuildRaw(nextRaw) === normalizeCanonicalBuildRaw(prev.raw)
  ) {
    return {
      changed: false,
      noOpReason: `modEdit on slot '${canonSlot}' matched 0 lines for pattern ${JSON.stringify(edit.match)} (POE2-NO-OP).`,
      op: {
        op: "mod_edit",
        applied: false,
        noOp: true,
        detail: `slot=${canonSlot} match=${JSON.stringify(edit.match)} (0 matches)`,
      },
    };
  }
  await worker.call("add_item", { raw: nextRaw, slotName: canonSlot });
  return {
    changed: true,
    op: {
      op: "mod_edit",
      applied: true,
      noOp: false,
      detail: `slot=${canonSlot} edited ${matchCount} line(s)`,
    },
  };
}

function makeItemGrantedSkillError(grpIdx: number, gemIdx: number, detail: string): AppError {
  return new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Cannot change level/quality of item-granted skill (group #${grpIdx}, gem #${gemIdx}: ${detail}).`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: "Item-granted skill level comes from the equipped item's 'Grants Skill' line. Use 'what-if equip --mod-edit' to change the item's granted skill level, or pass only '--gem-enabled true|false' to toggle it.",
    },
  );
}

async function applySetGemOp(
  worker: SnapshotWorker,
  spec: WhatIfMutationSpec,
): Promise<InternalOpOutcome> {
  const grpIdx = spec.gemGroup ?? 0;
  const gemIdx = spec.gemIndex ?? 0;
  let preNoOp = false;
  let itemGrantedDetail: string | null = null;
  try {
    const skills = await worker.call("list_skills", {});
    const groups = readRecordArray(skills, "groups");
    const grp = groups[grpIdx - 1];
    if (grp !== undefined) {
      const gems = readRecordArray(grp, "gems");
      const curGem = gems[gemIdx - 1];
      if (curGem !== undefined) {
        const grpSource = typeof grp.source === "string" ? grp.source : "";
        const isItemGranted =
          curGem.fromItem === true || (gemIdx === 1 && grpSource.startsWith("Item:"));
        if (isItemGranted && (spec.gemLevel !== undefined || spec.gemQuality !== undefined)) {
          const gemName =
            (typeof curGem.nameSpec === "string" && curGem.nameSpec.trim()) ||
            (typeof curGem.name === "string" && curGem.name.trim()) ||
            `gem #${gemIdx}`;
          itemGrantedDetail = grpSource.length > 0 ? `${gemName} (${grpSource})` : gemName;
        }
        const lvlSame =
          spec.gemLevel === undefined || readInteger(curGem, "level", -1) === spec.gemLevel;
        const qualSame =
          spec.gemQuality === undefined || readInteger(curGem, "quality", -1) === spec.gemQuality;
        const enSame = spec.gemEnabled === undefined || curGem.enabled === spec.gemEnabled;
        if (lvlSame && qualSame && enSame) {
          preNoOp = true;
        }
      }
    }
  } catch {
    preNoOp = false;
  }

  if (itemGrantedDetail !== null) {
    throw makeItemGrantedSkillError(grpIdx, gemIdx, itemGrantedDetail);
  }

  if (preNoOp) {
    return {
      changed: false,
      noOpReason: `Gem #${gemIdx} in group #${grpIdx} already matches target level/quality/enabled (POE2-NO-OP).`,
      op: {
        op: "set_gem",
        applied: false,
        noOp: true,
        detail: `group=${grpIdx} index=${gemIdx} already matches target`,
      },
    };
  }

  const gp: EngineMethodParams["set_gem"] = {
    group: grpIdx,
    index: gemIdx,
    ...(spec.gemLevel !== undefined ? { level: spec.gemLevel } : {}),
    ...(spec.gemQuality !== undefined ? { quality: spec.gemQuality } : {}),
    ...(spec.gemEnabled !== undefined ? { enabled: spec.gemEnabled } : {}),
  };
  let gemRes: Record<string, unknown>;
  try {
    gemRes = await worker.call("set_gem", gp);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const marker = "item_granted_skill_immutable:";
    const idx = msg.indexOf(marker);
    if (idx >= 0) {
      throw makeItemGrantedSkillError(grpIdx, gemIdx, msg.slice(idx + marker.length).trim());
    }
    throw err;
  }
  const noOp = gemRes.noOp === true || gemRes.changed === false;
  return {
    changed: !noOp,
    noOpReason: noOp
      ? `set_gem on group #${grpIdx} gem #${gemIdx} was a no-op (POE2-NO-OP).`
      : undefined,
    op: {
      op: "set_gem",
      applied: !noOp,
      noOp,
      detail: `group=${grpIdx} index=${gemIdx}`,
    },
  };
}

async function applyMainSkillSelectionOps(
  worker: SnapshotWorker,
  spec: WhatIfMutationSpec,
  outcomes: InternalOpOutcome[],
): Promise<void> {
  if (spec.mainSocketGroup === undefined && spec.mainActiveSkill === undefined) {
    return;
  }
  if (
    spec.mainSocketGroup !== undefined &&
    (!Number.isSafeInteger(spec.mainSocketGroup) || spec.mainSocketGroup < 1)
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid mainSocketGroup ${String(spec.mainSocketGroup)}; must be a 1-based positive integer.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (
    spec.mainActiveSkill !== undefined &&
    (!Number.isSafeInteger(spec.mainActiveSkill) || spec.mainActiveSkill < 1)
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid mainActiveSkill ${String(spec.mainActiveSkill)}; must be a 1-based positive integer.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  let curMainGroup: number | undefined;
  let groups: Array<Record<string, unknown>> = [];
  let skillsLoaded = false;
  try {
    const skills = await worker.call("list_skills", {});
    const parsedMain = readInteger(skills, "mainSocketGroup", -1);
    if (parsedMain >= 1) {
      curMainGroup = parsedMain;
    }
    groups = readRecordArray(skills, "groups");
    skillsLoaded = true;
  } catch {
    skillsLoaded = false;
  }

  if (spec.mainSocketGroup !== undefined && skillsLoaded) {
    if (groups.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `mainSocketGroup ${spec.mainSocketGroup} is out of range: build has 0 socket group(s); add a skill group first.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (spec.mainSocketGroup > groups.length) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `mainSocketGroup ${spec.mainSocketGroup} is out of range (build has ${groups.length} socket group(s); valid range: 1..${groups.length}).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }

  const targetGroupIdx = spec.mainSocketGroup ?? curMainGroup ?? 1;
  const targetGroup = skillsLoaded ? groups[targetGroupIdx - 1] : undefined;
  if (spec.mainActiveSkill !== undefined && targetGroup !== undefined) {
    if (Array.isArray(targetGroup.skills)) {
      const activeCount = targetGroup.skills.length;
      if (activeCount === 0 || spec.mainActiveSkill > activeCount) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `mainActiveSkill ${spec.mainActiveSkill} is out of range for socket group #${targetGroupIdx} (has ${activeCount} active skill(s)).`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
    }
  }

  if (spec.mainSocketGroup !== undefined) {
    if (curMainGroup !== undefined && curMainGroup === spec.mainSocketGroup) {
      outcomes.push({
        changed: false,
        noOpReason: `mainSocketGroup is already #${spec.mainSocketGroup} (POE2-NO-OP).`,
        op: {
          op: "set_main_socket_group",
          applied: false,
          noOp: true,
          detail: `mainSocketGroup already #${spec.mainSocketGroup}`,
        },
      });
    } else {
      const res = await worker.call("set_build_field", {
        field: "mainSocketGroup",
        value: spec.mainSocketGroup,
      });
      const noOp = res.noOp === true || res.changed === false;
      outcomes.push({
        changed: !noOp,
        noOpReason: noOp
          ? `set_build_field(mainSocketGroup=${spec.mainSocketGroup}) reported no-op (POE2-NO-OP).`
          : undefined,
        op: {
          op: "set_main_socket_group",
          applied: !noOp,
          noOp,
          detail: `mainSocketGroup=${spec.mainSocketGroup}`,
        },
      });
    }
  }

  if (spec.mainActiveSkill !== undefined) {
    const curActiveRaw =
      targetGroup !== undefined ? readInteger(targetGroup, "mainActiveSkill", -1) : -1;
    const curMainActive = curActiveRaw >= 1 ? curActiveRaw : undefined;
    if (curMainActive !== undefined && curMainActive === spec.mainActiveSkill) {
      outcomes.push({
        changed: false,
        noOpReason: `mainActiveSkill for group #${targetGroupIdx} is already #${spec.mainActiveSkill} (POE2-NO-OP).`,
        op: {
          op: "set_main_active_skill",
          applied: false,
          noOp: true,
          detail: `group #${targetGroupIdx} mainActiveSkill already #${spec.mainActiveSkill}`,
        },
      });
    } else {
      const res = await worker.call("set_build_field", {
        field: "mainSkill",
        value: spec.mainActiveSkill,
      });
      const noOp = res.noOp === true || res.changed === false;
      outcomes.push({
        changed: !noOp,
        noOpReason: noOp
          ? `set_build_field(mainSkill=${spec.mainActiveSkill}) reported no-op (POE2-NO-OP).`
          : undefined,
        op: {
          op: "set_main_active_skill",
          applied: !noOp,
          noOp,
          detail: `group #${targetGroupIdx} mainActiveSkill=${spec.mainActiveSkill}`,
        },
      });
    }
  }
}

async function applySkillAndConfigOps(
  worker: SnapshotWorker,
  spec: WhatIfMutationSpec,
  outcomes: InternalOpOutcome[],
): Promise<void> {
  if (spec.level !== undefined) {
    let prevLv: number | undefined;
    try {
      const info = await worker.call("get_build_info", {});
      const parsed = readInteger(info, "level", -1);
      if (parsed > 0) prevLv = parsed;
    } catch {
      prevLv = undefined;
    }
    if (prevLv !== undefined && prevLv === spec.level) {
      outcomes.push({
        changed: false,
        noOpReason: `Character level is already ${spec.level} (POE2-NO-OP).`,
        op: { op: "level", applied: false, noOp: true, detail: `level already ${spec.level}` },
      });
    } else {
      const lvRes = await worker.call("set_build_field", { field: "level", value: spec.level });
      const noOp = lvRes.noOp === true || lvRes.changed === false;
      outcomes.push({
        changed: !noOp,
        noOpReason: noOp ? "set_build_field(level) reported no-op (POE2-NO-OP)." : undefined,
        op: { op: "level", applied: !noOp, noOp, detail: `level=${spec.level}` },
      });
    }
  }

  await applyMainSkillSelectionOps(worker, spec, outcomes);

  if (
    spec.gemGroup !== undefined &&
    spec.gemIndex !== undefined &&
    (spec.gemLevel !== undefined || spec.gemQuality !== undefined || spec.gemEnabled !== undefined)
  ) {
    outcomes.push(await applySetGemOp(worker, spec));
  }

  if (spec.set1 !== undefined || spec.set2 !== undefined || spec.set3 !== undefined) {
    outcomes.push(await applySkillWeaponSetOp(worker, spec));
  }

  const isCustomModsKey = (key: string): boolean => {
    const low = key.trim().toLowerCase();
    return low === "custommods" || low === "custom_mods";
  };

  const applyCustomModsValue = async (rawText: string): Promise<void> => {
    let existing = "";
    let checked = false;
    try {
      const cfg = await worker.call("list_config", {});
      existing = extractNormalizedCustomMods(cfg);
      checked = true;
    } catch {
      checked = false;
    }
    const targetNorm = normalizeMultilineText(rawText);
    if (checked && existing === targetNorm) {
      outcomes.push({
        changed: false,
        noOpReason: "customMods already matches target text (POE2-NO-OP).",
        op: {
          op: "set_custom_mods",
          applied: false,
          noOp: true,
          detail: `length=${rawText.length} (unchanged)`,
        },
      });
      return;
    }
    const cmRes = await worker.call("set_custom_mods", {
      text: rawText,
      list: [{ title: "Default", enabled: true, text: rawText }],
    });
    const noOp = cmRes.noOp === true || cmRes.changed === false;
    outcomes.push({
      changed: !noOp,
      noOpReason: noOp ? "set_custom_mods reported no-op (POE2-NO-OP)." : undefined,
      op: {
        op: "set_custom_mods",
        applied: !noOp,
        noOp,
        detail: `length=${rawText.length}`,
      },
    });
  };

  if (spec.configKey !== undefined) {
    checkInput(spec.configKey, "config_var");
    if (isCustomModsKey(spec.configKey) && typeof spec.configValue === "string") {
      await applyCustomModsValue(spec.configValue);
    } else {
      const cfgRes = await worker.call("set_config", {
        var: spec.configKey,
        value: spec.configValue,
      });
      const noOp = isConfigRpcNoOp(cfgRes);
      outcomes.push({
        changed: !noOp,
        noOpReason: noOp
          ? `set_config(${spec.configKey}) produced no change (POE2-NO-OP).`
          : undefined,
        op: {
          op: "set_config",
          applied: !noOp,
          noOp,
          detail: `${spec.configKey}=${JSON.stringify(spec.configValue)}`,
        },
      });
    }
  }

  if (spec.configVars !== undefined) {
    for (const [ckey, cval] of Object.entries(spec.configVars)) {
      if (ckey.length === 0) continue;
      checkInput(ckey, "config_var");
      if (isCustomModsKey(ckey) && typeof cval === "string") {
        await applyCustomModsValue(cval);
        continue;
      }
      const cfgRes = await worker.call("set_config", { var: ckey, value: cval });
      const noOp = isConfigRpcNoOp(cfgRes);
      outcomes.push({
        changed: !noOp,
        noOpReason: noOp ? `set_config(${ckey}) produced no change (POE2-NO-OP).` : undefined,
        op: { op: "set_config", applied: !noOp, noOp, detail: `${ckey}=${JSON.stringify(cval)}` },
      });
    }
  }

  if (spec.customMods !== undefined) {
    await applyCustomModsValue(spec.customMods);
  }

  if (spec.modEdits !== undefined) {
    for (const edit of spec.modEdits) {
      outcomes.push(await applyModEditOp(worker, edit));
    }
  }
}

export async function applySingleMutationSpec(
  worker: SnapshotWorker,
  spec: WhatIfMutationSpec,
  applyFlag: boolean,
): Promise<InternalOpOutcome[]> {
  const outcomes: InternalOpOutcome[] = [];
  if (spec.ops !== undefined) {
    if (spec.ops.length === 0) {
      throw makeNoOpError("Empty `ops` array provided to `what-if` (POE2-NO-OP).");
    }
    for (const sub of spec.ops) {
      outcomes.push(...(await applySingleMutationSpec(worker, sub, applyFlag)));
    }
  }
  await applyEquipAndTreeOps(worker, spec, applyFlag, outcomes);
  await applySkillAndConfigOps(worker, spec, outcomes);
  return outcomes;
}
