// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import {
  bootstrapEngine,
  checkAndApplyUpdates,
  type HttpFetcher,
  isSignatureVerificationError,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  RELEASE_PUBLIC_KEYS,
  SIG_NAME,
  SignatureVerificationError,
  STATE_UPDATED,
  SUMS_NAME,
  verifyLocalDirSignature,
  verifySums,
} from "@pob4agents/updater";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

function makeTestKeypair(): {
  readonly publicKeyB64: string;
  readonly sign: (data: Uint8Array | string) => string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPub32 = spki.subarray(spki.length - 32);
  return {
    publicKeyB64: rawPub32.toString("base64"),
    sign: (data: Uint8Array | string) => {
      const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
      return crypto.sign(null, buf, privateKey).toString("base64");
    },
  };
}

function sha1Hex(text: string): string {
  return crypto.createHash("sha1").update(Buffer.from(text, "utf8")).digest("hex");
}

function sha256Hex(data: Uint8Array | string): string {
  const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function buildMinimalZip(files: ReadonlyArray<{ name: string; content: string }>): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const raw = Buffer.from(f.content, "utf8");
    const comp = zlib.deflateRawSync(raw);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localChunks.push(lfh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdChunks.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

function makeManifest(version: string, launchBody: string, dllBody = "MZ"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="${version}" branch="master" platform="win32"/>
  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>
  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/win32/"/>
  <File name="Launch.lua" part="program" sha1="${sha1Hex(launchBody)}"/>
  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1Hex(dllBody)}"/>
  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1Hex(dllBody)}"/>
</PoBVersion>`;
}

describe("@pob4agents/updater Ed25519 verification wired into bootstrap & update", () => {
  it("verifies valid signed manifests & archives in bootstrapEngine and checkAndApplyUpdates", async () => {
    const kp = makeTestKeypair();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ed25519-ok-"));
    try {
      const appZip = buildMinimalZip([
        { name: "PobTools-v1.9.0/Data/bridge/bridge.lua", content: "-- bridge v1.9.0\n" },
      ]);
      const appSha = sha256Hex(appZip);
      const v1Launch = "-- v1 launch\n";
      const v1Xml = makeManifest("0.24.0", v1Launch);
      const v1Sig = kp.sign(v1Xml);
      const toolsJson = JSON.stringify({
        tag: "v1.9.0",
        line: "app",
        version: "1.9.0",
        assets: [{ name: "PobTools-update-v1.9.0.zip", sha256: appSha }],
      });
      const ptKp = makePobToolsTestKeypair();
      const toolsSig = ptKp.sign(toolsJson);

      const bootFetcher: HttpFetcher = async (url) => {
        if (url === POB2_MANIFEST_URL) {
          return { status: 200, url, headers: { etag: '"e1"' }, body: Buffer.from(v1Xml, "utf8") };
        }
        if (url === `${POB2_MANIFEST_URL}.sig`) {
          return { status: 200, url, headers: {}, body: Buffer.from(v1Sig, "utf8") };
        }
        if (url === POBTOOLS_LATEST_URL) {
          return {
            status: 302,
            url,
            headers: { location: "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.9.0" },
            body: new Uint8Array(),
          };
        }
        if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json`) {
          return { status: 200, url, headers: {}, body: Buffer.from(toolsJson, "utf8") };
        }
        if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json.sig`) {
          return { status: 200, url, headers: {}, body: Buffer.from(toolsSig, "utf8") };
        }
        if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-update-v1.9.0.zip`) {
          return { status: 200, url, headers: {}, body: appZip };
        }
        if (url.endsWith("/src/Launch.lua")) {
          return { status: 200, url, headers: {}, body: Buffer.from(v1Launch, "utf8") };
        }
        if (url.endsWith("/runtime/win32/lua51.dll") || url.endsWith("/runtime/win32/zlib1.dll")) {
          return { status: 200, url, headers: {}, body: Buffer.from("MZ", "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const rtDir = path.join(tmpRoot, "rt");
      const snap = await bootstrapEngine({
        runtimeDir: rtDir,
        fetcher: bootFetcher,
        platform: "win32",
        env: {},
        publicKeys: [kp.publicKeyB64],
        requireSignature: true,
        pobToolsPublicKeys: [ptKp.publicKeyHex],
      });
      assert.equal(snap.state, STATE_UPDATED);
      assert.equal(snap.signatureVerified, true);
      assert.equal(snap.manifestSignatureVerified, true);
      assert.equal(snap.pobToolsSignatureVerified, true);

      // Incremental update with valid header signature
      const v2Launch = "-- v2 signed launch\n";
      const v2Xml = makeManifest("0.24.1", v2Launch);
      const v2Sig = kp.sign(v2Xml);
      const updFetcher: HttpFetcher = async (url) => {
        if (url === POB2_MANIFEST_URL) {
          return {
            status: 200,
            url,
            headers: { etag: '"e2"', "x-ed25519-signature": v2Sig },
            body: Buffer.from(v2Xml, "utf8"),
          };
        }
        if (url.endsWith("/src/Launch.lua")) {
          return { status: 200, url, headers: {}, body: Buffer.from(v2Launch, "utf8") };
        }
        if (url.endsWith("/runtime/win32/lua51.dll") || url.endsWith("/runtime/win32/zlib1.dll")) {
          return { status: 200, url, headers: {}, body: Buffer.from("MZ", "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };
      const updSnap = await checkAndApplyUpdates({
        engineDir: snap.engineDir,
        runtimeDir: rtDir,
        fetcher: updFetcher,
        platform: "win32",
        env: {},
        publicKeys: [kp.publicKeyB64],
        requireSignature: true,
      });
      assert.equal(updSnap.state, STATE_UPDATED);
      assert.equal(updSnap.signatureVerified, true);
      assert.equal(
        fs.readFileSync(path.join(snap.engineDir, "PoE2", "Launch.lua"), "utf8"),
        v2Launch,
      );

      // Tampered update signature MUST fail-closed (never degrade silently to network error!)
      const v3Launch = "-- evil v3\n";
      const v3Xml = makeManifest("0.24.2", v3Launch);
      const badUpdFetcher: HttpFetcher = async (url) => {
        if (url === POB2_MANIFEST_URL) {
          return {
            status: 200,
            url,
            headers: { "x-ed25519-signature": v2Sig }, // signature for v2Xml, mismatched for v3Xml!
            body: Buffer.from(v3Xml, "utf8"),
          };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };
      await assert.rejects(
        () =>
          checkAndApplyUpdates({
            engineDir: snap.engineDir,
            runtimeDir: rtDir,
            fetcher: badUpdFetcher,
            force: true,
            platform: "win32",
            env: {},
            publicKeys: [kp.publicKeyB64],
          }),
        (err: unknown) =>
          isSignatureVerificationError(err) &&
          err instanceof SignatureVerificationError &&
          err.reason === "invalid_ed25519_signature",
      );
      // Existing engine file must remain untouched!
      assert.equal(
        fs.readFileSync(path.join(snap.engineDir, "PoE2", "Launch.lua"), "utf8"),
        v2Launch,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("rejects an untrusted PobTools-zh manifest or a zip that does not match it", async () => {
    const ptKp = makePobToolsTestKeypair();
    const otherKp = makePobToolsTestKeypair();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pobtools-tamper-"));
    try {
      const appZip = buildMinimalZip([
        { name: "PobTools-v1.9.0/Data/bridge/bridge.lua", content: "-- bridge\n" },
      ]);
      const evilZip = buildMinimalZip([
        { name: "PobTools-v1.9.0/Data/bridge/bridge.lua", content: "-- evil\n" },
      ]);
      const v1Launch = "-- v1\n";
      const v1Xml = makeManifest("0.24.0", v1Launch);
      const toolsJson = JSON.stringify({
        tag: "v1.9.0",
        line: "app",
        version: "1.9.0",
        assets: [{ name: "PobTools-update-v1.9.0.zip", sha256: sha256Hex(appZip) }],
      });

      const fetcherFor =
        (toolsSig: string, zip: Buffer): HttpFetcher =>
        async (url) => {
          if (url === POB2_MANIFEST_URL) {
            return { status: 200, url, headers: {}, body: Buffer.from(v1Xml, "utf8") };
          }
          if (url === POBTOOLS_LATEST_URL) {
            return {
              status: 302,
              url,
              headers: {
                location: "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.9.0",
              },
              body: new Uint8Array(),
            };
          }
          if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json`) {
            return { status: 200, url, headers: {}, body: Buffer.from(toolsJson, "utf8") };
          }
          if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json.sig`) {
            return { status: 200, url, headers: {}, body: Buffer.from(toolsSig, "utf8") };
          }
          if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-update-v1.9.0.zip`) {
            return { status: 200, url, headers: {}, body: zip };
          }
          if (url.endsWith("/src/Launch.lua")) {
            return { status: 200, url, headers: {}, body: Buffer.from(v1Launch, "utf8") };
          }
          if (
            url.endsWith("/runtime/win32/lua51.dll") ||
            url.endsWith("/runtime/win32/zlib1.dll")
          ) {
            return { status: 200, url, headers: {}, body: Buffer.from("MZ", "utf8") };
          }
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        };
      const boot = (fetcher: HttpFetcher, dir: string) =>
        bootstrapEngine({
          runtimeDir: path.join(tmpRoot, dir),
          fetcher,
          platform: "win32",
          env: {},
          pobToolsPublicKeys: [ptKp.publicKeyHex],
        });

      await assert.rejects(
        () => boot(fetcherFor(otherKp.sign(toolsJson), appZip), "untrusted"),
        (err: unknown) =>
          isSignatureVerificationError(err) && err.reason === "invalid_pobtools_signature",
      );
      await assert.rejects(
        () => boot(fetcherFor(ptKp.sign(toolsJson), evilZip), "tampered"),
        (err: unknown) => err instanceof Error && err.message.startsWith("SHA256 mismatch"),
      );
      const snap = await boot(fetcherFor(ptKp.sign(toolsJson), appZip), "ok");
      assert.equal(snap.pobToolsSignatureVerified, true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("handles local --from-dir valid, tampered, dangling, and missing signature cases", async () => {
    const kp = makeTestKeypair();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ed25519-local-"));
    try {
      const seedDir = path.join(tmpRoot, "seed");
      fs.mkdirSync(path.join(seedDir, "PoE2"), { recursive: true });
      fs.mkdirSync(path.join(seedDir, "Data", "bridge"), { recursive: true });
      const launchTxt = "-- local launch\n";
      const bridgeTxt = "-- local bridge\n";
      fs.writeFileSync(path.join(seedDir, "PoE2", "Launch.lua"), launchTxt, "utf8");
      fs.writeFileSync(path.join(seedDir, "PoE2", "lua51.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(seedDir, "PoE2", "zlib1.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(seedDir, "Data", "bridge", "bridge.lua"), bridgeTxt, "utf8");

      // 1. Missing signature: optional passes with verified=false, required fails closed.
      const missingRes = verifyLocalDirSignature(seedDir, { publicKeys: [kp.publicKeyB64] });
      assert.equal(missingRes.verified, false);
      assert.equal(missingRes.mode, "not_present");

      await assert.rejects(
        () =>
          bootstrapEngine({
            runtimeDir: path.join(tmpRoot, "rt-req"),
            fromDir: seedDir,
            platform: "win32",
            env: {},
            publicKeys: [kp.publicKeyB64],
            requireSignature: true,
            probeFn: async () => ({ ok: true }),
          }),
        (err: unknown) =>
          isSignatureVerificationError(err) && err.reason === "missing_ed25519_signature",
      );

      // 2. Valid signed SHA256SUMS.txt + SHA256SUMS.txt.sig passes bootstrap --from-dir.
      const sumsText =
        `${sha256Hex(launchTxt)}  PoE2/Launch.lua\n` +
        `${sha256Hex(bridgeTxt)}  Data/bridge/bridge.lua\n`;
      fs.writeFileSync(path.join(seedDir, SUMS_NAME), sumsText, "utf8");
      fs.writeFileSync(path.join(seedDir, SIG_NAME), kp.sign(sumsText), "utf8");

      const okSnap = await bootstrapEngine({
        runtimeDir: path.join(tmpRoot, "rt-ok"),
        fromDir: seedDir,
        platform: "win32",
        env: {},
        publicKeys: [kp.publicKeyB64],
        requireSignature: true,
        probeFn: async () => ({ ok: true, pobVersion: "0.24.0" }),
      });
      assert.equal(okSnap.state, STATE_UPDATED);
      assert.equal(okSnap.signatureVerified, true);

      // 3. Tamper file covered by SHA256SUMS.txt -> fail closed!
      fs.writeFileSync(path.join(seedDir, "PoE2", "Launch.lua"), "-- tampered!\n", "utf8");
      await assert.rejects(
        () =>
          bootstrapEngine({
            runtimeDir: path.join(tmpRoot, "rt-badfile"),
            fromDir: seedDir,
            platform: "win32",
            env: {},
            publicKeys: [kp.publicKeyB64],
            probeFn: async () => ({ ok: true }),
          }),
        (err: unknown) =>
          isSignatureVerificationError(err) && err.reason === "signed_file_sha256_mismatch",
      );

      // 4. Dangling .sig without SHA256SUMS.txt -> fail closed!
      fs.rmSync(path.join(seedDir, SUMS_NAME), { force: true });
      assert.throws(
        () => verifyLocalDirSignature(seedDir, { publicKeys: [kp.publicKeyB64] }),
        (err: unknown) =>
          isSignatureVerificationError(err) && err.reason === "missing_sha256sums_for_signature",
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("reports signatureVerified=false truthfully when only one artifact (PobTools) is signed while manifest.xml is unsigned", async () => {
    const kp = makeTestKeypair();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ed25519-partial-"));
    try {
      const appZip = buildMinimalZip([
        { name: "PobTools-v1.9.0/Data/bridge/bridge.lua", content: "-- bridge v1.9.0\n" },
      ]);
      const appSha = sha256Hex(appZip);
      const v1Launch = "-- v1 launch\n";
      const v1Xml = makeManifest("0.24.0", v1Launch);
      const toolsJson = JSON.stringify({
        tag: "v1.9.0",
        line: "app",
        version: "1.9.0",
        assets: [{ name: "PobTools-update-v1.9.0.zip", sha256: appSha }],
      });
      const ptKp = makePobToolsTestKeypair();
      const toolsSig = ptKp.sign(toolsJson);

      const partialFetcher: HttpFetcher = async (url) => {
        if (url === POB2_MANIFEST_URL) {
          // Unsigned manifest.xml (no header signature and no .sig sidecar)
          return { status: 200, url, headers: { etag: '"e1"' }, body: Buffer.from(v1Xml, "utf8") };
        }
        if (url === POBTOOLS_LATEST_URL) {
          return {
            status: 302,
            url,
            headers: { location: "https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/v1.9.0" },
            body: new Uint8Array(),
          };
        }
        if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json`) {
          return { status: 200, url, headers: {}, body: Buffer.from(toolsJson, "utf8") };
        }
        if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-manifest-v1.9.0.json.sig`) {
          return { status: 200, url, headers: {}, body: Buffer.from(toolsSig, "utf8") };
        }
        if (url === `${POBTOOLS_DOWNLOAD_BASE}/v1.9.0/PobTools-update-v1.9.0.zip`) {
          return { status: 200, url, headers: {}, body: appZip };
        }
        if (url.endsWith("/src/Launch.lua")) {
          return { status: 200, url, headers: {}, body: Buffer.from(v1Launch, "utf8") };
        }
        if (url.endsWith("/runtime/win32/lua51.dll") || url.endsWith("/runtime/win32/zlib1.dll")) {
          return { status: 200, url, headers: {}, body: Buffer.from("MZ", "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const snap = await bootstrapEngine({
        runtimeDir: path.join(tmpRoot, "rt"),
        fetcher: partialFetcher,
        platform: "win32",
        env: {},
        publicKeys: [kp.publicKeyB64],
        requireSignature: false,
        pobToolsPublicKeys: [ptKp.publicKeyHex],
      });
      assert.equal(snap.state, STATE_UPDATED);
      assert.equal(snap.signatureVerified, false);
      assert.equal(snap.manifestSignatureVerified, false);
      assert.equal(snap.pobToolsSignatureVerified, true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("pins the two release keys, the PoE2 key first", () => {
    // The installers' copies of these keys are kept in step by arch-lint's release-keys rule.
    const expectedKeys = [
      "l3DsmkCT6mnqf8EjFab6lZobva70LpYNbj7NVhXVKGI=",
      "fvwea+k3NZ54EzRFCoMYgvZLy3XTkKGXxo2UPmsNZIM=",
    ] as const;
    const expectedNewKeySha256 = "c708812fc9e4799b39479dbecd20acf1eda385123d180dbf7badb512487d6d9e";
    assert.deepEqual([...RELEASE_PUBLIC_KEYS], [...expectedKeys]);

    for (const keyB64 of RELEASE_PUBLIC_KEYS) {
      const raw = Buffer.from(keyB64, "base64");
      assert.equal(raw.length, 32);
      assert.equal(raw.toString("base64"), keyB64);
    }
    const newKeyRaw = Buffer.from(expectedKeys[0], "base64");
    assert.equal(crypto.createHash("sha256").update(newKeyRaw).digest("hex"), expectedNewKeySha256);
  });

  it("supports multi-key rotation: accepts key #1 and key #2, rejects untrusted key #3", () => {
    const key1 = makeTestKeypair();
    const key2 = makeTestKeypair();
    const untrustedKey = makeTestKeypair();
    const trustedKeys: readonly string[] = [key1.publicKeyB64, key2.publicKeyB64];
    const payload = `${"b".repeat(64)}  pob4agents2-0.1.0-windows-x64.zip\n`;

    const sig1 = key1.sign(payload);
    const sig2 = key2.sign(payload);
    const sigUntrusted = untrustedKey.sign(payload);

    assert.equal(verifySums(payload, sig1, trustedKeys), true);
    assert.equal(verifySums(payload, sig2, trustedKeys), true);
    assert.equal(verifySums(payload, sigUntrusted, trustedKeys), false);
    assert.equal(verifySums(`${payload}!`, sig1, trustedKeys), false);
    assert.equal(verifySums(`${payload}!`, sig2, trustedKeys), false);
  });
});
