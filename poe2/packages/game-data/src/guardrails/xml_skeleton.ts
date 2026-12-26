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

/**
 * Linear-time (`O(n)`, zero regex backtracking) PoB2 `<PathOfBuilding2>` XML skeleton guard.
 * Auto-completes missing `<Skills>`, `<Tree>`, and `<Items>` sections before the closing
 * `</PathOfBuilding2>` tag so minimal builds (`<PathOfBuilding2><Build .../></PathOfBuilding2>`)
 * never crash PoB2 `Modules/Common.lua` (`pairs(nil)`) during `export_code` or `what-if equip`.
 */
export function ensurePoe2XmlSkeletonSections(xml: string): XmlSkeletonCompletionResult {
  const lower = xml.toLowerCase();
  const rootOpen = lower.indexOf("<pathofbuilding2");
  if (rootOpen < 0 || !isTagNameBoundary(lower.charCodeAt(rootOpen + 16))) {
    return { xml, changed: false, addedSections: [] };
  }
  const rootClose = lower.lastIndexOf("</pathofbuilding2>");
  if (rootClose < 0 || rootClose <= rootOpen) {
    return { xml, changed: false, addedSections: [] };
  }

  const inner = xml.slice(rootOpen, rootClose);
  const strippedLower = stripCommentsAndNotesLinear(inner).toLowerCase();
  const added: ("Tree" | "Skills" | "Items")[] = [];
  const snippets: string[] = [];

  if (!hasTopLevelXmlTag(strippedLower, "tree")) {
    added.push("Tree");
    snippets.push('<Tree activeSpec="1"><Spec treeVersion="1_0" nodes=""/></Tree>');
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
    return { xml, changed: false, addedSections: [] };
  }

  const sep = xml.includes("\n") ? "\n" : "";
  const insertion = snippets.map((s) => `${sep}${s}`).join("");
  const completed = `${xml.slice(0, rootClose)}${insertion}${sep}${xml.slice(rootClose)}`;
  return { xml: completed, changed: true, addedSections: added };
}
