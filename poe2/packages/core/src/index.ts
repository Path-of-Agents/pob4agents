// SPDX-License-Identifier: GPL-3.0-only
export {
  POE2_GROUND_PACK_ENGINE_URL_RE,
  POE2_GROUND_PACK_POE2DB_URL_RE,
  type Poe2GroundReferencePack,
  Poe2GroundReferencePackSchema,
} from "@pob4agents/schema";
export {
  buildChangelogPayload,
  CHANGELOG_BEGIN_MARKER,
  CHANGELOG_END_MARKER,
  type ChangelogLang,
  type ChangelogPayload,
  compareSemver,
  formatChangelogText,
  normalizeChangelogLang,
  parseChangelog,
  parseChangelogLang,
  parseSemverTuple,
  RELEASES_URL,
} from "./changelog.js";
export { parseCookbookMarkdown } from "./cookbook_frontmatter.js";
export {
  AppError,
  type AppErrorOptions,
  boundedErrorMessage,
  CrossGameError,
  EXIT_CODES,
  LegacyPatchError,
  POE1_INSTALL_URL,
  POE1_PRODUCT,
  poe1Redirect,
  resolveSchemaErrorCode,
  toAppError,
} from "./errors.js";
export {
  APP_DIR_NAME,
  CLI_NAME,
  DAEMON_BOOT_ERROR_FILENAME,
  DAEMON_LOCK_FILENAME,
  DAEMON_LOG_FILENAME,
  DAEMON_STATE_FILENAME,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_IDLE_SEC,
  ENGINE_SUBDIR,
  GAME_ID,
  GAME_NAME,
  inferQuestRewardActFromStringId,
  isExpeditionLogbookQuestReward,
  isTruthyEnv,
  LICENSE_SPDX,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  POB2_ENV_KEYS,
  POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE,
  POE2BRAIN_ATTRIBUTION,
  TOKEN_HEADER,
} from "./game_profile.js";
export {
  hasPrototypePollutionKey,
  isPrototypePollutionKey,
  isRecord,
  isUnknownArray,
  ownValue,
  readBooleanOr,
  readNonBlankString,
  readNumberOr,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  readStringArray,
  readStringOr,
} from "./guards.js";
export {
  foldHan,
  foldSearchText,
  HAN_FOLD_MAP,
  HAS_CJK_RE,
  hasCjk,
  normalizeClipboardModLine,
  stripLocalModPrefixes,
} from "./i18n/han_fold.js";
export {
  buildHanScriptSets,
  findStrictSimplifiedChars,
  findStrictTraditionalChars,
  type HanScriptSets,
  hasStrictSimplifiedHan,
  hasStrictTraditionalHan,
} from "./i18n/han_script.js";
export {
  buildUniqueTitleLookupList,
  indexUniqueZhCandidates,
  type ResolvedUniqueZhBucket,
  resolveCanonicalUniqueTitle,
  selectCanonicalUniqueCn,
} from "./i18n/unique_l10n.js";
export { checkInlineInputGuard, MAX_INLINE_INPUT_CHARS } from "./io/input_guard.js";
export {
  applyTextOutputValve,
  countCodepoints,
  DEFAULT_HIGH_WATER_PREVIEW_CHARS,
  OUTPUT_HIGH_WATER_CHARS,
  sliceCodepoints,
} from "./io/output_valve.js";
export {
  redactJsonValue,
  redactSecrets,
  redactSecretsForXml,
  redactUrlCredentials,
} from "./io/redact.js";
export {
  parseCsvTokens,
  projectFields,
  projectPayload,
  renderProjectedMarkdown,
} from "./projection.js";
export { err, mapResult, ok, type Result, unwrapOr } from "./result.js";
export {
  decodeBase64Url,
  decodeUtf8,
  encodeBase64Url,
  encodeUtf8,
  MAX_SHARE_XML_BYTES,
  shareCodeToXml,
  xmlToShareCode,
} from "./share_codec.js";
export {
  boundLongTokens,
  echoArg,
  echoPath,
  echoText,
  echoUrl,
  escapeRegExp,
  hasForbiddenSubmissionControlChars,
  isAscii,
  isLoopbackHost,
  normalizeLookupKey,
  normalizeZhPunct,
  POB_COLOR_CODE_RE,
  parseAllocatesLine,
  parseColonHeaderValue,
  roundDecimals,
  stripNumbersToPattern,
  stripPobColorCodes,
  stripRichLinks,
  stripUtf8Bom,
  toAsciiLower,
  trimOuterChars,
  trimTrailingChars,
} from "./text.js";
export type {
  BridgeHealth,
  BridgeRequest,
  BridgeResponse,
  BridgeTransport,
} from "./transport.js";
export { type ParsedUniqueBlock, parseUniqueItemBlock } from "./unique_block_parser.js";
export { deflateRaw } from "./zlib/deflate.js";
export { computeCrc32, inflateGzip } from "./zlib/inflate.js";
