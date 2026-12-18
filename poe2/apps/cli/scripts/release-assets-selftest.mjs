// SPDX-License-Identifier: GPL-3.0-only
// Self-test of the release asset list (release-assets.mjs), run by `release-tools.mjs --self-test`.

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

export function runReleaseAssetsSelfTest() {
  const sound = checkReleaseAssets(structuredClone(SOUND_LIST));
  const names = expandReleaseAssets(sound, "1.2.3", ["linux-x64"]).map((asset) => asset.name);
  if (names.join(" ") !== "SUMS.txt demo-1.2.3-linux-x64.tar.gz") {
    throw new Error(`Self-test: the release asset list expanded to: ${names.join(" ")}`);
  }
  for (const [what, edit, refusal] of REFUSED_LISTS) {
    const list = structuredClone(SOUND_LIST);
    edit(list);
    let message = "";
    try {
      checkReleaseAssets(list);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    if (!refusal.test(message)) {
      throw new Error(
        `Self-test: a release asset list with ${what} drew: ${message || "no refusal"}`,
      );
    }
  }
}
