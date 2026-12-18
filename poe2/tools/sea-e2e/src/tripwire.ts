// SPDX-License-Identifier: GPL-3.0-only
import net from "node:net";

export interface Tripwire {
  /** `http://127.0.0.1:<port>`, to hand to the binary as its proxy. */
  readonly url: string;
  /** The first line of every request received so far. */
  readonly requests: () => readonly string[];
  readonly connections: () => number;
  readonly close: () => Promise<void>;
}

/**
 * A loopback listener posing as an HTTP proxy. The binary routes its HTTP through the proxy it
 * is given, so a request it makes shows up here as a connection, and nothing leaves the machine:
 * every request is answered 502.
 */
export function startTripwire(): Promise<Tripwire> {
  return new Promise((resolve, reject) => {
    let connections = 0;
    const requests: string[] = [];
    const open = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      connections += 1;
      open.add(socket);
      socket.on("close", () => open.delete(socket));
      socket.on("error", () => {});
      socket.once("data", (chunk: Buffer) => {
        requests.push(chunk.toString("latin1").split("\r\n", 1)[0] ?? "");
        socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      });
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("The tripwire listener has no port."));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        requests: () => [...requests],
        connections: () => connections,
        close: () =>
          new Promise<void>((done) => {
            // A client that connected and never spoke would keep the listener from closing.
            for (const socket of open) {
              socket.destroy();
            }
            server.close(() => done());
          }),
      });
    });
  });
}

/** Every variable the binary could take a proxy from, pointed at `url`. */
export function proxyEnv(url: string): Record<string, string> {
  return { POB2_PROXY: url, HTTPS_PROXY: url, HTTP_PROXY: url, ALL_PROXY: url };
}

export function tripwireEnv(tripwire: Tripwire): Record<string, string> {
  return proxyEnv(tripwire.url);
}

/**
 * A proxy URL on a loopback port that nothing listens on: the port is bound to learn a free one
 * and released at once. A request sent through it is refused on this machine, so a command run
 * with it as its proxy reaches no host, unlike one run with no proxy at all. Ask for it right
 * before use: the system may hand the port out again later, though only to a local process.
 */
export function closedLoopbackUrl(): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close(() => reject(new Error("The probe listener has no port.")));
        return;
      }
      const url = `http://127.0.0.1:${address.port}`;
      server.close(() => resolve(url));
    });
  });
}
