// SPDX-License-Identifier: GPL-3.0-only
import type {
  DiagnoseFinding,
  RedTextAffectedDimension,
  RedTextDirectionHint,
  RedTextModEntry,
  RedTextModKind,
  RedTextParseFailure,
  RedTextSourceKind,
  UnsupportedModsAudit,
} from "@pob4agents/schema";
import {
  classifyPatch10ExtraDimensions,
  isPatch10CoreMechanicLine,
  isPatch10TradeOffLine,
  PATCH_1_0_UNTRANSLATED_STAT_RULES,
} from "./red_text_patch10.js";

export const RED_TEXT_CORE_CAP = 3;

export const RED_TEXT_GUARDRAIL_NOTICE =
  "以上红字/未模拟词条未计入 PoB2 面板数值；严禁凭空估算 DPS/EHP 倍率，也严禁在未经用户明确要求时写入 --custom-mods 冒充原生计算。";

export const INACTIVE_NON_SHAMAN_BONDED_SUMMARY =
  "非萨满构筑仅该槽位 Bonded: 附加行未生效（非胸甲 Fox Idol），符文主词条仍正常生效。";

const LEADING_MOD_TAGS_RE = /^(?:\{[^{}]*\}\s*)+/;
const BONDED_PREFIX_RE = /^(?:bonded|羁绊|羈絆|结合|結合)\s*[:：]/i;

const QOL_NOISE_PATTERNS: readonly RegExp[] = [
  /^(?:twice\s+corrupted|mirrored|corrupted|split|sanctified)$/i,
  /^[+-]?\d+(?:\.\d+)?%?\s+(?:increased|reduced|to)\s+light radius$/i,
  /\b(?:gold found|quantity of gold|increased gold|rarity of items found)\b/i,
  /\b(?:pickup radius|item pickup|extra gore|character size|cosmetic|footprints?)\b/i,
  /\b(?:open(?:s|ing)? nearby chests|destructible|pots and barrels)\b/i,
  /\bsells? for much more to vendors\b/i,
];

const ZERO_VALUE_PATTERNS: readonly RegExp[] = [
  /^\+?0(?:\.0+)?%?\s+(?:to|increased|reduced|more|less)\b/i,
  /\badds\s+0(?:\.0+)?\s+to\s+0(?:\.0+)?\b/i,
  /^0(?:\.0+)?%\s+chance\b/i,
];

export const CORE_MECHANIC_VERB_RE =
  /\b(?:instead|counts as|triggers?|cast on|meta|energy(?!\s+shield\b)|converted|gain\b[^\n]{0,40}\bas extra|taken as|before life|cannot die|bonded)\b/i;

export const FOX_IDOL_ENABLER_RE =
  /(?:idols?\s+socketed\s+in\s+this\s+item\s+gain\s+the\s+benefits\s+of\s+their\s+bonded\s+modifiers|镶嵌在该物品上的|鑲嵌在此物品中的)/i;

const DPS_RE =
  /\b(?:damage|critical|crit|attack speed|cast speed|penetrat|exposure|impale|bleed|ignite|poison|shock|chill|freeze|electrocute|armour break|as extra|more damage|trigger|cast on|meta|energy(?!\s+shield\b)|combo|bell|exert|volley|cooldown|lucky)\b/i;
const EHP_RE =
  /\b(?:taken as|before life|cannot die|armour|evasion|energy shield|block|deflect|resistance|max(?:imum)? life|ward|guard|mitigat|less damage taken|reduced damage taken|suppress|stun|ailment)\b/i;
const SUSTAIN_RE =
  /\b(?:recover|leech|regenerat|recoup|life on|mana on|flask|charm|mana cost|life cost|spirit)\b/i;
const DOWNSIDE_RE =
  /\b(?:cannot\s+(?:regenerate|leech|evade|block|crit|deal|gain)|take(?:s)?\s+\d+%?\s+(?:more|increased)\s+damage|less\s+(?:damage|armour|evasion|energy shield|life|recovery)|reduced\s+(?:damage|armour|evasion|energy shield|life|recovery)|lose\s+\d+|enemies?\s+(?:deal|gain|have)\b)\b/i;
const UPSIDE_RE =
  /\b(?:gain\b|more\s+damage|increased\s+damage|adds\s+\d|as extra|penetrat|lucky|recover|leech|regenerat|recoup|cannot die|less damage taken|reduced damage taken|bonded|trigger|cast on)\b/i;

export function normalizeRedTextLine(line: string): string {
  return line.replace(/\s+/g, " ").trim().toLowerCase();
}

export function stripLeadingModTags(line: string): string {
  return line.trim().replace(LEADING_MOD_TAGS_RE, "").trim();
}

export function normalizeBondedLine(line: string): string {
  return normalizeRedTextLine(stripLeadingModTags(line));
}

export function isBondedPrefixedLine(line: string): boolean {
  return BONDED_PREFIX_RE.test(stripLeadingModTags(line));
}

const ASCENDANCY_QOL_DEMOTE_PATTERNS: readonly RegExp[] = [
  /\bremnants?\s+(?:can\s+be\s+collected\s+from\s+\d+%\s+further\s+away|you\s+create\s+reappear\b)/i,
  /\b(?:life\s+flasks?\s+also\s+recover\s+mana|mana\s+flasks?\s+also\s+recover\s+life)\b/i,
  /\b(?:collected\s+from\s+\d+%\s+further\s+away|pickup\s+range|collection\s+range)\b/i,
];

export function isNonCoreAscendancyQolLine(line: string): boolean {
  const trimmed = line.trim();
  if (DPS_RE.test(trimmed) || EHP_RE.test(trimmed)) {
    return false;
  }
  if (classifyPatch10ExtraDimensions(trimmed).some((d) => d === "dps" || d === "ehp")) {
    return false;
  }
  if (CORE_MECHANIC_VERB_RE.test(trimmed) || isPatch10CoreMechanicLine(trimmed)) {
    return false;
  }
  return ASCENDANCY_QOL_DEMOTE_PATTERNS.some((re) => re.test(trimmed));
}

export function isQolNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  return QOL_NOISE_PATTERNS.some((re) => re.test(trimmed));
}

export function isZeroValueRedLine(line: string): boolean {
  const trimmed = line.trim();
  return ZERO_VALUE_PATTERNS.some((re) => re.test(trimmed));
}

export function isCoreMechanicLine(line: string): boolean {
  return CORE_MECHANIC_VERB_RE.test(line) || isPatch10CoreMechanicLine(line);
}

export function isFoxIdolEnablerLine(line: string): boolean {
  return FOX_IDOL_ENABLER_RE.test(line);
}

interface UntranslatedStatRule {
  readonly label: string;
  readonly dimension: RedTextAffectedDimension;
  readonly keywords: readonly string[];
  readonly coOccurrence?: {
    readonly left: readonly string[];
    readonly right: readonly string[];
  };
}

/**
 * Pure linear substring rules (zero regex / zero backtracking) mapping untranslated
 * non-English modifier keywords to suspected affected PoB2 panel stat directions.
 */
const UNTRANSLATED_STAT_RULES: readonly UntranslatedStatRule[] = [
  {
    label: "抗性",
    dimension: "ehp",
    keywords: [
      "抗性",
      "全抗",
      "元素抗",
      "混沌抗",
      "火焰抗",
      "冰霜抗",
      "冰冷抗",
      "闪电抗",
      "閃電抗",
      "resistance",
    ],
  },
  {
    label: "生命",
    dimension: "ehp",
    keywords: ["生命", "血量", "maximum life"],
  },
  {
    label: "能量护盾",
    dimension: "ehp",
    keywords: ["能量护盾", "能量護盾", "护盾", "護盾", "energy shield"],
  },
  {
    label: "护甲",
    dimension: "ehp",
    keywords: ["护甲", "護甲", "armour"],
  },
  {
    label: "闪避",
    dimension: "ehp",
    keywords: ["闪避", "閃避", "evasion"],
  },
  {
    label: "属性",
    dimension: "mechanics",
    keywords: [
      "属性",
      "屬性",
      "能力值",
      "力量",
      "敏捷",
      "智慧",
      "attribute",
      "strength",
      "dexterity",
      "intelligence",
    ],
  },
  {
    label: "精魂",
    dimension: "sustain",
    keywords: ["精魂", "灵魂", "靈魂", "spirit"],
  },
  {
    label: "魔力",
    dimension: "sustain",
    keywords: ["魔力", "法力", "mana"],
  },
  {
    label: "伤害",
    dimension: "dps",
    keywords: [
      "伤害",
      "傷害",
      "点伤",
      "點傷",
      "穿透",
      "曝晒",
      "曝曬",
      "附加物理",
      "附加火焰",
      "附加冰霜",
      "附加冰冷",
      "附加闪电",
      "附加閃電",
      "附加混沌",
      "附加元素",
      "额外物理",
      "额外火焰",
      "额外冰霜",
      "额外冰冷",
      "额外闪电",
      "额外混沌",
      "额外元素",
      "額外物理",
      "額外火焰",
      "額外冰霜",
      "額外冰冷",
      "額外闪电",
      "額外閃電",
      "額外混沌",
      "額外元素",
      "damage",
    ],
  },
  {
    label: "暴击",
    dimension: "dps",
    keywords: ["暴击", "暴擊", "爆击", "爆擊", "critical", "crit"],
  },
  {
    label: "速度",
    dimension: "dps",
    keywords: [
      "攻击速度",
      "攻擊速度",
      "攻速",
      "施法速度",
      "施法",
      "技能速度",
      "attack speed",
      "cast speed",
      "skill speed",
    ],
  },
  {
    label: "移动",
    dimension: "mechanics",
    keywords: ["移动", "移動", "movement speed"],
  },
  {
    label: "异常状态",
    dimension: "mechanics",
    keywords: [
      "异常状态",
      "異常狀態",
      "冰冻",
      "冰凍",
      "冰缓",
      "冰緩",
      "感电",
      "感電",
      "点燃",
      "點燃",
      "流血",
      "中毒",
      "触电",
      "觸電",
      "ailment",
      "freeze",
      "shock",
      "ignite",
      "bleed",
      "poison",
      "electrocute",
    ],
  },
  {
    label: "格挡/偏斜",
    dimension: "ehp",
    keywords: ["格挡", "格擋", "偏斜", "block", "deflect"],
  },
  {
    label: "回复/偷取",
    dimension: "sustain",
    keywords: ["护盾充能", "護盾充能", "秒回", "再生", "偷取", "吸取", "recover", "leech", "regen"],
    coOccurrence: {
      left: ["回复", "恢复", "回復", "恢復"],
      right: ["生命", "魔力", "法力", "能量护盾", "能量護盾", "血", "蓝", "藍"],
    },
  },
  {
    label: "药剂",
    dimension: "mechanics",
    keywords: ["药剂", "藥劑", "flask"],
  },
  {
    label: "技能等级",
    dimension: "mechanics",
    keywords: [
      "技能石等级",
      "技能石等級",
      "技能等级",
      "技能等級",
      "宝石等级",
      "寶石等級",
      "gem level",
      "level of all",
    ],
  },
  {
    label: "天赋/范围",
    dimension: "mechanics",
    keywords: ["天赋", "天賦", "范围内", "範圍內", "配置"],
  },
];

function matchesUntranslatedRule(loweredLine: string, rule: UntranslatedStatRule): boolean {
  for (const kw of rule.keywords) {
    if (loweredLine.includes(kw)) {
      return true;
    }
  }
  if (rule.coOccurrence !== undefined) {
    const hasLeft = rule.coOccurrence.left.some((kw) => loweredLine.includes(kw));
    if (hasLeft && rule.coOccurrence.right.some((kw) => loweredLine.includes(kw))) {
      return true;
    }
  }
  return false;
}

export function classifyUntranslatedStatDirections(lines: readonly string[]): {
  readonly labels: readonly string[];
  readonly dimensions: readonly RedTextAffectedDimension[];
} {
  const labels: string[] = [];
  const dimSet = new Set<RedTextAffectedDimension>();
  const lowered = lines.map((ln) => ln.toLowerCase());
  const allRules: readonly UntranslatedStatRule[] = [
    ...UNTRANSLATED_STAT_RULES,
    ...PATCH_1_0_UNTRANSLATED_STAT_RULES,
  ];
  for (const rule of allRules) {
    let matched = false;
    for (const ln of lowered) {
      if (matchesUntranslatedRule(ln, rule)) {
        matched = true;
        break;
      }
    }
    if (matched) {
      labels.push(rule.label);
      dimSet.add(rule.dimension);
    }
  }
  const dimensions: RedTextAffectedDimension[] = [];
  for (const d of ["dps", "ehp", "sustain", "mechanics"] as const) {
    if (dimSet.has(d)) {
      dimensions.push(d);
    }
  }
  if (dimensions.length === 0) {
    dimensions.push("mechanics");
  }
  return { labels, dimensions };
}

export function classifyAffectedDimensions(
  line: string,
  kind: RedTextModKind,
  untranslatedLines?: readonly string[],
): readonly RedTextAffectedDimension[] {
  if (kind === "invalid_custom_mod") {
    return ["config_error"];
  }
  if (kind === "untranslated_item") {
    const srcLines =
      untranslatedLines !== undefined && untranslatedLines.length > 0 ? untranslatedLines : [line];
    return classifyUntranslatedStatDirections(srcLines).dimensions;
  }
  const dimSet = new Set<RedTextAffectedDimension>();
  if (DPS_RE.test(line)) {
    dimSet.add("dps");
  }
  if (EHP_RE.test(line)) {
    dimSet.add("ehp");
  }
  if (SUSTAIN_RE.test(line)) {
    dimSet.add("sustain");
  }
  for (const extraDim of classifyPatch10ExtraDimensions(line)) {
    dimSet.add(extraDim);
  }
  if (
    dimSet.size === 0 ||
    isCoreMechanicLine(line) ||
    kind === "unsimulated_mechanic" ||
    kind === "cookbook_gate"
  ) {
    dimSet.add("mechanics");
  }
  const dims: RedTextAffectedDimension[] = [];
  for (const d of ["dps", "ehp", "sustain", "mechanics"] as const) {
    if (dimSet.has(d)) {
      dims.push(d);
    }
  }
  return dims;
}

export function classifyDirectionHint(line: string, kind: RedTextModKind): RedTextDirectionHint {
  if (kind === "invalid_custom_mod" || kind === "cookbook_gate") {
    return "uncertain";
  }
  if (kind === "untranslated_item" || kind === "unsimulated_mechanic") {
    return "likely_understated";
  }
  if (isPatch10TradeOffLine(line)) {
    return "uncertain";
  }
  const hasDown = DOWNSIDE_RE.test(line);
  const hasUp = UPSIDE_RE.test(line);
  if (hasDown && !hasUp) {
    return "likely_overstated";
  }
  if (
    hasUp &&
    !hasDown &&
    !/\b(?:instead|counts as|converted|taken as|before life)\b/i.test(line)
  ) {
    return "likely_understated";
  }
  return "uncertain";
}

export function describeImpactSummary(
  kind: RedTextModKind,
  sourceKind: RedTextSourceKind,
  dimensions: readonly RedTextAffectedDimension[],
  direction: RedTextDirectionHint,
  untranslatedCount?: number,
  suspectedAffectedStats?: readonly string[],
): string {
  if (kind === "invalid_custom_mod") {
    return "Configuration 自定义词条语法无法被 PoB2 解析，当前完全未生效，请修正语法或删除该行。";
  }
  if (kind === "untranslated_item") {
    const cnt = untranslatedCount ?? 1;
    const dirSuffix =
      suspectedAffectedStats !== undefined && suspectedAffectedStats.length > 0
        ? `（疑似影响：${suspectedAffectedStats.join("、")}）`
        : "";
    return `当前面板数值可能因 ${cnt} 条未翻译词条被低估${dirSuffix}；PoB2 英文解析器未计算，请切换英文导出或人工核对原词条。`;
  }
  const dimText = dimensions
    .map((d) => {
      switch (d) {
        case "dps":
          return "输出";
        case "ehp":
          return "生存/承伤";
        case "sustain":
          return "回复/资源";
        case "config_error":
          return "配置";
        default:
          return "机制联动";
      }
    })
    .join("、");
  const dirText =
    direction === "likely_understated"
      ? "面板可能偏低"
      : direction === "likely_overstated"
        ? "面板可能偏高（未计入负面代价）"
        : "面板偏差方向取决于实战条件";
  if (kind === "cookbook_gate") {
    return `命中已核验 Cookbook 硬确认机制（涉及${dimText}），优化前请先向玩家确认实战触发条件。`;
  }
  if (kind === "unsimulated_mechanic") {
    return `该${sourceKind === "skill_loop" ? "技能循环" : "局部魔偶 Bonded 机制"}未被 PoB2 原生模拟，影响${dimText}，${dirText}。`;
  }
  return `PoB2 未解析该词条，涉及${dimText}，${dirText}。`;
}

export function makeRedTextEntry(opts: {
  readonly kind: RedTextModKind;
  readonly tier: RedTextModEntry["tier"];
  readonly sourceKind: RedTextSourceKind;
  readonly sourceName: string;
  readonly sourceNameZh?: string | undefined;
  readonly line: string;
  readonly slot?: string;
  readonly nodeId?: number;
  readonly weaponSet?: 1 | 2 | 3 | null;
  readonly inWeaponSetActive?: boolean;
  readonly untranslatedLineCount?: number;
  readonly untranslatedLines?: readonly string[];
  readonly parseFailure?: RedTextParseFailure;
  readonly extraFragment?: string;
  readonly demotedFromCore?: boolean;
  readonly directionHintOverride?: RedTextDirectionHint;
  readonly impactSummaryOverride?: string;
  readonly cookbookSlug?: string | undefined;
  readonly gateQuestion?: string | undefined;
  readonly gateQuestionZh?: string | undefined;
}): RedTextModEntry {
  const suspectedStats =
    opts.kind === "untranslated_item"
      ? classifyUntranslatedStatDirections(
          opts.untranslatedLines !== undefined && opts.untranslatedLines.length > 0
            ? opts.untranslatedLines
            : [opts.line],
        ).labels
      : [];
  const affectedDimensions = classifyAffectedDimensions(
    opts.line,
    opts.kind,
    opts.untranslatedLines,
  );
  const directionHint = opts.directionHintOverride ?? classifyDirectionHint(opts.line, opts.kind);
  const impactSummary =
    opts.impactSummaryOverride ??
    describeImpactSummary(
      opts.kind,
      opts.sourceKind,
      affectedDimensions,
      directionHint,
      opts.untranslatedLineCount,
      suspectedStats,
    );
  const sourceNameZh = opts.sourceNameZh?.trim();
  return {
    kind: opts.kind,
    tier: opts.tier,
    sourceKind: opts.sourceKind,
    ...(opts.slot ? { slot: opts.slot } : {}),
    ...(opts.nodeId !== undefined && opts.nodeId > 0 ? { nodeId: opts.nodeId } : {}),
    sourceName: opts.sourceName,
    ...(sourceNameZh !== undefined && sourceNameZh.length > 0 ? { sourceNameZh } : {}),
    ...(opts.weaponSet !== undefined ? { weaponSet: opts.weaponSet } : {}),
    ...(opts.inWeaponSetActive !== undefined ? { inWeaponSetActive: opts.inWeaponSetActive } : {}),
    line: opts.line,
    ...(opts.untranslatedLineCount !== undefined
      ? { untranslatedLineCount: opts.untranslatedLineCount }
      : {}),
    ...(suspectedStats.length > 0 ? { suspectedAffectedStats: suspectedStats } : {}),
    ...(opts.parseFailure !== undefined ? { parseFailure: opts.parseFailure } : {}),
    ...(opts.extraFragment ? { extraFragment: opts.extraFragment } : {}),
    ...(opts.demotedFromCore === true ? { demotedFromCore: true } : {}),
    affectedDimensions,
    directionHint,
    impactSummary,
    ...(opts.cookbookSlug !== undefined && opts.cookbookSlug.trim().length > 0
      ? { cookbookSlug: opts.cookbookSlug.trim() }
      : {}),
    ...(opts.gateQuestion !== undefined && opts.gateQuestion.trim().length > 0
      ? { gateQuestion: opts.gateQuestion.trim() }
      : {}),
    ...(opts.gateQuestionZh !== undefined && opts.gateQuestionZh.trim().length > 0
      ? { gateQuestionZh: opts.gateQuestionZh.trim() }
      : {}),
  };
}

export function buildRedTextSummaryFinding(
  unsupportedMods: UnsupportedModsAudit,
): DiagnoseFinding | null {
  const coreCount = unsupportedMods.coreSuspects.length;
  const impactfulCount = unsupportedMods.impactful.length;
  if (coreCount === 0 && impactfulCount === 0) {
    return null;
  }
  const isUnsimulatedKind = (kind: RedTextModKind): boolean =>
    kind === "unsimulated_mechanic" || kind === "cookbook_gate";
  const hasUnsimulated =
    unsupportedMods.coreSuspects.some((e) => isUnsimulatedKind(e.kind)) ||
    unsupportedMods.impactful.some((e) => isUnsimulatedKind(e.kind));
  const gatePart =
    unsupportedMods.gate.gateKey !== null ? `, gateKey=${unsupportedMods.gate.gateKey}` : "";
  return {
    category: "red_text_summary",
    severity: coreCount > 0 ? "warning" : "advisory",
    code: hasUnsimulated ? "POE2-UNSIMULATED-R06" : "POE2-RED-TEXT-SUMMARY",
    message: `Detected ${coreCount} core suspect and ${impactfulCount} impactful PoB2 red-text / unsimulated modifier(s) (${unsupportedMods.lowRelevanceCount} low-relevance${gatePart}); inspect audit.unsupportedMods before optimizing.`,
    details: {
      coreCount,
      impactfulCount,
      lowRelevanceCount: unsupportedMods.lowRelevanceCount,
      gateKey: unsupportedMods.gate.gateKey,
      required: unsupportedMods.gate.required,
    },
  };
}

export function buildConfirmPrompts(
  coreSuspects: readonly RedTextModEntry[],
  lang?: string | undefined,
): readonly string[] {
  if (coreSuspects.length === 0) {
    return [];
  }
  const preferEn = lang?.trim().toLowerCase().startsWith("en") === true;
  const prompts: string[] = [];
  const nonCookbookLabels: string[] = [];
  for (const entry of coreSuspects) {
    const q = preferEn
      ? (entry.gateQuestion ?? entry.gateQuestionZh)
      : (entry.gateQuestionZh ?? entry.gateQuestion);
    if (q !== undefined && q.trim().length > 0) {
      prompts.push(q.trim());
    } else {
      const displayName = entry.sourceNameZh?.trim() || entry.sourceName;
      nonCookbookLabels.push(entry.slot ? `${entry.slot}（${displayName}）` : displayName);
    }
  }
  if (nonCookbookLabels.length > 0) {
    prompts.push(
      `请确认 ${nonCookbookLabels.join("、")} 的红字/未模拟机制在实战中如何触发，以及哪些槽位或关键天赋在优化时必须锁死保护。`,
    );
  }
  prompts.push("确认触发条件与保护范围后，是否继续按约束执行优化、换装或市集推荐？");
  return prompts;
}
