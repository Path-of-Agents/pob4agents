// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, isRecord, xmlToShareCode } from "@pob4agents/core";
import {
  assertNoCookiesOrSecrets,
  assertNoLocalFilePath,
  assertNotPoe1Xml,
  assertSafeBuildSource,
  BuildCacheStore,
  classifyErrorCode,
  formatToolSuccess,
  loadMcpServerConfig,
  MAX_BUILD_XML_BYTES,
  McpGuardError,
  sanitizeErrorMessage,
  truncateUtf8Text,
} from "../src/index.js";
import { assertNoCookiesOrSecretsInBuildXml, redactSecretsForXml } from "../src/security.js";

const SAMPLE_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="92" className="Witch" ascendClassName="Infernalist" />',
  '  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="1,2,3" /></Tree>',
  "</PathOfBuilding2>",
].join("\n");

describe("MCP security guardrails", () => {
  it("rejects local filesystem paths, drive letters, UNC paths, and @file shorthands", () => {
    const winDriveForward = ["C:", "secret", "build.xml"].join("/");
    const winDriveAlt = ["D:", "builds", "my_build.xml"].join("/");
    const winDriveBack = ["C:", "Windows", "win.ini"].join("\\");
    const blocked = [
      "@./build.xml",
      `@${winDriveForward}`,
      winDriveBack,
      winDriveAlt,
      "\\\\fileserver\\share\\build.xml",
      "//fileserver/share/build.xml",
      "/etc/passwd",
      "./local.xml",
      "../parent.xml",
      "file:///tmp/build.xml",
      "subdir/build.xml",
    ];
    for (const candidate of blocked) {
      assert.throws(
        () => assertNoLocalFilePath(candidate),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-PATH-REJECTED",
        `Expected POE2-PATH-REJECTED for: ${candidate}`,
      );
    }

    assert.doesNotThrow(() => assertSafeBuildSource(SAMPLE_XML));
    assert.doesNotThrow(() => assertSafeBuildSource(xmlToShareCode(SAMPLE_XML)));
    assert.doesNotThrow(() => assertSafeBuildSource("https://pobb.in/exampleBuildCode123"));
  });

  it("rejects PoE1 XML and session cookies or credential headers", () => {
    assert.throws(
      () => assertNotPoe1Xml("<PathOfBuilding><Build level='90'/></PathOfBuilding>"),
      (err: unknown) => err instanceof McpGuardError && err.code === "POE2-POE1-XML",
    );
    assert.doesNotThrow(() => assertNotPoe1Xml(SAMPLE_XML));

    for (const leaked of [
      "POESESSID=deadbeef1234567890",
      "POB2_POESESSID=abc",
      "POB2_CN_POESESSID=xyz",
      "Cookie: POESESSID=1234",
      "cf_clearance=tokenvalue",
    ]) {
      assert.throws(
        () => assertNoCookiesOrSecrets(leaked),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-COOKIE-REJECTED",
        `Expected POE2-COOKIE-REJECTED for: ${leaked}`,
      );
    }
  });

  it("sanitizes host paths/newlines in error messages and truncates UTF-8 cleanly", () => {
    const secretHomePath = ["", "home", "alice", "secret.xml"].join("/");
    const raw = new Error(`Failed reading ${secretHomePath}\r\nPOESESSID=abcdef1234567890`);
    const safe = sanitizeErrorMessage(raw);
    assert.ok(!safe.includes(["", "home", "alice"].join("/")));
    assert.ok(!safe.includes("abcdef1234567890"));
    assert.ok(!safe.includes("\n"));

    const cjk = "流放之路2测试文本".repeat(60);
    const truncated = truncateUtf8Text(cjk, 200);
    assert.ok(Buffer.byteLength(truncated, "utf8") <= 200);
    assert.ok(truncated.includes("[truncated to 200 bytes]"));
    assert.ok(!truncated.includes("\uFFFD"));

    // formatToolSuccess also redacts embedded host paths in warnings while preserving https URLs.
    const toolRes = formatToolSuccess(
      {
        ok: true,
        tradeUrl: "https://www.pathofexile.com/trade2/search/poe2/Standard?q=abc",
        warnings: [`degraded reading ${secretHomePath}`],
      },
      4096,
    );
    const textBlock = toolRes.content[0];
    assert.ok(textBlock !== undefined && textBlock.type === "text");
    assert.ok(!textBlock.text.includes(["", "home", "alice"].join("/")));
    assert.ok(textBlock.text.includes("<redacted-path>"));
    const parsedToolRes: unknown = JSON.parse(textBlock.text);
    assert.ok(isRecord(parsedToolRes));
    assert.equal(
      parsedToolRes.tradeUrl,
      "https://www.pathofexile.com/trade2/search/poe2/Standard?q=abc",
    );

    // Embedded http(s) URLs inside prose/XML text are preserved while Windows/Unix host paths are redacted.
    const mixedRes = formatToolSuccess(
      {
        notes: `Guide: https://pobb.in/abc123 and http://youtu.be/xyz plus https://example.com/home/docs vs ${secretHomePath}`,
      },
      4096,
    );
    const mixedBlock = mixedRes.content[0];
    assert.ok(mixedBlock !== undefined && mixedBlock.type === "text");
    const parsedMixed: unknown = JSON.parse(mixedBlock.text);
    assert.ok(isRecord(parsedMixed));
    assert.equal(
      parsedMixed.notes,
      "Guide: https://pobb.in/abc123 and http://youtu.be/xyz plus https://example.com/home/docs vs <redacted-path>",
    );
  });

  it("redacts secrets in XML using XML-safe [REDACTED] tokens without corrupting tags, query @, or URL paths", () => {
    const rawXml = [
      "<PathOfBuilding2><Notes>",
      "Bearer sample-token-123456",
      "Cookie: POESESSID=deadbeef1234; sid=xyz",
      "Authorization: Bearer header-secret-1",
      "Authorization=kv-secret-2",
      '"Authorization": "quoted-secret-3"',
      "https://user:pass@example.com/path",
      "https://example.com?contact=alice@example.org",
      "https://example.com/page#mention@user",
      "https://example.com/docs/Authorization=Guide",
      "https://pobb.in/ok123",
      '</Notes><Build level="94" className="Witch"/></PathOfBuilding2>',
    ].join("\n");
    const safeXml = redactSecretsForXml(rawXml);
    assert.ok(!safeXml.includes("<REDACTED>"));
    assert.ok(!safeXml.includes("sample-token-123456"));
    assert.ok(!safeXml.includes("deadbeef1234"));
    assert.ok(!safeXml.includes("header-secret-1"));
    assert.ok(!safeXml.includes("kv-secret-2"));
    assert.ok(!safeXml.includes("quoted-secret-3"));
    assert.ok(!safeXml.includes("user:pass"));
    assert.equal(
      safeXml,
      [
        "<PathOfBuilding2><Notes>",
        "Bearer [REDACTED]",
        "Cookie: POESESSID=[REDACTED]; sid=[REDACTED]",
        "Authorization: [REDACTED]",
        "Authorization=[REDACTED]",
        '"Authorization": "[REDACTED]"',
        "https://***@example.com/path",
        "https://example.com?contact=alice@example.org",
        "https://example.com/page#mention@user",
        "https://example.com/docs/Authorization=Guide",
        "https://pobb.in/ok123",
        '</Notes><Build level="94" className="Witch"/></PathOfBuilding2>',
      ].join("\n"),
    );

    // Narrow XML cookie guard allows prose mentioning POESESSID while rejecting real assignments/headers.
    assert.doesNotThrow(() =>
      assertNoCookiesOrSecretsInBuildXml(
        "<PathOfBuilding2><Notes>Never share your POESESSID</Notes></PathOfBuilding2>",
      ),
    );
    for (const leakedXml of [
      "<PathOfBuilding2><Notes>POESESSID=deadbeef1234</Notes></PathOfBuilding2>",
      '<PathOfBuilding2><Notes>"cf_clearance": "tok123"</Notes></PathOfBuilding2>',
      "<PathOfBuilding2><Notes>Cookie: sid=abc</Notes></PathOfBuilding2>",
    ]) {
      assert.throws(
        () => assertNoCookiesOrSecretsInBuildXml(leakedXml),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-COOKIE-REJECTED",
      );
    }
  });

  it("classifies AppError client/bridge codes without falling through to POE2-INTERNAL-ERROR", () => {
    assert.equal(
      classifyErrorCode(new AppError("POE2-NO-OP", "NoOp", "no op")),
      "POE2-INVALID-ARGS",
    );
    assert.equal(
      classifyErrorCode(new AppError("POE2-INVALID-SLOT", "InvalidSlot", "bad slot")),
      "POE2-INVALID-ARGS",
    );
    assert.equal(
      classifyErrorCode(
        new AppError("POE2-INVALID-CLIPBOARD", "InvalidClipboard", "bad clipboard"),
      ),
      "POE2-INVALID-ARGS",
    );
    assert.equal(
      classifyErrorCode(new AppError("POE2-BRIDGE-ERROR", "BridgeError", "bridge down")),
      "POE2-ENGINE-UNAVAILABLE",
    );
    assert.equal(
      classifyErrorCode(new AppError("POE2-COOKIE-LEAK-BLOCK", "SecurityBlock", "cookie leak")),
      "POE2-COOKIE-REJECTED",
    );
  });
});

describe("BuildCacheStore multi-tenant isolation, TTL, and dual-bound LRU", () => {
  it("isolates build_ids strictly by userId and persists across store restarts", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-cache-iso-"));
    try {
      const store = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 10,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      const code = xmlToShareCode(SAMPLE_XML);
      const rec = store.put({
        userId: "user-alpha",
        code,
        xml: SAMPLE_XML,
        buildInfo: { level: 92, className: "Witch" },
        sourceKind: "xml",
        sourceLabel: "inline",
      });

      assert.equal(store.get("user-alpha", rec.buildId).buildId, rec.buildId);
      assert.throws(
        () => store.get("user-beta", rec.buildId),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-BUILD-NOT-FOUND",
      );
      assert.throws(
        () => store.get("user-alpha", "bld_nonexistent"),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-BUILD-NOT-FOUND",
      );

      const reloaded = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 10,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
      });
      assert.equal(reloaded.get("user-alpha", rec.buildId).xml, SAMPLE_XML);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("evicts expired entries by TTL and oldest entries by count and byte limits", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-cache-lru-"));
    try {
      const padXml = (tag: string, padLen: number): string =>
        `<PathOfBuilding2><Notes>${tag}${"x".repeat(padLen)}</Notes></PathOfBuilding2>`;
      const store = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 2,
        maxTotalBytes: 2200,
        ttlMs: 10_000,
      });

      const xml1 = padXml("A", 500);
      const xml2 = padXml("B", 500);
      const xml3 = padXml("C", 500);

      const b1 = store.put({
        userId: "u1",
        code: xmlToShareCode(xml1),
        xml: xml1,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "b1",
        nowMs: 1_000,
      });
      assert.ok(b1.recordBytes > b1.xmlBytes);
      assert.equal(store.stats().totalBytes, b1.recordBytes);
      const b2 = store.put({
        userId: "u1",
        code: xmlToShareCode(xml2),
        xml: xml2,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "b2",
        nowMs: 1_100,
      });

      // Touch b1 so b2 becomes least-recently-used.
      store.get("u1", b1.buildId, 1_200);

      // Adding b3 exceeds maxEntries (2) and maxTotalBytes, evicting b2.
      const b3 = store.put({
        userId: "u1",
        code: xmlToShareCode(xml3),
        xml: xml3,
        buildInfo: {},
        sourceKind: "xml",
        sourceLabel: "b3",
        nowMs: 1_300,
      });
      assert.equal(store.stats().entries, 2);
      assert.equal(store.stats().totalBytes, b1.recordBytes + b3.recordBytes);
      assert.ok(store.stats().totalBytes <= 2200);
      assert.equal(store.get("u1", b1.buildId, 1_400).buildId, b1.buildId);
      assert.equal(store.get("u1", b3.buildId, 1_400).buildId, b3.buildId);
      assert.throws(
        () => store.get("u1", b2.buildId, 1_400),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-BUILD-NOT-FOUND",
      );

      // Re-hydrating from disk counts full serialized JSON record bytes consistently.
      const tightStore = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 10,
        maxTotalBytes: b1.recordBytes + 50,
        ttlMs: 10_000,
      });
      assert.ok(tightStore.stats().totalBytes <= b1.recordBytes + 50);

      // Admission rejects a record whose serialized JSON exceeds maxTotalBytes even when XML alone fits.
      const smallXml = padXml("M", 200);
      const largeMetaStore = new BuildCacheStore({
        dataDir: path.join(dir, "meta-cap"),
        maxEntries: 4,
        maxTotalBytes: 1024,
        ttlMs: 60_000,
      });
      assert.throws(
        () =>
          largeMetaStore.put({
            userId: "u1",
            code: xmlToShareCode(smallXml),
            xml: smallXml,
            buildInfo: { blob: "z".repeat(900) },
            sourceKind: "xml",
            sourceLabel: "big-meta",
          }),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-INVALID-ARGS",
      );

      // Past TTL (10_000ms) -> expires cleanly.
      assert.throws(
        () => store.get("u1", b1.buildId, 20_000),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-BUILD-NOT-FOUND",
      );

      // Oversized XML (> 2 MiB) is rejected upfront.
      const hugeXml = `<PathOfBuilding2><Notes>${"a".repeat(MAX_BUILD_XML_BYTES + 10)}</Notes></PathOfBuilding2>`;
      assert.throws(
        () =>
          store.put({
            userId: "u1",
            code: "dummy",
            xml: hugeXml,
            buildInfo: {},
            sourceKind: "xml",
            sourceLabel: "huge",
          }),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-INVALID-ARGS",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caps per-build lock queue depth with POE2-POOL-BUSY and recovers after in-flight work settles", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-cache-lock-"));
    try {
      const store = new BuildCacheStore({
        dataDir: dir,
        maxEntries: 10,
        maxTotalBytes: 1024 * 1024,
        ttlMs: 60_000,
        maxLockQueueDepth: 1,
      });

      const order: string[] = [];
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let firstEntered!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        firstEntered = resolve;
      });

      const firstTask = store.withBuildLock("u1", "bld_busy", async () => {
        order.push("first:start");
        firstEntered();
        await firstGate;
        order.push("first:end");
        return "first";
      });
      await firstStarted;

      // Second caller occupies the single allowed waiting slot (maxLockQueueDepth=1).
      const secondTask = store.withBuildLock("u1", "bld_busy", async () => {
        order.push("second");
        return "second";
      });

      // Third concurrent caller exceeds maxLockQueueDepth -> immediately rejected with POE2-POOL-BUSY.
      await assert.rejects(
        () => store.withBuildLock("u1", "bld_busy", async () => "third"),
        (err: unknown) => err instanceof McpGuardError && err.code === "POE2-POOL-BUSY",
      );

      // Independent build_id is unaffected by bld_busy's lock queue.
      const otherResult = await store.withBuildLock("u1", "bld_other", async () => "other");
      assert.equal(otherResult, "other");

      releaseFirst();
      const [r1, r2] = await Promise.all([firstTask, secondTask]);
      assert.equal(r1, "first");
      assert.equal(r2, "second");
      assert.deepEqual(order, ["first:start", "first:end", "second"]);

      // Queue depth resets cleanly once in-flight tasks finish.
      const recovered = await store.withBuildLock("u1", "bld_busy", async () => "recovered");
      assert.equal(recovered, "recovered");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("McpServerConfig numeric override bounds, loopback dev-unauth guard, and CORS validation", () => {
  it("validates programmatic numeric overrides, enforces loopback-only dev unauth, and validates corsOrigin", () => {
    const validZeroQueue = loadMcpServerConfig(
      { maxQueueDepth: 0, host: "127.0.0.1", allowDevUnauthenticated: true, corsOrigin: "*" },
      {},
    );
    assert.equal(validZeroQueue.maxQueueDepth, 0);
    assert.equal(validZeroQueue.corsOrigin, "*");

    const validOrigin = loadMcpServerConfig(
      { host: "::1", allowDevUnauthenticated: true, corsOrigin: "https://gemini.google.com" },
      {},
    );
    assert.equal(validOrigin.corsOrigin, "https://gemini.google.com");

    for (const badOverride of [
      { maxQueueDepth: Number.NaN },
      { maxQueueDepth: -1 },
      { maxQueueDepth: 999 },
      { requestTimeoutMs: 50 },
      { cacheMaxEntries: 0 },
      { cacheMaxTotalBytes: 100 },
      { cacheTtlMs: 100 },
      { maxResponseBytes: 100 },
      { rateLimitMcpPerMin: 0 },
      { rateLimitUserPerMin: 1.5 },
      { rateLimitDcrPerHour: 0 },
      { rateLimitOAuthPerMin: -5 },
      { maxDcrClients: 0 },
      { host: "0.0.0.0", allowDevUnauthenticated: true },
      { host: "::", allowDevUnauthenticated: true },
      { corsOrigin: "https://gemini.google.com/extra" },
      { corsOrigin: "https://gemini.google.com\r\nX-Inject: 1" },
    ]) {
      assert.throws(() => loadMcpServerConfig(badOverride, {}));
    }
  });
});
