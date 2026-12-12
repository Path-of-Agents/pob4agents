// SPDX-License-Identifier: GPL-3.0-only
// Offline HTTP & archive self-test suite for pack-engine-bundles.mjs.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  loadEngineUpstreamConfig,
  packEngineFromCommit,
  validateUpstreamEngineRef,
} from "./pack-engine-archive.mjs";
import {
  fetchBufferWithRetry,
  POBTOOLS_META_FILENAME,
  parseSlimManifest,
  readPobToolsPublicKeys,
  sha1Hex,
  sha256Hex,
  UPSTREAM_PIN_FILENAME,
  verifyP256Signature,
  verifyPobSha1,
} from "./pack-engine-upstream.mjs";
import { extractZipEntriesSafe, writeReproducibleZip } from "./release-pack.mjs";

function buildZipFixture(stageDir, outPath, files) {
  for (const [rel, text] of files) {
    const full = path.join(stageDir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, "utf8");
  }
  writeReproducibleZip(outPath, stageDir);
  return fs.readFileSync(outPath);
}

async function expectReject(fn, substr, label) {
  try {
    await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes(substr)) {
      return;
    }
    throw new Error(`Self-test (${label}): unexpected error: ${msg}`);
  }
  throw new Error(`Self-test (${label}): expected rejection containing '${substr}'`);
}

async function withLocalServer(handler, fn) {
  const sockets = new Set();
  const server = http.createServer(handler);
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(baseUrl);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((r) => server.close(() => r()));
  }
}

async function runUpstreamHttpSelfTest(tmp, pubHex, privateKey, deps) {
  const sign = (buf) =>
    crypto.sign("sha256", buf, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("hex");
  const appZipBytes = buildZipFixture(path.join(tmp, "http-app"), path.join(tmp, "http-app.zip"), [
    ["Data/bridge/bridge.lua", "-- bridge\n"],
  ]);
  const specialAsset = "PobTools+Update(1)[zh].zip";
  const encodedAsset = encodeURIComponent(specialAsset);
  const appManifestBuf = Buffer.from(
    JSON.stringify({
      tag: "v1.2.3",
      line: "app",
      version: "1.2.3",
      dataTag: "data-missing-404",
      assets: [{ name: specialAsset, sha256: sha256Hex(appZipBytes) }],
    }),
    "utf8",
  );
  let notFoundHits = 0;
  let encodedAssetHits = 0;
  await withLocalServer(
    (req, res) => {
      const u = req.url ?? "/";
      if (u === "/always-404") {
        notFoundHits += 1;
        res.writeHead(404);
        res.end("nope");
        return;
      }
      if (u === "/releases/latest") {
        res.writeHead(302, { Location: "/releases/tag/v1.2.3" });
        res.end();
        return;
      }
      if (u === "/releases/download/v1.2.3/PobTools-manifest-v1.2.3.json") {
        res.writeHead(200);
        res.end(appManifestBuf);
        return;
      }
      if (u === "/releases/download/v1.2.3/PobTools-manifest-v1.2.3.json.sig") {
        res.writeHead(200);
        res.end(sign(appManifestBuf));
        return;
      }
      if (u === `/releases/download/v1.2.3/${encodedAsset}`) {
        encodedAssetHits += 1;
        res.writeHead(200);
        res.end(appZipBytes);
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      await expectReject(
        () => fetchBufferWithRetry(`${baseUrl}/always-404`, { maxAttempts: 4, timeoutMs: 5_000 }),
        "HTTP 404",
        "non-retryable 404",
      );
      if (notFoundHits !== 1) {
        throw new Error(`Self-test: non-retryable 404 retried (hits=${notFoundHits}, expected 1)`);
      }
      const res = await deps.packZhPackFromUpstream(
        path.join(tmp, "http-zh-out.zip"),
        deps.maxBytes,
        {
          latestUrl: `${baseUrl}/releases/latest`,
          downloadBase: `${baseUrl}/releases/download`,
          publicKeys: [pubHex],
        },
      );
      if (encodedAssetHits !== 1 || res.tag !== "v1.2.3" || res.dataVersion !== null) {
        throw new Error("Self-test: URL-encoded asset or 404 dataTag fallback failed");
      }
    },
  );
}

async function runPobToolsDataAdvanceSelfTest(tmp, pubHex, privateKey, deps) {
  const sign = (buf) =>
    crypto.sign("sha256", buf, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("hex");
  const appZipBytes = buildZipFixture(path.join(tmp, "adv-app"), path.join(tmp, "adv-app.zip"), [
    ["Data/bridge/bridge.lua", "-- bridge\n"],
  ]);
  const makeData = (tag, minApp = "1.8.16") => {
    const zipBytes = buildZipFixture(
      path.join(tmp, `adv-${tag}`),
      path.join(tmp, `adv-${tag}.zip`),
      [
        ["Data/poe2/zh-rTW/ggpk_display.json", JSON.stringify({ tag })],
        ["Data/translations_version.json", JSON.stringify({ dataVersion: tag })],
      ],
    );
    const name = `PobTools-DataV2-${tag.slice(5)}.zip`;
    const manifestBuf = Buffer.from(
      JSON.stringify({
        schema: 1,
        tag,
        line: "data",
        minApp,
        assets: [{ name, sha256: sha256Hex(zipBytes) }],
      }),
      "utf8",
    );
    return { tag, name, zipBytes, manifestBuf, sig: sign(manifestBuf) };
  };
  const appBuf = Buffer.from(
    JSON.stringify({
      schema: 1,
      tag: "v1.8.16",
      line: "app",
      version: "1.8.16",
      dataTag: "data-28",
      assets: [{ name: "PobTools-update-1.8.16.zip", sha256: sha256Hex(appZipBytes) }],
    }),
    "utf8",
  );
  const d28 = makeData("data-28", "1.8.16");
  const d29Ok = makeData("data-29", "1.8.16");
  const d29High = makeData("data-29", "1.9.0");
  const d30Ok = makeData("data-30", "1.8.16");
  const baseRoutes = new Map([
    ["/releases/download/v1.8.16/PobTools-manifest-v1.8.16.json", { status: 200, body: appBuf }],
    [
      "/releases/download/v1.8.16/PobTools-manifest-v1.8.16.json.sig",
      { status: 200, body: Buffer.from(sign(appBuf), "utf8") },
    ],
    ["/releases/download/v1.8.16/PobTools-update-1.8.16.zip", { status: 200, body: appZipBytes }],
  ]);
  const routes = new Map();
  const seen = [];
  const reg = (fx, sig) => {
    const base = `/releases/download/${fx.tag}/PobTools-manifest-${fx.tag}.json`;
    routes.set(base, { status: 200, body: fx.manifestBuf });
    routes.set(`${base}.sig`, { status: 200, body: Buffer.from(sig ?? fx.sig, "utf8") });
    routes.set(`/releases/download/${fx.tag}/${fx.name}`, { status: 200, body: fx.zipBytes });
  };
  const d29Url = "/releases/download/data-29/PobTools-manifest-data-29.json";
  await withLocalServer(
    (req, res) => {
      const u = req.url ?? "/";
      seen.push(u);
      if (u === "/releases/latest") {
        res.writeHead(302, { Location: "/releases/tag/v1.8.16" });
        res.end();
        return;
      }
      const hit = routes.get(u) ?? baseRoutes.get(u);
      res.writeHead(hit ? hit.status : 404);
      res.end(hit ? hit.body : undefined);
    },
    async (baseUrl) => {
      const opts = {
        latestUrl: `${baseUrl}/releases/latest`,
        downloadBase: `${baseUrl}/releases/download`,
        publicKeys: [pubHex],
        maxAttempts: 1,
      };
      routes.clear();
      reg(d28);
      reg(d29Ok);
      const out29 = path.join(tmp, "zh-adv-29.zip");
      const r29 = await deps.packZhPackFromUpstream(out29, deps.maxBytes, opts);
      const verifyDir = path.join(tmp, "adv-verify-29");
      extractZipEntriesSafe(fs.readFileSync(out29), verifyDir, {});
      const meta = JSON.parse(
        fs.readFileSync(path.join(verifyDir, POBTOOLS_META_FILENAME), "utf8"),
      );
      if (r29.dataVersion !== "data-29" || meta.dataVersion !== "data-29") {
        throw new Error(
          `Self-test: expected data-29, got '${r29.dataVersion}'/'${meta.dataVersion}'`,
        );
      }
      // Explicit --zh-data-tag pin works & rejects incompatible minApp fail-closed.
      routes.clear();
      reg(d28);
      reg(d30Ok);
      const rPin = await deps.packZhPackFromUpstream(
        path.join(tmp, "zh-pin-30.zip"),
        deps.maxBytes,
        {
          ...opts,
          zhDataTag: "data-30",
        },
      );
      if (rPin.dataVersion !== "data-30") {
        throw new Error(
          `Self-test: explicit zhDataTag expected data-30, got '${rPin.dataVersion}'`,
        );
      }
      routes.clear();
      reg(d29High);
      await expectReject(
        () =>
          deps.packZhPackFromUpstream(path.join(tmp, "zh-pin-high.zip"), deps.maxBytes, {
            ...opts,
            zhDataTag: "data-29",
          }),
        "requires app >=",
        "explicit zhDataTag minApp guard",
      );

      routes.clear();
      seen.length = 0;
      reg(d28);
      reg(d29High);
      reg(d30Ok);
      const rMin = await deps.packZhPackFromUpstream(
        path.join(tmp, "zh-minapp.zip"),
        deps.maxBytes,
        opts,
      );
      if (rMin.dataVersion !== "data-28" || seen.some((u) => u.includes("data-30"))) {
        throw new Error("Self-test: minApp gate failed to stop at data-28");
      }
      routes.clear();
      reg(d28);
      reg(d29Ok, "0".repeat(128));
      await expectReject(
        () => deps.packZhPackFromUpstream(path.join(tmp, "zh-badsig.zip"), deps.maxBytes, opts),
        "ECDSA P-256 verification failed for data-29",
        "bad sig",
      );
      routes.clear();
      reg(d28);
      routes.set(d29Url, { status: 200, body: d28.manifestBuf });
      routes.set(`${d29Url}.sig`, { status: 200, body: Buffer.from(d28.sig, "utf8") });
      await expectReject(
        () => deps.packZhPackFromUpstream(path.join(tmp, "zh-replay.zip"), deps.maxBytes, opts),
        "manifest identity mismatch for data-29",
        "replay tag mismatch",
      );
      routes.clear();
      reg(d28);
      routes.set(d29Url, { status: 503, body: Buffer.from("unavailable") });
      await expectReject(
        () => deps.packZhPackFromUpstream(path.join(tmp, "zh-503.zip"), deps.maxBytes, opts),
        "HTTP 503",
        "503 fail-closed",
      );
    },
  );
}

async function runCommitArchiveSelfTest(tmp, maxBytes) {
  const cfg = loadEngineUpstreamConfig();
  if (cfg.mode !== "commit" || !cfg.ref || !/^[0-9a-f]{40}$/i.test(cfg.ref)) {
    throw new Error(`Self-test: unexpected engine-upstream.json config: ${JSON.stringify(cfg)}`);
  }
  const badRefs = [
    "",
    "../secret",
    "-flag",
    "dev?x=1",
    "dev#frag",
    "dev branch",
    "a//b",
    "a/b.lock",
    ".hidden",
  ];
  for (const bad of badRefs) {
    await expectReject(
      () => Promise.resolve().then(() => validateUpstreamEngineRef(bad)),
      "Invalid upstream engine ref",
      `bad ref '${bad}'`,
    );
  }

  const ref = "dcfa74d121b8c4763270b2524bf000428176a774";
  const top = `PathOfBuilding-PoE2-${ref}`;
  const archiveZip = buildZipFixture(path.join(tmp, "gh-arc-stage"), path.join(tmp, "gh-arc.zip"), [
    [
      `${top}/manifest.xml`,
      '<?xml version="1.0"?><PoBVersion><Version number="0.25.0"/></PoBVersion>\n',
    ],
    [`${top}/src/Launch.lua`, "-- launch 1.0\n"],
    [`${top}/src/GameVersions.lua`, 'liveTargetVersion = "1.0"\n'],
    [`${top}/src/HeadlessWrapper.lua`, "-- headless\n"],
    [`${top}/src/Classes/PassiveTree.lua`, "-- passive tree\n"],
    [`${top}/src/Modules/Data.lua`, "-- data\n"],
    [`${top}/src/Data/Bases/sword.lua`, "-- sword\n"],
    [`${top}/src/TreeData/0_5/tree.lua`, "return { v = '0_5' }\n"],
    [`${top}/src/TreeData/1_0/tree.lua`, "return { v = '1_0' }\n"],
    [`${top}/src/TreeData/legion/tree-legion.lua`, "return {}\n"],
    [`${top}/src/Assets/icon.png`, "PNGDATA"],
    [`${top}/src/Export/export.lua`, "-- excluded export\n"],
    [`${top}/src/TreeData/1_0/bg.dds.zst`, "DDSZST"],
    [`${top}/src/TreeData/1_0/tree.json`, "{}"],
    [`${top}/src/Data/TimelessJewelData/LethalPride.zip`, "PKZIP"],
    [`${top}/runtime/lua51.dll`, "MZ51"],
    [`${top}/runtime/zlib1.dll`, "MZZL"],
    [`${top}/runtime/lua-utf8.dll`, "MZUT"],
    [`${top}/runtime/vcruntime140.dll`, "MZVC"],
    [`${top}/runtime/msvcp140.dll`, "MZMS"],
    [`${top}/runtime/SimpleGraphic.dll`, "MZSG"],
    [`${top}/runtime/Update.exe`, "MZUP"],
    [`${top}/runtime/lua/dkjson.lua`, "return {}\n"],
    [`${top}/runtime/lua/xml.lua`, "return {}\n"],
    [`${top}/runtime/lua/sha1/init.lua`, "return {}\n"],
  ]);

  await withLocalServer(
    (req, res) => {
      if (req.url === `/zip/${ref}`) {
        res.writeHead(200);
        res.end(archiveZip);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    },
    async (baseUrl) => {
      const outZip = path.join(tmp, "commit-engine.zip");
      const res = await packEngineFromCommit(ref, outZip, maxBytes, {
        archiveBaseUrl: `${baseUrl}/zip`,
        branch: "dev",
        maxAttempts: 1,
      });
      if (res.version !== "0.25.0+dev.dcfa74d121b8" || res.latestTreeVersion !== "1_0") {
        throw new Error(`Self-test: unexpected commit pack result: ${JSON.stringify(res)}`);
      }
      const verifyDir = path.join(tmp, "commit-verify");
      const extracted = extractZipEntriesSafe(fs.readFileSync(outZip), verifyDir, {});
      const mustHave = [
        "PoE2/manifest.xml",
        `PoE2/${UPSTREAM_PIN_FILENAME}`,
        "PoE2/Launch.lua",
        "PoE2/GameVersions.lua",
        "PoE2/TreeData/1_0/tree.lua",
        "PoE2/TreeData/legion/tree-legion.lua",
        "PoE2/lua51.dll",
        "PoE2/zlib1.dll",
        "PoE2/lua/dkjson.lua",
        "PoE2/lua/sha1/init.lua",
      ];
      for (const rel of mustHave) {
        if (!extracted.has(rel)) {
          throw new Error(`Self-test: commit bundle missing '${rel}'`);
        }
      }
      const mustNotHave = [
        "PoE2/Assets/icon.png",
        "PoE2/Export/export.lua",
        "PoE2/TreeData/1_0/bg.dds.zst",
        "PoE2/TreeData/1_0/tree.json",
        "PoE2/Data/TimelessJewelData/LethalPride.zip",
        "PoE2/SimpleGraphic.dll",
        "PoE2/Update.exe",
      ];
      for (const rel of mustNotHave) {
        if (extracted.has(rel)) {
          throw new Error(`Self-test: commit bundle leaked excluded file '${rel}'`);
        }
      }
      const manifestXml = fs.readFileSync(path.join(verifyDir, "PoE2", "manifest.xml"), "utf8");
      const parsed = parseSlimManifest(manifestXml);
      if (parsed.version !== "0.25.0+dev.dcfa74d121b8" || parsed.branch !== "dev") {
        throw new Error(`Self-test: synthesized manifest header mismatch: ${parsed.version}`);
      }
      if (/name="lua\/dkjson\.lua"[^>]*runtime="win32"/.test(manifestXml)) {
        throw new Error("Self-test: lua/dkjson.lua must not be tagged runtime='win32'");
      }
      if (!/name="lua51\.dll"[^>]*runtime="win32"/.test(manifestXml)) {
        throw new Error("Self-test: lua51.dll must be tagged runtime='win32'");
      }
      for (const entry of parsed.files) {
        const diskPath = path.join(verifyDir, "PoE2", ...entry.localRel.split("/"));
        if (!fs.existsSync(diskPath) || !verifyPobSha1(fs.readFileSync(diskPath), entry.sha1)) {
          throw new Error(`Self-test: synthesized manifest SHA-1 mismatch for '${entry.localRel}'`);
        }
      }
      const pin = JSON.parse(
        fs.readFileSync(path.join(verifyDir, "PoE2", UPSTREAM_PIN_FILENAME), "utf8"),
      );
      if (
        pin.schemaVersion !== 1 ||
        pin.source !== "pob4agents-archive" ||
        pin.upstreamRef !== ref ||
        pin.upstreamBranch !== "dev" ||
        pin.baseManifestVersion !== "0.25.0" ||
        pin.latestTreeVersion !== "1_0"
      ) {
        throw new Error(`Self-test: unexpected pin metadata: ${JSON.stringify(pin)}`);
      }
      const tinyOut = path.join(tmp, "commit-tiny.zip");
      await expectReject(
        () =>
          packEngineFromCommit(ref, tinyOut, 64, {
            archiveBaseUrl: `${baseUrl}/zip`,
            maxAttempts: 1,
          }),
        "exceeds size cap",
        "commit 50 MiB cap",
      );
      if (fs.existsSync(tinyOut)) {
        throw new Error("Self-test: oversized commit zip was not cleaned up");
      }
    },
  );
}

export async function runPackEngineSelfTests(deps) {
  const keys = readPobToolsPublicKeys();
  if (keys.length < 2) {
    throw new Error("Self-test: expected pinned PobTools-zh P-256 public keys");
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const pubHex = Buffer.concat([
    Buffer.from(String(jwk.x), "base64url"),
    Buffer.from(String(jwk.y), "base64url"),
  ]).toString("hex");
  const sample = Buffer.from('{"tag":"v1.0.0","line":"app"}', "utf8");
  const sigHex = crypto
    .sign("sha256", sample, { key: privateKey, dsaEncoding: "ieee-p1363" })
    .toString("hex");
  if (!verifyP256Signature(sample, sigHex, [pubHex])) {
    throw new Error("Self-test: valid ECDSA P-256 signature rejected");
  }
  if (verifyP256Signature(Buffer.concat([sample, Buffer.from("x")]), sigHex, [pubHex])) {
    throw new Error("Self-test: tampered ECDSA P-256 payload accepted");
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-pack-bundles-selftest-"));
  try {
    const engSrc = path.join(tmp, "eng-src", "PoE2");
    const zhSrc = path.join(tmp, "zh-src");
    const outDir = path.join(tmp, "out");
    fs.mkdirSync(engSrc, { recursive: true });
    const launch = "-- launch\n";
    const dll = "MZ";
    const manifestXml = `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="0.25.0" branch="master" platform="win32"/>
  <Source part="program" url="https://example.invalid/{branch}/src/"/>
  <File name="Launch.lua" part="program" sha1="${sha1Hex(Buffer.from(launch))}"/>
  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1Hex(Buffer.from(dll))}"/>
  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1Hex(Buffer.from(dll))}"/>
</PoBVersion>\n`;
    fs.writeFileSync(path.join(engSrc, "manifest.xml"), manifestXml, "utf8");
    fs.writeFileSync(path.join(engSrc, "Launch.lua"), launch, "utf8");
    fs.writeFileSync(path.join(engSrc, "lua51.dll"), dll, "utf8");
    fs.writeFileSync(path.join(engSrc, "zlib1.dll"), dll, "utf8");

    fs.mkdirSync(path.join(zhSrc, "Data", "bridge"), { recursive: true });
    fs.mkdirSync(path.join(zhSrc, "Data", "poe2", "zh-rCN"), { recursive: true });
    fs.writeFileSync(path.join(zhSrc, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
    fs.writeFileSync(path.join(zhSrc, "Data", "poe2", "zh-rCN", "stat.lua"), "-- zh\n", "utf8");
    fs.writeFileSync(
      path.join(zhSrc, POBTOOLS_META_FILENAME),
      `${JSON.stringify({ pobToolsVersion: "1.0.0", pobToolsTag: "v1.0.0" })}\n`,
      "utf8",
    );

    const engZip = path.join(outDir, deps.engineBundleName);
    const zhZip = path.join(outDir, deps.zhPackBundleName);
    await deps.packEngineFromDir(engSrc, engZip, deps.maxBytes);
    await deps.packZhPackFromDir(zhSrc, zhZip, deps.maxBytes);
    const probs = deps.bundleProblems(outDir);
    if (probs.length > 0) {
      throw new Error(`Self-test: bundleProblems failed: ${probs.join("; ")}`);
    }
    const emptyOut = path.join(tmp, "empty-out");
    fs.mkdirSync(emptyOut, { recursive: true });
    if (deps.bundleProblems(emptyOut).length !== 2) {
      throw new Error("Self-test: bundleProblems silently skipped missing bundles");
    }
    await expectReject(
      () => deps.packZhPackFromDir(path.join(tmp, "no-zh"), path.join(tmp, "z.zip"), deps.maxBytes),
      "Missing zh-pack source",
      "missing source dir",
    );
    const tinyZip = path.join(tmp, "tiny.zip");
    await expectReject(() => deps.packEngineFromDir(engSrc, tinyZip, 64), "Top-", "50 MiB cap");
    if (fs.existsSync(tinyZip)) {
      throw new Error("Self-test: oversized zip was not cleaned up");
    }
    fs.writeFileSync(path.join(engSrc, "Launch.lua"), "-- tampered\n", "utf8");
    await expectReject(
      () => deps.packEngineFromDir(engSrc, path.join(tmp, "bad.zip"), deps.maxBytes),
      "SHA-1 mismatch",
      "SHA-1 check",
    );
    await runUpstreamHttpSelfTest(tmp, pubHex, privateKey, deps);
    await runPobToolsDataAdvanceSelfTest(tmp, pubHex, privateKey, deps);
    await runCommitArchiveSelfTest(tmp, deps.maxBytes);
    process.stdout.write(
      "pack-engine-bundles self-test passed (commit-archive+pin+manifest, engine+zh pack, P-256 sig, SHA-1 guard, 50 MiB cap, 404/encoding/dataTag advance+pin).\n",
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
