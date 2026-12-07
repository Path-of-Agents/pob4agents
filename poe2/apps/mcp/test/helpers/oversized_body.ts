// SPDX-License-Identifier: GPL-3.0-only
import http from "node:http";
import { isRecord } from "@pob4agents/core";

export interface OversizedPostResult {
  /** 0 when the request died before any response line arrived. */
  readonly status: number;
  readonly body: string;
  /** Every socket error the client saw on its write side, as `code: message`. */
  readonly writeErrors: readonly string[];
}

export interface OversizedPostOptions {
  /**
   * Declare `Content-Length` instead of using chunked framing, so the server rejects from the
   * headers instead of while reading the body.
   */
  readonly declareContentLength?: boolean | undefined;
  /**
   * Yield to the event loop between 256 KiB writes, so the server rejects the body while the
   * client is still writing it — the timing that matters for the shutdown behaviour.
   */
  readonly paceWrites?: boolean | undefined;
}

/** 10 × 256 KiB — comfortably past the server's 2 MiB `MCP_BODY_MAX_BYTES`. */
const WRITE_COUNT = 10;
const CHUNK_BYTES = 256 * 1024;

/**
 * Write-side socket errors a peer can legitimately see when the server closes a connection whose
 * body it already rejected (`Connection: close`).
 */
const EXPECTED_WRITE_TEARDOWN_CODES: ReadonlySet<string> = new Set(["ECONNRESET", "EPIPE"]);

function readErrorCode(err: unknown): string | null {
  if (!(err instanceof Error)) {
    return null;
  }
  const code: unknown = isRecord(err) ? err.code : undefined;
  return typeof code === "string" ? code : null;
}

function nextTick(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * POST a > 2 MiB body at `/mcp` and resolve with the rejection response.
 *
 * The body is queued without waiting for backpressure — an aggressive client — so the server may
 * answer 413 while our socket is still flushing. Following the response to the end is what the
 * callers assert. A write-side `ECONNRESET`/`EPIPE` that arrives *after* the response line is
 * recorded but not turned into a failure: it is the expected outcome of a peer being cut off, and
 * the tests still verify the 413 and its JSON error body. Any other error, or a reset before the
 * response, fails the call.
 */
export async function postOversizedBody(
  server: { readonly host: string; readonly port: number },
  headers: Readonly<Record<string, string>>,
  options: OversizedPostOptions = {},
): Promise<OversizedPostResult> {
  let settled = false;
  let status = 0;
  let body = "";
  let responseReceived = false;
  let failure: Error | null = null;
  const writeErrors: string[] = [];
  let finish: () => void = () => {};
  const completed = new Promise<void>((resolve) => {
    finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve();
    };
  });
  const framing =
    options.declareContentLength === true
      ? { "Content-Length": String(WRITE_COUNT * CHUNK_BYTES) }
      : { "Transfer-Encoding": "chunked" };
  const req = http.request(
    {
      hostname: server.host,
      port: server.port,
      path: "/mcp",
      method: "POST",
      headers: { ...headers, ...framing },
    },
    (res) => {
      responseReceived = true;
      status = res.statusCode ?? 0;
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.once("end", finish);
      res.once("close", finish);
    },
  );
  req.on("error", (err: Error) => {
    const code = readErrorCode(err);
    writeErrors.push(`${code ?? "unknown"}: ${err.message}`);
    if (responseReceived && code !== null && EXPECTED_WRITE_TEARDOWN_CODES.has(code)) {
      return;
    }
    failure ??= err;
    finish();
  });
  // A reset socket still ends the client request. Without a response line there is nothing to
  // assert, so settle with status 0 and let the caller's assertion report it.
  req.once("close", () => {
    if (!responseReceived) {
      finish();
    }
  });

  const chunk = Buffer.alloc(CHUNK_BYTES, 0x61);
  for (let i = 0; i < WRITE_COUNT; i += 1) {
    if (req.destroyed || settled) {
      break;
    }
    req.write(chunk);
    if (options.paceWrites === true) {
      await nextTick();
    }
  }
  if (!req.destroyed) {
    req.end();
  }
  await completed;
  if (failure !== null) {
    throw failure;
  }
  return { status, body, writeErrors };
}
