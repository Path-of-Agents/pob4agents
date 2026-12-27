// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CHANGELOG_BEGIN_MARKER, RELEASES_URL } from "@pob4agents/core";
import { resolveRuntimeDir } from "@pob4agents/platform";
import {
  CHANGELOG_SEEN_FILENAME,
  consumeStartupChangelogNotice,
  readSeenVersion,
  runCli,
  shouldRunStartupChangelogNotice,
  writeSeenVersion,
} from "@pob4agents/pob2-cli";
import { createCliSuccessEnvelopeSchema } from "@pob4agents/schema";
import { POB2_GITCODE_RELEASES_URL } from "@pob4agents/updater";
import { z } from "zod";
import { setActiveLang } from "../src/locale/locale_cfg.js";

const FIXTURE_CHANGELOG = `# PoE2 Changelog

## poe2-v0.1.3

### 中文
静默小补丁 0.1.3。

### English
Silent patch 0.1.3.

## poe2-v0.1.2
<!-- announce -->

### 中文
重大更新 0.1.2：新增构筑对比与碑牌查价。

### English
Major update 0.1.2: added build comparison and tablet pricing.

## poe2-v0.1.1

### 中文
静默修复 0.1.1。

### English
Silent fix 0.1.1.

## poe2-v0.1.0
<!-- announce -->

### 中文
初始版本 0.1.0。

### English
Initial release 0.1.0.
`;

const ChangelogCliEnvelopeSchema = createCliSuccessEnvelopeSchema({
  installed: z.string(),
  since: z.string().nullable(),
  lang: z.enum(["zh-CN", "zh-TW", "en"]),
  announcedOnly: z.boolean(),
  versions: z.array(z.string()),
  notes: z.array(
    z.object({
      version: z.string(),
      announced: z.boolean(),
      text: z.string(),
    }),
  ),
  text: z.string(),
  truncated: z.boolean(),
  releasesUrl: z.string(),
});

interface TempSandbox {
  readonly rootDir: string;
  readonly runtimeDir: string;
  readonly assetsDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  cleanup(): void;
}

function createSandbox(changelogMarkdown?: string): TempSandbox {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-changelog-test-"));
  const runtimeDir = path.join(rootDir, "runtime");
  const assetsDir = path.join(rootDir, "assets");
  const luaDir = path.join(assetsDir, "lua");
  const dataDir = path.join(assetsDir, "data");
  fs.mkdirSync(luaDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(luaDir, "headless_runner.lua"), "-- stub\n", "utf8");
  fs.writeFileSync(path.join(dataDir, "mechanics_facts.json"), "{}\n", "utf8");
  fs.writeFileSync(path.join(dataDir, "modsview_weights.json.gz"), "stub", "utf8");
  if (changelogMarkdown !== undefined) {
    fs.writeFileSync(path.join(dataDir, "CHANGELOG.md"), changelogMarkdown, "utf8");
  }

  const env: NodeJS.ProcessEnv = {
    POB2_RUNTIME_DIR: runtimeDir,
    POB2_ASSETS_DIR: assetsDir,
    POB2_NO_SKILL_SYNC: "1",
  };

  return {
    rootDir,
    runtimeDir,
    assetsDir,
    env,
    cleanup() {
      fs.rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

async function captureCli(
  argv: readonly string[],
  env: Readonly<NodeJS.ProcessEnv>,
  version?: string,
  homeDir?: string,
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runCli(
    argv,
    {
      stdout: (chunk) => {
        stdout += chunk;
      },
      stderr: (chunk) => {
        stderr += chunk;
      },
    },
    { env, version, ...(homeDir !== undefined ? { homeDir } : {}) },
  );
  return { code, stdout, stderr };
}

const NOTICE_LINE =
  /^\[pob2\] (?:Updated from \S+ to \S+; run `pob2 changelog --since \S+` to read the release notes\.|已从 \S+ 更新到 \S+；运行 `pob2 changelog --since \S+` 查看更新说明。)$/;

/** The startup notice is one line on stderr; stdout never carries it or the notes. */
function hasNotice(res: { readonly stdout: string; readonly stderr: string }): boolean {
  assert.equal(res.stdout.includes(CHANGELOG_BEGIN_MARKER), false, "notes must not reach stdout");
  return res.stderr.split("\n").some((line) => NOTICE_LINE.test(line));
}

describe("@pob4agents/pob2-cli changelog and startup watermark", () => {
  it("resolves runtime dir from env override and platform defaults", () => {
    const sandbox = createSandbox();
    try {
      const explicitDir = path.join(sandbox.rootDir, "custom-runtime");
      const fakeLocalAppData = path.join(sandbox.rootDir, "local-app-data");
      const fakeHome = path.join(sandbox.rootDir, "user-home");
      const pob2Home = path.join(sandbox.rootDir, "pob2-home");
      const resolve = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string =>
        resolveRuntimeDir(undefined, { env, platform, homeDir: fakeHome });

      assert.equal(resolve({ POB2_RUNTIME_DIR: explicitDir }, "linux"), path.resolve(explicitDir));
      assert.equal(resolve({ POB2_HOME: pob2Home }, "linux"), path.join(pob2Home, ".runtime"));
      assert.equal(
        resolve({ LOCALAPPDATA: fakeLocalAppData }, "win32"),
        path.join(fakeLocalAppData, "pob4agents2"),
      );
      assert.equal(resolve({}, "win32"), path.join(fakeHome, ".pob4agents2"));
      assert.equal(resolve({}, "linux"), path.join(fakeHome, ".local", "share", "pob4agents2"));
    } finally {
      sandbox.cleanup();
    }
  });

  it("fresh install seeds watermark silently without printing release notes", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      assert.equal(readSeenVersion(sandbox.runtimeDir), null);
      const res = await captureCli(["assets"], sandbox.env, "0.1.2");
      assert.equal(res.code, 0);
      assert.equal(hasNotice(res), false);
      assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.2");
    } finally {
      sandbox.cleanup();
    }
  });

  it("CLI runtime dir honours POB2_HOME like the updater and daemon client", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      const pob2Home = path.join(sandbox.rootDir, "pob2-home");
      const env: NodeJS.ProcessEnv = { POB2_HOME: pob2Home, POB2_ASSETS_DIR: sandbox.assetsDir };
      const res = await captureCli(["assets"], env, "0.1.2", path.join(sandbox.rootDir, "home"));
      assert.equal(res.code, 0);
      assert.equal(readSeenVersion(path.join(pob2Home, ".runtime")), "0.1.2");
    } finally {
      sandbox.cleanup();
    }
  });

  it("same version stays silent on fast path without reading CHANGELOG.md", () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      writeSeenVersion(sandbox.runtimeDir, "0.1.2");
      const brokenAssetsEnv: NodeJS.ProcessEnv = {
        POB2_RUNTIME_DIR: sandbox.runtimeDir,
        POB2_ASSETS_DIR: path.join(sandbox.rootDir, "does-not-exist"),
      };
      const notice = consumeStartupChangelogNotice({
        currentVersion: "0.1.2",
        env: brokenAssetsEnv,
      });
      assert.equal(notice, null);
    } finally {
      sandbox.cleanup();
    }
  });

  it("silent patch upgrade 0.1.0 -> 0.1.1 advances watermark silently", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      writeSeenVersion(sandbox.runtimeDir, "0.1.0");
      const res = await captureCli(["assets"], sandbox.env, "0.1.1");
      assert.equal(res.code, 0);
      assert.equal(hasNotice(res), false);
      assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.1");
    } finally {
      sandbox.cleanup();
    }
  });

  it("announced upgrade 0.1.0 -> 0.1.2 says so in one stderr line once, then stays silent", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      writeSeenVersion(sandbox.runtimeDir, "0.1.0");
      const first = await captureCli(["assets"], sandbox.env, "0.1.2");
      assert.equal(first.code, 0);
      // zh-CN, the default display language.
      assert.equal(
        first.stderr,
        "[pob2] 已从 0.1.0 更新到 0.1.2；运行 `pob2 changelog --since 0.1.0` 查看更新说明。\n",
      );
      assert.equal(first.stdout.includes("重大更新 0.1.2"), false);
      assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.2");

      const second = await captureCli(["assets"], sandbox.env, "0.1.2");
      assert.equal(second.code, 0);
      assert.equal(hasNotice(second), false);
    } finally {
      sandbox.cleanup();
    }
  });

  it("speaks the language pob2 lang saved, as pob2 changelog does for the notes", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      writeSeenVersion(sandbox.runtimeDir, "0.1.0");
      setActiveLang("en", sandbox.runtimeDir, sandbox.env);
      const res = await captureCli(["assets"], sandbox.env, "0.1.2");
      assert.equal(res.code, 0);
      assert.ok(hasNotice(res));
      assert.equal(
        res.stderr,
        "[pob2] Updated from 0.1.0 to 0.1.2; run `pob2 changelog --since 0.1.0` to read the release notes.\n",
      );
      const notes = await captureCli(["changelog", "--since", "0.1.0"], sandbox.env, "0.1.2");
      assert.equal(notes.code, 0);
      assert.ok(notes.stdout.includes("Major update 0.1.2"));
      assert.equal(notes.stdout.includes("重大更新 0.1.2"), false);
    } finally {
      sandbox.cleanup();
    }
  });

  it("skips watermark on --json and excluded commands without advancing it", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      writeSeenVersion(sandbox.runtimeDir, "0.1.0");

      const jsonRun = await captureCli(["assets", "--json"], sandbox.env, "0.1.2");
      assert.equal(jsonRun.code, 0);
      const parsedJson: unknown = JSON.parse(jsonRun.stdout);
      assert.ok(
        typeof parsedJson === "object" &&
          parsedJson !== null &&
          Reflect.get(parsedJson, "ok") === true,
      );
      assert.equal(hasNotice(jsonRun), false);
      assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.0");

      const clRes = await captureCli(["changelog"], sandbox.env, "0.1.2");
      assert.equal(clRes.code, 0);
      assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.0");

      const outTxt = path.join(sandbox.rootDir, "out.txt");
      for (const excluded of [
        ["--help"],
        ["--version"],
        ["assets", "--quiet"],
        ["assets", "--compact"],
        ["assets", "-o", outTxt],
        ["assets", "--out", outTxt],
        ["assets", `--out=${outTxt}`],
      ]) {
        const res = await captureCli(excluded, sandbox.env, "0.1.2");
        assert.equal(res.code, 0);
        assert.equal(hasNotice(res), false);
        assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.0");
      }

      for (const cmd of ["export", "import", "save", "bootstrap", "update", "setup"]) {
        assert.equal(shouldRunStartupChangelogNotice(cmd, [cmd], 0), false);
      }

      const nextNonJson = await captureCli(["assets"], sandbox.env, "0.1.2");
      assert.equal(nextNonJson.code, 0);
      assert.ok(hasNotice(nextNonJson));
      assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.2");
    } finally {
      sandbox.cleanup();
    }
  });

  it("does not advance watermark when bundled CHANGELOG.md is missing on disk", async () => {
    const sandbox = createSandbox();
    try {
      writeSeenVersion(sandbox.runtimeDir, "0.1.0");
      const first = await captureCli(["assets"], sandbox.env, "0.1.2");
      assert.equal(first.code, 0);
      assert.equal(hasNotice(first), false);
      assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.0");

      fs.writeFileSync(
        path.join(sandbox.assetsDir, "data", "CHANGELOG.md"),
        FIXTURE_CHANGELOG,
        "utf8",
      );
      const second = await captureCli(["assets"], sandbox.env, "0.1.2");
      assert.equal(second.code, 0);
      assert.ok(hasNotice(second));
      assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.2");
    } finally {
      sandbox.cleanup();
    }
  });

  it("suppresses startup notice when POB2_NO_CHANGELOG_NOTICE is truthy", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      writeSeenVersion(sandbox.runtimeDir, "0.1.0");
      for (const flag of ["1", "true", "yes", "TRUE"]) {
        const env: NodeJS.ProcessEnv = {
          ...sandbox.env,
          POB2_NO_CHANGELOG_NOTICE: flag,
        };
        const res = await captureCli(["assets"], env, "0.1.2");
        assert.equal(res.code, 0);
        assert.equal(hasNotice(res), false);
        assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.0");
      }
    } finally {
      sandbox.cleanup();
    }
  });

  it("supports pob2 changelog flags including --since, --announced-only, --mark-seen, and --json", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      const plain = await captureCli(
        ["changelog", "--since", "0.1.0", "--announced-only", "--lang", "en"],
        sandbox.env,
        "0.1.3",
      );
      assert.equal(plain.code, 0);
      assert.ok(plain.stdout.includes(CHANGELOG_BEGIN_MARKER));
      assert.ok(plain.stdout.includes("## v0.1.2\n\nMajor update 0.1.2"));
      assert.equal(plain.stdout.includes("Silent patch 0.1.3"), false);
      assert.equal(readSeenVersion(sandbox.runtimeDir), null);

      const plainMulti = await captureCli(
        ["changelog", "--limit", "2", "--lang", "zh-CN"],
        sandbox.env,
        "0.1.3",
      );
      assert.equal(plainMulti.code, 0);
      const idx013 = plainMulti.stdout.indexOf("## v0.1.3");
      const idx012 = plainMulti.stdout.indexOf("## v0.1.2");
      assert.ok(
        idx013 >= 0 && idx012 > idx013,
        `Expected ## v0.1.3 and ## v0.1.2 headings in plain changelog output, got:\n${plainMulti.stdout}`,
      );

      const jsonRes = await captureCli(
        [
          "changelog",
          "--since",
          "0.1.0",
          "--announced-only",
          "--mark-seen",
          "--lang",
          "en",
          "--json",
        ],
        sandbox.env,
        "0.1.3",
      );
      assert.equal(jsonRes.code, 0);
      const envelope = ChangelogCliEnvelopeSchema.parse(JSON.parse(jsonRes.stdout));
      assert.equal(envelope.ok, true);
      assert.equal(envelope.game, "poe2");
      assert.equal(envelope.installed, "0.1.3");
      assert.equal(envelope.since, "0.1.0");
      assert.equal(envelope.lang, "en");
      assert.equal(envelope.announcedOnly, true);
      assert.deepEqual(envelope.versions, ["0.1.2"]);
      assert.equal(readSeenVersion(sandbox.runtimeDir), "0.1.3");
      assert.equal(
        fs.readFileSync(path.join(sandbox.runtimeDir, CHANGELOG_SEEN_FILENAME), "utf8").trim(),
        "0.1.3",
      );
    } finally {
      sandbox.cleanup();
    }
  });

  it("returns empty release notes gracefully when CHANGELOG.md is absent on disk", async () => {
    const sandbox = createSandbox();
    try {
      const res = await captureCli(["changelog", "--json"], sandbox.env, "0.1.0");
      assert.equal(res.code, 0);
      const envelope = ChangelogCliEnvelopeSchema.parse(JSON.parse(res.stdout));
      assert.deepEqual(envelope.versions, []);
      assert.equal(envelope.text, "");
    } finally {
      sandbox.cleanup();
    }
  });

  it("resolves releasesUrl to GitCode via --source gitcode, POB2_SOURCE=gitcode, or persisted update_state.json", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      // 1. Explicit --source gitcode sets GitCode releasesUrl in both JSON and truncated text.
      const flagRes = await captureCli(
        ["changelog", "--source", "gitcode", "--limit", "1", "--json"],
        sandbox.env,
        "0.1.3",
      );
      assert.equal(flagRes.code, 0, flagRes.stdout + flagRes.stderr);
      const flagEnv = ChangelogCliEnvelopeSchema.parse(JSON.parse(flagRes.stdout));
      assert.equal(flagEnv.releasesUrl, POB2_GITCODE_RELEASES_URL);
      assert.equal(flagEnv.truncated, true);
      assert.ok(flagEnv.text.includes(POB2_GITCODE_RELEASES_URL));

      // 2. Persisted update_state.json with source="gitcode" routes default changelog & startup notice to GitCode.
      fs.mkdirSync(sandbox.runtimeDir, { recursive: true });
      fs.writeFileSync(
        path.join(sandbox.runtimeDir, "update_state.json"),
        `${JSON.stringify({
          game: "poe2",
          state: "updated",
          source: "gitcode",
          engineDir: path.join(sandbox.runtimeDir, "engine"),
        })}\n`,
        "utf8",
      );
      const persistedRes = await captureCli(
        ["changelog", "--limit", "1", "--json"],
        sandbox.env,
        "0.1.3",
      );
      assert.equal(persistedRes.code, 0, persistedRes.stdout + persistedRes.stderr);
      const persistedEnv = ChangelogCliEnvelopeSchema.parse(JSON.parse(persistedRes.stdout));
      assert.equal(persistedEnv.releasesUrl, POB2_GITCODE_RELEASES_URL);
      assert.ok(persistedEnv.text.includes(POB2_GITCODE_RELEASES_URL));

      // 3. Explicit --source github overrides persisted gitcode source back to GitHub.
      const overrideRes = await captureCli(
        ["changelog", "--source", "github", "--limit", "1", "--json"],
        sandbox.env,
        "0.1.3",
      );
      assert.equal(overrideRes.code, 0, overrideRes.stdout + overrideRes.stderr);
      const overrideEnv = ChangelogCliEnvelopeSchema.parse(JSON.parse(overrideRes.stdout));
      assert.equal(overrideEnv.releasesUrl, RELEASES_URL);
      assert.ok(overrideEnv.text.includes(RELEASES_URL));

      // 4. Invalid --source is rejected with exit 1.
      const badSource = await captureCli(
        ["changelog", "--source", "bogus", "--json"],
        sandbox.env,
        "0.1.3",
      );
      assert.equal(badSource.code, 1);
      assert.match(badSource.stdout, /POE2-INVALID-ARGS/);
    } finally {
      sandbox.cleanup();
    }
  });

  it("resolves changelog releasesUrl per active engineDir when another engine saved a different source last", async () => {
    const sandbox = createSandbox(FIXTURE_CHANGELOG);
    try {
      const engA = path.join(sandbox.rootDir, "engine-gitcode");
      const engB = path.join(sandbox.rootDir, "engine-github");
      fs.mkdirSync(sandbox.runtimeDir, { recursive: true });
      fs.mkdirSync(engA, { recursive: true });
      fs.mkdirSync(engB, { recursive: true });

      const keyA =
        process.platform === "win32" ? path.resolve(engA).toLowerCase() : path.resolve(engA);
      const keyB =
        process.platform === "win32" ? path.resolve(engB).toLowerCase() : path.resolve(engB);
      // Engine B was written last, so top-level backward-compat fields belong to B ("github"),
      // while per-engine `engines` preserves A's "gitcode" source.
      fs.writeFileSync(
        path.join(sandbox.runtimeDir, "update_state.json"),
        `${JSON.stringify({
          game: "poe2",
          state: "updated",
          engineDir: engB,
          source: "github",
          engines: {
            [keyA]: { game: "poe2", state: "updated", engineDir: engA, source: "gitcode" },
            [keyB]: { game: "poe2", state: "updated", engineDir: engB, source: "github" },
          },
        })}\n`,
        "utf8",
      );

      const resA = await captureCli(
        ["changelog", "--limit", "1", "--json"],
        { ...sandbox.env, POB2_ENGINE_DIR: engA },
        "0.1.3",
      );
      assert.equal(resA.code, 0, resA.stdout + resA.stderr);
      const envA = ChangelogCliEnvelopeSchema.parse(JSON.parse(resA.stdout));
      assert.equal(envA.releasesUrl, POB2_GITCODE_RELEASES_URL);

      const resB = await captureCli(
        ["changelog", "--limit", "1", "--json"],
        { ...sandbox.env, POB2_ENGINE_DIR: engB },
        "0.1.3",
      );
      assert.equal(resB.code, 0, resB.stdout + resB.stderr);
      const envB = ChangelogCliEnvelopeSchema.parse(JSON.parse(resB.stdout));
      assert.equal(envB.releasesUrl, RELEASES_URL);
    } finally {
      sandbox.cleanup();
    }
  });
});
