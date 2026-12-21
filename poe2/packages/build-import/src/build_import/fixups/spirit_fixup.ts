// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import type { FixupBridgeCaller } from "./post_load.js";

type ActiveWeaponSet = 1 | 2 | 3;

function resolveActiveWeaponSet(wsState: Readonly<Record<string, unknown>>): ActiveWeaponSet {
  const rawActive = readOptionalNumber(wsState, "activeWeaponSet");
  if (rawActive !== undefined && Number.isInteger(rawActive)) {
    if (rawActive === 3) {
      return 3;
    }
    if (rawActive === 2) {
      return 2;
    }
    if (rawActive === 1) {
      return 1;
    }
  }
  return readOptionalBoolean(wsState, "useSecondWeaponSet") === true ? 2 : 1;
}

function slotToWeaponSet(slotName: string): ActiveWeaponSet | null {
  const trimmed = slotName.trim();
  if (trimmed === "Weapon 1" || trimmed === "Weapon 2") {
    return 1;
  }
  if (trimmed === "Weapon 1 Swap" || trimmed === "Weapon 2 Swap") {
    return 2;
  }
  if (
    trimmed === "Weapon 1 Set 3" ||
    trimmed === "Weapon 2 Set 3" ||
    trimmed === "Weapon 1 Swap 2" ||
    trimmed === "Weapon 2 Swap 2"
  ) {
    return 3;
  }
  return null;
}

function isOffWeaponSetBinding(
  activeWs: ActiveWeaponSet,
  set1: boolean | undefined,
  set2: boolean | undefined,
  set3: boolean | undefined,
): boolean {
  const activeEnabled = activeWs === 1 ? set1 : activeWs === 2 ? set2 : set3;
  if (activeEnabled !== false) {
    return false;
  }
  return (
    (activeWs !== 1 && set1 === true) ||
    (activeWs !== 2 && set2 === true) ||
    (activeWs !== 3 && set3 === true)
  );
}

/**
 * Detect and optionally disable inactive weapon-set aura/persistent Spirit groups causing
 * false negative `SpiritUnreserved` (#2401), symmetrically supporting Weapon Sets 1, 2, and 3.
 */
export async function detectAndFix2401Spirit(
  worker: FixupBridgeCaller,
  autoFix: boolean,
): Promise<{ readonly fixups: Record<string, unknown>[]; readonly warnings: string[] }> {
  const fixups: Record<string, unknown>[] = [];
  const warnings: string[] = [];
  let stats: Record<string, unknown>;
  let wsState: Record<string, unknown>;
  let skills: Record<string, unknown>;
  try {
    const statsResp = await worker.call("get_stats", {});
    stats = isRecord(statsResp) && isRecord(statsResp.stats) ? statsResp.stats : {};
    const wsResp = await worker.call("get_weapon_set_state", {});
    wsState = isRecord(wsResp) ? wsResp : {};
    const skillsResp = await worker.call("list_skills", {});
    skills = isRecord(skillsResp) ? skillsResp : {};
  } catch {
    return { fixups, warnings };
  }

  const spiritTotal = readOptionalNumber(stats, "Spirit") ?? 0;
  const spiritUnres = readOptionalNumber(stats, "SpiritUnreserved") ?? spiritTotal;
  if (spiritUnres >= 0) {
    return { fixups, warnings };
  }

  const activeWs = resolveActiveWeaponSet(wsState);
  const wsGroups = Array.isArray(wsState.skillWeaponSets) ? wsState.skillWeaponSets : [];
  const groups = Array.isArray(skills.groups) ? skills.groups : [];
  const offSet: Array<{
    readonly index: number;
    readonly label: string;
    readonly slot: string;
    readonly reason: string;
  }> = [];

  for (let i = 0; i < wsGroups.length; i += 1) {
    const gWs = wsGroups[i];
    if (!isRecord(gWs) || readOptionalBoolean(gWs, "enabled") !== true) {
      continue;
    }
    const idx = i + 1;
    const rawGrp = groups[i];
    const grpInfo = isRecord(rawGrp) ? rawGrp : {};
    const slotName = readOptionalString(grpInfo, "slot") ?? "";
    const set1 = readOptionalBoolean(gWs, "set1");
    const set2 = readOptionalBoolean(gWs, "set2");
    const set3 = readOptionalBoolean(gWs, "set3");
    const eg1 = readOptionalBoolean(gWs, "gem1EnableGlobal1");
    const eg2 = readOptionalBoolean(gWs, "gem1EnableGlobal2");
    const eg3 = readOptionalBoolean(gWs, "gem1EnableGlobal3");

    const slotWs = slotToWeaponSet(slotName);
    const isOffSlot = slotWs !== null && slotWs !== activeWs;
    const isOffBinding =
      isOffWeaponSetBinding(activeWs, set1, set2, set3) ||
      isOffWeaponSetBinding(activeWs, eg1, eg2, eg3);

    if (isOffSlot || isOffBinding) {
      offSet.push({
        index: idx,
        label:
          readOptionalString(gWs, "label") ??
          readOptionalString(grpInfo, "label") ??
          `Group #${idx}`,
        slot: slotName,
        reason: isOffSlot ? "off_weapon_set_slot" : "off_weapon_set_binding",
      });
    }
  }

  if (offSet.length === 0) {
    let isWeGame = false;
    try {
      const notesResp = await worker.call("get_notes", {});
      const notesRaw = isRecord(notesResp) ? (readOptionalString(notesResp, "text") ?? "") : "";
      isWeGame = notesRaw.includes("WeGame PoE2 CN Import");
    } catch {
      // Best-effort check.
    }
    fixups.push({
      issue: "spirit_negative_active_set",
      kind: "negative_spirit_active_set",
      activeWeaponSet: activeWs,
      spiritTotal,
      spiritUnreserved: spiritUnres,
      isWeGameImport: isWeGame,
      autoFixed: false,
    });
    warnings.push(
      isWeGame
        ? `[spirit-negative] SpiritUnreserved=${Math.round(spiritUnres)} (Spirit=${Math.round(spiritTotal)}): WeGame API does not export persistent Spirit aura toggle states; verify enabled auras.`
        : `[spirit-negative] SpiritUnreserved=${Math.round(spiritUnres)} (Spirit=${Math.round(spiritTotal)}): Active weapon-set persistent Spirit is negative; verify enabled auras.`,
    );
    return { fixups, warnings };
  }

  const disabledGroups: typeof offSet = [];
  let afterUnres = spiritUnres;
  if (autoFix) {
    for (const cand of offSet) {
      try {
        await worker.call("set_group", { index: cand.index, enabled: false });
        disabledGroups.push(cand);
      } catch {
        // Continue best-effort.
      }
    }
    if (disabledGroups.length > 0) {
      try {
        const afterResp = await worker.call("get_stats", {});
        const afterStats = isRecord(afterResp) && isRecord(afterResp.stats) ? afterResp.stats : {};
        afterUnres = readOptionalNumber(afterStats, "SpiritUnreserved") ?? afterUnres;
      } catch {
        // Keep previous value.
      }
    }
  }

  fixups.push({
    issue: "#2401",
    kind: "false_negative_spirit_offset_aura",
    activeWeaponSet: activeWs,
    spiritUnreservedBefore: spiritUnres,
    spiritUnreservedAfter: afterUnres,
    detectedGroups: offSet,
    autoFixed: disabledGroups.length > 0,
    disabledGroups,
  });
  warnings.push(
    disabledGroups.length > 0
      ? `[#2401] Disabled ${disabledGroups.length} inactive weapon-set aura/persistent group(s) (SpiritUnreserved ${Math.round(spiritUnres)} -> ${Math.round(afterUnres)}).`
      : `[#2401] Detected ${offSet.length} inactive weapon-set aura/persistent group(s) causing negative SpiritUnreserved (${Math.round(spiritUnres)}).`,
  );
  return { fixups, warnings };
}
