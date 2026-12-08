// SPDX-License-Identifier: GPL-3.0-only
import type { IncomingMessage } from "node:http";

/**
 * How much of an already-rejected body we still read so the peer can finish writing it, and how
 * long we wait for that. Both bounds only fire for a peer that keeps streaming after its `413`;
 * a client that stops on its own always ends the drain at its real `end` event.
 */
const REJECTED_BODY_DRAIN_MAX_BYTES = 8 * 1024 * 1024;
const REJECTED_BODY_DRAIN_MAX_MS = 5_000;

/**
 * Read whatever the peer still has in flight and drop it.
 *
 * Node tears a `Connection: close` response's socket down as soon as the response finishes, so a
 * client that is still writing a body we already rejected gets `ECONNRESET` instead of our `413`
 * (and which side wins is pure timing: a fast loopback delivers the response first, a loaded
 * machine resets first). Consuming the remaining bytes before the response ends turns that
 * teardown into an ordinary FIN exchange — every byte the peer queued is acknowledged, so the
 * kernel has nothing left to reset over.
 *
 * Resolves `true` when the request ended normally, `false` when the peer vanished or kept
 * streaming past the drain budget; the caller then lets the socket die with whatever it has.
 */
export function drainRejectedRequestBody(req: IncomingMessage): Promise<boolean> {
  if (req.readableEnded) {
    return Promise.resolve(true);
  }
  if (req.destroyed) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    let received = 0;
    let settled = false;
    const finish = (ended: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("close", onClose);
      req.off("error", onError);
      clearTimeout(budget);
      resolve(ended);
    };
    const onData = (chunk: Buffer): void => {
      received += chunk.byteLength;
      if (received > REJECTED_BODY_DRAIN_MAX_BYTES) {
        finish(false);
      }
    };
    const onEnd = (): void => finish(true);
    const onClose = (): void => finish(req.readableEnded);
    const onError = (): void => finish(false);
    const budget = setTimeout(() => finish(false), REJECTED_BODY_DRAIN_MAX_MS);
    budget.unref();
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("close", onClose);
    req.once("error", onError);
    req.resume();
  });
}

/**
 * Iterate `req` chunks without triggering Node's default `IncomingMessage` `.return() -> destroy()`
 * behavior when `toWebRequest` aborts early on `> maxRequestBodySize`. On that early exit (and any
 * other) the remaining bytes are drained through {@link drainRejectedRequestBody} before the
 * generator settles, so the `413` the transport builds right afterwards is written to a request
 * whose body is already consumed and closes with a FIN instead of a TCP RST.
 */
export async function* iterateRequestBodyGracefully(req: IncomingMessage): AsyncGenerator<Buffer> {
  const queue: Buffer[] = [];
  let done = false;
  let streamError: Error | null = null;
  let notify: (() => void) | null = null;
  const wake = (): void => {
    const fn = notify;
    notify = null;
    fn?.();
  };
  const onData = (chunk: Buffer | string): void => {
    queue.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    wake();
  };
  const onEnd = (): void => {
    done = true;
    wake();
  };
  const onError = (err: Error): void => {
    streamError = err;
    done = true;
    wake();
  };
  req.on("data", onData);
  req.once("end", onEnd);
  req.once("error", onError);
  try {
    while (true) {
      while (queue.length > 0) {
        const next = queue.shift();
        if (next !== undefined) {
          yield next;
        }
      }
      if (streamError !== null) {
        throw streamError;
      }
      if (done) {
        return;
      }
      await new Promise<void>((resolve) => {
        notify = resolve;
      });
    }
  } finally {
    req.off("data", onData);
    req.off("end", onEnd);
    req.off("error", onError);
    if (!done) {
      await drainRejectedRequestBody(req);
    }
  }
}
