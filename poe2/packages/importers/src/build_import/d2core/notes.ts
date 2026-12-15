// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isUnknownArray,
  ownValue,
  readNumberOr,
  readOptionalString,
} from "@pob4agents/core";
import {
  type D2CoreClientOptions,
  type D2CoreComment,
  type D2CoreCommentsResult,
  type D2CorePlanDetail,
  fetchD2CoreComments,
  fetchD2CorePlanDetail,
} from "./client.js";
import {
  type D2CoreFormattedComment,
  type D2CoreFormattedReply,
  type D2CoreGuideSection,
  type D2CoreNotesDocument,
  type D2CoreVariantNotes,
  type D2CoreVariantSummaryItem,
  MAX_XML_COMMENTS_IN_NOTES,
  MAX_XML_NOTES_CODEPOINTS,
  renderD2CoreNotesMarkdown,
  truncateCodepointSafe,
} from "./notes_render.js";
import { convertD2CoreRichTextToMarkdown } from "./richtext.js";
import { classifyD2CoreUrl, createD2CoreUnsupportedUrlError } from "./url.js";

export type {
  D2CoreFormattedComment,
  D2CoreFormattedReply,
  D2CoreGuideSection,
  D2CoreNotesDocument,
  D2CoreNotesMeta,
  D2CoreVariantNotes,
  D2CoreVariantSummaryItem,
} from "./notes_render.js";
export { renderD2CoreNotesMarkdown };

const DEFAULT_SECTION_TITLES: Readonly<Record<string, string>> = {
  overview: "构筑总览",
  strengths: "优势与劣势",
  variantOverview: "变体说明",
  equipment: "装备与配装",
  skills: "技能与连法",
  passives: "天赋树与升华",
  atlasTree: "异界天赋树",
  genesisTree: "创世天赋树",
  storyRewards: "剧情奖励",
  faq: "常见问题",
  changelog: "更新日志",
  desc: "构筑简介",
  treeNotes: "天赋树笔记",
};

export interface ExtractD2CoreNotesOptions {
  readonly url?: string | undefined;
  readonly variant?: number | undefined;
  readonly includeComments?: boolean | undefined;
  readonly section?: string | undefined;
}

export interface FetchD2CoreNotesOptions extends D2CoreClientOptions {
  readonly variant?: number | undefined;
  readonly includeComments?: boolean | undefined;
  readonly section?: string | undefined;
  readonly commentPages?: number | undefined;
}

export interface FetchD2CoreNotesResult {
  readonly document: D2CoreNotesDocument;
  readonly markdown: string;
  readonly warnings: readonly string[];
}

function formatEpochMs(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return undefined;
  }
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 16).replace("T", " ");
}

function resolveSectionTitle(
  id: string,
  explicitTitle: string | undefined,
  map: ReadonlyMap<string, string>,
): string {
  const cleanExplicit = explicitTitle?.trim();
  if (cleanExplicit !== undefined && cleanExplicit.length > 0) {
    return cleanExplicit;
  }
  return map.get(id) ?? ownValue(DEFAULT_SECTION_TITLES, id) ?? id;
}

function collectVideos(plan: D2CorePlanDetail): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown): void => {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (trimmed.length > 0 && /^https?:\/\//i.test(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  };
  add(plan.video);
  if (plan.videoData !== undefined) {
    add(plan.videoData.url);
    add(plan.videoData.link);
    add(plan.videoData.href);
    if (typeof plan.videoData.bvid === "string" && plan.videoData.bvid.trim().length > 0) {
      add(`https://www.bilibili.com/video/${plan.videoData.bvid.trim()}`);
    }
  }
  for (const v of plan.variants) {
    add(v.video);
  }
  return out;
}

function extractPassiveTreeNotes(rawPassives: unknown): string[] {
  let obj: unknown = rawPassives;
  if (typeof obj === "string" && obj.trim().startsWith("{")) {
    try {
      obj = JSON.parse(obj);
    } catch {
      return [];
    }
  }
  if (!isRecord(obj)) return [];
  const pt = isRecord(obj.passive_tree) ? obj.passive_tree : obj;
  if (!isUnknownArray(pt.variants)) return [];
  const out: string[] = [];
  for (const pv of pt.variants) {
    if (!isRecord(pv)) continue;
    const rawNote = readOptionalString(pv, "notes")?.trim() ?? "";
    if (rawNote.length > 0) out.push(rawNote);
  }
  return out;
}

function buildSectionFromHtml(
  id: string,
  title: string,
  scope: D2CoreGuideSection["scope"],
  rawContent: string,
): D2CoreGuideSection | null {
  if (rawContent.trim().length === 0) return null;
  const parsed = convertD2CoreRichTextToMarkdown(rawContent);
  if (parsed.markdown.length === 0) return null;
  return {
    id,
    title,
    scope,
    markdown: parsed.markdown,
    entities: parsed.entities,
    links: parsed.links,
    images: parsed.images,
  };
}

function extractVariantGuideSections(
  variant: Readonly<Record<string, unknown>>,
  titleMap: ReadonlyMap<string, string>,
): D2CoreGuideSection[] {
  const out: D2CoreGuideSection[] = [];
  const rawGuide = variant.guideSections;
  if (isUnknownArray(rawGuide)) {
    for (let i = 0; i < rawGuide.length; i += 1) {
      const entry = rawGuide[i];
      if (!isRecord(entry)) continue;
      const id = (
        readOptionalString(entry, "id") ??
        readOptionalString(entry, "type") ??
        `section_${i + 1}`
      ).trim();
      const title = resolveSectionTitle(id, readOptionalString(entry, "title"), titleMap);
      const built = buildSectionFromHtml(
        id,
        title,
        "variant",
        readOptionalString(entry, "content") ?? "",
      );
      if (built !== null) out.push(built);
    }
  } else if (isRecord(rawGuide)) {
    for (const [key, val] of Object.entries(rawGuide)) {
      const content =
        typeof val === "string"
          ? val
          : isRecord(val)
            ? (readOptionalString(val, "content") ?? "")
            : "";
      const explicitTitle = isRecord(val) ? readOptionalString(val, "title") : undefined;
      const built = buildSectionFromHtml(
        key,
        resolveSectionTitle(key, explicitTitle, titleMap),
        "variant",
        content,
      );
      if (built !== null) out.push(built);
    }
  }
  const treeNotes = extractPassiveTreeNotes(variant.passives);
  for (let i = 0; i < treeNotes.length; i += 1) {
    const noteText = treeNotes[i];
    if (noteText !== undefined) {
      const built = buildSectionFromHtml(
        "treeNotes",
        treeNotes.length > 1 ? `天赋树笔记 #${i + 1}` : "天赋树笔记",
        "tree",
        noteText,
      );
      if (built !== null) out.push(built);
    }
  }
  return out;
}

function formatComments(
  rawComments: readonly D2CoreComment[],
  ownerUid: string,
): { readonly formatted: D2CoreFormattedComment[]; readonly authorReplyCount: number } {
  let authorReplyCount = 0;
  const formatted: D2CoreFormattedComment[] = [];
  for (const c of rawComments) {
    const isAuthor = ownerUid.length > 0 && c.fromUid === ownerUid;
    if (isAuthor) authorReplyCount += 1;
    const replies: D2CoreFormattedReply[] = [];
    for (const r of c.replies) {
      const replyIsAuthor = ownerUid.length > 0 && r.fromUid === ownerUid;
      if (replyIsAuthor) authorReplyCount += 1;
      const createdAt = formatEpochMs(r.createdAt);
      replies.push({
        id: r.id,
        author: r.fromNick,
        isAuthor: replyIsAuthor,
        ...(r.toNick.length > 0 ? { replyTo: r.toNick } : {}),
        likes: r.likeCount,
        ...(createdAt !== undefined ? { createdAt } : {}),
        content: convertD2CoreRichTextToMarkdown(r.content).markdown || r.content.trim(),
      });
    }
    const createdAt = formatEpochMs(c.createdAt);
    formatted.push({
      id: c.id,
      author: c.fromNick,
      isAuthor,
      isPinned: c.top > 0,
      likes: c.likeCount,
      ...(createdAt !== undefined ? { createdAt } : {}),
      content: convertD2CoreRichTextToMarkdown(c.content).markdown || c.content.trim(),
      images: c.picList.filter((u) => /^https?:\/\//i.test(u)),
      replyCount: Math.max(c.replyCount, replies.length),
      replies,
    });
  }
  return { formatted, authorReplyCount };
}

function collectGlobalSections(
  plan: D2CorePlanDetail,
  titleMap: Map<string, string>,
): D2CoreGuideSection[] {
  const globalSections: D2CoreGuideSection[] = [];
  const rawBuildSections =
    plan.buildGuide !== undefined && isUnknownArray(plan.buildGuide.sections)
      ? plan.buildGuide.sections
      : [];
  for (const entry of rawBuildSections) {
    if (!isRecord(entry)) continue;
    const id = (readOptionalString(entry, "id") ?? readOptionalString(entry, "type") ?? "").trim();
    const title = (readOptionalString(entry, "title") ?? "").trim();
    if (id.length > 0 && title.length > 0) titleMap.set(id, title);
    const scope = (readOptionalString(entry, "scope") ?? "build").trim().toLowerCase();
    const content = readOptionalString(entry, "content") ?? "";
    if (scope !== "variant" && content.trim().length > 0) {
      const built = buildSectionFromHtml(
        id || "overview",
        resolveSectionTitle(id || "overview", title, titleMap),
        "build",
        content,
      );
      if (built !== null) globalSections.push(built);
    }
  }
  const seenLegacy = new Set<string>(globalSections.map((s) => s.markdown));
  for (const [id, rawText] of [
    ["desc", plan.desc],
    ["description", plan.description],
  ] as const) {
    const built = buildSectionFromHtml(id, "构筑简介", "legacy", rawText);
    if (built !== null && !seenLegacy.has(built.markdown)) {
      seenLegacy.add(built.markdown);
      globalSections.push(built);
    }
  }
  for (const noteText of extractPassiveTreeNotes(plan.rawPassives)) {
    const built = buildSectionFromHtml("treeNotes", "天赋树笔记", "tree", noteText);
    if (built !== null && !seenLegacy.has(built.markdown)) {
      seenLegacy.add(built.markdown);
      globalSections.push(built);
    }
  }
  return globalSections;
}

export function extractD2CoreNotesDocument(
  plan: D2CorePlanDetail,
  commentsResult: D2CoreCommentsResult | null,
  options: ExtractD2CoreNotesOptions = {},
): D2CoreNotesDocument {
  const titleMap = new Map<string, string>();
  let globalSections = collectGlobalSections(plan, titleMap);

  const variantSummaries: D2CoreVariantSummaryItem[] = plan.variants.map((v, idx) => {
    const rawP = v.passives ?? (idx === 0 ? plan.rawPassives : undefined);
    const hasPassives =
      (typeof rawP === "string" && rawP.trim().length > 2) ||
      (isRecord(rawP) && Object.keys(rawP).length > 0);
    const sk = isRecord(v.skill)
      ? v.skill
      : idx === 0 && isRecord(plan.rawSkill)
        ? plan.rawSkill
        : null;
    const itemCount =
      isRecord(v.gear) && isRecord(v.gear.items) ? Object.keys(v.gear.items).length : 0;
    return {
      index: idx + 1,
      name: (readOptionalString(v, "name") ?? "").trim() || `变体 ${idx + 1}`,
      level: readNumberOr(v, "level", 1),
      hasPassives,
      hasSkills: sk !== null && Object.keys(sk).length > 0,
      itemCount,
    };
  });

  if (options.variant !== undefined) {
    if (
      !Number.isInteger(options.variant) ||
      options.variant < 1 ||
      (plan.variants.length > 0 && options.variant > plan.variants.length)
    ) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `d2core variant index ${options.variant} is out of range (build has ${plan.variants.length} variant(s)).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }

  let variantNotes: D2CoreVariantNotes[] = [];
  for (let i = 0; i < plan.variants.length; i += 1) {
    const vIdx = i + 1;
    if (options.variant !== undefined && options.variant !== vIdx) continue;
    const v = plan.variants[i];
    if (v === undefined) continue;
    const summary = variantSummaries[i];
    const sections = extractVariantGuideSections(v, titleMap);
    const vVideo = (readOptionalString(v, "video") ?? "").trim();
    if (sections.length > 0 || vVideo.length > 0 || options.variant === vIdx) {
      variantNotes.push({
        index: vIdx,
        name: summary?.name ?? `变体 ${vIdx}`,
        level: summary?.level ?? 1,
        ...(vVideo.length > 0 ? { video: vVideo } : {}),
        sections,
      });
    }
  }

  const includeComments = options.includeComments !== false;
  const emptyComments: readonly D2CoreFormattedComment[] = [];
  const formattedComments =
    includeComments && commentsResult !== null
      ? formatComments(commentsResult.comments, plan.owner)
      : { formatted: emptyComments, authorReplyCount: 0 };

  const availableSet = new Set<string>(["meta"]);
  for (const s of globalSections) availableSet.add(s.id);
  for (const vn of variantNotes) {
    for (const s of vn.sections) availableSet.add(s.id);
  }
  if (includeComments) availableSet.add("comments");
  const availableSections = [...availableSet];

  let comments = formattedComments.formatted;
  let effectiveCommentsIncluded = includeComments;
  const rawSection = options.section?.trim();
  if (rawSection !== undefined && rawSection.length > 0) {
    const wanted = new Set(
      rawSection
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0),
    );
    const availLower = new Set(availableSections.map((s) => s.toLowerCase()));
    const unknown = [...wanted].filter((w) => !availLower.has(w));
    if (unknown.length > 0) {
      throw new AppError(
        "POE2-INVALID-SECTION",
        "InvalidSection",
        `Unknown d2core notes section '${echoArg(unknown.join(", "))}'. Available sections: ${availableSections.join(", ")}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    globalSections = globalSections.filter((s) => wanted.has(s.id.toLowerCase()));
    variantNotes = variantNotes
      .map((vn) => ({
        ...vn,
        sections: vn.sections.filter((s) => wanted.has(s.id.toLowerCase())),
      }))
      .filter((vn) => vn.sections.length > 0);
    if (!wanted.has("comments")) {
      comments = [];
      effectiveCommentsIncluded = false;
    }
  }

  const updatedAt = formatEpochMs(plan.updatedAt);
  const url = options.url ?? `https://www.d2core.com/poe2/planner?bd=${plan.id}`;
  return {
    meta: {
      id: plan.id,
      url,
      title: plan.title || `d2core PoE2 Build ${plan.id}`,
      author: plan.ownerNick || "未知作者",
      season: plan.season || "unknown",
      charClass: plan.charClass,
      ascendancy: plan.ascendancy,
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      videos: collectVideos(plan),
      variants: variantSummaries,
    },
    globalSections,
    variantNotes,
    commentsIncluded: effectiveCommentsIncluded,
    commentTotal: commentsResult?.total ?? plan.commentCount,
    authorReplyCount: formattedComments.authorReplyCount,
    comments,
    availableSections,
    ...(options.variant !== undefined || rawSection !== undefined
      ? {
          filter: {
            ...(options.variant !== undefined ? { variant: options.variant } : {}),
            ...(rawSection !== undefined ? { section: rawSection } : {}),
          },
        }
      : {}),
  };
}

/**
 * Format lean `<Notes>` text for converted PoB2 XML: global guide + active variant notes +
 * pinned/author/top comments + directory of remaining variants, safely bounded by codepoint count.
 */
export function formatD2CoreNotesForPob2Xml(
  plan: D2CorePlanDetail,
  commentsResult: D2CoreCommentsResult | null,
  activeVariantIdx: number,
  warnings: readonly string[],
  canonicalUrl?: string | undefined,
): string {
  const activeOneBased = plan.variants.length > 0 ? activeVariantIdx + 1 : undefined;
  const fullDoc = extractD2CoreNotesDocument(plan, commentsResult, {
    url: canonicalUrl,
    variant: activeOneBased,
    includeComments: true,
  });
  const selectedComments = fullDoc.comments
    .filter((c) => c.isPinned || c.isAuthor || c.replies.some((r) => r.isAuthor) || c.likes > 0)
    .slice(0, MAX_XML_COMMENTS_IN_NOTES);
  const effectiveComments =
    selectedComments.length > 0
      ? selectedComments
      : fullDoc.comments.slice(0, Math.min(5, MAX_XML_COMMENTS_IN_NOTES));

  const body = renderD2CoreNotesMarkdown({ ...fullDoc, comments: effectiveComments });
  const footerLines: string[] = [];
  if (plan.variants.length > 1) {
    footerLines.push(
      `提示: 本构筑含 ${plan.variants.length} 个变体，当前默认激活 #${activeVariantIdx + 1}；运行 \`pob2 notes "${fullDoc.meta.url}"\` 可免引擎直读全变体攻略与完整评论区。`,
    );
  }
  if (warnings.length > 0) {
    footerLines.push("", "## 导入提示 (d2core)", ...warnings.map((w) => `- ${w}`));
  }
  const combined = footerLines.length > 0 ? `${body}\n\n${footerLines.join("\n")}` : body;
  return truncateCodepointSafe(combined, MAX_XML_NOTES_CODEPOINTS);
}

/**
 * Zero-engine direct notes reader for `pob2 notes <d2core_url>`.
 */
export async function fetchD2CoreNotes(
  rawUrl: string,
  options: FetchD2CoreNotesOptions = {},
): Promise<FetchD2CoreNotesResult> {
  const classified = classifyD2CoreUrl(rawUrl);
  if (classified === null) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Unsupported d2core notes URL: '${echoArg(rawUrl)}'. Expected 'https://www.d2core.com/poe2/planner?bd=<id>'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (classified.status === "unsupported") {
    throw createD2CoreUnsupportedUrlError(rawUrl, classified);
  }

  const plan = await fetchD2CorePlanDetail(classified.id, options);
  const warnings: string[] = [];
  const includeComments = options.includeComments !== false;
  let commentsResult: D2CoreCommentsResult | null = null;
  if (includeComments) {
    try {
      commentsResult = await fetchD2CoreComments(classified.id, {
        ...options,
        commentPages: options.commentPages,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Failed to fetch d2core comments (returning guide notes only): ${msg}`);
    }
  }

  const effectiveVariant = options.variant ?? classified.variant;
  const document = extractD2CoreNotesDocument(plan, commentsResult, {
    url: classified.canonicalUrl,
    variant: effectiveVariant,
    includeComments,
    section: options.section,
  });
  return { document, markdown: renderD2CoreNotesMarkdown(document), warnings };
}
