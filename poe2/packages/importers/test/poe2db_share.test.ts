// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { describe, it } from "node:test";
import { AppError, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { USER_AGENT } from "@pob4agents/platform";
import { POE2DB_SHARE_ENDPOINT, shareBuildToPoe2Db } from "../src/build_export/poe2db_share.js";
import { createNodeHttpTransport, type HttpTransport } from "../src/http/net_http.js";

const VALID_POE2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" />
  <Notes>Standard Bearer of Ice and Banner Bearer build notes https://poe2db.tw/cn/</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>`;

const SECRET_POE2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" />
  <Notes>
Cookie: POESESSID=deadbeef998877; sid=hiddenval
POESESSID=&quot;xmlEscapedSecret123&quot;
POESESSID=&apos;xmlAposSecret456&apos;
Authorization: Bearer secret-bearer-token-xyz
Bearer gho_bare_token_987654
Standard Bearer of Ice
https://alice:hunter2@proxy.example.com/private
  </Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101" /></Tree>
</PathOfBuilding2>`;

const POE1_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" className="Witch" ascendClassName="Necromancer" />
  <Tree activeSpec="1"><Spec treeVersion="3_25" nodes="1,2,3" /></Tree>
</PathOfBuilding>`;

interface CapturedRequest {
  readonly method: string;
  readonly originalUrl: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

interface LoopbackHarness {
  readonly requests: CapturedRequest[];
  readonly transport: HttpTransport;
  close(): Promise<void>;
}

async function startLoopbackHarness(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<LoopbackHarness> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      handler(req, res, body);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  assert.ok(addr !== null && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const rawTransport = createNodeHttpTransport(null, {});

  const transport: HttpTransport = async (spec) => {
    assert.equal(spec.url, POE2DB_SHARE_ENDPOINT);
    const parsed = new URL(spec.url);
    const bodyStr =
      spec.body === undefined
        ? ""
        : typeof spec.body === "string"
          ? spec.body
          : Buffer.from(spec.body).toString("utf8");
    const normHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(spec.headers ?? {})) {
      normHeaders[k.toLowerCase()] = v;
    }
    requests.push({
      method: spec.method,
      originalUrl: spec.url,
      path: parsed.pathname,
      headers: normHeaders,
      body: bodyStr,
    });
    return rawTransport({
      ...spec,
      url: `${baseUrl}${parsed.pathname}${parsed.search}`,
    });
  };

  return {
    requests,
    transport,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("shareBuildToPoe2Db official PoE2DB export", () => {
  it("uploads clean PoE2 share codes byte-for-byte and builds en / zh-CN / zh-TW URLs", async () => {
    const cleanCode = xmlToShareCode(VALID_POE2_XML);
    let callCount = 0;
    const harness = await startLoopbackHarness((req, res) => {
      callCount += 1;
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/pob/api/gen");
      assert.equal(req.headers["content-type"], "text/plain; charset=utf-8");
      assert.equal(req.headers.accept, "text/plain");
      assert.equal(req.headers["user-agent"], USER_AGENT);
      // Real poe2db.tw PHP endpoint sends Content-Type: text/html; charset=utf-8 even for plain-text URLs.
      const respContentType =
        callCount === 2 ? "text/html; charset=utf-8" : "text/plain; charset=utf-8";
      res.writeHead(callCount === 3 ? 201 : 200, { "Content-Type": respContentType });
      res.end("https://poe2db.tw/pob/AbC_123-xyz\n");
    });

    try {
      const enRes = await shareBuildToPoe2Db(`  ${cleanCode}\n`, {
        lang: "en",
        env: {},
        transport: harness.transport,
      });
      assert.deepEqual(enRes, {
        provider: "poe2db",
        id: "AbC_123-xyz",
        lang: "en",
        url: "https://poe2db.tw/pob/AbC_123-xyz",
        canonicalUrl: "https://poe2db.tw/pob/AbC_123-xyz",
        rawUrl: "https://poe2db.tw/pob/AbC_123-xyz/raw",
      });
      assert.equal(harness.requests[0]?.body, cleanCode);

      const cnRes = await shareBuildToPoe2Db(cleanCode, {
        lang: "zh-CN",
        env: {},
        transport: harness.transport,
      });
      assert.equal(cnRes.url, "https://poe2db.tw/cn/pob/AbC_123-xyz");
      assert.equal(cnRes.canonicalUrl, "https://poe2db.tw/pob/AbC_123-xyz");
      assert.equal(cnRes.rawUrl, "https://poe2db.tw/pob/AbC_123-xyz/raw");

      const twRes = await shareBuildToPoe2Db(cleanCode, {
        lang: "zh-TW",
        env: {},
        transport: harness.transport,
      });
      assert.equal(twRes.url, "https://poe2db.tw/tw/pob/AbC_123-xyz");
      assert.equal(twRes.canonicalUrl, "https://poe2db.tw/pob/AbC_123-xyz");
      assert.equal(twRes.rawUrl, "https://poe2db.tw/pob/AbC_123-xyz/raw");
      assert.equal(harness.requests.length, 3);
    } finally {
      await harness.close();
    }
  });

  it("scrubs embedded cookies, bearer tokens, and URL credentials before uploading", async () => {
    const leakyCode = xmlToShareCode(SECRET_POE2_XML);
    const harness = await startLoopbackHarness((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("https://poe2db.tw/pob/scrubbed01");
    });

    try {
      const result = await shareBuildToPoe2Db(leakyCode, {
        env: {},
        transport: harness.transport,
      });
      assert.equal(result.id, "scrubbed01");
      assert.equal(harness.requests.length, 1);

      const uploadedCode = harness.requests[0]?.body ?? "";
      assert.notEqual(uploadedCode, leakyCode);
      const uploadedXml = shareCodeToXml(uploadedCode);
      assert.ok(uploadedXml.includes("<PathOfBuilding2>"));
      assert.ok(!uploadedXml.includes("deadbeef998877"));
      assert.ok(!uploadedXml.includes("hiddenval"));
      assert.ok(!uploadedXml.includes("xmlEscapedSecret123"));
      assert.ok(!uploadedXml.includes("xmlAposSecret456"));
      assert.ok(!uploadedXml.includes("secret-bearer-token-xyz"));
      assert.ok(!uploadedXml.includes("gho_bare_token_987654"));
      assert.ok(!uploadedXml.includes("alice:hunter2"));
      assert.ok(uploadedXml.includes("POESESSID=[REDACTED]"));
      assert.ok(uploadedXml.includes("POESESSID=&quot;[REDACTED]&quot;"));
      assert.ok(uploadedXml.includes("POESESSID=&apos;[REDACTED]&apos;"));
      assert.ok(uploadedXml.includes("Bearer [REDACTED]"));
      assert.ok(uploadedXml.includes("Standard Bearer of Ice"));
      assert.ok(uploadedXml.includes("https://***@proxy.example.com/private"));
      assert.ok(!uploadedXml.includes("<REDACTED>"));
    } finally {
      await harness.close();
    }
  });

  it("strictly rejects spoofed, malformed, reserved, and HTML HTTP 200 responses", async () => {
    const cleanCode = xmlToShareCode(VALID_POE2_XML);
    const badBodies = [
      "http://poe2db.tw/pob/AbC123",
      "https://evil.example/pob/AbC123",
      "https://poe2db.tw.evil.com/pob/AbC123",
      "https://poe2db.tw/pob/AbC123?foo=1",
      "https://poe2db.tw/pob/AbC123#frag",
      "https://poe2db.tw/pob/AbC123/",
      "https://poe2db.tw/pob/AbC123/raw",
      "https://poe2db.tw/cn/pob/AbC123",
      "https://poe2db.tw/pob/raw",
      "https://poe2db.tw/pob/API",
      "https://poe2db.tw/pob/gen",
      "https://poe2db.tw/pob/..",
      "https://poe2db.tw/pob/ab",
      "https://poe2db.tw/pob/AbC123\nextra-line",
      "",
      "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>WAF</body></html>",
    ];

    let idx = 0;
    const harness = await startLoopbackHarness((_req, res) => {
      const body = badBodies[idx] ?? "";
      idx += 1;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(body);
    });

    try {
      for (const badBody of badBodies) {
        await assert.rejects(
          () => shareBuildToPoe2Db(cleanCode, { env: {}, transport: harness.transport }),
          (err: unknown) => {
            assert.ok(err instanceof AppError);
            assert.equal(err.code, "POE2-IMPORT-ERROR");
            if (badBody.includes("<!DOCTYPE html>")) {
              assert.ok(!err.message.includes("<!DOCTYPE"));
              assert.ok(!err.message.includes("<title>"));
            }
            return true;
          },
        );
      }
      assert.equal(harness.requests.length, badBodies.length);
    } finally {
      await harness.close();
    }
  });

  it("handles 302 non-follow, 400, 403/503/WAF, 429 Retry-After, and 500 without retrying POST", async () => {
    const cleanCode = xmlToShareCode(VALID_POE2_XML);
    const scenarios: ReadonlyArray<{
      readonly status: number;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body: string;
      readonly expectedCode: string;
      readonly assertErr: (err: AppError) => void;
    }> = [
      {
        status: 302,
        headers: { Location: "https://poe2db.tw/pob/redirected" },
        body: "Found",
        expectedCode: "POE2-IMPORT-ERROR",
        assertErr: (err) => {
          assert.ok(err.message.includes("302"));
          assert.ok(err.message.includes("not followed"));
        },
      },
      {
        status: 400,
        body: `Invalid build payload\nwith POESESSID=topsecret999 and ${"x".repeat(260)}`,
        expectedCode: "POE2-IMPORT-ERROR",
        assertErr: (err) => {
          assert.ok(err.message.includes("HTTP 400"));
          assert.ok(!err.message.includes("topsecret999"));
          assert.ok(!err.message.includes("\n"));
          assert.ok(err.message.length <= 220);
        },
      },
      {
        status: 403,
        headers: { "cf-mitigated": "challenge" },
        body: "<html><head><title>Attention Required!</title></head><body>Cloudflare</body></html>",
        expectedCode: "POE2-IMPORT-ERROR",
        assertErr: (err) => {
          assert.ok(err.message.includes("403"));
          assert.ok(!err.message.includes("<html>"));
          assert.ok(!err.message.includes("Attention Required"));
        },
      },
      {
        status: 429,
        headers: { "Retry-After": "45" },
        body: "Too Many Requests",
        expectedCode: "POE2-RATE-LIMITED",
        assertErr: (err) => {
          assert.equal(err.category, "RateLimited");
          assert.ok(err.message.includes("45s"));
          assert.equal(err.details?.retryAfterSeconds, 45);
        },
      },
      {
        status: 500,
        body: "Upstream internal failure",
        expectedCode: "POE2-IMPORT-ERROR",
        assertErr: (err) => {
          assert.ok(err.message.includes("HTTP 500"));
          assert.ok(err.message.includes("Upstream internal failure"));
        },
      },
      {
        status: 503,
        body: "<!doctype html><html><body>Maintenance</body></html>",
        expectedCode: "POE2-IMPORT-ERROR",
        assertErr: (err) => {
          assert.ok(err.message.includes("503"));
          assert.ok(!err.message.includes("<body>"));
        },
      },
    ];

    let idx = 0;
    const harness = await startLoopbackHarness((_req, res) => {
      const sc = scenarios[idx];
      idx += 1;
      assert.ok(sc !== undefined);
      res.writeHead(sc.status, sc.headers);
      res.end(sc.body);
    });

    try {
      for (const sc of scenarios) {
        const beforeCount = harness.requests.length;
        await assert.rejects(
          () => shareBuildToPoe2Db(cleanCode, { env: {}, transport: harness.transport }),
          (err: unknown) => {
            assert.ok(err instanceof AppError);
            assert.equal(err.code, sc.expectedCode);
            sc.assertErr(err);
            return true;
          },
        );
        assert.equal(
          harness.requests.length,
          beforeCount + 1,
          `POST must never auto-retry (${sc.status})`,
        );
      }
    } finally {
      await harness.close();
    }
  });

  it("aborts stalled loopback responses on real socket timeout without retrying POST", async () => {
    const cleanCode = xmlToShareCode(VALID_POE2_XML);
    const pendingResponses: ServerResponse[] = [];
    const harness = await startLoopbackHarness((_req, res) => {
      pendingResponses.push(res);
    });

    try {
      await assert.rejects(
        () =>
          shareBuildToPoe2Db(cleanCode, {
            env: {},
            timeoutMs: 120,
            transport: harness.transport,
          }),
        (err: unknown) => {
          assert.ok(err instanceof AppError);
          assert.equal(err.code, "POE2-IMPORT-ERROR");
          assert.ok(err.message.toLowerCase().includes("timed out"));
          return true;
        },
      );
      assert.equal(harness.requests.length, 1);
    } finally {
      for (const res of pendingResponses) {
        res.destroy();
      }
      await harness.close();
    }
  });

  it("aborts oversized (>64 KiB) loopback response bodies and respects AbortSignal cancellation", async () => {
    const cleanCode = xmlToShareCode(VALID_POE2_XML);

    // 1. Oversized response (>64 KiB) fails cleanly without retrying POST.
    const bigHarness = await startLoopbackHarness((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(Buffer.alloc(70 * 1024, "a"));
    });
    try {
      await assert.rejects(
        () => shareBuildToPoe2Db(cleanCode, { env: {}, transport: bigHarness.transport }),
        (err: unknown) => {
          assert.ok(err instanceof AppError);
          assert.equal(err.code, "POE2-IMPORT-ERROR");
          assert.ok(err.message.includes("65536"));
          return true;
        },
      );
      assert.equal(bigHarness.requests.length, 1);
    } finally {
      await bigHarness.close();
    }

    // 2. Pre-aborted AbortSignal rejects immediately with 0 transport calls.
    const preAborted = new AbortController();
    preAborted.abort("caller-cancelled");
    let preAbortCalls = 0;
    await assert.rejects(
      () =>
        shareBuildToPoe2Db(cleanCode, {
          env: {},
          signal: preAborted.signal,
          transport: async () => {
            preAbortCalls += 1;
            throw new Error("Transport must not run when pre-aborted");
          },
        }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-IMPORT-ERROR" &&
        err.message.includes("aborted"),
    );
    assert.equal(preAbortCalls, 0);

    // 3. Mid-flight AbortSignal cancels a stalled loopback request cleanly.
    const midFlightController = new AbortController();
    const pending: ServerResponse[] = [];
    const stallHarness = await startLoopbackHarness((_req, res) => {
      pending.push(res);
      midFlightController.abort("mid-flight-cancel");
    });
    try {
      await assert.rejects(
        () =>
          shareBuildToPoe2Db(cleanCode, {
            env: {},
            timeoutMs: 10_000,
            signal: midFlightController.signal,
            transport: stallHarness.transport,
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.code === "POE2-IMPORT-ERROR" &&
          err.message.includes("mid-flight-cancel") &&
          err.cause instanceof Error &&
          err.cause.name === "AbortError",
      );
      assert.equal(stallHarness.requests.length, 1);
    } finally {
      for (const res of pending) {
        res.destroy();
      }
      await stallHarness.close();
    }
  });

  it("hard-blocks offline mode and invalid local builds with zero transport calls", async () => {
    let transportCalls = 0;
    const countingTransport: HttpTransport = async () => {
      transportCalls += 1;
      throw new Error("Transport must not be called");
    };

    const cleanCode = xmlToShareCode(VALID_POE2_XML);
    const poe1Code = xmlToShareCode(POE1_XML);
    const wrongRootCode = xmlToShareCode('<OtherRoot><Build level="90" /></OtherRoot>');

    await assert.rejects(
      () =>
        shareBuildToPoe2Db("", {
          offline: true,
          env: {},
          transport: countingTransport,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-OFFLINE-BLOCKED",
    );

    await assert.rejects(
      () =>
        shareBuildToPoe2Db(cleanCode, {
          env: { POB2_OFFLINE: "1" },
          transport: countingTransport,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-OFFLINE-BLOCKED",
    );

    await assert.rejects(
      () =>
        shareBuildToPoe2Db("   ", {
          env: {},
          transport: countingTransport,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );

    await assert.rejects(
      () =>
        shareBuildToPoe2Db(`${cleanCode.slice(0, 10)}\u0000${cleanCode.slice(10)}`, {
          env: {},
          transport: countingTransport,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );

    await assert.rejects(
      () =>
        shareBuildToPoe2Db("not-a-valid-share-code!!!", {
          env: {},
          transport: countingTransport,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
    );

    await assert.rejects(
      () =>
        shareBuildToPoe2Db(poe1Code, {
          env: {},
          transport: countingTransport,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-CROSS-GAME-BLOCK",
    );

    await assert.rejects(
      () =>
        shareBuildToPoe2Db(wrongRootCode, {
          env: {},
          transport: countingTransport,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
    );

    await assert.rejects(
      () =>
        shareBuildToPoe2Db(cleanCode, {
          lang: "fr",
          env: {},
          transport: countingTransport,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );

    assert.equal(transportCalls, 0);
  });
});
