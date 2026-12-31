// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildVersionStamp } from "@pob4agents/analyzer";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  BuildCacheStore,
  loadMcpServerConfig,
  type McpEngineWorker,
  McpGuardError,
  startMcpHttpServer,
} from "../src/index.js";
import { PersistedBuildFileSchema } from "../src/runtime/build_cache.js";
import {
  MCP_RESULT_PAYLOAD_SCHEMA_VERSION,
  normalizePayloadSchemaVersion,
  normalizeRuntimeCacheVersion,
  resolveRuntimeCacheVersion,
} from "../src/runtime/cache_version.js";
import { buildResultCacheKey, ReadOnlyResultCache } from "../src/runtime/result_cache.js";
import {
  BUILD_A_XML,
  callModernTool,
  createStatefulTestWorker,
  TENANT_A_ID,
  tenantAuthMiddleware,
} from "./helpers/stateful_mcp_worker.js";

function createMockEngineDir(
  rootDir: string,
  options: {
    readonly pobVersion?: string | undefined;
    readonly treeVersions?: readonly string[] | undefined;
  },
): string {
  const poe2Dir = path.join(rootDir, "PoE2");
  fs.mkdirSync(poe2Dir, { recursive: true });
  if (options.pobVersion !== undefined) {
    fs.writeFileSync(
      path.join(poe2Dir, "manifest.xml"),
      `<?xml version="1.0" encoding="UTF-8"?>\n<PoBVersion><Version number="${options.pobVersion}" /></PoBVersion>\n`,
      "utf8",
    );
  }
  for (const tv of options.treeVersions ?? []) {
    const td = path.join(poe2Dir, "TreeData", tv);
    fs.mkdirSync(td, { recursive: true });
    fs.writeFileSync(path.join(td, "tree.lua"), "return { nodes = {} }\n", "utf8");
  }
  return rootDir;
}

function writeRawBuildDiskFile(
  dataDir: string,
  fileName: string,
  payload: Readonly<Record<string, unknown>>,
): string {
  const buildsDir = path.join(dataDir, "builds");
  fs.mkdirSync(buildsDir, { recursive: true });
  const absPath = path.join(buildsDir, fileName);
  fs.writeFileSync(absPath, JSON.stringify(payload), "utf8");
  return absPath;
}

describe("RuntimeCacheVersion resolution from installed engine truth sources", () => {
  it("reads manifest.xml and highest TreeData version and falls back to version_stamp defaults", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-ver-resolve-"));
    try {
      const eng05 = createMockEngineDir(path.join(tmp, "eng-05"), {
        pobVersion: "0.14.0",
        treeVersions: ["0_5"],
      });
      assert.deepEqual(resolveRuntimeCacheVersion({ engineDir: eng05 }), {
        engineVersion: "0.14.0",
        treeVersion: "0_5",
      });

      const eng10 = createMockEngineDir(path.join(tmp, "eng-10"), {
        pobVersion: "1.0.0",
        treeVersions: ["0_5", "1_0"],
      });
      assert.deepEqual(resolveRuntimeCacheVersion({ engineDir: eng10 }), {
        engineVersion: "1.0.0",
        treeVersion: "1_0",
      });

      const engTreeOnly = createMockEngineDir(path.join(tmp, "eng-tree-only"), {
        treeVersions: ["1_0"],
      });
      assert.deepEqual(resolveRuntimeCacheVersion({ engineDir: engTreeOnly }), {
        engineVersion: "1.0.0",
        treeVersion: "1_0",
      });

      const fallbackStamp = buildVersionStamp({});
      assert.deepEqual(
        resolveRuntimeCacheVersion({ engineDir: path.join(tmp, "does-not-exist") }),
        {
          engineVersion: fallbackStamp.targetGamePatch,
          treeVersion: fallbackStamp.treeVersion,
        },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("BuildCacheStore engine/tree version disk hydration invalidation", () => {
  it("skips and cleans 0_5, legacy unversioned, partial-mismatch, and prototype-spoofed files while hydrating matching 1_0 entries", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-build-cache-ver-"));
    try {
      const nowMs = Date.now();
      const code = xmlToShareCode(BUILD_A_XML);
      const xmlBytes = Buffer.byteLength(BUILD_A_XML, "utf8");

      // 1. Persisted by a 0_5 runtime store.
      const store05 = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 16,
        maxTotalBytes: 2 * 1024 * 1024,
        ttlMs: 60_000,
        engineVersion: "0.14.0",
        treeVersion: "0_5",
      });
      const rec05 = store05.put({
        userId: TENANT_A_ID,
        buildId: "bld_old_05",
        code,
        xml: BUILD_A_XML,
        buildInfo: { level: 94, className: "Witch" },
        sourceKind: "xml",
        sourceLabel: "old-05",
        nowMs,
      });
      const old05DiskFile = path.join(
        dir,
        "builds",
        `${createHash("sha256").update(`${TENANT_A_ID}\0${rec05.buildId}`).digest("hex")}.json`,
      );
      const persisted05Raw: unknown = JSON.parse(fs.readFileSync(old05DiskFile, "utf8"));
      assert.ok(isRecord(persisted05Raw));
      assert.equal(persisted05Raw.engineVersion, "0.14.0");
      assert.equal(persisted05Raw.treeVersion, "0_5");

      // 2. Legacy disk file missing engineVersion & treeVersion.
      const legacyFile = writeRawBuildDiskFile(dir, "legacy_unversioned.json", {
        version: 1,
        userId: TENANT_A_ID,
        buildId: "bld_legacy",
        revision: 1,
        code,
        xml: BUILD_A_XML,
        buildInfo: { level: 94 },
        sourceKind: "xml",
        sourceLabel: "legacy",
        xmlBytes,
        createdAtMs: nowMs,
        lastAccessMs: nowMs,
      });

      // 3. Partial mismatches (engine matches but tree differs; tree matches but engine differs).
      const wrongTreeFile = writeRawBuildDiskFile(dir, "wrong_tree.json", {
        version: 1,
        engineVersion: "1.0.0",
        treeVersion: "0_5",
        userId: TENANT_A_ID,
        buildId: "bld_wrong_tree",
        revision: 1,
        code,
        xml: BUILD_A_XML,
        buildInfo: { level: 94 },
        sourceKind: "xml",
        sourceLabel: "wrong-tree",
        xmlBytes,
        createdAtMs: nowMs,
        lastAccessMs: nowMs,
      });
      const wrongEngineFile = writeRawBuildDiskFile(dir, "wrong_engine.json", {
        version: 1,
        engineVersion: "0.14.0",
        treeVersion: "1_0",
        userId: TENANT_A_ID,
        buildId: "bld_wrong_engine",
        revision: 1,
        code,
        xml: BUILD_A_XML,
        buildInfo: { level: 94 },
        sourceKind: "xml",
        sourceLabel: "wrong-engine",
        xmlBytes,
        createdAtMs: nowMs,
        lastAccessMs: nowMs,
      });

      // 4. Prototype-spoofed raw JSON without own engineVersion/treeVersion fields.
      const protoFile = path.join(dir, "builds", "proto_spoof.json");
      fs.writeFileSync(
        protoFile,
        `{"__proto__":{"engineVersion":"1.0.0","treeVersion":"1_0"},"version":1,"userId":${JSON.stringify(TENANT_A_ID)},"buildId":"bld_proto","revision":1,"code":${JSON.stringify(code)},"xml":${JSON.stringify(BUILD_A_XML)},"buildInfo":{},"sourceKind":"xml","sourceLabel":"proto","xmlBytes":${xmlBytes},"createdAtMs":${nowMs},"lastAccessMs":${nowMs}}`,
        "utf8",
      );

      // 5. Matching 1_0 entry persisted on disk.
      const matching10File = writeRawBuildDiskFile(
        dir,
        `${createHash("sha256").update(`${TENANT_A_ID}\0bld_match_10`).digest("hex")}.json`,
        {
          version: 1,
          engineVersion: "1.0.0",
          treeVersion: "1_0",
          userId: TENANT_A_ID,
          buildId: "bld_match_10",
          revision: 3,
          code,
          xml: BUILD_A_XML,
          buildInfo: { level: 94, className: "Witch" },
          sourceKind: "xml",
          sourceLabel: "match-10",
          xmlBytes,
          createdAtMs: nowMs,
          lastAccessMs: nowMs,
        },
      );

      // Re-open store under 1.0.0 / 1_0 -> only bld_match_10 hydrates; all stale/legacy files are purged.
      const store10 = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 16,
        maxTotalBytes: 2 * 1024 * 1024,
        ttlMs: 60_000,
        engineVersion: "1.0.0",
        treeVersion: "1_0",
      });

      assert.equal(store10.stats().entries, 1);
      const hydrated = store10.get(TENANT_A_ID, "bld_match_10");
      assert.equal(hydrated.revision, 3);
      assert.equal(hydrated.engineVersion, "1.0.0");
      assert.equal(hydrated.treeVersion, "1_0");
      assert.equal(hydrated.xml, BUILD_A_XML);

      for (const staleId of [
        "bld_old_05",
        "bld_legacy",
        "bld_wrong_tree",
        "bld_wrong_engine",
        "bld_proto",
      ]) {
        assert.throws(
          () => store10.get(TENANT_A_ID, staleId),
          (err: unknown) => err instanceof McpGuardError && err.code === "POE2-BUILD-NOT-FOUND",
          `Expected stale build '${staleId}' to be rejected on 1_0 hydration`,
        );
      }

      assert.equal(fs.existsSync(matching10File), true);
      for (const staleFile of [
        old05DiskFile,
        legacyFile,
        wrongTreeFile,
        wrongEngineFile,
        protoFile,
      ]) {
        assert.equal(fs.existsSync(staleFile), false, `Expected stale file cleaned: ${staleFile}`);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ReadOnlyResultCache engine/tree version scoping and invalidation", () => {
  it("isolates identical inputs across different engine or tree versions and hits under matching versions", async () => {
    const cache = new ReadOnlyResultCache({
      maxEntries: 16,
      ttlMs: 60_000,
      engineVersion: "0.14.0",
      treeVersion: "0_5",
    });

    const baseKey = {
      userId: TENANT_A_ID,
      buildId: "bld_shared",
      revision: 1,
      contentHash: "same-content-hash",
      toolName: "poe2_diagnose_build",
      params: { overcap: 15 },
    };

    const key05 = buildResultCacheKey({ ...baseKey, engineVersion: "0.14.0", treeVersion: "0_5" });
    const key10 = buildResultCacheKey({ ...baseKey, engineVersion: "1.0.0", treeVersion: "1_0" });
    const key10TreeOnlyDiff = buildResultCacheKey({
      ...baseKey,
      engineVersion: "0.14.0",
      treeVersion: "1_0",
    });
    const key10EngineOnlyDiff = buildResultCacheKey({
      ...baseKey,
      engineVersion: "1.0.0",
      treeVersion: "0_5",
    });
    assert.notEqual(key05, key10);
    assert.notEqual(key05, key10TreeOnlyDiff);
    assert.notEqual(key05, key10EngineOnlyDiff);
    assert.equal(
      key10,
      buildResultCacheKey({ ...baseKey, engineVersion: " 1.0.0 ", treeVersion: " 1_0 " }),
    );
    assert.equal(MCP_RESULT_PAYLOAD_SCHEMA_VERSION, "2");
    const keyPayloadV1 = buildResultCacheKey({
      ...baseKey,
      engineVersion: "1.0.0",
      treeVersion: "1_0",
      payloadVersion: "1",
    });
    assert.notEqual(key10, keyPayloadV1);
    const cacheV1 = new ReadOnlyResultCache({
      maxEntries: 8,
      ttlMs: 60_000,
      engineVersion: "1.0.0",
      treeVersion: "1_0",
      payloadVersion: "1",
    });
    const cacheV2 = new ReadOnlyResultCache({
      maxEntries: 8,
      ttlMs: 60_000,
      engineVersion: "1.0.0",
      treeVersion: "1_0",
    });
    await cacheV1.getOrCompute(baseKey, async () => ({ shape: "v1" }));
    await cacheV2.getOrCompute(baseKey, async () => ({ shape: "v2" }));
    assert.deepEqual(cacheV1.get(baseKey), { shape: "v1" });
    assert.deepEqual(cacheV2.get(baseKey), { shape: "v2" });
    assert.equal(cacheV2.get({ ...baseKey, payloadVersion: "1" }), null);

    let calls = 0;
    const res05First = await cache.getOrCompute(
      { ...baseKey, engineVersion: "0.14.0", treeVersion: "0_5" },
      async () => {
        calls += 1;
        return { versionTag: "0.14.0/0_5" };
      },
    );
    const res05Second = await cache.getOrCompute(
      { ...baseKey, engineVersion: "0.14.0", treeVersion: "0_5" },
      async () => {
        calls += 1;
        return { versionTag: "unexpected" };
      },
    );
    assert.deepEqual(res05First, { versionTag: "0.14.0/0_5" });
    assert.deepEqual(res05Second, { versionTag: "0.14.0/0_5" });
    assert.equal(calls, 1);

    // Different treeVersion & engineVersion must miss old 0_5 entry and recompute.
    const res10First = await cache.getOrCompute(
      { ...baseKey, engineVersion: "1.0.0", treeVersion: "1_0" },
      async () => {
        calls += 1;
        return { versionTag: "1.0.0/1_0" };
      },
    );
    const res10Second = await cache.getOrCompute(
      { ...baseKey, engineVersion: "1.0.0", treeVersion: "1_0" },
      async () => {
        calls += 1;
        return { versionTag: "unexpected" };
      },
    );
    assert.deepEqual(res10First, { versionTag: "1.0.0/1_0" });
    assert.deepEqual(res10Second, { versionTag: "1.0.0/1_0" });
    assert.equal(calls, 2);

    // Same treeVersion with a new engine hotfix version also misses and recomputes.
    const res101 = await cache.getOrCompute(
      { ...baseKey, engineVersion: "1.0.1", treeVersion: "1_0" },
      async () => {
        calls += 1;
        return { versionTag: "1.0.1/1_0" };
      },
    );
    assert.deepEqual(res101, { versionTag: "1.0.1/1_0" });
    assert.equal(calls, 3);

    // Switching the cache's active runtime version invalidates cached entries and blocks stale in-flight writes.
    let releaseStale!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    const staleInflight = cache.getOrCompute(
      { ...baseKey, toolName: "poe2_inspect_build", params: { view: "summary" } },
      async () => {
        await staleGate;
        return { versionTag: "stale-0.14.0" };
      },
    );
    assert.equal(cache.setCacheVersion({ engineVersion: "0.14.0", treeVersion: "0_5" }), false);
    assert.equal(cache.setCacheVersion({ engineVersion: "1.0.0", treeVersion: "1_0" }), true);
    releaseStale();
    await staleInflight;
    assert.equal(cache.stats().entries, 0);
    assert.equal(cache.get(baseKey), null);

    const postSwitch = await cache.getOrCompute(baseKey, async () => {
      calls += 1;
      return { versionTag: "default-1.0.0/1_0" };
    });
    assert.deepEqual(postSwitch, { versionTag: "default-1.0.0/1_0" });
    assert.equal(calls, 4);
    assert.deepEqual(cache.get(baseKey), { versionTag: "default-1.0.0/1_0" });
  });

  it("wires engine/tree version into startMcpHttpServer across 0_5 -> 1_0 restart and shared ReadOnlyResultCache", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-server-ver-"));
    const dataDir = path.join(tmp, "data");
    const runtimeDir = path.join(tmp, "runtime");
    const eng05 = createMockEngineDir(path.join(tmp, "eng-05"), {
      pobVersion: "0.14.0",
      treeVersions: ["0_5"],
    });
    const eng10 = createMockEngineDir(path.join(tmp, "eng-10"), {
      pobVersion: "1.0.0",
      treeVersions: ["0_5", "1_0"],
    });

    const notesRpcCount = { count: 0 };
    const sharedResultCache = new ReadOnlyResultCache({ ttlMs: 60_000 });
    const makeWorker = (id: string): McpEngineWorker => {
      const base = createStatefulTestWorker(id);
      return {
        ...base,
        analyzerWorker: {
          ...base.analyzerWorker,
          async call(method, params, timeoutMs) {
            if (method === "get_notes") {
              notesRpcCount.count += 1;
            }
            return base.analyzerWorker.call(method, params, timeoutMs);
          },
        },
      };
    };

    try {
      const server05 = await startMcpHttpServer({
        config: loadMcpServerConfig(
          { host: "127.0.0.1", port: 0, dataDir, runtimeDir, engineDir: eng05, poolSize: 1 },
          {},
        ),
        resultCache: sharedResultCache,
        authenticateRequest: tenantAuthMiddleware,
        workerFactory: makeWorker,
      });
      try {
        assert.deepEqual(server05.services.cacheVersion, {
          engineVersion: "0.14.0",
          treeVersion: "0_5",
        });
        server05.services.cache.put({
          userId: TENANT_A_ID,
          buildId: "bld_carryover",
          code: xmlToShareCode(BUILD_A_XML),
          xml: BUILD_A_XML,
          buildInfo: { level: 94, className: "Witch" },
          sourceKind: "xml",
          sourceLabel: "carryover",
        });

        const first05 = await callModernTool(server05, "token-alice", "poe2_inspect_build", {
          build_id: "bld_carryover",
          view: "notes",
        });
        assert.equal(first05.isError, false);
        assert.equal(notesRpcCount.count, 1);

        const hit05 = await callModernTool(server05, "token-alice", "poe2_inspect_build", {
          build_id: "bld_carryover",
          view: "notes",
        });
        assert.equal(hit05.isError, false);
        assert.equal(notesRpcCount.count, 1);
      } finally {
        // Close HTTP server and engine pool without clearing sharedResultCache to simulate cross-version key test.
        await server05.services.enginePool.close();
        server05.httpServer.closeIdleConnections();
        await new Promise<void>((resolve) => {
          server05.httpServer.close(() => resolve());
        });
      }

      assert.equal(sharedResultCache.stats().entries, 1);

      // Restart against upgraded 1.0.0 / 1_0 engine directory:
      // 1) BuildCacheStore must drop the old 0_5 disk file on hydration.
      // 2) Even if the same build_id/XML/revision is re-inserted under 1_0, sharedResultCache must miss 0_5 key.
      const server10 = await startMcpHttpServer({
        config: loadMcpServerConfig(
          { host: "127.0.0.1", port: 0, dataDir, runtimeDir, engineDir: eng10, poolSize: 1 },
          {},
        ),
        resultCache: sharedResultCache,
        authenticateRequest: tenantAuthMiddleware,
        workerFactory: makeWorker,
      });
      try {
        assert.deepEqual(server10.services.cacheVersion, {
          engineVersion: "1.0.0",
          treeVersion: "1_0",
        });
        assert.equal(server10.services.cache.stats().entries, 0);
        const missingOld = await callModernTool(server10, "token-alice", "poe2_inspect_build", {
          build_id: "bld_carryover",
          view: "notes",
        });
        assert.equal(missingOld.isError, true);

        server10.services.cache.put({
          userId: TENANT_A_ID,
          buildId: "bld_carryover",
          code: xmlToShareCode(BUILD_A_XML),
          xml: BUILD_A_XML,
          buildInfo: { level: 94, className: "Witch" },
          sourceKind: "xml",
          sourceLabel: "carryover",
        });

        const first10 = await callModernTool(server10, "token-alice", "poe2_inspect_build", {
          build_id: "bld_carryover",
          view: "notes",
        });
        assert.equal(first10.isError, false);
        assert.equal(notesRpcCount.count, 2);

        const hit10 = await callModernTool(server10, "token-alice", "poe2_inspect_build", {
          build_id: "bld_carryover",
          view: "notes",
        });
        assert.equal(hit10.isError, false);
        assert.equal(notesRpcCount.count, 2);
      } finally {
        await server10.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("validates PersistedBuildFileSchema with forward-compat extra fields, legacy default revision, and version trimming", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-persisted-schema-"));
    try {
      const nowMs = Date.now();
      const code = xmlToShareCode(BUILD_A_XML);
      const xmlBytes = Buffer.byteLength(BUILD_A_XML, "utf8");

      // 1. Legacy file without revision defaults to revision=1, and padded versions trim cleanly.
      const legacyNoRev = writeRawBuildDiskFile(
        dir,
        `${createHash("sha256").update(`${TENANT_A_ID}\0bld_no_rev`).digest("hex")}.json`,
        {
          version: 1,
          engineVersion: " 1.0.0 ",
          treeVersion: " 1_0 ",
          userId: TENANT_A_ID,
          buildId: "bld_no_rev",
          code,
          xml: BUILD_A_XML,
          buildInfo: { level: 94 },
          sourceKind: "xml",
          sourceLabel: "",
          xmlBytes,
          createdAtMs: nowMs,
          lastAccessMs: nowMs,
        },
      );

      // 2. Additive unknown field from a newer release is preserved and hydrated cleanly on rollback.
      const forwardCompatFile = writeRawBuildDiskFile(
        dir,
        `${createHash("sha256").update(`${TENANT_A_ID}\0bld_forward_compat`).digest("hex")}.json`,
        {
          version: 1,
          engineVersion: "1.0.0",
          treeVersion: "1_0",
          userId: TENANT_A_ID,
          buildId: "bld_forward_compat",
          revision: 2,
          code,
          xml: BUILD_A_XML,
          buildInfo: { level: 95 },
          sourceKind: "xml",
          sourceLabel: "forward",
          xmlBytes,
          createdAtMs: nowMs,
          lastAccessMs: nowMs,
          futureAdditiveMetadata: { schemaHint: "v2" },
        },
      );

      // 3. Invalid revision (0 or float) is rejected by PersistedBuildFileSchema.
      assert.equal(
        PersistedBuildFileSchema.safeParse({
          version: 1,
          engineVersion: "1.0.0",
          treeVersion: "1_0",
          userId: TENANT_A_ID,
          buildId: "bld_bad_rev",
          revision: 0,
          code,
          xml: BUILD_A_XML,
          buildInfo: {},
          sourceKind: "xml",
          sourceLabel: "bad-rev",
          xmlBytes,
          createdAtMs: nowMs,
          lastAccessMs: nowMs,
        }).success,
        false,
      );

      const store = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 8,
        maxTotalBytes: 2 * 1024 * 1024,
        ttlMs: 60_000,
        engineVersion: "1.0.0",
        treeVersion: "1_0",
      });
      assert.equal(store.stats().entries, 2);
      const loaded = store.get(TENANT_A_ID, "bld_no_rev");
      assert.equal(loaded.revision, 1);
      assert.equal(loaded.engineVersion, "1.0.0");
      assert.equal(loaded.treeVersion, "1_0");
      assert.equal(fs.existsSync(legacyNoRev), true);

      const forwardLoaded = store.get(TENANT_A_ID, "bld_forward_compat");
      assert.equal(forwardLoaded.revision, 2);
      assert.equal(forwardLoaded.xml, BUILD_A_XML);
      assert.equal(fs.existsSync(forwardCompatFile), true);

      // Result cache delegates blank/whitespace engineVersion/treeVersion/payloadVersion to cache_version helpers.
      assert.deepEqual(
        normalizeRuntimeCacheVersion(
          { engineVersion: "   ", treeVersion: undefined },
          { engineVersion: "1.0.0", treeVersion: "1_0" },
        ),
        { engineVersion: "1.0.0", treeVersion: "1_0" },
      );
      assert.equal(normalizePayloadSchemaVersion("  ", "7"), "7");
      const resultCache = new ReadOnlyResultCache({
        engineVersion: " 1.0.0 ",
        treeVersion: " 1_0 ",
        payloadVersion: " 9 ",
      });
      const baseInput = {
        userId: TENANT_A_ID,
        buildId: "bld_no_rev",
        revision: 1,
        contentHash: "hash-1",
        toolName: "poe2_diagnose_build",
        params: {},
      };
      const kDefault = buildResultCacheKey({
        ...baseInput,
        engineVersion: "1.0.0",
        treeVersion: "1_0",
        payloadVersion: "9",
      });
      assert.equal(
        kDefault,
        buildResultCacheKey({
          ...baseInput,
          engineVersion: " 1.0.0 ",
          treeVersion: " 1_0 ",
          payloadVersion: " 9 ",
        }),
      );
      assert.equal(
        resultCache.setCacheVersion({ engineVersion: "   ", treeVersion: "   " }),
        false,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
