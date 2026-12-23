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

function decodeXmlEntitiesLinear(input: string): string {
  if (!input.includes("&")) {
    return input;
  }
  const parts: string[] = [];
  let i = 0;
  const len = input.length;
  while (i < len) {
    const amp = input.indexOf("&", i);
    if (amp < 0) {
      parts.push(input.slice(i));
      break;
    }
    if (amp > i) {
      parts.push(input.slice(i, amp));
    }
    const semi = input.indexOf(";", amp + 1);
    if (semi < 0 || semi - amp > 12) {
      parts.push("&");
      i = amp + 1;
      continue;
    }
    const ent = input.slice(amp + 1, semi);
    if (ent === "lt") {
      parts.push("<");
    } else if (ent === "gt") {
      parts.push(">");
    } else if (ent === "amp") {
      parts.push("&");
    } else if (ent === "quot") {
      parts.push('"');
    } else if (ent === "apos") {
      parts.push("'");
    } else if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const hex = ent.slice(2);
      const cp = /^[0-9a-fA-F]+$/.test(hex) ? Number.parseInt(hex, 16) : -1;
      if (cp >= 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
        parts.push(String.fromCodePoint(cp));
      } else {
        parts.push(input.slice(amp, semi + 1));
      }
    } else if (ent.startsWith("#")) {
      const dec = ent.slice(1);
      const cp = /^[0-9]+$/.test(dec) ? Number.parseInt(dec, 10) : -1;
      if (cp >= 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
        parts.push(String.fromCodePoint(cp));
      } else {
        parts.push(input.slice(amp, semi + 1));
      }
    } else {
      parts.push(input.slice(amp, semi + 1));
    }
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
  if (val === "-0") {
    return "0";
  }
  if (!val.includes(".")) {
    return val;
  }
  const neg = val.charCodeAt(0) === 0x2d;
  const idx = neg ? 1 : 0;
  const dot = val.indexOf(".", idx);
  if (dot <= idx || dot === val.length - 1 || val.indexOf(".", dot + 1) !== -1) {
    return val;
  }
  const intPart = val.slice(idx, dot);
  const fracPart = val.slice(dot + 1);
  if (intPart.length > 1 && intPart.charCodeAt(0) === 0x30) {
    return val;
  }
  for (let k = 0; k < intPart.length; k += 1) {
    const c = intPart.charCodeAt(k);
    if (c < 0x30 || c > 0x39) return val;
  }
  for (let k = 0; k < fracPart.length; k += 1) {
    const c = fracPart.charCodeAt(k);
    if (c < 0x30 || c > 0x39) return val;
  }
  let end = fracPart.length;
  while (end > 0 && fracPart.charCodeAt(end - 1) === 0x30) {
    end -= 1;
  }
  const trimmedFrac = fracPart.slice(0, end);
  const unsigned = trimmedFrac.length > 0 ? `${intPart}.${trimmedFrac}` : intPart;
  if (unsigned === "0") {
    return "0";
  }
  return neg ? `-${unsigned}` : unsigned;
}

function canonicalizeNodeIdList(val: string): string {
  const trimmed = val.trim();
  if (trimmed.length === 0) {
    return "";
  }
  const rawTokens = trimmed.split(",");
  const nums: number[] = [];
  for (const tok of rawTokens) {
    const t = tok.trim();
    if (t.length === 0) {
      return val;
    }
    for (let k = 0; k < t.length; k += 1) {
      const c = t.charCodeAt(k);
      if (c < 0x30 || c > 0x39) {
        return val;
      }
    }
    const n = Number.parseInt(t, 10);
    if (!Number.isSafeInteger(n)) {
      return val;
    }
    nums.push(n);
  }
  nums.sort((a, b) => a - b);
  return nums.join(",");
}

function normalizeElementAttributes(tag: string, attrs: Map<string, string>): void {
  if (tag === "Skill") {
    if (attrs.get("includeInFullDPS") === "nil") {
      attrs.set("includeInFullDPS", "false");
    }
    if (attrs.get("mainActiveSkillCalcs") === "nil") {
      attrs.set("mainActiveSkillCalcs", "1");
    }
  } else if (tag === "TimelessData") {
    if (attrs.get("socketFilterDistance") === "0") {
      attrs.delete("socketFilterDistance");
    }
  } else if (tag === "Gem") {
    if (attrs.get("statSetIndex") === "nil") {
      attrs.delete("statSetIndex");
    }
    if (attrs.get("statSetIndexCalcs") === "nil") {
      attrs.delete("statSetIndexCalcs");
    }
  } else if (tag === "ConfigSet") {
    if (attrs.get("id") === "1" && attrs.get("title") === "Default") {
      attrs.delete("title");
    }
  } else if (NODE_LIST_CONTAINER_TAGS.has(tag)) {
    const nodesVal = attrs.get("nodes");
    if (nodesVal !== undefined) {
      attrs.set("nodes", canonicalizeNodeIdList(nodesVal));
    }
  }

  for (const [k, v] of attrs.entries()) {
    if (NUMERIC_DECIMAL_ATTR_KEYS.has(k)) {
      const norm = canonicalizeDecimalAttrValue(v);
      if (norm !== v) {
        attrs.set(k, norm);
      }
    }
  }
}

function parseTagHeaderLinear(
  source: string,
  startIdx: number,
): {
  readonly tag: string;
  readonly attrs: Map<string, string>;
  readonly selfClosing: boolean;
  readonly nextIdx: number;
} | null {
  const len = source.length;
  if (startIdx >= len || !isXmlTagStartCode(source.charCodeAt(startIdx))) {
    return null;
  }
  let i = startIdx;
  while (i < len) {
    const c = source.charCodeAt(i);
    if (isXmlWhitespaceCode(c) || c === 0x2f || c === 0x3e) {
      break;
    }
    i += 1;
  }
  const tag = source.slice(startIdx, i);
  const attrs = new Map<string, string>();
  while (i < len) {
    while (i < len && isXmlWhitespaceCode(source.charCodeAt(i))) {
      i += 1;
    }
    if (i >= len) {
      return null;
    }
    const ch = source.charCodeAt(i);
    if (ch === 0x3e) {
      return { tag, attrs, selfClosing: false, nextIdx: i + 1 };
    }
    if (ch === 0x2f) {
      if (i + 1 < len && source.charCodeAt(i + 1) === 0x3e) {
        return { tag, attrs, selfClosing: true, nextIdx: i + 2 };
      }
      i += 1;
      continue;
    }
    const nameStart = i;
    while (i < len) {
      const nc = source.charCodeAt(i);
      if (isXmlWhitespaceCode(nc) || nc === 0x3d || nc === 0x2f || nc === 0x3e) {
        break;
      }
      i += 1;
    }
    const attrName = source.slice(nameStart, i);
    while (i < len && isXmlWhitespaceCode(source.charCodeAt(i))) {
      i += 1;
    }
    if (i < len && source.charCodeAt(i) === 0x3d) {
      i += 1;
      while (i < len && isXmlWhitespaceCode(source.charCodeAt(i))) {
        i += 1;
      }
      if (i < len) {
        const q = source.charCodeAt(i);
        if (q === 0x22 || q === 0x27) {
          i += 1;
          const closeQ = source.indexOf(q === 0x22 ? '"' : "'", i);
          if (closeQ < 0) {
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
            if (isXmlWhitespaceCode(vc) || vc === 0x2f || vc === 0x3e) {
              break;
            }
            i += 1;
          }
          if (attrName.length > 0) {
            attrs.set(attrName, decodeXmlEntitiesLinear(source.slice(valStart, i)));
          }
        }
      }
    } else if (attrName.length > 0) {
      attrs.set(attrName, "");
    }
  }
  return null;
}

function serializeSortedNodes(nodes: readonly CanonicalXmlNode[]): string {
  if (nodes.length === 0) {
    return "";
  }
  if (nodes.length === 1) {
    const only = nodes[0];
    return only !== undefined ? serializeCanonicalNode(only) : "";
  }
  return nodes.map(serializeCanonicalNode).sort(compareCodePoint).join("");
}

function serializeElementChildren(tag: string, children: readonly CanonicalXmlNode[]): string {
  if (tag === "Gem") {
    const statSets: CanonicalXmlNode[] = [];
    const others: CanonicalXmlNode[] = [];
    for (const ch of children) {
      if (ch.kind === "element" && (ch.tag === "StatSetIndex" || ch.tag === "StatSetCalcsIndex")) {
        statSets.push(ch);
      } else {
        others.push(ch);
      }
    }
    return others.map(serializeCanonicalNode).join("") + serializeSortedNodes(statSets);
  }
  if (tag === "ConfigSet" || tag === "Calcs") {
    const inputs: CanonicalXmlNode[] = [];
    const placeholders: CanonicalXmlNode[] = [];
    const others: CanonicalXmlNode[] = [];
    for (const ch of children) {
      if (ch.kind === "element" && ch.tag === "Input") {
        inputs.push(ch);
      } else if (ch.kind === "element" && ch.tag === "Placeholder") {
        placeholders.push(ch);
      } else {
        others.push(ch);
      }
    }
    return (
      serializeSortedNodes(inputs) +
      serializeSortedNodes(placeholders) +
      others.map(serializeCanonicalNode).join("")
    );
  }
  if (tag === "Sockets" || tag === "Build") {
    const keyTag = tag === "Sockets" ? "Socket" : "PlayerStat";
    const keyed: CanonicalXmlNode[] = [];
    const others: CanonicalXmlNode[] = [];
    for (const ch of children) {
      if (ch.kind === "element" && ch.tag === keyTag) {
        keyed.push(ch);
      } else {
        others.push(ch);
      }
    }
    return serializeSortedNodes(keyed) + others.map(serializeCanonicalNode).join("");
  }
  return children.map(serializeCanonicalNode).join("");
}

function serializeCanonicalNode(node: CanonicalXmlNode): string {
  if (node.kind === "text") {
    return encodeXmlTextContent(node.value);
  }
  if (node.kind === "comment") {
    return node.raw;
  }
  const sortedAttrKeys = [...node.attrs.keys()].sort(compareCodePoint);
  let attrStr = "";
  for (const key of sortedAttrKeys) {
    attrStr += ` ${key}="${encodeXmlAttrValue(node.attrs.get(key) ?? "")}"`;
  }
  if (node.children.length === 0) {
    return `<${node.tag}${attrStr}/>`;
  }
  return `<${node.tag}${attrStr}>${serializeElementChildren(node.tag, node.children)}</${node.tag}>`;
}

/**
 * Pure O(n) structural XML canonicalizer for Invariant I1 SHA-256 verification.
 * Eliminates harmless PoB2 `import_code` / `SaveDB()` round-trip noise (attribute order,
 * quote style, formatting whitespace/CRLF, self-closing vs empty-pair tags, Lua `tostring(nil)`
 * defaults, unordered Lua `pairs()` map children, and equivalent decimal floats) while strictly
 * preserving all real build mutations (values, item/notes text, ordered lists, and comments).
 */
export function canonicalizePob2XmlDocument(xml: string): string {
  const normalized = xml.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const len = normalized.length;
  const rootChildren: CanonicalXmlNode[] = [];
  const stack: CanonicalXmlElement[] = [];

  const appendChild = (node: CanonicalXmlNode): void => {
    const parent = stack[stack.length - 1];
    if (parent !== undefined) {
      parent.children.push(node);
    } else {
      rootChildren.push(node);
    }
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
        const endPi = normalized.indexOf("?>", i + 2);
        if (endPi < 0) break;
        i = endPi + 2;
        continue;
      }
      if (normalized.startsWith("</", i)) {
        const closeEnd = normalized.indexOf(">", i + 2);
        if (closeEnd < 0) break;
        const closeTag = normalized.slice(i + 2, closeEnd).trim();
        if (stack.length > 0 && stack[stack.length - 1]?.tag === closeTag) {
          stack.pop();
        }
        i = closeEnd + 1;
        continue;
      }

      const parsedTag = parseTagHeaderLinear(normalized, i + 1);
      if (parsedTag === null) {
        appendChild({ kind: "text", value: "<" });
        i += 1;
        continue;
      }
      normalizeElementAttributes(parsedTag.tag, parsedTag.attrs);
      const elem: CanonicalXmlElement = {
        kind: "element",
        tag: parsedTag.tag,
        attrs: parsedTag.attrs,
        children: [],
      };
      appendChild(elem);
      if (!parsedTag.selfClosing) {
        stack.push(elem);
      }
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

  return rootChildren.map(serializeCanonicalNode).join("");
}
