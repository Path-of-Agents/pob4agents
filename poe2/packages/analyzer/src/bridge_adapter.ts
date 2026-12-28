// SPDX-License-Identifier: GPL-3.0-only

import {
  type ResolvedBuildSource as ImporterResolvedBuildSource,
  importLocalPob2Build,
  resolvePoe2BuildSource,
} from "@pob4agents/build-import";
import { readXmlAttr } from "@pob4agents/build-import/pure";
import {
  AppError,
  EXIT_CODES,
  readNonBlankString,
  shareCodeToXml,
  stripPobColorCodes,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  buildPoe2ClassNameToIdMap,
  escapeQuotedGtInXmlTags,
  POE2_FALLBACK_CLASS_NAMES,
  resolvePoe2Classes,
  scanXmlOpenTags,
  scanXmlTagBlocks,
  validateBuildXml,
} from "@pob4agents/game-data";
import {
  type BridgeClient,
  type ElasticBuildSnapshotProvider,
  type ElasticReadonlyPool,
  type EngineCaller,
  isElasticBatchMethod,
} from "@pob4agents/lua-bridge";
import { type BuildInfo, MAX_CHARACTER_LEVEL } from "@pob4agents/schema";
import type {
  ResolvedBuildSource as AnalyzerResolvedBuildSource,
  BuildSourceResolver,
} from "./compare/compare.js";
import type { AnalyzerWorker, SlotHistoryAdapter } from "./worker_adapter.js";

const DEFAULT_CLASS_NAME_TO_ID: ReadonlyMap<string, number> =
  buildPoe2ClassNameToIdMap(POE2_FALLBACK_CLASS_NAMES);

function buildClassIdToNameMap(
  classes: Readonly<Record<number, string>>,
): ReadonlyMap<number, string> {
  const out = new Map<number, string>();
  for (const [rawId, rawName] of Object.entries(classes)) {
    if (!/^\d+$/.test(rawId)) {
      continue;
    }
    const id = Number.parseInt(rawId, 10);
    const name = rawName.trim();
    if (Number.isSafeInteger(id) && id >= 0 && name.length > 0) {
      out.set(id, name);
    }
  }
  return out;
}

const DEFAULT_CLASS_ID_TO_NAME: ReadonlyMap<number, string> =
  buildClassIdToNameMap(POE2_FALLBACK_CLASS_NAMES);

function stripXmlCommentsOnce(text: string): string {
  let out = "";
  let cursor = 0;
  let removed = false;
  while (cursor < text.length) {
    const open = text.indexOf("<!--", cursor);
    if (open < 0) {
      out += text.slice(cursor);
      break;
    }
    const close = text.indexOf("-->", open + 4);
    if (close < 0) {
      out += text.slice(cursor, open);
      removed = true;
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

function stripXmlComments(xml: string): string {
  let cur = xml;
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

function readNonNegativeIntXmlAttr(attrs: string, name: string): number | null {
  const raw = readXmlAttr(attrs, name)?.trim();
  if (raw === undefined || !/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function extractSpecMetadata(xmlNoComments: string): {
  readonly classId: number | null;
  readonly treeVersion: string | null;
} {
  const treeBlock = scanXmlTagBlocks(xmlNoComments, "Tree", { caseInsensitive: true })[0];
  const specHeaders: string[] = [];
  let activeIdx: number | null = null;

  if (treeBlock !== undefined) {
    for (const spec of scanXmlOpenTags(treeBlock.inner, "Spec", { caseInsensitive: true })) {
      specHeaders.push(spec.header);
    }
    activeIdx = readNonNegativeIntXmlAttr(treeBlock.header, "activeSpec");
  } else {
    for (const spec of scanXmlOpenTags(xmlNoComments, "Spec", { caseInsensitive: true })) {
      specHeaders.push(spec.header);
    }
  }

  let classId: number | null = null;
  let treeVersion: string | null = null;

  if (activeIdx !== null && activeIdx >= 1 && activeIdx <= specHeaders.length) {
    const activeAttrs = specHeaders[activeIdx - 1] ?? "";
    classId = readNonNegativeIntXmlAttr(activeAttrs, "classId");
    const activeVer = readXmlAttr(activeAttrs, "treeVersion")?.trim() ?? "";
    if (activeVer.length > 0) {
      treeVersion = activeVer;
    }
  }

  if (classId === null) {
    for (const attrs of specHeaders) {
      const candidate = readNonNegativeIntXmlAttr(attrs, "classId");
      if (candidate !== null) {
        classId = candidate;
        break;
      }
    }
  }

  if (treeVersion === null) {
    for (const attrs of specHeaders) {
      const ver = readXmlAttr(attrs, "treeVersion")?.trim() ?? "";
      if (ver.length > 0) {
        treeVersion = ver;
        break;
      }
    }
  }

  return { classId, treeVersion };
}

export interface ParseBuildInfoOptions {
  /** Optional dynamic `integerId -> className` map (e.g. PoE2 1.0+ classes) merged over fallback IDs. */
  readonly classNamesById?: Readonly<Record<number, string>> | undefined;
  /** Optional `TreeData/<ver>/tree.lua` text to derive dynamic 1.0+ class IDs. */
  readonly dynamicTreeLuaText?: string | undefined;
}

function resolveClassLookupMaps(options?: ParseBuildInfoOptions): {
  readonly nameToId: ReadonlyMap<string, number>;
  readonly idToName: ReadonlyMap<number, string>;
} {
  if (options?.dynamicTreeLuaText === undefined && options?.classNamesById === undefined) {
    return {
      nameToId: DEFAULT_CLASS_NAME_TO_ID,
      idToName: DEFAULT_CLASS_ID_TO_NAME,
    };
  }
  const merged: Record<number, string> = { ...POE2_FALLBACK_CLASS_NAMES };
  const dynamicFromLua =
    options.dynamicTreeLuaText !== undefined
      ? resolvePoe2Classes(options.dynamicTreeLuaText)
      : undefined;
  const applyOverlay = (overlay: Readonly<Record<number, string>>): void => {
    for (const [rawId, rawName] of Object.entries(overlay)) {
      if (!/^\d+$/.test(rawId)) {
        continue;
      }
      const id = Number.parseInt(rawId, 10);
      const trimmed = rawName.trim();
      if (Number.isSafeInteger(id) && id >= 0 && trimmed.length > 0) {
        merged[id] = trimmed;
      }
    }
  };
  if (dynamicFromLua !== undefined) {
    applyOverlay(dynamicFromLua);
  }
  if (options.classNamesById !== undefined) {
    applyOverlay(options.classNamesById);
  }
  return {
    nameToId: buildPoe2ClassNameToIdMap(merged),
    idToName: buildClassIdToNameMap(merged),
  };
}

function matchesAsciiLowerAt(text: string, offset: number, lowerWord: string): boolean {
  if (offset + lowerWord.length > text.length) {
    return false;
  }
  for (let k = 0; k < lowerWord.length; k += 1) {
    const code = text.charCodeAt(offset + k);
    const lowered = code >= 65 && code <= 90 ? code + 32 : code;
    if (lowered !== lowerWord.charCodeAt(k)) {
      return false;
    }
  }
  return true;
}

function extractNotesTagInner(xml: string): string {
  const target = "notes";
  const len = xml.length;
  let pos = 0;
  let openEnd = -1;
  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      return "";
    }
    let i = lt + 1;
    while (i < len && /\s/.test(xml.charAt(i))) {
      i += 1;
    }
    if (matchesAsciiLowerAt(xml, i, target)) {
      let j = i + target.length;
      while (j < len && /\s/.test(xml.charAt(j))) {
        j += 1;
      }
      if (j < len && xml.charCodeAt(j) === 62) {
        openEnd = j + 1;
        break;
      }
    }
    pos = lt + 1;
  }
  if (openEnd < 0) {
    return "";
  }
  pos = openEnd;
  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) {
      return "";
    }
    let i = lt + 1;
    while (i < len && /\s/.test(xml.charAt(i))) {
      i += 1;
    }
    if (i < len && xml.charCodeAt(i) === 47) {
      i += 1;
      while (i < len && /\s/.test(xml.charAt(i))) {
        i += 1;
      }
      if (matchesAsciiLowerAt(xml, i, target)) {
        let j = i + target.length;
        while (j < len && /\s/.test(xml.charAt(j))) {
          j += 1;
        }
        if (j < len && xml.charCodeAt(j) === 62) {
          return xml.slice(openEnd, lt);
        }
      }
    }
    pos = lt + 1;
  }
  return "";
}

export function parseBuildInfoFromXml(xml: string, options?: ParseBuildInfoOptions): BuildInfo {
  const xmlNoComments = stripXmlComments(xml);
  const buildAttrs =
    scanXmlOpenTags(xmlNoComments, "Build", { caseInsensitive: true })[0]?.header ?? "";
  const parsedLevel = readNonNegativeIntXmlAttr(buildAttrs, "level") ?? 1;
  const level = Math.max(1, Math.min(MAX_CHARACTER_LEVEL, parsedLevel));
  const rawClassName = readXmlAttr(buildAttrs, "className")?.trim() ?? "";
  const specMeta = extractSpecMetadata(xmlNoComments);
  const buildClassId = readNonNegativeIntXmlAttr(buildAttrs, "classId");
  const { nameToId, idToName } = resolveClassLookupMaps(options);
  const mappedId = rawClassName.length > 0 ? (nameToId.get(rawClassName.toLowerCase()) ?? 0) : 0;
  const classId = specMeta.classId ?? buildClassId ?? mappedId;
  const className = rawClassName.length > 0 ? rawClassName : (idToName.get(classId) ?? "Unknown");
  const ascendClassName = readXmlAttr(buildAttrs, "ascendClassName")?.trim() ?? "";
  const treeVersion =
    specMeta.treeVersion ?? (readXmlAttr(xmlNoComments, "treeVersion")?.trim() || "1_0");
  return {
    level,
    classId,
    className,
    ascendClassName,
    treeVersion,
  };
}

export interface ExtractedBuildNotesFallback {
  readonly text: string;
  readonly preview: string;
  readonly lineCount: number;
  readonly rawLength: number;
  readonly hasNotes: boolean;
}

export function extractNotesFromXmlFallback(xml: string): ExtractedBuildNotesFallback {
  const rawText = extractNotesTagInner(xml);
  const clean = stripPobColorCodes(rawText).trim();
  const lines = clean
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0);
  return {
    text: clean,
    preview: lines.slice(0, 12).join("\n"),
    lineCount: lines.length,
    rawLength: rawText.length,
    hasNotes: clean.length > 0,
  };
}

export interface BridgeClientWorkerOptions {
  readonly engineDir?: string | undefined;
  readonly slotHistory?: SlotHistoryAdapter | undefined;
  readonly elasticPool?: ElasticReadonlyPool | null | undefined;
  readonly snapshotProvider?: ElasticBuildSnapshotProvider | undefined;
}

/**
 * Wrap a live `@pob4agents/lua-bridge` `BridgeClient` as an `AnalyzerWorker`
 * without coupling to daemon HTTP or slot-persistence types.
 */
export function createBridgeClientWorkerAdapter(
  client: BridgeClient,
  options: BridgeClientWorkerOptions = {},
): AnalyzerWorker {
  const elasticPool = options.elasticPool ?? null;
  const snapshotProvider = options.snapshotProvider;
  return {
    slotName: client.slotName,
    get lastGoodCode() {
      return client.lastGoodCode;
    },
    set lastGoodCode(val: string | null) {
      client.lastGoodCode = val;
    },
    get hasLoadedBuild() {
      return client.hasLoadedBuild;
    },
    set hasLoadedBuild(val: boolean) {
      client.hasLoadedBuild = val;
    },
    get pobVersion() {
      return client.getPobVersion();
    },
    ...(options.engineDir !== undefined ? { engineDir: options.engineDir } : {}),
    ...(options.slotHistory !== undefined ? { slotHistory: options.slotHistory } : {}),
    isAlive() {
      return client.isAlive();
    },
    getGeneration() {
      return client.getGeneration();
    },
    getRequestCount() {
      return client.getRequestCount();
    },
    getCaps() {
      return client.getCaps();
    },
    getLocale() {
      return client.getLocale();
    },
    call(method, params, timeoutMs) {
      if (elasticPool !== null && snapshotProvider !== undefined && isElasticBatchMethod(method)) {
        return elasticPool.executeBatchCall(client, snapshotProvider, method, params, timeoutMs);
      }
      return client.call(method, params, timeoutMs);
    },
    callBatch(calls, timeoutMs) {
      return client.callBatch(calls, timeoutMs);
    },
    getEngineDiagnostics() {
      return client.call("get_engine_diagnostics", {});
    },
  };
}

export interface FullBuildResolutionOptions {
  readonly engineDir?: string | undefined;
  readonly buildsDirs?: readonly string[] | undefined;
  readonly disableLocalBuilds?: boolean | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly timeoutMs?: number | undefined;
  readonly strict?: boolean | undefined;
  readonly sourceHint?: string | undefined;
}

/**
 * Resolve any PoE2 build source (share code, `<PathOfBuilding2>` XML, local XML/JSON file,
 * `pobb.in`/`poe2db`/`poe.ninja`/`maxroll`/`mobalytics`, CN WeGame link, or `#32` local `Builds/*.xml`).
 */
export async function resolveFullPoe2BuildSource(
  rawSource: string,
  options: FullBuildResolutionOptions = {},
): Promise<ImporterResolvedBuildSource> {
  const trimmed = rawSource.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Provide a PoE2 build share code, XML, file path, URL, WeGame link, or local Builds name.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  // Handle @file shorthand cleanly if passed directly via local CLI/daemon RPC.
  const effectiveSource =
    options.disableLocalBuilds !== true && trimmed.startsWith("@") && trimmed.length > 1
      ? trimmed.slice(1).trim()
      : trimmed;

  try {
    return await resolvePoe2BuildSource(effectiveSource, {
      engineDir: options.engineDir,
      disableLocalBuilds: options.disableLocalBuilds,
      env: options.env,
      proxy: options.proxy,
      offline: options.offline,
      timeoutMs: options.timeoutMs,
      strict: options.strict,
      sourceHint: options.sourceHint,
    });
  } catch (err) {
    // Re-throw security, cross-game, offline, zip-bomb, strict fidelity, maxroll guidance, or explicit .build format errors immediately.
    if (
      err instanceof AppError &&
      (err.code === "POE2-CROSS-GAME-BLOCK" ||
        err.code === "POE2-INVALID-XML" ||
        err.code === "POE2-OFFLINE-BLOCKED" ||
        err.code === "POE2-ZIP-BOMB" ||
        err.category === "CrossGameBlock" ||
        err.category === "SecurityBlock" ||
        err.details?.strictFidelity === true ||
        err.details?.reason === "maxroll_planner_unsupported" ||
        err.details?.format === "poe2_build_planner_json")
    ) {
      throw err;
    }
    if (options.disableLocalBuilds === true) {
      throw err;
    }
    const isUrlLike = /^https?:\/\/|^pob2?:\/\//i.test(effectiveSource);
    const isXmlOrJsonLike = effectiveSource.startsWith("<") || effectiveSource.startsWith("{");
    if (
      !isUrlLike &&
      !isXmlOrJsonLike &&
      effectiveSource.length <= 260 &&
      !effectiveSource.includes("\n")
    ) {
      try {
        const local = importLocalPob2Build(effectiveSource, {
          buildsDirs: options.buildsDirs,
          disableLocalBuilds: options.disableLocalBuilds,
          env: options.env,
          platform: options.platform,
        });
        return {
          xml: local.xml,
          code: local.code,
          sourceKind: "local_builds_xml",
          sourceLabel: local.entry.relativePath || local.entry.name,
          warnings: local.warnings,
          stats: {},
          summary: {
            name: local.entry.name,
            filePath: local.entry.filePath,
            className: local.entry.className,
            ascendClassName: local.entry.ascendClassName,
            level: local.entry.level,
            treeVersion: local.entry.treeVersion,
          },
        };
      } catch (localErr) {
        if (localErr instanceof AppError && localErr.code === "POE2-CROSS-GAME-BLOCK") {
          throw localErr;
        }
        // Fall through to original resolver error.
      }
    }
    throw err;
  }
}

export function createBuildSourceResolver(
  options: FullBuildResolutionOptions = {},
): BuildSourceResolver {
  return {
    async resolve(source: string): Promise<AnalyzerResolvedBuildSource> {
      const resolved = await resolveFullPoe2BuildSource(source, options);
      return {
        xml: resolved.xml,
        code: resolved.code,
        sourceLabel: resolved.sourceLabel,
        sourceKind: resolved.sourceKind,
        warnings: resolved.warnings,
        stats: resolved.stats,
      };
    },
  };
}

export function ensureCodeAndXml(codeOrXml: string): {
  readonly code: string;
  readonly xml: string;
} {
  const trimmed = codeOrXml.trim();
  if (trimmed.startsWith("<")) {
    validateBuildXml(trimmed, { expectedGame: "poe2", sourceHint: "slot_export" });
    const normalized = escapeQuotedGtInXmlTags(trimmed);
    return { xml: normalized, code: xmlToShareCode(normalized) };
  }
  const xml = shareCodeToXml(trimmed);
  validateBuildXml(xml, { expectedGame: "poe2", sourceHint: "slot_export" });
  const normalized = escapeQuotedGtInXmlTags(xml);
  return {
    xml: normalized,
    code: normalized !== xml ? xmlToShareCode(normalized) : trimmed,
  };
}

export interface ExportBuildFromWorkerOptions {
  readonly includeXml?: boolean | undefined;
  readonly fallbackCodeOrXml?: string | null | undefined;
  readonly requireWorkerExport?: boolean | undefined;
  readonly sourceHint?: string | undefined;
}

export interface ExportedBuildData {
  readonly code: string;
  readonly xml?: string | undefined;
}

/**
 * Export the currently loaded PoE2 build from an engine worker (`export_code` and optional
 * `save_xml`), filling any missing side via `ensureCodeAndXml` and validating PoE2 XML.
 * When `requireWorkerExport` is true, RPC errors propagate and empty worker output throws
 * instead of falling back to `fallbackCodeOrXml`.
 */
export async function exportBuildFromWorker(
  caller: { readonly call: EngineCaller },
  options: ExportBuildFromWorkerOptions = {},
): Promise<ExportedBuildData> {
  const includeXml = options.includeXml === true;
  const requireWorkerExport = options.requireWorkerExport === true;
  const sourceHint = options.sourceHint ?? "slot_export";

  const callExportMethod = (
    method: "export_code" | "save_xml",
  ): Promise<Record<string, unknown>> =>
    requireWorkerExport ? caller.call(method, {}) : caller.call(method, {}).catch(() => ({}));

  const codeRes = await callExportMethod("export_code");
  let code = readNonBlankString(codeRes, "code") ?? "";
  let xml = "";
  if (includeXml || code.length === 0) {
    const xmlRes = await callExportMethod("save_xml");
    xml = readNonBlankString(xmlRes, "xml") ?? "";
  }

  if (code.length === 0 && xml.length === 0) {
    if (requireWorkerExport) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        "PoB2 engine worker returned empty build export output.",
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    const pair = ensureCodeAndXml(options.fallbackCodeOrXml ?? "");
    code = pair.code;
    xml = pair.xml;
  } else if (includeXml && xml.length === 0 && code.length > 0) {
    xml = ensureCodeAndXml(code).xml;
  } else if (code.length === 0 && xml.length > 0) {
    code = ensureCodeAndXml(xml).code;
  } else if (includeXml && xml.length > 0) {
    validateBuildXml(xml, { expectedGame: "poe2", sourceHint });
  }

  return includeXml ? { code, xml } : { code };
}
