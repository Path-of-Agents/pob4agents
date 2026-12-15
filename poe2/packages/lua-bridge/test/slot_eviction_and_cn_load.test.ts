// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import {
  AppError,
  isRecord,
  readOptionalString,
  shareCodeToXml,
  xmlToShareCode,
} from "@pob4agents/core";
import {
  type BridgeChildProcess,
  BridgeClient,
  BridgePool,
  type EngineLaunchSpec,
  isValidEngineDir,
} from "@pob4agents/lua-bridge";

const SYNTHETIC_CN_0_5_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" targetVersion="0_1" mainSocketGroup="1" className="Mercenary" ascendClassName="Witchhunter"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="9" ascendClassId="2" nodes="244,364,2847,2864">
      <WeaponSet1 nodes="2847"/>
      <WeaponSet2 nodes="2864"/>
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Crossbow Shot" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="customMods" string="+20 生命上限&#10;生命上限提高 5%&#10;+100 to Spirit&#10;晕眩阈值提高 25%"/>
    </ConfigSet>
  </Config>
  <Items activeItemSet="1" useSecondWeaponSet="false">
    <Item id="1">Rarity: RARE
雷霆 之环
Ruby Ring
Item Level: 80
Implicits: 1
+28% to Fire Resistance
+88 生命上限
闪电伤害提高 24%
{desecrated}+15% 火焰与混沌抗性
</Item>
    <Item id="2">Rarity: UNIQUE
From Nothing
Diamond
Implicits: 0
异灵之体范围内的天赋可以在
without being connected to your tree
</Item>
    <ItemSet id="1" useSecondWeaponSet="false" title="Default">
      <Slot name="Ring 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Notes>WeGame PoE2 CN Synthetic Sample (0_5)
[import] Untranslated mod preserved: +88 生命上限
[import] Untranslated rune preserved: 高级风暴符文</Notes>
</PathOfBuilding2>`;

const SYNTHETIC_CN_1_0_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" targetVersion="0_1" mainSocketGroup="1" className="Mercenary" ascendClassName="Gemling Legionnaire"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="9" ascendClassId="3" nodes="244,364"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" mainActiveSkill="1">
        <Gem nameSpec="Glacial Bolt" level="18" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default">
      <Input name="customMods" string="+20 生命上限&#10;咒符效果的持续时间提高 30%&#10;+1 Charm Slot"/>
    </ConfigSet>
  </Config>
  <Items activeItemSet="1" useSecondWeaponSet="false">
    <Item id="1">Rarity: RARE
寒霜 迅步
Cinched Boots
Item Level: 81
Sockets: S
Rune: 高级风暴符文
Implicits: 1
{enchant}{rune}+18% to Lightning Resistance
30% increased Movement Speed
+95 生命上限
</Item>
    <ItemSet id="1" useSecondWeaponSet="false" title="Default">
      <Slot name="Boots" itemId="1"/>
    </ItemSet>
  </Items>
  <Notes>WeGame PoE2 CN Synthetic Sample (1_0)
[import] Untranslated mod preserved: +95 生命上限</Notes>
</PathOfBuilding2>`;

const SYNTHETIC_INTL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" targetVersion="0_1" mainSocketGroup="1" className="Ranger" ascendClassName="Deadeye"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="2" ascendClassId="1" nodes="50459,13828,1140,56651,38143"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Lightning Arrow" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Tempest Bow
Gemini Bow
Quality: 20
Implicits: 0
Adds 20 to 40 Physical Damage
</Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1" title="Default"/>
  </Config>
</PathOfBuilding2>`;

function makeFakeLaunchSpec(): EngineLaunchSpec {
  return {
    exe: process.execPath,
    args: ["-e", ""],
    cwd: os.tmpdir(),
    env: {},
    gameDir: os.tmpdir(),
    dataRoot: os.tmpdir(),
    bridgeLua: path.join(os.tmpdir(), "bridge.lua"),
    runnerLua: path.join(os.tmpdir(), "headless_runner.lua"),
    backend: "custom-cmd",
  };
}

class AsyncExitMockChild extends EventEmitter implements BridgeChildProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid: number;
  exitCode: number | null = null;
  killed = false;
  private stdinBuf = "";
  private readonly asyncExitDelayMs: number;
  private readonly onKilled: () => void;

  constructor(
    pid: number,
    asyncExitDelayMs: number,
    onRpc: (
      child: AsyncExitMockChild,
      req: { id: number; method: string; params: Record<string, unknown> },
    ) => void,
    onKilled: () => void,
  ) {
    super();
    this.pid = pid;
    this.asyncExitDelayMs = asyncExitDelayMs;
    this.onKilled = onKilled;
    this.stdin.on("data", (chunk: Buffer | string) => {
      this.stdinBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let nl = this.stdinBuf.indexOf("\n");
      while (nl >= 0) {
        const line = this.stdinBuf.slice(0, nl).trim();
        this.stdinBuf = this.stdinBuf.slice(nl + 1);
        if (line.length > 0) {
          const parsed: unknown = JSON.parse(line);
          if (isRecord(parsed)) {
            const id = typeof parsed.id === "number" ? parsed.id : -1;
            const method = typeof parsed.method === "string" ? parsed.method : "";
            const params = isRecord(parsed.params) ? parsed.params : {};
            onRpc(this, { id, method, params });
          }
        }
        nl = this.stdinBuf.indexOf("\n");
      }
    });
  }

  emitLine(obj: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(obj)}\n`);
  }

  kill(): boolean {
    if (this.killed) {
      return true;
    }
    this.killed = true;
    if (this.asyncExitDelayMs <= 0) {
      this.exitCode = 0;
      this.onKilled();
      this.emit("exit", 0, null);
      return true;
    }
    setTimeout(() => {
      this.exitCode = 0;
      this.onKilled();
      this.emit("exit", 0, null);
    }, this.asyncExitDelayMs);
    return true;
  }
}

function resolveLiveEngineDir(): string {
  for (const raw of [process.env.POB2_ENGINE_DIR, process.env.POB2_ROOT]) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length > 0 && isValidEngineDir(trimmed)) {
      return trimmed;
    }
  }
  return "";
}

describe("BridgePool bounded live-slot eviction and CN build loading", () => {
  it("validates maxLiveSlots option strictly", () => {
    for (const bad of [0, -2, 1.5, Number.NaN]) {
      assert.throws(
        () =>
          new BridgePool({
            maxLiveSlots: bad,
            clientFactory: (slotName) =>
              new BridgeClient({
                slotName,
                engineDir: os.tmpdir(),
                runtimeDir: os.tmpdir(),
                launchSpecOverride: makeFakeLaunchSpec(),
              }),
          }),
        (error: unknown) => error instanceof AppError && error.code === "POE2-INVALID-ARGS",
      );
    }
  });

  it("caps live named slots at maxLiveSlots across 19 targets, evicting unloaded prewarmed main first and awaiting child exit", async () => {
    let nextPid = 1000;
    let liveProcesses = 0;
    let peakLiveProcesses = 0;
    const evictedOrder: string[] = [];
    const loadedCodeBySlot = new Map<string, string>();

    const pool = new BridgePool({
      maxLiveSlots: 4,
      initialSlots: ["main"],
      clientFactory: (slotName) =>
        new BridgeClient({
          slotName,
          engineDir: os.tmpdir(),
          runtimeDir: os.tmpdir(),
          launchSpecOverride: makeFakeLaunchSpec(),
          skipVersionProbe: true,
          spawnChild: () => {
            liveProcesses += 1;
            peakLiveProcesses = Math.max(peakLiveProcesses, liveProcesses);
            let procCode = "";
            const child = new AsyncExitMockChild(
              nextPid++,
              5,
              (c, req) => {
                if (req.method === "import_code") {
                  procCode = readOptionalString(req.params, "code") ?? "";
                  loadedCodeBySlot.set(slotName, procCode);
                  c.emitLine({ id: req.id, result: { ok: true } });
                  return;
                }
                if (req.method === "get_build_info") {
                  const xml = procCode.length > 0 ? shareCodeToXml(procCode) : "";
                  c.emitLine({
                    id: req.id,
                    result: {
                      slot: slotName,
                      hasChinese: /[\u4e00-\u9fff]/.test(xml),
                    },
                  });
                  return;
                }
                c.emitLine({ id: req.id, result: { ok: true } });
              },
              () => {
                liveProcesses -= 1;
                evictedOrder.push(slotName);
              },
            );
            queueMicrotask(() => {
              child.emitLine({ event: "gate_result", data: { ok: true } });
              child.emitLine({ event: "hello", data: { pobVersion: "0.26.0" } });
            });
            return child;
          },
        }),
    });

    try {
      // Simulate daemon startup prewarming an unused `main` slot.
      const prewarmRes = await pool.getSlot("main").start();
      assert.equal(prewarmRes.ok, true);
      assert.equal(liveProcesses, 1);

      const intlCode = xmlToShareCode(SYNTHETIC_INTL_XML);
      const cn05Code = xmlToShareCode(SYNTHETIC_CN_0_5_XML);
      const cn10Code = xmlToShareCode(SYNTHETIC_CN_1_0_XML);

      const targets: Array<readonly [string, string]> = [];
      for (let i = 1; i <= 17; i += 1) {
        targets.push([`m-intl-${String(i).padStart(2, "0")}`, intlCode]);
      }
      targets.push(["m-cn-wegame", cn05Code], ["m-cn-wegame-0_5", cn10Code]);

      for (const [slot, code] of targets) {
        await pool.runOnSlot(slot, async (client) => {
          await client.call("import_code", { code, mode: "replace" });
          client.recordLoadedBuild(code);
        });
      }

      // Live OS processes must NEVER exceed maxLiveSlots=4, even across 19+1 slots.
      assert.equal(peakLiveProcesses, 4);
      assert.equal(liveProcesses, 4);
      // Unused prewarmed `main` must be evicted first before any loaded slot.
      assert.equal(evictedOrder[0], "main");
      assert.equal(pool.getSlot("main").isAlive(), false);
      assert.equal(pool.getSlot("m-cn-wegame").isAlive(), true);
      assert.equal(pool.getSlot("m-cn-wegame-0_5").isAlive(), true);

      // No-spawn locale update on an evicted slot must NOT start it or evict live slots.
      const evictedBeforeLang = evictedOrder.length;
      const locRes = await pool.runOnSlot("m-intl-01", (c) => c.setLocale("en"));
      assert.equal(locRes.started, false);
      assert.equal(pool.getSlot("m-intl-01").isAlive(), false);
      assert.equal(evictedOrder.length, evictedBeforeLang);

      // Querying an evicted slot auto-restores its lastGoodCode while keeping live <= 4.
      const restoredInfo = await pool.runOnSlot("m-intl-01", (c) => c.call("get_build_info", {}));
      assert.equal(restoredInfo.slot, "m-intl-01");
      assert.equal(restoredInfo.hasChinese, false);
      assert.equal(peakLiveProcesses, 4);
      assert.equal(liveProcesses, 4);

      // Both CN slots retain UTF-8 Chinese XML cleanly on query.
      const cnInfo = await pool.runOnSlot("m-cn-wegame", (c) => c.call("get_build_info", {}));
      assert.equal(cnInfo.hasChinese, true);
      assert.equal(loadedCodeBySlot.get("m-cn-wegame"), cn05Code);
      assert.equal(loadedCodeBySlot.get("m-cn-wegame-0_5"), cn10Code);
    } finally {
      await pool.closeAll();
      assert.equal(liveProcesses, 0);
    }
  });

  it("never evicts locked/active slots during concurrent bursts and settles back to maxLiveSlots afterward", async () => {
    let nextPid = 2000;
    let liveProcesses = 0;
    const pool = new BridgePool({
      maxLiveSlots: 2,
      initialSlots: [],
      clientFactory: (slotName) =>
        new BridgeClient({
          slotName,
          engineDir: os.tmpdir(),
          runtimeDir: os.tmpdir(),
          launchSpecOverride: makeFakeLaunchSpec(),
          skipVersionProbe: true,
          spawnChild: () => {
            liveProcesses += 1;
            const child = new AsyncExitMockChild(
              nextPid++,
              0,
              (c, req) => {
                c.emitLine({ id: req.id, result: { slot: slotName } });
              },
              () => {
                liveProcesses -= 1;
              },
            );
            queueMicrotask(() => {
              child.emitLine({ event: "gate_result", data: { ok: true } });
              child.emitLine({ event: "hello", data: { pobVersion: "0.26.0" } });
            });
            return child;
          },
        }),
    });

    try {
      // Three distinct slots start concurrently while maxLiveSlots=2; none should be killed mid-call.
      const results = await Promise.all(
        ["slot-a", "slot-b", "slot-c"].map((slot) =>
          pool.runOnSlot(slot, async (client) => {
            const r1 = await client.callRaw("ping", {});
            await new Promise((r) => setTimeout(r, 15));
            const r2 = await client.callRaw("ping", {});
            assert.equal(r1.slot, slot);
            assert.equal(r2.slot, slot);
            return slot;
          }),
        ),
      );
      assert.deepEqual(results, ["slot-a", "slot-b", "slot-c"]);
      // Once the concurrent burst settles, idle trimming brings live workers back to <= 2.
      assert.ok(liveProcesses <= 2, `expected <= 2 live slots after burst, got ${liveProcesses}`);
    } finally {
      await pool.closeAll();
      assert.equal(liveProcesses, 0);
    }
  });

  it("round-trips UTF-8 Chinese WeGame XML through shareCode codec without corruption", () => {
    for (const xml of [SYNTHETIC_CN_0_5_XML, SYNTHETIC_CN_1_0_XML]) {
      const code = xmlToShareCode(xml);
      assert.match(code, /^[A-Za-z0-9_=-]+$/, "share code must be pure ASCII base64url");
      const decoded = shareCodeToXml(code);
      assert.equal(decoded, xml);
      assert.ok(decoded.includes("+20 生命上限"));
    }
  });

  const liveEngineDir = resolveLiveEngineDir();
  it("loads Chinese 0_5 and 1_0 XML builds across bounded live slots against real PoB2 LuaJIT engine", {
    skip:
      liveEngineDir.length === 0
        ? "Set POB2_ENGINE_DIR to a valid PoB2 engine directory to run live slot eviction tests"
        : false,
    timeout: 120_000,
  }, async () => {
    const rtDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-slot-evict-live-"));
    const pool = new BridgePool({
      maxLiveSlots: 2,
      initialSlots: ["main"],
      clientOptions: {
        engineDir: liveEngineDir,
        runtimeDir: rtDir,
        lang: "zh-CN",
      },
    });
    const countAlive = (): number =>
      pool.listSlots().filter((name) => pool.getSlot(name).isAlive()).length;

    try {
      // Prewarm unused `main` slot, then load 1 intl + 2 CN builds with maxLiveSlots=2.
      const startMain = await pool.getSlot("main").start();
      assert.equal(startMain.ok, true);
      assert.equal(countAlive(), 1);

      const intlCode = xmlToShareCode(SYNTHETIC_INTL_XML);
      const cn05Code = xmlToShareCode(SYNTHETIC_CN_0_5_XML);
      const cn10Code = xmlToShareCode(SYNTHETIC_CN_1_0_XML);

      await pool.runOnSlot("m-intl", async (client) => {
        await client.call("import_code", { code: intlCode, mode: "replace" });
        const info = await client.call("get_build_info", {});
        assert.equal(info.className, "Ranger");
        client.recordLoadedBuild(intlCode, info);
      });
      assert.equal(countAlive(), 2);

      await pool.runOnSlot("m-cn-05", async (client) => {
        await client.call("import_code", { code: cn05Code, mode: "replace" });
        const info = await client.call("get_build_info", {});
        assert.equal(info.className, "Mercenary");
        assert.equal(info.ascendClassName, "Witchhunter");
        const notes = await client.call("get_notes", {});
        assert.ok(readOptionalString(notes, "text")?.includes("高级风暴符文"));
        client.recordLoadedBuild(cn05Code, info);
      });
      assert.equal(countAlive(), 2);
      assert.equal(pool.getSlot("main").isAlive(), false, "unused main must be evicted first");

      await pool.runOnSlot("m-cn-10", async (client) => {
        await client.call("import_code", { code: cn10Code, mode: "replace" });
        const info = await client.call("get_build_info", {});
        assert.equal(info.className, "Mercenary");
        assert.equal(info.ascendClassName, "Gemling Legionnaire");
        const notes = await client.call("get_notes", {});
        assert.ok(readOptionalString(notes, "text")?.includes("+95 生命上限"));
        client.recordLoadedBuild(cn10Code, info);
      });
      assert.equal(countAlive(), 2);
      assert.equal(pool.getSlot("m-intl").isAlive(), false, "LRU m-intl must be evicted");

      // Re-query evicted `m-intl`: BridgeClient auto-restores lastGoodCode while evicting LRU.
      const restored = await pool.runOnSlot("m-intl", (c) => c.call("get_build_info", {}));
      assert.equal(restored.className, "Ranger");
      assert.equal(countAlive(), 2);
    } finally {
      await pool.closeAll();
      fs.rmSync(rtDir, { recursive: true, force: true });
    }
  });
});
