// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import zlib from "node:zlib";
import { isRecord, RELEASES_URL } from "@pob4agents/core";
import { CLI_VERSION, type CliRunOptions, DaemonManager, runCli } from "@pob4agents/pob2-cli";
import {
  assetUrl,
  buildPob2ManifestUrl,
  type HttpFetcher,
  POB2_CHANNEL_JSON_URL,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_GITCODE_RELEASES_URL,
  SIG_NAME,
  SUMS_NAME,
} from "@pob4agents/updater";

const CHANNEL_JSON_URL_RE = /\/bucket\/pob2\.json$/;

interface Captured {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function manifestFetcher(payload: string, seenUrls: string[] = []): HttpFetcher {
  return async (url) => {
    seenUrls.push(url);
    return {
      status: 200,
      url,
      headers: {},
      body: Buffer.from(payload, "utf8"),
    };
  };
}

function record(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected a JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function cliSection(envelope: Record<string, unknown>): Record<string, unknown> {
  const cli = envelope.cli;
  assert.ok(isRecord(cli), `Expected a 'cli' object, got: ${JSON.stringify(envelope)}`);
  return cli;
}

const SIGNED_PIN_COMMIT = "dcfa74d121b8c4763270b2524bf000428176a774";
const SIGNED_PIN_VERSION = "0.25.0+dev.dcfa74d121b8";

function sha1Hex(text: string): string {
  return crypto.createHash("sha1").update(text, "utf8").digest("hex");
}

function sha256Hex(buf: Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function buildTestZip(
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

function createSignedGithubReleaseFixture(tag = "poe2-v0.2.0"): {
  readonly publicKeyB64: string;
  readonly tag: string;
  readonly seenUrls: string[];
  readonly fetcher: HttpFetcher;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeyB64 = publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64");
  const launch = "-- launch 1.0 signed\n";
  const tree10 = 'return { tree = "1_0" }\n';
  const dll = "MZ";
  const manifestXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PoBVersion>",
    `  <Version number="${SIGNED_PIN_VERSION}" branch="dev" platform="win32"/>`,
    '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
    '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/"/>',
    `  <File name="Launch.lua" part="program" sha1="${sha1Hex(launch)}"/>`,
    `  <File name="TreeData/1_0/tree.lua" part="program" sha1="${sha1Hex(tree10)}"/>`,
    `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1Hex(dll)}"/>`,
    `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1Hex(dll)}"/>`,
    "</PoBVersion>",
  ].join("\n");
  const pinJson = JSON.stringify({
    schemaVersion: 1,
    source: "pob4agents-archive",
    upstreamRepo: "PathOfBuildingCommunity/PathOfBuilding-PoE2",
    upstreamRef: SIGNED_PIN_COMMIT,
    upstreamBranch: "dev",
    baseManifestVersion: "0.25.0",
    latestTreeVersion: "1_0",
  });
  const engZip = buildTestZip([
    { name: "PoE2/manifest.xml", content: manifestXml },
    { name: "PoE2/.pob2_upstream_pin.json", content: pinJson },
    { name: "PoE2/Launch.lua", content: launch },
    { name: "PoE2/lua51.dll", content: dll },
    { name: "PoE2/zlib1.dll", content: dll },
    { name: "PoE2/TreeData/1_0/tree.lua", content: tree10 },
  ]);
  const zhZip = buildTestZip([
    { name: "Data/bridge/bridge.lua", content: "-- bridge 1.8.16\n" },
    {
      name: "Data/translations_version.json",
      content: JSON.stringify({ dataVersion: "data-29" }),
    },
    {
      name: ".pobtools_poe2_version.json",
      content: JSON.stringify({
        pobToolsVersion: "1.8.16",
        pobToolsTag: "v1.8.16",
        dataVersion: "data-29",
      }),
    },
  ]);
  const sumsText = `${sha256Hex(engZip)}  pob2-engine.zip\n${sha256Hex(zhZip)}  pob2-zh-pack.zip\n`;
  const sigB64 = crypto.sign(null, Buffer.from(sumsText, "utf8"), privateKey).toString("base64");
  const channelVersion = tag.replace(/^poe2-v/, "");
  const sumsUrl = assetUrl(tag, SUMS_NAME, { source: "github" });
  const sigUrl = assetUrl(tag, SIG_NAME, { source: "github" });
  const engUrl = assetUrl(tag, "pob2-engine.zip", { source: "github" });
  const zhUrl = assetUrl(tag, "pob2-zh-pack.zip", { source: "github" });
  const seenUrls: string[] = [];

  const fetcher: HttpFetcher = async (url, init) => {
    seenUrls.push(`${init?.method ?? "GET"} ${url}`);
    if (url === POB2_CHANNEL_JSON_URL) {
      return {
        status: 200,
        url,
        headers: {},
        body:
          init?.method === "HEAD"
            ? new Uint8Array()
            : Buffer.from(JSON.stringify({ version: channelVersion }), "utf8"),
      };
    }
    if (url === sumsUrl) {
      return { status: 200, url, headers: {}, body: Buffer.from(sumsText, "utf8") };
    }
    if (url === sigUrl) {
      return { status: 200, url, headers: {}, body: Buffer.from(sigB64, "utf8") };
    }
    if (url === engUrl) {
      return { status: 200, url, headers: {}, body: engZip };
    }
    if (url === zhUrl) {
      return { status: 200, url, headers: {}, body: zhZip };
    }
    if (url === buildPob2ManifestUrl("dev")) {
      return { status: 304, url, headers: { etag: '"dev-e1"' }, body: new Uint8Array() };
    }
    return { status: 404, url, headers: {}, body: new Uint8Array() };
  };

  return { publicKeyB64, tag, seenUrls, fetcher };
}

function writeLegacy0250Engine(engDir: string): void {
  const poe2Dir = path.join(engDir, "PoE2");
  fs.mkdirSync(path.join(poe2Dir, "TreeData", "0_5"), { recursive: true });
  fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });
  const launch = "-- legacy 0.25.0\n";
  const tree05 = 'return { tree = "0_5" }\n';
  const dll = "MZ";
  fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), launch, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), dll, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), dll, "utf8");
  fs.writeFileSync(path.join(poe2Dir, "TreeData", "0_5", "tree.lua"), tree05, "utf8");
  fs.writeFileSync(
    path.join(poe2Dir, "manifest.xml"),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<PoBVersion>",
      '  <Version number="0.25.0" branch="master" platform="win32"/>',
      '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
      '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/"/>',
      `  <File name="Launch.lua" part="program" sha1="${sha1Hex(launch)}"/>`,
      `  <File name="TreeData/0_5/tree.lua" part="program" sha1="${sha1Hex(tree05)}"/>`,
      `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1Hex(dll)}"/>`,
      `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1Hex(dll)}"/>`,
      "</PoBVersion>",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");
}

describe("pob2 update --check --cli", () => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-release-"));
  after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const baseOptions: CliRunOptions = {
    homeDir: path.join(runtimeDir, "home"),
    env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" },
  };

  const capture = async (
    argv: readonly string[],
    options: CliRunOptions = {},
  ): Promise<Captured> => {
    let stdout = "";
    let stderr = "";
    const merged: CliRunOptions = {
      ...baseOptions,
      ...options,
      env: { ...baseOptions.env, ...(options.env ?? {}) },
    };
    const code = await runCli(
      argv,
      {
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
      },
      merged,
    );
    return { code, stdout, stderr };
  };

  it("reports a newer release from the bucket manifest and exits 0", async () => {
    // Pinned so the assertion still holds once CLI_VERSION overtakes the fixture.
    const current = "0.1.0";
    const seenUrls: string[] = [];
    const fetcher = manifestFetcher('{"version": "0.1.1"}', seenUrls);

    const json = await capture(["update", "--check", "--cli", "--json"], {
      fetcher,
      version: current,
    });
    assert.equal(json.code, 0, json.stdout + json.stderr);
    const envelope = record(json.stdout);
    assert.equal(envelope.ok, true);
    assert.deepEqual(cliSection(envelope), {
      current,
      latest: "0.1.1",
      upToDate: false,
      releasesUrl: RELEASES_URL,
    });
    assert.equal(seenUrls.length, 1);
    assert.match(seenUrls[0] ?? "", CHANNEL_JSON_URL_RE);

    const human = await capture(["update", "--check", "--cli"], { fetcher, version: current });
    assert.equal(human.code, 0, human.stdout + human.stderr);
    assert.equal(
      human.stdout.trim(),
      `pob2 ${current}: newer release 0.1.1 available — ${RELEASES_URL}/tag/poe2-v0.1.1`,
    );
  });

  it("reports the installed version as up to date", async () => {
    const fetcher = manifestFetcher(JSON.stringify({ version: CLI_VERSION }));

    const json = await capture(["update", "--check", "--cli", "--json"], { fetcher });
    assert.equal(json.code, 0, json.stdout + json.stderr);
    assert.deepEqual(cliSection(record(json.stdout)), {
      current: CLI_VERSION,
      latest: CLI_VERSION,
      upToDate: true,
      releasesUrl: RELEASES_URL,
    });

    const human = await capture(["update", "--check", "--cli"], { fetcher });
    assert.equal(human.code, 0, human.stdout + human.stderr);
    assert.equal(human.stdout.trim(), `pob2 ${CLI_VERSION} is up to date (latest ${CLI_VERSION}).`);
  });

  it("skips the network under --offline and POB2_OFFLINE=1", async () => {
    let fetchCount = 0;
    const fetcher: HttpFetcher = async () => {
      fetchCount += 1;
      throw new Error("offline check must not reach the network");
    };

    for (const argv of [
      ["update", "--check", "--cli", "--offline", "--json"],
      ["update", "--check", "--cli", "--json"],
    ]) {
      const json = await capture(argv, {
        fetcher,
        ...(argv.includes("--offline") ? {} : { env: { POB2_OFFLINE: "1" } }),
      });
      assert.equal(json.code, 0, json.stdout + json.stderr);
      const envelope = record(json.stdout);
      assert.equal(envelope.offline, true);
      assert.deepEqual(cliSection(envelope), {
        current: CLI_VERSION,
        latest: null,
        upToDate: null,
        releasesUrl: RELEASES_URL,
      });
    }
    assert.equal(fetchCount, 0);

    const human = await capture(["update", "--check", "--cli", "--offline"], { fetcher });
    assert.equal(human.code, 0, human.stdout + human.stderr);
    assert.equal(human.stdout.trim(), `pob2 ${CLI_VERSION}: release check skipped (offline).`);
  });

  it("leaves the release unresolved on a fetch failure or an unusable manifest", async () => {
    const httpError: HttpFetcher = async (url) => ({
      status: 503,
      url,
      headers: {},
      body: new Uint8Array(),
    });
    const thrown: HttpFetcher = async () => {
      throw new Error("connection reset");
    };
    for (const fetcher of [
      httpError,
      thrown,
      manifestFetcher('{"version": "nightly"}'),
      manifestFetcher("not json"),
    ]) {
      const json = await capture(["update", "--check", "--cli", "--json"], { fetcher });
      assert.equal(json.code, 0, json.stdout + json.stderr);
      const envelope = record(json.stdout);
      assert.equal(Object.hasOwn(envelope, "offline"), false);
      assert.deepEqual(cliSection(envelope), {
        current: CLI_VERSION,
        latest: null,
        upToDate: null,
        releasesUrl: RELEASES_URL,
      });
    }

    const human = await capture(["update", "--check", "--cli"], { fetcher: thrown });
    assert.equal(human.code, 0, human.stdout + human.stderr);
    assert.equal(
      human.stdout.trim(),
      `pob2 ${CLI_VERSION}: latest release unresolved (release check failed).`,
    );
  });

  it("rejects --cli without --check", async () => {
    const json = await capture(["update", "--cli", "--json"], {
      fetcher: manifestFetcher(JSON.stringify({ version: "0.1.1" })),
    });
    assert.equal(json.code, 1, json.stdout + json.stderr);
    const envelope = record(json.stdout);
    assert.equal(envelope.ok, false);
    assert.equal(envelope.code, "POE2-INVALID-ARGS");
    assert.match(String(envelope.error), /--check/);

    const human = await capture(["update", "--cli"]);
    assert.equal(human.code, 1);
    assert.match(human.stderr, /--check/);
  });

  it("writes nothing to the runtime dir", async () => {
    const json = await capture(["update", "--check", "--cli", "--json"], {
      fetcher: manifestFetcher(JSON.stringify({ version: "0.1.1" })),
    });
    assert.equal(json.code, 0, json.stdout + json.stderr);
    assert.deepEqual(fs.readdirSync(runtimeDir), []);
  });

  it("points cli.releasesUrl to GitCode when --source gitcode or POB2_SOURCE=gitcode is active", async () => {
    const current = "0.1.0";
    const seenCalls: Array<{ readonly url: string; readonly method: string }> = [];
    const gitcodeFetcher: HttpFetcher = async (url, init) => {
      seenCalls.push({ url, method: init?.method ?? "GET" });
      return {
        status: 200,
        url,
        headers: {},
        body: Buffer.from('{"version": "0.1.3"}', "utf8"),
      };
    };

    const gcFlag = await capture(["update", "--check", "--cli", "--source", "gitcode", "--json"], {
      fetcher: gitcodeFetcher,
      version: current,
    });
    assert.equal(gcFlag.code, 0, gcFlag.stdout + gcFlag.stderr);
    assert.deepEqual(cliSection(record(gcFlag.stdout)), {
      current,
      latest: "0.1.3",
      upToDate: false,
      releasesUrl: POB2_GITCODE_RELEASES_URL,
    });

    const gcHuman = await capture(["update", "--check", "--cli", "--source", "gitcode"], {
      fetcher: gitcodeFetcher,
      version: current,
    });
    assert.equal(gcHuman.code, 0, gcHuman.stdout + gcHuman.stderr);
    assert.equal(
      gcHuman.stdout.trim(),
      `pob2 ${current}: newer release 0.1.3 available — ${POB2_GITCODE_RELEASES_URL}/tag/poe2-v0.1.3`,
    );

    const gcEnvOffline = await capture(["update", "--check", "--cli", "--offline", "--json"], {
      fetcher: gitcodeFetcher,
      env: { POB2_SOURCE: "gitcode" },
      version: current,
    });
    assert.equal(gcEnvOffline.code, 0, gcEnvOffline.stdout + gcEnvOffline.stderr);
    assert.deepEqual(cliSection(record(gcEnvOffline.stdout)), {
      current,
      latest: null,
      upToDate: null,
      releasesUrl: POB2_GITCODE_RELEASES_URL,
    });

    const ghExplicit = await capture(
      ["update", "--check", "--cli", "--source", "github", "--json"],
      {
        fetcher: gitcodeFetcher,
        env: { POB2_SOURCE: "gitcode" },
        version: current,
      },
    );
    assert.equal(ghExplicit.code, 0, ghExplicit.stdout + ghExplicit.stderr);
    assert.equal(cliSection(record(ghExplicit.stdout)).releasesUrl, RELEASES_URL);

    assert.equal(
      seenCalls.filter((c) => {
        const parsed = new URL(c.url);
        return (
          `${parsed.origin}${parsed.pathname}` === POB2_GITCODE_CHANNEL_JSON_URL &&
          /^\d+$/.test(parsed.searchParams.get("t") ?? "") &&
          c.method === "GET"
        );
      }).length,
      2,
    );
    assert.deepEqual(
      seenCalls.filter((c) => c.method === "HEAD"),
      [],
    );
  });

  it("returns bootstrap_missing without downloading on update --check --source gitcode in an empty runtime dir", async () => {
    const emptyRt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-checkonly-empty-"));
    let fetchCalls = 0;
    const forbidFetcher: HttpFetcher = async () => {
      fetchCalls += 1;
      throw new Error("must not download engine during update --check on empty runtime dir");
    };
    try {
      const res = await capture(["update", "--check", "--source", "gitcode", "--json"], {
        fetcher: forbidFetcher,
        env: { POB2_RUNTIME_DIR: emptyRt, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(res.code, 0, res.stdout + res.stderr);
      const envJson = record(res.stdout);
      assert.equal(envJson.state, "bootstrap_missing");
      assert.equal(envJson.source, "gitcode");
      assert.equal(envJson.updateAvailable, true);
      assert.equal(fetchCalls, 0);
      assert.equal(fs.existsSync(path.join(emptyRt, "engine")), false);

      // Plain-text output surfaces userHint guiding the user to run pob2 bootstrap (--source gitcode).
      const plainGitcode = await capture(["update", "--check", "--source", "gitcode"], {
        fetcher: forbidFetcher,
        env: { POB2_RUNTIME_DIR: emptyRt, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(plainGitcode.code, 0, plainGitcode.stdout + plainGitcode.stderr);
      assert.match(plainGitcode.stdout, /state=bootstrap_missing/);
      assert.match(plainGitcode.stdout, /Hint:.*pob2 bootstrap --source gitcode/);

      const plainDefault = await capture(["update", "--check"], {
        fetcher: forbidFetcher,
        env: { POB2_RUNTIME_DIR: emptyRt, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(plainDefault.code, 0, plainDefault.stdout + plainDefault.stderr);
      assert.match(plainDefault.stdout, /state=bootstrap_missing/);
      assert.match(plainDefault.stdout, /Hint:.*pob2 bootstrap/);
      assert.match(plainDefault.stdout, /--source gitcode/);
      assert.equal(fetchCalls, 0);
    } finally {
      fs.rmSync(emptyRt, { recursive: true, force: true });
    }
  });

  it("routes default GitHub update checks to signed release channel and uses manifest.xml for --engine-ref or POB2_USE_RELEASE_BUNDLES=0", async () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-engine-ref-"));
    try {
      let fetchCalls = 0;
      const seenUrls: string[] = [];
      const refFetcher: HttpFetcher = async (url) => {
        fetchCalls += 1;
        seenUrls.push(url);
        if (url === POB2_CHANNEL_JSON_URL) {
          return {
            status: 200,
            url,
            headers: {},
            body: Buffer.from('{"version":"0.2.0"}', "utf8"),
          };
        }
        return { status: 304, url, headers: { etag: '"e1"' }, body: new Uint8Array() };
      };
      const env = { POB2_RUNTIME_DIR: rt, POB2_NO_CHANGELOG_NOTICE: "1" };

      // 1. Unsafe refs are rejected with POE2-INVALID-ARGS (exit 1) and zero network calls.
      for (const badRef of ["../evil", "dev branch", "-flag", "dev?x=1", "dev#frag", ""]) {
        for (const cmd of ["bootstrap", "update"] as const) {
          const res = await capture([cmd, "--engine-ref", badRef, "--json"], {
            fetcher: refFetcher,
            env,
          });
          assert.equal(res.code, 1, `${cmd} --engine-ref ${badRef}: ${res.stdout}`);
          const errEnv = record(res.stdout);
          assert.equal(errEnv.ok, false);
          assert.equal(errEnv.code, "POE2-INVALID-ARGS");
        }
      }

      // 2. --engine-ref combined with --cli is rejected.
      const cliConflict = await capture(
        ["update", "--check", "--cli", "--engine-ref", "dev", "--json"],
        { fetcher: refFetcher, env },
      );
      assert.equal(cliConflict.code, 1, cliConflict.stdout + cliConflict.stderr);
      assert.equal(record(cliConflict.stdout).code, "POE2-INVALID-ARGS");
      assert.equal(fetchCalls, 0);

      // 3. Valid --engine-ref dev on checkOnly against an installed engine hits dev/manifest.xml.
      const engDir = path.join(rt, "engine");
      fs.mkdirSync(path.join(engDir, "PoE2"), { recursive: true });
      fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });
      fs.writeFileSync(path.join(engDir, "PoE2", "Launch.lua"), "-- ok\n", "utf8");
      fs.writeFileSync(path.join(engDir, "PoE2", "lua51.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(engDir, "PoE2", "zlib1.dll"), "MZ", "utf8");
      fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- ok\n", "utf8");

      const devCheck = await capture(["update", "--check", "--engine-ref", "dev", "--json"], {
        fetcher: refFetcher,
        env,
        platform: "win32",
      });
      assert.equal(devCheck.code, 0, devCheck.stdout + devCheck.stderr);
      const devJson = record(devCheck.stdout);
      assert.equal(devJson.remoteEngineRef, "dev");
      assert.ok(seenUrls.includes(buildPob2ManifestUrl("dev")));
      assert.equal(seenUrls.includes(buildPob2ManifestUrl("master")), false);
      assert.equal(seenUrls.includes(POB2_CHANNEL_JSON_URL), false);

      // 4. Default (no --engine-ref) requests POB2_CHANNEL_JSON_URL (our signed release channel).
      seenUrls.length = 0;
      const defaultCheck = await capture(["update", "--check", "--json"], {
        fetcher: refFetcher,
        env,
        platform: "win32",
      });
      assert.equal(defaultCheck.code, 0, defaultCheck.stdout + defaultCheck.stderr);
      const defaultJson = record(defaultCheck.stdout);
      assert.equal(defaultJson.source, "github");
      assert.equal(defaultJson.remoteReleaseTag, "poe2-v0.2.0");
      assert.ok(seenUrls.includes(POB2_CHANNEL_JSON_URL));
      assert.equal(seenUrls.includes(buildPob2ManifestUrl("master")), false);

      // 5. POB2_USE_RELEASE_BUNDLES="0" opts back into upstream master/manifest.xml.
      seenUrls.length = 0;
      const rawFallbackCheck = await capture(["update", "--check", "--json"], {
        fetcher: refFetcher,
        env: { ...env, POB2_USE_RELEASE_BUNDLES: "0" },
        platform: "win32",
      });
      assert.equal(rawFallbackCheck.code, 0, rawFallbackCheck.stdout + rawFallbackCheck.stderr);
      assert.ok(seenUrls.includes(buildPob2ManifestUrl("master")));
      assert.equal(seenUrls.includes(POB2_CHANNEL_JSON_URL), false);
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("displays downgrade-blocked note in pob2 update text and engine pin line in pob2 status text", async () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-downgrade-text-"));
    try {
      const engDir = path.join(rt, "engine");
      const poe2Dir = path.join(engDir, "PoE2");
      const tree10Dir = path.join(poe2Dir, "TreeData", "1_0");
      fs.mkdirSync(tree10Dir, { recursive: true });
      fs.mkdirSync(path.join(engDir, "Data", "bridge"), { recursive: true });
      const launch = "-- launch 1.0\n";
      const tree10 = 'return { tree = "1_0" }\n';
      const tree05 = 'return { tree = "0_5" }\n';
      const dll = "MZ";
      const sha1 = (s: string): string => crypto.createHash("sha1").update(s, "utf8").digest("hex");
      const pinRef = "dcfa74d121b8c4763270b2524bf000428176a774";
      fs.writeFileSync(path.join(poe2Dir, "Launch.lua"), launch, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "lua51.dll"), dll, "utf8");
      fs.writeFileSync(path.join(poe2Dir, "zlib1.dll"), dll, "utf8");
      fs.writeFileSync(path.join(tree10Dir, "tree.lua"), tree10, "utf8");
      fs.writeFileSync(
        path.join(poe2Dir, "manifest.xml"),
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          "<PoBVersion>",
          '  <Version number="0.25.0+dev.dcfa74d121b8" branch="dev" platform="win32"/>',
          '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
          '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/"/>',
          `  <File name="Launch.lua" part="program" sha1="${sha1(launch)}"/>`,
          `  <File name="TreeData/1_0/tree.lua" part="program" sha1="${sha1(tree10)}"/>`,
          `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dll)}"/>`,
          `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dll)}"/>`,
          "</PoBVersion>",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(poe2Dir, ".pob2_upstream_pin.json"),
        JSON.stringify({
          schemaVersion: 1,
          source: "pob4agents-archive",
          upstreamRepo: "PathOfBuildingCommunity/PathOfBuilding-PoE2",
          upstreamRef: pinRef,
          upstreamBranch: "dev",
          baseManifestVersion: "0.25.0",
          latestTreeVersion: "1_0",
        }),
        "utf8",
      );
      fs.writeFileSync(path.join(engDir, "Data", "bridge", "bridge.lua"), "-- bridge\n", "utf8");

      const masterXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<PoBVersion>",
        '  <Version number="0.25.0" branch="master" platform="win32"/>',
        '  <Source part="program" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/src/"/>',
        '  <Source part="runtime" url="https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/{branch}/runtime/"/>',
        `  <File name="Launch.lua" part="program" sha1="${sha1("-- master\n")}"/>`,
        `  <File name="TreeData/0_5/tree.lua" part="program" sha1="${sha1(tree05)}"/>`,
        `  <File name="lua51.dll" part="runtime" runtime="win32" sha1="${sha1(dll)}"/>`,
        `  <File name="zlib1.dll" part="runtime" runtime="win32" sha1="${sha1(dll)}"/>`,
        "</PoBVersion>",
      ].join("\n");
      const fetcher: HttpFetcher = async (url) => {
        if (url === buildPob2ManifestUrl("master")) {
          return {
            status: 200,
            url,
            headers: { etag: '"m-0250"' },
            body: Buffer.from(masterXml, "utf8"),
          };
        }
        return { status: 404, url, headers: {}, body: new Uint8Array() };
      };
      const env = {
        POB2_RUNTIME_DIR: rt,
        POB2_NO_CHANGELOG_NOTICE: "1",
        POB2_USE_RELEASE_BUNDLES: "0",
      };

      const upd = await capture(["update"], { fetcher, env, platform: "win32" });
      assert.equal(upd.code, 0, upd.stdout + upd.stderr);
      assert.match(upd.stdout, /state=up_to_date \| engine=downgrade-blocked/);
      assert.match(upd.stdout, /\nNote: Blocked engine downgrade:/);
      assert.equal(upd.stderr.includes("degraded"), false);

      const st = await capture(["status", "--no-start"], { env, platform: "win32" });
      assert.equal(st.code, 5, st.stdout + st.stderr);
      assert.match(
        st.stdout,
        /- Engine pin: upstreamCommit=dcfa74d121b8 \| engineDowngradeBlocked=true \(Blocked engine downgrade:/,
      );
    } finally {
      fs.rmSync(rt, { recursive: true, force: true });
    }
  });

  it("installs signed 1.0 dual bundles on default GitHub bootstrap, upgrades legacy 0.25.0 engines on update, and serves daemon update RPC", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-gh-signed-e2e-"));
    try {
      // (a) Fresh default `pob2 bootstrap --json` (no POB2_RELEASE_TAG) installs signed 1.0 bundle.
      const bootRt = path.join(tmp, "boot-rt");
      const bootFixture = createSignedGithubReleaseFixture("poe2-v0.2.0");
      const bootRes = await capture(["bootstrap", "--json"], {
        fetcher: bootFixture.fetcher,
        publicKeys: [bootFixture.publicKeyB64],
        env: { POB2_RUNTIME_DIR: bootRt, POB2_NO_CHANGELOG_NOTICE: "1" },
        platform: "win32",
      });
      assert.equal(bootRes.code, 0, bootRes.stdout + bootRes.stderr);
      const bootJson = record(bootRes.stdout);
      assert.equal(bootJson.ok, true);
      assert.equal(bootJson.state, "updated");
      assert.equal(bootJson.source, "github");
      assert.equal(bootJson.releaseTag, "poe2-v0.2.0");
      assert.equal(bootJson.localPobVersion, SIGNED_PIN_VERSION);
      assert.equal(bootJson.upstreamCommit, SIGNED_PIN_COMMIT);
      assert.equal(bootJson.latestTreeVersion, "1_0");
      assert.equal(bootJson.signatureVerified, true);
      assert.equal(bootJson.dataVersion, "data-29");
      assert.equal(
        fs.existsSync(path.join(bootRt, "engine", "PoE2", ".pob2_upstream_pin.json")),
        true,
      );
      assert.ok(bootFixture.seenUrls.includes(`GET ${POB2_CHANNEL_JSON_URL}`));

      // (b) Legacy 0.25.0 engine (no releaseTag / no pin) auto-upgrades via default `pob2 update --json`,
      //     and a second `pob2 update --json` returns up_to_date with zero bundle zip downloads.
      const legacyRt = path.join(tmp, "legacy-rt");
      writeLegacy0250Engine(path.join(legacyRt, "engine"));
      const updFixture = createSignedGithubReleaseFixture("poe2-v0.2.0");

      // --check keeps the cached engine state, so the plain-text line has to say an update is pending.
      const pendingCheck = await capture(["update", "--check"], {
        fetcher: updFixture.fetcher,
        publicKeys: [updFixture.publicKeyB64],
        env: { POB2_RUNTIME_DIR: legacyRt, POB2_NO_CHANGELOG_NOTICE: "1" },
        platform: "win32",
      });
      assert.equal(pendingCheck.code, 0, pendingCheck.stdout + pendingCheck.stderr);
      assert.match(pendingCheck.stdout, /state=up_to_date \| update=available \|/);
      assert.match(pendingCheck.stdout, /Hint: An update is available\. Run `pob2 update`/);

      // An update that finds the engine lock held installs nothing. Saying "run `pob2 update`"
      // to someone who just did would send them in a circle, so the reason is printed instead.
      // It runs in its own runtime dir: a skipped update still writes update_state.json.
      const lockedRt = path.join(tmp, "locked-rt");
      writeLegacy0250Engine(path.join(lockedRt, "engine"));
      const heldLock = path.join(lockedRt, "engine", ".update_poe2.lock");
      fs.writeFileSync(
        heldLock,
        JSON.stringify({ pid: process.pid, ts: Date.now() / 1000, token: "held-by-test" }),
        "utf8",
      );
      const skippedUpdate = await capture(["update"], {
        fetcher: updFixture.fetcher,
        publicKeys: [updFixture.publicKeyB64],
        env: { POB2_RUNTIME_DIR: lockedRt, POB2_NO_CHANGELOG_NOTICE: "1" },
        platform: "win32",
      });
      fs.rmSync(heldLock, { force: true });
      assert.equal(skippedUpdate.code, 0, skippedUpdate.stdout + skippedUpdate.stderr);
      assert.match(skippedUpdate.stdout, /state=up_to_date \| update=available \|/);
      assert.match(skippedUpdate.stdout, /\nNote: Update skipped: Another pob2 process is/);
      assert.match(skippedUpdate.stdout, /\nHint: The update was not installed\./);
      assert.doesNotMatch(skippedUpdate.stdout, /Run `pob2 update` to install it/);

      const updRes = await capture(["update", "--json"], {
        fetcher: updFixture.fetcher,
        publicKeys: [updFixture.publicKeyB64],
        env: { POB2_RUNTIME_DIR: legacyRt, POB2_NO_CHANGELOG_NOTICE: "1" },
        platform: "win32",
      });
      assert.equal(updRes.code, 0, updRes.stdout + updRes.stderr);
      const updJson = record(updRes.stdout);
      assert.equal(updJson.ok, true);
      assert.equal(updJson.state, "updated");
      assert.equal(updJson.source, "github");
      assert.equal(updJson.releaseTag, "poe2-v0.2.0");
      assert.equal(updJson.localPobVersion, SIGNED_PIN_VERSION);
      assert.equal(updJson.upstreamCommit, SIGNED_PIN_COMMIT);
      assert.equal(updJson.signatureVerified, true);
      assert.equal(
        fs.existsSync(path.join(legacyRt, "engine", "PoE2", ".pob2_upstream_pin.json")),
        true,
      );

      updFixture.seenUrls.length = 0;
      const noopRes = await capture(["update", "--json"], {
        fetcher: updFixture.fetcher,
        publicKeys: [updFixture.publicKeyB64],
        env: { POB2_RUNTIME_DIR: legacyRt, POB2_NO_CHANGELOG_NOTICE: "1" },
        platform: "win32",
      });
      assert.equal(noopRes.code, 0, noopRes.stdout + noopRes.stderr);
      const noopJson = record(noopRes.stdout);
      assert.equal(noopJson.ok, true);
      assert.equal(noopJson.state, "up_to_date");
      assert.equal(noopJson.updateAvailable, false);
      assert.equal(
        updFixture.seenUrls.some((u) => u.endsWith(".zip")),
        false,
        `expected zero bundle downloads on matching tag+SHA-256, saw: ${updFixture.seenUrls.join(", ")}`,
      );

      const steadyCheck = await capture(["update", "--check"], {
        fetcher: updFixture.fetcher,
        publicKeys: [updFixture.publicKeyB64],
        env: { POB2_RUNTIME_DIR: legacyRt, POB2_NO_CHANGELOG_NOTICE: "1" },
        platform: "win32",
      });
      assert.equal(steadyCheck.code, 0, steadyCheck.stdout + steadyCheck.stderr);
      assert.match(steadyCheck.stdout, /state=up_to_date \| local=/);
      assert.doesNotMatch(steadyCheck.stdout, /update=available|An update is available/);

      // (c) Daemon `update` RPC defaults to signed GitHub dual bundles and switches to raw manifest on engine_ref.
      const daemonRt = path.join(tmp, "daemon-rt");
      writeLegacy0250Engine(path.join(daemonRt, "engine"));
      const daemonFixture = createSignedGithubReleaseFixture("poe2-v0.2.0");
      const manager = new DaemonManager({
        runtimeDir: daemonRt,
        token: "d".repeat(64),
        disableGlobalIdle: true,
        env: { POB2_RUNTIME_DIR: daemonRt, POB2_NO_PREWARM: "1" },
        platform: "win32",
        fetcher: daemonFixture.fetcher,
        publicKeys: [daemonFixture.publicKeyB64],
      });
      try {
        const rpcUpd = await manager.dispatch("update", { offline: false });
        assert.equal(rpcUpd.ok, true);
        assert.equal(rpcUpd.state, "updated");
        assert.equal(rpcUpd.source, "github");
        assert.equal(rpcUpd.releaseTag, "poe2-v0.2.0");
        assert.equal(rpcUpd.upstreamCommit, SIGNED_PIN_COMMIT);
        assert.equal(rpcUpd.signatureVerified, true);

        daemonFixture.seenUrls.length = 0;
        const rpcDevCheck = await manager.dispatch("update", {
          offline: false,
          check_only: true,
          engine_ref: "dev",
        });
        assert.equal(rpcDevCheck.ok, true);
        assert.equal(rpcDevCheck.remoteEngineRef, "dev");
        assert.ok(daemonFixture.seenUrls.includes(`GET ${buildPob2ManifestUrl("dev")}`));
        assert.equal(daemonFixture.seenUrls.includes(`GET ${POB2_CHANNEL_JSON_URL}`), false);
      } finally {
        await manager.dispatch("stop", {}).catch(() => undefined);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
