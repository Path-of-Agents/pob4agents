// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { registerAblateHandler } from "../src/daemon/handlers/ablate.js";

type Handler = (params: Readonly<Record<string, unknown>>) => Promise<Record<string, unknown>>;

function fakeHost(): {
  handlers: Map<string, Handler>;
  host: { registerRpcHandler: (a: string, h: Handler) => void };
} {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    host: {
      registerRpcHandler: (action: string, handler: Handler) => {
        handlers.set(action, handler);
      },
    },
  };
}

describe("ablate daemon handler", () => {
  it("registers exactly one ablate action", () => {
    const { handlers, host } = fakeHost();
    registerAblateHandler(host, async () => ({}));
    assert.deepEqual([...handlers.keys()], ["ablate"]);
  });

  it("passes the red-text ack to the gated runner", async () => {
    const { handlers, host } = fakeHost();
    const seen: Array<string | undefined> = [];
    registerAblateHandler(host, async (_target, ack, run) => {
      seen.push(ack);
      // The gated runner owns the engine call, so the handler only supplies it.
      return { gated: true, ranOnWorker: typeof run === "function" };
    });
    const handler = handlers.get("ablate");
    assert.ok(handler);
    const out = await handler({ target: "main", red_text_ack: "gate-1", kind: "node" });
    assert.deepEqual(seen, ["gate-1"]);
    assert.deepEqual(out, { gated: true, ranOnWorker: true });
  });

  it("defaults kind and metric, and rejects anything else before running", async () => {
    const { handlers, host } = fakeHost();
    let ran = 0;
    registerAblateHandler(host, async () => {
      ran += 1;
      return {};
    });
    const handler = handlers.get("ablate");
    assert.ok(handler);

    await assert.rejects(
      handler({ kind: "weapon" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    await assert.rejects(
      handler({ metric: "speed" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    assert.equal(ran, 0);
    await handler({});
    assert.equal(ran, 1);
  });

  it("hands the analyzer a worker run callback", async () => {
    const { handlers, host } = fakeHost();
    let sawRunCallback = false;
    registerAblateHandler(host, async (_target, _ack, run) => {
      // The real runner owns the engine call; here we only prove it is supplied.
      sawRunCallback = typeof run === "function";
      return {};
    });
    const handler = handlers.get("ablate");
    assert.ok(handler);
    await handler({ kind: "gem", metric: "ehp", dry_run: true });
    assert.equal(sawRunCallback, true);
  });
});
