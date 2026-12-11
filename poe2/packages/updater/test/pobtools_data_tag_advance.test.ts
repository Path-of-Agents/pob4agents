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
  fetchPobToolsLatestInfo,
  type HttpFetcher,
  isSignatureVerificationError,
  POB2_MANIFEST_URL,
  POBTOOLS_DOWNLOAD_BASE,
  POBTOOLS_LATEST_URL,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "@pob4agents/updater";
import { MAX_DATA_TAG_ADVANCE } from "../src/zh_pack/data_tag_advance.js";
import {
  evaluatePobToolsUpdate,
  isPobToolsIntegrityError,
  stagePobToolsAssets,
} from "../src/zh_pack/zip.js";
import { makePobToolsTestKeypair } from "./pobtools_test_keys.js";

function sha1(text: string): string {
  return crypto.createHash("sha1").update(text, "utf8").digest("hex");
}

function sha256(buf: Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function buildZip(
  files: ReadonlyArray<{ readonly name: string; readonly content: string }>,
): Buffer {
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

interface DataReleaseFixture {
  readonly tag: string;
  readonly assetName: string;
  readonly zip: Buffer;
  readonly manifest: string;
  readonly sig: string;
}

function makeDataFixture(
  kp: ReturnType<typeof makePobToolsTestKeypair>,
  tag: string,
  options: {
    readonly minApp?: string | undefined;
    readonly assetName?: string | undefined;
    readonly manifestTag?: string | undefined;
    readonly line?: string | undefined;
  } = {},
): DataReleaseFixture {
  const numPart = tag.replace(/^data-/, "");
  const assetName = options.assetName ?? `PobTools-DataV2-${numPart}.zip`;
  const zip = buildZip([
    {
      name: "Data/poe2/zh-rTW/ggpk_display.json",
      content: JSON.stringify({ dataTag: tag, entries: 267 }),
    },
    {
      name: "Data/translations_version.json",
      content: JSON.stringify({ dataVersion: tag }),
    },
  ]);
  const manifest = JSON.stringify({
    schema: 1,
    repo: "Hsiung-Shao/PobTools-zh",
    tag: options.manifestTag ?? tag,
    line: options.line ?? "data",
    minApp: options.minApp ?? "1.8.16",
    assets: [{ name: assetName, sha256: sha256(zip) }],
  });
  return { tag, assetName, zip, manifest, sig: kp.sign(manifest) };
}

function makeAppFixture(
  kp: ReturnType<typeof makePobToolsTestKeypair>,
  version: string,
  pinnedDataTag: string,
) {
  const tag = `v${version}`;
  const assetName = `PobTools-update-${version}.zip`;
  const zip = buildZip([
    { name: `PobTools-${version}/Data/bridge/bridge.lua`, content: `-- bridge ${version}\n` },
  ]);
  const manifest = JSON.stringify({
    schema: 1,
    repo: "Hsiung-Shao/PobTools-zh",
    tag,
    line: "app",
    version,
    dataTag: pinnedDataTag,
    assets: [{ name: assetName, sha256: sha256(zip) }],
  });
  return { tag, version, assetName, zip, manifest, sig: kp.sign(manifest) };
}

function makeEngineManifest(version: string, launchBody: string): string {
  const dllBody = "MZ";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    `  <Version number="${version}" branch="master" platform="win32"/>`,
    '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
    '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/win32/"/>',
    `  <File name="Launch.lua" part="program" sha1="${sha1(launchBody)}"/>`,
    `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dllBody)}"/>`,
    "</PoBVersion>",
    "",
  ].join("\n");
}

function createRouteFetcher(
  routes: ReadonlyMap<
    string,
    {
      readonly status: number;
      readonly body?: Uint8Array | string;
      readonly headers?: Record<string, string>;
    }
  >,
  seenUrls: string[],
  customHandler?: (
    url: string,
    init?: Parameters<HttpFetcher>[1],
  ) => ReturnType<HttpFetcher> | null,
): HttpFetcher {
  return async (url, init) => {
    seenUrls.push(url);
    if (customHandler !== undefined) {
      const handled = customHandler(url, init);
      if (handled !== null) {
        return handled;
      }
    }
    const hit = routes.get(url);
    if (hit !== undefined) {
      const body =
        hit.body === undefined
          ? new Uint8Array()
          : typeof hit.body === "string"
            ? Buffer.from(hit.body, "utf8")
            : hit.body;
      return { status: hit.status, url, headers: hit.headers ?? {}, body };
    }
    return { status: 404, url, headers: {}, body: new Uint8Array() };
  };
}

function registerAppAndDataRoutes(
  routes: Map<
    string,
    {
      readonly status: number;
      readonly body?: Uint8Array | string;
      readonly headers?: Record<string, string>;
    }
  >,
  app: ReturnType<typeof makeAppFixture>,
  dataReleases: readonly DataReleaseFixture[],
  prefix = "",
): void {
  const via = (u: string) => (prefix ? `${prefix}/${u}` : u);
  routes.set(via(POBTOOLS_LATEST_URL), {
    status: 302,
    headers: { location: `https://github.com/Hsiung-Shao/PobTools-zh/releases/tag/${app.tag}` },
  });
  const appBase = `${POBTOOLS_DOWNLOAD_BASE}/${app.tag}/PobTools-manifest-${app.tag}.json`;
  routes.set(via(appBase), { status: 200, body: app.manifest });
  routes.set(via(`${appBase}.sig`), { status: 200, body: app.sig });
  routes.set(via(`${POBTOOLS_DOWNLOAD_BASE}/${app.tag}/${app.assetName}`), {
    status: 200,
    body: app.zip,
  });
  for (const d of dataReleases) {
    const dBase = `${POBTOOLS_DOWNLOAD_BASE}/${d.tag}/PobTools-manifest-${d.tag}.json`;
    routes.set(via(dBase), { status: 200, body: d.manifest });
    routes.set(via(`${dBase}.sig`), { status: 200, body: d.sig });
    routes.set(via(`${POBTOOLS_DOWNLOAD_BASE}/${d.tag}/${d.assetName}`), {
      status: 200,
      body: d.zip,
    });
  }
}

describe("@pob4agents/updater PobTools-zh data-<n> sequential discovery", () => {
  const noDelaySleep = async () => {};

  it("advances from pinned data-28 to signed compatible data-29, triggers update evaluation, stages data-29, and routes through mirror", async () => {
    const kp = makePobToolsTestKeypair();
    const app = makeAppFixture(kp, "1.8.16", "data-28");
    const d28 = makeDataFixture(kp, "data-28", { minApp: "1.8.16" });
    const d29 = makeDataFixture(kp, "data-29", { minApp: "1.8.16" });
    const mirror = "https://mirror.example.test";
    const routes = new Map<
      string,
      {
        readonly status: number;
        readonly body?: Uint8Array | string;
        readonly headers?: Record<string, string>;
      }
    >();
    registerAppAndDataRoutes(routes, app, [d28, d29], mirror);
    const seenUrls: string[] = [];
    const fetcher = createRouteFetcher(routes, seenUrls);

    const info = await fetchPobToolsLatestInfo({
      fetcher,
      mirror,
      env: {},
      pobToolsPublicKeys: [kp.publicKeyHex],
      sleep: noDelaySleep,
    });
    assert.equal(info.tag, "v1.8.16");
    assert.equal(info.signatureVerified, true);
    assert.equal(info.dataManifest?.tag, "data-29");
    assert.equal(
      seenUrls.every((u) => u.startsWith(`${mirror}/`)),
      true,
      "all metadata and forward-probe requests must pass through mirror",
    );
    assert.equal(
      seenUrls.some((u) => u.includes("/data-30/PobTools-manifest-data-30.json")),
      true,
      "forward probe should check data-30 and terminate on 404",
    );

    const evaluation = evaluatePobToolsUpdate(
      { pobToolsVersion: "1.8.16", pobToolsTag: "v1.8.16", dataVersion: "data-28" },
      info,
    );
    assert.equal(evaluation.needsUpdate, true);
    assert.equal(evaluation.expectedDataVersion, "data-29");
    assert.match(evaluation.reason, /data-28 -> data-29/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-data-adv-"));
    try {
      const staged = await stagePobToolsAssets(tmpDir, info, {
        fetcher,
        mirror,
        env: {},
        sleep: noDelaySleep,
      });
      assert.equal(staged.dataVersion, "data-29");
      const metaRaw = fs.readFileSync(path.join(tmpDir, ".pobtools_poe2_version.json"), "utf8");
      const meta: unknown = JSON.parse(metaRaw);
      assert.deepEqual(meta, {
        pobToolsVersion: "1.8.16",
        pobToolsTag: "v1.8.16",
        dataVersion: "data-29",
      });
      const twPath = staged.stagedFiles.get("Data/poe2/zh-rTW/ggpk_display.json");
      assert.ok(twPath !== undefined);
      assert.match(fs.readFileSync(twPath, "utf8"), /"dataTag":"data-29"/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("stops advancing at data-28 when data-29 requires minApp higher than app version", async () => {
    const kp = makePobToolsTestKeypair();
    const app = makeAppFixture(kp, "1.8.16", "data-28");
    const d28 = makeDataFixture(kp, "data-28", { minApp: "1.8.16" });
    const d29 = makeDataFixture(kp, "data-29", { minApp: "1.9.0" });
    const d30 = makeDataFixture(kp, "data-30", { minApp: "1.8.16" });
    const routes = new Map<
      string,
      {
        readonly status: number;
        readonly body?: Uint8Array | string;
        readonly headers?: Record<string, string>;
      }
    >();
    registerAppAndDataRoutes(routes, app, [d28, d29, d30]);
    const seenUrls: string[] = [];

    const info = await fetchPobToolsLatestInfo({
      fetcher: createRouteFetcher(routes, seenUrls),
      env: {},
      pobToolsPublicKeys: [kp.publicKeyHex],
      sleep: noDelaySleep,
    });
    assert.equal(info.dataManifest?.tag, "data-28");
    assert.equal(
      seenUrls.some((u) => u.includes("/data-30/")),
      false,
      "monotonic minApp gate must stop without probing data-30",
    );
  });

  it("fails closed on invalid/missing signature, identity tamper, malformed JSON, and unsafe asset in data-29", async () => {
    const kp = makePobToolsTestKeypair();
    const wrongKp = makePobToolsTestKeypair();
    const app = makeAppFixture(kp, "1.8.16", "data-28");
    const d28 = makeDataFixture(kp, "data-28", { minApp: "1.8.16" });
    const d29 = makeDataFixture(kp, "data-29", { minApp: "1.8.16" });
    const d29Url = `${POBTOOLS_DOWNLOAD_BASE}/data-29/PobTools-manifest-data-29.json`;

    const buildRoutes = () => {
      const m = new Map<
        string,
        {
          readonly status: number;
          readonly body?: Uint8Array | string;
          readonly headers?: Record<string, string>;
        }
      >();
      registerAppAndDataRoutes(m, app, [d28, d29]);
      return m;
    };

    // 1. Forged signature on data-29.
    {
      const routes = buildRoutes();
      routes.set(`${d29Url}.sig`, { status: 200, body: wrongKp.sign(d29.manifest) });
      await assert.rejects(
        () =>
          fetchPobToolsLatestInfo({
            fetcher: createRouteFetcher(routes, []),
            env: {},
            pobToolsPublicKeys: [kp.publicKeyHex],
            maxAttempts: 1,
            sleep: noDelaySleep,
          }),
        (err: unknown) =>
          isSignatureVerificationError(err) && err.reason === "invalid_pobtools_signature",
      );
    }

    // 2. Missing .sig sidecar (404) on data-29.
    {
      const routes = buildRoutes();
      routes.delete(`${d29Url}.sig`);
      await assert.rejects(
        () =>
          fetchPobToolsLatestInfo({
            fetcher: createRouteFetcher(routes, []),
            env: {},
            pobToolsPublicKeys: [kp.publicKeyHex],
            maxAttempts: 1,
            sleep: noDelaySleep,
          }),
        (err: unknown) =>
          isSignatureVerificationError(err) && err.reason === "missing_pobtools_signature",
      );
    }

    // 3. Replayed signed data-28 manifest served at data-29 URL (tag mismatch).
    {
      const routes = buildRoutes();
      routes.set(d29Url, { status: 200, body: d28.manifest });
      routes.set(`${d29Url}.sig`, { status: 200, body: d28.sig });
      await assert.rejects(
        () =>
          fetchPobToolsLatestInfo({
            fetcher: createRouteFetcher(routes, []),
            env: {},
            pobToolsPublicKeys: [kp.publicKeyHex],
            maxAttempts: 1,
            sleep: noDelaySleep,
          }),
        (err: unknown) =>
          isPobToolsIntegrityError(err) &&
          err instanceof Error &&
          err.message.includes("expected 'data-29'"),
      );
    }

    // 4. Signed manifest with wrong line ("app" instead of "data").
    {
      const badLine = makeDataFixture(kp, "data-29", { line: "app" });
      const routes = buildRoutes();
      routes.set(d29Url, { status: 200, body: badLine.manifest });
      routes.set(`${d29Url}.sig`, { status: 200, body: badLine.sig });
      await assert.rejects(
        () =>
          fetchPobToolsLatestInfo({
            fetcher: createRouteFetcher(routes, []),
            env: {},
            pobToolsPublicKeys: [kp.publicKeyHex],
            maxAttempts: 1,
            sleep: noDelaySleep,
          }),
        (err: unknown) => isPobToolsIntegrityError(err),
      );
    }

    // 5. Signed malformed JSON payload on data-29.
    {
      const corrupted = "{not-valid-json";
      const routes = buildRoutes();
      routes.set(d29Url, { status: 200, body: corrupted });
      routes.set(`${d29Url}.sig`, { status: 200, body: kp.sign(corrupted) });
      await assert.rejects(
        () =>
          fetchPobToolsLatestInfo({
            fetcher: createRouteFetcher(routes, []),
            env: {},
            pobToolsPublicKeys: [kp.publicKeyHex],
            maxAttempts: 1,
            sleep: noDelaySleep,
          }),
        (err: unknown) => isPobToolsIntegrityError(err),
      );
    }

    // 6. Signed manifest with path-traversal asset filename on data-29.
    {
      const evilAsset = makeDataFixture(kp, "data-29", { assetName: "../evil.zip" });
      const routes = buildRoutes();
      routes.set(d29Url, { status: 200, body: evilAsset.manifest });
      routes.set(`${d29Url}.sig`, { status: 200, body: evilAsset.sig });
      await assert.rejects(
        () =>
          fetchPobToolsLatestInfo({
            fetcher: createRouteFetcher(routes, []),
            env: {},
            pobToolsPublicKeys: [kp.publicKeyHex],
            maxAttempts: 1,
            sleep: noDelaySleep,
          }),
        (err: unknown) => isPobToolsIntegrityError(err),
      );
    }
  });

  it("keeps verified baseline data-28 on transient 503/network probe error, but propagates AbortSignal", async () => {
    const kp = makePobToolsTestKeypair();
    const app = makeAppFixture(kp, "1.8.16", "data-28");
    const d28 = makeDataFixture(kp, "data-28", { minApp: "1.8.16" });
    const d29Url = `${POBTOOLS_DOWNLOAD_BASE}/data-29/PobTools-manifest-data-29.json`;

    // 1. HTTP 503 during optional forward probe falls back to verified data-28.
    {
      const routes = new Map<
        string,
        {
          readonly status: number;
          readonly body?: Uint8Array | string;
          readonly headers?: Record<string, string>;
        }
      >();
      registerAppAndDataRoutes(routes, app, [d28]);
      routes.set(d29Url, { status: 503, body: "mirror gateway error" });
      const info = await fetchPobToolsLatestInfo({
        fetcher: createRouteFetcher(routes, []),
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        maxAttempts: 1,
        sleep: noDelaySleep,
      });
      assert.equal(info.dataManifest?.tag, "data-28");
    }

    // 2. Transient network reset during optional forward probe falls back to verified data-28.
    {
      const routes = new Map<
        string,
        {
          readonly status: number;
          readonly body?: Uint8Array | string;
          readonly headers?: Record<string, string>;
        }
      >();
      registerAppAndDataRoutes(routes, app, [d28]);
      const info = await fetchPobToolsLatestInfo({
        fetcher: createRouteFetcher(routes, [], (url) => {
          if (url === d29Url) {
            return Promise.reject(new Error("ECONNRESET"));
          }
          return null;
        }),
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        maxAttempts: 1,
        sleep: noDelaySleep,
      });
      assert.equal(info.dataManifest?.tag, "data-28");
    }

    // 3. Caller AbortSignal must propagate, never be swallowed as fallback.
    {
      const routes = new Map<
        string,
        {
          readonly status: number;
          readonly body?: Uint8Array | string;
          readonly headers?: Record<string, string>;
        }
      >();
      registerAppAndDataRoutes(routes, app, [d28]);
      const ac = new AbortController();
      await assert.rejects(
        () =>
          fetchPobToolsLatestInfo({
            fetcher: createRouteFetcher(routes, [], (url) => {
              if (url === d29Url) {
                ac.abort(new DOMException("caller cancelled", "AbortError"));
                return Promise.reject(ac.signal.reason);
              }
              return null;
            }),
            env: {},
            signal: ac.signal,
            pobToolsPublicKeys: [kp.publicKeyHex],
            maxAttempts: 1,
            sleep: noDelaySleep,
          }),
        (err: unknown) => err instanceof Error && err.name === "AbortError",
      );
    }
  });

  it("caps sequential forward probing at MAX_DATA_TAG_ADVANCE (16) steps", async () => {
    const kp = makePobToolsTestKeypair();
    const app = makeAppFixture(kp, "1.8.16", "data-28");
    const releases: DataReleaseFixture[] = [];
    for (let n = 28; n <= 48; n += 1) {
      releases.push(makeDataFixture(kp, `data-${n}`, { minApp: "1.8.16" }));
    }
    const routes = new Map<
      string,
      {
        readonly status: number;
        readonly body?: Uint8Array | string;
        readonly headers?: Record<string, string>;
      }
    >();
    registerAppAndDataRoutes(routes, app, releases);
    const seenUrls: string[] = [];

    const info = await fetchPobToolsLatestInfo({
      fetcher: createRouteFetcher(routes, seenUrls),
      env: {},
      pobToolsPublicKeys: [kp.publicKeyHex],
      sleep: noDelaySleep,
    });
    const expectedMaxTag = `data-${28 + MAX_DATA_TAG_ADVANCE}`;
    assert.equal(MAX_DATA_TAG_ADVANCE, 16);
    assert.equal(info.dataManifest?.tag, expectedMaxTag);
    assert.equal(
      seenUrls.some((u) => u.includes(`/data-${28 + MAX_DATA_TAG_ADVANCE + 1}/`)),
      false,
      "probing must stop strictly at MAX_DATA_TAG_ADVANCE steps",
    );
  });

  it("upgrades an installed engine from data-28 to data-29 via checkAndApplyUpdates while appManifest stays pinned at data-28", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-e2e-data29-"));
    try {
      const kp = makePobToolsTestKeypair();
      const app = makeAppFixture(kp, "1.8.16", "data-28");
      const d28 = makeDataFixture(kp, "data-28", { minApp: "1.8.16" });
      const d29 = makeDataFixture(kp, "data-29", { minApp: "1.8.16" });
      const launchBody = "-- launch 0.25.0\n";
      const etag = '"etag-eng-25"';
      const routes = new Map<
        string,
        {
          readonly status: number;
          readonly body?: Uint8Array | string;
          readonly headers?: Record<string, string>;
        }
      >();
      registerAppAndDataRoutes(routes, app, [d28]);
      const seenUrls: string[] = [];
      const fetcher = createRouteFetcher(routes, seenUrls, (url, init) => {
        if (url === POB2_MANIFEST_URL) {
          if (init?.method === "HEAD") {
            return Promise.resolve({ status: 200, url, headers: {}, body: new Uint8Array() });
          }
          if (init?.headers?.["If-None-Match"] === etag) {
            return Promise.resolve({ status: 304, url, headers: { etag }, body: new Uint8Array() });
          }
          return Promise.resolve({
            status: 200,
            url,
            headers: { etag },
            body: Buffer.from(makeEngineManifest("0.25.0", launchBody), "utf8"),
          });
        }
        if (url.endsWith("/master/src/Launch.lua")) {
          return Promise.resolve({
            status: 200,
            url,
            headers: {},
            body: Buffer.from(launchBody, "utf8"),
          });
        }
        if (url.endsWith("/runtime/win32/lua51.dll") || url.endsWith("/runtime/win32/zlib1.dll")) {
          return Promise.resolve({
            status: 200,
            url,
            headers: {},
            body: Buffer.from("MZ", "utf8"),
          });
        }
        return null;
      });

      const rtDir = path.join(tmpRoot, "rt");
      const boot = await bootstrapEngine({
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        sleep: noDelaySleep,
      });
      assert.equal(boot.state, STATE_UPDATED);
      assert.equal(boot.dataVersion, "data-28");

      // Publish signed data-29 upstream while v1.8.16 app manifest still points at data-28.
      registerAppAndDataRoutes(routes, app, [d28, d29]);
      const upd = await checkAndApplyUpdates({
        engineDir: boot.engineDir,
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        sleep: noDelaySleep,
        probeFn: () => ({ ok: true, pobVersion: "0.25.0" }),
      });
      assert.equal(upd.state, STATE_UPDATED);
      assert.equal(upd.pobToolsUpdateStatus, "updated");
      assert.equal(upd.dataVersion, "data-29");
      assert.match(
        fs.readFileSync(
          path.join(boot.engineDir, "Data", "poe2", "zh-rTW", "ggpk_display.json"),
          "utf8",
        ),
        /"dataTag":"data-29"/,
      );

      seenUrls.length = 0;
      const steady = await checkAndApplyUpdates({
        engineDir: boot.engineDir,
        runtimeDir: rtDir,
        fetcher,
        platform: "win32",
        env: {},
        pobToolsPublicKeys: [kp.publicKeyHex],
        sleep: noDelaySleep,
      });
      assert.equal(steady.state, STATE_UP_TO_DATE);
      assert.equal(steady.pobToolsUpdateStatus, "up_to_date");
      assert.equal(
        seenUrls.some((u) => u.endsWith(".zip")),
        false,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
