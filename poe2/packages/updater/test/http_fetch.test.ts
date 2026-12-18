// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { resolveProxy, validateProxyUrl } from "@pob4agents/platform";
import { createHttpFetcher, latestReleaseTag, resolveHttpFetcher } from "@pob4agents/updater";

/** A forward proxy that records each request and answers plain-HTTP ones itself. */
async function startRecordingProxy(): Promise<{
  readonly url: string;
  readonly seen: string[];
  close(): Promise<void>;
}> {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(
      `${req.method ?? ""} ${req.url ?? ""} auth=${req.headers["proxy-authorization"] ?? ""}`,
    );
    if (req.url === "http://upstream.invalid/moved") {
      res.writeHead(302, { location: "/final" });
      res.end();
      return;
    }
    res.end(`proxied ${req.url ?? ""}`);
  });
  server.on("connect", (req, socket) => {
    seen.push(`CONNECT ${req.url ?? ""}`);
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("proxy did not bind a TCP port");
  }
  const { port } = address;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * A proxy that answers CONNECT with `reply` and then holds the connection open,
 * so only the client can close it. A tunnel the client leaves open would keep
 * the CLI process alive until the proxy hangs up.
 */
async function startHoldingProxy(reply: string): Promise<{
  readonly url: string;
  tunnelsClosed(expected: number): Promise<void>;
  close(): Promise<void>;
}> {
  const tunnels: import("node:stream").Duplex[] = [];
  const closed: Promise<void>[] = [];
  const server = http.createServer();
  server.on("connect", (_req, socket) => {
    tunnels.push(socket);
    // A client reset instead of a clean close must fail the test, not crash the run.
    socket.on("error", () => {});
    // The server side is half-open, so the client's hang-up arrives as an end of stream.
    closed.push(
      new Promise((resolve) => {
        socket.once("end", () => resolve());
        socket.once("close", () => resolve());
      }),
    );
    // Read what the client sends so the end of stream is seen.
    socket.resume();
    socket.write(reply);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("proxy did not bind a TCP port");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    async tunnelsClosed(expected) {
      assert.equal(closed.length, expected);
      await Promise.race([
        Promise.all(closed),
        new Promise((_, reject) => setTimeout(() => reject(new Error("tunnel left open")), 2_000)),
      ]);
    },
    async close() {
      for (const socket of tunnels) {
        socket.destroy();
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe("@pob4agents/updater proxy-aware HTTP client", () => {
  let proxy: Awaited<ReturnType<typeof startRecordingProxy>>;
  before(async () => {
    proxy = await startRecordingProxy();
  });
  after(async () => {
    await proxy.close();
  });

  it("rejects socks proxies instead of silently going direct", () => {
    for (const bad of ["socks5://127.0.0.1:1080", "socks5h://proxy.local:1080", "socks://x:1"]) {
      assert.throws(
        () => validateProxyUrl(bad),
        (e: unknown) =>
          e instanceof AppError &&
          e.code === "POE2-INVALID-ARGS" &&
          /http:\/\/ and https:\/\//.test(e.message),
      );
      assert.throws(() => resolveHttpFetcher({ env: { POB2_PROXY: bad } }), AppError);
      assert.throws(() => resolveHttpFetcher({ proxy: bad, env: {} }), AppError);
    }
    assert.equal(validateProxyUrl("https://proxy.local:8443"), "https://proxy.local:8443");
    // A raw '%' in the credentials would make Node's agent throw a URIError later.
    assert.throws(
      () => validateProxyUrl("http://u:p%ZZ@proxy.local:3128"),
      (e: unknown) =>
        e instanceof AppError &&
        e.code === "POE2-INVALID-ARGS" &&
        e.message.includes("'%25'") &&
        !e.message.includes("p%ZZ"),
    );
    assert.equal(
      validateProxyUrl("http://u%40x:p%25w@proxy.local:3128"),
      "http://u%40x:p%25w@proxy.local:3128",
    );
  });

  it("skips a shell-wide socks proxy that other tools set", () => {
    const env = { ALL_PROXY: "socks5://127.0.0.1:7890", HTTP_PROXY: "socks5h://127.0.0.1:7890" };
    assert.equal(resolveProxy(undefined, env), null);
    assert.doesNotThrow(() => resolveHttpFetcher({ env }));
    assert.equal(
      resolveProxy(undefined, { ...env, https_proxy: "http://127.0.0.1:7890" }),
      "http://127.0.0.1:7890",
    );
  });

  it("sends requests through the proxy with its credentials and follows redirects", async () => {
    proxy.seen.length = 0;
    const auth = proxy.url.replace("http://", "http://u%40x:p%3Aw@");
    const fetcher = createHttpFetcher({ proxy: auth, env: {} });
    const resp = await fetcher("http://upstream.invalid/moved", { timeoutMs: 5_000 });
    assert.equal(resp.status, 200);
    assert.equal(resp.url, "http://upstream.invalid/final");
    assert.equal(Buffer.from(resp.body).toString("utf8"), "proxied http://upstream.invalid/final");
    const basic = `Basic ${Buffer.from("u@x:p:w").toString("base64")}`;
    assert.deepEqual(proxy.seen, [
      `GET http://upstream.invalid/moved auth=${basic}`,
      `GET http://upstream.invalid/final auth=${basic}`,
    ]);

    const manual = await fetcher("http://upstream.invalid/moved", {
      redirect: "manual",
      timeoutMs: 5_000,
    });
    assert.equal(manual.status, 302);
    assert.equal(manual.headers.location, "/final");
  });

  it("goes direct for loopback and NO_PROXY hosts", async () => {
    proxy.seen.length = 0;
    const fetcher = createHttpFetcher({ proxy: proxy.url, env: { NO_PROXY: "upstream.invalid" } });
    // Loopback: the proxy server itself answers as an origin, with a relative path.
    const direct = await fetcher(`${proxy.url}/origin`, { timeoutMs: 5_000 });
    assert.equal(Buffer.from(direct.body).toString("utf8"), "proxied /origin");
    // Direct, so it fails or not on local DNS; the proxy must never see it.
    await fetcher("http://upstream.invalid/x", { timeoutMs: 5_000 }).catch(() => null);
    assert.deepEqual(proxy.seen, ["GET /origin auth="]);
  });

  it("routes release lookups through POB2_PROXY (HTTPS via CONNECT)", async () => {
    proxy.seen.length = 0;
    const tag = await latestReleaseTag({ env: { POB2_PROXY: proxy.url }, timeoutMs: 5_000 });
    assert.equal(tag, null);
    assert.deepEqual(proxy.seen, ["CONNECT raw.githubusercontent.com:443"]);
  });

  it("times out and closes the tunnel when the proxy accepts CONNECT and then stalls", async () => {
    const proxy = await startHoldingProxy("HTTP/1.1 200 Connection Established\r\n\r\n");
    try {
      const fetcher = createHttpFetcher({ proxy: proxy.url, env: {} });
      await assert.rejects(fetcher("https://upstream.invalid/x", { timeoutMs: 300 }), /Timed out/);
      await proxy.tunnelsClosed(1);
    } finally {
      await proxy.close();
    }
  });

  it("closes the connection when the proxy refuses CONNECT but keeps it open", async () => {
    const proxy = await startHoldingProxy(
      "HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n",
    );
    try {
      const fetcher = createHttpFetcher({ proxy: proxy.url, env: {} });
      await assert.rejects(fetcher("https://upstream.invalid/x", { timeoutMs: 10_000 }));
      await proxy.tunnelsClosed(1);
    } finally {
      await proxy.close();
    }
  });
});
