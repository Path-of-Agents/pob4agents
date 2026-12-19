// SPDX-License-Identifier: GPL-3.0-only
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES } from "@pob4agents/core";
import { UpdateAppError } from "@pob4agents/platform";

// The PoE2 release key first, then the transitional key shared with PoE1; install-poe2.sh and
// install-poe2.ps1 list the same keys in the same order (arch-lint's release-keys rule checks).
export const RELEASE_PUBLIC_KEYS: readonly string[] = [
  "l3DsmkCT6mnqf8EjFab6lZobva70LpYNbj7NVhXVKGI=",
  "fvwea+k3NZ54EzRFCoMYgvZLy3XTkKGXxo2UPmsNZIM=",
] as const;

export const SUMS_NAME = "SHA256SUMS.txt" as const;
export const SIG_NAME = "SHA256SUMS.txt.sig" as const;
export const ED25519_SIGNATURE_HEADERS = ["x-ed25519-signature", "x-signature-ed25519"] as const;

// ASN.1 SPKI DER prefix for raw 32-byte Ed25519 public key (RFC 8410).
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface SignatureVerificationOptions {
  readonly publicKeys?: readonly string[] | undefined;
  readonly requireSignature?: boolean | undefined;
  readonly label?: string | undefined;
}

export interface SignatureVerificationResult {
  readonly verified: boolean;
  readonly mode: "verified" | "not_present";
  readonly source?: "header" | "sidecar_sig" | "local_sums" | undefined;
  readonly checkedFiles?: number | undefined;
}

export class SignatureVerificationError extends UpdateAppError {
  readonly reason: string;
  readonly target: string;

  constructor(message: string, target: string, reason: string) {
    super("POE2-UPDATE-ERROR", message, {
      exitCode: EXIT_CODES.INVALID_ARGS,
      details: { signatureFailure: true, target, reason },
    });
    this.name = "SignatureVerificationError";
    this.target = target;
    this.reason = reason;
  }
}

export function isSignatureVerificationError(err: unknown): err is SignatureVerificationError {
  return err instanceof SignatureVerificationError;
}

function decodeStrictBase64(text: string, expectedLength: number): Buffer | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) || trimmed.length % 4 !== 0) {
    return null;
  }
  const raw = Buffer.from(trimmed, "base64");
  if (raw.length !== expectedLength) {
    return null;
  }
  if (raw.toString("base64") !== trimmed) {
    return null;
  }
  return raw;
}

/**
 * Verify an Ed25519 signature using `node:crypto` `verify` against a raw 32-byte public key.
 */
export function ed25519Verify(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  if (publicKey.byteLength !== 32 || signature.byteLength !== 64) {
    return false;
  }
  try {
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKey)]);
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" });
    return crypto.verify(null, Buffer.from(message), keyObj, Buffer.from(signature));
  } catch {
    return false;
  }
}

/**
 * Return true when base64 `sigText` is a valid Ed25519 signature over `sums`
 * under at least one key in `keys` (defaults to `RELEASE_PUBLIC_KEYS`).
 */
export function verifySums(
  sums: Uint8Array | string,
  sigText: string,
  keys: readonly string[] = RELEASE_PUBLIC_KEYS,
): boolean {
  const signature = decodeStrictBase64(sigText, 64);
  if (signature === null) {
    return false;
  }
  const payload = typeof sums === "string" ? Buffer.from(sums, "utf8") : Buffer.from(sums);
  for (const keyB64 of keys) {
    const publicKey = decodeStrictBase64(keyB64, 32);
    if (publicKey !== null && ed25519Verify(publicKey, payload, signature)) {
      return true;
    }
  }
  return false;
}

const SHA256SUMS_LINE_RE = /^([0-9a-fA-F]{64}) [ *](\S.*)$/;

export function parseSha256Sums(sumsText: string): Record<string, string> {
  const seen = new Map<string, string>();
  for (const rawLine of sumsText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const match = SHA256SUMS_LINE_RE.exec(rawLine);
    if (!match?.[1] || !match[2]) {
      throw new SignatureVerificationError(
        `Malformed ${SUMS_NAME} line: ${rawLine.slice(0, 120)}`,
        SUMS_NAME,
        "malformed_sha256sums",
      );
    }
    const digest = match[1].toLowerCase();
    const name = match[2].trim();
    if (name.length === 0) {
      throw new SignatureVerificationError(
        `Malformed ${SUMS_NAME} line with empty filename: ${rawLine.slice(0, 120)}`,
        SUMS_NAME,
        "malformed_sha256sums",
      );
    }
    if (seen.has(name)) {
      throw new SignatureVerificationError(
        `Duplicate ${SUMS_NAME} entry for '${name}'.`,
        SUMS_NAME,
        "duplicate_sha256sums",
      );
    }
    seen.set(name, digest);
  }
  const out: Record<string, string> = Object.create(null);
  for (const [name, digest] of seen.entries()) {
    Object.defineProperty(out, name, {
      value: digest,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function extractHeaderSignature(headers: Readonly<Record<string, string>>): string | null {
  for (const [k, v] of Object.entries(headers)) {
    const low = k.toLowerCase();
    if (
      (low === ED25519_SIGNATURE_HEADERS[0] || low === ED25519_SIGNATURE_HEADERS[1]) &&
      v.trim().length > 0
    ) {
      return v.trim();
    }
  }
  return null;
}

/**
 * Fail-closed Ed25519 verification for manifest bytes/text.
 */
export function verifyManifestSignature(
  payload: Uint8Array | string,
  sigText: string | null | undefined,
  options: SignatureVerificationOptions & {
    readonly source?: "header" | "sidecar_sig" | undefined;
  } = {},
): SignatureVerificationResult {
  const label = options.label ?? "manifest";
  const trimmed = sigText?.trim() ?? "";
  if (trimmed.length === 0) {
    if (options.requireSignature === true) {
      throw new SignatureVerificationError(
        `Ed25519 signature required for '${label}', but none was provided.`,
        label,
        "missing_ed25519_signature",
      );
    }
    return { verified: false, mode: "not_present" };
  }
  const ok = verifySums(payload, trimmed, options.publicKeys);
  if (!ok) {
    throw new SignatureVerificationError(
      `Ed25519 signature verification failed for '${label}' (invalid or tampered payload/signature).`,
      label,
      "invalid_ed25519_signature",
    );
  }
  return {
    verified: true,
    mode: "verified",
    source: options.source ?? "sidecar_sig",
  };
}

/**
 * Verify Ed25519-signed `SHA256SUMS.txt` and return parsed `{ filename: sha256 }` map.
 * Throws `SignatureVerificationError` (fail-closed) on invalid/tampered signature.
 */
export function verifySignedSha256Sums(
  sums: Uint8Array | string,
  sigText: string,
  options: SignatureVerificationOptions = {},
): Record<string, string> {
  const label = options.label ?? SUMS_NAME;
  verifyManifestSignature(sums, sigText, {
    ...options,
    label,
    requireSignature: true,
    source: "sidecar_sig",
  });
  const text = typeof sums === "string" ? sums : Buffer.from(sums).toString("utf8");
  return parseSha256Sums(text);
}

/**
 * Verify Ed25519 `SHA256SUMS.txt` + `SHA256SUMS.txt.sig` in a local `--from-dir` directory
 * when signature metadata is present (or fail-closed when `requireSignature: true` or tampered).
 */
export function verifyLocalDirSignature(
  dirPath: string,
  options: SignatureVerificationOptions = {},
): SignatureVerificationResult {
  const root = path.resolve(dirPath);
  const sumsPath = path.join(root, SUMS_NAME);
  const sigPath = path.join(root, SIG_NAME);
  const hasSums = fs.existsSync(sumsPath) && fs.statSync(sumsPath).isFile();
  const hasSig = fs.existsSync(sigPath) && fs.statSync(sigPath).isFile();

  if (hasSig && !hasSums) {
    throw new SignatureVerificationError(
      `Found '${SIG_NAME}' without '${SUMS_NAME}' in '${root}'.`,
      SUMS_NAME,
      "missing_sha256sums_for_signature",
    );
  }
  if (!hasSums || !hasSig) {
    if (options.requireSignature === true) {
      throw new SignatureVerificationError(
        `Ed25519 signature metadata (${SUMS_NAME} + ${SIG_NAME}) is required for '${root}'.`,
        SUMS_NAME,
        "missing_ed25519_signature",
      );
    }
    return { verified: false, mode: "not_present" };
  }

  const sumsBytes = fs.readFileSync(sumsPath);
  const sigText = fs.readFileSync(sigPath, "utf8");
  const expectedMap = verifySignedSha256Sums(sumsBytes, sigText, {
    publicKeys: options.publicKeys,
    label: `${path.basename(root)}/${SUMS_NAME}`,
  });

  let checkedFiles = 0;
  for (const [relName, expectedHex] of Object.entries(expectedMap)) {
    const norm = relName.replaceAll("\\", "/");
    if (norm.startsWith("/") || /^[A-Za-z]:/.test(norm) || norm.split("/").includes("..")) {
      throw new SignatureVerificationError(
        `Unsafe path '${relName}' inside signed ${SUMS_NAME}.`,
        relName,
        "unsafe_signed_path",
      );
    }
    const targetFile = path.resolve(root, norm);
    const relFromRoot = path.relative(root, targetFile);
    if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
      throw new SignatureVerificationError(
        `Path traversal '${relName}' inside signed ${SUMS_NAME}.`,
        relName,
        "unsafe_signed_path",
      );
    }
    if (!fs.existsSync(targetFile) || !fs.statSync(targetFile).isFile()) {
      throw new SignatureVerificationError(
        `Signed file '${relName}' listed in ${SUMS_NAME} is missing.`,
        relName,
        "missing_signed_file",
      );
    }
    const actualHex = crypto
      .createHash("sha256")
      .update(fs.readFileSync(targetFile))
      .digest("hex")
      .toLowerCase();
    if (actualHex !== expectedHex) {
      throw new SignatureVerificationError(
        `SHA256 mismatch for signed file '${relName}': expected ${expectedHex}, got ${actualHex}.`,
        relName,
        "signed_file_sha256_mismatch",
      );
    }
    checkedFiles += 1;
  }

  return {
    verified: true,
    mode: "verified",
    source: "local_sums",
    checkedFiles,
  };
}
