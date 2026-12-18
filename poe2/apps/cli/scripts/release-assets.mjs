// SPDX-License-Identifier: GPL-3.0-only
// The files a PoE2 release publishes are described once, in ../release-assets.json. This module
// loads that list, checks its shape and expands it to file names; the release scripts take every
// asset name from here.
//
// An asset is one file, or one file per platform when it has "platforms" ("all" or a list of
// platform keys). Its "name" may hold {product} and {version}, and for a per-platform asset also
// {platform} and {archive}. "copyOf" names the role whose file it repeats byte for byte.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LIST_NAME = "release-assets.json";
const LIST_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", LIST_NAME);
const ARCHIVES = ["zip", "tar.gz"];
const PLACEHOLDERS = ["product", "version"];
const PLATFORM_PLACEHOLDERS = [...PLACEHOLDERS, "platform", "archive"];
const PLACEHOLDER_RE = /\{([^{}]*)\}/g;
const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;

function fail(message) {
  throw new Error(`${LIST_NAME}: ${message}`);
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireKeys(value, what, required, optional = []) {
  if (!isRecord(value)) {
    fail(`${what} must be an object`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) {
      fail(`${what} lacks "${key}"`);
    }
  }
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key)) {
      fail(`${what} has the unknown key "${key}"`);
    }
  }
}

function checkAsset(entry, platformKeys, listed) {
  requireKeys(entry, "an asset", ["role", "name"], ["platforms", "copyOf"]);
  const { role, name, copyOf = null } = entry;
  if (
    typeof role !== "string" ||
    !SAFE_NAME_RE.test(role) ||
    listed.some((asset) => asset.role === role)
  ) {
    fail(`every asset needs a "role" of its own, got ${JSON.stringify(role)}`);
  }
  const perPlatform = Object.hasOwn(entry, "platforms");
  const platforms = entry.platforms === "all" ? platformKeys : entry.platforms;
  if (
    perPlatform &&
    (!Array.isArray(platforms) ||
      platforms.length === 0 ||
      new Set(platforms).size !== platforms.length ||
      !platforms.every((key) => platformKeys.includes(key)))
  ) {
    fail(`asset "${role}": "platforms" must be "all" or a list of distinct platform keys`);
  }
  const allowed = perPlatform ? PLATFORM_PLACEHOLDERS : PLACEHOLDERS;
  const used =
    typeof name === "string" ? Array.from(name.matchAll(PLACEHOLDER_RE), (m) => m[1]) : [];
  if (
    typeof name !== "string" ||
    !SAFE_NAME_RE.test(name.replace(PLACEHOLDER_RE, "x")) ||
    used.some((key) => !allowed.includes(key)) ||
    // Without {platform} the files of two platforms would share one name.
    (perPlatform && !used.includes("platform"))
  ) {
    const must = perPlatform ? ", {platform} among them" : "";
    fail(`asset "${role}": "name" must be a file name using only {${allowed.join("}, {")}}${must}`);
  }
  if (copyOf !== null && typeof copyOf !== "string") {
    fail(`asset "${role}": "copyOf" must name a role`);
  }
  return { role, name, platforms: perPlatform ? [...platforms] : null, copyOf };
}

/** Check the parsed list; the result spells out every "platforms" (null for a single file). */
export function checkReleaseAssets(raw) {
  requireKeys(raw, "the list", ["product", "tagPrefix", "platforms", "assets"]);
  for (const key of ["product", "tagPrefix"]) {
    if (typeof raw[key] !== "string" || !SAFE_NAME_RE.test(raw[key])) {
      fail(`"${key}" must be a string that is safe in a file name`);
    }
  }
  const platforms = {};
  for (const [key, spec] of Object.entries(isRecord(raw.platforms) ? raw.platforms : {})) {
    requireKeys(spec, `platform "${key}"`, ["archive"]);
    if (!SAFE_NAME_RE.test(key) || !ARCHIVES.includes(spec.archive)) {
      fail(`platform "${key}" needs a file-name-safe key and "archive": ${ARCHIVES.join(" or ")}`);
    }
    platforms[key] = { archive: spec.archive };
  }
  const platformKeys = Object.keys(platforms);
  if (platformKeys.length === 0 || !Array.isArray(raw.assets) || raw.assets.length === 0) {
    fail('"platforms" and "assets" must not be empty');
  }
  const assets = [];
  for (const entry of raw.assets) {
    assets.push(checkAsset(entry, platformKeys, assets));
  }
  for (const copy of assets.filter((asset) => asset.copyOf !== null)) {
    const source = assets.find((asset) => asset.role === copy.copyOf);
    const covered =
      copy.platforms === null
        ? source?.platforms === null
        : copy.platforms.every((key) => source?.platforms?.includes(key));
    if (source === copy || !covered) {
      fail(`asset "${copy.role}": "copyOf" must name another asset published for its platforms`);
    }
  }
  const list = { product: raw.product, tagPrefix: raw.tagPrefix, platforms, assets };
  // Any version shows a name clash, so a bad list fails here instead of in the middle of a release.
  expandReleaseAssets(list, "0.0.0");
  return list;
}

export function loadReleaseAssets(listPath = LIST_PATH) {
  return checkReleaseAssets(JSON.parse(fs.readFileSync(listPath, "utf8")));
}

/** The version that a version string or a release tag names, without the tag prefix. */
export function checkReleaseVersion(list, rawVersion) {
  let cleaned = String(rawVersion ?? "").trim();
  if (cleaned.startsWith(list.tagPrefix)) {
    cleaned = cleaned.slice(list.tagPrefix.length);
  } else if (cleaned.startsWith("v") || cleaned.startsWith("V")) {
    throw new Error(`PoE2 tags must use '${list.tagPrefix}<version>', not bare 'v': ${rawVersion}`);
  }
  if (!VERSION_RE.test(cleaned)) {
    throw new Error(`Not a valid release version: '${rawVersion}' (expected X.Y.Z or X.Y.Z-pre)`);
  }
  return cleaned;
}

function fillName(list, asset, version, platform) {
  return asset.name.replace(PLACEHOLDER_RE, (_match, key) => {
    if (key === "product") {
      return list.product;
    }
    if (key === "platform") {
      return platform;
    }
    if (key === "archive") {
      return list.platforms[platform].archive;
    }
    if (typeof version !== "string" || version.length === 0) {
      fail(`asset "${asset.role}" is named after the version, and none was given`);
    }
    return version;
  });
}

/**
 * Every file of a release for `platforms`, as `{ role, platform, name, copyOf }` with `platform`
 * null for a file that is not per platform. `version` goes into the names as given: callers
 * check it, because the Scoop manifest expands its own `$version` variable through here.
 */
export function expandReleaseAssets(list, version, platforms = Object.keys(list.platforms)) {
  for (const key of platforms) {
    if (!Object.hasOwn(list.platforms, key)) {
      throw new Error(`Unknown release platform: ${key}`);
    }
  }
  const wanted = [...new Set(platforms)];
  const expanded = [];
  for (const asset of list.assets) {
    const targets =
      asset.platforms === null ? [null] : wanted.filter((key) => asset.platforms.includes(key));
    for (const platform of targets) {
      const name = fillName(list, asset, version, platform);
      if (expanded.some((other) => other.name === name)) {
        fail(`two assets are named ${name}`);
      }
      expanded.push({ role: asset.role, platform, name, copyOf: asset.copyOf });
    }
  }
  return expanded;
}

/** The name of an asset that is one file with the same name in every release. */
export function fixedAssetName(list, role) {
  const asset = list.assets.find((candidate) => candidate.role === role);
  if (!asset || asset.platforms !== null || asset.name.includes("{version}")) {
    fail(`no asset "${role}" with one name for every release`);
  }
  return fillName(list, asset);
}
