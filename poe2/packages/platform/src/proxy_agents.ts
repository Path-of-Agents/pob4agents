// SPDX-License-Identifier: GPL-3.0-only
import http from "node:http";
import https from "node:https";
import type { Duplex } from "node:stream";

/**
 * The request option that hands a request's AbortSignal to the HTTPS proxy
 * agent. Node strips `signal` before the agent sees the options, but passes
 * other fields through.
 */
export const PROXY_TUNNEL_SIGNAL = "pob2ProxyTunnelSignal";

type ConnectCallback = (err: Error | null, stream: Duplex) => void;

/**
 * Node opens the CONNECT tunnel itself and hands the request a socket only once
 * the proxy has answered and the TLS handshake is done. Until then destroying
 * the request leaves the tunnel open, so a proxy that accepts CONNECT and then
 * stalls keeps the process alive. This agent closes the tunnel when the
 * request's signal aborts before that handover, and lets go of it afterwards:
 * a socket the request owns is the request's to close, and a pooled one may
 * later serve another request. It also closes a tunnel the proxy refused (407,
 * 502): Node reports the error but leaves the proxy connection open.
 */
class TunnelClosingAgent extends https.Agent {
  override createConnection(
    options: https.RequestOptions,
    callback?: ConnectCallback,
  ): Duplex | null | undefined {
    const raw = PROXY_TUNNEL_SIGNAL in options ? options[PROXY_TUNNEL_SIGNAL] : undefined;
    const signal = raw instanceof AbortSignal ? raw : null;
    let tunnel: Duplex | null | undefined = null;
    let handedOver = false;
    const onAbort = (): void => {
      tunnel?.destroy();
    };
    tunnel = super.createConnection(options, (err, stream) => {
      handedOver = true;
      signal?.removeEventListener("abort", onAbort);
      if (err) {
        tunnel?.destroy();
      }
      callback?.(err, stream);
    });
    if (signal !== null && !handedOver) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
        tunnel?.once("close", () => signal.removeEventListener("abort", onAbort));
      }
    }
    return tunnel;
  }
}

export interface ProxyAgents {
  readonly http: http.Agent;
  readonly https: https.Agent;
}

/**
 * Node agents that send every request through `proxy` (http:// or https://, validated by the
 * caller): plain HTTP as an absolute-URI request, HTTPS through a CONNECT tunnel, with the URL's
 * credentials as Proxy-Authorization. Callers decide which requests bypass it, and pass their
 * abort signal as `PROXY_TUNNEL_SIGNAL` so a stalled tunnel closes with the request.
 */
export function createProxyAgents(proxy: string): ProxyAgents {
  return {
    http: new http.Agent({ proxyEnv: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy } }),
    https: new TunnelClosingAgent({ proxyEnv: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy } }),
  };
}
