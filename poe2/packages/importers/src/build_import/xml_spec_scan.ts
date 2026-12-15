// SPDX-License-Identifier: GPL-3.0-only

const TREE_BLOCK_RE = /<Tree\b([^>]*)>([\s\S]*?)<\/Tree\s*>/i;
const EMPTY_TREE_RE = /<Tree\b[^>]*\/>/i;
const SPEC_ATTRS_RE = /<Spec\b([^>]*)>/gi;
const ACTIVE_SPEC_ATTR_RE = /\bactiveSpec\s*=\s*["']\s*(\d+)\s*["']/i;
const NODES_ATTR_RE = /\bnodes\s*=\s*["']([^"']*)["']/i;
const FIRST_SPEC_NODES_RE = /<Spec\b[^>]*\bnodes\s*=\s*["']([^"']*)["']/i;

function stripXmlCommentsOnce(text: string): string {
  let out = "";
  let cursor = 0;
  let removed = false;
  while (cursor < text.length) {
    const open = text.indexOf("<!--", cursor);
    if (open === -1) {
      out += text.slice(cursor);
      break;
    }
    const close = text.indexOf("-->", open + 4);
    if (close === -1) {
      out += text.slice(cursor);
      break;
    }
    out += text.slice(cursor, open);
    cursor = close + 3;
    removed = true;
  }
  return removed ? out : text;
}

function collapseDeepXmlCommentSplices(text: string): string {
  const out: number[] = [];
  let openPos = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    out.push(ch);
    const n = out.length;
    if (openPos === -1) {
      if (ch === 45 && n >= 4 && out[n - 4] === 60 && out[n - 3] === 33 && out[n - 2] === 45) {
        openPos = n - 4;
      }
    } else if (ch === 62 && n - openPos >= 7 && out[n - 3] === 45 && out[n - 2] === 45) {
      out.length = openPos;
      openPos = -1;
    }
  }
  let result = "";
  const chunkSize = 8192;
  for (let start = 0; start < out.length; start += chunkSize) {
    result += String.fromCharCode(...out.slice(start, start + chunkSize));
  }
  return result;
}

function stripXmlComments(xmlText: string): string {
  let cur = xmlText;
  for (let pass = 0; pass < 8; pass += 1) {
    if (!cur.includes("<!--")) {
      return cur;
    }
    const next = stripXmlCommentsOnce(cur);
    if (next === cur) {
      return cur;
    }
    cur = next;
  }
  return cur.includes("<!--") ? collapseDeepXmlCommentSplices(cur) : cur;
}

/**
 * Attributes of the active `<Spec>`: the `<Tree activeSpec>`-th of all specs
 * in the tree (the first when out of range), as PoB and the oracle pick it.
 */
export function findActiveSpecAttrs(xmlText: string): string | undefined {
  const xml = stripXmlComments(xmlText);
  const tree = TREE_BLOCK_RE.exec(xml);
  if (tree === null) {
    return EMPTY_TREE_RE.test(xml) ? "" : undefined;
  }
  const specs = [...(tree[2] ?? "").matchAll(SPEC_ATTRS_RE)].map((m) => m[1] ?? "");
  const rawActive = ACTIVE_SPEC_ATTR_RE.exec(tree[1] ?? "")?.[1];
  const activeIdx = rawActive !== undefined ? Number.parseInt(rawActive, 10) : 1;
  return (activeIdx >= 1 && activeIdx <= specs.length ? specs[activeIdx - 1] : specs[0]) ?? "";
}

/** Sorted passive node ids of the active spec. */
export function extractActiveSpecNodeIds(xmlText: string): number[] {
  if (!xmlText.includes("<Spec")) {
    return [];
  }
  const activeAttrs = findActiveSpecAttrs(xmlText);
  const chosen =
    activeAttrs !== undefined
      ? (NODES_ATTR_RE.exec(activeAttrs)?.[1] ?? "")
      : (FIRST_SPEC_NODES_RE.exec(xmlText)?.[1] ?? "");
  const seen = new Set<number>();
  const numRe = /\d+/g;
  let nm = numRe.exec(chosen);
  while (nm !== null) {
    seen.add(Number.parseInt(nm[0], 10));
    nm = numRe.exec(chosen);
  }
  return [...seen].sort((a, b) => a - b);
}
