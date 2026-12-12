// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { isRecord, RELEASES_URL } from "@pob4agents/core";
import { CLI_VERSION, type CliRunOptions, runCli } from "@pob4agents/pob2-cli";
import {
  buildPob2ManifestUrl,
  type HttpFetcher,
  POB2_GITCODE_CHANNEL_JSON_URL,
  POB2_GITCODE_RELEASES_URL,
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

describe("pob2 update --check --cli", () => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-release-"));
  after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const baseOptions: CliRunOptions = {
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

  it("parses --engine-ref on bootstrap/update, defaults to master, and rejects unsafe refs", async () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-engine-ref-"));
    try {
      let fetchCalls = 0;
      const seenUrls: string[] = [];
      const refFetcher: HttpFetcher = async (url) => {
        fetchCalls += 1;
        seenUrls.push(url);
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

      // 4. Default (no --engine-ref) strictly targets master.
      seenUrls.length = 0;
      const defaultCheck = await capture(["update", "--check", "--json"], {
        fetcher: refFetcher,
        env,
        platform: "win32",
      });
      assert.equal(defaultCheck.code, 0, defaultCheck.stdout + defaultCheck.stderr);
      assert.ok(seenUrls.includes(buildPob2ManifestUrl("master")));
      assert.equal(seenUrls.includes(buildPob2ManifestUrl("dev")), false);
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
      const env = { POB2_RUNTIME_DIR: rt, POB2_NO_CHANGELOG_NOTICE: "1" };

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
});
