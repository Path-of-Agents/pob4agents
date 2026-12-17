// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import {
  AppError,
  CrossGameError,
  EXIT_CODES,
  echoArg,
  echoUrl,
  isRecord,
  isUnknownArray,
  POB2_ENV_KEYS,
  readNonBlankString,
  readNumberOr,
  readOptionalNumber,
  readOptionalString,
  readStringArray,
  redactSecrets,
} from "@pob4agents/core";
import { assertNotOffline, createNetHttpClient, type NetHttpClient } from "../../http/net_http.js";
import { checkPublicHttpsUrl, createPinnedLookup, type UrlGuardOptions } from "../url_guard.js";

export const D2CORE_TCB_ENV = "diablocore-4gkv4qjs9c6a0b40" as const;
export const D2CORE_TCB_ENDPOINT =
  `https://tcb-api.tencentcloudapi.com/web?env=${D2CORE_TCB_ENV}` as const;
export const D2CORE_TCB_DATA_VERSION = "2020-01-10" as const;
export const D2CORE_APP_SIGN = "diablocore" as const;
export const D2CORE_APP_ACCESS_KEY_ID = 1 as const;
export const DEFAULT_D2CORE_APP_ACCESS_KEY = "ed6fe96e6ca08acf392d360094a58477" as const;
export const D2CORE_PLAN_DETAIL_FN = "function-planner-queryplandetail" as const;
export const D2CORE_COMMENT_QUERY_FN = "function-comment-querycomment" as const;

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_D2CORE_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_COMMENT_PAGES = 5;
const DEFAULT_COMMENT_PAGE_SIZE = 20;
const COMMENT_ORDER_BY: readonly string[] = [
  "top",
  "desc",
  "commentHotScore",
  "desc",
  "_createTime",
  "desc",
];

export type D2CoreEndpointPoster = (
  functionName: string,
  requestData: Readonly<Record<string, unknown>>,
  options: { readonly timeoutMs: number },
) => Promise<unknown>;

export interface D2CoreClientOptions extends UrlGuardOptions {
  readonly client?: NetHttpClient | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly appAccessKey?: string | undefined;
  readonly d2coreApiBaseUrl?: string | undefined;
  readonly poster?: D2CoreEndpointPoster | undefined;
}

export interface D2CorePlanDetail {
  readonly id: string;
  readonly game: string;
  readonly season: string;
  readonly title: string;
  readonly owner: string;
  readonly ownerNick: string;
  readonly charClass: string;
  readonly ascendancy: string;
  readonly updatedAt: number | undefined;
  readonly desc: string;
  readonly description: string;
  readonly video: string;
  readonly videoData: Readonly<Record<string, unknown>> | undefined;
  readonly buildGuide: Readonly<Record<string, unknown>> | undefined;
  readonly variants: readonly Readonly<Record<string, unknown>>[];
  readonly rawPassives: unknown;
  readonly rawSkill: Readonly<Record<string, unknown>> | undefined;
  readonly rawGear: Readonly<Record<string, unknown>> | undefined;
  readonly rawSquireGear?: Readonly<Record<string, unknown>> | undefined;
  readonly commentCount: number;
}

export interface D2CoreCommentReply {
  readonly id: string;
  readonly content: string;
  readonly fromUid: string;
  readonly fromNick: string;
  readonly toNick: string;
  readonly likeCount: number;
  readonly createdAt: number | undefined;
  readonly picList: readonly string[];
}

export interface D2CoreComment {
  readonly id: string;
  readonly top: number;
  readonly content: string;
  readonly fromUid: string;
  readonly fromNick: string;
  readonly likeCount: number;
  readonly createdAt: number | undefined;
  readonly picList: readonly string[];
  readonly replyCount: number;
  readonly replies: readonly D2CoreCommentReply[];
}

export interface D2CoreCommentsResult {
  readonly comments: readonly D2CoreComment[];
  readonly total: number;
  readonly fetchedPages: number;
  readonly hasMore: boolean;
}

function encodeBase64UrlJson(obj: Readonly<Record<string, unknown>>): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

export function resolveD2CoreAppAccessKey(
  env: Readonly<NodeJS.ProcessEnv> = process.env,
  explicit?: string | undefined,
): string {
  const fromExplicit = explicit?.trim();
  if (fromExplicit !== undefined && fromExplicit.length > 0) {
    return fromExplicit;
  }
  const fromEnv = env[POB2_ENV_KEYS.D2CORE_APP_ACCESS_KEY]?.trim();
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return fromEnv;
  }
  return DEFAULT_D2CORE_APP_ACCESS_KEY;
}

/**
 * Construct the CloudBase public SPA `X-TCB-App-Source` header with a standard HS256 JWT signature.
 */
export function buildD2CoreAuthHeader(appAccessKey: string, nowMs = Date.now()): string {
  const timestamp = Math.trunc(nowMs);
  const headerB64 = encodeBase64UrlJson({ alg: "HS256", typ: "JWT" });
  const payloadB64 = encodeBase64UrlJson({
    data: {},
    timestamp,
    appAccessKeyId: D2CORE_APP_ACCESS_KEY_ID,
    appSign: D2CORE_APP_SIGN,
  });
  const signature = crypto
    .createHmac("sha256", appAccessKey)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");
  return `timestamp=${timestamp};appAccessKeyId=${D2CORE_APP_ACCESS_KEY_ID};appSign=${D2CORE_APP_SIGN};sign=${headerB64}.${payloadB64}.${signature}`;
}

function createAuthRotationError(detail: string): AppError {
  return new AppError(
    "POE2-IMPORT-ERROR",
    "ImportError",
    `d2core CloudBase authentication failed (${detail}). The public SPA appAccessKey may have been rotated; set ${POB2_ENV_KEYS.D2CORE_APP_ACCESS_KEY} to override.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: `Set ${POB2_ENV_KEYS.D2CORE_APP_ACCESS_KEY} if d2core.com rotated its frontend CloudBase key.`,
      details: { reason: "d2core_auth_failed" },
    },
  );
}

function isAuthErrorCode(code: string, message: string): boolean {
  const norm = `${code} ${message}`.toUpperCase();
  return (
    norm.includes("ACCESS_TOKEN") ||
    norm.includes("INVALID_SIGN") ||
    norm.includes("SIGNATURE") ||
    norm.includes("AUTH") ||
    norm.includes("FORBIDDEN")
  );
}

/**
 * Unwrap a CloudBase `functions.invokeFunction` HTTP JSON response body strictly via `unknown`.
 */
export function unwrapD2CoreCloudResponse(
  rawEnvelope: unknown,
  functionName: string,
  secretsToRedact: readonly string[] = [],
): unknown {
  if (!isRecord(rawEnvelope)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `d2core CloudBase '${functionName}' returned a non-object JSON envelope.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const outerCode = readOptionalString(rawEnvelope, "code") ?? "";
  const outerMsg = readOptionalString(rawEnvelope, "message") ?? "";
  if (outerCode.length > 0 && outerCode !== "0" && outerCode !== "SUCCESS") {
    const safeCode = redactSecrets(echoArg(outerCode), secretsToRedact);
    const safeMsg = redactSecrets(echoArg(outerMsg || "unknown error"), secretsToRedact);
    if (isAuthErrorCode(outerCode, outerMsg)) {
      throw createAuthRotationError(`${safeCode}: ${safeMsg}`);
    }
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `d2core CloudBase '${functionName}' returned error ${safeCode}: ${safeMsg}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const dataField = rawEnvelope.data;
  if (!isRecord(dataField) || !Object.hasOwn(dataField, "response_data")) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `d2core CloudBase '${functionName}' response is missing data.response_data.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const innerRaw = dataField.response_data;
  if (typeof innerRaw === "string") {
    try {
      const parsed: unknown = JSON.parse(innerRaw);
      return parsed;
    } catch (cause) {
      throw new AppError(
        "POE2-IMPORT-ERROR",
        "ImportError",
        `d2core CloudBase '${functionName}' returned malformed JSON in response_data.`,
        { exitCode: EXIT_CODES.INVALID_ARGS, cause },
      );
    }
  }
  return innerRaw;
}

export async function invokeD2CoreCloudFunction(
  functionName: string,
  requestData: Readonly<Record<string, unknown>>,
  options: D2CoreClientOptions = {},
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (options.poster !== undefined) {
    return options.poster(functionName, requestData, { timeoutMs });
  }

  const env = options.env ?? process.env;
  const endpointUrl = options.d2coreApiBaseUrl?.trim() || D2CORE_TCB_ENDPOINT;
  const appAccessKey = resolveD2CoreAppAccessKey(env, options.appAccessKey);

  const client =
    options.client ??
    createNetHttpClient({
      env,
      proxy: options.proxy,
      offline: options.offline,
      extraSecretsToRedact: [appAccessKey],
    });
  assertNotOffline(client, endpointUrl);

  const pinnedAddrs = client.hasCustomTransport
    ? []
    : await checkPublicHttpsUrl(endpointUrl, {
        allowLoopbackForTest: options.allowLoopbackForTest,
        resolveHost: options.resolveHost,
      });

  const payloadBody = JSON.stringify({
    action: "functions.invokeFunction",
    dataVersion: D2CORE_TCB_DATA_VERSION,
    env: D2CORE_TCB_ENV,
    function_name: functionName,
    request_data: JSON.stringify({ ...requestData, token: "" }),
  });

  const secretList = [appAccessKey];
  let resp: Awaited<ReturnType<NetHttpClient["request"]>>;
  try {
    resp = await client.request({
      method: "POST",
      url: endpointUrl,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-TCB-App-Source": buildD2CoreAuthHeader(appAccessKey),
      },
      body: payloadBody,
      timeoutMs,
      maxBytes: MAX_D2CORE_RESPONSE_BYTES,
      ...(pinnedAddrs.length > 0 ? { lookup: createPinnedLookup(pinnedAddrs) } : {}),
    });
  } catch (err) {
    if (err instanceof AppError) {
      const cleanMsg = redactSecrets(err.message, secretList);
      if (cleanMsg !== err.message) {
        throw new AppError(err.code, err.category, cleanMsg, {
          exitCode: err.exitCode,
          ...(err.hint !== undefined ? { hint: redactSecrets(err.hint, secretList) } : {}),
        });
      }
    }
    throw err;
  }

  if (resp.status >= 300 && resp.status < 400) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Refusing unexpected HTTP ${resp.status} redirect from d2core CloudBase endpoint '${echoUrl(redactSecrets(endpointUrl, secretList))}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (resp.status === 401 || resp.status === 403) {
    throw createAuthRotationError(`HTTP ${resp.status}`);
  }
  if (resp.status < 200 || resp.status >= 300) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `d2core CloudBase '${functionName}' returned HTTP ${resp.status}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { status: resp.status } },
    );
  }

  let parsedOuter: unknown;
  try {
    parsedOuter = JSON.parse(resp.body.toString("utf8"));
  } catch (cause) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `d2core CloudBase '${functionName}' returned invalid JSON.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, cause },
    );
  }

  return unwrapD2CoreCloudResponse(parsedOuter, functionName, secretList);
}

/**
 * Narrow and validate a `function-planner-queryplandetail` payload into a typed `D2CorePlanDetail`.
 */
export function parseD2CorePlanDetailPayload(raw: unknown, bdId: string): D2CorePlanDetail {
  if (!isRecord(raw)) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `d2core build '${echoArg(bdId)}' returned an invalid plan payload.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const errMsg = readOptionalString(raw, "errMsg")?.trim() ?? "";
  const data = raw.data;
  if (!isRecord(data)) {
    const isNotFound = errMsg.includes("不存在") || errMsg.toLowerCase().includes("not found");
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      isNotFound
        ? `d2core build '${echoArg(bdId)}' does not exist or has been deleted (${errMsg || "not found"}).`
        : `d2core build '${echoArg(bdId)}' failed to load (${errMsg || "missing plan data"}).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        details: { reason: isNotFound ? "d2core_not_found" : "d2core_plan_error", id: bdId },
      },
    );
  }

  const game = (readOptionalString(data, "game") ?? "").trim().toLowerCase();
  if (game === "poe1" || game === "poe") {
    throw new CrossGameError({
      game: "poe2",
      detectedGame: "poe1",
      trigger: `d2core bd=${echoArg(bdId)} game="${game}"`,
      error: `d2core build '${echoArg(bdId)}' belongs to Path of Exile 1 (game='${game}'), not Path of Exile 2.`,
      remediation:
        "Provide a Path of Exile 2 planner link ('https://www.d2core.com/poe2/planner?bd=...').",
      ruleId: "D2CORE_POE1_GAME",
    });
  }
  if (game !== "poe2") {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `d2core build '${echoArg(bdId)}' belongs to unsupported game '${echoArg(game || "unknown")}' (expected 'poe2').`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Only Path of Exile 2 ('game=poe2') builds on d2core.com are supported by pob2.",
        details: { reason: "d2core_cross_game", detectedGame: game || "unknown", id: bdId },
      },
    );
  }

  const variants: Record<string, unknown>[] = [];
  if (isUnknownArray(data.variants)) {
    for (const entry of data.variants) {
      if (isRecord(entry)) {
        variants.push(entry);
      }
    }
  }

  return {
    id: readNonBlankString(data, "_id") ?? bdId,
    game,
    season: (readOptionalString(data, "season") ?? "").trim(),
    title: (readOptionalString(data, "title") ?? "").trim(),
    owner: (readOptionalString(data, "owner") ?? "").trim(),
    ownerNick: (readOptionalString(data, "owner_nick") ?? "").trim(),
    charClass: (readOptionalString(data, "char") ?? "").trim(),
    ascendancy: (readOptionalString(data, "ascendancy") ?? "").trim(),
    updatedAt: readOptionalNumber(data, "_updateTime") ?? readOptionalNumber(data, "_createTime"),
    desc: readOptionalString(data, "desc") ?? "",
    description: readOptionalString(data, "description") ?? "",
    video: (readOptionalString(data, "video") ?? "").trim(),
    videoData: isRecord(data.videoData) ? data.videoData : undefined,
    buildGuide: isRecord(data.buildGuide) ? data.buildGuide : undefined,
    variants,
    rawPassives: Object.hasOwn(data, "passives") ? data.passives : undefined,
    rawSkill: isRecord(data.skill) ? data.skill : undefined,
    rawGear: isRecord(data.gear) ? data.gear : undefined,
    rawSquireGear: isRecord(data.squireGear) ? data.squireGear : undefined,
    commentCount: readNumberOr(data, "comment_count", 0),
  };
}

export async function fetchD2CorePlanDetail(
  bdId: string,
  options: D2CoreClientOptions = {},
): Promise<D2CorePlanDetail> {
  const payload = await invokeD2CoreCloudFunction(
    D2CORE_PLAN_DETAIL_FN,
    { bd: bdId, enableVariant: true, viewMode: "read" },
    options,
  );
  return parseD2CorePlanDetailPayload(payload, bdId);
}

function parseCommentReply(raw: Record<string, unknown>): D2CoreCommentReply {
  return {
    id: readOptionalString(raw, "_id") ?? "",
    content: readOptionalString(raw, "content") ?? "",
    fromUid: readOptionalString(raw, "from_uid") ?? "",
    fromNick: (readOptionalString(raw, "from_nick") ?? "").trim() || "匿名用户",
    toNick: (readOptionalString(raw, "to_nick") ?? "").trim(),
    likeCount: readNumberOr(raw, "likeCount", 0),
    createdAt: readOptionalNumber(raw, "_createTime"),
    picList: readStringArray(raw, "pic_list"),
  };
}

function parseCommentEntry(raw: Record<string, unknown>): D2CoreComment {
  const replies: D2CoreCommentReply[] = [];
  if (isUnknownArray(raw.replyList)) {
    for (const item of raw.replyList) {
      if (isRecord(item) && item.deleted !== true) {
        replies.push(parseCommentReply(item));
      }
    }
  }
  return {
    id: readOptionalString(raw, "_id") ?? "",
    top: readNumberOr(raw, "top", 0),
    content: readOptionalString(raw, "content") ?? "",
    fromUid: readOptionalString(raw, "from_uid") ?? "",
    fromNick: (readOptionalString(raw, "from_nick") ?? "").trim() || "匿名用户",
    likeCount: readNumberOr(raw, "likeCount", 0),
    createdAt: readOptionalNumber(raw, "_createTime"),
    picList: readStringArray(raw, "pic_list"),
    replyCount: readNumberOr(raw, "reply_count", replies.length),
    replies,
  };
}

export function parseD2CoreCommentsPagePayload(raw: unknown): {
  readonly items: readonly D2CoreComment[];
  readonly total: number;
  readonly hasNextPage: boolean;
} {
  if (!isRecord(raw)) {
    return { items: [], total: 0, hasNextPage: false };
  }
  const rawList = isUnknownArray(raw.data)
    ? raw.data
    : isRecord(raw.data) && isUnknownArray(raw.data.list)
      ? raw.data.list
      : [];
  const items: D2CoreComment[] = [];
  for (const entry of rawList) {
    if (isRecord(entry) && entry.deleted !== true) {
      items.push(parseCommentEntry(entry));
    }
  }
  const total = readNumberOr(raw, "total", items.length);
  const hasNextPage = raw.hasNextPage === true;
  return { items, total, hasNextPage };
}

export async function fetchD2CoreComments(
  bdId: string,
  options: D2CoreClientOptions & {
    readonly commentPages?: number | undefined;
    readonly pageSize?: number | undefined;
  } = {},
): Promise<D2CoreCommentsResult> {
  const rawPages = options.commentPages;
  const maxPages =
    typeof rawPages === "number" && Number.isFinite(rawPages)
      ? Math.min(MAX_COMMENT_PAGES, Math.max(1, Math.trunc(rawPages)))
      : 1;
  const rawPageSize = options.pageSize;
  const pageSize =
    typeof rawPageSize === "number" && Number.isFinite(rawPageSize)
      ? Math.min(50, Math.max(1, Math.trunc(rawPageSize)))
      : DEFAULT_COMMENT_PAGE_SIZE;
  const allComments: D2CoreComment[] = [];
  const seenIds = new Set<string>();
  let total = 0;
  let fetchedPages = 0;
  let hasMore = false;

  for (let pageIndex = 1; pageIndex <= maxPages; pageIndex += 1) {
    const payload = await invokeD2CoreCloudFunction(
      D2CORE_COMMENT_QUERY_FN,
      {
        topic_id: bdId,
        topic_type: "build",
        pageIndex,
        pageSize,
        orderBy: COMMENT_ORDER_BY,
      },
      options,
    );
    const page = parseD2CoreCommentsPagePayload(payload);
    fetchedPages += 1;
    total = Math.max(total, page.total);
    for (const c of page.items) {
      if (c.id.length === 0 || !seenIds.has(c.id)) {
        if (c.id.length > 0) {
          seenIds.add(c.id);
        }
        allComments.push(c);
      }
    }
    hasMore = page.hasNextPage;
    if (!page.hasNextPage || page.items.length === 0) {
      break;
    }
  }

  return {
    comments: allComments,
    total: Math.max(total, allComments.length),
    fetchedPages,
    hasMore,
  };
}
