// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import type { D2CorePlanDetail } from "./client.js";
import { D2CORE_SLOT_MAP } from "./items.js";
import type { D2CoreGuideSection } from "./notes_render.js";
import { convertD2CoreRichTextToMarkdown } from "./richtext.js";

const DEFAULT_SECTION_TITLES: Readonly<Record<string, string>> = {
  overview: "构筑总览",
  strengths: "优势与劣势",
  variantOverview: "变体说明",
  equipment: "装备与配装",
  gearNotes: "装备附加说明",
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

const CANONICAL_GEAR_SLOT_ORDER: ReadonlyMap<string, number> = new Map(
  Object.keys(D2CORE_SLOT_MAP).map((slot, idx) => [slot, idx]),
);

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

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

export function extractGearBuildGuideNotesSection(
  rawGear: unknown,
  scope: D2CoreGuideSection["scope"],
  titleMap: ReadonlyMap<string, string>,
): D2CoreGuideSection | null {
  if (!isRecord(rawGear)) return null;
  const sets = isUnknownArray(rawGear.sets) ? rawGear.sets : [];
  const rawActive = readOptionalNumber(rawGear, "active");
  const activeSetIdx =
    rawActive !== undefined && Number.isInteger(rawActive) && rawActive >= 0 ? rawActive : 0;
  const activeSet = isRecord(sets[activeSetIdx])
    ? sets[activeSetIdx]
    : isRecord(sets[0])
      ? sets[0]
      : null;
  const buildGuides =
    activeSet !== null && isRecord(activeSet.buildGuides) ? activeSet.buildGuides : null;
  if (buildGuides === null) return null;

  const entries: Array<{
    readonly rawSlot: string;
    readonly slotLabel: string;
    readonly order: number;
    readonly markdown: string;
    readonly entities: D2CoreGuideSection["entities"];
    readonly links: D2CoreGuideSection["links"];
    readonly images: D2CoreGuideSection["images"];
  }> = [];

  for (const rawSlot of Object.keys(buildGuides)) {
    if (FORBIDDEN_PROTO_KEYS.has(rawSlot)) continue;
    const guide = ownValue(buildGuides, rawSlot);
    if (!isRecord(guide)) continue;
    const rawText = readOptionalString(guide, "additional_text") ?? "";
    if (rawText.trim().length === 0) continue;
    const parsed = convertD2CoreRichTextToMarkdown(rawText);
    if (parsed.markdown.length === 0) continue;
    const mappedSlot = ownValue(D2CORE_SLOT_MAP, rawSlot);
    const slotLabel = mappedSlot ?? rawSlot.trim();
    if (slotLabel.length === 0) continue;
    entries.push({
      rawSlot,
      slotLabel,
      order: CANONICAL_GEAR_SLOT_ORDER.get(rawSlot) ?? Number.MAX_SAFE_INTEGER,
      markdown: parsed.markdown,
      entities: parsed.entities,
      links: parsed.links,
      images: parsed.images,
    });
  }

  if (entries.length === 0) return null;
  entries.sort((a, b) =>
    a.order !== b.order ? a.order - b.order : a.rawSlot.localeCompare(b.rawSlot),
  );

  const lines: string[] = [];
  const entities: Array<D2CoreGuideSection["entities"][number]> = [];
  const links: Array<D2CoreGuideSection["links"][number]> = [];
  const images: string[] = [];
  const seenImages = new Set<string>();
  for (const entry of entries) {
    const body = entry.markdown.includes("\n")
      ? entry.markdown.replaceAll("\n", "\n  ")
      : entry.markdown;
    lines.push(`- **${entry.slotLabel}**: ${body}`);
    entities.push(...entry.entities);
    links.push(...entry.links);
    for (const img of entry.images) {
      if (!seenImages.has(img)) {
        seenImages.add(img);
        images.push(img);
      }
    }
  }

  return {
    id: "gearNotes",
    title: resolveSectionTitle("gearNotes", undefined, titleMap),
    scope,
    markdown: lines.join("\n"),
    entities,
    links,
    images,
  };
}

export function extractVariantGuideSections(
  variant: Readonly<Record<string, unknown>>,
  titleMap: ReadonlyMap<string, string>,
  fallbackGear?: unknown,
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
  const gearNotes = extractGearBuildGuideNotesSection(
    variant.gear ?? fallbackGear,
    "variant",
    titleMap,
  );
  if (gearNotes !== null) {
    out.push(gearNotes);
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

export function collectGlobalSections(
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
  if (plan.variants.length === 0) {
    const gearNotes = extractGearBuildGuideNotesSection(plan.rawGear, "build", titleMap);
    if (gearNotes !== null && !seenLegacy.has(gearNotes.markdown)) {
      seenLegacy.add(gearNotes.markdown);
      globalSections.push(gearNotes);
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
