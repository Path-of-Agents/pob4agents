// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import net from "node:net";
import { describe, it } from "node:test";
import { closedLoopbackUrl, proxyEnv, startTripwire, tripwireEnv } from "../src/tripwire.js";

/** How a connection to a loopback port ends: `open`, or the error code that refused it. */
function dial(port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve("open");
    });
    socket.once("error", (err: NodeJS.ErrnoException) => resolve(err.code ?? err.message));
  });
}

function portOf(url: string): number {
  const match = /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(url);
  assert.ok(match !== null, url);
  return Number(match[1]);
}

describe("proxy environment", () => {
  it("points every proxy variable the binary reads at one URL", () => {
    const url = "http://127.0.0.1:4321";
    assert.deepEqual(proxyEnv(url), {
      POB2_PROXY: url,
      HTTPS_PROXY: url,
      HTTP_PROXY: url,
      ALL_PROXY: url,
    });
  });
});

describe("tripwire", () => {
  it("counts a connection and keeps the first line of what it was sent", async () => {
    const tripwire = await startTripwire();
    try {
      assert.deepEqual(tripwireEnv(tripwire), proxyEnv(tripwire.url));
      assert.equal(tripwire.connections(), 0);
      const answer = await new Promise<string>((resolve, reject) => {
        const socket = net.connect({ host: "127.0.0.1", port: portOf(tripwire.url) });
        let received = "";
        socket.once("connect", () => socket.write("CONNECT example.test:443 HTTP/1.1\r\n\r\n"));
        socket.on("data", (chunk: Buffer) => {
          received += chunk.toString("latin1");
        });
        socket.once("close", () => resolve(received));
        socket.once("error", reject);
      });
      assert.match(answer, /^HTTP\/1\.1 502 Bad Gateway\r\n/);
      assert.equal(tripwire.connections(), 1);
      assert.deepEqual(tripwire.requests(), ["CONNECT example.test:443 HTTP/1.1"]);
    } finally {
      await tripwire.close();
    }
  });
});

describe("closedLoopbackUrl", () => {
  it("names a loopback port that refuses a connection", async () => {
    const url = await closedLoopbackUrl();
    assert.equal(await dial(portOf(url)), "ECONNREFUSED");
  });

  it("never names the port of a listener that is up", async () => {
    const tripwire = await startTripwire();
    try {
      assert.notEqual(await closedLoopbackUrl(), tripwire.url);
      assert.equal(await dial(portOf(tripwire.url)), "open");
    } finally {
      await tripwire.close();
    }
  });
});
