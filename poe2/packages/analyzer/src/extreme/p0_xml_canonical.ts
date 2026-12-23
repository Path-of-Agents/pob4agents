// SPDX-License-Identifier: GPL-3.0-only

interface CanonicalXmlElement {
  readonly kind: "element";
  readonly tag: string;
  readonly attrs: Map<string, string>;
  readonly children: CanonicalXmlNode[];
}

interface CanonicalXmlText {
  readonly kind: "text";
  readonly value: string;
}

interface CanonicalXmlComment {
  readonly kind: "comment";
  readonly raw: string;
}

type CanonicalXmlNode = CanonicalXmlElement | CanonicalXmlText | CanonicalXmlComment;

interface TagScanState {
  readonly lastGtIndex: number;
  noDoubleQuoteAfter: number;
  noSingleQuoteAfter: number;
}

interface SerializeFrame {
  readonly node: CanonicalXmlElement;
  nextChildIdx: number;
  readonly parentBuf: string[];
  readonly collectChildren: boolean;
  readonly childStrings: string[];
  activeChildBuf: string[] | null;
}

const NUMERIC_DECIMAL_ATTR_KEYS = new Set<string>([
  "value",
  "number",
  "range",
  "scale",
  "weightMult",
  "zoomLevel",
  "zoomX",
  "zoomY",
  "level",
  "quality",
  "count",
]);

const NODE_LIST_CONTAINER_TAGS = new Set<string>([
  "Spec",
  "WeaponSet1",
  "WeaponSet2",
  "WeaponSet3",
]);

function isXmlWhitespaceCode(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isXmlTagStartCode(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code === 0x3a
  );
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function decodeNamedOrNumericEntity(ent: string, rawEntity: string): string {
  if (ent === "lt") return "<";
  if (ent === "gt") return ">";
  if (ent === "amp") return "&";
  if (ent === "quot") return '"';
  if (ent === "apos") return "'";
  if (ent.startsWith("#")) {
    const isHex = ent.startsWith("#x") || ent.startsWith("#X");
    const digits = isHex ? ent.slice(2) : ent.slice(1);
    const valid = isHex ? /^[0-9a-fA-F]+$/.test(digits) : /^[0-9]+$/.test(digits);
    const cp = valid ? Number.parseInt(digits, isHex ? 16 : 10) : -1;
    if (cp >= 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
      return String.fromCodePoint(cp);
    }
  }
  return rawEntity;
}

function decodeXmlEntitiesLinear(input: string): string {
  if (!input.includes("&")) return input;
  const parts: string[] = [];
  const len = input.length;
  let i = 0;
  while (i < len) {
    const amp = input.indexOf("&", i);
    if (amp < 0) {
      parts.push(input.slice(i));
      break;
    }
    if (amp > i) parts.push(input.slice(i, amp));
    const maxEnd = Math.min(len, amp + 13);
    let semi = -1;
    for (let k = amp + 1; k < maxEnd; k += 1) {
      const ch = input.charCodeAt(k);
      if (ch === 0x26) break;
      if (ch === 0x3b) {
        semi = k;
        break;
      }
    }
    if (semi < 0) {
      parts.push("&");
      i = amp + 1;
      continue;
    }
    const ent = input.slice(amp + 1, semi);
    parts.push(decodeNamedOrNumericEntity(ent, input.slice(amp, semi + 1)));
    i = semi + 1;
  }
  return parts.join("");
}

function encodeXmlAttrValue(val: string): string {
  return val
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function encodeXmlTextContent(val: string): string {
  return val.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function canonicalizeDecimalAttrValue(val: string): string {
  if (val === "-0") return "0";
  if (!val.includes(".")) return val;
  const neg = val.charCodeAt(0) === 0x2d;
  const idx = neg ? 1 : 0;
  const dot = val.indexOf(".", idx);
  if (dot <= idx || dot === val.length - 1 || val.indexOf(".", dot + 1) !== -1) return val;
  const intPart = val.slice(idx, dot);
  const fracPart = val.slice(dot + 1);
  if (intPart.length > 1 && intPart.charCodeAt(0) === 0x30) return val;
  for (let k = 0; k < intPart.length; k += 1) {
    const c = intPart.charCodeAt(k);
    if (c < 0x30 || c > 0x39) return val;
  }
  for (let k = 0; k < fracPart.length; k += 1) {
    const c = fracPart.charCodeAt(k);
    if (c < 0x30 || c > 0x39) return val;
  }
  let end = fracPart.length;
  while (end > 0 && fracPart.charCodeAt(end - 1) === 0x30) end -= 1;
  const trimmedFrac = fracPart.slice(0, end);
  const unsigned = trimmedFrac.length > 0 ? `${intPart}.${trimmedFrac}` : intPart;
  if (unsigned === "0") return "0";
  return neg ? `-${unsigned}` : unsigned;
}

function canonicalizeNodeIdList(val: string): string {
  const trimmed = val.trim();
  if (trimmed.length === 0) return "";
  const nums: number[] = [];
  for (const tok of trimmed.split(",")) {
    const t = tok.trim();
    if (t.length === 0) return val;
    for (let k = 0; k < t.length; k += 1) {
      const c = t.charCodeAt(k);
      if (c < 0x30 || c > 0x39) return val;
    }
    const n = Number.parseInt(t, 10);
    if (!Number.isSafeInteger(n)) return val;
    nums.push(n);
  }
  nums.sort((a, b) => a - b);
  return nums.join(",");
}

function normalizeElementAttributes(tag: string, attrs: Map<string, string>): void {
  if (tag === "Skill") {
    if (attrs.get("includeInFullDPS") === "nil") attrs.set("includeInFullDPS", "false");
    if (attrs.get("mainActiveSkillCalcs") === "nil") attrs.set("mainActiveSkillCalcs", "1");
  } else if (tag === "TimelessData") {
    if (attrs.get("socketFilterDistance") === "0") attrs.delete("socketFilterDistance");
  } else if (tag === "Gem") {
    if (attrs.get("statSetIndex") === "nil") attrs.delete("statSetIndex");
    if (attrs.get("statSetIndexCalcs") === "nil") attrs.delete("statSetIndexCalcs");
  } else if (tag === "ConfigSet") {
    if (attrs.get("id") === "1" && attrs.get("title") === "Default") attrs.delete("title");
  } else if (NODE_LIST_CONTAINER_TAGS.has(tag)) {
    const nodesVal = attrs.get("nodes");
    if (nodesVal !== undefined) attrs.set("nodes", canonicalizeNodeIdList(nodesVal));
  }
  for (const [k, v] of attrs.entries()) {
    if (NUMERIC_DECIMAL_ATTR_KEYS.has(k)) {
      const norm = canonicalizeDecimalAttrValue(v);
      if (norm !== v) attrs.set(k, norm);
    }
  }
}

function parseTagHeaderLinear(
  source: string,
  startIdx: number,
  scanState: TagScanState,
): {
  readonly tag: string;
  readonly attrs: Map<string, string>;
  readonly selfClosing: boolean;
  readonly nextIdx: number;
} | null {
  const len = source.length;
  if (startIdx >= len || startIdx > scanState.lastGtIndex) return null;
  if (!isXmlTagStartCode(source.charCodeAt(startIdx))) return null;
  let i = startIdx;
  while (i < len) {
    const c = source.charCodeAt(i);
    if (c === 0x3c || c === 0x22 || c === 0x27 || c === 0x3d) return null;
    if (isXmlWhitespaceCode(c) || c === 0x2f || c === 0x3e) break;
    i += 1;
  }
  const tag = source.slice(startIdx, i);
  const attrs = new Map<string, string>();
  while (i < len) {
    while (i < len && isXmlWhitespaceCode(source.charCodeAt(i))) i += 1;
    if (i >= len) return null;
    const ch = source.charCodeAt(i);
    if (ch === 0x3e) return { tag, attrs, selfClosing: false, nextIdx: i + 1 };
    if (ch === 0x2f) {
      return i + 1 < len && source.charCodeAt(i + 1) === 0x3e
        ? { tag, attrs, selfClosing: true, nextIdx: i + 2 }
        : null;
    }
    if (ch === 0x3c || ch === 0x22 || ch === 0x27 || ch === 0x3d) return null;
    const nameStart = i;
    while (i < len) {
      const nc = source.charCodeAt(i);
      if (nc === 0x3c || nc === 0x22 || nc === 0x27) return null;
      if (isXmlWhitespaceCode(nc) || nc === 0x3d || nc === 0x2f || nc === 0x3e) break;
      i += 1;
    }
    const attrName = source.slice(nameStart, i);
    while (i < len && isXmlWhitespaceCode(source.charCodeAt(i))) i += 1;
    if (i < len && source.charCodeAt(i) === 0x3d) {
      i += 1;
      while (i < len && isXmlWhitespaceCode(source.charCodeAt(i))) i += 1;
      if (i >= len) return null;
      const q = source.charCodeAt(i);
      if (q === 0x3c) return null;
      if (q === 0x22 || q === 0x27) {
        i += 1;
        const limit = q === 0x22 ? scanState.noDoubleQuoteAfter : scanState.noSingleQuoteAfter;
        if (i >= limit) return null;
        const closeQ = source.indexOf(q === 0x22 ? '"' : "'", i);
        if (closeQ < 0) {
          if (q === 0x22) scanState.noDoubleQuoteAfter = Math.min(scanState.noDoubleQuoteAfter, i);
          else scanState.noSingleQuoteAfter = Math.min(scanState.noSingleQuoteAfter, i);
          return null;
        }
        if (attrName.length > 0) {
          attrs.set(attrName, decodeXmlEntitiesLinear(source.slice(i, closeQ)));
        }
        i = closeQ + 1;
      } else {
        const valStart = i;
        while (i < len) {
          const vc = source.charCodeAt(i);
          if (vc === 0x3c || vc === 0x22 || vc === 0x27) return null;
          if (isXmlWhitespaceCode(vc) || vc === 0x2f || vc === 0x3e) break;
          i += 1;
        }
        if (attrName.length > 0) {
          attrs.set(attrName, decodeXmlEntitiesLinear(source.slice(valStart, i)));
        }
      }
    } else if (attrName.length > 0) {
      attrs.set(attrName, "");
    }
  }
  return null;
}

function parseClosingTagLinear(
  source: string,
  startIdx: number,
  lastGtIndex: number,
): { readonly tag: string; readonly nextIdx: number } | null {
  const len = source.length;
  if (startIdx >= len || startIdx > lastGtIndex) return null;
  if (!isXmlTagStartCode(source.charCodeAt(startIdx))) return null;
  let i = startIdx;
  while (i < len) {
    const c = source.charCodeAt(i);
    if (c === 0x3c) return null;
    if (isXmlWhitespaceCode(c) || c === 0x3e) break;
    i += 1;
  }
  const tag = source.slice(startIdx, i);
  while (i < len && isXmlWhitespaceCode(source.charCodeAt(i))) i += 1;
  if (i >= len || source.charCodeAt(i) !== 0x3e) return null;
  return { tag, nextIdx: i + 1 };
}

function formatCanonicalAttrs(attrs: ReadonlyMap<string, string>): string {
  if (attrs.size === 0) return "";
  const sortedAttrKeys = [...attrs.keys()].sort(compareCodePoint);
  let attrStr = "";
  for (const key of sortedAttrKeys) {
    attrStr += ` ${key}="${encodeXmlAttrValue(attrs.get(key) ?? "")}"`;
  }
  return attrStr;
}

function joinSortedStrings(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  items.sort(compareCodePoint);
  return items.join("");
}

function assembleElementBody(
  tag: string,
  children: readonly CanonicalXmlNode[],
  childStrings: readonly string[],
): string {
  if (
    tag !== "Gem" &&
    tag !== "ConfigSet" &&
    tag !== "Calcs" &&
    tag !== "Sockets" &&
    tag !== "Build"
  ) {
    return childStrings.join("");
  }
  const bucketA: string[] = [];
  const bucketB: string[] = [];
  const others: string[] = [];
  for (let idx = 0; idx < children.length; idx += 1) {
    const ch = children[idx];
    const str = childStrings[idx] ?? "";
    const elemTag = ch !== undefined && ch.kind === "element" ? ch.tag : "";
    if (tag === "Gem" && (elemTag === "StatSetIndex" || elemTag === "StatSetCalcsIndex")) {
      bucketA.push(str);
    } else if ((tag === "ConfigSet" || tag === "Calcs") && elemTag === "Input") {
      bucketA.push(str);
    } else if ((tag === "ConfigSet" || tag === "Calcs") && elemTag === "Placeholder") {
      bucketB.push(str);
    } else if (
      (tag === "Sockets" && elemTag === "Socket") ||
      (tag === "Build" && elemTag === "PlayerStat")
    ) {
      bucketA.push(str);
    } else {
      others.push(str);
    }
  }
  if (tag === "Gem") return others.join("") + joinSortedStrings(bucketA);
  if (tag === "ConfigSet" || tag === "Calcs") {
    return joinSortedStrings(bucketA) + joinSortedStrings(bucketB) + others.join("");
  }
  return joinSortedStrings(bucketA) + others.join("");
}

const MAX_UNORDERED_CONTAINER_DEPTH = 32;

function isUnorderedContainerTag(tag: string): boolean {
  return (
    tag === "Gem" || tag === "ConfigSet" || tag === "Calcs" || tag === "Sockets" || tag === "Build"
  );
}

function serializeCanonicalForestIterative(roots: readonly CanonicalXmlNode[]): string {
  const rootParts: string[] = [];
  const stack: SerializeFrame[] = [];

  const enqueueNode = (node: CanonicalXmlNode, targetBuf: string[]): void => {
    if (node.kind === "text") {
      targetBuf.push(encodeXmlTextContent(node.value));
    } else if (node.kind === "comment") {
      targetBuf.push(node.raw);
    } else if (node.children.length === 0) {
      targetBuf.push(`<${node.tag}${formatCanonicalAttrs(node.attrs)}/>`);
    } else {
      targetBuf.push(`<${node.tag}${formatCanonicalAttrs(node.attrs)}>`);
      const collectChildren =
        isUnorderedContainerTag(node.tag) && stack.length < MAX_UNORDERED_CONTAINER_DEPTH;
      stack.push({
        node,
        nextChildIdx: 0,
        parentBuf: targetBuf,
        collectChildren,
        childStrings: [],
        activeChildBuf: null,
      });
    }
  };

  for (const root of roots) {
    enqueueNode(root, rootParts);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top === undefined) break;
      if (top.collectChildren && top.activeChildBuf !== null) {
        top.childStrings.push(top.activeChildBuf.join(""));
        top.activeChildBuf = null;
      }
      if (top.nextChildIdx < top.node.children.length) {
        const child = top.node.children[top.nextChildIdx];
        top.nextChildIdx += 1;
        if (child !== undefined) {
          if (top.collectChildren) {
            const childBuf: string[] = [];
            top.activeChildBuf = childBuf;
            enqueueNode(child, childBuf);
          } else {
            enqueueNode(child, top.parentBuf);
          }
        }
      } else {
        stack.pop();
        if (top.collectChildren) {
          top.parentBuf.push(
            assembleElementBody(top.node.tag, top.node.children, top.childStrings),
          );
        }
        top.parentBuf.push(`</${top.node.tag}>`);
      }
    }
  }
  return rootParts.join("");
}

const MALFORMED_XML_FALLBACK_PREFIX = "\0RAW-MALFORMED-XML\0";

/**
 * Pure O(n) iterative structural XML canonicalizer for Invariant I1 SHA-256 verification.
 * Eliminates harmless PoB2 `import_code` / `SaveDB()` round-trip noise (attribute order,
 * quote style, formatting whitespace/CRLF, self-closing vs empty-pair tags, Lua `tostring(nil)`
 * defaults, unordered Lua `pairs()` map children, and equivalent decimal floats) while strictly
 * preserving all real build mutations (values, item/notes text, ordered lists, and comments)
 * and explicitly rejecting structurally malformed XML (extra/mismatched/unclosed closing tags)
 * via a non-colliding raw fallback so corruption never hashes equal to valid XML.
 */
export function canonicalizePob2XmlDocument(xml: string): string {
  const normalized = xml.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const len = normalized.length;
  const rootChildren: CanonicalXmlNode[] = [];
  const stack: CanonicalXmlElement[] = [];
  const scanState: TagScanState = {
    lastGtIndex: normalized.lastIndexOf(">"),
    noDoubleQuoteAfter: len,
    noSingleQuoteAfter: len,
  };
  let noPiCloseAfter = len;
  let hasStructuralMismatch = false;

  const appendChild = (node: CanonicalXmlNode): void => {
    const parent = stack[stack.length - 1];
    if (parent !== undefined) parent.children.push(node);
    else rootChildren.push(node);
  };

  let i = 0;
  while (i < len) {
    if (normalized.charCodeAt(i) === 0x3c) {
      if (normalized.startsWith("<!--", i)) {
        const endComment = normalized.indexOf("-->", i + 4);
        if (endComment < 0) {
          appendChild({ kind: "comment", raw: normalized.slice(i) });
          break;
        }
        appendChild({ kind: "comment", raw: normalized.slice(i, endComment + 3) });
        i = endComment + 3;
        continue;
      }
      if (normalized.startsWith("<![CDATA[", i)) {
        const endCdata = normalized.indexOf("]]>", i + 9);
        if (endCdata < 0) {
          const val = normalized.slice(i + 9).trim();
          if (val.length > 0) appendChild({ kind: "text", value: val });
          break;
        }
        const val = normalized.slice(i + 9, endCdata).trim();
        if (val.length > 0) appendChild({ kind: "text", value: val });
        i = endCdata + 3;
        continue;
      }
      if (normalized.startsWith("<?", i)) {
        const endPi = i + 2 >= noPiCloseAfter ? -1 : normalized.indexOf("?>", i + 2);
        if (endPi < 0) {
          hasStructuralMismatch = true;
          noPiCloseAfter = Math.min(noPiCloseAfter, i + 2);
          return `${MALFORMED_XML_FALLBACK_PREFIX}${normalized}`;
        }
        i = endPi + 2;
        continue;
      }
      if (normalized.startsWith("</", i)) {
        const closed = parseClosingTagLinear(normalized, i + 2, scanState.lastGtIndex);
        if (closed === null) {
          hasStructuralMismatch = true;
          return `${MALFORMED_XML_FALLBACK_PREFIX}${normalized}`;
        }
        if (stack.length > 0 && stack[stack.length - 1]?.tag === closed.tag) {
          stack.pop();
        } else {
          hasStructuralMismatch = true;
          return `${MALFORMED_XML_FALLBACK_PREFIX}${normalized}`;
        }
        i = closed.nextIdx;
        continue;
      }
      const parsedTag = parseTagHeaderLinear(normalized, i + 1, scanState);
      if (parsedTag === null) {
        hasStructuralMismatch = true;
        return `${MALFORMED_XML_FALLBACK_PREFIX}${normalized}`;
      }
      normalizeElementAttributes(parsedTag.tag, parsedTag.attrs);
      const elem: CanonicalXmlElement = {
        kind: "element",
        tag: parsedTag.tag,
        attrs: parsedTag.attrs,
        children: [],
      };
      appendChild(elem);
      if (!parsedTag.selfClosing) stack.push(elem);
      i = parsedTag.nextIdx;
    } else {
      const nextTag = normalized.indexOf("<", i);
      const rawText = nextTag < 0 ? normalized.slice(i) : normalized.slice(i, nextTag);
      const trimmed = rawText.trim();
      if (trimmed.length > 0) {
        appendChild({ kind: "text", value: decodeXmlEntitiesLinear(trimmed) });
      }
      i = nextTag < 0 ? len : nextTag;
    }
  }

  if (hasStructuralMismatch || stack.length > 0) {
    return `${MALFORMED_XML_FALLBACK_PREFIX}${normalized}`;
  }
  return serializeCanonicalForestIterative(rootChildren);
}
