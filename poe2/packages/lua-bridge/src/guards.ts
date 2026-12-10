// SPDX-License-Identifier: GPL-3.0-only

import zlib from "node:zlib";
import {
  AppError,
  type AppErrorOptions,
  EXIT_CODES,
  isRecord,
  isTruthyEnv,
  MAX_SHARE_XML_BYTES,
  ownValue,
  POB2_ENV_KEYS,
} from "@pob4agents/core";
import { ERROR_CODES, type ErrorCategory, type ErrorCode } from "@pob4agents/schema";
import { extractXmlItemBases, type XmlItemBaseRecord } from "./xml_extract.js";

export const MAX_UNDO_STEPS = 30;

export const FORBIDDEN_RPC_METHODS: Readonly<Record<string, string>> = {
  tj_open: "PoE2 has no PoE1 timeless-jewel seed LUT; tj_open fails under PoB2.",
  tj_close: "PoE2 has no PoE1 timeless-jewel seed LUT; tj_close fails under PoB2.",
  tattoo_open: "PoE2 has no PoE1 tattoos; use attribute overrides instead.",
  import_tree_url: "PoB2 bridge does not support PoE1 tree URL imports.",
  export_tree_url: "PoB2 bridge does not support PoE1 tree URL exports.",
  config_mod_search:
    "configModBrowser is unavailable headless; use list_config/set_config/set_custom_mods.",
  config_mod_add:
    "configModBrowser is unavailable headless; use list_config/set_config/set_custom_mods.",
  set_pob_options: "Writing Settings.xml at runtime is forbidden across headless workers.",
  oauth_logout: "Writing Settings.xml at runtime is forbidden across headless workers.",
  import_from_uri: "import_from_uri is blocked; fetch externally and use import_code.",
  save_build_as: "Direct disk writes inside the Lua engine are forbidden; use save_xml.",
};

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function stripLuaLocationPrefixes(text: string): string {
  if (!text.includes(".lua:")) {
    return text;
  }
  let out = "";
  let cursor = 0;
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const dotLua = text.indexOf(".lua:", searchFrom);
    if (dotLua === -1) {
      break;
    }
    let digitEnd = dotLua + 5;
    while (digitEnd < text.length && isAsciiDigit(text.charCodeAt(digitEnd))) {
      digitEnd += 1;
    }
    if (digitEnd === dotLua + 5 || text.charCodeAt(digitEnd) !== 58) {
      searchFrom = dotLua + 5;
      continue;
    }
    let pathStart = dotLua;
    while (pathStart > cursor) {
      const ch = text.charAt(pathStart - 1);
      if (ch === ":" || /\s/.test(ch)) {
        break;
      }
      pathStart -= 1;
    }
    if (pathStart === dotLua) {
      searchFrom = dotLua + 5;
      continue;
    }
    if (
      pathStart >= cursor + 2 &&
      text.charCodeAt(pathStart - 1) === 58 &&
      isAsciiLetter(text.charCodeAt(pathStart - 2))
    ) {
      pathStart -= 2;
    }
    let matchEnd = digitEnd + 1;
    while (matchEnd < text.length && /\s/.test(text.charAt(matchEnd))) {
      matchEnd += 1;
    }
    out += text.slice(cursor, pathStart);
    cursor = matchEnd;
    searchFrom = matchEnd;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

/** `path/File.lua:123` at the very start of `text`, or undefined. */
function leadingLuaLocation(text: string): { file: string; line: string } | undefined {
  const dotLua = text.indexOf(".lua:");
  if (dotLua <= 0) {
    return undefined;
  }
  let digitEnd = dotLua + 5;
  while (digitEnd < text.length && isAsciiDigit(text.charCodeAt(digitEnd))) {
    digitEnd += 1;
  }
  if (digitEnd === dotLua + 5) {
    return undefined;
  }
  const path = text.slice(0, dotLua + 4).replaceAll("\\", "/");
  if (path.includes(" ")) {
    return undefined;
  }
  // Absolute or Lua-truncated ("...") sources carry local paths: keep the file name only.
  const relative = !(path.startsWith("/") || path.startsWith(".") || path.charAt(1) === ":");
  const file = relative ? path : path.slice(path.lastIndexOf("/") + 1);
  return { file, line: text.slice(dotLua + 5, digitEnd) };
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * Where a Lua error was raised, as ` (at Classes/PassiveSpec.lua:2654 in NodeInKeystoneRadius)`,
 * so a one-line error still says which engine step failed. The function name comes from the
 * first traceback frame when that frame is the same file and line.
 */
function luaErrorSite(head: string, traceback: string): string {
  const loc = leadingLuaLocation(head);
  if (loc === undefined) {
    return "";
  }
  let fn = "";
  const frame = traceback
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.toLowerCase().startsWith("stack traceback"));
  const frameLoc = frame === undefined ? undefined : leadingLuaLocation(frame);
  if (
    frame !== undefined &&
    frameLoc !== undefined &&
    frameLoc.line === loc.line &&
    fileName(frameLoc.file) === fileName(loc.file)
  ) {
    const marker = "in function '";
    const start = frame.indexOf(marker);
    const end = start >= 0 ? frame.indexOf("'", start + marker.length) : -1;
    if (end > start + marker.length) {
      fn = ` in ${frame.slice(start + marker.length, end)}`;
    }
  }
  return ` (at ${loc.file}:${loc.line}${fn})`;
}

const REMEDIATION_HINTS: ReadonlyArray<readonly [string, string]> = [
  ["no node ", "Run `pob2 tree` to inspect valid passive node IDs for this tree version."],
  [
    "not an attribute node",
    "Only +5 Attribute travel nodes support `--attribute-node` / `--attribute`.",
  ],
  [
    "no slot ",
    'Use a valid PoE2 slot name such as "Weapon 1", "Body Armour", "Helmet", "Ring 1", "Amulet", "Flask 1", or "Charm 1".',
  ],
  ["item does not fit slot", "Ensure the item base type matches the target equipment slot."],
  ["item base not recognised", "Verify the item text uses a valid PoE2 base type."],
  ["no socket group", "Run `pob2 skills` to inspect valid 1-based socket group indices."],
  [
    "unknown power stat",
    "Omit `--stat` or choose a valid PoB2 power stat such as `CombinedDPS`, `FullDPS`, or `TotalEHP`.",
  ],
  ["unknown method", "Check supported PoB2 bridge RPC methods via `pob2 status`."],
];

export { extractXmlItemBases, type XmlItemBaseRecord };

export interface DroppedItemAlert {
  readonly issue: "#2582";
  readonly code: "missing_item_base_dropped";
  readonly severity: "critical" | "warning";
  readonly itemId: number;
  readonly rarity: string;
  readonly title: string;
  readonly missingBase: string;
  readonly affectedSlots: readonly string[];
  readonly isWeaponSlot: boolean;
  readonly message: string;
}

export function resolveSchemaErrorCode(preferred: string, fallback: ErrorCode): ErrorCode {
  for (const code of ERROR_CODES) {
    const text: string = code;
    if (text === preferred) {
      return code;
    }
  }
  return fallback;
}

export class BridgeContractError extends AppError {
  readonly contractCode: string;

  constructor(
    contractCode: string,
    fallbackCode: ErrorCode,
    category: ErrorCategory,
    message: string,
    options: AppErrorOptions = {},
  ) {
    const resolved = resolveSchemaErrorCode(contractCode, fallbackCode);
    super(resolved, category, message, {
      ...options,
      details: { ...(options.details ?? {}), contractCode },
    });
    this.name = "BridgeContractError";
    this.contractCode = contractCode;
  }
}

export function isBridgeDebugEnabled(env: Readonly<NodeJS.ProcessEnv> = process.env): boolean {
  return isTruthyEnv(env[POB2_ENV_KEYS.DEBUG]);
}

export function sanitizeBridgeError(
  message: string,
  options: { debug?: boolean | undefined; env?: Readonly<NodeJS.ProcessEnv> | undefined } = {},
): string {
  const raw = message.trim();
  if (raw.length === 0) {
    return "PoB2 engine request failed.";
  }
  const debug = options.debug ?? isBridgeDebugEnabled(options.env);
  if (debug) {
    return raw;
  }
  const tbIdx = raw.toLowerCase().indexOf("stack traceback:");
  const head = tbIdx >= 0 ? raw.slice(0, tbIdx).trim() : raw;
  const firstLine =
    head
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join(" ") || "PoB2 engine request failed.";
  let cleaned = stripLuaLocationPrefixes(firstLine).trim();
  if (cleaned.length > 0 && cleaned !== firstLine) {
    cleaned += luaErrorSite(firstLine, tbIdx >= 0 ? raw.slice(tbIdx) : "");
  }
  const low = cleaned.toLowerCase();
  for (const [marker, hint] of REMEDIATION_HINTS) {
    if (low.includes(marker) && !cleaned.includes(hint)) {
      cleaned = `${cleaned} (${hint})`;
      break;
    }
  }
  return cleaned;
}

export function validateRpcMethod(method: string): void {
  const trimmed = method.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "RPC method must be a non-empty string.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const forbiddenReason = ownValue(FORBIDDEN_RPC_METHODS, trimmed);
  if (forbiddenReason !== undefined) {
    throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", forbiddenReason, {
      exitCode: EXIT_CODES.INVALID_ARGS,
      details: { method: trimmed },
    });
  }
  if (trimmed.startsWith("compare_") || trimmed.endsWith("_tree_url")) {
    throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", `Blocked PoB2 RPC method: ${trimmed}`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
      details: { method: trimmed },
    });
  }
}

export function decodeShareCodeXml(codeOrXml: string): string | null {
  const text = codeOrXml.trim();
  if (text.length === 0) {
    return null;
  }
  if (text.startsWith("<")) {
    if (Buffer.byteLength(text, "utf8") > MAX_SHARE_XML_BYTES) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Build XML exceeds ${MAX_SHARE_XML_BYTES / (1024 * 1024)} MiB limit.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return text;
  }

  const compact = text.replace(/\s+/g, "").replaceAll("-", "+").replaceAll("_", "/");
  if (compact.length === 0 || !/^[A-Za-z0-9+/=]+$/.test(compact)) {
    return null;
  }
  const padLen = (4 - (compact.length % 4)) % 4;
  const padded = `${compact}${"=".repeat(padLen)}`;
  const compressed = Buffer.from(padded, "base64");
  if (compressed.length === 0) {
    return null;
  }

  try {
    const out = zlib.inflateSync(compressed, { maxOutputLength: MAX_SHARE_XML_BYTES });
    return out.toString("utf8");
  } catch (err) {
    if (isRecord(err) && err.code === "ERR_BUFFER_TOO_LARGE") {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Share code exceeds ${MAX_SHARE_XML_BYTES / (1024 * 1024)} MiB decompression limit.`,
        { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
      );
    }
  }
  try {
    const out = zlib.gunzipSync(compressed, { maxOutputLength: MAX_SHARE_XML_BYTES });
    return out.toString("utf8");
  } catch (err) {
    if (isRecord(err) && err.code === "ERR_BUFFER_TOO_LARGE") {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `Share code exceeds ${MAX_SHARE_XML_BYTES / (1024 * 1024)} MiB decompression limit.`,
        { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
      );
    }
    return null;
  }
}

export function validatePoe2XmlRoot(codeOrXml: string): void {
  const xmlText = decodeShareCodeXml(codeOrXml);
  if (xmlText === null) {
    return;
  }
  const head = xmlText.trimStart().slice(0, 256);
  if (
    head.includes("<PathOfBuilding>") ||
    (head.includes("<PathOfBuilding ") && !head.includes("<PathOfBuilding2"))
  ) {
    throw new BridgeContractError(
      "POE2-CROSS-GAME-BLOCK",
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Received a Path of Exile 1 build XML (<PathOfBuilding>) in `pob2`; PoE2 requires <PathOfBuilding2>.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "`pob2` requires a PoE2 `<PathOfBuilding2>` build.",
        details: { game: "poe2", detectedGame: "poe1", trigger: "<PathOfBuilding>" },
      },
    );
  }
}

export function detectDroppedItemsAgainstLoaded(
  xmlText: string,
  loadedItemIds: ReadonlySet<number>,
): readonly DroppedItemAlert[] {
  const alerts: DroppedItemAlert[] = [];
  for (const rec of extractXmlItemBases(xmlText)) {
    if (!loadedItemIds.has(rec.itemId)) {
      alerts.push({
        issue: "#2582",
        code: "missing_item_base_dropped",
        severity: rec.isWeaponSlot ? "critical" : "warning",
        itemId: rec.itemId,
        rarity: rec.rarity,
        title: rec.title,
        missingBase: rec.baseName,
        affectedSlots: rec.slots,
        isWeaponSlot: rec.isWeaponSlot,
        message: `Item #${rec.itemId} (base='${rec.baseName}', slots=[${rec.slots.join(", ")}]) was silently dropped by PoB2 because its base type is missing from the active item table.`,
      });
    }
  }
  return alerts;
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0xffffffff) {
    return false;
  }
  if (pid === process.pid) {
    return true;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (isRecord(err) && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}
