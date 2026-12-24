// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  decodeBase64Url,
  EXIT_CODES,
  echoArg,
  echoUrl,
  encodeBase64Url,
  isPrototypePollutionKey,
  ownValue,
  redactSecrets,
  trimTrailingChars,
} from "@pob4agents/core";

/** Upper bound on base64url Atlas / Genesis payload length to reject malformed oversized inputs. */
export const MAX_ATLAS_PAYLOAD_CHARS = 8_192;
export const POE2DB_ATLAS_BINARY_VERSION = 6;

const POE2DB_HOSTS: ReadonlySet<string> = new Set(["poe2db.tw", "www.poe2db.tw"]);
const LOCALE_SEG_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i;
const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

export type Poe2dbAtlasTreeType = "atlas" | "genesis";
export type Poe2dbUrlLang = "en" | "zh-CN" | "zh-TW";

export interface DecodedAtlasTreePayload {
  readonly version: number;
  readonly nodeIds: readonly number[];
  readonly variantSelections: ReadonlyMap<number, number>;
  readonly trailingBytes: number;
}

export interface DecodedAtlasTreeUrl extends DecodedAtlasTreePayload {
  readonly treeType: Poe2dbAtlasTreeType;
  readonly payload: string;
}

export interface EncodeAtlasTreeInput {
  readonly nodeIds: readonly number[];
  readonly variantSelections?:
    | ReadonlyMap<number, number>
    | Readonly<Record<string, number>>
    | undefined;
  readonly version?: number | undefined;
}

function codecError(message: string): AppError {
  return new AppError("POE2-INVALID-ARGS", "InvalidArgs", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

function validatePayloadSyntax(payload: string): void {
  if (payload.length === 0) {
    throw codecError("Atlas tree payload is empty.");
  }
  if (payload.length > MAX_ATLAS_PAYLOAD_CHARS) {
    throw codecError(`Atlas tree payload exceeds ${MAX_ATLAS_PAYLOAD_CHARS} character limit.`);
  }
  if (!BASE64URL_RE.test(payload)) {
    throw codecError("Atlas tree payload contains illegal base64url characters.");
  }
  const eqIdx = payload.indexOf("=");
  if (eqIdx >= 0 && payload.length % 4 !== 0) {
    throw codecError("Malformed base64url padding in Atlas tree payload.");
  }
  const unpaddedLen = eqIdx >= 0 ? eqIdx : payload.length;
  if (unpaddedLen % 4 === 1) {
    throw codecError("Malformed base64url length in Atlas tree payload.");
  }
}

function readU16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU32(bytes: Uint8Array, offset: number): number {
  const b0 = bytes[offset] ?? 0;
  const b1 = bytes[offset + 1] ?? 0;
  const b2 = bytes[offset + 2] ?? 0;
  const b3 = bytes[offset + 3] ?? 0;
  return ((b0 << 24) >>> 0) + (b1 << 16) + (b2 << 8) + b3;
}

function writeU16(target: number[], value: number): void {
  target.push((value >>> 8) & 0xff, value & 0xff);
}

function writeU32(target: number[], value: number): void {
  target.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function assertU16Id(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw codecError(`Invalid ${label} '${String(value)}' (expected integer 0..65535).`);
  }
}

function isNumberMap(
  raw: ReadonlyMap<number, number> | Readonly<Record<string, number>>,
): raw is ReadonlyMap<number, number> {
  return raw instanceof Map;
}

function normalizeVariantSelections(
  raw: ReadonlyMap<number, number> | Readonly<Record<string, number>> | undefined,
): Map<number, number> {
  const map = new Map<number, number>();
  if (raw === undefined) {
    return map;
  }
  if (isNumberMap(raw)) {
    for (const [nodeId, effectId] of raw.entries()) {
      assertU16Id(nodeId, "variant nodeId");
      assertU16Id(effectId, "variant effectId");
      map.set(nodeId, effectId);
    }
    return map;
  }
  for (const key of Object.keys(raw)) {
    if (isPrototypePollutionKey(key)) {
      throw codecError(`Forbidden prototype key '${echoArg(key)}' in variantSelections.`);
    }
    if (!/^\d+$/.test(key)) {
      throw codecError(`Invalid numeric nodeId key '${echoArg(key)}' in variantSelections.`);
    }
    const nodeId = Number.parseInt(key, 10);
    const effectId = ownValue(raw, key);
    if (typeof effectId !== "number") {
      throw codecError(`Missing numeric effectId for node '${key}' in variantSelections.`);
    }
    assertU16Id(nodeId, "variant nodeId");
    assertU16Id(effectId, "variant effectId");
    map.set(nodeId, effectId);
  }
  return map;
}

/**
 * Encode Atlas or Genesis tree node allocations + variantSelections into a poe2db-compatible
 * v6 `base64url` binary payload (`passive-skill-tree-canvas.js` `getUrlLink()` wire format).
 */
export function encodePoe2dbAtlasPayload(input: EncodeAtlasTreeInput): string {
  const version = input.version ?? POE2DB_ATLAS_BINARY_VERSION;
  if (version !== 6) {
    throw codecError(`Unsupported Atlas encode version ${version} (expected 6).`);
  }
  const uniqueNodes = [...new Set(input.nodeIds)].sort((a, b) => a - b);
  for (const nid of uniqueNodes) {
    assertU16Id(nid, "nodeId");
  }
  if (uniqueNodes.length > 255) {
    throw codecError(
      `Too many allocated nodes (${uniqueNodes.length}) for poe2db v6 payload (max 255).`,
    );
  }

  const variants = normalizeVariantSelections(input.variantSelections);
  if (variants.size > 255) {
    throw codecError(
      `Too many variant selections (${variants.size}) for poe2db v6 payload (max 255).`,
    );
  }

  const bytes: number[] = [];
  writeU32(bytes, version);
  bytes.push(0); // CharactersID = 0
  bytes.push(0); // AscendancyID = 0
  bytes.push(uniqueNodes.length);
  for (const nid of uniqueNodes) {
    writeU16(bytes, nid);
  }
  bytes.push(0); // extended_hashes length = 0
  bytes.push(variants.size);
  const sortedVariantNodes = [...variants.keys()].sort((a, b) => a - b);
  for (const nodeId of sortedVariantNodes) {
    const effectId = variants.get(nodeId) ?? 0;
    // poe2db wire order: appendInt16(effectId), appendInt16(nodeId)
    writeU16(bytes, effectId);
    writeU16(bytes, nodeId);
  }
  return encodeBase64Url(Uint8Array.from(bytes));
}

/**
 * Decode a poe2db `base64url` Atlas / Genesis binary payload (supports v4, v5, v6, and v7).
 */
export function decodePoe2dbAtlasPayload(rawPayload: string): DecodedAtlasTreePayload {
  const trimmed = rawPayload.trim();
  validatePayloadSyntax(trimmed);
  const bytes = decodeBase64Url(trimmed);
  if (bytes.length < 6) {
    throw codecError(
      `Truncated Atlas payload (${bytes.length} bytes; minimum 6-byte header required).`,
    );
  }

  const version = readU32(bytes, 0);
  if (version < 4 || version > 10) {
    throw codecError(`Unsupported Atlas payload binary version ${version} (expected 4..10).`);
  }

  const nodeIds: number[] = [];
  const seen = new Set<number>();
  const variantSelections = new Map<number, number>();
  const addNode = (id: number): void => {
    if (!seen.has(id)) {
      seen.add(id);
      nodeIds.push(id);
    }
  };

  let cursor = 6;
  if (version >= 7) {
    if (cursor + 2 > bytes.length) {
      throw codecError(`Truncated v${version} Atlas payload missing node count.`);
    }
    const count = readU16(bytes, cursor);
    cursor += 2;
    for (let i = 0; i < count; i += 1) {
      if (cursor + 4 > bytes.length) {
        throw codecError(`Truncated v${version} Atlas payload at node ${i}/${count}.`);
      }
      const nodeId = readU16(bytes, cursor);
      const flags = readU16(bytes, cursor + 2);
      cursor += 4;
      addNode(nodeId);
      if ((flags & 1) !== 0) {
        if (cursor + 1 > bytes.length) {
          throw codecError(`Truncated v${version} Atlas payload weapon-set byte.`);
        }
        cursor += 1;
      }
      if ((flags & 2) !== 0) {
        if (cursor + 2 > bytes.length) {
          throw codecError(`Truncated v${version} Atlas payload variant effect id.`);
        }
        const effectId = readU16(bytes, cursor);
        cursor += 2;
        variantSelections.set(nodeId, effectId);
      }
    }
    return {
      version,
      nodeIds,
      variantSelections,
      trailingBytes: Math.max(0, bytes.length - cursor),
    };
  }

  if (version === 4) {
    const remaining = bytes.length - cursor;
    if (remaining % 2 !== 0) {
      throw codecError(`Truncated v4 Atlas payload (${remaining} remaining bytes).`);
    }
    while (cursor + 2 <= bytes.length) {
      addNode(readU16(bytes, cursor));
      cursor += 2;
    }
    return { version, nodeIds, variantSelections, trailingBytes: 0 };
  }

  // v5 / v6
  if (cursor >= bytes.length) {
    throw codecError(`Truncated v${version} Atlas payload missing node count.`);
  }
  const nodeCount = bytes[cursor] ?? 0;
  cursor += 1;
  const nodesEnd = cursor + nodeCount * 2;
  if (nodesEnd > bytes.length) {
    throw codecError(
      `Truncated v${version} Atlas node list (declared ${nodeCount} nodes, buffer ${bytes.length} bytes).`,
    );
  }
  for (let pos = cursor; pos < nodesEnd; pos += 2) {
    addNode(readU16(bytes, pos));
  }
  cursor = nodesEnd;

  if (cursor < bytes.length) {
    const extCount = bytes[cursor] ?? 0;
    cursor += 1;
    const extEnd = cursor + extCount * 2;
    if (extEnd > bytes.length) {
      throw codecError(`Truncated v${version} Atlas extended node list (declared ${extCount}).`);
    }
    cursor = extEnd;
  }

  if (version >= 6 && cursor < bytes.length) {
    const variantCount = bytes[cursor] ?? 0;
    cursor += 1;
    const varEnd = cursor + variantCount * 4;
    if (varEnd > bytes.length) {
      throw codecError(`Truncated v6 Atlas variant list (declared ${variantCount}).`);
    }
    for (let pos = cursor; pos < varEnd; pos += 4) {
      const effectId = readU16(bytes, pos);
      const nodeId = readU16(bytes, pos + 2);
      variantSelections.set(nodeId, effectId);
    }
    cursor = varEnd;
  }

  return {
    version,
    nodeIds,
    variantSelections,
    trailingBytes: Math.max(0, bytes.length - cursor),
  };
}

/**
 * Build a clickable poe2db.tw preview URL for an Atlas Skill Tree or Genesis Tree allocation.
 */
export function buildPoe2dbAtlasUrl(
  treeType: Poe2dbAtlasTreeType,
  input: EncodeAtlasTreeInput,
  lang: Poe2dbUrlLang = "zh-CN",
): string {
  const payload = encodePoe2dbAtlasPayload(input);
  const localeSeg = lang === "zh-CN" ? "cn" : lang === "zh-TW" ? "tw" : "us";
  const routeSeg = treeType === "genesis" ? "the-genesis-tree" : "atlas-skill-tree";
  return `https://poe2db.tw/${localeSeg}/${routeSeg}/${payload}`;
}

/**
 * Parse and decode a poe2db.tw Atlas Skill Tree or Genesis Tree URL (or bare payload if `fallbackTree` given).
 */
export function decodePoe2dbAtlasUrl(
  rawInput: string,
  fallbackTree?: Poe2dbAtlasTreeType | undefined,
): DecodedAtlasTreeUrl {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    throw codecError("Atlas tree URL or payload is empty.");
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed.charCodeAt(i);
    if (ch <= 0x20 || ch === 0x7f) {
      throw codecError("Atlas tree URL contains whitespace or control characters.");
    }
  }

  if (!trimmed.includes("://")) {
    if (fallbackTree === undefined) {
      throw codecError(
        `Expected a poe2db.tw Atlas/Genesis URL or specify fallbackTree (got '${echoArg(trimmed)}').`,
      );
    }
    const decoded = decodePoe2dbAtlasPayload(trimmed);
    return { ...decoded, treeType: fallbackTree, payload: trimmed };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw codecError(`Invalid Atlas tree URL: '${echoUrl(redactSecrets(trimmed))}'.`);
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "https:" && protocol !== "http:") {
    throw codecError("Only http:// and https:// poe2db.tw Atlas URLs are allowed.");
  }
  if (parsed.username.length > 0 || parsed.password.length > 0 || parsed.port.length > 0) {
    throw codecError("Embedded credentials and custom ports are forbidden in Atlas URLs.");
  }
  const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  if (!POE2DB_HOSTS.has(host)) {
    throw codecError(`Unsupported Atlas tree host '${echoArg(host)}' (expected poe2db.tw).`);
  }

  const segments = trimTrailingChars(parsed.pathname, "/")
    .split("/")
    .filter((s) => s.length > 0);
  let routeIdx = 0;
  if (segments.length >= 2 && LOCALE_SEG_RE.test(segments[0] ?? "")) {
    routeIdx = 1;
  }
  const route = (segments[routeIdx] ?? "").toLowerCase();
  let treeType: Poe2dbAtlasTreeType;
  if (route === "atlas-skill-tree") {
    treeType = "atlas";
  } else if (route === "the-genesis-tree") {
    treeType = "genesis";
  } else {
    throw codecError(
      `Unsupported poe2db tree route '${echoArg(route)}' (expected atlas-skill-tree or the-genesis-tree).`,
    );
  }

  const rest = segments.slice(routeIdx + 1);
  if (rest.length !== 1 || rest[0] === undefined) {
    throw codecError(
      "poe2db Atlas/Genesis URL must contain exactly one base64url payload segment.",
    );
  }
  const payload = rest[0];
  const decoded = decodePoe2dbAtlasPayload(payload);
  return { ...decoded, treeType, payload };
}
