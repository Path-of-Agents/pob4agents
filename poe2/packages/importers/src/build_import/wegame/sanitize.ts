// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, readOptionalNumber, readOptionalString } from "@pob4agents/core";
import { MAX_CHARACTER_LEVEL } from "@pob4agents/schema";
import { isRecord } from "../../shared/guards.js";

export const WEGAME_METHODS = [
  "GetRoleInfo",
  "GetEquipments",
  "GetTalentTree",
  "GetJewels",
  "GetSkills",
] as const;

export type WeGameMethod = (typeof WEGAME_METHODS)[number];

const ITEM_ALLOWED_KEYS: readonly string[] = [
  "baseType",
  "typeLine",
  "name",
  "frameType",
  "ilvl",
  "inventoryId",
  "x",
  "properties",
  "requirements",
  "grantedSkills",
  "utilityMods",
  "implicitMods",
  "explicitMods",
  "runeMods",
  "enchantMods",
  "craftedMods",
  "fracturedMods",
  "desecratedMods",
  "mutatedMods",
  "corrupted",
  "doubleCorrupted",
  "mirrored",
  "sanctified",
  "mutated",
  "support",
  "socket",
  "sockets",
];

export interface SanitizedWeGameBundle {
  readonly format: "wegame";
  readonly version: 1;
  readonly role: { readonly level: number; readonly class_name: string };
  readonly equipments: readonly Record<string, unknown>[];
  readonly talent_tree: {
    readonly hashes: readonly number[];
    readonly specialisations: Readonly<Record<string, unknown>>;
    readonly skill_overrides: Readonly<Record<string, unknown>>;
    readonly quest_stats: readonly string[];
    readonly jewel_radius_meta?: Readonly<Record<string, unknown>> | undefined;
    readonly tree_version?: string | undefined;
  };
  readonly jewel_data: string;
  readonly skills: readonly Record<string, unknown>[];
  readonly tree_version?: string | undefined;
}

export function sanitizeWeGameItemFields(item: unknown, depth = 0): Record<string, unknown> {
  if (!isRecord(item) || depth > 8) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Invalid WeGame item payload structure.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const out: Record<string, unknown> = {};
  for (const k of ITEM_ALLOWED_KEYS) {
    if (k in item) {
      out[k] = item[k];
    }
  }
  if (Array.isArray(item.socketedItems)) {
    out.socketedItems = item.socketedItems.map((child) =>
      sanitizeWeGameItemFields(child, depth + 1),
    );
  }
  return out;
}

export function sanitizeWeGameTalentTree(tree: unknown): SanitizedWeGameBundle["talent_tree"] {
  if (!isRecord(tree)) {
    throw new AppError("POE2-IMPORT-ERROR", "ImportError", "Invalid WeGame talent_tree payload.", {
      exitCode: EXIT_CODES.INVALID_ARGS,
    });
  }
  const hashes: number[] = [];
  if (Array.isArray(tree.hashes)) {
    for (const h of tree.hashes) {
      if (typeof h === "number" && Number.isInteger(h)) {
        hashes.push(h);
      }
    }
  }
  const questStats: string[] = [];
  if (Array.isArray(tree.quest_stats)) {
    for (const q of tree.quest_stats) {
      if (typeof q === "string") {
        questStats.push(q);
      }
    }
  }
  const treeVer = readOptionalString(tree, "tree_version");
  return {
    hashes,
    specialisations: isRecord(tree.specialisations) ? { ...tree.specialisations } : {},
    skill_overrides: isRecord(tree.skill_overrides) ? { ...tree.skill_overrides } : {},
    quest_stats: questStats,
    ...(isRecord(tree.jewel_data) ? { jewel_radius_meta: { ...tree.jewel_data } } : {}),
    ...(treeVer !== undefined ? { tree_version: treeVer } : {}),
  };
}

/**
 * Validate all 5 raw WeGame endpoint payloads all-or-nothing and strip all PII.
 */
export function sanitizeWeGameResponses(
  responses: Readonly<Record<string, unknown>>,
): SanitizedWeGameBundle {
  for (const method of WEGAME_METHODS) {
    const data = responses[method];
    if (!isRecord(data)) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `WeGame ${method} returned non-object payload.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const res = isRecord(data.result) ? data.result : null;
    const errCode = res !== null ? readOptionalNumber(res, "error_code") : undefined;
    if (errCode !== 0) {
      const errMsg = res !== null ? (readOptionalString(res, "error_message") ?? "") : "";
      const detail = errMsg.length > 0 ? ` (${errMsg})` : "";
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `WeGame ${method} failed with error_code=${String(errCode)}${detail}; share link may have expired or been made private (aborting without partial build).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }

  const roleResp = responses.GetRoleInfo;
  const equipResp = responses.GetEquipments;
  const treeResp = responses.GetTalentTree;
  const jewelResp = responses.GetJewels;
  const skillResp = responses.GetSkills;

  const roleObj = isRecord(roleResp) ? roleResp.role : undefined;
  const equipList = isRecord(equipResp) ? equipResp.equipments : undefined;
  const treeObj = isRecord(treeResp) ? treeResp.talent_tree : undefined;
  const jewelStr = isRecord(jewelResp) ? jewelResp.jewel_data : undefined;
  const skillList = isRecord(skillResp) ? skillResp.skills : undefined;

  if (
    !isRecord(roleObj) ||
    !Array.isArray(equipList) ||
    !isRecord(treeObj) ||
    typeof jewelStr !== "string" ||
    !Array.isArray(skillList)
  ) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Incomplete WeGame share response across the 5 Profile endpoints (aborting without partial build).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const level = readOptionalNumber(roleObj, "level");
  const className = (readOptionalString(roleObj, "class_name") ?? "").trim();
  if (level === undefined || !Number.isInteger(level) || level < 1 || level > MAX_CHARACTER_LEVEL) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Invalid WeGame character level: ${String(level)}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (className.length === 0) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "WeGame GetRoleInfo is missing role.class_name.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  return {
    format: "wegame",
    version: 1,
    role: { level, class_name: className },
    equipments: equipList.map((it) => sanitizeWeGameItemFields(it)),
    talent_tree: sanitizeWeGameTalentTree(treeObj),
    jewel_data: jewelStr,
    skills: skillList.map((sk) => sanitizeWeGameItemFields(sk)),
  };
}
