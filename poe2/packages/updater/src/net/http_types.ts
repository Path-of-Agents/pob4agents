// SPDX-License-Identifier: GPL-3.0-only
export interface HttpFetchInit {
  readonly method?: "GET" | "HEAD" | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
  /**
   * Idle-read timeout (stalled-read timeout) in ms: bounds connect/headers and
   * resets whenever response body bytes arrive so slow active downloads finish.
   */
  readonly idleTimeoutMs?: number | undefined;
  /**
   * Streaming response body size cap in bytes: aborts the HTTP stream immediately
   * if `Content-Length` or received chunks exceed this limit.
   */
  readonly maxBytes?: number | undefined;
  /** Optional external cancellation signal (e.g. sibling worker failure abort). */
  readonly signal?: AbortSignal | undefined;
  readonly redirect?: "follow" | "manual" | undefined;
}

export interface HttpFetchResponse {
  readonly status: number;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export type HttpFetcher = (url: string, init?: HttpFetchInit) => Promise<HttpFetchResponse>;
