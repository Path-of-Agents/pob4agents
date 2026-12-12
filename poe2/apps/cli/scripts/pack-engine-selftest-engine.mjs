// SPDX-License-Identifier: GPL-3.0-only
// Offline HTTP self-tests for commit-archive and legacy manifest.xml engine packing.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  loadEngineUpstreamConfig,
  packEngineFromCommit,
  validateUpstreamEngineRef,
} from "./pack-engine-archive.mjs";
import {
  parseSlimManifest,
  sha1Hex,
  UPSTREAM_PIN_FILENAME,
  verifyPobSha1,
} from "./pack-engine-upstream.mjs";
import { extractZipEntriesSafe, writeReproducibleZip } from "./release-pack.mjs";

export function buildZipFixture(stageDir, outPath, files) {
  for (const [rel, text] of files) {
    const full = path.join(stageDir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, "utf8");
  }
  writeReproducibleZip(outPath, stageDir);
  return fs.readFileSync(outPath);
}

export async function expectReject(fn, substr, label) {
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

export async function withLocalServer(handler, fn) {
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

export async function runCommitArchiveSelfTest(tmp, maxBytes) {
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

export async function runManifestModeEngineSelfTest(tmp, deps) {
  const launch = "-- manifest launch\n";
  const tree = "return { v = '0_5' }\n";
  const dll = "MZ";
  let tamperLaunch = false;
  const seen = [];
  let manifestXml = "";
  await withLocalServer(
    (req, res) => {
      const u = req.url ?? "/";
      seen.push(u);
      if (u === "/master/manifest.xml") {
        res.writeHead(200);
        res.end(manifestXml);
        return;
      }
      if (u === "/master/src/Launch.lua") {
        res.writeHead(200);
        res.end(tamperLaunch ? "-- tampered\n" : launch);
        return;
      }
      if (u === "/master/src/TreeData/0_5/tree.lua") {
        res.writeHead(200);
        res.end(tree);
        return;
      }
      if (u === "/master/runtime/lua51.dll" || u === "/master/runtime/zlib1.dll") {
        res.writeHead(200);
        res.end(dll);
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      manifestXml = `<?xml version="1.0" encoding="UTF-8"?>
<PoBVersion>
  <Version number="0.25.0" branch="master" platform="win32"/>
  <Source part="program" url="${baseUrl}/{branch}/src/"/>
  <Source part="runtime" platform="win32" url="${baseUrl}/{branch}/runtime/"/>
  <File name="Launch.lua" part="program" sha1="${sha1Hex(Buffer.from(launch))}"/>
  <File name="TreeData/0_5/tree.lua" part="program" sha1="${sha1Hex(Buffer.from(tree))}"/>
  <File name="Assets/ignored.png" part="program" sha1="${sha1Hex(Buffer.from("PNG"))}"/>
  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1Hex(Buffer.from(dll))}"/>
  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1Hex(Buffer.from(dll))}"/>
</PoBVersion>\n`;
      const outZip = path.join(tmp, "manifest-engine.zip");
      const res = await deps.packEngineFromUpstream(outZip, deps.maxBytes, 4, {
        manifestUrl: `${baseUrl}/master/manifest.xml`,
        maxAttempts: 1,
      });
      if (res.version !== "0.25.0" || res.fileCount !== 5) {
        throw new Error(`Self-test: unexpected manifest mode result: ${JSON.stringify(res)}`);
      }
      if (seen.some((u) => u.includes("ignored.png"))) {
        throw new Error("Self-test: manifest mode downloaded non-slim Assets/ignored.png");
      }
      const verifyDir = path.join(tmp, "manifest-verify");
      const extracted = extractZipEntriesSafe(fs.readFileSync(outZip), verifyDir, {});
      if (!extracted.has("PoE2/Launch.lua") || !extracted.has("PoE2/TreeData/0_5/tree.lua")) {
        throw new Error("Self-test: manifest mode bundle missing expected slim files");
      }
      tamperLaunch = true;
      await expectReject(
        () =>
          deps.packEngineFromUpstream(path.join(tmp, "manifest-bad.zip"), deps.maxBytes, 4, {
            manifestUrl: `${baseUrl}/master/manifest.xml`,
            maxAttempts: 1,
          }),
        "Upstream SHA-1 mismatch",
        "manifest mode SHA-1 guard",
      );
    },
  );
}
