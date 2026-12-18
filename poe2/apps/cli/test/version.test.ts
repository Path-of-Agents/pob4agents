// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PACKAGE_VERSION } from "@pob4agents/core";
import { CLI_VERSION } from "@pob4agents/pob2-cli";
import { PACKAGE_VERSION as UPDATER_PACKAGE_VERSION } from "@pob4agents/updater";

// dist/test/ -> apps/cli/ -> poe2/
const CLI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const POE2_ROOT = path.resolve(CLI_ROOT, "..", "..");
const VERSION_HOME = "packages/core/src/game_profile.ts";
const VERSION_LITERAL_RE = /^export const PACKAGE_VERSION = "([^"]+)";/m;

function readPoe2File(relPath: string): string {
  return fs.readFileSync(path.join(POE2_ROOT, ...relPath.split("/")), "utf8");
}

describe("product version", () => {
  // The daemon handshake replaces a daemon whose cli_version differs, so a release must change
  // CLI_VERSION. It is the product version, which is what a release tag is checked against.
  it("is what the CLI and the updater report", () => {
    assert.equal(CLI_VERSION, PACKAGE_VERSION);
    assert.equal(UPDATER_PACKAGE_VERSION, PACKAGE_VERSION);
    assert.match(PACKAGE_VERSION, /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/);
  });

  // release-poe2.yml prepare reads the literal before anything is installed or built, so a
  // reformatted declaration, or a regex edited on one side only, would fail at tag push.
  it("is a literal the release workflow parses with the same regex", () => {
    assert.equal(
      VERSION_LITERAL_RE.exec(readPoe2File(VERSION_HOME))?.[1],
      PACKAGE_VERSION,
      `${VERSION_HOME} must declare \`export const PACKAGE_VERSION = "X.Y.Z";\` on one line`,
    );
    const workflow = fs.readFileSync(
      path.join(POE2_ROOT, "..", ".github", "workflows", "release-poe2.yml"),
      "utf8",
    );
    assert.ok(
      workflow.includes(`/${VERSION_LITERAL_RE.source}/m.exec(src)`),
      "release-poe2.yml must read PACKAGE_VERSION with the regex this test checks",
    );
  });

  // The files a release used to bump. A version written back into one of them would pass every
  // other check and then go stale at the next release, or send a tag to a failed workflow run.
  it("is written nowhere else", () => {
    for (const relPath of [
      "apps/cli/src/version.ts",
      "apps/mcp/src/config.ts",
      "packages/updater/src/constants.ts",
    ]) {
      assert.doesNotMatch(
        readPoe2File(relPath),
        /"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?"/,
        `${relPath} must re-export PACKAGE_VERSION from ${VERSION_HOME}, not repeat it`,
      );
    }
    for (const relPath of ["apps/cli/package.json", "apps/mcp/package.json"]) {
      const manifest: unknown = JSON.parse(readPoe2File(relPath));
      const version: unknown =
        typeof manifest === "object" && manifest !== null
          ? Reflect.get(manifest, "version")
          : undefined;
      assert.equal(
        version,
        "0.1.0",
        `${relPath} keeps the workspace version; bump PACKAGE_VERSION in ${VERSION_HOME} instead`,
      );
    }
  });
});
