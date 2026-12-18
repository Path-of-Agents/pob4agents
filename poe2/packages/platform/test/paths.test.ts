// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { APP_DIR_NAME, PACKAGE_VERSION } from "@pob4agents/core";
import { resolveCacheDir, resolveRuntimeDir, USER_AGENT } from "@pob4agents/platform";

// Nothing here touches the disk: the resolvers only join and resolve names.
const ROOT = path.join(os.tmpdir(), "pob2-platform-paths");

describe("@pob4agents/platform cache dir", () => {
  it("prefers POB2_CACHE_DIR over every runtime dir", () => {
    const cacheDir = path.join(ROOT, "cache-override");
    const env = { POB2_CACHE_DIR: `  ${cacheDir}  `, POB2_RUNTIME_DIR: path.join(ROOT, "rt") };
    assert.equal(resolveCacheDir(undefined, env), path.resolve(cacheDir));
    assert.equal(resolveCacheDir(path.join(ROOT, "explicit"), env), path.resolve(cacheDir));
  });

  it("falls back to cache/ under the runtime dir, explicit before POB2_RUNTIME_DIR", () => {
    const envRuntime = path.join(ROOT, "env-runtime");
    const explicit = path.join(ROOT, "explicit-runtime");
    const env = { POB2_RUNTIME_DIR: envRuntime, POB2_CACHE_DIR: "   " };
    assert.equal(resolveCacheDir(undefined, env), path.join(path.resolve(envRuntime), "cache"));
    assert.equal(resolveCacheDir(explicit, env), path.join(path.resolve(explicit), "cache"));
    assert.equal(
      resolveCacheDir(null, env),
      path.join(resolveRuntimeDir(null, { env }), "cache"),
      "the cache dir follows the runtime dir resolved from the same env",
    );
  });
});

describe("@pob4agents/platform user agent", () => {
  it("names the product, its version and the project URL", () => {
    assert.equal(
      USER_AGENT,
      `pob4agents2/${PACKAGE_VERSION} (+https://github.com/Path-of-Agents/pob4agents)`,
    );
    assert.equal(USER_AGENT.startsWith(`${APP_DIR_NAME}/`), true);
  });
});
