// SPDX-License-Identifier: GPL-3.0-only
import { countCodepoints, sliceCodepoints } from "@pob4agents/core";
import type { D2CoreEntityRef, D2CoreRichTextLink } from "./richtext.js";
import { sanitizeSafeMarkdownHttpUrl } from "./url.js";

export interface D2CoreGuideSection {
  readonly id: string;
  readonly title: string;
  readonly scope: "build" | "variant" | "legacy" | "tree";
  readonly markdown: string;
  readonly entities: readonly D2CoreEntityRef[];
  readonly links: readonly D2CoreRichTextLink[];
  readonly images: readonly string[];
}

export interface D2CoreVariantSummaryItem {
  readonly index: number;
  readonly name: string;
  readonly level: number;
  readonly hasPassives: boolean;
  readonly hasSkills: boolean;
  readonly itemCount: number;
}

export interface D2CoreVariantNotes {
  readonly index: number;
  readonly name: string;
  readonly level: number;
  readonly video?: string | undefined;
  readonly sections: readonly D2CoreGuideSection[];
}

export interface D2CoreFormattedReply {
  readonly id: string;
  readonly author: string;
  readonly isAuthor: boolean;
  readonly replyTo?: string | undefined;
  readonly likes: number;
  readonly createdAt?: string | undefined;
  readonly content: string;
}

export interface D2CoreFormattedComment {
  readonly id: string;
  readonly author: string;
  readonly isAuthor: boolean;
  readonly isPinned: boolean;
  readonly likes: number;
  readonly createdAt?: string | undefined;
  readonly content: string;
  readonly images: readonly string[];
  readonly replyCount: number;
  readonly replies: readonly D2CoreFormattedReply[];
}

export interface D2CoreNotesMeta {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly author: string;
  readonly season: string;
  readonly charClass: string;
  readonly ascendancy: string;
  readonly updatedAt?: string | undefined;
  readonly videos: readonly string[];
  readonly variants: readonly D2CoreVariantSummaryItem[];
}

export interface D2CoreNotesDocument {
  readonly meta: D2CoreNotesMeta;
  readonly globalSections: readonly D2CoreGuideSection[];
  readonly variantNotes: readonly D2CoreVariantNotes[];
  readonly commentsIncluded: boolean;
  readonly commentTotal: number;
  readonly authorReplyCount: number;
  readonly comments: readonly D2CoreFormattedComment[];
  readonly availableSections: readonly string[];
  readonly filter?: {
    readonly variant?: number | undefined;
    readonly section?: string | undefined;
  };
}

export const MAX_XML_NOTES_CODEPOINTS = 24_000 as const;
export const MAX_XML_COMMENTS_IN_NOTES = 12 as const;
export const DEFAULT_D2CORE_NOTES_MAX_CODEPOINTS = 11_500 as const;

export interface RenderD2CoreNotesOptions {
  readonly full?: boolean | undefined;
  readonly maxCodepoints?: number | undefined;
}

export function truncateCodepointSafe(text: string, maxCodepoints: number): string {
  if (countCodepoints(text) <= maxCodepoints) {
    return text;
  }
  return `${sliceCodepoints(text, maxCodepoints)}\n\n[... 已截断，运行 pob2 notes <d2core_url> --full 查看无损全量附注与评论 ...]`;
}

function escapeMarkdownTableCell(raw: string): string {
  return raw
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("\r\n", " ")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ")
    .trim();
}

function clipSectionCodepoints(markdown: string, limit: number, sectionId: string): string {
  const total = countCodepoints(markdown);
  if (total <= limit) {
    return markdown;
  }
  const clipped = sliceCodepoints(markdown, Math.max(80, limit)).trimEnd();
  return `${clipped}\n\n[... 本节共 ${total} 字，运行 \`--section ${sectionId}\` 或 \`--full\` 查看全文 ...]`;
}

function renderSingleCommentLines(c: D2CoreFormattedComment, maxCommentChars?: number): string[] {
  const out: string[] = [];
  const badges = [c.isPinned ? "[置顶]" : "", c.isAuthor ? "[作者]" : ""].filter(
    (b) => b.length > 0,
  );
  const badgePrefix = badges.length > 0 ? `${badges.join("")} ` : "";
  const metaTail = c.createdAt !== undefined ? ` · ${c.createdAt}` : "";
  const body =
    maxCommentChars !== undefined && countCodepoints(c.content) > maxCommentChars
      ? `${sliceCodepoints(c.content, maxCommentChars).trimEnd()}…`
      : c.content;
  out.push("", `- ${badgePrefix}**${c.author}** (赞 ${c.likes}${metaTail}): ${body}`);
  for (const img of c.images) {
    const safeImg = sanitizeSafeMarkdownHttpUrl(img);
    if (safeImg !== null) {
      out.push(`  - ![评论配图](${safeImg})`);
    }
  }
  for (const r of c.replies) {
    const rBadge = r.isAuthor ? "[作者] " : "";
    const toPart = r.replyTo !== undefined ? ` 回复 ${r.replyTo}` : "";
    const rBody =
      maxCommentChars !== undefined && countCodepoints(r.content) > maxCommentChars
        ? `${sliceCodepoints(r.content, maxCommentChars).trimEnd()}…`
        : r.content;
    out.push(`  > ${rBadge}**${r.author}**${toPart} (赞 ${r.likes}): ${rBody}`);
  }
  return out;
}

function buildMetaHeaderLines(doc: D2CoreNotesDocument, includeDirectory: boolean): string[] {
  const lines: string[] = [];
  const { meta } = doc;
  lines.push(`# ${meta.title}`);
  const classPart = meta.ascendancy
    ? `职业: ${meta.charClass} / ${meta.ascendancy}`
    : meta.charClass
      ? `职业: ${meta.charClass}`
      : "";
  const metaBits = [
    `作者: ${meta.author}`,
    `赛季: ${meta.season}`,
    classPart,
    meta.updatedAt !== undefined ? `更新: ${meta.updatedAt}` : "",
  ].filter((b) => b.length > 0);
  lines.push(`- ${metaBits.join(" | ")}`);
  lines.push(`- 链接: ${meta.url}`);
  if (meta.videos.length > 0) {
    lines.push(`- 关联视频: ${meta.videos.join(" , ")}`);
  }
  if (meta.variants.length > 0) {
    const varSummary = meta.variants.map((v) => `#${v.index} ${v.name}(Lv${v.level})`).join(" | ");
    lines.push(`- 变体目录 (${meta.variants.length}): ${varSummary}`);
  }

  if (includeDirectory) {
    const dirRows: string[] = [];
    for (const sec of doc.globalSections) {
      dirRows.push(
        `| \`${escapeMarkdownTableCell(sec.id)}\` | ${escapeMarkdownTableCell(sec.title)} | 全局 | ${countCodepoints(sec.markdown)} |`,
      );
    }
    for (const vn of doc.variantNotes) {
      for (const sec of vn.sections) {
        dirRows.push(
          `| \`${escapeMarkdownTableCell(sec.id)}\` | ${escapeMarkdownTableCell(sec.title)} | 变体 #${vn.index} | ${countCodepoints(sec.markdown)} |`,
        );
      }
    }
    if (doc.commentsIncluded) {
      const commentChars = doc.comments.reduce(
        (sum, c) =>
          sum +
          countCodepoints(c.content) +
          c.replies.reduce((rs, r) => rs + countCodepoints(r.content), 0),
        0,
      );
      dirRows.push(
        `| \`comments\` | 评论区（已抓 ${doc.comments.length}/${doc.commentTotal}，作者 ${doc.authorReplyCount}） | 评论 | ${commentChars} |`,
      );
    }
    if (dirRows.length > 0) {
      lines.push(
        "",
        "## 章节目录（可用 `--section <id>` 拉取单节全文，或 `--full` 查看完整全文）",
        "| 章节 ID (`--section`) | 标题 | 范围 | 约字数 |",
        "| --- | --- | --- | --- |",
        ...dirRows,
      );
    }
  }
  return lines;
}

function buildFullBodyLines(doc: D2CoreNotesDocument): string[] {
  const lines: string[] = [];
  for (const sec of doc.globalSections) {
    lines.push("", `## ${sec.title} (${sec.id})`, "", sec.markdown);
  }
  for (const vn of doc.variantNotes) {
    lines.push("", `## 变体 #${vn.index}: ${vn.name} (Lv${vn.level})`);
    if (vn.video !== undefined) {
      const safeVideo = sanitizeSafeMarkdownHttpUrl(vn.video);
      if (safeVideo !== null) {
        lines.push(`- 视频: ${safeVideo}`);
      }
    }
    for (const sec of vn.sections) {
      lines.push("", `### ${sec.title} (${sec.id})`, "", sec.markdown);
    }
  }
  if (doc.commentsIncluded) {
    lines.push(
      "",
      `## 评论区（已抓 ${doc.comments.length} / 总计 ${doc.commentTotal} 条，含作者发言/回复 ${doc.authorReplyCount} 条）`,
    );
    if (doc.comments.length === 0) {
      lines.push("", "（暂无评论）");
    } else {
      for (const c of doc.comments) {
        lines.push(...renderSingleCommentLines(c));
      }
    }
  }
  return lines;
}

function prioritizeCommentsForCompact(
  comments: readonly D2CoreFormattedComment[],
): readonly D2CoreFormattedComment[] {
  const ranked = comments.map((c, idx) => {
    const hasAuthorReply = c.replies.some((r) => r.isAuthor);
    const tier = c.isPinned ? 0 : c.isAuthor ? 1 : hasAuthorReply ? 2 : 3;
    return { c, tier, idx };
  });
  ranked.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (b.c.likes !== a.c.likes) return b.c.likes - a.c.likes;
    return a.idx - b.idx;
  });
  return ranked.map((r) => r.c);
}

function renderCompactD2CoreNotesMarkdown(
  doc: D2CoreNotesDocument,
  headerLines: readonly string[],
  fullLength: number,
  maxCodepoints: number,
): string {
  const lines: string[] = [
    ...headerLines,
    "",
    `> 默认紧凑模式（全文约 ${fullLength} 字，已按 < 12,000 字上限摘要展示）；运行 \`pob2 notes "${doc.meta.url}" --section <id>\` 拉取任意单节全文，或加 \`--full\` 查看完整全文。`,
  ];
  const headerUsed = countCodepoints(lines.join("\n"));
  const remaining = Math.max(1_200, maxCodepoints - headerUsed - 200);
  const hasComments = doc.commentsIncluded && doc.comments.length > 0;
  const commentBudget = hasComments ? Math.min(Math.floor(remaining * 0.34), 3_600) : 0;
  let sectionBudget = remaining - commentBudget;

  const totalSectionCount =
    doc.globalSections.length + doc.variantNotes.reduce((sum, vn) => sum + vn.sections.length, 0);
  const perSectionSoftCap =
    totalSectionCount > 0
      ? Math.max(260, Math.min(1_200, Math.floor(sectionBudget / totalSectionCount)))
      : 0;

  let omittedSections = 0;
  for (const sec of doc.globalSections) {
    if (sectionBudget <= 120) {
      omittedSections += 1;
      continue;
    }
    const secCap = Math.min(perSectionSoftCap, sectionBudget - 40);
    const body = clipSectionCodepoints(sec.markdown, secCap, sec.id);
    const block = `\n## ${sec.title} (${sec.id})\n\n${body}`;
    lines.push(block);
    sectionBudget -= countCodepoints(block);
  }

  for (const vn of doc.variantNotes) {
    if (sectionBudget <= 120) {
      omittedSections += Math.max(1, vn.sections.length);
      continue;
    }
    const vHeaderLines = [`\n## 变体 #${vn.index}: ${vn.name} (Lv${vn.level})`];
    if (vn.video !== undefined) {
      const safeVideo = sanitizeSafeMarkdownHttpUrl(vn.video);
      if (safeVideo !== null) {
        vHeaderLines.push(`- 视频: ${safeVideo}`);
      }
    }
    const vHeader = vHeaderLines.join("\n");
    lines.push(vHeader);
    sectionBudget -= countCodepoints(vHeader);
    for (const sec of vn.sections) {
      if (sectionBudget <= 120) {
        omittedSections += 1;
        continue;
      }
      const secCap = Math.min(perSectionSoftCap, sectionBudget - 40);
      const body = clipSectionCodepoints(sec.markdown, secCap, sec.id);
      const block = `\n### ${sec.title} (${sec.id})\n\n${body}`;
      lines.push(block);
      sectionBudget -= countCodepoints(block);
    }
  }

  if (omittedSections > 0) {
    lines.push(
      `\n> ... 另有 ${omittedSections} 个章节已折叠在上方目录中，请按需使用 \`--section <id>\` 或 \`--full\` 查看。`,
    );
  }

  if (doc.commentsIncluded) {
    lines.push(
      "",
      `## 评论区精选（置顶/作者回复/高赞，共抓 ${doc.comments.length} / 总计 ${doc.commentTotal} 条，作者发言/回复 ${doc.authorReplyCount} 条）`,
    );
    if (doc.comments.length === 0) {
      lines.push("", "（暂无评论）");
    } else {
      let usedCommentChars = 0;
      let shownComments = 0;
      const prioritized = prioritizeCommentsForCompact(doc.comments);
      for (const c of prioritized) {
        const rendered = renderSingleCommentLines(c, 320);
        const blockLen = countCodepoints(rendered.join("\n"));
        if (shownComments > 0 && usedCommentChars + blockLen > commentBudget) {
          break;
        }
        lines.push(...rendered);
        usedCommentChars += blockLen;
        shownComments += 1;
      }
      const omittedComments = doc.comments.length - shownComments;
      if (omittedComments > 0) {
        lines.push(
          `\n- ... 另有 ${omittedComments} 条评论已折叠，运行 \`--section comments\` 或 \`--full\` 查看完整评论区。`,
        );
      }
    }
  }

  const out = lines.join("\n").trim();
  if (countCodepoints(out) > maxCodepoints) {
    return truncateCodepointSafe(out, Math.max(500, maxCodepoints - 90));
  }
  return out;
}

export function renderD2CoreNotesMarkdown(
  doc: D2CoreNotesDocument,
  options: RenderD2CoreNotesOptions = {},
): string {
  const includeDirectory = doc.filter?.section === undefined;
  const headerLines = buildMetaHeaderLines(doc, includeDirectory);
  const fullLines = [...headerLines, ...buildFullBodyLines(doc)];
  const fullMarkdown = fullLines.join("\n").trim();
  const forceFull = options.full === true || doc.filter?.section !== undefined;
  const maxCodepoints = Math.max(
    2_000,
    options.maxCodepoints ?? DEFAULT_D2CORE_NOTES_MAX_CODEPOINTS,
  );
  const fullLen = countCodepoints(fullMarkdown);
  if (forceFull || fullLen <= maxCodepoints) {
    return fullMarkdown;
  }
  return renderCompactD2CoreNotesMarkdown(doc, headerLines, fullLen, maxCodepoints);
}
