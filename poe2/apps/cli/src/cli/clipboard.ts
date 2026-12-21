// SPDX-License-Identifier: GPL-3.0-only
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  CrossGameError,
  checkInlineInputGuard,
  countCodepoints,
  EXIT_CODES,
  echoPath,
  isRecord,
  shareCodeToXml,
  stripUtf8Bom,
} from "@pob4agents/core";
import { validateUrl } from "@pob4agents/game-data";
import type { CliIo, ClipboardExecResult, ClipboardExecRunner } from "./types.js";

const POE1_XML_ROOT_RE = /<PathOfBuilding(?:\s|>)/i;
const POE2_XML_ROOT_RE = /<PathOfBuilding2(?:\s|>)/i;
const HTTP_URL_RE = /^https?:\/\/\S+$/i;
const SHARE_CODE_SHAPE_RE = /^[A-Za-z0-9+/_=-]{32,}$/;
const SUPPORTED_URL_HOST_RE =
  /^https?:\/\/(?:[a-z0-9-]+\.)?(?:pobb\.in|pob\.codes|poe2db\.tw|poe\.ninja|poe2\.ninja|maxroll\.gg|mobalytics\.gg|solvedexile\.com|pathofexile\.com|pathofexile2\.com|pathofexile\.tw|poe\.game\.qq\.com|wegame\.com\.cn|wegame\.com|pastebin\.com)(?=[/?#:]|$)/i;

const ITEM_TEXT_HEADER_RE =
  /^(?:Item Class|Rarity|物品種類|物品类别|稀有度|稀\s*有\s*度)\s*[:：]/im;
const ITEM_SEPARATOR_RE = /^-{4,}$/m;

export type RecognizedPayloadKind = "xml" | "share_code" | "url" | "item_text";

export interface ValidatedClipboardPayload {
  readonly content: string;
  readonly kind: RecognizedPayloadKind;
  readonly charCount: number;
}

export interface ReadClipboardOptions {
  readonly platform?: NodeJS.Platform | undefined;
  readonly runner?: ClipboardExecRunner | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface ResolveInputOptions {
  readonly inline?: string | undefined;
  readonly filePath?: string | undefined;
  readonly useClipboard?: boolean | undefined;
  readonly cwd?: string | undefined;
  readonly io?: CliIo | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly clipboardRunner?: ClipboardExecRunner | undefined;
  readonly allowAnyInlineForItemText?: boolean | undefined;
}

export interface ResolvedCliInput {
  readonly content: string;
  readonly sourceLabel: string;
  readonly fromClipboard: boolean;
  readonly kind?: RecognizedPayloadKind | undefined;
}

function defaultExecRunner(timeoutMs: number): ClipboardExecRunner {
  return (command: string, args: readonly string[]): ClipboardExecResult => {
    const res = spawnSync(command, [...args], {
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let errorCode: string | undefined;
    if (res.error !== undefined && typeof res.error === "object" && res.error !== null) {
      const codeVal = Reflect.get(res.error, "code");
      if (typeof codeVal === "string") {
        errorCode = codeVal;
      }
    }
    return {
      status: res.status,
      stdout: typeof res.stdout === "string" ? res.stdout : "",
      stderr: typeof res.stderr === "string" ? res.stderr : "",
      errorCode,
    };
  };
}

function makeClipboardError(
  reason: "empty_clipboard" | "clipboard_unavailable" | "unrecognized_format",
  message: string,
  extraDetails?: Readonly<Record<string, unknown>>,
): AppError {
  return new AppError("POE2-INVALID-CLIPBOARD", "InvalidClipboard", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
    hint: "Copy a valid PoE2 share code, <PathOfBuilding2> XML, supported URL, or PoE2 Ctrl+C item/tablet text — or pass @<file> / '-' (stdin).",
    details: {
      reason,
      ...extraDetails,
    },
  });
}

function assertNotPoe1Xml(raw: string, sourceTag: string): void {
  if (POE1_XML_ROOT_RE.test(raw) && !POE2_XML_ROOT_RE.test(raw)) {
    throw new CrossGameError({
      trigger: sourceTag,
      error: "Detected PoE1 <PathOfBuilding> XML root; PoE2 requires <PathOfBuilding2>.",
      remediation: "Export the build from Path of Building (PoE2).",
      ruleId: "POE2_CROSS_GAME_XML_ROOT",
    });
  }
}

/**
 * `#TG-TS1` cross-platform zero-`.node` clipboard reader (strictly inside `apps/cli`).
 * Distinguishes empty clipboard vs headless/sandbox missing clipboard utility/permission,
 * and NEVER echoes clipboard plaintext in errors or logs.
 */
export function readSystemClipboard(options: ReadClipboardOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const runner = options.runner ?? defaultExecRunner(options.timeoutMs ?? 5_000);

  const candidates: ReadonlyArray<readonly [string, readonly string[]]> =
    platform === "win32"
      ? [
          [
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-WindowStyle",
              "Hidden",
              "-Command",
              "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $c = Get-Clipboard -Raw; if ($null -ne $c) { [Console]::Out.Write($c) }",
            ],
          ],
          [
            "pwsh",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $c = Get-Clipboard -Raw; if ($null -ne $c) { [Console]::Out.Write($c) }",
            ],
          ],
        ]
      : platform === "darwin"
        ? [["pbpaste", []]]
        : [
            ["wl-paste", ["--no-newline"]],
            ["xclip", ["-o", "-selection", "clipboard"]],
            ["xsel", ["--clipboard", "--output"]],
          ];

  let sawMissingTool = false;
  let sawAccessOrHeadlessFailure = false;

  for (const [cmd, args] of candidates) {
    const res = runner(cmd, args);
    if (res.errorCode === "ENOENT") {
      sawMissingTool = true;
      continue;
    }
    if (res.errorCode === "EACCES" || res.errorCode === "EPERM") {
      sawAccessOrHeadlessFailure = true;
      continue;
    }
    if (res.status === 0) {
      if (res.stdout.trim().length === 0) {
        throw makeClipboardError(
          "empty_clipboard",
          "Clipboard is empty. Copy a PoE2 build share code, XML, URL, or Ctrl+C item/tablet text first.",
          { platform },
        );
      }
      return res.stdout;
    }
    sawAccessOrHeadlessFailure = true;
  }

  const detailMsg = sawAccessOrHeadlessFailure
    ? `Clipboard access failed in this ${platform} environment (headless session, missing display server, or sandbox permission denial).`
    : sawMissingTool
      ? `No supported clipboard utility found on ${platform} (expected PowerShell on Windows, pbpaste on macOS, or wl-paste/xclip/xsel on Linux).`
      : `Clipboard unavailable on ${platform}.`;

  throw makeClipboardError(
    "clipboard_unavailable",
    `${detailMsg} Pass input via @<file> or '-' (stdin).`,
    {
      platform,
      missingUtility: sawMissingTool && !sawAccessOrHeadlessFailure,
    },
  );
}

/**
 * In-memory validation of clipboard content with ZERO plaintext echo on failure.
 */
export function validateClipboardPayload(raw: string): ValidatedClipboardPayload {
  const trimmed = raw.trim();
  const charCount = countCodepoints(trimmed);
  if (trimmed.length === 0) {
    throw makeClipboardError(
      "empty_clipboard",
      "Clipboard is empty. Copy a PoE2 build share code, XML, URL, or Ctrl+C item/tablet text first.",
      { charCount: 0 },
    );
  }

  // 1. XML (<PathOfBuilding> vs <PathOfBuilding2>)
  assertNotPoe1Xml(trimmed, "clipboard XML");
  if (POE2_XML_ROOT_RE.test(trimmed)) {
    return { content: trimmed, kind: "xml", charCount };
  }

  // 2. Supported URL (including WeGame, pobb.in, poe2db, poe.ninja, maxroll, solvedexile, official Trade2)
  if (HTTP_URL_RE.test(trimmed)) {
    // Run PoE1 URL guardrail without echoing clipboard plaintext
    try {
      validateUrl(trimmed, { expectedGame: "poe2" });
    } catch (err) {
      if (err instanceof CrossGameError) {
        throw new CrossGameError({
          trigger: "clipboard URL",
          error: "Clipboard URL belongs to PoE1; PoE2 CLI (`pob2`) requires PoE2 links.",
          remediation: err.remediation ?? "Copy a PoE2 build link.",
          ruleId: err.ruleId,
        });
      }
      throw err;
    }
    if (SUPPORTED_URL_HOST_RE.test(trimmed)) {
      return { content: trimmed, kind: "url", charCount };
    }
    throw makeClipboardError(
      "unrecognized_format",
      "Clipboard URL host is not a supported PoE2 build or Trade2 domain.",
      { charCount },
    );
  }

  // 3. PoB2 item / tablet Ctrl+C text
  if (ITEM_TEXT_HEADER_RE.test(trimmed) && ITEM_SEPARATOR_RE.test(trimmed)) {
    return { content: trimmed, kind: "item_text", charCount };
  }

  // 4. PoB2 share code (validate zlib-compressed XML root strictly in memory)
  const compactCode = trimmed.replace(/\s+/g, "");
  if (SHARE_CODE_SHAPE_RE.test(compactCode)) {
    try {
      const decodedXml = shareCodeToXml(compactCode);
      assertNotPoe1Xml(decodedXml, "clipboard share code");
      if (POE2_XML_ROOT_RE.test(decodedXml)) {
        return { content: compactCode, kind: "share_code", charCount };
      }
    } catch (err) {
      if (err instanceof CrossGameError) {
        throw err;
      }
      if (err instanceof AppError && err.code === "POE2-ZIP-BOMB") {
        throw err;
      }
      // Fall through to structured unrecognized_format error with zero echo.
    }
  }

  throw makeClipboardError(
    "unrecognized_format",
    `Clipboard content (${charCount} chars) is not a recognized PoE2 share code, <PathOfBuilding2> XML, WeGame/supported URL, or PoE2 item/tablet Ctrl+C text.`,
    { charCount },
  );
}

const UNREADABLE_INPUT_CODES: ReadonlySet<string> = new Set([
  "EISDIR",
  "EACCES",
  "EPERM",
  "EBUSY",
  "ENOENT",
  "ENOTDIR",
  "ELOOP",
  "ENAMETOOLONG",
  "ERR_FS_FILE_TOO_LARGE",
  "ERR_STRING_TOO_LONG",
]);

function readLocalFileStrict(filePath: string, cwd: string): { content: string; resolved: string } {
  const resolved = path.resolve(cwd, filePath);
  if (!fs.existsSync(resolved)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Input file not found: ${echoPath(resolved)}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  let raw: string;
  try {
    raw = fs.readFileSync(resolved, "utf8");
  } catch (err) {
    const reason = isRecord(err) && typeof err.code === "string" ? err.code : "";
    // Only what the caller can put right (a directory, no permission, a file another program
    // holds open, an oversized file) is a bad request. A machine fault such as EMFILE or EIO
    // stays an internal error.
    if (!UNREADABLE_INPUT_CODES.has(reason)) {
      throw err;
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Input file cannot be read (${reason}): ${echoPath(resolved)}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        cause: err,
      },
    );
  }
  return { content: stripUtf8Bom(raw), resolved };
}

function readStdinText(io?: CliIo): string {
  const text = io?.readStdin !== undefined ? io.readStdin() : fs.readFileSync(0, "utf8");
  if (text.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Received empty stdin ('-'). Pipe input text or pass --file / --clipboard.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return text;
}

/**
 * Reusable `#TG-TS1` input resolver for `load` / `import` / `diagnose` / `craft inspect` /
 * `craft next` / `tablet inspect`:
 * - Enforces `@pob4agents/core` `checkInlineInputGuard` (> 4,096 chars -> `POE2-INPUT-TOO-LARGE`, zero echo).
 * - Supports `--clipboard`, `--file <path>`, `@<file>`, `-` (stdin), or existing local path.
 * - Blocks PoE1 `<PathOfBuilding>` XML (`POE2-CROSS-GAME-BLOCK`, exit 1).
 */
export function resolveCliInput(options: ResolveInputOptions): ResolvedCliInput {
  const cwd = options.cwd ?? process.cwd();

  if (options.useClipboard === true) {
    const raw = readSystemClipboard({
      platform: options.platform,
      runner: options.clipboardRunner,
    });
    const validated = validateClipboardPayload(raw);
    return {
      content: validated.content,
      sourceLabel: `clipboard:${validated.kind}`,
      fromClipboard: true,
      kind: validated.kind,
    };
  }

  if (options.filePath !== undefined) {
    const trimmedPath = options.filePath.trim();
    if (trimmedPath === "-") {
      const content = readStdinText(options.io);
      assertNotPoe1Xml(content, "stdin");
      return { content, sourceLabel: "stdin", fromClipboard: false };
    }
    const { content, resolved } = readLocalFileStrict(trimmedPath, cwd);
    assertNotPoe1Xml(content, resolved);
    return { content, sourceLabel: resolved, fromClipboard: false };
  }

  const rawInline = options.inline;
  if (rawInline === undefined || rawInline.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Missing input source. Pass --clipboard, --file <path>, @<file>, '-' (stdin), or short inline text.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const trimmed = rawInline.trim();
  if (trimmed === "-") {
    const content = readStdinText(options.io);
    assertNotPoe1Xml(content, "stdin");
    return { content, sourceLabel: "stdin", fromClipboard: false };
  }

  if (trimmed.startsWith("@")) {
    const targetPath = trimmed.slice(1).trim();
    if (targetPath.length === 0) {
      throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Missing file path after '@'.", {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
    const { content, resolved } = readLocalFileStrict(targetPath, cwd);
    assertNotPoe1Xml(content, resolved);
    return { content, sourceLabel: resolved, fromClipboard: false };
  }

  let isExistingLocalPath = false;
  if (!trimmed.includes("\n") && trimmed.length <= 512) {
    try {
      const candidate = path.resolve(cwd, trimmed);
      isExistingLocalPath = fs.existsSync(candidate) && fs.statSync(candidate).isFile();
    } catch {
      isExistingLocalPath = false;
    }
  }

  // Enforce #TG-TS1 bare inline guard (>4,096 chars -> POE2-INPUT-TOO-LARGE, ZERO echo!)
  checkInlineInputGuard(trimmed, { isExistingLocalPath });

  if (isExistingLocalPath) {
    const { content, resolved } = readLocalFileStrict(trimmed, cwd);
    assertNotPoe1Xml(content, resolved);
    return { content, sourceLabel: resolved, fromClipboard: false };
  }

  assertNotPoe1Xml(trimmed, "inline");
  return { content: trimmed, sourceLabel: "inline", fromClipboard: false };
}

/**
 * Sanitize remote build-import errors originating from `--clipboard` so clipboard URLs,
 * handles, or slugs are never echoed in error messages or `details.url`.
 */
export function sanitizeClipboardBuildImportError(err: AppError): AppError {
  if (err.code === "POE2-OFFLINE-BLOCKED") {
    return new AppError(
      "POE2-OFFLINE-BLOCKED",
      "OfflineBlocked",
      "Network request blocked because offline mode is enabled (clipboard URL).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (err instanceof CrossGameError) {
    return new CrossGameError({
      game: err.game,
      detectedGame: err.detectedGame,
      trigger: "clipboard URL",
      error:
        "Clipboard build belongs to Path of Exile 1; PoE2 CLI (`pob2`) supports Path of Exile 2 only.",
      remediation: err.remediation ?? "Import a Path of Exile 2 build or copy a PoB2 share code.",
      ...(err.ruleId !== undefined ? { ruleId: err.ruleId } : {}),
    });
  }
  if (err.code === "POE2-ZIP-BOMB") {
    return new AppError(
      "POE2-ZIP-BOMB",
      "SecurityBlock",
      "Clipboard URL response exceeded the allowed size limit.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (err.code === "POE2-IMPORT-ERROR" && err.details !== undefined) {
    const reason = typeof err.details.reason === "string" ? err.details.reason : "";
    if (reason === "poe_ninja_overview_page_unsupported") {
      return new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        "Clipboard URL points to an unsupported poe.ninja page (R-08: no HTML scraping). Copy a single character URL or click 'Copy PoB Code' and run `pob2 load --clipboard`.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          ...(err.hint !== undefined ? { hint: err.hint } : {}),
          details: { reason },
        },
      );
    }
    if (reason === "maxroll_planner_unsupported") {
      return new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        "Clipboard URL points to a Maxroll PoE2 interactive planner page, not a direct PoB2 export. Use the page's Export PoB (or .build) option, copy the PoB2 share code, and run `pob2 load --clipboard`.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          ...(err.hint !== undefined ? { hint: err.hint } : {}),
          details: { reason },
        },
      );
    }
    if (reason.startsWith("solvedexile_")) {
      const status = typeof err.details.status === "number" ? err.details.status : undefined;
      const cfMitigated =
        typeof err.details.cfMitigated === "string" ? err.details.cfMitigated : undefined;
      const gameId = typeof err.details.gameId === "string" ? err.details.gameId : undefined;
      const safeDetails: Record<string, unknown> = { reason };
      if (status !== undefined) {
        safeDetails.status = status;
      }
      if (cfMitigated !== undefined) {
        safeDetails.cfMitigated = cfMitigated;
      }
      if (gameId !== undefined) {
        safeDetails.gameId = gameId;
      }
      let message: string;
      if (
        reason === "solvedexile_profile_page_unsupported" ||
        reason === "solvedexile_unsupported_url"
      ) {
        message =
          "Clipboard URL points to an unsupported Solved Exile page. Use the page's Share button to copy a build link (/u/<handle>/<slug> or /b/<id>) rather than the browser address bar, or press 'C' on Solved Exile and run `pob2 load --clipboard`.";
      } else if (reason === "solvedexile_not_found") {
        message =
          "Solved Exile build from clipboard URL was not found (HTTP 404). Open the build page, press 'C' to copy the PoB code, and run `pob2 load --clipboard`.";
      } else if (reason === "solvedexile_fetch_blocked") {
        const detail =
          cfMitigated !== undefined
            ? `HTTP ${status ?? "?"}, cf-mitigated=${cfMitigated}`
            : `HTTP ${status ?? "?"}`;
        message = `[POE2-FETCH-BLOCKED] Solved Exile build fetch from clipboard URL was blocked (${detail}). Open the build page, press 'C' to copy the PoB code, and run \`pob2 load --clipboard\`.`;
      } else if (reason === "solvedexile_http_error") {
        message = `[POE2-FETCH-HTTP-ERROR] Solved Exile build fetch from clipboard URL returned HTTP ${status ?? "?"}. Open the build page, press 'C' to copy the PoB code, and run \`pob2 load --clipboard\`.`;
      } else if (reason === "solvedexile_redirect_blocked") {
        message =
          "Solved Exile clipboard URL redirected to a disallowed target. Open the build page, press 'C' to copy the PoB code, and run `pob2 load --clipboard`.";
      } else {
        message = `Solved Exile clipboard URL did not yield a valid PoE2 build payload (${reason}). Open the build page, press 'C' to copy the PoB code, and run \`pob2 load --clipboard\`.`;
      }
      return new AppError("POE2-IMPORT-ERROR", "ImportError", message, {
        exitCode: EXIT_CODES.INVALID_ARGS,
        ...(err.hint !== undefined ? { hint: err.hint } : {}),
        details: safeDetails,
      });
    }
  }
  return err;
}
