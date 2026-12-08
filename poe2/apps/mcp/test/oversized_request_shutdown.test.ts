// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord, readOptionalString } from "@pob4agents/core";
import { type AuthMiddleware, loadMcpServerConfig, startMcpHttpServer } from "../src/index.js";
import { postOversizedBody } from "./helpers/oversized_body.js";

const MODERN_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json",
  Authorization: "Bearer token-alice",
  "MCP-Protocol-Version": "2026-07-28",
} as const;

const acceptAnyToken: AuthMiddleware = () => ({
  ok: true,
  auth: { userId: "github:oversized-body-tenant", scopes: ["mcp:tools"] },
});

/** The rejection text of either path: a JSON-RPC `error.message` or the plain `error` code. */
function readRejection(body: string): string {
  const payload: unknown = JSON.parse(body);
  assert.ok(isRecord(payload), `expected a JSON body, got ${body}`);
  const errorField: unknown = payload.error;
  const text =
    typeof errorField === "string"
      ? errorField
      : isRecord(errorField)
        ? readOptionalString(errorField, "message")
        : undefined;
  assert.ok(text !== undefined, `expected an error message in the body, got ${body}`);
  return text;
}

describe("PoE2 MCP oversized request rejection", () => {
  it("delivers the 413 to a client still writing the rejected body (chunked and declared Content-Length)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-mcp-oversized-shutdown-"));
    const config = loadMcpServerConfig({ host: "127.0.0.1", port: 0, dataDir: dir }, {});
    const server = await startMcpHttpServer({ config, authenticateRequest: acceptAnyToken });

    try {
      // Paced writes: the server answers while our socket still has 256 KiB chunks to flush. That is
      // the timing that used to end as a TCP reset instead of the 413 — a fast loopback hides it,
      // because there the response wins the race.
      const chunked = await postOversizedBody(server, MODERN_HEADERS, {
        paceWrites: true,
      });
      assert.equal(chunked.status, 413);
      assert.match(readRejection(chunked.body), /Payload Too Large/);
      assert.deepEqual(
        chunked.writeErrors,
        [],
        `the server must drain a rejected body instead of resetting our writes, saw ${chunked.writeErrors.join(", ")}`,
      );

      // A declared `Content-Length` over the limit is rejected from the headers, so the whole body
      // is still in flight when the 413 is written; it has to be drained the same way.
      const declared = await postOversizedBody(server, MODERN_HEADERS, {
        declareContentLength: true,
        paceWrites: true,
      });
      assert.equal(declared.status, 413);
      assert.equal(readRejection(declared.body), "payload_too_large");
      assert.deepEqual(
        declared.writeErrors,
        [],
        `the server must drain a declared oversized body instead of resetting our writes, saw ${declared.writeErrors.join(", ")}`,
      );
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
