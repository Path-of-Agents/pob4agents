// SPDX-License-Identifier: GPL-3.0-only

import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { redactSecrets, redactUrlCredentials, resolveSchemaErrorCode } from "@pob4agents/core";
import {
  ensureWritableDir,
  isPermissionError,
  UpdateAppError,
  validateProxyUrl,
} from "@pob4agents/platform";
import {
  BOOTSTRAP_NO_CUSTOM_SCRIPT_WARNING,
  BOOTSTRAP_PRECHECK_TIMEOUT_MS,
  bootstrapEngine,
  ed25519Verify,
  type HttpFetcher,
  isSignatureVerificationError,
  resolveMirror,
  runBootstrapPrecheck,
  verifySums,
} from "@pob4agents/updater";
import { fetchVerifiedGitCodeSums } from "../src/engine/gitcode_fetch.js";

// RFC 8032 section 7.1 TEST 1 (empty message)
const RFC_PUB_HEX = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const RFC_SIG_HEX =
  "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
  "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b";

describe("@pob4agents/updater #TG-TS2 Guards (Permissions, 5s Precheck, Safe Proxy Redaction)", () => {
  it("catches EACCES/EPERM/WinError 5/Errno 13 and guides POB2_RUNTIME_DIR=<workspace-writable-dir>", async () => {
    const cases: readonly Error[] = [
      Object.assign(new Error("EACCES: permission denied, mkdir"), { code: "EACCES", errno: -13 }),
      Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }),
      new Error("[WinError 5] Access is denied"),
      new Error("[Errno 13] Permission denied: '/var/lib/pob4agents2'"),
    ];

    for (const simErr of cases) {
      assert.equal(isPermissionError(simErr), true);
      assert.throws(
        () =>
          ensureWritableDir(path.join(os.tmpdir(), "denied-rt"), {
            checkWrite: true,
            fsOps: {
              mkdirSync: () => {
                throw simErr;
              },
            },
          }),
        (err: unknown) => {
          assert.ok(err instanceof UpdateAppError);
          assert.equal(err.contractCode, "POE2-RUNTIME-DIR-PERMISSION");
          assert.equal(
            err.code,
            resolveSchemaErrorCode("POE2-RUNTIME-DIR-PERMISSION", "POE2-UPDATE-ERROR"),
          );
          assert.equal(err.category, "UpdateError");
          assert.equal(err.exitCode, 1);
          assert.match(err.message, /POB2_RUNTIME_DIR=<workspace-writable-dir>/);
          assert.ok(err.hint?.includes("POB2_RUNTIME_DIR="));
          return true;
        },
      );
    }

    // End-to-end through bootstrapEngine
    await assert.rejects(
      () =>
        bootstrapEngine({
          runtimeDir: path.join(os.tmpdir(), "blocked-appdata"),
          runtimeDirFsOps: {
            mkdirSync: () => {
              throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
            },
          },
        }),
      (err: unknown) =>
        err instanceof UpdateAppError &&
        err.contractCode === "POE2-RUNTIME-DIR-PERMISSION" &&
        err.code === resolveSchemaErrorCode("POE2-RUNTIME-DIR-PERMISSION", "POE2-UPDATE-ERROR") &&
        err.exitCode === 1 &&
        err.message.includes("POB2_RUNTIME_DIR="),
    );
  });

  it("enforces <= 5s bootstrap precheck and fails fast with hints and no-custom-script warning", async () => {
    let capturedTimeoutMs = -1;
    let fetchCalls = 0;
    const timeoutFetcher: HttpFetcher = async (_url, init) => {
      fetchCalls += 1;
      capturedTimeoutMs = init?.timeoutMs ?? -1;
      throw new Error("The operation was aborted due to timeout");
    };

    await assert.rejects(
      () =>
        runBootstrapPrecheck({
          fetcher: timeoutFetcher,
          timeoutMs: 30_000, // Must be clamped to <= 5000ms
          env: {},
        }),
      (err: unknown) => {
        assert.ok(err instanceof UpdateAppError);
        assert.equal(err.contractCode, "POE2-BOOTSTRAP-PRECHECK-FAILED");
        assert.equal(
          err.code,
          resolveSchemaErrorCode("POE2-BOOTSTRAP-PRECHECK-FAILED", "POE2-UPDATE-ERROR"),
        );
        assert.equal(err.category, "UpdateError");
        assert.equal(err.exitCode, 1);
        assert.match(err.message, /POB2_PROXY/);
        assert.match(err.message, /POB2_SOURCE=gitcode/);
        assert.match(err.message, /POB2_GITHUB_MIRROR/);
        assert.match(err.message, /--from-dir/);
        assert.equal(err.message.includes(BOOTSTRAP_NO_CUSTOM_SCRIPT_WARNING), true);
        return true;
      },
    );
    assert.equal(capturedTimeoutMs, BOOTSTRAP_PRECHECK_TIMEOUT_MS);
    assert.equal(fetchCalls, 1);

    // A pasted value given as the mirror is not repeated through the URL or a DNS error (#TG-TS1).
    const host = `canary${"x".repeat(5_000)}`;
    const dnsFetcher: HttpFetcher = async () => {
      throw new Error(`getaddrinfo ENOTFOUND ${host}`);
    };
    await assert.rejects(
      () => runBootstrapPrecheck({ fetcher: dnsFetcher, mirror: `https://${host}/`, env: {} }),
      (err: unknown) => {
        assert.ok(err instanceof UpdateAppError);
        assert.doesNotMatch(`${err.message}${JSON.stringify(err.details)}`, /canary/);
        assert.match(err.message, /ENOTFOUND <5006-char argument>/);
        return true;
      },
    );

    // bootstrapEngine must fail at precheck and NEVER attempt manifest download afterwards.
    const seenUrls: string[] = [];
    const failFetcher: HttpFetcher = async (url) => {
      seenUrls.push(url);
      return { status: 503, url, headers: {}, body: new Uint8Array() };
    };
    const tmpRt = path.join(os.tmpdir(), `pob2-precheck-${Date.now()}`);
    await assert.rejects(
      () =>
        bootstrapEngine({
          runtimeDir: tmpRt,
          fetcher: failFetcher,
          env: {},
        }),
      (err: unknown) =>
        err instanceof UpdateAppError &&
        err.contractCode === "POE2-BOOTSTRAP-PRECHECK-FAILED" &&
        err.message.includes(BOOTSTRAP_NO_CUSTOM_SCRIPT_WARNING),
    );
    assert.equal(seenUrls.length, 1);
  });

  it("safely redacts proxy credentials even on malformed ports (:notaport, :99999) without crashing", async () => {
    const badNotAPort = "http://alice:TopSecret123@proxy.local:notaport/v1";
    const badOverflowPort = "https://bob:MyPass999@proxy.local:99999";

    // Must never throw TypeError from bare new URL()!
    assert.equal(redactUrlCredentials(badNotAPort), "http://***@proxy.local:notaport/v1");
    assert.equal(redactUrlCredentials(badOverflowPort), "https://***@proxy.local:99999");

    const scrubbed = redactSecrets(
      `proxy=${badNotAPort} cookie=POESESSID=abcdef1234567890 Authorization: Bearer tok_xyz`,
    );
    assert.equal(scrubbed.includes("TopSecret123"), false);
    assert.equal(scrubbed.includes("abcdef1234567890"), false);
    assert.equal(scrubbed.includes("tok_xyz"), false);
    assert.match(scrubbed, /http:\/\/\*\*\*@proxy\.local:notaport/);
    assert.match(scrubbed, /POESESSID=<REDACTED>/);
    const cnLeak = new UpdateAppError(
      "POE2-UPDATE-ERROR",
      "fetch failed: Cookie: uin=o123; p_skey=SkeySecret42 via https://u:pw@mirror.example",
    );
    assert.equal(cnLeak.message.includes("SkeySecret42"), false);
    assert.equal(cnLeak.message.includes("o123"), false);
    assert.equal(cnLeak.message.includes("u:pw"), false);

    for (const badProxy of [badNotAPort, badOverflowPort]) {
      assert.throws(
        () => validateProxyUrl(badProxy),
        (err: unknown) => {
          assert.ok(err instanceof UpdateAppError);
          assert.equal(err.message.includes("TopSecret123"), false);
          assert.equal(err.message.includes("MyPass999"), false);
          assert.match(err.message, /:\/\/\*\*\*@/);
          return true;
        },
      );
      assert.throws(
        () => resolveMirror(badProxy),
        (err: unknown) => {
          assert.ok(err instanceof UpdateAppError);
          assert.equal(err.message.includes("TopSecret123"), false);
          assert.equal(err.message.includes("MyPass999"), false);
          return true;
        },
      );
      await assert.rejects(
        () => runBootstrapPrecheck({ proxy: badProxy, env: {} }),
        (err: unknown) => {
          assert.ok(err instanceof UpdateAppError);
          assert.equal(err.contractCode, "POE2-BOOTSTRAP-PRECHECK-FAILED");
          assert.equal(err.message.includes("TopSecret123"), false);
          assert.equal(err.message.includes("MyPass999"), false);
          assert.match(err.message, /:\/\/\*\*\*@/);
          return true;
        },
      );
    }
  });

  it("verifies Ed25519 signatures via node:crypto (RFC 8032 + generated keypair + tamper rejection)", async () => {
    const pubBytes = Buffer.from(RFC_PUB_HEX, "hex");
    const sigBytes = Buffer.from(RFC_SIG_HEX, "hex");
    const pubB64 = pubBytes.toString("base64");
    const sigB64 = sigBytes.toString("base64");

    assert.equal(ed25519Verify(pubBytes, new Uint8Array(0), sigBytes), true);
    assert.equal(ed25519Verify(pubBytes, Buffer.from("tampered"), sigBytes), false);
    assert.equal(verifySums(new Uint8Array(0), sigB64, [pubB64]), true);
    assert.equal(verifySums(Buffer.from("tampered"), sigB64, [pubB64]), false);
    assert.equal(verifySums(new Uint8Array(0), "NOT_VALID_BASE64", [pubB64]), false);

    // Generated Ed25519 keypair signing a SHA256SUMS.txt payload
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const spkiDer = publicKey.export({ format: "der", type: "spki" });
    const rawPub32 = spkiDer.subarray(spkiDer.length - 32);
    const keyB64 = rawPub32.toString("base64");
    const sumsText = `${"a".repeat(64)}  pob4agents2-0.2.0-windows-x64.zip\n`;
    const signature = crypto.sign(null, Buffer.from(sumsText, "utf8"), privateKey);
    const signatureB64 = signature.toString("base64");

    const okFetcher: HttpFetcher = async (url) => {
      if (url.endsWith("SHA256SUMS.txt")) {
        return { status: 200, url, headers: {}, body: Buffer.from(sumsText, "utf8") };
      }
      if (url.endsWith("SHA256SUMS.txt.sig")) {
        return { status: 200, url, headers: {}, body: Buffer.from(signatureB64, "utf8") };
      }
      return { status: 404, url, headers: {}, body: new Uint8Array() };
    };
    // The release-bundle install and update fetch SHA256SUMS.txt and its .sig through this.
    const parsed = await fetchVerifiedGitCodeSums("poe2-v0.2.0", {
      source: "github",
      fetcher: okFetcher,
      publicKeys: [keyB64],
      env: {},
    });
    assert.equal(parsed.sumsSignatureVerified, true);
    assert.equal(Object.getPrototypeOf(parsed.sums), null);
    assert.deepEqual({ ...parsed.sums }, { "pob4agents2-0.2.0-windows-x64.zip": "a".repeat(64) });

    // Tampered 1 byte in SHA256SUMS.txt must be rejected, fail-closed
    const tamperedFetcher: HttpFetcher = async (url) => {
      if (url.endsWith("SHA256SUMS.txt")) {
        return { status: 200, url, headers: {}, body: Buffer.from(`${sumsText}!`, "utf8") };
      }
      if (url.endsWith("SHA256SUMS.txt.sig")) {
        return { status: 200, url, headers: {}, body: Buffer.from(signatureB64, "utf8") };
      }
      return { status: 404, url, headers: {}, body: new Uint8Array() };
    };
    await assert.rejects(
      fetchVerifiedGitCodeSums("poe2-v0.2.0", {
        source: "github",
        fetcher: tamperedFetcher,
        publicKeys: [keyB64],
        env: {},
      }),
      isSignatureVerificationError,
    );
  });

  it("parses proxy and mirror URLs in linear time across valid, malformed, and long adversarial inputs", () => {
    assert.equal(validateProxyUrl("HTTP://proxy.local:8080/path"), "HTTP://proxy.local:8080/path");
    assert.equal(validateProxyUrl("https://[::1]:8443"), "https://[::1]:8443");
    assert.equal(
      resolveMirror("HTTPS://mirror.example:8443/prefix///"),
      "HTTPS://mirror.example:8443/prefix",
    );
    assert.equal(resolveMirror("http://[::1]:8080/gh/"), "http://[::1]:8080/gh");

    for (const bad of [
      "http://",
      "http:///path",
      "http://?a=1",
      "http://#frag",
      "ftp://host:21",
      "no-scheme",
    ]) {
      assert.throws(() => validateProxyUrl(bad), UpdateAppError);
      assert.throws(() => resolveMirror(bad), UpdateAppError);
    }
    for (const badMirror of ["https://mirror.example/p?a=1", "https://mirror.example/p#frag"]) {
      assert.throws(
        () => resolveMirror(badMirror),
        (err: unknown) =>
          err instanceof UpdateAppError && /query strings and fragments/.test(err.message),
      );
    }

    const repeatedQuotes = '"'.repeat(50_000);
    const longValid = `http://${repeatedQuotes}`;
    assert.equal(validateProxyUrl(longValid), longValid);
    assert.equal(resolveMirror(`${longValid}/`), longValid);

    const longBadPort = `http://${repeatedQuotes}:notaport`;
    assert.throws(() => validateProxyUrl(longBadPort), UpdateAppError);
    assert.throws(() => resolveMirror(longBadPort), UpdateAppError);

    const longWithNewline = `http://${repeatedQuotes}\nx`;
    assert.throws(() => validateProxyUrl(longWithNewline), UpdateAppError);
    assert.throws(() => resolveMirror(longWithNewline), UpdateAppError);

    const longWithQuery = `https://${repeatedQuotes}?x=1`;
    assert.equal(validateProxyUrl(longWithQuery), longWithQuery);
    assert.throws(() => resolveMirror(longWithQuery), UpdateAppError);
  });
});
