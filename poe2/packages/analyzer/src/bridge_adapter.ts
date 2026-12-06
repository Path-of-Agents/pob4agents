// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  ownValue,
  readNonBlankString,
  shareCodeToXml,
  stripPobColorCodes,
  validateBuildXml,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  type ResolvedBuildSource as ImporterResolvedBuildSource,
  importLocalPob2Build,
  resolvePoe2BuildSource,
} from "@pob4agents/importers";
import type { BridgeClient, EngineCaller } from "@pob4agents/lua-bridge";
import type { BuildInfo } from "@pob4agents/schema";
import type {
  ResolvedBuildSource as AnalyzerResolvedBuildSource,
  BuildSourceResolver,
} from "./compare/compare.js";
import type { AnalyzerWorker, SlotHistoryAdapter } from "./worker_adapter.js";

const BUILD_TAG_RE = /<\s*Build\b([^>]*)>/i;
const ATTR_LEVEL_RE = /\blevel\s*=\s*["'](\d+)["']/i;
const ATTR_CLASS_ID_RE = /\bclassId\s*=\s*["'](\d+)["']/i;
const ATTR_CLASS_NAME_RE = /\bclassName\s*=\s*["']([^"']*)["']/i;
const ATTR_ASC_NAME_RE = /\bascendClassName\s*=\s*["']([^"']*)["']/i;
const ATTR_TREE_VER_RE = /\btreeVersion\s*=\s*["']([^"']+)["']/i;

const CLASS_NAME_TO_ID: Readonly<Record<string, number>> = {
  scion: 0,
  ranger: 1,
  huntress: 2,
  warrior: 3,
  mercenary: 9,
  monk: 5,
  sorceress: 6,
  witch: 7,
  druid: 8,
};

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

export function parseBuildInfoFromXml(xml: string): BuildInfo {
  const buildAttrs = BUILD_TAG_RE.exec(xml)?.[1] ?? "";
  const rawLevel = ATTR_LEVEL_RE.exec(buildAttrs)?.[1];
  const parsedLevel = rawLevel !== undefined ? Number.parseInt(rawLevel, 10) : 1;
  const level = Math.max(1, Math.min(100, Number.isFinite(parsedLevel) ? parsedLevel : 1));
  const className = ATTR_CLASS_NAME_RE.exec(buildAttrs)?.[1]?.trim() || "Unknown";
  const rawClassId = ATTR_CLASS_ID_RE.exec(buildAttrs)?.[1];
  const mappedId = ownValue(CLASS_NAME_TO_ID, className.toLowerCase()) ?? 0;
  const parsedClassId = rawClassId !== undefined ? Number.parseInt(rawClassId, 10) : mappedId;
  const classId = Math.max(0, Number.isFinite(parsedClassId) ? parsedClassId : mappedId);
  const ascendClassName = ATTR_ASC_NAME_RE.exec(buildAttrs)?.[1]?.trim() ?? "";
  const treeVersion = ATTR_TREE_VER_RE.exec(xml)?.[1]?.trim() || "0_5";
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
}

/**
 * Wrap a live `@pob4agents/lua-bridge` `BridgeClient` as an `AnalyzerWorker`
 * without coupling to daemon HTTP or slot-persistence types.
 */
export function createBridgeClientWorkerAdapter(
  client: BridgeClient,
  options: BridgeClientWorkerOptions = {},
): AnalyzerWorker {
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
    call(method, params, timeoutMs) {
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
    });
  } catch (err) {
    // Re-throw security, cross-game, offline, zip-bomb, or explicit URL/HTML errors immediately.
    if (
      err instanceof AppError &&
      (err.code === "POE2-CROSS-GAME-BLOCK" ||
        err.code === "POE2-OFFLINE-BLOCKED" ||
        err.code === "POE2-ZIP-BOMB" ||
        err.category === "CrossGameBlock" ||
        err.category === "SecurityBlock")
    ) {
      throw err;
    }
    if (options.disableLocalBuilds === true) {
      throw err;
    }
    const isUrlLike = /^https?:\/\/|^pob2?:\/\//i.test(effectiveSource);
    const isXmlLike = effectiveSource.startsWith("<");
    if (
      !isUrlLike &&
      !isXmlLike &&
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
          warnings: [],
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
    return { xml: trimmed, code: xmlToShareCode(trimmed) };
  }
  const xml = shareCodeToXml(trimmed);
  validateBuildXml(xml, { expectedGame: "poe2", sourceHint: "slot_export" });
  return { xml, code: trimmed };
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

  let code = "";
  let xml = "";
  if (requireWorkerExport) {
    const codeRes = await caller.call("export_code", {});
    code = readNonBlankString(codeRes, "code") ?? "";
    if (includeXml || code.length === 0) {
      const xmlRes = await caller.call("save_xml", {});
      xml = readNonBlankString(xmlRes, "xml") ?? "";
    }
  } else {
    const codeRes = await caller.call("export_code", {}).catch(() => ({}));
    code = readNonBlankString(codeRes, "code") ?? "";
    if (includeXml || code.length === 0) {
      const xmlRes = await caller.call("save_xml", {}).catch(() => ({}));
      xml = readNonBlankString(xmlRes, "xml") ?? "";
    }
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
