// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoText, toAsciiLower } from "@pob4agents/core";
import { resolvePoe2ClassSpecForBuild } from "../classes/class_specs.js";
import { findXmlOpenTagEnd } from "./xml_tag_scan.js";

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
 * Strip `<!-- ... -->` comments, `<![CDATA[...]]>` sections, and `<Notes>...</Notes>` bodies
 * linearly in O(n) using length-preserving ASCII lowercasing so section checks never mistake
 * commentary/CDATA/notes text for real PoB2 XML sections or drift on non-ASCII code points.
 */
function stripCommentsAndNotesLinear(xml: string): string {
  const lower = toAsciiLower(xml);
  const chunks: string[] = [];
  let pos = 0;
  while (pos < xml.length) {
    const commentIdx = lower.indexOf("<!--", pos);
    const cdataIdx = lower.indexOf("<![cdata[", pos);
    const notesIdx = lower.indexOf("<notes", pos);
    let nextIdx = -1;
    let mode: "comment" | "cdata" | "notes" | null = null;
    const consider = (idx: number, kind: "comment" | "cdata" | "notes"): void => {
      if (idx >= 0 && (nextIdx < 0 || idx < nextIdx)) {
        nextIdx = idx;
        mode = kind;
      }
    };
    consider(commentIdx, "comment");
    consider(cdataIdx, "cdata");
    consider(notesIdx, "notes");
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
    if (mode === "cdata") {
      chunks.push(xml.slice(pos, nextIdx));
      const end = lower.indexOf("]]>", nextIdx + 9);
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
    const openEndExcl = findXmlOpenTagEnd(xml, nextIdx);
    if (openEndExcl < 0) {
      chunks.push(xml.slice(pos));
      break;
    }
    const openEnd = openEndExcl - 1;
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

function extractQuotedAttrLinear(tagText: string, attrNameLower: string): string | null {
  const lower = toAsciiLower(tagText);
  const needle = `${attrNameLower}=`;
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx < 0) {
      return null;
    }
    const prev = idx > 0 ? lower.charCodeAt(idx - 1) : 32;
    if (prev === 32 || prev === 9 || prev === 10 || prev === 13) {
      let quotePos = idx + needle.length;
      while (quotePos < tagText.length && tagText.charCodeAt(quotePos) === 32) {
        quotePos += 1;
      }
      const quoteChar = tagText.charAt(quotePos);
      if (quoteChar === '"' || quoteChar === "'") {
        const valStart = quotePos + 1;
        const valEnd = tagText.indexOf(quoteChar, valStart);
        if (valEnd >= valStart) {
          return tagText.slice(valStart, valEnd);
        }
        return null;
      }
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
  const lower = toAsciiLower(xml);
  const needle = `<${tagNameLower}`;
  let pos = fromIdx;
  while (pos < toIdx) {
    const tagIdx = lower.indexOf(needle, pos);
    if (tagIdx < 0 || tagIdx >= toIdx) {
      return null;
    }
    const commentIdx = lower.indexOf("<!--", pos);
    const cdataIdx = lower.indexOf("<![cdata[", pos);
    let skipIdx = -1;
    let skipKind: "comment" | "cdata" | null = null;
    if (commentIdx >= 0 && commentIdx < tagIdx) {
      skipIdx = commentIdx;
      skipKind = "comment";
    }
    if (cdataIdx >= 0 && cdataIdx < tagIdx && (skipIdx < 0 || cdataIdx < skipIdx)) {
      skipIdx = cdataIdx;
      skipKind = "cdata";
    }
    if (skipKind === "comment") {
      const commentEnd = lower.indexOf("-->", skipIdx + 4);
      if (commentEnd < 0 || commentEnd >= toIdx) {
        return null;
      }
      pos = commentEnd + 3;
      continue;
    }
    if (skipKind === "cdata") {
      const cdataEnd = lower.indexOf("]]>", skipIdx + 9);
      if (cdataEnd < 0 || cdataEnd >= toIdx) {
        return null;
      }
      pos = cdataEnd + 3;
      continue;
    }
    if (isTagNameBoundary(lower.charCodeAt(tagIdx + needle.length))) {
      const endExcl = findXmlOpenTagEnd(xml, tagIdx);
      if (endExcl < 0 || endExcl - 1 >= toIdx) {
        return null;
      }
      const end = endExcl - 1;
      return { start: tagIdx, end, selfClosing: xml.charCodeAt(end - 1) === 47 };
    }
    pos = tagIdx + needle.length;
  }
  return null;
}

/**
 * Linear-time (`O(n)`, zero regex backtracking) PoB2 `<PathOfBuilding2>` XML skeleton guard.
 * 1. Injects `targetVersion="0_1"` on `<Build ...>` when omitted so headless PoB2 never aborts
 *    `buildMode:Init` at `OpenConversionPopup()` leaving `self.savers == nil` (`Modules/Common.lua:684`).
 * 2. Auto-completes missing `<Tree>`, `<Skills>`, and `<Items>` sections before `</PathOfBuilding2>`,
 *    preserving `<Build className="..." ascendClassName="..."/>` on synthesized `<Spec .../>` and
 *    refusing unrecognised/mismatched ascendancies with `POE2-INVALID-XML` instead of silently
 *    downgrading `ascendClassId="0"`.
 */
export function ensurePoe2XmlSkeletonSections(xml: string): XmlSkeletonCompletionResult {
  const lower = toAsciiLower(xml);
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
  let buildClassNameRaw: string | null = null;
  let buildAscendClassNameRaw: string | null = null;

  const buildTag = findFirstOpenTagRange(working, rootOpen, rootClose, "build");
  if (buildTag !== null) {
    const tagText = working.slice(buildTag.start, buildTag.end + 1);
    buildClassNameRaw = extractQuotedAttrLinear(tagText, "classname");
    buildAscendClassNameRaw = extractQuotedAttrLinear(tagText, "ascendclassname");
    if (extractQuotedAttrLinear(tagText, "targetversion") === null) {
      const insertAt = buildTag.selfClosing ? buildTag.end - 1 : buildTag.end;
      const attrSnippet = ` targetVersion="${LIVE_TARGET_VERSION}"`;
      working = `${working.slice(0, insertAt)}${attrSnippet}${working.slice(insertAt)}`;
      rootClose += attrSnippet.length;
      buildChanged = true;
    }
  }

  const inner = working.slice(rootOpen, rootClose);
  const strippedLower = toAsciiLower(stripCommentsAndNotesLinear(inner));
  const added: ("Tree" | "Skills" | "Items")[] = [];
  const snippets: string[] = [];

  if (!hasTopLevelXmlTag(strippedLower, "tree")) {
    let specClassAttrs = "";
    const resolvedClass = resolvePoe2ClassSpecForBuild(buildClassNameRaw, buildAscendClassNameRaw);
    if (resolvedClass.kind === "invalid_ascendancy") {
      const clsDisplay =
        resolvedClass.className.length > 0 ? echoText(resolvedClass.className) : "(none)";
      const ascDisplay = echoText(resolvedClass.ascendClassName);
      throw new AppError(
        "POE2-INVALID-XML",
        "ImportError",
        `Minimal PoB2 XML omits <Tree> and specifies unrecognised or mismatched ascendClassName '${ascDisplay}' for className '${clsDisplay}'.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Provide a valid PoE2 1.0 className/ascendClassName pair or include an explicit <Tree><Spec .../></Tree> section.",
        },
      );
    }
    if (resolvedClass.kind === "matched") {
      const s = resolvedClass.spec;
      specClassAttrs = ` classId="${s.classId}" classInternalId="${s.classId}" ascendClassId="${s.ascendId}" ascendancyInternalId="${s.ascendancyInternalId}"`;
    }
    added.push("Tree");
    snippets.push(
      `<Tree activeSpec="1"><Spec treeVersion="1_0"${specClassAttrs} nodes=""/></Tree>`,
    );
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
