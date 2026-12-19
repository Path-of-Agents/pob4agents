// SPDX-License-Identifier: GPL-3.0-only
// Self-test of the release asset list (release-assets.mjs), run by `release-tools.mjs --self-test`.

import fs from "node:fs";
import path from "node:path";
import { checkReleaseAssets, expandReleaseAssets } from "./release-assets.mjs";

// A made-up list, so the cases below do not move when the real one changes.
const SOUND_LIST = {
  product: "demo",
  tagPrefix: "demo-v",
  platforms: { "win-x64": { archive: "zip" }, "linux-x64": { archive: "tar.gz" } },
  assets: [
    { role: "sums", name: "SUMS.txt" },
    { role: "sea", name: "{product}-{version}-{platform}.{archive}", platforms: "all" },
    {
      role: "alias",
      name: "{product}-{platform}.{archive}",
      platforms: ["win-x64"],
      copyOf: "sea",
    },
  ],
};

// What is wrong, the edit that makes SOUND_LIST so, and the refusal it must draw.
const REFUSED_LISTS = [
  ["an unknown key", (list) => Object.assign(list, { extra: 1 }), /unknown key "extra"/],
  ["no assets", (list) => Object.assign(list, { assets: [] }), /must not be empty/],
  [
    "an unknown archive",
    (list) => Object.assign(list.platforms["win-x64"], { archive: "rar" }),
    /"archive"/,
  ],
  [
    "a role listed twice",
    (list) => Object.assign(list.assets[1], { role: "sums" }),
    /"role" of its own/,
  ],
  [
    "an unknown platform",
    (list) => Object.assign(list.assets[2], { platforms: ["mac"] }),
    /"platforms" must be/,
  ],
  [
    "an unknown placeholder",
    (list) => Object.assign(list.assets[0], { name: "{tag}.txt" }),
    /"name" must be/,
  ],
  [
    "a platform placeholder in a single file",
    (list) => Object.assign(list.assets[0], { name: "{platform}.txt" }),
    /"name" must be/,
  ],
  [
    "a per-platform name without {platform}",
    (list) => Object.assign(list.assets[1], { name: "{product}-{version}.{archive}" }),
    /"name" must be/,
  ],
  [
    "a path in a name",
    (list) => Object.assign(list.assets[0], { name: "../SUMS.txt" }),
    /"name" must be/,
  ],
  [
    "a copy of an unlisted role",
    (list) => Object.assign(list.assets[2], { copyOf: "installer" }),
    /"copyOf" must name/,
  ],
  [
    "a copy for a platform its source skips",
    (list) => Object.assign(list.assets[1], { platforms: ["linux-x64"] }),
    /"copyOf" must name/,
  ],
  [
    "two assets with one name",
    (list) => Object.assign(list.assets[2], { name: "{product}-{version}-{platform}.{archive}" }),
    /two assets are named/,
  ],
];

const SAMPLE_VERSION = "0.1.0";
// The shape release-assets.mjs accepts as a version.
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;

function captures(text, pattern) {
  return Array.from(text.matchAll(pattern), (match) => match[1]);
}

// A download may take its name from a variable. A variable counts as the quoted literal it is
// set to, in either installer's syntax (PowerShell names ignore case); one set any other way
// stays as written, and the name is then reported as one this check cannot read.
function literalName(text, name, ignoreCase) {
  return name.replace(/\$\{?(\w+)\}?/g, (written, variable) => {
    const assigned = new RegExp(
      `(?:^|[\\s;])\\$?${variable}\\s*=\\s*["']([^"'$]+)["']`,
      ignoreCase ? "im" : "m",
    );
    return assigned.exec(text)?.[1] ?? written;
  });
}

function tsConstant(name) {
  return new RegExp(`^export const ${name} = "([^"]+)"`, "gm");
}

// install-poe2.sh fills a printf format with the version and the tag that platform_tag prints,
// so it can ask for the format filled with every tag that function knows.
function shellArchiveNames(text, version) {
  const format = /^platform_asset_name\(\) \{[^\n]*\n\s*printf '([^']+)'/m.exec(text)?.[1];
  const tagBody = /^platform_tag\(\) \{\n([\s\S]*?)\n\}/m.exec(text)?.[1];
  if (!format || !tagBody) {
    return [];
  }
  const names = [];
  for (const os of captures(tagBody, /\bos=(\w+)/g)) {
    for (const arch of captures(tagBody, /\barch=(\w+)/g)) {
      names.push(format.replace("%s", version).replace("%s", `${os}-${arch}`));
    }
  }
  return names;
}

// A README may name any archive. It asks for a release file only when the name starts like one
// the list publishes (the same text up to the first dash), so a misspelt release file is still
// caught and an archive that has nothing to do with a release is left alone.
//
// It may also name the archive of one real release. Such a name is a published name with that
// release's version in place of `version`, and it is read as the published name. A pattern for
// "a version inside the name" cannot do this, because it cannot tell a prerelease tag from the
// platform that follows it; the published names can. A name that says `<version>` where the
// version goes is read with `version` there.
function readmeArchiveNames(text, version, list) {
  const published = expandReleaseAssets(list, version).map((asset) => asset.name);
  const starts = new Set(published.map((name) => name.split("-")[0]));
  const ofAnotherVersion = (name, right) => {
    const [before, after] = right.split(version);
    return (
      after !== undefined &&
      name.startsWith(before) &&
      name.endsWith(after) &&
      VERSION_RE.test(name.slice(before.length, name.length - after.length))
    );
  };
  return captures(text, /`((?:[\w.-]|<version>)+\.(?:tar\.gz|zip))`/g)
    .map((name) => name.replaceAll("<version>", version))
    .filter((name) => starts.has(name.split("-")[0]))
    .map((name) => published.find((right) => ofAnotherVersion(name, right)) ?? name);
}

const WORKFLOW = ".github/workflows/release-poe2.yml";
const UPDATER = "poe2/packages/updater/src";

// Where a release file is asked for by name outside the list: the file, what is read in it, and
// the pattern (or function) that reads the names; a fourth entry holds what is special about a
// row: `versionOf` reads the version its names are for, and `optional` lets it name no release
// file at all (a README does not have to). The names stay literals there, because an installer
// must not trust an unsigned list at install time and the updater cannot import from apps/.
// This table ties them to the list.
//
// The two download rows read everything an installer fetches from the release, so a name moved
// into a variable is still read. They skip $1 and $AssetName, which carry the archive name that
// the row above each already reads; nameProblem sends its reader to these two exemptions.
const CONSUMERS = [
  ["install-poe2.sh", "platform_asset_name and platform_tag", shellArchiveNames],
  ["install-poe2.sh", "the downloads from $base", /"\$base\/(?!\$1")([^"]+)"/g],
  [
    "install-poe2.ps1",
    "Get-WindowsAssetName",
    /^function Get-WindowsAssetName\(.*\{ return "([^"]+)" \}/gm,
  ],
  [
    "install-poe2.ps1",
    "the downloads from $ReleaseBase",
    /"\$ReleaseBase\/(?!\$AssetName")([^"]+)"/g,
  ],
  [
    "bucket/pob2.json",
    "the archive URLs",
    /"url": "[^"]*\/releases\/download\/[^"/]+\/([^"/]+)"/g,
    { versionOf: /"version": "([^"]+)"/ },
  ],
  ["bucket/pob2.json", "the hash URL", /"url": "\$baseurl\/([^"/]+)"/g],
  [`${UPDATER}/constants.ts`, "POB2_ENGINE_BUNDLE_NAME", tsConstant("POB2_ENGINE_BUNDLE_NAME")],
  [`${UPDATER}/constants.ts`, "POB2_ZH_PACK_BUNDLE_NAME", tsConstant("POB2_ZH_PACK_BUNDLE_NAME")],
  [`${UPDATER}/net/signature.ts`, "SUMS_NAME", tsConstant("SUMS_NAME")],
  [`${UPDATER}/net/signature.ts`, "SIG_NAME", tsConstant("SIG_NAME")],
  ["poe2/README.md", "the archives it names", readmeArchiveNames, { optional: true }],
  ["poe2/README_EN.md", "the archives it names", readmeArchiveNames, { optional: true }],
  [WORKFLOW, "the Scoop job's archive", /^ +zip="([^"]+)"\r?$/gm],
  [WORKFLOW, "the Scoop job's download", /gh release download "\$TAG" --pattern (\S+)/g],
  [WORKFLOW, "the attested checksum list", /subject-checksums: release-assets\/(\S+)/g],
];

// What every row asks for. The rows are read once, as the real list sees them, and the names
// are then held against the real list and against the made-up one.
function consumerRequests(list, repoRoot) {
  return CONSUMERS.map(([file, what, read, { versionOf, optional = false } = {}]) => {
    const text = fs.readFileSync(path.join(repoRoot, ...file.split("/")), "utf8");
    const version = versionOf?.exec(text)?.[1] ?? SAMPLE_VERSION;
    const raw = typeof read === "function" ? read(text, version, list) : captures(text, read);
    // $Ver, $VERSION and $version are how the PowerShell, workflow and Scoop texts say it.
    const names = raw.map((name) =>
      literalName(
        text,
        name.replace(/\$ver(?:sion)?\b/gi, () => version),
        file.endsWith(".ps1"),
      ),
    );
    return { file, what, version, names: [...new Set(names)], optional };
  });
}

function unpublished(list, { version, names }) {
  const published = expandReleaseAssets(list, version).map((asset) => asset.name);
  return names.filter((name) => !published.includes(name));
}

// A name that still holds a variable is not a wrong name: the check could not read it. The
// message says so and what to do, because whoever edits an installer has not seen this file.
function nameProblem(file, what, name) {
  if (!name.includes("$")) {
    return `${file} (${what}) asks for ${name}, which the list does not publish`;
  }
  return (
    `${file} (${what}) downloads ${name}, which needs a variable this check cannot read. ` +
    "Assign the variable a quoted literal, or exempt it beside $AssetName and $1 in " +
    "poe2/apps/cli/scripts/release-assets-selftest.mjs."
  );
}

export function runReleaseAssetsSelfTest(list, repoRoot) {
  const sound = checkReleaseAssets(structuredClone(SOUND_LIST));
  const names = expandReleaseAssets(sound, "1.2.3", ["linux-x64"]).map((asset) => asset.name);
  if (names.join(" ") !== "SUMS.txt demo-1.2.3-linux-x64.tar.gz") {
    throw new Error(`Self-test: the release asset list expanded to: ${names.join(" ")}`);
  }
  for (const [what, edit, refusal] of REFUSED_LISTS) {
    const broken = structuredClone(SOUND_LIST);
    edit(broken);
    let message = "";
    try {
      checkReleaseAssets(broken);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    if (!refusal.test(message)) {
      throw new Error(
        `Self-test: a release asset list with ${what} drew: ${message || "no refusal"}`,
      );
    }
  }

  const readme =
    "`demo-mac.zip` `my-notes.zip` `demo-9.0.0-rc.1-win-x64.zip` `demo-9.0.0-mac.zip` " +
    "`demo-<version>-linux-x64.tar.gz` `demo-<version>-mac.tar.gz`";
  const asked = readmeArchiveNames(readme, "1.2.3", sound).join(" ");
  if (
    asked !==
    "demo-mac.zip demo-1.2.3-win-x64.zip demo-9.0.0-mac.zip " +
      "demo-1.2.3-linux-x64.tar.gz demo-1.2.3-mac.tar.gz"
  ) {
    throw new Error(`Self-test: a README was read as asking for: ${asked}`);
  }

  // The same names as a shell script holds them, then as PowerShell does.
  const script = "$Sig = 'a.sig'\n  local sig='b.sig'\n$Call = Get-Name\n";
  const readAs = (ignoreCase) =>
    ["$Sig", "$sig.asc", "$SIG", "$Call", "plain.txt"]
      .map((name) => literalName(script, name, ignoreCase))
      .join(" ");
  const held = `${readAs(false)} | ${readAs(true)}`;
  if (held !== "a.sig b.sig.asc $SIG $Call plain.txt | a.sig a.sig.asc a.sig $Call plain.txt") {
    throw new Error(`Self-test: names kept in variables were read as: ${held}`);
  }

  const requests = consumerRequests(list, repoRoot);
  const problems = requests.flatMap((request) => {
    const { file, what, names, optional } = request;
    if (names.length === 0 && !optional) {
      return [`${file}: no asset name found in ${what}; teach this check its new form`];
    }
    return unpublished(list, request).map((name) => nameProblem(file, what, name));
  });
  if (problems.length > 0) {
    throw new Error(
      `Self-test: asset names out of step with release-assets.json:\n  ${problems.join("\n  ")}`,
    );
  }
  // The made-up list publishes nothing a consumer asks for, so every row that read a name has to
  // find one missing from it: a row that cannot would stay silent about a real mismatch too.
  for (const request of requests) {
    if (request.names.length > 0 && unpublished(sound, request).length === 0) {
      throw new Error(
        `Self-test: the asset name check of ${request.file} (${request.what}) cannot fail`,
      );
    }
  }
}
