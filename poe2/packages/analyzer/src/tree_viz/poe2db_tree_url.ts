// SPDX-License-Identifier: GPL-3.0-only
import { AppError, decodeBase64Url, EXIT_CODES, ownValue } from "@pob4agents/core";
import type {
  DecodedPoe2DbTreeUrl,
  Poe2DbLocale,
  Poe2DbTreeUrlInput,
  Poe2DbTreeUrlResult,
  Poe2DbVisualFeature,
  TreeScene,
  TreeWeaponSetAllocations,
} from "./types.js";

const POE2DB_BASE_URL = "https://poe2db.tw";

/**
 * Verified live against `poe2db.tw` `passive-skill-tree-canvas.4b82f5f6bed5cc64.js`:
 * `1 & flags && t["weaponset" + (i = s.readInt8() - 1)] && t["weaponset" + i].push(n)`
 * Therefore `ws1 -> byte 2`, `ws2 -> byte 3`, `ws3 -> byte 4`.
 */
export const POE2DB_V7_WS_BYTE: Readonly<{
  readonly ws1: 2;
  readonly ws2: 3;
  readonly ws3: 4;
}> = {
  ws1: 2,
  ws2: 3,
  ws3: 4,
} as const;

const V7_FLAG_WEAPON_SET = 1;
const V7_FLAG_OVERRIDE = 2;
const MAX_V6_LIST_LENGTH = 255;

function dedupeU16(ids: readonly number[] | undefined): number[] {
  if (ids === undefined || ids.length === 0) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const raw of ids) {
    const id = Math.trunc(raw);
    if (Number.isInteger(id) && id > 0 && id <= 0xffff && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function isReadonlyNumberMap(
  value: ReadonlyMap<number, number> | Readonly<Record<string, number>>,
): value is ReadonlyMap<number, number> {
  return value instanceof Map;
}

function normalizeOverrideMap(raw: Poe2DbTreeUrlInput["attrOverrides"]): Map<number, number> {
  const out = new Map<number, number>();
  if (raw === undefined) return out;
  const entries: Iterable<readonly [number | string, number | undefined]> = isReadonlyNumberMap(raw)
    ? raw.entries()
    : Object.keys(raw).map((k) => [k, ownValue(raw, k)] as const);
  for (const [k, v] of entries) {
    const id = typeof k === "number" ? Math.trunc(k) : Number.parseInt(k, 10);
    if (
      Number.isInteger(id) &&
      id > 0 &&
      id <= 0xffff &&
      typeof v === "number" &&
      Number.isInteger(v) &&
      v >= 0 &&
      v <= 0xffff
    ) {
      out.set(id, v);
    }
  }
  return out;
}

function pushU32BE(buf: number[], value: number): void {
  const v = value >>> 0;
  buf.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
}

function pushU16BE(buf: number[], value: number): void {
  const v = value & 0xffff;
  buf.push((v >>> 8) & 0xff, v & 0xff);
}

function readU32BE(bytes: Uint8Array, pos: number): number {
  const b0 = bytes[pos] ?? 0;
  const b1 = bytes[pos + 1] ?? 0;
  const b2 = bytes[pos + 2] ?? 0;
  const b3 = bytes[pos + 3] ?? 0;
  return (((b0 << 24) >>> 0) + (b1 << 16) + (b2 << 8) + b3) >>> 0;
}

function readU16BE(bytes: Uint8Array, pos: number): number {
  return ((bytes[pos] ?? 0) << 8) | (bytes[pos + 1] ?? 0);
}

interface DegradationContext {
  readonly scene?: TreeScene | undefined;
  readonly hasVariantOverrides: boolean;
  readonly hasUnencodedExtended: boolean;
  readonly hasUnencodedMasteries: boolean;
}

function detectOmittedVisualFeatures(ctx: DegradationContext): {
  readonly omitted: readonly Poe2DbVisualFeature[];
  readonly recommendLocalHtml: boolean;
  readonly notes: readonly string[];
} {
  const { scene, hasVariantOverrides, hasUnencodedExtended, hasUnencodedMasteries } = ctx;
  const omitted = new Set<Poe2DbVisualFeature>();
  const notes: string[] = [];

  if (scene !== undefined) {
    const allTabs = scene.tabs.length > 0 ? scene.tabs : [scene];
    if (scene.tabs.length > 1) {
      omitted.add("multi_tab");
      notes.push("编年史纯树链接仅支持单视图，无法同屏切换多 Tab 方案。");
    }
    for (const t of allTabs) {
      if (t.diff !== undefined && (t.diff.added.length > 0 || t.diff.removed.length > 0)) {
        omitted.add("diff_overlay");
      }
      for (const j of t.jewels) {
        if (j.kind === "controlled_metamorphosis") omitted.add("jewel_dual_rings");
        else if (j.kind === "time_lost" || j.kind === "against_the_darkness")
          omitted.add("jewel_circles");
        else if (j.kind === "from_nothing") omitted.add("from_nothing_halo");
        else if (j.kind === "entwined_realities") omitted.add("entwined_realities_halo");
        else if (j.kind === "anoint" || j.kind === "megalomaniac") omitted.add("anoint_markers");
        else if (j.kind === "undying_hate" && j.r01Disclaimer !== undefined)
          omitted.add("undying_hate_r01_badge");
      }
      if (t.callouts.length > 0) omitted.add("callouts");
      if (t.paths.length > 0) omitted.add("paths");
    }
    if (scene.anoints.length > 0) {
      omitted.add("anoint_markers");
    }
    if (scene.variantOverrides.size > 0) {
      omitted.add("variant_overrides");
    }
  }
  if (hasVariantOverrides) {
    omitted.add("variant_overrides");
  }
  if (hasUnencodedExtended) {
    omitted.add("extended_nodes");
  }
  if (hasUnencodedMasteries) {
    omitted.add("mastery_effects");
  }

  if (omitted.has("diff_overlay")) {
    notes.push("编年史纯树链接无法显示红删/绿加 Diff，仅代表单套目标天赋。");
  }
  if (omitted.has("jewel_dual_rings")) {
    notes.push("编年史不支持 1.0 受控的蜕变 8 档精准双环参数化展示，建议配发本地交互 HTML。");
  }
  if (
    omitted.has("jewel_circles") ||
    omitted.has("from_nothing_halo") ||
    omitted.has("entwined_realities_halo")
  ) {
    notes.push("编年史链接无法携带多圈珠宝重叠热点、无中生有或纠缠实相 Keystone 半径圈。");
  }
  if (omitted.has("undying_hate_r01_badge")) {
    notes.push("不朽之恨 R-01 影响圈警示在编年史链接中不可见。");
  }
  if (omitted.has("variant_overrides")) {
    notes.push("编年史纯树链接未编码节点变体选择（variantOverrides），请在导入或本地视图核对。");
  }
  if (omitted.has("extended_nodes")) {
    notes.push("扩展/星团节点（extendedNodes）未写入当前编年史纯树载荷。");
  }
  if (omitted.has("mastery_effects")) {
    notes.push("专精效果（masteryEffects）未写入当前编年史纯树载荷。");
  }

  const ordered = [...omitted];
  const recommendLocalHtml =
    omitted.has("diff_overlay") ||
    omitted.has("jewel_dual_rings") ||
    omitted.has("jewel_circles") ||
    omitted.has("from_nothing_halo") ||
    omitted.has("entwined_realities_halo") ||
    omitted.has("undying_hate_r01_badge") ||
    omitted.has("multi_tab");

  return { omitted: ordered, recommendLocalHtml, notes };
}

/**
 * Pure offline encoder for `https://poe2db.tw/{cn|tw|us}/passive-skill-tree/<base64url>`.
 * Auto-selects compact **v6** when WS3 & overrides are empty and node counts fit `<= 255`,
 * or full 1.0 **v7** whenever WS3, attribute overrides, or `> 255` nodes are present.
 */
export function encodePoe2DbTreeUrl(input: Poe2DbTreeUrlInput): Poe2DbTreeUrlResult {
  const locale: Poe2DbLocale = input.locale ?? "cn";
  const classId = Math.trunc(input.classId);
  if (!Number.isInteger(classId) || classId < 0 || classId > 255) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid PoE2 classId '${String(input.classId)}' for PoE2DB tree URL encoding (expected 0..255).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const ascendClassId = Math.trunc(input.ascendClassId ?? 0) & 3;
  const secondaryAscendClassId = Math.trunc(input.secondaryAscendClassId ?? 0) & 3;
  const ascPacked = (ascendClassId & 3) | ((secondaryAscendClassId & 3) << 2);

  const ws1 = dedupeU16(input.weaponSets?.ws1);
  const ws2 = dedupeU16(input.weaponSets?.ws2);
  const ws3 = dedupeU16(input.weaponSets?.ws3);
  const overrides = normalizeOverrideMap(input.attrOverrides);

  const allNodesSet = new Set<number>(dedupeU16(input.nodes));
  for (const id of ws1) allNodesSet.add(id);
  for (const id of ws2) allNodesSet.add(id);
  for (const id of ws3) allNodesSet.add(id);
  for (const id of overrides.keys()) allNodesSet.add(id);
  const allNodes = [...allNodesSet];

  const mustUseV7 =
    input.forceVersion === 7 ||
    ws3.length > 0 ||
    overrides.size > 0 ||
    allNodes.length > MAX_V6_LIST_LENGTH ||
    ws1.length > MAX_V6_LIST_LENGTH ||
    ws2.length > MAX_V6_LIST_LENGTH;

  if (input.forceVersion === 6 && mustUseV7 && input.forceVersion !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot force PoE2DB v6 encoding when WS3, attribute overrides, or >255 nodes are present; use v7.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const version: 6 | 7 = mustUseV7 ? 7 : 6;
  const bytes: number[] = [];
  pushU32BE(bytes, version);
  bytes.push(classId & 0xff, ascPacked & 0xff);

  if (version === 6) {
    bytes.push(allNodes.length & 0xff);
    for (const id of allNodes) pushU16BE(bytes, id);
    bytes.push(0); // extended_hashes count
    bytes.push(0); // mastery_effect count
    bytes.push(ws1.length & 0xff);
    for (const id of ws1) pushU16BE(bytes, id);
    bytes.push(ws2.length & 0xff);
    for (const id of ws2) pushU16BE(bytes, id);
  } else {
    const wsByteByNode = new Map<number, number>();
    for (const id of ws1) wsByteByNode.set(id, POE2DB_V7_WS_BYTE.ws1);
    for (const id of ws2) wsByteByNode.set(id, POE2DB_V7_WS_BYTE.ws2);
    for (const id of ws3) wsByteByNode.set(id, POE2DB_V7_WS_BYTE.ws3);

    pushU16BE(bytes, allNodes.length);
    for (const id of allNodes) {
      const wsByte = wsByteByNode.get(id);
      const ovVal = overrides.get(id);
      let flags = 0;
      if (wsByte !== undefined) flags |= V7_FLAG_WEAPON_SET;
      if (ovVal !== undefined) flags |= V7_FLAG_OVERRIDE;
      pushU16BE(bytes, id);
      pushU16BE(bytes, flags);
      if (wsByte !== undefined) bytes.push(wsByte & 0xff);
      if (ovVal !== undefined) pushU16BE(bytes, ovVal);
    }
  }

  const payload = Buffer.from(bytes).toString("base64url");
  const url = `${POE2DB_BASE_URL}/${locale}/passive-skill-tree/${payload}`;
  const variantOverrides = normalizeOverrideMap(input.variantOverrides);
  const degradation = detectOmittedVisualFeatures({
    scene: input.scene,
    hasVariantOverrides: variantOverrides.size > 0,
    hasUnencodedExtended: (input.extendedNodes?.length ?? 0) > 0,
    hasUnencodedMasteries: (input.masteryEffects?.length ?? 0) > 0,
  });

  return {
    url,
    payload,
    version,
    locale,
    nodeCount: allNodes.length,
    weaponSetCounts: { ws1: ws1.length, ws2: ws2.length, ws3: ws3.length },
    overrideCount: overrides.size,
    omittedVisualFeatures: degradation.omitted,
    recommendLocalHtml: degradation.recommendLocalHtml,
    degradationNotes: degradation.notes,
  };
}

function extractPayloadSegment(urlOrPayload: string): string {
  const trimmed = urlOrPayload.trim();
  if (trimmed.includes("://")) {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split("/").filter((s) => s.length > 0);
    const last = segments[segments.length - 1];
    if (last === undefined || last.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "PoE2DB passive tree URL is missing its base64url payload segment.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return last;
  }
  return trimmed;
}

/**
 * Companion v6/v7 decoder matching PoE2DB `passive-skill-tree-canvas` binary layout
 * for round-trip verification (v6 + v7 + WS1/2/3 + attrOverrides).
 */
export function decodePoe2DbTreeUrl(urlOrPayload: string): DecodedPoe2DbTreeUrl {
  const payload = extractPayloadSegment(urlOrPayload);
  const bytes = decodeBase64Url(payload);
  if (bytes.length < 7) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Truncated PoE2DB passive tree payload (${bytes.length} bytes).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const version = readU32BE(bytes, 0);
  if (version !== 6 && version !== 7) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported PoE2DB passive tree payload version ${version} (expected 6 or 7).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const classId = bytes[4] ?? 0;
  const ascByte = bytes[5] ?? 0;
  const ascendClassId = ascByte & 3;
  const secondaryAscendClassId = (ascByte >>> 2) & 3;

  const nodes: number[] = [];
  const extendedNodes: number[] = [];
  const masteryEffects: Array<{ readonly effectId: number; readonly nodeId: number }> = [];
  const ws1: number[] = [];
  const ws2: number[] = [];
  const ws3: number[] = [];
  const attrOverrides = new Map<number, number>();

  if (version === 7) {
    if (bytes.length < 8) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Truncated PoE2DB v7 payload header.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const count = readU16BE(bytes, 6);
    let pos = 8;
    for (let i = 0; i < count; i += 1) {
      if (pos + 4 > bytes.length) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Truncated PoE2DB v7 node entry ${i} of ${count}.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      const nodeId = readU16BE(bytes, pos);
      const flags = readU16BE(bytes, pos + 2);
      pos += 4;
      nodes.push(nodeId);
      if ((flags & V7_FLAG_WEAPON_SET) !== 0) {
        if (pos + 1 > bytes.length) {
          throw new AppError(
            "POE2-INVALID-ARGS",
            "InvalidArgs",
            `Truncated PoE2DB v7 weapon-set byte on node #${nodeId}.`,
            { exitCode: EXIT_CODES.INVALID_ARGS },
          );
        }
        const wsIdx = (bytes[pos] ?? 0) - 1;
        pos += 1;
        if (wsIdx === 1) ws1.push(nodeId);
        else if (wsIdx === 2) ws2.push(nodeId);
        else if (wsIdx === 3) ws3.push(nodeId);
      }
      if ((flags & V7_FLAG_OVERRIDE) !== 0) {
        if (pos + 2 > bytes.length) {
          throw new AppError(
            "POE2-INVALID-ARGS",
            "InvalidArgs",
            `Truncated PoE2DB v7 override value on node #${nodeId}.`,
            { exitCode: EXIT_CODES.INVALID_ARGS },
          );
        }
        const ovVal = readU16BE(bytes, pos);
        pos += 2;
        attrOverrides.set(nodeId, ovVal);
      }
    }
  } else {
    let pos = 6;
    const readCount = (label: string): number => {
      if (pos >= bytes.length) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Truncated PoE2DB v6 payload missing ${label} count.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      const cnt = bytes[pos] ?? 0;
      pos += 1;
      return cnt;
    };
    const readU16List = (cnt: number, target: number[], label: string): void => {
      if (pos + cnt * 2 > bytes.length) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Truncated PoE2DB v6 ${label} list.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      for (let i = 0; i < cnt; i += 1) {
        target.push(readU16BE(bytes, pos));
        pos += 2;
      }
    };

    readU16List(readCount("nodes"), nodes, "nodes");
    readU16List(readCount("extended"), extendedNodes, "extended");
    const masteryCnt = readCount("mastery");
    if (pos + masteryCnt * 4 > bytes.length) {
      throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Truncated PoE2DB v6 mastery list.", {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
    for (let i = 0; i < masteryCnt; i += 1) {
      masteryEffects.push({
        effectId: readU16BE(bytes, pos),
        nodeId: readU16BE(bytes, pos + 2),
      });
      pos += 4;
    }
    if (pos < bytes.length) {
      readU16List(readCount("weaponset1"), ws1, "weaponset1");
    }
    if (pos < bytes.length) {
      readU16List(readCount("weaponset2"), ws2, "weaponset2");
    }
  }

  const weaponSets: TreeWeaponSetAllocations = { ws1, ws2, ws3 };
  return {
    version,
    classId,
    ascendClassId,
    secondaryAscendClassId,
    nodes,
    extendedNodes,
    masteryEffects,
    weaponSets,
    attrOverrides,
  };
}
