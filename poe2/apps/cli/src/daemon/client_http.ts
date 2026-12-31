// SPDX-License-Identifier: GPL-3.0-only
import http from "node:http";
import { AppError, EXIT_CODES, isRecord, TOKEN_HEADER } from "@pob4agents/core";
import {
  DAEMON_MAX_RPC_BODY_BYTES,
  ErrorCategorySchema,
  ErrorCodeSchema,
} from "@pob4agents/schema";

export interface HttpRpcReply {
  readonly statusCode: number;
  readonly body: Record<string, unknown>;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function isConnectionRefused(err: unknown): boolean {
  return err instanceof Error && Reflect.get(err, "code") === "ECONNREFUSED";
}

export function daemonTransportError(action: string, err: unknown): AppError {
  const detail = err instanceof Error ? err.message : String(err);
  if (isConnectionRefused(err)) {
    return new AppError(
      "POE2-DAEMON-ERROR",
      "DaemonError",
      `The PoB2 daemon refused the connection for '${action}' (${detail}); it did not run it and may have exited.`,
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Check daemon_poe2.log in the runtime dir, then retry.",
      },
    );
  }
  return new AppError(
    "POE2-DAEMON-ERROR",
    "DaemonError",
    `Lost the connection to the PoB2 daemon during '${action}' (${detail}). The daemon may still be running it.`,
    {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      hint: "Run 'pob2 status' to check the daemon before retrying.",
    },
  );
}

export function httpPostRpc(
  host: string,
  port: number,
  token: string,
  payload: Readonly<Record<string, unknown>>,
  timeoutMs = 30_000,
): Promise<HttpRpcReply> {
  return new Promise<HttpRpcReply>((resolve, reject) => {
    const encoded = Buffer.from(JSON.stringify(payload), "utf8");
    // The daemon drops a larger body unread; refusing it here keeps that from
    // looking like a lost connection mid-action.
    if (encoded.length > DAEMON_MAX_RPC_BODY_BYTES) {
      reject(
        new AppError(
          "POE2-INPUT-TOO-LARGE",
          "InvalidArgs",
          `The '${String(payload.action)}' request is ${encoded.length} bytes; the PoB2 daemon accepts at most ${DAEMON_MAX_RPC_BODY_BYTES}.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
      return;
    }
    const req = http.request(
      {
        hostname: host,
        port,
        path: "/rpc",
        method: "POST",
        timeout: timeoutMs,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": String(encoded.length),
          [TOKEN_HEADER]: token,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
        });
        res.on("error", (err) => {
          reject(err);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const statusCode = res.statusCode ?? 0;
          try {
            const parsed: unknown = text.trim().length > 0 ? JSON.parse(text) : {};
            resolve({
              statusCode,
              body: isRecord(parsed) ? parsed : { ok: false, error: `HTTP ${statusCode}` },
            });
          } catch {
            resolve({
              statusCode,
              body: { ok: false, error: `Invalid JSON response (HTTP ${statusCode})` },
            });
          }
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(
        new AppError(
          "POE2-DAEMON-ERROR",
          "DaemonError",
          `Daemon RPC timed out after ${timeoutMs}ms`,
          {
            exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
            hint: "The daemon may still be running the action; check with 'pob2 status' before retrying.",
          },
        ),
      );
    });
    req.on("error", (err) => {
      reject(err);
    });
    req.write(encoded);
    req.end();
  });
}

export function unwrapRpcReply(reply: HttpRpcReply): Record<string, unknown> {
  if (reply.statusCode === 200 && reply.body.ok === true && isRecord(reply.body.result)) {
    return reply.body.result;
  }
  const msg =
    typeof reply.body.error === "string" && reply.body.error.length > 0
      ? reply.body.error
      : `PoB2 daemon RPC failed (HTTP ${reply.statusCode}).`;
  const parsedCode = ErrorCodeSchema.safeParse(reply.body.code);
  const parsedKind = ErrorCategorySchema.safeParse(reply.body.errorKind);
  const isGateErr = parsedCode.success && parsedCode.data === "RED_TEXT_GATE_REQUIRED";
  const isRequestErr =
    reply.statusCode === 400 ||
    reply.statusCode === 403 ||
    reply.statusCode === 413 ||
    (parsedCode.success && parsedCode.data === "POE2-CROSS-GAME-BLOCK");
  const code = parsedCode.success
    ? parsedCode.data
    : isRequestErr
      ? "POE2-INVALID-ARGS"
      : "POE2-DAEMON-ERROR";
  const category = parsedKind.success
    ? parsedKind.data
    : isGateErr
      ? "RedTextGateRequired"
      : isRequestErr
        ? "InvalidArgs"
        : "DaemonError";
  const hint = typeof reply.body.hint === "string" ? reply.body.hint : undefined;
  const remediation =
    typeof reply.body.remediation === "string" ? reply.body.remediation : undefined;
  const equivalentCommand =
    typeof reply.body.equivalentCommand === "string" ? reply.body.equivalentCommand : undefined;
  const ruleId = typeof reply.body.ruleId === "string" ? reply.body.ruleId : undefined;
  const details = isRecord(reply.body.details) ? reply.body.details : undefined;
  throw new AppError(code, category, msg, {
    exitCode: isGateErr
      ? EXIT_CODES.RED_TEXT_GATE_REQUIRED
      : isRequestErr
        ? EXIT_CODES.INVALID_ARGS
        : EXIT_CODES.ENGINE_UNAVAILABLE,
    ...(hint !== undefined ? { hint } : {}),
    ...(remediation !== undefined ? { remediation } : {}),
    ...(equivalentCommand !== undefined ? { equivalentCommand } : {}),
    ...(ruleId !== undefined ? { ruleId } : {}),
    ...(details !== undefined ? { details } : {}),
  });
}
