// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { isRecord, readOptionalString } from "@pob4agents/core";
import {
  type BridgeChildProcess,
  BridgeClient,
  type EngineLaunchSpec,
} from "@pob4agents/lua-bridge";
import {
  clearOfficialCnOverrideCache,
  loadOfficialCnOverrideBundle,
  loadOfficialCnOverridePayload,
} from "../src/bridge/cn_override_loader.js";

interface FakeEngineOptions {
  readonly caps: Readonly<Record<string, unknown>>;
  readonly versionLang?: string | undefined;
  readonly failSetCnOverrideCount?: number | undefined;
}

class FakeCnOverrideChild extends EventEmitter implements BridgeChildProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 42424;
  exitCode: number | null = null;
  killed = false;
  private buf = "";
  private cnOverrideFailuresRemaining: number;

  constructor(
    opts: FakeEngineOptions,
    receivedMethods: string[],
    receivedParams: Array<{ readonly method: string; readonly params: unknown }>,
  ) {
    super();
    this.cnOverrideFailuresRemaining = opts.failSetCnOverrideCount ?? 0;
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string) => {
      this.buf += chunk;
      let nl = this.buf.indexOf("\n");
      while (nl >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (line.length > 0) {
          const req: unknown = JSON.parse(line);
          if (isRecord(req)) {
            const id = req.id;
            const method = readOptionalString(req, "method") ?? "";
            receivedMethods.push(method);
            receivedParams.push({ method, params: req.params });
            if (method === "version") {
              this.stdout.write(
                `${JSON.stringify({
                  id,
                  result: {
                    pobVersion: "0.27.0",
                    caps: opts.caps,
                    ...(opts.versionLang !== undefined ? { lang: opts.versionLang } : {}),
                  },
                })}\n`,
              );
            } else if (method === "set_cn_override") {
              if (this.cnOverrideFailuresRemaining > 0) {
                this.cnOverrideFailuresRemaining -= 1;
                this.stdout.write(
                  `${JSON.stringify({
                    id,
                    error: { code: "lua_error", message: "simulated set_cn_override failure" },
                  })}\n`,
                );
              } else {
                this.stdout.write(
                  `${JSON.stringify({ id, result: { ok: true, applied: 4000, rev: 1 } })}\n`,
                );
              }
            } else if (method === "set_locale") {
              const lang = isRecord(req.params) ? readOptionalString(req.params, "lang") : "zh-CN";
              this.stdout.write(
                `${JSON.stringify({ id, result: { ok: true, lang, translate: lang !== "en", twFallback: false } })}\n`,
              );
            } else {
              this.stdout.write(`${JSON.stringify({ id, result: { ok: true } })}\n`);
            }
          }
        }
        nl = this.buf.indexOf("\n");
      }
    });
    queueMicrotask(() => {
      this.stdout.write(`${JSON.stringify({ event: "gate_result", data: { ok: true } })}\n`);
      this.stdout.write(
        `${JSON.stringify({ event: "hello", data: { pobVersion: "0.27.0", bridge: "0.2.0" } })}\n`,
      );
    });
  }

  kill(): boolean {
    if (!this.killed) {
      this.killed = true;
      this.exitCode = 0;
      this.emit("exit", 0, null);
    }
    return true;
  }
}

function createFakeEngineSpawner(opts: FakeEngineOptions): {
  readonly spawner: (spec: EngineLaunchSpec) => BridgeChildProcess;
  readonly receivedMethods: string[];
  readonly receivedParams: Array<{ readonly method: string; readonly params: unknown }>;
} {
  const receivedMethods: string[] = [];
  const receivedParams: Array<{ readonly method: string; readonly params: unknown }> = [];
  return {
    spawner: () => new FakeCnOverrideChild(opts, receivedMethods, receivedParams),
    receivedMethods,
    receivedParams,
  };
}

const FAKE_SPEC: EngineLaunchSpec = {
  exe: "fake-luajit",
  args: [],
  cwd: ".",
  env: {},
  gameDir: ".",
  dataRoot: ".",
  bridgeLua: "bridge.lua",
  runnerLua: "headless_runner.lua",
  backend: "custom-cmd",
};

describe("@pob4agents/lua-bridge CN override loader and BridgeClient lazy injection", () => {
  it("loads and caches the single-source 4-goldmine CN override bundle from repo SSOT assets", () => {
    clearOfficialCnOverrideCache();
    const first = loadOfficialCnOverrideBundle();
    assert.ok(first !== null);
    assert.ok(first.stats.gems >= 1_228);
    assert.ok(first.stats.passives >= 1_250);
    assert.ok(first.stats.items >= 800);
    assert.ok(first.stats.uniques >= 30);
    assert.ok(first.stats.merged >= 700);

    const second = loadOfficialCnOverrideBundle();
    assert.equal(second, first, "expected cached bundle reference for identical dataDir");

    const payload = loadOfficialCnOverridePayload();
    assert.ok(payload !== null);
    assert.equal(payload.gems["Lundara's Gale"], "兰拉之飓风");

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-empty-cn-ov-"));
    try {
      assert.equal(loadOfficialCnOverrideBundle({ dataDir: emptyDir }), null);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("injects set_cn_override before set_locale on zh-CN startup when engine advertises caps.cnOverride", async () => {
    const fake = createFakeEngineSpawner({
      caps: { localeSwitch: true, cnOverride: true },
      versionLang: "zh-CN",
    });
    const client = new BridgeClient({
      engineDir: ".",
      runtimeDir: ".",
      lang: "zh-CN",
      launchSpecOverride: FAKE_SPEC,
      spawnChild: fake.spawner,
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true);
      assert.equal(client.getCaps().cnOverride, true);
      assert.deepEqual(fake.receivedMethods, ["version", "set_cn_override", "set_locale"]);
      const ovCall = fake.receivedParams[1];
      assert.ok(ovCall !== undefined && isRecord(ovCall.params));
      assert.ok(isRecord(ovCall.params.gems) && Object.keys(ovCall.params.gems).length >= 1_228);
    } finally {
      await client.close();
    }
  });

  it("skips set_cn_override on en/zh-TW startup, syncs version.lang, and lazily injects once on setLocale('zh-CN')", async () => {
    const fakeEn = createFakeEngineSpawner({
      caps: { localeSwitch: true, cnOverride: true },
      versionLang: "en",
    });
    const clientEn = new BridgeClient({
      engineDir: ".",
      runtimeDir: ".",
      lang: "en",
      launchSpecOverride: FAKE_SPEC,
      spawnChild: fakeEn.spawner,
    });
    try {
      const started = await clientEn.start();
      assert.equal(started.ok, true);
      assert.deepEqual(fakeEn.receivedMethods, ["version", "set_locale"]);

      // Dynamic switch to zh-CN injects set_cn_override once before set_locale
      await clientEn.setLocale("zh-CN");
      assert.deepEqual(fakeEn.receivedMethods, [
        "version",
        "set_locale",
        "set_cn_override",
        "set_locale",
      ]);

      // Subsequent switch to zh-TW and back to zh-CN must NOT re-push set_cn_override
      await clientEn.setLocale("zh-TW");
      await clientEn.setLocale("zh-CN");
      assert.equal(
        fakeEn.receivedMethods.filter((m) => m === "set_cn_override").length,
        1,
        "expected set_cn_override at most once per worker generation",
      );
    } finally {
      await clientEn.close();
    }

    // Unspecified options.lang with engine version.lang = zh-TW syncs locale and skips CN override
    const fakeTw = createFakeEngineSpawner({
      caps: { localeSwitch: true, cnOverride: true },
      versionLang: "zh-TW",
    });
    const clientTw = new BridgeClient({
      engineDir: ".",
      runtimeDir: ".",
      launchSpecOverride: FAKE_SPEC,
      spawnChild: fakeTw.spawner,
    });
    try {
      const started = await clientTw.start();
      assert.equal(started.ok, true);
      assert.equal(clientTw.getLocale(), "zh-TW");
      assert.deepEqual(fakeTw.receivedMethods, ["version", "set_locale"]);
    } finally {
      await clientTw.close();
    }
  });

  it("surfaces set_cn_override RPC failures explicitly on startup and runtime setLocale instead of swallowing them", async () => {
    const fakeStartFail = createFakeEngineSpawner({
      caps: { localeSwitch: true, cnOverride: true },
      versionLang: "zh-CN",
      failSetCnOverrideCount: 1,
    });
    const clientStartFail = new BridgeClient({
      engineDir: ".",
      runtimeDir: ".",
      lang: "zh-CN",
      launchSpecOverride: FAKE_SPEC,
      spawnChild: fakeStartFail.spawner,
    });
    try {
      const started = await clientStartFail.start();
      assert.equal(started.ok, false);
      if (!started.ok) {
        assert.match(started.error.message, /simulated set_cn_override failure/);
      }
      assert.equal(clientStartFail.isAlive(), false);
    } finally {
      await clientStartFail.close();
    }

    // Runtime switch failure rejects and allows retry once downstream recovers
    const fakeSwitchFail = createFakeEngineSpawner({
      caps: { localeSwitch: true, cnOverride: true },
      versionLang: "en",
      failSetCnOverrideCount: 1,
    });
    const clientSwitchFail = new BridgeClient({
      engineDir: ".",
      runtimeDir: ".",
      lang: "en",
      launchSpecOverride: FAKE_SPEC,
      spawnChild: fakeSwitchFail.spawner,
    });
    try {
      const started = await clientSwitchFail.start();
      assert.equal(started.ok, true);
      await assert.rejects(
        () => clientSwitchFail.setLocale("zh-CN"),
        /simulated set_cn_override failure/,
      );
      assert.equal(clientSwitchFail.getLocale(), "en");
      // Retry succeeds now that the failure budget is exhausted
      await clientSwitchFail.setLocale("zh-CN");
      assert.equal(clientSwitchFail.getLocale(), "zh-CN");
    } finally {
      await clientSwitchFail.close();
    }
  });

  it("skips set_cn_override when engine does not advertise caps.cnOverride", async () => {
    const fake = createFakeEngineSpawner({ caps: { localeSwitch: true }, versionLang: "zh-CN" });
    const client = new BridgeClient({
      engineDir: ".",
      runtimeDir: ".",
      lang: "zh-CN",
      launchSpecOverride: FAKE_SPEC,
      spawnChild: fake.spawner,
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true);
      assert.equal(client.getCaps().cnOverride, undefined);
      assert.deepEqual(fake.receivedMethods, ["version", "set_locale"]);
    } finally {
      await client.close();
    }
  });
});
