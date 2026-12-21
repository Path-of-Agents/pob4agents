// SPDX-License-Identifier: GPL-3.0-only
import {
  computeCrc32,
  decodeBase64Url,
  decodeUtf8,
  deflateRaw,
  encodeBase64Url,
  encodeUtf8,
  inflateGzip,
} from "@pob4agents/core";

/**
 * Pure ES2023 RFC1952 gzip encoder with `mtime = 0` and OS = 255 (zero `node:zlib` dependency).
 */
export function deflateGzipPure(input: Uint8Array): Uint8Array {
  const deflated = deflateRaw(input);
  const crc = computeCrc32(input);
  const out = new Uint8Array(10 + deflated.length + 8);
  // RFC1952 header: ID1=0x1f, ID2=0x8b, CM=8 (deflate), FLG=0, MTIME=0, XFL=0, OS=255
  out[0] = 0x1f;
  out[1] = 0x8b;
  out[2] = 0x08;
  out[3] = 0x00;
  out[4] = 0x00;
  out[5] = 0x00;
  out[6] = 0x00;
  out[7] = 0x00;
  out[8] = 0x00;
  out[9] = 0xff;
  out.set(deflated, 10);
  const trailer = 10 + deflated.length;
  out[trailer] = crc & 0xff;
  out[trailer + 1] = (crc >>> 8) & 0xff;
  out[trailer + 2] = (crc >>> 16) & 0xff;
  out[trailer + 3] = (crc >>> 24) & 0xff;
  const isize = input.length >>> 0;
  out[trailer + 4] = isize & 0xff;
  out[trailer + 5] = (isize >>> 8) & 0xff;
  out[trailer + 6] = (isize >>> 16) & 0xff;
  out[trailer + 7] = (isize >>> 24) & 0xff;
  return out;
}

export function encodeBase64UrlNoPad(bytes: Uint8Array): string {
  return encodeBase64Url(bytes).replace(/=+$/, "");
}

export function gzipEncodeBase64UrlNoPad(text: string): string {
  return encodeBase64UrlNoPad(deflateGzipPure(encodeUtf8(text)));
}

export function gzipDecodeBase64Url(encoded: string, maxBytes = 1024 * 1024): string {
  const raw = decodeBase64Url(encoded);
  const inflated = inflateGzip(raw, maxBytes);
  return decodeUtf8(inflated);
}
