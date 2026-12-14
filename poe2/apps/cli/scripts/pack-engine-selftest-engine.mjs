// SPDX-License-Identifier: GPL-3.0-only
// Offline HTTP self-tests for commit-archive and legacy manifest.xml engine packing.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  inspectLegacy05TreeContamination,
  LEGACY_05_TREE_REL,
  loadEngineUpstreamConfig,
  packEngineFromCommit,
  validateUpstreamEngineRef,
} from "./pack-engine-archive.mjs";
import {
  parseSlimManifest,
  sha1Hex,
  sha256Hex,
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
    [`${top}/src/Data/CharacterSkillDisplayMods.lua`, "return {}\n"],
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
        "PoE2/Data/CharacterSkillDisplayMods.lua",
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
  await runLegacy05TreeContaminationSelfTest(tmp, maxBytes);
}

function buildSyntheticTreeLua({ startId, count, ascendancies, keystones }) {
  const lines = ["return {", "	nodes={"];
  for (let i = 0; i < count; i += 1) {
    const id = startId + i;
    const extra = [];
    if (i < ascendancies.length) {
      extra.push(`			ascendancyName="${ascendancies[i]}",`);
    }
    if (i < keystones.length) {
      extra.push(`			isKeystone=true,`);
      extra.push(`			name="${keystones[i]}",`);
    } else {
      extra.push(`			name="Node ${id}",`);
    }
    lines.push(`		[${id}]={`, ...extra, "		},");
  }
  lines.push("	},", "}", "");
  return lines.join("\n");
}

function assertSyntheticLegacy05Detections(clean05Text, tree10Text, contaminated05Text) {
  const cleanWithSiblings = [
    "return {",
    "\tgroups={",
    "\t\t[1]={",
    "\t\t\tnodes={[1]=1000},",
    "\t\t},",
    "\t},",
    clean05Text.replace(/^return \{\r?\n/, "").replace(/\r?\n\}\r?\n?$/, ""),
    "\tskillOverrides={",
    "\t\t[19007]={",
    '\t\t\tascendancyName="Assassin",',
    "\t\t\tisKeystone=true,",
    '\t\t\tname="Arcane Archery",',
    "\t\t},",
    "\t\t[19008]={",
    '\t\t\tascendancyName="Infiltrator",',
    "\t\t\tisKeystone=true,",
    '\t\t\tname="Embrace the Night",',
    "\t\t},",
    "\t},",
    "}",
    "",
  ].join("\r\n");
  const siblingReport = inspectLegacy05TreeContamination(cleanWithSiblings, tree10Text);
  if (siblingReport.contaminated || siblingReport.nodeCount !== 120) {
    throw new Error(
      `Self-test: nodes block scanner leaked groups/skillOverrides entries: ${JSON.stringify(siblingReport)}`,
    );
  }
  if (inspectLegacy05TreeContamination(clean05Text, tree10Text).contaminated) {
    throw new Error("Self-test: clean synthetic 0_5 tree falsely flagged as contaminated");
  }
  const contamReport = inspectLegacy05TreeContamination(contaminated05Text, tree10Text);
  if (!contamReport.contaminated || contamReport.reasons.length < 3) {
    throw new Error(
      `Self-test: expected 3 contamination signals, got ${JSON.stringify(contamReport)}`,
    );
  }
}

async function runLegacy05TreeContaminationSelfTest(tmp, maxBytes) {
  const clean05Text = buildSyntheticTreeLua({
    startId: 1000,
    count: 120,
    ascendancies: ["Amazon", "Deadeye", "Invoker"],
    keystones: ["Dance with Death", "Chaos Inoculation"],
  });
  const tree10Text = buildSyntheticTreeLua({
    startId: 2000,
    count: 120,
    ascendancies: ["Assassin", "Infiltrator", "Knight", "Master at Arms"],
    keystones: ["Arcane Archery", "Embrace the Night", "Indomitable Will"],
  });
  const contaminated05Text = buildSyntheticTreeLua({
    startId: 2000,
    count: 120,
    ascendancies: ["Assassin", "Infiltrator", "Knight"],
    keystones: ["Arcane Archery", "Embrace the Night"],
  });
  assertSyntheticLegacy05Detections(clean05Text, tree10Text, contaminated05Text);

  const cleanBuf = Buffer.from(clean05Text, "utf8");
  const cleanSha1 = sha1Hex(cleanBuf);
  const cleanSha256 = sha256Hex(cleanBuf);
  const contamBuf = Buffer.from(contaminated05Text, "utf8");

  const refBad = "dcfa74d121b8c4763270b2524bf000428176a774";
  const refClean = "63297b17c6e29e346ce0db3cccc4a8b1691f0991";
  const makeArchive = (stageName, ref, tree05Body) => {
    const top = `PathOfBuilding-PoE2-${ref}`;
    return buildZipFixture(path.join(tmp, stageName), path.join(tmp, `${stageName}.zip`), [
      [
        `${top}/manifest.xml`,
        '<?xml version="1.0"?><PoBVersion><Version number="0.25.0"/></PoBVersion>\n',
      ],
      [`${top}/src/Launch.lua`, "-- launch\n"],
      [`${top}/src/${LEGACY_05_TREE_REL}`, tree05Body],
      [`${top}/src/TreeData/1_0/tree.lua`, tree10Text],
      [`${top}/runtime/lua51.dll`, "MZ51"],
      [`${top}/runtime/zlib1.dll`, "MZZL"],
    ]);
  };
  const badArc = makeArchive("arc-2741-bad", refBad, contaminated05Text);
  const cleanArc = makeArchive("arc-2741-clean", refClean, clean05Text);

  let cleanFetchHits = 0;
  let serveTampered = false;
  let serveStillContaminated = false;
  await withLocalServer(
    (req, res) => {
      if (req.url === `/zip/${refBad}`) {
        res.writeHead(200);
        res.end(badArc);
        return;
      }
      if (req.url === `/zip/${refClean}`) {
        res.writeHead(200);
        res.end(cleanArc);
        return;
      }
      if (req.url === "/clean-05/tree.lua") {
        cleanFetchHits += 1;
        res.writeHead(200);
        if (serveStillContaminated) {
          res.end(contamBuf);
        } else if (serveTampered) {
          res.end(Buffer.from("-- tampered 0_5 tree\n", "utf8"));
        } else {
          res.end(cleanBuf);
        }
        return;
      }
      res.writeHead(404);
      res.end("not found");
    },
    async (baseUrl) => {
      // 1. Contaminated archive auto-heals from pinned clean 0_5 tree and updates manifest.xml SHA-1.
      const healedZip = path.join(tmp, "healed-2741.zip");
      const healed = await packEngineFromCommit(refBad, healedZip, maxBytes, {
        archiveBaseUrl: `${baseUrl}/zip`,
        branch: "dev",
        maxAttempts: 1,
        legacy05TreeUrl: `${baseUrl}/clean-05/tree.lua`,
        legacy05TreeExpectedSha1: cleanSha1,
        legacy05TreeExpectedSha256: cleanSha256,
      });
      if (!healed.legacy05TreeRestored || cleanFetchHits !== 1) {
        throw new Error(
          `Self-test: expected legacy05TreeRestored=true with 1 fetch, got ${JSON.stringify(healed)} hits=${cleanFetchHits}`,
        );
      }
      const verifyDir = path.join(tmp, "healed-2741-verify");
      extractZipEntriesSafe(fs.readFileSync(healedZip), verifyDir, {});
      const diskTree = fs.readFileSync(
        path.join(verifyDir, "PoE2", ...LEGACY_05_TREE_REL.split("/")),
        "utf8",
      );
      if (diskTree !== clean05Text) {
        throw new Error("Self-test: healed zip did not contain clean 0_5/tree.lua bytes");
      }
      const parsed = parseSlimManifest(
        fs.readFileSync(path.join(verifyDir, "PoE2", "manifest.xml"), "utf8"),
      );
      const entry05 = parsed.files.find((e) => e.localRel === LEGACY_05_TREE_REL);
      if (!entry05 || entry05.sha1 !== cleanSha1) {
        throw new Error(
          `Self-test: healed manifest SHA-1 mismatch for 0_5/tree.lua: ${JSON.stringify(entry05)}`,
        );
      }

      // 2. Hash mismatch on recovery payload must fail closed.
      serveTampered = true;
      const tamperedZip = path.join(tmp, "tampered-2741.zip");
      await expectReject(
        () =>
          packEngineFromCommit(refBad, tamperedZip, maxBytes, {
            archiveBaseUrl: `${baseUrl}/zip`,
            branch: "dev",
            maxAttempts: 1,
            legacy05TreeUrl: `${baseUrl}/clean-05/tree.lua`,
            legacy05TreeExpectedSha1: cleanSha1,
            legacy05TreeExpectedSha256: cleanSha256,
          }),
        "hash mismatch",
        "legacy 0_5 tree hash verification",
      );
      if (fs.existsSync(tamperedZip)) {
        throw new Error("Self-test: tampered 0_5 tree zip should not exist");
      }
      serveTampered = false;

      // 3. Hard post-restore assertion refuses packing even if expected hashes point to contaminated bytes.
      serveStillContaminated = true;
      await expectReject(
        () =>
          packEngineFromCommit(refBad, path.join(tmp, "still-bad-2741.zip"), maxBytes, {
            archiveBaseUrl: `${baseUrl}/zip`,
            branch: "dev",
            maxAttempts: 1,
            legacy05TreeUrl: `${baseUrl}/clean-05/tree.lua`,
            legacy05TreeExpectedSha1: sha1Hex(contamBuf),
            legacy05TreeExpectedSha256: sha256Hex(contamBuf),
          }),
        "Refusing to pack contaminated",
        "hard contamination assertion",
      );
      serveStillContaminated = false;

      // 4. Already-clean archive auto-retires with ZERO fallback HTTP requests.
      const hitsBeforeClean = cleanFetchHits;
      const cleanOut = path.join(tmp, "clean-2741.zip");
      const cleanRes = await packEngineFromCommit(refClean, cleanOut, maxBytes, {
        archiveBaseUrl: `${baseUrl}/zip`,
        branch: "dev",
        maxAttempts: 1,
        legacy05TreeUrl: `${baseUrl}/clean-05/tree.lua`,
        legacy05TreeExpectedSha1: cleanSha1,
        legacy05TreeExpectedSha256: cleanSha256,
      });
      if (cleanRes.legacy05TreeRestored !== false || cleanFetchHits !== hitsBeforeClean) {
        throw new Error(
          `Self-test: clean 0_5 tree must auto-retire with 0 fetches, got restored=${cleanRes.legacy05TreeRestored} deltaHits=${cleanFetchHits - hitsBeforeClean}`,
        );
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
