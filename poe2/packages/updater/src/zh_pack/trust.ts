// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import { UpdateAppError } from "@pob4agents/platform";
import type { HttpFetcher, HttpFetchResponse } from "../net/http_types.js";
import { decodeResponseText } from "../net/releases.js";
import { SignatureVerificationError, type SignatureVerificationResult } from "../net/signature.js";

/**
 * PobTools-zh is a third party: it signs its release manifests with its own
 * ECDSA P-256 keys (SHA-256, raw r||s as 128 hex chars in a `.sig` sidecar),
 * never with our Ed25519 release keys. These are its primary and backup keys
 * as uncompressed X||Y hex, pinned from Hsiung-Shao/PobTools-zh
 * `pob-zh-engine/host/update_pubkeys.h`; the PobTools client accepts either.
 */
export const POBTOOLS_UPDATE_PUBLIC_KEYS: readonly string[] = [
  "65519f45a6c78c8b22b6b68d3a6a25771a7ab2757a6a793a332cdbb1124c2d587bd1c45dac4813209e2ce131f8b546c3f59a23c263aac97fd51cb17fecedbf0d",
  "a5418ed1d3f8e1f734a2c2b9464c23096085141ed1c475e64d7dee40a1ac0a218fae5991382084e06a35f71c7b0c1802e20e93bc64dd6556f5cf9691cd1ff24c",
] as const;

// Strict length: a truncated signature must not parse as a shorter valid one.
const P256_SIGNATURE_HEX_RE = /^[0-9a-fA-F]{128}$/;
const P256_PUBLIC_KEY_HEX_RE = /^[0-9a-fA-F]{128}$/;

function p256PublicKeyFromHex(hex: string): crypto.KeyObject | null {
  if (!P256_PUBLIC_KEY_HEX_RE.test(hex)) {
    return null;
  }
  const raw = Buffer.from(hex, "hex");
  try {
    return crypto.createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: raw.subarray(0, 32).toString("base64url"),
        y: raw.subarray(32).toString("base64url"),
      },
      format: "jwk",
    });
  } catch {
    return null;
  }
}

export function verifyPobToolsSignature(
  payload: Uint8Array,
  signatureHex: string,
  publicKeys: readonly string[] = POBTOOLS_UPDATE_PUBLIC_KEYS,
): boolean {
  const sig = signatureHex.trim();
  if (!P256_SIGNATURE_HEX_RE.test(sig)) {
    return false;
  }
  const sigBytes = Buffer.from(sig, "hex");
  for (const keyHex of publicKeys) {
    const key = p256PublicKeyFromHex(keyHex.trim());
    if (
      key !== null &&
      crypto.verify("sha256", payload, { key, dsaEncoding: "ieee-p1363" }, sigBytes)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Verify a fetched PobTools-zh manifest against its `.sig` sidecar. A missing
 * or invalid signature always fails, as it does in the PobTools-zh client.
 */
export async function verifyPobToolsManifest(
  url: string,
  resp: HttpFetchResponse,
  fetcher: HttpFetcher,
  options: {
    readonly label: string;
    readonly publicKeys?: readonly string[] | undefined;
    readonly timeoutMs?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<SignatureVerificationResult> {
  let sigResp: HttpFetchResponse;
  try {
    sigResp = await fetcher(`${url}.sig`, {
      timeoutMs: options.timeoutMs ?? 5_000,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
  } catch (err) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Failed to fetch the PobTools-zh signature for '${options.label}': ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (sigResp.status !== 200 && sigResp.status !== 404) {
    throw new UpdateAppError(
      "POE2-UPDATE-ERROR",
      `Failed to fetch the PobTools-zh signature for '${options.label}' (HTTP ${sigResp.status}).`,
    );
  }
  const sigText = sigResp.status === 200 ? decodeResponseText(sigResp).trim() : "";
  if (sigText.length === 0) {
    throw new SignatureVerificationError(
      `PobTools-zh signature required for '${options.label}', but none was provided.`,
      options.label,
      "missing_pobtools_signature",
    );
  }
  if (!verifyPobToolsSignature(resp.body, sigText, options.publicKeys)) {
    throw new SignatureVerificationError(
      `PobTools-zh ECDSA P-256 signature verification failed for '${options.label}' (invalid or tampered payload/signature).`,
      options.label,
      "invalid_pobtools_signature",
    );
  }
  return { verified: true, mode: "verified", source: "sidecar_sig" };
}
