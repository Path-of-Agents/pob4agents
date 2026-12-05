// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import {
  buildManifestFileUrl,
  hasIncompleteLocalSlimFiles,
  parsePobManifest,
} from "../src/engine/manifest.js";
import { saveUpdateState } from "../src/engine/state.js";
import {
  checkAndApplyUpdates,
  type HttpFetcher,
  POB2_MANIFEST_URL,
  STATE_UP_TO_DATE,
  STATE_UPDATED,
} from "../src/index.js";

function sha1(text: string): string {
  return crypto.createHash("sha1").update(text, "utf8").digest("hex");
}

function buildMultiTreeManifestXml(
  baseUrl: string,
  entries: ReadonlyArray<{
    readonly name: string;
    readonly part: string;
    readonly content: string;
  }>,
): string {
  const fileTags = entries
    .map((e) => `  <File name="${e.name}" part="${e.part}" sha1="${sha1(e.content)}" />`)
    .join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    '  <Version number="0.23.1" branch="master" platform="win32" />',
    `  <Source part="program" url="${baseUrl}/{branch}/src/" />`,
    `  <Source part="tree" url="${baseUrl}/{branch}/src/" />`,
    `  <Source part="runtime" platform="win32" url="${baseUrl}/{branch}/runtime/" />`,
    fileTags,
    "</PoBVersion>",
    "",
  ].join("\n");
}

function seedEtagState(rtDir: string, engDir: string, etag: string): void {
  saveUpdateState(
    {
      game: "poe2",
      state: STATE_UP_TO_DATE,
      localPobVersion: "0.23.1",
      remotePobVersion: "0.23.1",
      checkedAt: Date.now() / 1000,
      engineDir: engDir,
      networkError: null,
      userHint: null,
      pobManifestEtag: etag,
    },
    rtDir,
    {},
  );
}

function runGithubUpdateCheck(engDir: string, rtDir: string, fetcher: HttpFetcher) {
  return checkAndApplyUpdates({
    engineDir: engDir,
    runtimeDir: rtDir,
    source: "github",
    platform: "win32",
    env: {},
    fetcher,
    rawDirectProbe: false,
    requireSignature: false,
  });
}

describe("@pob4agents/updater slim TreeData manifest & incremental healing", () => {
  it("retains every TreeData/<ver>/tree.lua version while stripping tree.json and textures in slim mode", () => {
    const manifestXml = buildMultiTreeManifestXml("https://example.invalid", [
      { name: "Launch.lua", part: "program", content: "-- launch\n" },
      { name: "GameVersions.lua", part: "program", content: "-- versions\n" },
      { name: "TreeData/0_1/tree.lua", part: "tree", content: "return { v = '0_1' }\n" },
      { name: "TreeData/0_1/tree.json", part: "tree", content: "{}" },
      { name: "TreeData/0_1/skills_128.dds.zst", part: "tree", content: "dds" },
      { name: "TreeData/0_2/tree.lua", part: "tree", content: "return { v = '0_2' }\n" },
      { name: "TreeData/0_3/tree.lua", part: "tree", content: "return { v = '0_3' }\n" },
      { name: "TreeData/0_4/tree.lua", part: "tree", content: "return { v = '0_4' }\n" },
      { name: "TreeData/0_5/tree.lua", part: "tree", content: "return { v = '0_5' }\n" },
      { name: "TreeData/0_5/tree.json", part: "tree", content: "{}" },
      { name: "TreeData/legion/tree-legion.lua", part: "tree", content: "return {}\n" },
      { name: "Assets/ring.png", part: "program", content: "png" },
      { name: "SimpleGraphic/SimpleGraphic.dll", part: "program", content: "dll" },
    ]);

    const parsed = parsePobManifest(manifestXml, { includeWin32Runtime: false, slim: true });
    const kept = Object.keys(parsed.files).sort();

    assert.deepEqual(kept, [
      "GameVersions.lua",
      "Launch.lua",
      "TreeData/0_1/tree.lua",
      "TreeData/0_2/tree.lua",
      "TreeData/0_3/tree.lua",
      "TreeData/0_4/tree.lua",
      "TreeData/0_5/tree.lua",
      "TreeData/legion/tree-legion.lua",
    ]);
  });

  it("bypasses cached ETag 304 to heal missing legacy TreeData files on existing slim engines", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-heal-slim-trees-"));
    try {
      const rtDir = path.join(tmp, "runtime");
      const engDir = path.join(rtDir, "engine");
      const poe2Dir = path.join(engDir, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_4"), { recursive: true });
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_5"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });

      const files = [
        { name: "Launch.lua", part: "program", content: "-- launch 0.23.1\n" },
        { name: "lua51.dll", part: "runtime", content: "MZ-lua51" },
        { name: "zlib1.dll", part: "runtime", content: "MZ-zlib1" },
        { name: "TreeData/0_1/tree.lua", part: "tree", content: "return { v = '0_1' }\n" },
        { name: "TreeData/0_3/tree.lua", part: "tree", content: "return { v = '0_3' }\n" },
        { name: "TreeData/0_4/tree.lua", part: "tree", content: "return { v = '0_4' }\n" },
        { name: "TreeData/0_5/tree.lua", part: "tree", content: "return { v = '0_5' }\n" },
      ] as const;

      const baseUrl = "https://example.invalid/pob2";
      const manifestXml = buildMultiTreeManifestXml(baseUrl, files);

      // Simulate an already-installed 0.1.3/0.1.4 slim engine: manifest lists 0_1..0_5,
      // but only 0_4 and 0_5 exist on disk and update_state has a cached ETag.
      fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), manifestXml, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), files[0].content, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), files[1].content, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), files[2].content, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "TreeData", "0_4", "tree.lua"), files[5].content, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "TreeData", "0_5", "tree.lua"), files[6].content, "utf8");
      fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

      saveUpdateState(
        {
          game: "poe2",
          state: STATE_UP_TO_DATE,
          localPobVersion: "0.23.1",
          remotePobVersion: "0.23.1",
          checkedAt: Date.now() / 1000,
          engineDir: engDir,
          networkError: null,
          userHint: null,
          pobManifestEtag: '"etag-0231"',
        },
        rtDir,
        {},
      );

      const contentByUrl = new Map<string, string>();
      for (const f of files) {
        const prefix =
          f.part === "runtime" ? `${baseUrl}/master/runtime/` : `${baseUrl}/master/src/`;
        contentByUrl.set(`${prefix}${f.name}`, f.content);
      }

      const seenIfNoneMatch: Array<string | undefined> = [];
      const downloadedUrls: string[] = [];
      const fetcher: HttpFetcher = async (url, init) => {
        if (url === POB2_MANIFEST_URL) {
          const inm = init?.headers?.["If-None-Match"];
          seenIfNoneMatch.push(inm);
          if (inm === '"etag-0231"') {
            return { status: 304, url, headers: { etag: '"etag-0231"' }, body: new Uint8Array() };
          }
          return {
            status: 200,
            url,
            headers: { etag: '"etag-0231"' },
            body: Buffer.from(manifestXml, "utf8"),
          };
        }
        if (url === `${POB2_MANIFEST_URL}.sig`) {
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        }
        downloadedUrls.push(url);
        const body = contentByUrl.get(url);
        if (body !== undefined) {
          return { status: 200, url, headers: {}, body: Buffer.from(body, "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const healed = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        source: "github",
        platform: "win32",
        env: {},
        fetcher,
        rawDirectProbe: false,
        requireSignature: false,
      });

      assert.equal(healed.state, STATE_UPDATED);
      assert.equal(
        seenIfNoneMatch[0],
        undefined,
        "must bypass cached ETag when local slim files are missing",
      );
      assert.deepEqual(downloadedUrls.sort(), [
        `${baseUrl}/master/src/TreeData/0_1/tree.lua`,
        `${baseUrl}/master/src/TreeData/0_3/tree.lua`,
      ]);
      assert.equal(
        fs.readFileSync(path.join(poe2Dir, "TreeData", "0_1", "tree.lua"), "utf8"),
        files[3].content,
      );
      assert.equal(
        fs.readFileSync(path.join(poe2Dir, "TreeData", "0_3", "tree.lua"), "utf8"),
        files[4].content,
      );

      // Once all slim files exist on disk, the next check sends If-None-Match and stays 304 up_to_date.
      downloadedUrls.length = 0;
      const steady = await checkAndApplyUpdates({
        engineDir: engDir,
        runtimeDir: rtDir,
        source: "github",
        platform: "win32",
        env: {},
        fetcher,
        rawDirectProbe: false,
        requireSignature: false,
      });
      assert.equal(steady.state, STATE_UP_TO_DATE);
      assert.equal(seenIfNoneMatch[1], '"etag-0231"');
      assert.deepEqual(downloadedUrls, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("bypasses cached ETag 304 when local manifest.xml is missing or corrupt", async () => {
    for (const mode of ["missing", "corrupt"] as const) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `pob2-heal-manifest-${mode}-`));
      try {
        const rtDir = path.join(tmp, "runtime");
        const engDir = path.join(rtDir, "engine");
        const poe2Dir = path.join(engDir, "PoE2");
        fs.mkdirSync(poe2Dir, { recursive: true });
        fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });

        const files = [
          { name: "Launch.lua", part: "program", content: "-- launch 0.23.1\n" },
          { name: "lua51.dll", part: "runtime", content: "MZ-lua51" },
          { name: "zlib1.dll", part: "runtime", content: "MZ-zlib1" },
          { name: "TreeData/0_1/tree.lua", part: "tree", content: "return { v = '0_1' }\n" },
        ] as const;
        const baseUrl = "https://example.invalid/pob2";
        const manifestXml = buildMultiTreeManifestXml(baseUrl, files);

        fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), files[0].content, "utf8");
        fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), files[1].content, "utf8");
        fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), files[2].content, "utf8");
        fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
        if (mode === "corrupt") {
          fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), "<BrokenXml", "utf8");
        }

        saveUpdateState(
          {
            game: "poe2",
            state: STATE_UP_TO_DATE,
            localPobVersion: "0.23.1",
            remotePobVersion: "0.23.1",
            checkedAt: Date.now() / 1000,
            engineDir: engDir,
            networkError: null,
            userHint: null,
            pobManifestEtag: '"etag-stale"',
          },
          rtDir,
          {},
        );

        const seenInm: Array<string | undefined> = [];
        const fetcher: HttpFetcher = async (url, init) => {
          if (url === POB2_MANIFEST_URL) {
            seenInm.push(init?.headers?.["If-None-Match"]);
            return {
              status: 200,
              url,
              headers: { etag: '"etag-stale"' },
              body: Buffer.from(manifestXml, "utf8"),
            };
          }
          if (url === `${POB2_MANIFEST_URL}.sig`) {
            return { status: 404, url, headers: {}, body: new Uint8Array() };
          }
          if (url.endsWith("TreeData/0_1/tree.lua")) {
            return { status: 200, url, headers: {}, body: Buffer.from(files[3].content, "utf8") };
          }
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        };

        const healed = await checkAndApplyUpdates({
          engineDir: engDir,
          runtimeDir: rtDir,
          source: "github",
          platform: "win32",
          env: {},
          fetcher,
          rawDirectProbe: false,
          requireSignature: false,
        });
        assert.equal(healed.state, STATE_UPDATED, `expected ${mode} manifest.xml to heal`);
        assert.equal(seenInm[0], undefined, `must bypass ETag when manifest.xml is ${mode}`);
        assert.equal(
          fs.readFileSync(path.join(poe2Dir, "TreeData", "0_1", "tree.lua"), "utf8"),
          files[3].content,
        );
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it("repairs missing or corrupt manifest.xml when all payload files already match and resumes 304 ETag reuse", async () => {
    for (const mode of ["missing", "corrupt"] as const) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `pob2-repair-manifest-only-${mode}-`));
      try {
        const rtDir = path.join(tmp, "runtime");
        const engDir = path.join(rtDir, "engine");
        const poe2Dir = path.join(engDir, "PoE2");
        fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_1"), { recursive: true });
        fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });

        const files = [
          { name: "Launch.lua", part: "program", content: "-- launch 0.23.1\n" },
          { name: "lua51.dll", part: "runtime", content: "MZ-lua51" },
          { name: "zlib1.dll", part: "runtime", content: "MZ-zlib1" },
          { name: "TreeData/0_1/tree.lua", part: "tree", content: "return { v = '0_1' }\n" },
        ] as const;
        const baseUrl = "https://example.invalid/pob2";
        const manifestXml = buildMultiTreeManifestXml(baseUrl, files);

        // All payload files already exist and match remote SHA-1; only manifest.xml is missing/corrupt.
        fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), files[0].content, "utf8");
        fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), files[1].content, "utf8");
        fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), files[2].content, "utf8");
        fs.writeFileSync(
          path.join(poe2Dir, "TreeData", "0_1", "tree.lua"),
          files[3].content,
          "utf8",
        );
        fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
        if (mode === "corrupt") {
          fs.writeFileSync(
            path.join(poe2Dir, "manifest.xml"),
            '<PoBVersion><Version number="0.23.1" />',
            "utf8",
          );
        }

        saveUpdateState(
          {
            game: "poe2",
            state: STATE_UP_TO_DATE,
            localPobVersion: "0.23.1",
            remotePobVersion: "0.23.1",
            checkedAt: Date.now() / 1000,
            engineDir: engDir,
            networkError: null,
            userHint: null,
            pobManifestEtag: '"etag-0231"',
          },
          rtDir,
          {},
        );

        const seenInm: Array<string | undefined> = [];
        const downloadedPayloadUrls: string[] = [];
        const fetcher: HttpFetcher = async (url, init) => {
          if (url === POB2_MANIFEST_URL) {
            const inm = init?.headers?.["If-None-Match"];
            seenInm.push(inm);
            if (inm === '"etag-0231"') {
              return { status: 304, url, headers: { etag: '"etag-0231"' }, body: new Uint8Array() };
            }
            return {
              status: 200,
              url,
              headers: { etag: '"etag-0231"' },
              body: Buffer.from(manifestXml, "utf8"),
            };
          }
          if (url === `${POB2_MANIFEST_URL}.sig`) {
            return { status: 404, url, headers: {}, body: new Uint8Array() };
          }
          downloadedPayloadUrls.push(url);
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        };

        const repaired = await checkAndApplyUpdates({
          engineDir: engDir,
          runtimeDir: rtDir,
          source: "github",
          platform: "win32",
          env: {},
          fetcher,
          rawDirectProbe: false,
          requireSignature: false,
        });
        assert.equal(repaired.state, STATE_UPDATED, `expected ${mode} manifest.xml to be written`);
        assert.equal(repaired.updatedFilesCount, 1);
        assert.equal(seenInm[0], undefined, `must bypass ETag when manifest.xml is ${mode}`);
        assert.deepEqual(downloadedPayloadUrls, []);
        assert.equal(fs.readFileSync(path.join(poe2Dir, "manifest.xml"), "utf8"), manifestXml);

        // Next check must reuse the cached ETag and stay 304 up_to_date.
        const steady = await checkAndApplyUpdates({
          engineDir: engDir,
          runtimeDir: rtDir,
          source: "github",
          platform: "win32",
          env: {},
          fetcher,
          rawDirectProbe: false,
          requireSignature: false,
        });
        assert.equal(steady.state, STATE_UP_TO_DATE);
        assert.equal(seenInm[1], '"etag-0231"');
        assert.deepEqual(downloadedPayloadUrls, []);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it("bypasses cached ETag 304 to repair truncated or tampered local slim files via SHA-1 check", async () => {
    for (const corruptBody of ["", "-- tampered tree data\n"] as const) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-heal-corrupt-tree-"));
      try {
        const rtDir = path.join(tmp, "runtime");
        const engDir = path.join(rtDir, "engine");
        const poe2Dir = path.join(engDir, "PoE2");
        fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_1"), { recursive: true });
        fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });

        const files = [
          { name: "Launch.lua", part: "program", content: "-- launch 0.23.1\n" },
          { name: "lua51.dll", part: "runtime", content: "MZ-lua51" },
          { name: "zlib1.dll", part: "runtime", content: "MZ-zlib1" },
          { name: "TreeData/0_1/tree.lua", part: "tree", content: "return { v = '0_1' }\n" },
        ] as const;
        const baseUrl = "https://example.invalid/pob2";
        const manifestXml = buildMultiTreeManifestXml(baseUrl, files);

        fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), manifestXml, "utf8");
        fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), files[0].content, "utf8");
        fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), files[1].content, "utf8");
        fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), files[2].content, "utf8");
        fs.writeFileSync(path.join(poe2Dir, "TreeData", "0_1", "tree.lua"), corruptBody, "utf8");
        fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

        saveUpdateState(
          {
            game: "poe2",
            state: STATE_UP_TO_DATE,
            localPobVersion: "0.23.1",
            remotePobVersion: "0.23.1",
            checkedAt: Date.now() / 1000,
            engineDir: engDir,
            networkError: null,
            userHint: null,
            pobManifestEtag: '"etag-0231"',
          },
          rtDir,
          {},
        );

        const seenInm: Array<string | undefined> = [];
        const downloadedUrls: string[] = [];
        const fetcher: HttpFetcher = async (url, init) => {
          if (url === POB2_MANIFEST_URL) {
            const inm = init?.headers?.["If-None-Match"];
            seenInm.push(inm);
            if (inm === '"etag-0231"') {
              return { status: 304, url, headers: { etag: '"etag-0231"' }, body: new Uint8Array() };
            }
            return {
              status: 200,
              url,
              headers: { etag: '"etag-0231"' },
              body: Buffer.from(manifestXml, "utf8"),
            };
          }
          if (url === `${POB2_MANIFEST_URL}.sig`) {
            return { status: 404, url, headers: {}, body: new Uint8Array() };
          }
          downloadedUrls.push(url);
          if (url === `${baseUrl}/master/src/TreeData/0_1/tree.lua`) {
            return { status: 200, url, headers: {}, body: Buffer.from(files[3].content, "utf8") };
          }
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        };

        const healed = await checkAndApplyUpdates({
          engineDir: engDir,
          runtimeDir: rtDir,
          source: "github",
          platform: "win32",
          env: {},
          fetcher,
          rawDirectProbe: false,
          requireSignature: false,
        });
        assert.equal(healed.state, STATE_UPDATED);
        assert.equal(seenInm[0], undefined, "must bypass ETag when a local slim file fails SHA-1");
        assert.deepEqual(downloadedUrls, [`${baseUrl}/master/src/TreeData/0_1/tree.lua`]);
        assert.equal(
          fs.readFileSync(path.join(poe2Dir, "TreeData", "0_1", "tree.lua"), "utf8"),
          files[3].content,
        );

        // Next check sends If-None-Match and receives 304 up_to_date.
        downloadedUrls.length = 0;
        const steady = await checkAndApplyUpdates({
          engineDir: engDir,
          runtimeDir: rtDir,
          source: "github",
          platform: "win32",
          env: {},
          fetcher,
          rawDirectProbe: false,
          requireSignature: false,
        });
        assert.equal(steady.state, STATE_UP_TO_DATE);
        assert.equal(seenInm[1], '"etag-0231"');
        assert.deepEqual(downloadedUrls, []);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it("matches pack-engine-upstream.mjs parseSlimManifest and blocks unsafe paths & prototype keys", () => {
    const manifestXml = buildMultiTreeManifestXml("https://example.invalid", [
      { name: "Launch.lua", part: "program", content: "-- launch\n" },
      { name: "lua51.dll", part: "runtime", content: "MZ" },
      { name: "TreeData/0_1/tree.lua", part: "tree", content: "return {}\n" },
      { name: "TreeData/0_2/tree.lua", part: "tree", content: "return {}\n" },
      { name: "TreeData/0_3/tree.lua", part: "tree", content: "return {}\n" },
      { name: "TreeData/0_4/tree.lua", part: "tree", content: "return {}\n" },
      { name: "TreeData/0_5/tree.lua", part: "tree", content: "return {}\n" },
      { name: "TreeData/0_5/tree.json", part: "tree", content: "{}" },
      { name: "TreeData/0_5/skills.dds.zst", part: "tree", content: "dds" },
      { name: "TreeData/legion/tree-legion.lua", part: "tree", content: "return {}\n" },
      { name: "Assets/ring.png", part: "program", content: "png" },
      { name: "SimpleGraphic/foo.dll", part: "program", content: "dll" },
    ]);

    const tsParsed = parsePobManifest(manifestXml, { includeWin32Runtime: true, slim: true });
    const tsKept = Object.values(tsParsed.files)
      .map((e) => e.localRel)
      .sort();

    let poe2Root = path.dirname(fileURLToPath(import.meta.url));
    for (let depth = 0; depth < 8; depth += 1) {
      if (
        fs.existsSync(path.join(poe2Root, "apps", "cli", "scripts", "pack-engine-upstream.mjs"))
      ) {
        break;
      }
      poe2Root = path.dirname(poe2Root);
    }
    const upstreamPath = path.join(poe2Root, "apps", "cli", "scripts", "pack-engine-upstream.mjs");
    assert.equal(fs.existsSync(upstreamPath), true, "pack-engine-upstream.mjs must exist");

    const script = `
import fs from "node:fs";
import { parseSlimManifest } from ${JSON.stringify(pathToFileURL(upstreamPath).href)};
const xml = fs.readFileSync(0, "utf8");
const parsed = parseSlimManifest(xml);
process.stdout.write(JSON.stringify(parsed.files.map((f) => f.localRel).sort()));
`;
    const rawOut = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      input: manifestXml,
      encoding: "utf8",
      timeout: 15_000,
    });
    const upstreamKept: unknown = JSON.parse(rawOut);
    assert.deepEqual(upstreamKept, tsKept);

    // Leading slash & UNC-style paths must be rejected on every host OS.
    for (const badPath of ["/etc/passwd", "\\\\evil\\share\\Launch.lua", "../escape.lua"]) {
      const badXml = buildMultiTreeManifestXml("https://example.invalid", [
        { name: badPath, part: "program", content: "bad" },
      ]);
      assert.throws(() => parsePobManifest(badXml, { slim: false }), /Unsafe manifest path/);
    }

    // Prototype keys (constructor / toString) must not collide with Object.prototype.
    const protoXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PoBVersion>",
      '  <Version number="0.23.1" branch="master" platform="toString" />',
      '  <Source part="constructor" platform="toString" url="https://example.invalid/{branch}/src/" />',
      `  <File name="Launch.lua" part="constructor" sha1="${sha1("-- ok\n")}" />`,
      "</PoBVersion>",
    ].join("\n");
    const protoManifest = parsePobManifest(protoXml, { slim: false });
    assert.equal(Object.getPrototypeOf(protoManifest.sources), null);
    assert.equal(Object.getPrototypeOf(protoManifest.files), null);
    const entry = protoManifest.files["Launch.lua"];
    assert.ok(entry);
    assert.equal(
      buildManifestFileUrl(protoManifest, entry),
      "https://example.invalid/master/src/Launch.lua",
    );
  });

  it("repairs missing manifest.xml in a flat engine layout without creating a PoE2 subdir and preserves isValidEngineDir", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-flat-manifest-repair-"));
    try {
      const rtDir = path.join(tmp, "runtime");
      const engDir = path.join(rtDir, "engine");
      fs.mkdirSync(path.join(engDir, "TreeData", "0_1"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });

      const files = [
        { name: "Launch.lua", part: "program", content: "-- launch 0.23.1\n" },
        { name: "GameVersions.lua", part: "program", content: "-- versions 0.23.1\n" },
        { name: "lua51.dll", part: "runtime", content: "MZ-lua51" },
        { name: "zlib1.dll", part: "runtime", content: "MZ-zlib1" },
        { name: "TreeData/0_1/tree.lua", part: "tree", content: "return { v = '0_1' }\n" },
      ] as const;
      const baseUrl = "https://example.invalid/pob2";
      const manifestXml = buildMultiTreeManifestXml(baseUrl, files);

      for (const f of files) {
        fs.writeFileSync(path.join(engDir, f.name), f.content, "utf8");
      }
      fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
      assert.equal(isValidEngineDir(engDir, { platform: "win32", env: {} }), true);

      seedEtagState(rtDir, engDir, '"etag-flat"');

      const seenInm: Array<string | undefined> = [];
      const downloadedUrls: string[] = [];
      const fetcher: HttpFetcher = async (url, init) => {
        if (url === POB2_MANIFEST_URL) {
          const inm = init?.headers?.["If-None-Match"];
          seenInm.push(inm);
          if (inm === '"etag-flat"') {
            return { status: 304, url, headers: { etag: '"etag-flat"' }, body: new Uint8Array() };
          }
          return {
            status: 200,
            url,
            headers: { etag: '"etag-flat"' },
            body: Buffer.from(manifestXml, "utf8"),
          };
        }
        if (url === `${POB2_MANIFEST_URL}.sig`) {
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        }
        downloadedUrls.push(url);
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const repaired = await runGithubUpdateCheck(engDir, rtDir, fetcher);
      assert.equal(repaired.state, STATE_UPDATED);
      assert.equal(repaired.updatedFilesCount, 1);
      assert.equal(seenInm[0], undefined);
      assert.deepEqual(downloadedUrls, []);
      assert.equal(fs.existsSync(path.join(engDir, "PoE2")), false);
      assert.equal(fs.readFileSync(path.join(engDir, "manifest.xml"), "utf8"), manifestXml);
      assert.equal(isValidEngineDir(engDir, { platform: "win32", env: {} }), true);

      const steady = await runGithubUpdateCheck(engDir, rtDir, fetcher);
      assert.equal(steady.state, STATE_UP_TO_DATE);
      assert.equal(seenInm[1], '"etag-flat"');
      assert.equal(fs.existsSync(path.join(engDir, "PoE2")), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps ETag reuse when non-TreeData files differ in SHA-1 but remain non-empty, while rejecting empty files and tampered TreeData", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slim-sha-scope-"));
    try {
      const rtDir = path.join(tmp, "runtime");
      const engDir = path.join(rtDir, "engine");
      const poe2Dir = path.join(engDir, "PoE2");
      fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_1"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });

      const files = [
        { name: "Launch.lua", part: "program", content: "-- launch 0.23.1\n" },
        { name: "UpdateCheck.lua", part: "program", content: "-- upstream update check\n" },
        { name: "lua51.dll", part: "runtime", content: "MZ-lua51" },
        { name: "zlib1.dll", part: "runtime", content: "MZ-zlib1" },
        { name: "TreeData/0_1/tree.lua", part: "tree", content: "return { v = '0_1' }\n" },
      ] as const;
      const baseUrl = "https://example.invalid/pob2";
      const manifestXml = buildMultiTreeManifestXml(baseUrl, files);

      fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), manifestXml, "utf8");
      for (const f of files) {
        fs.writeFileSync(path.join(poe2Dir, f.name), f.content, "utf8");
      }
      fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

      // Non-TreeData file modified locally (non-empty) must NOT force ETag bypass.
      fs.writeFileSync(
        path.join(poe2Dir, "UpdateCheck.lua"),
        "-- locally patched UpdateCheck.lua\n",
        "utf8",
      );
      assert.equal(hasIncompleteLocalSlimFiles(poe2Dir, { includeWin32Runtime: true }), false);

      seedEtagState(rtDir, engDir, '"etag-keep"');

      const seenInm: Array<string | undefined> = [];
      const fetcher: HttpFetcher = async (url, init) => {
        if (url === POB2_MANIFEST_URL) {
          seenInm.push(init?.headers?.["If-None-Match"]);
          return { status: 304, url, headers: { etag: '"etag-keep"' }, body: new Uint8Array() };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };
      const steady = await runGithubUpdateCheck(engDir, rtDir, fetcher);
      assert.equal(steady.state, STATE_UP_TO_DATE);
      assert.equal(seenInm[0], '"etag-keep"');

      // Empty (0-byte) non-TreeData file IS incomplete.
      fs.writeFileSync(path.join(poe2Dir, "UpdateCheck.lua"), "", "utf8");
      assert.equal(hasIncompleteLocalSlimFiles(poe2Dir, { includeWin32Runtime: true }), true);

      // Restoring non-empty UpdateCheck.lua but tampering TreeData/0_1/tree.lua IS incomplete.
      fs.writeFileSync(path.join(poe2Dir, "UpdateCheck.lua"), "-- ok\n", "utf8");
      fs.writeFileSync(path.join(poe2Dir, "TreeData", "0_1", "tree.lua"), "-- tampered\n", "utf8");
      assert.equal(hasIncompleteLocalSlimFiles(poe2Dir, { includeWin32Runtime: true }), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects truncated manifest.xml missing closing </PoBVersion> and heals missing TreeData files", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-truncated-manifest-"));
    try {
      const rtDir = path.join(tmp, "runtime");
      const engDir = path.join(rtDir, "engine");
      const poe2Dir = path.join(engDir, "PoE2");
      fs.mkdirSync(poe2Dir, { recursive: true });
      fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });

      const files = [
        { name: "Launch.lua", part: "program", content: "-- launch 0.23.1\n" },
        { name: "lua51.dll", part: "runtime", content: "MZ-lua51" },
        { name: "zlib1.dll", part: "runtime", content: "MZ-zlib1" },
        { name: "TreeData/0_1/tree.lua", part: "tree", content: "return { v = '0_1' }\n" },
      ] as const;
      const baseUrl = "https://example.invalid/pob2";
      const fullManifestXml = buildMultiTreeManifestXml(baseUrl, files);
      const truncatedManifestXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<PoBVersion>",
        '  <Version number="0.23.1" branch="master" platform="win32" />',
        `  <Source part="program" url="${baseUrl}/{branch}/src/" />`,
        `  <Source part="runtime" platform="win32" url="${baseUrl}/{branch}/runtime/" />`,
        `  <File name="Launch.lua" part="program" sha1="${sha1(files[0].content)}" />`,
        `  <File name="lua51.dll" part="runtime" sha1="${sha1(files[1].content)}" />`,
        `  <File name="zlib1.dll" part="runtime" sha1="${sha1(files[2].content)}" />`,
      ].join("\n");

      assert.throws(
        () => parsePobManifest(truncatedManifestXml, { includeWin32Runtime: true, slim: true }),
        /missing closing <\/PoBVersion>/,
      );

      fs.writeFileSync(path.join(poe2Dir, "manifest.xml"), truncatedManifestXml, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), files[0].content, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), files[1].content, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), files[2].content, "utf8");
      fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
      assert.equal(hasIncompleteLocalSlimFiles(poe2Dir, { includeWin32Runtime: true }), true);

      seedEtagState(rtDir, engDir, '"etag-trunc"');

      const seenInm: Array<string | undefined> = [];
      const fetcher: HttpFetcher = async (url, init) => {
        if (url === POB2_MANIFEST_URL) {
          const inm = init?.headers?.["If-None-Match"];
          seenInm.push(inm);
          if (inm === '"etag-trunc"') {
            return { status: 304, url, headers: { etag: '"etag-trunc"' }, body: new Uint8Array() };
          }
          return {
            status: 200,
            url,
            headers: { etag: '"etag-trunc"' },
            body: Buffer.from(fullManifestXml, "utf8"),
          };
        }
        if (url === `${POB2_MANIFEST_URL}.sig`) {
          return { status: 404, url, headers: {}, body: new Uint8Array() };
        }
        if (url === `${baseUrl}/master/src/TreeData/0_1/tree.lua`) {
          return { status: 200, url, headers: {}, body: Buffer.from(files[3].content, "utf8") };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };

      const healed = await runGithubUpdateCheck(engDir, rtDir, fetcher);
      assert.equal(healed.state, STATE_UPDATED);
      assert.equal(seenInm[0], undefined);
      assert.equal(
        fs.readFileSync(path.join(poe2Dir, "TreeData", "0_1", "tree.lua"), "utf8"),
        files[3].content,
      );
      assert.equal(fs.readFileSync(path.join(poe2Dir, "manifest.xml"), "utf8"), fullManifestXml);

      const steady = await runGithubUpdateCheck(engDir, rtDir, fetcher);
      assert.equal(steady.state, STATE_UP_TO_DATE);
      assert.equal(seenInm[1], '"etag-trunc"');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
