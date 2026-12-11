// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { redactSecretsForXml } from "@pob4agents/core";

describe("redactSecretsForXml XML-safe credential scrubbing", () => {
  it("preserves ordinary English prose containing 'Bearer' without mutating clean builds", () => {
    const proseXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PathOfBuilding2>",
      "  <Notes>",
      "    Standard Bearer of Ice scales cold aura radius.",
      "    Banner Bearer setup with end-game gems and Bearer of Darkness.",
      "    See https://example.com/docs/Authorization=Guide for details.",
      "  </Notes>",
      "</PathOfBuilding2>",
    ].join("\n");

    assert.equal(redactSecretsForXml(proseXml), proseXml);
  });

  it("redacts XML-escaped &quot;/&apos; cookie secrets, Authorization headers, and bare token-like Bearer values", () => {
    const rawXml = [
      "<PathOfBuilding2><Notes>",
      "POESESSID=&quot;secret123&quot;",
      "POESESSID=&apos;secret456&apos;",
      "Cookie: POESESSID=&quot;cookieSecret789&quot;; sid=&apos;sidVal000&apos;",
      "&quot;Cookie&quot;: &quot;POESESSID=nestedSecret11; other=nestedVal22&quot;",
      "Authorization: Bearer plainword",
      "&quot;Authorization&quot;: &quot;Bearer xmlQuotedAuthSecret&quot;",
      "Bearer sample-token-123456",
      "Bearer gho_mock_upstream_token",
      "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
      "Standard Bearer of Ice",
      "</Notes></PathOfBuilding2>",
    ].join("\n");

    const scrubbed = redactSecretsForXml(rawXml);
    for (const secret of [
      "secret123",
      "secret456",
      "cookieSecret789",
      "sidVal000",
      "nestedSecret11",
      "nestedVal22",
      "plainword",
      "xmlQuotedAuthSecret",
      "sample-token-123456",
      "gho_mock_upstream_token",
      "eyJhbGciOiJIUzI1NiJ9",
    ]) {
      assert.ok(!scrubbed.includes(secret), `Secret leaked after redaction: ${secret}`);
    }
    assert.ok(!scrubbed.includes("<REDACTED>"));
    assert.equal(
      scrubbed,
      [
        "<PathOfBuilding2><Notes>",
        "POESESSID=&quot;[REDACTED]&quot;",
        "POESESSID=&apos;[REDACTED]&apos;",
        "Cookie: POESESSID=&quot;[REDACTED]&quot;; sid=&apos;[REDACTED]&apos;",
        "&quot;Cookie&quot;: &quot;POESESSID=[REDACTED]; other=[REDACTED]&quot;",
        "Authorization: [REDACTED]",
        "&quot;Authorization&quot;: &quot;[REDACTED]&quot;",
        "Bearer [REDACTED]",
        "Bearer [REDACTED]",
        "Bearer [REDACTED]",
        "Standard Bearer of Ice",
        "</Notes></PathOfBuilding2>",
      ].join("\n"),
    );
  });
});
