// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { AppError, EXIT_CODES, echoPath, isRecord, stripUtf8Bom } from "@pob4agents/core";
import type { CliCommandContext } from "../types.js";

export const MAX_BATCH_QUERIES_BYTES = 1024 * 1024;
export const STDIN_READ_TIMEOUT_MS = 15_000;

const UNREADABLE_QUERY_FILE_CODES: ReadonlySet<string> = new Set([
  "EISDIR",
  "EACCES",
  "EPERM",
  "EBUSY",
  "ENOTDIR",
  "ELOOP",
  "ENAMETOOLONG",
  "ERR_FS_FILE_TOO_LARGE",
  "ERR_STRING_TOO_LONG",
]);

export interface BoundedStreamReadOptions {
  readonly maxBytes?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

/**
 * Async bounded stream reader for `--queries -` stdin:
 * - Zero synchronous `EAGAIN` busy-loop; event-driven backpressure-safe collection.
 * - Enforces cumulative byte cap (`<= 1 MiB` default) and timeout before `JSON.parse`.
 * - Removes all listeners, clears timer, and pauses/unrefs stream on early abort.
 */
export async function readBoundedStreamText(
  stream: NodeJS.ReadableStream,
  options: BoundedStreamReadOptions = {},
): Promise<string> {
  const maxBytes = options.maxBytes ?? MAX_BATCH_QUERIES_BYTES;
  const timeoutMs = options.timeoutMs ?? STDIN_READ_TIMEOUT_MS;

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      stream.removeListener("close", onClose);
      stream.removeListener("error", onError);
    };

    const releaseStream = (): void => {
      if (typeof stream.pause === "function") {
        stream.pause();
      }
      const maybeUnref: unknown = Reflect.get(stream, "unref");
      if (typeof maybeUnref === "function") {
        Reflect.apply(maybeUnref, stream, []);
      }
    };

    const finish = (err: Error | null, text?: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (err !== null) {
        releaseStream();
        reject(err);
      } else {
        resolve(text ?? "");
      }
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        finish(
          new AppError(
            "POE2-INVALID-ARGS",
            "InvalidArgs",
            `Stdin input for '--queries -' exceeds maximum allowed size of ${maxBytes} bytes (1 MiB).`,
            { exitCode: EXIT_CODES.INVALID_ARGS },
          ),
        );
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      finish(null, Buffer.concat(chunks, totalBytes).toString("utf8"));
    };

    const onClose = (): void => {
      finish(null, Buffer.concat(chunks, totalBytes).toString("utf8"));
    };

    const onError = (err: unknown): void => {
      const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
      finish(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Failed to read stdin for '--queries -'${code.length > 0 ? ` (${code})` : ""}.`,
          { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
        ),
      );
    };

    timer = setTimeout(() => {
      finish(
        new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Timed out after ${timeoutMs}ms waiting for stdin on '--queries -'.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        ),
      );
    }, timeoutMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }

    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("close", onClose);
    stream.on("error", onError);
    if (typeof stream.resume === "function") {
      stream.resume();
    }
  });
}

async function readBoundedStdinText(ctx: CliCommandContext): Promise<string> {
  if (ctx.io.readStdin !== undefined) {
    const raw = ctx.io.readStdin();
    const byteLen = Buffer.byteLength(raw, "utf8");
    if (byteLen > MAX_BATCH_QUERIES_BYTES) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Stdin input for '--queries -' exceeds maximum allowed size of ${MAX_BATCH_QUERIES_BYTES} bytes (1 MiB, got ${byteLen} bytes).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return raw;
  }
  return readBoundedStreamText(process.stdin);
}

export async function readBatchQueriesPayload(
  rawSpec: string,
  ctx: CliCommandContext,
): Promise<unknown> {
  const trimmed = rawSpec.trim();
  if (trimmed === "-") {
    const stdinText = stripUtf8Bom(await readBoundedStdinText(ctx)).trim();
    if (stdinText.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Option '--queries -' received empty stdin.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    try {
      const parsed: unknown = JSON.parse(stdinText);
      return parsed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid JSON from stdin for '--queries -': ${msg}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Expected JSON array string, @file path, or '-' for '--queries'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const inlineBytes = Buffer.byteLength(trimmed, "utf8");
    if (inlineBytes > MAX_BATCH_QUERIES_BYTES) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Inline JSON for '--queries' exceeds maximum allowed size of ${MAX_BATCH_QUERIES_BYTES} bytes (1 MiB).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    try {
      const parsed: unknown = JSON.parse(stripUtf8Bom(trimmed));
      return parsed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `Invalid inline JSON: ${msg}`, {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
  }
  const relPath = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  if (relPath.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Missing file path after '@' for '--queries'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const resolved = path.resolve(ctx.cwd, relPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch (err) {
    const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (code === "ENOENT") {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `JSON input file not found: ${echoPath(resolved)}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input file cannot be accessed${code.length > 0 ? ` (${code})` : ""}: ${echoPath(resolved)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
    );
  }
  if (!stat.isFile()) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input path is not a regular file: ${echoPath(resolved)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (stat.size > MAX_BATCH_QUERIES_BYTES) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input file exceeds maximum allowed size of ${MAX_BATCH_QUERIES_BYTES} bytes (1 MiB, got ${stat.size} bytes): ${echoPath(resolved)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  let raw: string;
  try {
    raw = stripUtf8Bom(fs.readFileSync(resolved, "utf8"));
  } catch (err) {
    const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (!UNREADABLE_QUERY_FILE_CODES.has(code)) {
      throw err;
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input file cannot be read (${code}): ${echoPath(resolved)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
    );
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Failed to parse JSON file '${echoPath(resolved)}': ${msg}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
}
