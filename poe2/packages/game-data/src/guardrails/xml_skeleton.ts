// SPDX-License-Identifier: GPL-3.0-only

export interface XmlSkeletonCompletionResult {
  readonly xml: string;
  readonly changed: boolean;
  readonly addedSections: readonly ("Tree" | "Skills" | "Items")[];
}

function isTagNameBoundary(code: number): boolean {
  return (
    Number.isNaN(code) ||
    code === 62 || // '>'
    code === 47 || // '/'
    code === 32 || // ' '
    code === 9 || // '\t'
    code === 10 || // '\n'
    code === 13 // '\r'
  );
}

/**
 * Strip `<!-- ... -->` comments and `<Notes>...</Notes>` bodies linearly in O(n)
 * so section checks never mistake commentary/notes text for real PoB2 XML sections.
 */
function stripCommentsAndNotesLinear(xml: string): string {
  const lower = xml.toLowerCase();
  const chunks: string[] = [];
  let pos = 0;
  while (pos < xml.length) {
    const commentIdx = lower.indexOf("<!--", pos);
    const notesIdx = lower.indexOf("<notes", pos);
    let nextIdx = -1;
    let mode: "comment" | "notes" | null = null;
    if (commentIdx >= 0 && (notesIdx < 0 || commentIdx < notesIdx)) {
      nextIdx = commentIdx;
      mode = "comment";
    } else if (notesIdx >= 0) {
      nextIdx = notesIdx;
      mode = "notes";
    }
    if (nextIdx < 0 || mode === null) {
      chunks.push(xml.slice(pos));
      break;
    }
    if (mode === "comment") {
      chunks.push(xml.slice(pos, nextIdx));
      const end = lower.indexOf("-->", nextIdx + 4);
      if (end < 0) {
        break;
      }
      pos = end + 3;
      continue;
    }
    // Verify `<notes` is a real tag name boundary
    if (!isTagNameBoundary(lower.charCodeAt(nextIdx + 6))) {
      chunks.push(xml.slice(pos, nextIdx + 6));
      pos = nextIdx + 6;
      continue;
    }
    const openEnd = lower.indexOf(">", nextIdx + 6);
    if (openEnd < 0) {
      chunks.push(xml.slice(pos));
      break;
    }
    chunks.push(xml.slice(pos, nextIdx));
    if (lower.charCodeAt(openEnd - 1) === 47) {
      // Self-closing `<Notes/>`
      pos = openEnd + 1;
      continue;
    }
    const closeEnd = lower.indexOf("</notes>", openEnd + 1);
    if (closeEnd < 0) {
      break;
    }
    pos = closeEnd + 8;
  }
  return chunks.join("");
}

function hasTopLevelXmlTag(strippedLower: string, tagNameLower: string): boolean {
  const needle = `<${tagNameLower}`;
  let pos = 0;
  while (pos < strippedLower.length) {
    const idx = strippedLower.indexOf(needle, pos);
    if (idx < 0) {
      return false;
    }
    if (isTagNameBoundary(strippedLower.charCodeAt(idx + needle.length))) {
      return true;
    }
    pos = idx + needle.length;
  }
  return false;
}

const LIVE_TARGET_VERSION = "0_1";

const POE2_CLASS_NAME_TO_ID: ReadonlyMap<string, number> = new Map([
  ["witch", 1],
  ["ranger", 2],
  ["duelist", 3],
  ["shadow", 4],
  ["warrior", 6],
  ["sorceress", 7],
  ["huntress", 8],
  ["mercenary", 9],
  ["monk", 10],
  ["druid", 11],
]);

function extractDoubleQuotedAttrLinear(tagText: string, attrNameLower: string): string | null {
  const lower = tagText.toLowerCase();
  const needle = `${attrNameLower}="`;
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx < 0) {
      return null;
    }
    const prev = idx > 0 ? lower.charCodeAt(idx - 1) : 32;
    if (prev === 32 || prev === 9 || prev === 10 || prev === 13) {
      const valStart = idx + needle.length;
      const valEnd = tagText.indexOf('"', valStart);
      if (valEnd >= valStart) {
        return tagText.slice(valStart, valEnd);
      }
      return null;
    }
    pos = idx + needle.length;
  }
  return null;
}

function findFirstOpenTagRange(
  xml: string,
  fromIdx: number,
  toIdx: number,
  tagNameLower: string,
): { readonly start: number; readonly end: number; readonly selfClosing: boolean } | null {
  const lower = xml.toLowerCase();
  const needle = `<${tagNameLower}`;
  let pos = fromIdx;
  while (pos < toIdx) {
    const idx = lower.indexOf(needle, pos);
    if (idx < 0 || idx >= toIdx) {
      return null;
    }
    if (isTagNameBoundary(lower.charCodeAt(idx + needle.length))) {
      const end = xml.indexOf(">", idx + needle.length);
      if (end < 0 || end >= toIdx) {
        return null;
      }
      return { start: idx, end, selfClosing: xml.charCodeAt(end - 1) === 47 };
    }
    pos = idx + needle.length;
  }
  return null;
}

/**
 * Linear-time (`O(n)`, zero regex backtracking) PoB2 `<PathOfBuilding2>` XML skeleton guard.
 * 1. Injects `targetVersion="0_1"` on `<Build ...>` when omitted so headless PoB2 never aborts
 *    `buildMode:Init` at `OpenConversionPopup()` leaving `self.savers == nil` (`Modules/Common.lua:684`).
 * 2. Auto-completes missing `<Tree>`, `<Skills>`, and `<Items>` sections before `</PathOfBuilding2>`,
 *    preserving `<Build className="...">` on synthesized `<Spec classId="...">`.
 */
export function ensurePoe2XmlSkeletonSections(xml: string): XmlSkeletonCompletionResult {
  const lower = xml.toLowerCase();
  const rootOpen = lower.indexOf("<pathofbuilding2");
  if (rootOpen < 0 || !isTagNameBoundary(lower.charCodeAt(rootOpen + 16))) {
    return { xml, changed: false, addedSections: [] };
  }
  const initialRootClose = lower.lastIndexOf("</pathofbuilding2>");
  if (initialRootClose < 0 || initialRootClose <= rootOpen) {
    return { xml, changed: false, addedSections: [] };
  }

  let working = xml;
  let rootClose = initialRootClose;
  let buildChanged = false;
  let classIdAttr = "";

  const buildTag = findFirstOpenTagRange(working, rootOpen, rootClose, "build");
  if (buildTag !== null) {
    const tagText = working.slice(buildTag.start, buildTag.end + 1);
    const classNameRaw = extractDoubleQuotedAttrLinear(tagText, "classname");
    if (classNameRaw !== null) {
      const mappedId = POE2_CLASS_NAME_TO_ID.get(classNameRaw.trim().toLowerCase());
      if (mappedId !== undefined) {
        classIdAttr = ` classId="${mappedId}" ascendClassId="0"`;
      }
    }
    if (extractDoubleQuotedAttrLinear(tagText, "targetversion") === null) {
      const insertAt = buildTag.selfClosing ? buildTag.end - 1 : buildTag.end;
      const attrSnippet = ` targetVersion="${LIVE_TARGET_VERSION}"`;
      working = `${working.slice(0, insertAt)}${attrSnippet}${working.slice(insertAt)}`;
      rootClose += attrSnippet.length;
      buildChanged = true;
    }
  }

  const inner = working.slice(rootOpen, rootClose);
  const strippedLower = stripCommentsAndNotesLinear(inner).toLowerCase();
  const added: ("Tree" | "Skills" | "Items")[] = [];
  const snippets: string[] = [];

  if (!hasTopLevelXmlTag(strippedLower, "tree")) {
    added.push("Tree");
    snippets.push(`<Tree activeSpec="1"><Spec treeVersion="1_0"${classIdAttr} nodes=""/></Tree>`);
  }
  if (!hasTopLevelXmlTag(strippedLower, "skills")) {
    added.push("Skills");
    snippets.push('<Skills activeSkillSet="1"><SkillSet id="1"/></Skills>');
  }
  if (!hasTopLevelXmlTag(strippedLower, "items")) {
    added.push("Items");
    snippets.push('<Items activeItemSet="1"><ItemSet id="1"/></Items>');
  }

  if (added.length === 0) {
    return { xml: working, changed: buildChanged, addedSections: [] };
  }

  const sep = working.includes("\n") ? "\n" : "";
  const insertion = snippets.map((s) => `${sep}${s}`).join("");
  const completed = `${working.slice(0, rootClose)}${insertion}${sep}${working.slice(rootClose)}`;
  return { xml: completed, changed: true, addedSections: added };
}
