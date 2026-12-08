// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import type { DiagnoseFinding, UnsupportedModsAudit } from "@pob4agents/schema";
import { readRecord, readRecordArray } from "../worker_adapter.js";
import { normalizeGemLookupKey } from "./quality_breakpoints.js";

type Patch10MigrationStatus = "deleted_on_login" | "converted" | "unobtainable" | "reworked";

interface Patch10GemMigrationSpec {
  readonly status: Patch10MigrationStatus;
  readonly code:
    | "patch_1_0_volatility_removed"
    | "patch_1_0_support_converted"
    | "patch_1_0_support_removed"
    | "patch_1_0_support_reworked";
  readonly severity: "warning" | "advisory";
  readonly replacement?: string | undefined;
  readonly note: string;
}

const VOLATILITY_WORD_RE = /\bvolatility\b/i;
const VOLATILITY_VAR_RE = /volatility/i;

const DELETED_VOLATILITY_SPEC: Patch10GemMigrationSpec = {
  status: "deleted_on_login",
  code: "patch_1_0_volatility_removed",
  severity: "warning",
  note: "PoE2 1.0 已彻底移除 Volatility（不稳定）机制与相关辅助（登录时自动删除），请规划替代增伤/循环方案。",
};

const PENETRATION_CONVERTED_SPEC: Patch10GemMigrationSpec = {
  status: "converted",
  code: "patch_1_0_support_converted",
  severity: "advisory",
  replacement: "Elemental Penetration",
  note: "PoE2 1.0 已停产单元素穿透辅助，存量宝石自动并入新辅助 `Elemental Penetration`。",
};

const ARMOUR_BREAK_MIGRATED_SPEC: Patch10GemMigrationSpec = {
  status: "converted",
  code: "patch_1_0_support_converted",
  severity: "advisory",
  replacement: "Break Endurance",
  note: "PoE2 1.0 已停产旧 `Armour Break I-III` 辅助，存量宝石改为与 `Break Endurance` 相同效果及同族互斥。",
};

const BRUTALITY_REWORK_SPEC: Patch10GemMigrationSpec = {
  status: "reworked",
  code: "patch_1_0_support_reworked",
  severity: "advisory",
  note: "PoE2 1.0 已重做 `Brutality I-II`（改为 Gain 25%/30% Extra Physical + 50% less Elemental，不再禁止混沌伤害），`Brutality III` 更名为 `Pure Brutality` 且移除无视物理减伤。",
};

function makeUnobtainableSpec(familyNote: string): Patch10GemMigrationSpec {
  return {
    status: "unobtainable",
    code: "patch_1_0_support_removed",
    severity: "advisory",
    note: `PoE2 1.0 已停产该宝石（${familyNote}），1.0 新赛季构筑不可再依赖获取。`,
  };
}

/**
 * Exact normalized gem-name lookup map grounded in official PoE2 1.0 EN Patch Notes
 * (Skill Changes & Support Gem Changes). Uses `Map` for prototype-chain safety.
 */
const PATCH_1_0_MIGRATION_GEMS = new Map<string, Patch10GemMigrationSpec>([
  // Deleted on login (Volatility purge)
  ["volatility", DELETED_VOLATILITY_SPEC],
  ["catharsis", DELETED_VOLATILITY_SPEC],

  // Single-element Penetration merged into Elemental Penetration
  ["cold penetration", PENETRATION_CONVERTED_SPEC],
  ["fire penetration", PENETRATION_CONVERTED_SPEC],
  ["lightning penetration", PENETRATION_CONVERTED_SPEC],
  ["lighting penetration", PENETRATION_CONVERTED_SPEC],
  [
    "fire penetration ii",
    makeUnobtainableSpec("Fire Penetration II 已停产，单元素穿透并入 Elemental Penetration"),
  ],

  // Armour Break I-III -> Break Endurance family
  ["armour break", ARMOUR_BREAK_MIGRATED_SPEC],
  ["armour break i", ARMOUR_BREAK_MIGRATED_SPEC],
  ["armour break ii", ARMOUR_BREAK_MIGRATED_SPEC],
  ["armour break iii", ARMOUR_BREAK_MIGRATED_SPEC],

  // Poison I-III / Bleed I-IV / Incision / Crit supports purged
  ["poison", makeUnobtainableSpec("旧 Poison I-III 辅助族已清退")],
  ["poison i", makeUnobtainableSpec("旧 Poison I-III 辅助族已清退")],
  ["poison ii", makeUnobtainableSpec("旧 Poison I-III 辅助族已清退")],
  ["poison iii", makeUnobtainableSpec("旧 Poison I-III 辅助族已清退")],
  ["bleed", makeUnobtainableSpec("旧 Bleed I-IV 辅助族已清退")],
  ["bleed i", makeUnobtainableSpec("旧 Bleed I-IV 辅助族已清退")],
  ["bleed ii", makeUnobtainableSpec("旧 Bleed I-IV 辅助族已清退")],
  ["bleed iii", makeUnobtainableSpec("旧 Bleed I-IV 辅助族已清退")],
  ["bleed iv", makeUnobtainableSpec("旧 Bleed I-IV 辅助族已清退")],
  ["incision", makeUnobtainableSpec("Incision 辅助与天赋来源已清退")],
  ["inexorable critical", makeUnobtainableSpec("旧 Inexorable Critical I-II 辅助族已清退")],
  ["inexorable critical i", makeUnobtainableSpec("旧 Inexorable Critical I-II 辅助族已清退")],
  ["inexorable critical ii", makeUnobtainableSpec("旧 Inexorable Critical I-II 辅助族已清退")],
  ["pinpoint critical", makeUnobtainableSpec("旧 Pinpoint Critical 辅助已清退")],

  // Brutality I-III major rework
  ["brutality", BRUTALITY_REWORK_SPEC],
  ["brutality i", BRUTALITY_REWORK_SPEC],
  ["brutality ii", BRUTALITY_REWORK_SPEC],
  ["brutality iii", BRUTALITY_REWORK_SPEC],

  // Other confirmed unobtainable supports & skills in 1.0 EN PN
  ["admixture", makeUnobtainableSpec("1.0 辅助大清洗移除")],
  ["alignment i", makeUnobtainableSpec("Alignment I-III 已清退")],
  ["alignment ii", makeUnobtainableSpec("Alignment I-III 已清退")],
  ["alignment iii", makeUnobtainableSpec("Alignment I-III 已清退")],
  ["barbs iii", makeUnobtainableSpec("Barbs III 已清退")],
  ["blindside", makeUnobtainableSpec("Blindside 已清退")],
  ["bounty ii", makeUnobtainableSpec("Bounty II 已清退")],
  ["branching fissures", makeUnobtainableSpec("Branching Fissures 已清退")],
  ["brutus' brain", makeUnobtainableSpec("Brutus' Brain 已清退")],
  ["catha's brilliance", makeUnobtainableSpec("Catha's Brilliance 已清退")],
  ["commiserate", makeUnobtainableSpec("Commiserate 已清退")],
  ["crackling barrier", makeUnobtainableSpec("Crackling Barrier 已清退")],
  ["excise", makeUnobtainableSpec("Excise 已清退")],
  ["execrate", makeUnobtainableSpec("Execrate 已清退")],
  ["overreach", makeUnobtainableSpec("Overreach 已清退")],
  ["persistent ground iii", makeUnobtainableSpec("Persistent Ground III 已清退")],
  ["pin ii", makeUnobtainableSpec("Pin II-III 已清退，仅保留 Pin")],
  ["pin iii", makeUnobtainableSpec("Pin II-III 已清退，仅保留 Pin")],
  ["practical magic ii", makeUnobtainableSpec("Practical Magic II 已清退")],
  ["projectile acceleration iii", makeUnobtainableSpec("Projectile Acceleration III 已清退")],
  ["reinforced totems i", makeUnobtainableSpec("Reinforced Totems I-II 已清退")],
  ["reinforced totems ii", makeUnobtainableSpec("Reinforced Totems I-II 已清退")],
  ["remnant potency iii", makeUnobtainableSpec("Remnant Potency III 已清退")],
  ["rending apex", makeUnobtainableSpec("Rending Apex 已清退")],
  ["syzygy", makeUnobtainableSpec("Syzygy 已清退")],
  ["upwelling i", makeUnobtainableSpec("Upwelling I-II 已清退")],
  ["upwelling ii", makeUnobtainableSpec("Upwelling I-II 已清退")],
  ["urgent totems iii", makeUnobtainableSpec("Urgent Totems III 已清退")],
  ["refutation", makeUnobtainableSpec("Kalguuran 技能 Refutation 已不可获取")],
]);

export interface Patch10MigrationItemInput {
  readonly slotName: string;
  readonly itemName: string;
  readonly rawText: string;
}

export interface Patch10MigrationAuditInput {
  readonly skillGroups?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly equippedItems?: readonly Patch10MigrationItemInput[] | undefined;
  readonly configPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly unsupportedMods?: UnsupportedModsAudit | undefined;
}

function sanitizeSnippet(raw: string, maxLen = 120): string {
  return raw
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function isTruthyConfigValue(val: unknown): boolean {
  return (
    val === true ||
    (typeof val === "number" && Number.isFinite(val) && val !== 0) ||
    (typeof val === "string" && val.trim().length > 0 && val !== "None")
  );
}

/**
 * Non-destructive PoE2 1.0 migration audit.
 * Emits findings ONLY when Volatility or 1.0-removed/converted/reworked supports
 * are explicitly detected in the build, keeping clean 0.5.5 builds unaffected.
 */
export function buildPatch10MigrationFindings(
  input: Patch10MigrationAuditInput,
): readonly DiagnoseFinding[] {
  const findings: DiagnoseFinding[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (dedupKey: string, finding: DiagnoseFinding): void => {
    if (seenKeys.has(dedupKey)) {
      return;
    }
    seenKeys.add(dedupKey);
    findings.push(finding);
  };

  // 1. Scan enabled skill gems & supports
  const skillGroups = input.skillGroups ?? [];
  for (let gi = 0; gi < skillGroups.length; gi += 1) {
    const grp = skillGroups[gi];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const groupLabel = readStringOr(grp, "label") || `Group #${gi + 1}`;
    const g1 = readRecordArray(grp, "gems");
    const gems = g1.length > 0 ? g1 : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const gemName = (readStringOr(gem, "nameSpec") || readStringOr(gem, "name")).trim();
      if (gemName.length === 0) {
        continue;
      }
      const norm = normalizeGemLookupKey(gemName);
      const spec = PATCH_1_0_MIGRATION_GEMS.get(norm);
      if (spec === undefined) {
        continue;
      }
      pushUnique(`gem:${gi + 1}:${norm}`, {
        category: "patch_1_0_migration",
        severity: spec.severity,
        code: spec.code,
        message: `[PoE2 1.0 迁移提示] 技能组 #${gi + 1}（${groupLabel}）中的 \`${gemName}\`：${spec.note}`,
        details: {
          source: "skill_gem",
          gemName,
          groupIndex: gi + 1,
          groupLabel,
          status: spec.status,
          ...(spec.replacement !== undefined ? { replacement: spec.replacement } : {}),
        },
      });
    }
  }

  // 2. Scan equipped item text for removed Volatility mechanic
  for (const item of input.equippedItems ?? []) {
    if (item.rawText.length === 0 || !VOLATILITY_WORD_RE.test(item.rawText)) {
      continue;
    }
    const matchedLine =
      item.rawText
        .split(/\r?\n/)
        .map((ln) => ln.trim())
        .find((ln) => VOLATILITY_WORD_RE.test(ln)) ?? "Volatility";
    pushUnique(`item_vol:${item.slotName.toLowerCase()}:${item.itemName.toLowerCase()}`, {
      category: "patch_1_0_migration",
      severity: "warning",
      code: "patch_1_0_volatility_removed",
      message: `[PoE2 1.0 迁移提示] 装备槽位 ${item.slotName}（${item.itemName}）含已于 1.0 移除的 Volatility 词条（\`${sanitizeSnippet(matchedLine)}\`）：${DELETED_VOLATILITY_SPEC.note}`,
      details: {
        source: "equipped_item",
        slotName: item.slotName,
        itemName: item.itemName,
        status: "deleted_on_login",
      },
    });
  }

  // 3. Scan active config vars & customMods for Volatility
  const cfg = input.configPayload;
  if (cfg !== undefined) {
    const checkConfigEntry = (varName: string, val: unknown): void => {
      if (!isTruthyConfigValue(val)) {
        return;
      }
      if (VOLATILITY_VAR_RE.test(varName)) {
        pushUnique(`cfg_vol:${varName.toLowerCase()}`, {
          category: "patch_1_0_migration",
          severity: "warning",
          code: "patch_1_0_volatility_removed",
          message: `[PoE2 1.0 迁移提示] Configuration 开关 \`${varName}\` 引用了 1.0 已移除的 Volatility 增益：${DELETED_VOLATILITY_SPEC.note}`,
          details: {
            source: "config",
            varName,
            status: "deleted_on_login",
          },
        });
      } else if (varName === "customMods" && typeof val === "string") {
        const hasActiveVolatility = val
          .split(/\r?\n/)
          .map((ln) => ln.trim())
          .some(
            (ln) =>
              ln.length > 0 &&
              !ln.startsWith("#") &&
              !ln.startsWith("//") &&
              VOLATILITY_WORD_RE.test(ln),
          );
        if (hasActiveVolatility) {
          pushUnique("cfg_vol:customMods", {
            category: "patch_1_0_migration",
            severity: "warning",
            code: "patch_1_0_volatility_removed",
            message: `[PoE2 1.0 迁移提示] Configuration \`customMods\` 含 1.0 已移除的 Volatility 词条：${DELETED_VOLATILITY_SPEC.note}`,
            details: {
              source: "custom_mods",
              varName: "customMods",
              status: "deleted_on_login",
            },
          });
        }
      }
    };

    for (const [k, v] of Object.entries(readRecord(cfg, "vars"))) {
      checkConfigEntry(k, v);
    }
    for (const [k, v] of Object.entries(readRecord(cfg, "inputs"))) {
      checkConfigEntry(k, v);
    }
    for (const sec of readRecordArray(cfg, "sections")) {
      for (const item of readRecordArray(sec, "items")) {
        const varName = readStringOr(item, "var").trim();
        if (varName.length > 0) {
          checkConfigEntry(varName, item.value);
        }
      }
    }
  }

  // 4. Scan triaged red-text passives/items for Volatility (e.g. legacy Growing Peril / ascendancies)
  if (input.unsupportedMods !== undefined) {
    const allRed = [...input.unsupportedMods.coreSuspects, ...input.unsupportedMods.impactful];
    for (const entry of allRed) {
      if (!VOLATILITY_WORD_RE.test(entry.line)) {
        continue;
      }
      pushUnique(`red_vol:${entry.sourceKind}:${entry.sourceName.toLowerCase()}`, {
        category: "patch_1_0_migration",
        severity: "warning",
        code: "patch_1_0_volatility_removed",
        message: `[PoE2 1.0 迁移提示] ${entry.sourceName} 的词条引用了 1.0 已移除的 Volatility（\`${sanitizeSnippet(entry.line)}\`）：${DELETED_VOLATILITY_SPEC.note}`,
        details: {
          source: entry.sourceKind,
          sourceName: entry.sourceName,
          status: "deleted_on_login",
        },
      });
    }
  }

  return findings;
}
