// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import {
  checkPublicHttpsUrl,
  createNetHttpClient,
  fetchPublicHttps,
  isPublicIpAddress,
} from "@pob4agents/importers";

describe("@pob4agents/importers build importers, SSRF guard, WeGame, res_override, #32 Builds/*.xml", () => {
  it("blocks private/link-local/loopback/credential SSRF URLs", async () => {
    const blockedUrls = [
      "http://pobb.in/test123",
      "https://127.0.0.1/secret",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/internal",
      "https://[::ffff:127.0.0.1]/secret",
      "https://[::127.0.0.1]/secret",
      "https://[::ffff:0:127.0.0.1]/secret",
      "https://[0000:0000:0000:0000:0000:ffff:7f00:1]/secret",
      "https://[2002:7f00:0001::]/secret",
      "https://[2001:0000:4136:e378::1]/secret",
      "https://198.18.0.1/secret",
      "https://0x7f000001/secret",
      "https://localhost/secret",
      "https://user:pass@pobb.in/secret",
    ];
    for (const url of blockedUrls) {
      await assert.rejects(
        () => checkPublicHttpsUrl(url),
        (err: unknown) => err instanceof AppError && err.code === "POE2-IMPORT-ERROR",
        `Expected SSRF rejection for ${url}`,
      );
    }

    for (const badIp of [
      "::127.0.0.1",
      "::7f00:1",
      "::ffff:0:127.0.0.1",
      "0000:0000:0000:0000:0000:ffff:7f00:1",
      "2002:7f00:0001::",
      "2001:0000:4136:e378::1",
      "198.18.0.1",
    ]) {
      assert.equal(isPublicIpAddress(badIp), false, `Expected blocked IP: ${badIp}`);
    }

    // DNS pinning eliminates DNS rebinding TOCTOU: resolveHost is called once and lookup is pinned.
    let dnsCalls = 0;
    let capturedLookupPresent = false;
    const pinnedClient = createNetHttpClient({
      transport: async (req) => {
        capturedLookupPresent = typeof req.lookup === "function";
        return { status: 200, headers: {}, body: Buffer.from("ok") };
      },
    });
    const pinnedRes = await fetchPublicHttps(pinnedClient, "https://pobb.in/demo", {
      resolveHost: async () => {
        dnsCalls += 1;
        return ["93.184.216.34"];
      },
    });
    assert.equal(pinnedRes.status, 200);
    assert.equal(dnsCalls, 1);
    assert.equal(capturedLookupPresent, true);
  });
});
