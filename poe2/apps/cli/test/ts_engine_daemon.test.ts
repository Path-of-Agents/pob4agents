// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { AppError, isRecord, POB2_ENV_KEYS, xmlToShareCode } from "@pob4agents/core";
import { DaemonManager } from "../src/daemon/manager.js";
import { readSlotRecoveryFile, resolveSlotRecoveryPath } from "../src/daemon/slot_recovery.js";

const SAMPLE_XML = `<PathOfBuilding2>
  <Build targetVersion="0_1" level="80" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="1" ascendClassId="0" nodes="54447"/>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Sample Wand
Volatile Wand
--------
+20 to Intelligence
    </Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Spark" skillId="SparkPlayer" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config activeConfigSet="1">
    <ConfigSet id="1">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
</PathOfBuilding2>`;

const MINIMAL_UPSTREAM_ESM = `
export const ENGINE_VERSION = "0.5.5-daemon-test";
export const ENGINE_UPSTREAM = { tag: "v0.23.1", commit: "cafebabe" };
export const ENGINE_METHODS = ["hello", "importBuild", "exportBuild", "closeBuild", "evaluate", "applyEdits", "getBuildView"];
export function createEngine(opts) {
  let seq = 0;
  const store = new Map();
  return {
    async handle(req) {
      const ok = (result) => ({ protocolVersion: req.protocolVersion, id: req.id, result });
      if (req.method === "hello") {
        return ok({
          protocolVersion: "0.1",
          protocolVersions: ["0.1"],
          engineVersion: ENGINE_VERSION,
          upstream: ENGINE_UPSTREAM,
          gameVersions: await opts.snapshots.versions(),
          capabilities: { methods: ENGINE_METHODS, features: ["calc"] },
          scopes: [],
        });
      }
      if (req.method === "importBuild") {
        seq += 1;
        const h = "d_" + seq;
        store.set(h, { level: 80 });
        return ok({
          build: h,
          gameVersion: "0.5.5",
          warnings: [],
          unparsedLines: [{ source: { kind: "item", slot: "Weapon 1" }, line: "Unparsed test mod", kind: "unparsed" }],
          beyondUpstream: [],
        });
      }
      if (req.method === "closeBuild") {
        store.delete(req.params.build);
        return ok({});
      }
      if (req.method === "exportBuild") {
        const fmt = req.params.format ?? "code";
        return ok({
          source: fmt === "xml" ? { format: "xml", xml: "<PathOfBuilding2><Build level=\\"80\\"/></PathOfBuilding2>" } : { format: "code", code: "eNqL" },
        });
      }
      if (req.method === "getBuildView") {
        const st = store.get(req.params.build) ?? { level: 80 };
        return ok({
          build: req.params.build,
          gameVersion: "0.5.5",
          treeVersion: "0_5",
          locale: "en",
          character: { level: st.level, classId: 1, className: "Witch", ascendancyName: "Infernalist" },
          nodes: [{ nodeId: 100 }, { nodeId: 200 }],
          items: [{ slot: "Weapon 1", rarity: "rare", name: "Sample Wand", baseName: "Volatile Wand", corrupted: false, lines: [] }],
          skills: {
            groups: [{ group: 1, slot: "Weapon 1", enabled: true, gems: [{ gem: "SparkPlayer", name: "Spark", level: 20, quality: 0, enabled: true, support: false }] }],
            mainSkill: { group: 1, skill: 1 },
          },
          config: [{ option: "enemyIsBoss", value: "Pinnacle" }],
        });
      }
      if (req.method === "evaluate") {
        const st = store.get(req.params.build) ?? { level: 80 };
        return ok({
          gameVersion: "0.5.5",
          stage: "final",
          output: {
            CombinedDPS: st.level * 500,
            TotalDPS: st.level * 500,
            Life: 1500 + st.level * 10,
            TotalEHP: 12000,
            Spirit: 100,
            FireResist: 75,
            FireResistOverCap: 18,
            FireResistMax: 75,
            ColdResist: 75,
            ColdResistOverCap: 16,
            ColdResistMax: 75,
            LightningResist: 75,
            LightningResistOverCap: 15,
            LightningResistMax: 75,
            ChaosResist: 25,
            ChaosResistOverCap: 0,
            ChaosResistMax: 75,
          },
          warnings: [],
        });
      }
      if (req.method === "applyEdits") {
        const prev = store.get(req.params.build) ?? { level: 80 };
        let level = prev.level;
        for (const op of req.params.edits) {
          if (op.op === "setLevel") level = op.level;
        }
        seq += 1;
        const h = "d_" + seq;
        store.set(h, { level });
        return ok({ build: h, warnings: [], unparsedLines: [], beyondUpstream: [] });
      }
      return { protocolVersion: req.protocolVersion, id: req.id, error: { code: "not_implemented", params: { method: req.method } } };
    },
  };
}
`;

describe("DaemonManager POB2_ENGINE backend switching", () => {
  let tmpDir = "";
  let runtimeDir = "";
  let entryPath = "";
  let snapDir = "";

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ts-daemon-"));
    runtimeDir = path.join(tmpDir, "runtime");
    fs.mkdirSync(runtimeDir, { recursive: true });
    entryPath = path.join(tmpDir, "engine.mjs");
    snapDir = path.join(tmpDir, "snapshots");
    fs.mkdirSync(path.join(snapDir, "0.5.5"), { recursive: true });
    fs.writeFileSync(path.join(snapDir, "0.5.5", "manifest.json"), "{}", "utf8");
    fs.writeFileSync(entryPath, MINIMAL_UPSTREAM_ESM, "utf8");
  });

  after(() => {
    if (tmpDir.length > 0) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps default backend as lua and fails fast on misconfigured POB2_ENGINE=ts", () => {
    const luaMgr = new DaemonManager({
      runtimeDir,
      token: "tok",
      env: {},
      offline: true,
    });
    assert.equal(luaMgr.engineBackend, "lua");

    assert.throws(
      () =>
        new DaemonManager({
          runtimeDir,
          token: "tok",
          env: { [POB2_ENV_KEYS.ENGINE]: "ts" },
          offline: true,
        }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-ENGINE-NOT-FOUND",
    );
  });

  it("runs load, summary, diagnose, what_if, and rejects unsupported RPCs under POB2_ENGINE=ts", async () => {
    const manager = new DaemonManager({
      runtimeDir,
      token: "tok",
      offline: true,
      env: {
        [POB2_ENV_KEYS.ENGINE]: "ts",
        [POB2_ENV_KEYS.TS_ENGINE_ENTRY]: entryPath,
        [POB2_ENV_KEYS.TS_SNAPSHOTS_DIR]: snapDir,
      },
    });
    try {
      const status = await manager.dispatch("status", {});
      assert.equal(status.engineBackend, "ts");
      assert.equal(status.engineAvailable, true);

      const loadRes = await manager.dispatch("load", {
        code: xmlToShareCode(SAMPLE_XML),
        target: "main",
      });
      assert.equal(loadRes.ok, true);
      assert.equal(loadRes.loaded, true);

      const summary = await manager.dispatch("summary", { target: "main" });
      assert.equal(summary.ok, true);
      assert.equal(summary.primaryDps, 40_000);
      assert.equal(summary.life, 2300);

      const diag = await manager.dispatch("diagnose", { target: "main" });
      assert.equal(diag.ok, true);
      assert.equal(isRecord(diag.audit), true);
      if (isRecord(diag.audit) && isRecord(diag.audit.dehydration)) {
        assert.equal(diag.audit.dehydration.notPorted, true);
      }
      assert.equal(
        Array.isArray(diag.warnings) &&
          diag.warnings.some((w) => typeof w === "string" && w.includes("[ts-engine-partial]")),
        true,
      );

      const wi = await manager.dispatch("what_if", { target: "main", level: 90, apply: false });
      assert.equal(wi.ok, true);
      assert.equal(wi.applied, false);
      assert.equal(wi.verified, true);
      assert.equal(isRecord(wi.after) ? wi.after.primaryDps : 0, 45_000);
      assert.equal(isRecord(wi.before) ? wi.before.primaryDps : 0, 40_000);

      await assert.rejects(
        () =>
          manager.dispatch("bridge_rpc", {
            target: "main",
            method: "eval_honest_dehydration",
            params: {},
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-TS-ENGINE-UNSUPPORTED",
      );
    } finally {
      await manager.shutdownAll();
    }
  });

  it("derives +MaxRes resistance caps accurately from ResistTotal/OverCap/Missing without fabricating 75", async () => {
    const maxResEntry = path.join(tmpDir, "maxres-engine.mjs");
    fs.writeFileSync(
      maxResEntry,
      MINIMAL_UPSTREAM_ESM.replace(
        `            FireResist: 75,
            FireResistOverCap: 18,
            FireResistMax: 75,
            ColdResist: 75,
            ColdResistOverCap: 16,
            ColdResistMax: 75,
            LightningResist: 75,
            LightningResistOverCap: 15,
            LightningResistMax: 75,
            ChaosResist: 25,
            ChaosResistOverCap: 0,
            ChaosResistMax: 75,`,
        `            FireResist: 75,
            FireResistTotal: 75,
            FireResistOverCap: 0,
            MissingFireResist: 5,
            ColdResist: 80,
            ColdResistTotal: 95,
            ColdResistOverCap: 15,
            MissingColdResist: 0,
            LightningResist: 75,
            LightningResistTotal: 90,
            LightningResistOverCap: 15,
            MissingLightningResist: 0,
            ChaosResist: 25,
            ChaosResistTotal: 25,
            ChaosResistOverCap: 0,`,
      ),
      "utf8",
    );

    const maxResRuntime = path.join(tmpDir, "rt-maxres");
    fs.mkdirSync(maxResRuntime, { recursive: true });
    const manager = new DaemonManager({
      runtimeDir: maxResRuntime,
      token: "tok",
      offline: true,
      env: {
        [POB2_ENV_KEYS.ENGINE]: "ts",
        [POB2_ENV_KEYS.TS_ENGINE_ENTRY]: maxResEntry,
        [POB2_ENV_KEYS.TS_SNAPSHOTS_DIR]: snapDir,
      },
    });
    try {
      await manager.dispatch("load", { code: xmlToShareCode(SAMPLE_XML), target: "main" });
      const diag = await manager.dispatch("diagnose", { target: "main" });
      assert.equal(diag.ok, true);
      assert.equal(
        isRecord(diag.audit) &&
          isRecord(diag.audit.resistances) &&
          isRecord(diag.audit.resistances.elements),
        true,
      );
      if (
        isRecord(diag.audit) &&
        isRecord(diag.audit.resistances) &&
        isRecord(diag.audit.resistances.elements)
      ) {
        assert.equal(diag.audit.resistances.allElementalCapped, false);
        const fire = diag.audit.resistances.elements.Fire;
        const cold = diag.audit.resistances.elements.Cold;
        assert.equal(isRecord(fire) ? fire.cap : 0, 80);
        assert.equal(isRecord(fire) ? fire.final : 0, 75);
        assert.equal(isRecord(fire) ? fire.total : 0, 75);
        assert.equal(isRecord(fire) ? fire.capped : true, false);
        assert.equal(isRecord(fire) ? fire.status : "", "uncapped");
        assert.equal(isRecord(cold) ? cold.cap : 0, 80);
        assert.equal(isRecord(cold) ? cold.total : 0, 95);
        assert.equal(isRecord(cold) ? cold.overcapBuffer : 0, 15);
        assert.equal(isRecord(cold) ? cold.capped : false, true);
      }
    } finally {
      await manager.shutdownAll();
    }
  });

  it("recovers from transient TS runtime startup failure and rejects prototype keys in slot recovery JSON", async () => {
    const flakyEntry = path.join(tmpDir, "flaky-engine.mjs");
    fs.writeFileSync(
      flakyEntry,
      `let attempts = 0;
export const ENGINE_VERSION = "0.5.5-flaky";
export const ENGINE_UPSTREAM = { tag: "v0.23.1", commit: "beef" };
export const ENGINE_METHODS = ["hello", "importBuild", "closeBuild", "evaluate", "getBuildView"];
export function createEngine(opts) {
  attempts += 1;
  if (attempts === 1) {
    throw new Error("transient init failure");
  }
  return {
    async handle(req) {
      const ok = (result) => ({ protocolVersion: req.protocolVersion, id: req.id, result });
      if (req.method === "hello") {
        return ok({ engineVersion: ENGINE_VERSION, upstream: ENGINE_UPSTREAM, gameVersions: await opts.snapshots.versions() });
      }
      if (req.method === "importBuild") {
        return ok({ build: "f_1", gameVersion: "0.5.5", warnings: [], unparsedLines: [], beyondUpstream: [] });
      }
      if (req.method === "closeBuild") return ok({});
      if (req.method === "getBuildView") {
        return ok({
          build: "f_1",
          gameVersion: "0.5.5",
          treeVersion: "0_5",
          character: { level: 80, classId: 1, className: "Witch", ascendancyName: "" },
          nodes: [],
          items: [],
          skills: { groups: [], mainSkill: { group: 1, skill: 1 } },
          config: [],
        });
      }
      if (req.method === "evaluate") {
        return ok({ gameVersion: "0.5.5", stage: "final", output: { Life: 2000, CombinedDPS: 1000 }, warnings: [] });
      }
      return { protocolVersion: req.protocolVersion, id: req.id, error: { code: "not_implemented", params: {} } };
    },
  };
}
`,
      "utf8",
    );

    const flakyRt = path.join(tmpDir, "rt-flaky");
    fs.mkdirSync(flakyRt, { recursive: true });
    // Seed a malicious slot recovery file with prototype keys before creating DaemonManager.
    fs.writeFileSync(
      resolveSlotRecoveryPath(flakyRt),
      '{"version":1,"slots":{"__proto__":{"committedCode":"evil"},"constructor":{"committedCode":"evil"},"../bad":{"committedCode":"evil"},"main":{"committedCode":"validCode","rev":2}}}',
      "utf8",
    );
    const recovered = readSlotRecoveryFile(flakyRt);
    assert.equal(Object.hasOwn(recovered, "__proto__"), false);
    assert.equal(Object.hasOwn(recovered, "constructor"), false);
    assert.equal(Object.hasOwn(recovered, "../bad"), false);
    assert.equal(recovered.main?.committedCode, "validCode");
    assert.equal(Object.hasOwn(Object.prototype, "committedCode"), false);

    const manager = new DaemonManager({
      runtimeDir: flakyRt,
      token: "tok",
      offline: true,
      env: {
        [POB2_ENV_KEYS.ENGINE]: "ts",
        [POB2_ENV_KEYS.TS_ENGINE_ENTRY]: flakyEntry,
        [POB2_ENV_KEYS.TS_SNAPSHOTS_DIR]: snapDir,
      },
    });
    try {
      await assert.rejects(() =>
        manager.dispatch("load", { code: xmlToShareCode(SAMPLE_XML), target: "main" }),
      );
      const secondTry = await manager.dispatch("load", {
        code: xmlToShareCode(SAMPLE_XML),
        target: "main",
      });
      assert.equal(secondTry.ok, true);
      assert.equal(secondTry.loaded, true);
    } finally {
      await manager.shutdownAll();
    }
  });
});
