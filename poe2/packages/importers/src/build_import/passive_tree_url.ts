// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  CrossGameError,
  decodeBase64Url,
  EXIT_CODES,
  echoArg,
  echoUrl,
  redactSecrets,
  trimTrailingChars,
  validateBuildXml,
  xmlToShareCode,
} from "@pob4agents/core";
import { pob2XmlAttr } from "./xml_text.js";

/** Upper bound on base64url passive-tree payload length to reject malformed oversized URLs. */
export const MAX_PASSIVE_TREE_PAYLOAD_CHARS = 8_192;

const GGG_TREE_HOSTS: ReadonlySet<string> = new Set([
  "pathofexile.com",
  "www.pathofexile.com",
  "pathofexile2.com",
  "www.pathofexile2.com",
]);
const POE2DB_TREE_HOSTS: ReadonlySet<string> = new Set(["poe2db.tw", "www.poe2db.tw"]);

const SCHEME_PREFIX_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const LOCALE_SEGMENT_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i;
const POE1_TREE_VERSION_SEG_RE = /^(?:2|3)\.\d+(?:\.\d+)?$/;
const POE2_TREE_VERSION_SEG_RE = /^([01])\.(\d+)(?:\.\d+)?$/;
const POE2_1_0_TREE_VERSION_RE = /^1_\d+/;
const BASE64URL_PAYLOAD_RE = /^[A-Za-z0-9_-]+={0,2}$/;

const POE1_ONLY_CLASS_NAMES: ReadonlySet<string> = new Set(["marauder", "templar", "scion"]);
const POE1_UNRELEASED_CLASS_IDS: ReadonlyMap<number, string> = new Map([
  [0, "Marauder"],
  [5, "Templar"],
]);
const POE2_1_0_SHARED_CLASS_NAMES: ReadonlyMap<number, string> = new Map([
  [3, "Duelist"],
  [4, "Shadow"],
]);

type BuiltinClassTuple = readonly [number, string, readonly string[]];

/**
 * Official GGG PoE2 1.0.0 playable class & ascendancy table (10 classes / 27 ascendancies),
 * aligned with `assets/data/tree_1_0.lua.gz` (`integerId` and 1-based `ascendancies` order).
 */
const BUILTIN_POE2_1_0_CLASSES: readonly BuiltinClassTuple[] = [
  [1, "Witch", ["Infernalist", "Blood Mage", "Lich", "Abyssal Lich"]],
  [2, "Ranger", ["Deadeye", "Pathfinder"]],
  [3, "Duelist", ["Master at Arms", "Knight"]],
  [4, "Shadow", ["Assassin", "Infiltrator"]],
  [6, "Warrior", ["Titan", "Warbringer", "Smith of Kitava"]],
  [7, "Sorceress", ["Stormweaver", "Chronomancer", "Disciple of Varashta"]],
  [8, "Huntress", ["Amazon", "Spirit Walker", "Ritualist"]],
  [9, "Mercenary", ["Tactician", "Witchhunter", "Gemling Legionnaire"]],
  [10, "Monk", ["Martial Artist", "Invoker", "Acolyte of Chayula"]],
  [11, "Druid", ["Oracle", "Shaman"]],
];

export type PassiveTreeSourceSite = "ggg" | "poe2db";

export interface ValidPassiveTreeUrl {
  readonly status: "valid";
  readonly sourceSite: PassiveTreeSourceSite;
  readonly host: string;
  readonly payload: string;
  readonly versionSegment?: string | undefined;
  readonly treeVersionHint?: string | undefined;
}

export interface InvalidPassiveTreeUrl {
  readonly status: "invalid";
  readonly detail: string;
}

export interface Poe1BlockedPassiveTreeUrl {
  readonly status: "poe1_blocked";
  readonly versionSegment: string;
}

export type PassiveTreeUrlClassification =
  | ValidPassiveTreeUrl
  | InvalidPassiveTreeUrl
  | Poe1BlockedPassiveTreeUrl;

export interface PassiveTreeMasterySelection {
  readonly effectId: number;
  readonly nodeId: number;
}

export interface DecodedPassiveTreePayload {
  readonly version: number;
  readonly classId: number;
  readonly ascendClassId: number;
  readonly secondaryAscendClassId: number;
  readonly nodeIds: readonly number[];
  readonly clusterNodeIds: readonly number[];
  readonly masteryEffects: readonly PassiveTreeMasterySelection[];
  readonly trailingBytes: number;
}

export interface PassiveTreeClassSpec {
  readonly className: string;
  readonly ascendancyName: string;
  readonly classId: number;
  readonly ascendId: number;
}

export interface SynthesizedPassiveTreeBuild {
  readonly xml: string;
  readonly code: string;
  readonly sourceKind: "passive_tree_url";
  readonly sourceLabel: string;
  readonly warnings: readonly string[];
  readonly stats: Readonly<{ readonly nodeCount: number }>;
  readonly summary: Readonly<{
    readonly className: string;
    readonly ascendancyName: string;
    readonly treeVersion: string;
    readonly classId: number;
    readonly ascendClassId: number;
    readonly secondaryAscendClassId: number;
    readonly urlVersion: number;
  }>;
}

export interface DecodePassiveTreeBuildOptions {
  readonly treeVersion?: string | undefined;
  readonly dynamicClassSpecs?: readonly PassiveTreeClassSpec[] | undefined;
}

function hasControlOrSpaceChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    if (ch <= 0x20 || ch === 0x7f) {
      return true;
    }
  }
  return false;
}

function isPassiveTreeRouteSegment(segment: string): boolean {
  const low = segment.toLowerCase();
  return low === "passive-skill-tree" || low === "fullscreen-passive-skill-tree";
}

function validateBase64UrlPayload(payload: string): string | null {
  if (payload.length === 0) {
    return "missing passive tree payload";
  }
  if (payload.length > MAX_PASSIVE_TREE_PAYLOAD_CHARS) {
    return `passive tree payload exceeds ${MAX_PASSIVE_TREE_PAYLOAD_CHARS} character limit`;
  }
  if (!BASE64URL_PAYLOAD_RE.test(payload)) {
    return "passive tree payload contains illegal base64url characters";
  }
  const eqIdx = payload.indexOf("=");
  if (eqIdx >= 0 && payload.length % 4 !== 0) {
    return "malformed base64url padding in passive tree payload";
  }
  const unpaddedLen = eqIdx >= 0 ? eqIdx : payload.length;
  if (unpaddedLen % 4 === 1) {
    return "malformed base64url length in passive tree payload";
  }
  return null;
}

/**
 * Pure offline classifier for GGG (`pathofexile.com`, `pathofexile2.com`) and PoE2DB
 * (`poe2db.tw`) passive skill tree URLs.
 * Returns `null` for unrelated URLs (e.g., `poe2db.tw/pob/...` or `pathofexile.com/trade2/...`).
 */
export function classifyPassiveTreeUrl(raw: string): PassiveTreeUrlClassification | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || hasControlOrSpaceChars(trimmed) || !SCHEME_PREFIX_RE.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  const isGgg = GGG_TREE_HOSTS.has(host);
  const isPoe2Db = POE2DB_TREE_HOSTS.has(host);
  if (!isGgg && !isPoe2Db) {
    return null;
  }

  const cleanPath = trimTrailingChars(parsed.pathname, "/");
  const segments = cleanPath.split("/").filter((s) => s.length > 0);
  const seg0 = segments[0] ?? "";
  const seg1 = segments[1] ?? "";
  let treeIdx = -1;
  if (isPassiveTreeRouteSegment(seg0)) {
    treeIdx = 0;
  } else if (
    segments.length >= 2 &&
    LOCALE_SEGMENT_RE.test(seg0) &&
    isPassiveTreeRouteSegment(seg1)
  ) {
    treeIdx = 1;
  } else {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "https:" && protocol !== "http:") {
    return { status: "invalid", detail: "only http:// and https:// passive tree URLs are allowed" };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { status: "invalid", detail: "embedded URL credentials are not allowed" };
  }
  if (parsed.port.length > 0) {
    return { status: "invalid", detail: "custom URL port is not allowed" };
  }

  const rest = segments.slice(treeIdx + 1);
  if (rest.length === 0) {
    return { status: "invalid", detail: "missing passive tree payload" };
  }
  if (rest.length > 2) {
    return { status: "invalid", detail: "unexpected extra path segments in passive tree URL" };
  }

  let versionSegment: string | undefined;
  let treeVersionHint: string | undefined;
  let payload: string;
  if (rest.length === 1) {
    const only = rest[0] ?? "";
    if (POE1_TREE_VERSION_SEG_RE.test(only)) {
      return { status: "poe1_blocked", versionSegment: only };
    }
    if (POE2_TREE_VERSION_SEG_RE.test(only)) {
      return {
        status: "invalid",
        detail: `missing passive tree payload after version segment '${echoArg(only)}'`,
      };
    }
    payload = only;
  } else {
    const rawVer = rest[0] ?? "";
    const rawPayload = rest[1] ?? "";
    if (POE1_TREE_VERSION_SEG_RE.test(rawVer)) {
      return { status: "poe1_blocked", versionSegment: rawVer };
    }
    const verMatch = POE2_TREE_VERSION_SEG_RE.exec(rawVer);
    if (verMatch === null || verMatch[1] === undefined || verMatch[2] === undefined) {
      return { status: "invalid", detail: `unsupported tree version segment '${echoArg(rawVer)}'` };
    }
    versionSegment = rawVer;
    treeVersionHint = `${verMatch[1]}_${verMatch[2]}`;
    payload = rawPayload;
  }

  const payloadProblem = validateBase64UrlPayload(payload);
  if (payloadProblem !== null) {
    return { status: "invalid", detail: payloadProblem };
  }
  return {
    status: "valid",
    sourceSite: isPoe2Db ? "poe2db" : "ggg",
    host,
    payload,
    ...(versionSegment !== undefined ? { versionSegment } : {}),
    ...(treeVersionHint !== undefined ? { treeVersionHint } : {}),
  };
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
  const b0 = bytes[offset] ?? 0;
  const b1 = bytes[offset + 1] ?? 0;
  const b2 = bytes[offset + 2] ?? 0;
  const b3 = bytes[offset + 3] ?? 0;
  return ((b0 << 24) >>> 0) + (b1 << 16) + (b2 << 8) + b3;
}

function readUInt16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function importError(message: string): AppError {
  return new AppError("POE2-IMPORT-ERROR", "ImportError", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

function pushUniqueNumber(target: number[], seen: Set<number>, value: number): void {
  if (!seen.has(value)) {
    seen.add(value);
    target.push(value);
  }
}

/**
 * Decode a GGG / PoE2DB URL-safe Base64 passive tree binary payload strictly matching
 * PoB2 `Classes/PassiveSpec.lua` (`DecodeURL`, lines 525-568).
 */
export function decodePassiveTreePayload(payload: string): DecodedPassiveTreePayload {
  const trimmed = payload.trim();
  const payloadProblem = validateBase64UrlPayload(trimmed);
  if (payloadProblem !== null) {
    throw importError(`Invalid passive tree URL: ${payloadProblem}.`);
  }

  const bytes = decodeBase64Url(trimmed);
  if (bytes.length < 6) {
    throw importError(
      `Invalid passive tree URL: decoded payload is ${bytes.length} bytes (minimum 6-byte header required).`,
    );
  }

  const version = readUInt32BE(bytes, 0);
  if (version < 1 || version > 6) {
    throw importError(
      `Invalid passive tree URL: unsupported format version ${version} (expected 1..6).`,
    );
  }

  const classId = bytes[4] ?? 0;
  const ascByte = version >= 4 ? (bytes[5] ?? 0) : 0;
  const ascendClassId = ascByte & 3;
  const secondaryAscendClassId = (ascByte >> 2) & 3;

  const nodeIds: number[] = [];
  const seenNodes = new Set<number>();
  const clusterNodeIds: number[] = [];
  const seenClusters = new Set<number>();
  const masteryEffects: PassiveTreeMasterySelection[] = [];

  if (version <= 4) {
    const nodesStart = version === 4 ? 7 : 6;
    if (bytes.length < nodesStart) {
      throw importError(
        `Invalid passive tree URL: truncated v${version} header (${bytes.length} bytes, expected >= ${nodesStart}).`,
      );
    }
    const remaining = bytes.length - nodesStart;
    if (remaining % 2 !== 0) {
      throw importError(
        `Invalid passive tree URL: truncated v${version} node list (${remaining} trailing bytes).`,
      );
    }
    for (let pos = nodesStart; pos < bytes.length; pos += 2) {
      pushUniqueNumber(nodeIds, seenNodes, readUInt16BE(bytes, pos));
    }
    return {
      version,
      classId,
      ascendClassId,
      secondaryAscendClassId,
      nodeIds,
      clusterNodeIds,
      masteryEffects,
      trailingBytes: 0,
    };
  }

  if (bytes.length < 7) {
    throw importError(
      `Invalid passive tree URL: truncated v${version} header (${bytes.length} bytes, expected >= 7).`,
    );
  }

  const nodeCount = bytes[6] ?? 0;
  const nodesByteEnd = 7 + nodeCount * 2;
  if (nodesByteEnd > bytes.length) {
    throw importError(
      `Invalid passive tree URL: truncated v${version} node list (declared ${nodeCount} nodes, buffer has ${bytes.length} bytes).`,
    );
  }
  for (let pos = 7; pos < nodesByteEnd; pos += 2) {
    pushUniqueNumber(nodeIds, seenNodes, readUInt16BE(bytes, pos));
  }

  let cursor = nodesByteEnd;
  if (cursor >= bytes.length) {
    throw importError(
      `Invalid passive tree URL: truncated v${version} payload missing cluster node count.`,
    );
  }
  const clusterCount = bytes[cursor] ?? 0;
  cursor += 1;
  const clusterEnd = cursor + clusterCount * 2;
  if (clusterEnd > bytes.length) {
    throw importError(
      `Invalid passive tree URL: truncated v${version} cluster node list (declared ${clusterCount} cluster nodes).`,
    );
  }
  for (let pos = cursor; pos < clusterEnd; pos += 2) {
    pushUniqueNumber(clusterNodeIds, seenClusters, readUInt16BE(bytes, pos) + 65_536);
  }
  cursor = clusterEnd;

  if (version === 6) {
    if (cursor >= bytes.length) {
      throw importError(
        "Invalid passive tree URL: truncated v6 payload missing mastery effect count.",
      );
    }
    const masteryCount = bytes[cursor] ?? 0;
    cursor += 1;
    const masteryEnd = cursor + masteryCount * 4;
    if (masteryEnd > bytes.length) {
      throw importError(
        `Invalid passive tree URL: truncated v6 mastery effect list (declared ${masteryCount} entries).`,
      );
    }
    for (let pos = cursor; pos < masteryEnd; pos += 4) {
      masteryEffects.push({
        effectId: readUInt16BE(bytes, pos),
        nodeId: readUInt16BE(bytes, pos + 2),
      });
    }
    cursor = masteryEnd;
  }

  return {
    version,
    classId,
    ascendClassId,
    secondaryAscendClassId,
    nodeIds,
    clusterNodeIds,
    masteryEffects,
    trailingBytes: Math.max(0, bytes.length - cursor),
  };
}

interface PlayableClassInfo {
  readonly className: string;
  readonly ascendancies: Map<number, string>;
}

function buildClassLookup(
  treeVersion: string,
  dynamicSpecs?: readonly PassiveTreeClassSpec[] | undefined,
): {
  readonly playable: Map<number, PlayableClassInfo>;
  readonly unplayableNames: Map<number, string>;
} {
  const playable = new Map<number, PlayableClassInfo>();
  const unplayableNames = new Map<number, string>();

  if (dynamicSpecs !== undefined && dynamicSpecs.length > 0) {
    const grouped = new Map<number, PlayableClassInfo>();
    for (const spec of dynamicSpecs) {
      let entry = grouped.get(spec.classId);
      if (entry === undefined) {
        entry = { className: spec.className, ascendancies: new Map<number, string>() };
        grouped.set(spec.classId, entry);
      }
      if (spec.ascendId > 0 && spec.ascendancyName.trim().length > 0) {
        entry.ascendancies.set(spec.ascendId, spec.ascendancyName.trim());
      }
    }
    for (const [cid, entry] of grouped.entries()) {
      if (entry.ascendancies.size > 0) {
        playable.set(cid, entry);
      } else {
        unplayableNames.set(cid, entry.className);
      }
    }
    return { playable, unplayableNames };
  }

  const allow10Shared = POE2_1_0_TREE_VERSION_RE.test(treeVersion);
  for (const [classId, className, ascList] of BUILTIN_POE2_1_0_CLASSES) {
    if (!allow10Shared && POE2_1_0_SHARED_CLASS_NAMES.has(classId)) {
      unplayableNames.set(classId, className);
      continue;
    }
    const ascendancies = new Map<number, string>();
    for (let i = 0; i < ascList.length; i += 1) {
      const name = ascList[i];
      if (name !== undefined) {
        ascendancies.set(i + 1, name);
      }
    }
    playable.set(classId, { className, ascendancies });
  }
  for (const [cid, name] of POE1_UNRELEASED_CLASS_IDS.entries()) {
    unplayableNames.set(cid, name);
  }
  return { playable, unplayableNames };
}

/** Throw structured `CrossGameError` or `AppError` for non-valid passive tree URL classifications. */
export function createPassiveTreeUrlError(
  rawUrl: string,
  classification: InvalidPassiveTreeUrl | Poe1BlockedPassiveTreeUrl,
): AppError {
  const safeUrl = echoUrl(redactSecrets(rawUrl));
  if (classification.status === "poe1_blocked") {
    return new CrossGameError({
      game: "poe2",
      detectedGame: "poe1",
      trigger: `${classification.versionSegment} (${safeUrl})`,
      error: `Passive tree URL uses PoE1 tree version '${classification.versionSegment}', which belongs to PoE1.`,
      remediation:
        "Use a PoE2 passive tree URL (unversioned or 0.x/1.x on pathofexile.com, pathofexile2.com, or poe2db.tw).",
      ruleId: "URL_POE1_PASSIVE_TREE",
    });
  }
  return importError(`Invalid PoE2 passive tree URL '${safeUrl}': ${classification.detail}.`);
}

/**
 * Decode a classified GGG / PoE2DB passive tree URL completely offline and synthesize
 * a validated `<PathOfBuilding2>` XML build + share code.
 */
export function synthesizePassiveTreeBuild(
  rawUrl: string,
  parsed: ValidPassiveTreeUrl,
  options: DecodePassiveTreeBuildOptions = {},
): SynthesizedPassiveTreeBuild {
  const decoded = decodePassiveTreePayload(parsed.payload);
  const treeVersion = options.treeVersion ?? parsed.treeVersionHint ?? "1_0";
  const is10Tree = POE2_1_0_TREE_VERSION_RE.test(treeVersion);
  const { playable, unplayableNames } = buildClassLookup(treeVersion, options.dynamicClassSpecs);

  const classInfo = playable.get(decoded.classId);
  if (classInfo === undefined) {
    const unplayableName =
      unplayableNames.get(decoded.classId) ??
      POE1_UNRELEASED_CLASS_IDS.get(decoded.classId) ??
      (!is10Tree ? POE2_1_0_SHARED_CLASS_NAMES.get(decoded.classId) : undefined);
    const isBlockedCrossGameClass =
      unplayableName !== undefined &&
      (POE1_UNRELEASED_CLASS_IDS.has(decoded.classId) ||
        POE1_ONLY_CLASS_NAMES.has(unplayableName.toLowerCase()) ||
        (!is10Tree && POE2_1_0_SHARED_CLASS_NAMES.has(decoded.classId)));
    if (isBlockedCrossGameClass) {
      throw new CrossGameError({
        game: "poe2",
        detectedGame: "poe1",
        trigger: `classId=${decoded.classId} (${unplayableName})`,
        error: `Passive tree URL encodes PoE1 / unreleased PoE2 class ID ${decoded.classId} ('${unplayableName}'), which is not playable in active PoE2 TreeData '${treeVersion}'.`,
        remediation:
          "Use a PoE2 passive tree URL for a playable PoE2 class (or a 1.0 tree URL for Duelist/Shadow).",
        ruleId: "TREE_URL_POE1_CLASS_IN_POB2",
      });
    }
    throw importError(
      `Invalid PoE2 passive tree URL: unknown or unavailable class ID ${decoded.classId} for TreeData '${echoArg(treeVersion)}'.`,
    );
  }

  const warnings: string[] = [
    "Passive tree URL only contains passive tree allocations (no equipment, skills, or config); add gear/skills or import a full PoB2 share code for DPS/EHP calculations.",
  ];

  let effectiveAscendId = 0;
  let ascendancyName = "";
  if (decoded.ascendClassId > 0) {
    const resolvedAsc = classInfo.ascendancies.get(decoded.ascendClassId);
    if (resolvedAsc !== undefined) {
      effectiveAscendId = decoded.ascendClassId;
      ascendancyName = resolvedAsc;
    } else {
      warnings.push(
        `Unknown ascendancy ID ${decoded.ascendClassId} for class '${classInfo.className}' in TreeData '${treeVersion}'; defaulted to unascended.`,
      );
    }
  }

  if (decoded.clusterNodeIds.length > 0) {
    warnings.push(
      `Ignored ${decoded.clusterNodeIds.length} cluster jewel node(s) (PoE2 has no PoE1 cluster jewels).`,
    );
  }
  if (decoded.masteryEffects.length > 0) {
    warnings.push(
      `Ignored ${decoded.masteryEffects.length} mastery effect selection(s) (PoE2 has no PoE1 masteries).`,
    );
  }
  if (decoded.trailingBytes > 0) {
    warnings.push(
      `Ignored ${decoded.trailingBytes} trailing byte(s) after v${decoded.version} passive tree payload.`,
    );
  }

  const nodesCsv = decoded.nodeIds.join(",");
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    `  <Build level="90" targetVersion="0_1" className=${pob2XmlAttr(classInfo.className)} ascendClassName=${pob2XmlAttr(ascendancyName)} mainSocketGroup="1" viewMode="TREE"/>`,
    '  <Tree activeSpec="1">',
    `    <Spec title="Default" treeVersion=${pob2XmlAttr(treeVersion)} classId="${decoded.classId}" classInternalId="${decoded.classId}" ascendClassId="${effectiveAscendId}" secondaryAscendClassId="${decoded.secondaryAscendClassId}" nodes=${pob2XmlAttr(nodesCsv)}/>`,
    "  </Tree>",
    '  <Skills activeSkillSet="1">',
    '    <SkillSet id="1"/>',
    "  </Skills>",
    '  <Items activeItemSet="1">',
    '    <ItemSet id="1"/>',
    "  </Items>",
    '  <Config activeConfigSet="1">',
    '    <ConfigSet id="1" title="Default"/>',
    "  </Config>",
    "</PathOfBuilding2>",
  ].join("\n");

  const dynamicClassesSet =
    options.dynamicClassSpecs !== undefined
      ? new Set([...playable.values()].map((entry) => entry.className.toLowerCase()))
      : undefined;
  validateBuildXml(xml, {
    expectedGame: "poe2",
    sourceHint: rawUrl,
    ...(dynamicClassesSet !== undefined ? { dynamicPoe2Classes: dynamicClassesSet } : {}),
  });

  return {
    xml,
    code: xmlToShareCode(xml),
    sourceKind: "passive_tree_url",
    sourceLabel: rawUrl,
    warnings,
    stats: { nodeCount: decoded.nodeIds.length },
    summary: {
      className: classInfo.className,
      ascendancyName,
      treeVersion,
      classId: decoded.classId,
      ascendClassId: effectiveAscendId,
      secondaryAscendClassId: decoded.secondaryAscendClassId,
      urlVersion: decoded.version,
    },
  };
}
