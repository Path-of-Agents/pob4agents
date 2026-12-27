// SPDX-License-Identifier: GPL-3.0-only
import type {
  AtlasNode,
  AtlasQueryMatch,
  AtlasStore,
  GenesisNode,
  PointCapValidationResult,
  RankAtlasChoicesResult,
  ShortestPathResult,
} from "@pob4agents/atlas";
import type { SupportedLang } from "../../../locale/locale_cfg.js";

function pickName(en: string, cn: string, lang: SupportedLang): string {
  if (lang === "en") return en;
  if (cn.length > 0 && cn !== en) return `${cn} (${en})`;
  return en;
}

function pickStats(
  statsEn: readonly string[],
  statsCn: readonly string[],
  lang: SupportedLang,
): readonly string[] {
  if (lang === "en") return statsEn;
  if (statsCn.length === 0) return statsEn;
  return statsEn.map((enLine, idx) => {
    const cnLine = statsCn[idx] ?? "";
    return cnLine.length > 0 ? cnLine : enLine;
  });
}

export interface InspectNodeEnrichment {
  readonly shortestPointsFromRoot?: number | undefined;
  readonly neighbors?:
    | readonly { readonly id: number; readonly nameEn: string; readonly nameCn: string }[]
    | undefined;
  readonly variants?:
    | readonly {
        readonly effectId: number;
        readonly statsEn: readonly string[];
        readonly statsCn: readonly string[];
      }[]
    | undefined;
}

function appendWarningsSection(
  lines: string[],
  warnings: readonly string[] | undefined,
  lang: SupportedLang,
): void {
  if (warnings === undefined || warnings.length === 0) return;
  lines.push("", lang === "en" ? "### Warnings" : "### 提示与告警");
  for (const w of warnings) {
    lines.push(`- ${w}`);
  }
}

export function formatAtlasInspectNodeText(
  match: AtlasQueryMatch,
  enrichment: InspectNodeEnrichment,
  lang: SupportedLang,
  warnings?: readonly string[],
): string {
  const lines: string[] = [];
  const label = pickName(match.nameEn, match.nameCn, lang);
  lines.push(`## [${match.id}] ${label}`);
  const metaParts = [
    lang === "en" ? `Tree: ${match.tree}` : `树: ${match.tree}`,
    lang === "en" ? `Group: ${match.subtreeOrBranch}` : `子树/分支: ${match.subtreeOrBranch}`,
    lang === "en" ? `Kind: ${match.kind}` : `类型: ${match.kind}`,
  ];
  if (enrichment.shortestPointsFromRoot !== undefined) {
    metaParts.push(
      lang === "en"
        ? `Min points from start: ${enrichment.shortestPointsFromRoot}`
        : `起点最短点数: ${enrichment.shortestPointsFromRoot}`,
    );
  }
  lines.push(metaParts.join(" | "));

  const stats = pickStats(match.statsEn, match.statsCn, lang);
  if (stats.length > 0) {
    lines.push("", lang === "en" ? "### Modifiers" : "### 词缀");
    for (const s of stats) {
      lines.push(`- ${s}`);
    }
  }

  if (enrichment.variants !== undefined && enrichment.variants.length > 0) {
    lines.push(
      "",
      lang === "en"
        ? `### Multi-Choice Variants (${enrichment.variants.length})`
        : `### 多选变体（共 ${enrichment.variants.length} 项）`,
    );
    for (let i = 0; i < enrichment.variants.length; i += 1) {
      const v = enrichment.variants[i];
      if (v === undefined) continue;
      const vStats = pickStats(v.statsEn, v.statsCn, lang);
      lines.push(`${i + 1}. [effect:${v.effectId}] ${vStats.join("；")}`);
    }
  }

  if (enrichment.neighbors !== undefined && enrichment.neighbors.length > 0) {
    const nbText = enrichment.neighbors
      .map((nb) => `[${nb.id}] ${pickName(nb.nameEn, nb.nameCn, lang)}`)
      .join(", ");
    lines.push("", `${lang === "en" ? "Neighbors" : "邻接节点"}: ${nbText}`);
  }
  appendWarningsSection(lines, warnings, lang);
  return lines.join("\n");
}

export function formatAtlasInspectSearchText(
  query: string,
  matches: readonly AtlasQueryMatch[],
  lang: SupportedLang,
  warnings?: readonly string[],
): string {
  if (matches.length === 0) {
    const lines = [
      lang === "en"
        ? `No Atlas/Genesis/Masters nodes matched '${query}'.`
        : `未在 565 个终局天赋节点中匹配到「${query}」。`,
    ];
    appendWarningsSection(lines, warnings, lang);
    return lines.join("\n");
  }
  const lines: string[] = [
    lang === "en"
      ? `## Atlas Inspect: '${query}' (${matches.length} match${matches.length === 1 ? "" : "es"})`
      : `## 异界天赋检索：「${query}」（命中 ${matches.length} 项）`,
  ];
  for (const m of matches) {
    const label = pickName(m.nameEn, m.nameCn, lang);
    const varTag = m.variantCount > 0 ? ` [${m.variantCount}选1]` : "";
    const firstStat = pickStats(m.statsEn, m.statsCn, lang)[0] ?? "";
    lines.push(
      `- [${m.id}] ${label} (${m.tree}/${m.subtreeOrBranch}, ${m.kind}${varTag})${firstStat ? ` — ${firstStat}` : ""}`,
    );
  }
  appendWarningsSection(lines, warnings, lang);
  return lines.join("\n");
}

export function formatAtlasInspectUrlText(params: {
  readonly treeType: "atlas" | "genesis";
  readonly nodeIds: readonly number[];
  readonly variantSelections: ReadonlyMap<number, number>;
  readonly caps: PointCapValidationResult;
  readonly store: AtlasStore;
  readonly lang: SupportedLang;
  readonly warnings?: readonly string[] | undefined;
}): string {
  const { treeType, nodeIds, variantSelections, caps, store, lang, warnings } = params;
  const lines: string[] = [
    lang === "en"
      ? `## Decoded poe2db ${treeType} URL (${caps.totalSpent}/${caps.totalMax} pts, ok=${String(caps.ok)})`
      : `## 已解码 poe2db ${treeType === "atlas" ? "异界树" : "创生之树"} 分享链接（已投 ${caps.totalSpent}/${caps.totalMax} 点，校验=${caps.ok ? "通过" : "超限"}）`,
  ];
  for (const entry of caps.entries) {
    const hasBonus = entry.bonusBreakdown !== undefined && entry.bonusBreakdown.length > 0;
    if (entry.spent === 0 && !entry.exceeded && !hasBonus) continue;
    const bonus = hasBonus ? ` [${entry.bonusBreakdown?.join(", ") ?? ""}]` : "";
    lines.push(
      `- ${entry.id}: ${entry.spent}/${entry.maxPoints}${entry.exceeded ? " [EXCEEDED]" : ""}${bonus}`,
    );
  }
  if (caps.violations.length > 0) {
    lines.push("", lang === "en" ? "### Cap Violations" : "### 点数上限告警");
    for (const v of caps.violations) {
      lines.push(`- ${v}`);
    }
  }
  if (variantSelections.size > 0) {
    lines.push("", lang === "en" ? "### Selected Variants" : "### 已选多选变体");
    for (const [nid, effId] of variantSelections.entries()) {
      const node = store.atlasById.get(nid);
      const label = node !== undefined ? pickName(node.nameEn, node.nameCn, lang) : String(nid);
      const variant = node?.variants?.find((v) => v.effectId === effId);
      const vText =
        variant !== undefined
          ? pickStats(variant.statsEn, variant.statsCn, lang).join("；")
          : `effect:${effId}`;
      lines.push(`- [${nid}] ${label} -> [${effId}] ${vText}`);
    }
  }
  const notableLines: string[] = [];
  for (const nid of nodeIds) {
    const n: AtlasNode | GenesisNode | undefined =
      treeType === "atlas" ? store.atlasById.get(nid) : store.genesisById.get(nid);
    if (n !== undefined && (n.kind === "keystone" || n.kind === "notable")) {
      notableLines.push(`[${n.id}] ${pickName(n.nameEn, n.nameCn, lang)}`);
    }
  }
  if (notableLines.length > 0) {
    lines.push(
      "",
      `${lang === "en" ? "Allocated Notables/Keystones" : "已点核心/关键节点"} (${notableLines.length}): ${notableLines.join(", ")}`,
    );
  }
  appendWarningsSection(lines, warnings, lang);
  return lines.join("\n");
}

export function formatAtlasChoicesText(
  result: RankAtlasChoicesResult,
  divineRateEx: number | null,
  lang: SupportedLang,
): string {
  const divStr =
    divineRateEx !== null
      ? `1D = ${divineRateEx}E`
      : lang === "en"
        ? "Div rate unavailable"
        : "神圣石汇率缺失";
  const lines: string[] = [
    lang === "en"
      ? `## Atlas Multi-Choice Live Ranking (${result.realm}, ${result.league}, ${divStr}) — ${result.nodes.length}/${result.totalVariantNodesInAtlas} nodes`
      : `## 异界多选节点实时物价排行（${result.realm === "cn" ? "国服" : "国际服"} / ${result.league} / ${divStr}）— 共展示 ${result.nodes.length}/${result.totalVariantNodesInAtlas} 个多选节点`,
  ];

  for (const node of result.nodes) {
    const label = pickName(node.nameEn, node.nameCn, lang);
    lines.push("", `### [${node.nodeId}] ${label} (${node.subtree}, ${node.mode})`);
    lines.push(lang === "en" ? node.summaryEn : node.summaryCn);
    for (const opt of node.options) {
      const optStats = pickStats(opt.statsEn, opt.statsCn, lang).join("；");
      const recTag =
        opt.effectId === node.recommendedEffectId ? (lang === "en" ? " [REC]" : " [推荐]") : "";
      const pitTag = opt.pitfall ? (lang === "en" ? " [AVOID]" : " [避坑红牌]") : "";
      const specificLowTag = opt.linkedQuotes.find(
        (q) => q.lowConfidenceTag !== undefined && q.lowConfidenceTag.length > 0,
      )?.lowConfidenceTag;
      const lowTag = opt.lowConfidence
        ? ` ${specificLowTag ?? (lang === "en" ? "[LOW-CONF]" : "[低置信]")}`
        : "";
      lines.push(
        `${opt.rank}. [effect:${opt.effectId}]${recTag}${pitTag}${lowTag} ${optStats} => ${opt.scoreLabel}`,
      );
      if (opt.pitfallReason !== undefined) {
        const cleanReason = opt.pitfallReason.replace(/^\[避坑红牌\]\s*/, "");
        lines.push(`   - ${cleanReason}`);
      }
      if (opt.missingKeys.length > 0) {
        lines.push(
          `   - ${lang === "en" ? "Missing quotes" : "缺失报价"}: ${opt.missingKeys.join(", ")}`,
        );
      }
    }
  }

  if (result.warnings.length > 0) {
    lines.push("", lang === "en" ? "### Warnings" : "### 提示与告警");
    for (const w of result.warnings) {
      lines.push(`- ${w}`);
    }
  }
  return lines.join("\n");
}

export function formatAtlasRouteText(params: {
  readonly route: ShortestPathResult;
  readonly caps: PointCapValidationResult;
  readonly shareUrl: string | null;
  readonly store: AtlasStore;
  readonly lang: SupportedLang;
  readonly warnings?: readonly string[] | undefined;
}): string {
  const { route, caps, shareUrl, store, lang, warnings } = params;
  const budgetSummary =
    route.budget !== undefined
      ? lang === "en"
        ? ` | Budget: ${route.addedPoints}/${route.budget} (remaining=${route.remainingBudget ?? 0}, ${route.withinBudget ? "OK" : "OVER"})`
        : ` | 预算: ${route.addedPoints}/${route.budget}（剩余 ${route.remainingBudget ?? 0}，${route.withinBudget ? "符合预算" : "超出预算"}）`
      : "";
  const lines: string[] = [
    lang === "en"
      ? `## Atlas Route (${route.tree}): +${route.addedPoints} pts${budgetSummary} | Caps: ${caps.totalSpent}/${caps.totalMax} (${caps.ok ? "OK" : "EXCEEDED"})`
      : `## 异界最短路径规划（${route.tree === "atlas" ? "异界树" : "创生之树"}）：新增 ${route.addedPoints} 点${budgetSummary} | 上限校验：${caps.totalSpent}/${caps.totalMax}（${caps.ok ? "通过" : "超限"}）`,
  ];

  for (const g of route.byGroup) {
    const nodeLabels = g.addedNodeIds.map((nid) => {
      const n = route.tree === "atlas" ? store.atlasById.get(nid) : store.genesisById.get(nid);
      return n !== undefined ? `[${n.id}] ${pickName(n.nameEn, n.nameCn, lang)}` : `[${nid}]`;
    });
    lines.push(
      `- ${g.group}: +${g.addedPoints} pts (total ${g.totalPointsAfter})${nodeLabels.length > 0 ? ` -> ${nodeLabels.join(" -> ")}` : ""}`,
    );
  }

  if (route.unreachableTargets.length > 0) {
    lines.push(
      lang === "en"
        ? `- Unreachable targets: ${route.unreachableTargets.join(", ")}`
        : `- 不可达目标节点: ${route.unreachableTargets.join(", ")}`,
    );
  }
  const bonusEntries = caps.entries.filter(
    (e) => e.bonusBreakdown !== undefined && e.bonusBreakdown.length > 0,
  );
  for (const e of bonusEntries) {
    lines.push(`- ${e.id}: ${e.spent}/${e.maxPoints} [${e.bonusBreakdown?.join(", ") ?? ""}]`);
  }
  if (caps.violations.length > 0) {
    for (const v of caps.violations) {
      lines.push(`- [Cap Violation] ${v}`);
    }
  }
  if (shareUrl !== null) {
    lines.push("", `${lang === "en" ? "PoE2DB Preview URL" : "PoE2DB 预览链接"}: ${shareUrl}`);
  }
  appendWarningsSection(lines, warnings, lang);
  return lines.join("\n");
}
