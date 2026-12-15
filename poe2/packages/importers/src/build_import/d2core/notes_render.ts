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

export function truncateCodepointSafe(text: string, maxCodepoints: number): string {
  if (countCodepoints(text) <= maxCodepoints) {
    return text;
  }
  return `${sliceCodepoints(text, maxCodepoints)}\n\n[... 已截断，运行 pob2 notes <d2core_url> 查看无损全量附注与评论 ...]`;
}

export function renderD2CoreNotesMarkdown(doc: D2CoreNotesDocument): string {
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
        const badges = [c.isPinned ? "[置顶]" : "", c.isAuthor ? "[作者]" : ""].filter(
          (b) => b.length > 0,
        );
        const badgePrefix = badges.length > 0 ? `${badges.join("")} ` : "";
        const metaTail = c.createdAt !== undefined ? ` · ${c.createdAt}` : "";
        lines.push("", `- ${badgePrefix}**${c.author}** (赞 ${c.likes}${metaTail}): ${c.content}`);
        for (const img of c.images) {
          const safeImg = sanitizeSafeMarkdownHttpUrl(img);
          if (safeImg !== null) {
            lines.push(`  - ![评论配图](${safeImg})`);
          }
        }
        for (const r of c.replies) {
          const rBadge = r.isAuthor ? "[作者] " : "";
          const toPart = r.replyTo !== undefined ? ` 回复 ${r.replyTo}` : "";
          lines.push(`  > ${rBadge}**${r.author}**${toPart} (赞 ${r.likes}): ${r.content}`);
        }
      }
    }
  }

  return lines.join("\n").trim();
}
