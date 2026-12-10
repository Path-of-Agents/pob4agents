// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { AppError, isRecord, POB2_ENV_KEYS, xmlToShareCode } from "@pob4agents/core";
import { resolveEngineBackend, resolveTsEngineConfig, TsEngineClient } from "../src/index.js";
import {
  mapBuildViewToConfig,
  mapBuildViewToSkills,
  mapEvaluateOutputToStats,
} from "../src/ts_engine/mappers.js";
import {
  createFilesystemSnapshotSource,
  loadTsEngineRuntime,
  UNSUPPORTED_METHOD_REASONS,
} from "../src/ts_engine/protocol.js";
import { extractNotesTextFromXml, extractRawItemsBySlotFromXml } from "../src/xml_extract.js";

const SAMPLE_POE2_XML = `<PathOfBuilding2>
  <Build targetVersion="0_1" level="85" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec treeVersion="0_5" classId="1" ascendClassId="0" nodes="54447"/>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Test Wand
Volatile Wand
--------
+25 to Intelligence
Unparsed experimental line
    </Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Spark" skillId="SparkPlayer" level="20" quality="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config activeConfigSet="1">
    <ConfigSet id="1">
      <Input name="enemyIsBoss" string="Pinnacle"/>
    </ConfigSet>
  </Config>
  <Notes>Test build notes line 1</Notes>
</PathOfBuilding2>`;

const FAKE_UPSTREAM_ENGINE_ESM = `
export const ENGINE_VERSION = "0.5.5-test";
export const ENGINE_UPSTREAM = { tag: "v0.23.1", commit: "deadbeef" };
export const ENGINE_METHODS = [
  "hello", "importBuild", "exportBuild", "closeBuild", "evaluate",
  "diff", "nodePower", "applyEdits", "getTree", "getBuildView", "clearCache"
];

export function createEngine(options) {
  let seq = 0;
  const store = new Map();
  const beyond = options.beyondUpstream !== false;

  const baseState = () => ({
    level: 85,
    classId: 1,
    className: "Witch",
    ascendancyName: "Infernalist",
    nodes: [{ nodeId: 100 }, { nodeId: 200, attribute: "int" }, { nodeId: 300, weaponSet: 1 }],
    items: [
      {
        slot: "Weapon 1",
        rarity: "rare",
        name: "Test Wand",
        baseName: "Volatile Wand",
        corrupted: false,
        lines: [
          { kind: "explicit", text: "+25 to Intelligence", unparsed: false },
          { kind: "explicit", text: "Unparsed experimental line", unparsed: !beyond },
        ],
      },
    ],
    groups: [
      {
        group: 1,
        slot: "Weapon 1",
        enabled: true,
        gems: [{ gem: "SparkPlayer", name: "Spark", level: 20, quality: 20, enabled: true, support: false }],
      },
    ],
    mainSkill: { group: 1, skill: 1 },
    config: [{ option: "enemyIsBoss", value: "Pinnacle" }],
  });

  const cloneState = (s) => JSON.parse(JSON.stringify(s));
  const outputOf = (s) => ({
    CombinedDPS: s.level * 1000 + s.groups[0].gems[0].level * 500 + (beyond ? 250 : 0),
    TotalDPS: s.level * 1000,
    Life: 2000 + s.level * 12,
    EnergyShield: 1500,
    TotalEHP: { $num: "+Inf" },
    FireResist: 75,
    FireResistOverCap: 20,
    FireResistMax: 75,
    ColdResist: 75,
    ColdResistOverCap: 15,
    ColdResistMax: 75,
    LightningResist: 75,
    LightningResistOverCap: 10,
    LightningResistMax: 75,
    ChaosResist: 30,
    ChaosResistOverCap: 0,
    ChaosResistMax: 75,
    Spirit: 100,
    SpiritUnreserved: 40,
  });

  return {
    async handle(req) {
      const ok = (result) => ({ protocolVersion: req.protocolVersion, id: req.id, result });
      const fail = (code, params = {}) => ({
        protocolVersion: req.protocolVersion,
        id: req.id,
        error: { code, params },
      });

      if (req.method === "hello") {
        return ok({
          protocolVersion: "0.1",
          protocolVersions: ["0.1"],
          engineVersion: ENGINE_VERSION,
          upstream: ENGINE_UPSTREAM,
          gameVersions: await options.snapshots.versions(),
          capabilities: { methods: ENGINE_METHODS, features: ["calc"] },
          scopes: [],
        });
      }
      if (req.method === "importBuild") {
        seq += 1;
        const handle = "b_" + seq;
        const st = baseState();
        store.set(handle, st);
        const unparsedLines = beyond
          ? []
          : [{ source: { kind: "item", slot: "Weapon 1" }, line: "Unparsed experimental line", kind: "unparsed" }];
        const beyondUpstream = beyond
          ? [{ source: { kind: "item", slot: "Weapon 1" }, line: "Unparsed experimental line", id: "test_beyond" }]
          : [];
        return ok({ build: handle, gameVersion: "0.5.5", warnings: [], unparsedLines, beyondUpstream });
      }
      if (req.method === "closeBuild") {
        const deleted = store.delete(req.params.build);
        return deleted ? ok({}) : fail("unknown_build", { build: req.params.build });
      }
      if (req.method === "exportBuild") {
        if (!store.has(req.params.build)) return fail("unknown_build", { build: req.params.build });
        const fmt = req.params.format ?? "code";
        return ok({
          source: fmt === "xml" ? { format: "xml", xml: "<PathOfBuilding2><Build level=\\"85\\"/></PathOfBuilding2>" } : { format: "code", code: "eNqL" },
        });
      }
      if (req.method === "getBuildView") {
        const st = store.get(req.params.build);
        if (!st) return fail("unknown_build", { build: req.params.build });
        return ok({
          build: req.params.build,
          gameVersion: "0.5.5",
          treeVersion: "0_5",
          locale: "en",
          character: {
            level: st.level,
            classId: st.classId,
            className: st.className,
            ascendancyName: st.ascendancyName,
          },
          nodes: st.nodes,
          items: st.items,
          skills: { groups: st.groups, mainSkill: st.mainSkill },
          config: st.config,
        });
      }
      if (req.method === "evaluate") {
        const st = store.get(req.params.build);
        if (!st) return fail("unknown_build", { build: req.params.build });
        return ok({
          gameVersion: "0.5.5",
          stage: req.params.options?.stage ?? "final",
          output: outputOf(st),
          warnings: [],
          mainSkill: { flags: ["spell", "hit"], skillData: ["damageEffectiveness"] },
          ...(req.params.options?.mode === "CALCS" && req.params.options?.breakdowns ? { breakdowns: { Life: [] } } : {}),
        });
      }
      if (req.method === "applyEdits") {
        const prev = store.get(req.params.build);
        if (!prev) return fail("unknown_build", { build: req.params.build });
        const next = cloneState(prev);
        for (const op of req.params.edits) {
          if (op.op === "setLevel") next.level = op.level;
          else if (op.op === "setConfig") {
            const idx = next.config.findIndex((c) => c.option === op.option);
            if (idx >= 0) next.config[idx].value = op.value;
            else next.config.push({ option: op.option, value: op.value });
          } else if (op.op === "setGem") {
            next.groups[op.group - 1].gems[op.index - 1] = {
              gem: op.gem,
              name: "Spark",
              level: op.level,
              quality: op.quality,
              enabled: op.enabled,
              support: false,
            };
          } else if (op.op === "setItem") {
            next.items = next.items.filter((it) => it.slot !== op.slot);
            next.items.push({ slot: op.slot, rarity: "rare", name: "Edited", baseName: "Volatile Wand", corrupted: false, lines: [] });
          } else if (op.op === "removeItem") {
            next.items = next.items.filter((it) => it.slot !== op.slot);
          } else if (op.op === "allocateNode") {
            if (!next.nodes.some((n) => n.nodeId === op.nodeId)) next.nodes.push({ nodeId: op.nodeId });
          } else if (op.op === "deallocateNode") {
            next.nodes = next.nodes.filter((n) => n.nodeId !== op.nodeId);
          } else if (op.op === "setAttribute") {
            const target = next.nodes.find((n) => n.nodeId === op.nodeId);
            if (target) target.attribute = op.attribute;
          } else if (op.op === "setClass") {
            next.classId = op.classId;
          } else if (op.op === "setMainSkill") {
            next.mainSkill = { group: op.group, skill: op.skill ?? 1 };
          } else if (op.op === "removeGem") {
            next.groups[op.group - 1].gems.splice(op.index - 1, 1);
          }
        }
        seq += 1;
        const nextHandle = "b_" + seq;
        store.set(nextHandle, next);
        return ok({ build: nextHandle, warnings: [], unparsedLines: [], beyondUpstream: [] });
      }
      if (req.method === "nodePower") {
        const st = store.get(req.params.build);
        if (!st) return fail("unknown_build", { build: req.params.build });
        const k = req.params.keys[0];
        return ok({ nodes: [{ nodeId: 400, cost: 2, deltas: { [k]: 4200 } }] });
      }
      if (req.method === "diff") {
        const a = store.get(req.params.from);
        const b = store.get(req.params.to);
        if (!a || !b) return fail("unknown_build", {});
        return ok({ changes: [{ key: "Life", from: outputOf(a).Life, to: outputOf(b).Life }] });
      }
      if (req.method === "getTree") {
        return ok({
          gameVersion: "0.5.5",
          treeVersion: "0_5",
          locale: "en",
          bounds: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
          orbits: { radii: [0], nodesPerOrbit: [1] },
          classes: [{ id: 1, name: "Witch", baseStr: 7, baseDex: 7, baseInt: 15, startNodeId: 100, ascendancies: [] }],
          groups: [],
          nodes: [
            { id: 100, kind: "class_start", name: "Witch", stats: [], icon: "", x: 0, y: 0 },
            { id: 400, kind: "notable", name: "Arcane Surge", stats: ["10% increased Spell Damage"], icon: "", x: 10, y: 20 },
          ],
          connections: [{ from: 100, to: 400, path: { kind: "line" } }],
        });
      }
      return fail("not_implemented", { method: req.method });
    },
  };
}
`;

describe("TS engine backend resolution and configuration", () => {
  it("defaults POB2_ENGINE to lua and rejects unknown engine values without fallback", () => {
    assert.equal(resolveEngineBackend({}), "lua");
    assert.equal(resolveEngineBackend({ [POB2_ENV_KEYS.ENGINE]: "lua" }), "lua");
    assert.equal(resolveEngineBackend({ [POB2_ENV_KEYS.ENGINE]: "TS" }), "ts");
    assert.throws(
      () => resolveEngineBackend({ [POB2_ENV_KEYS.ENGINE]: "wasm" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
  });

  it("rejects missing or invalid TS entry and data paths without falling back to Lua", () => {
    assert.throws(
      () => resolveTsEngineConfig({ env: {} }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-ENGINE-NOT-FOUND",
    );

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ts-cfg-"));
    try {
      const entry = path.join(tmp, "engine.mjs");
      const db = path.join(tmp, "game.sqlite");
      fs.writeFileSync(entry, "export {};\n", "utf8");
      fs.writeFileSync(db, "", "utf8");

      assert.throws(
        () => resolveTsEngineConfig({ env: { [POB2_ENV_KEYS.TS_ENGINE_ENTRY]: entry } }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-ENGINE-NOT-FOUND",
      );
      assert.throws(
        () =>
          resolveTsEngineConfig({
            env: {
              [POB2_ENV_KEYS.TS_ENGINE_ENTRY]: entry,
              [POB2_ENV_KEYS.TS_DB_PATH]: db,
            },
          }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-ENGINE-NOT-FOUND",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("TsEngineClient protocol adapter and capability boundaries", () => {
  let tmpDir = "";
  let entryPath = "";
  let snapDir = "";

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-ts-adapter-"));
    entryPath = path.join(tmpDir, "fake-engine.mjs");
    snapDir = path.join(tmpDir, "snapshots");
    fs.mkdirSync(path.join(snapDir, "0.5.5"), { recursive: true });
    fs.writeFileSync(path.join(snapDir, "0.5.5", "manifest.json"), "{}", "utf8");
    fs.writeFileSync(entryPath, FAKE_UPSTREAM_ENGINE_ESM, "utf8");
  });

  after(() => {
    if (tmpDir.length > 0) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("executes lifecycle, stats, CoW mutations, nodePower, diff, and red_text_probe end-to-end", async () => {
    const config = resolveTsEngineConfig({
      engineEntry: entryPath,
      snapshotsDir: snapDir,
      beyondUpstream: false,
    });
    const client = new TsEngineClient({ slotName: "main", config });
    try {
      const started = await client.start();
      assert.equal(started.ok, true);
      assert.equal(client.isAlive(), true);
      assert.equal(client.getCaps().cowSnapshot, true);
      assert.equal(client.getCaps().deepAuditProbe, false);

      const hello = client.getHelloInfo();
      assert.equal(hello.engine, "ts");
      assert.equal(hello.engineVersion, "0.5.5-test");
      assert.equal(hello.beyondUpstream, false);

      const code = xmlToShareCode(SAMPLE_POE2_XML);
      const imp = await client.call("import_code", { code, mode: "replace" });
      assert.equal(imp.ok, true);
      assert.equal(Array.isArray(imp.unparsedLines) ? imp.unparsedLines.length : 0, 1);

      const statsRes = await client.call("get_stats", {});
      assert.equal(isRecord(statsRes.stats), true);
      if (isRecord(statsRes.stats)) {
        assert.equal(statsRes.stats.CombinedDPS, 95_000);
        assert.equal(statsRes.stats.Life, 3020);
        assert.equal(statsRes.stats.TotalEHP, Number.POSITIVE_INFINITY);
      }

      const rt = await client.call("red_text_probe", {});
      assert.equal(Array.isArray(rt.items) ? rt.items.length : 0, 1);

      const snap = await client.call("cow_snapshot", { isolateDerivedStats: [] });
      assert.equal(typeof snap.snapId, "string");
      await client.call("set_build_field", { field: "level", value: 95 });
      await client.call("set_gem", { group: 1, index: 1, level: 21 });
      await client.call("set_config", { var: "enemyIsBoss", value: "Uber" });
      await client.call("tree_click", { id: 400 });
      await client.call("tree_attribute", { id: 200, attribute: 1 });
      const editedStats = await client.call("get_stats", {});
      assert.equal(isRecord(editedStats.stats) ? editedStats.stats.CombinedDPS : 0, 105_500);

      await client.call("cow_restore", {
        snapId: String(snap.snapId),
        clearDerivedStats: [],
        drop: true,
      });
      const restoredStats = await client.call("get_stats", {});
      assert.equal(isRecord(restoredStats.stats) ? restoredStats.stats.CombinedDPS : 0, 95_000);

      const np = await client.call("node_power", { maxDepth: 2 });
      assert.equal(Array.isArray(np.report) ? np.report.length : 0, 1);

      const calcs = await client.call("ts_evaluate", { mode: "CALCS", breakdowns: true });
      assert.equal(isRecord(calcs.breakdowns), true);

      const diffRes = await client.call("ts_diff", { targetXml: SAMPLE_POE2_XML });
      assert.equal(Array.isArray(diffRes.changes) ? diffRes.changes.length : 0, 1);

      const treeTop = await client.call("get_tree_topology", {});
      assert.equal(Array.isArray(treeTop.nodes) ? treeTop.nodes.length : 0, 2);

      const notes = await client.call("get_notes", {});
      assert.equal(notes.text, "Test build notes line 1");
    } finally {
      await client.close();
    }
  });

  it("throws structured POE2-TS-ENGINE-UNSUPPORTED for unported methods and handles prototype keys safely", async () => {
    const config = resolveTsEngineConfig({
      engineEntry: entryPath,
      snapshotsDir: snapDir,
      beyondUpstream: false,
    });
    const client = new TsEngineClient({ slotName: "main", config });
    try {
      const unsupportedChecks = [
        "set_custom_mods",
        "set_group",
        "set_skill_weapon_set",
        "set_weapon_swap",
        "set_item_set",
        "set_skill_set",
        "set_config_set",
        "set_active_spec",
        "get_spirit_breakdown",
        "eval_honest_dehydration",
        "deep_audit_probe",
        "compute_grad_build",
        "rank_uniques_slot",
        "trade_eval_items",
        "constructor",
        "__proto__",
        "toString",
      ];
      for (const method of unsupportedChecks) {
        await assert.rejects(
          () => client.callRaw(method, {}),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-TS-ENGINE-UNSUPPORTED" &&
            isRecord(err.details) &&
            err.details.reasonCode === "TS_ENGINE_UNSUPPORTED",
        );
      }
      assert.equal(Object.hasOwn(UNSUPPORTED_METHOD_REASONS, "eval_honest_dehydration"), true);
    } finally {
      await client.close();
    }
  });

  it("rejects path traversal segments and mismatched versions in filesystem snapshot source", async () => {
    const src = createFilesystemSnapshotSource(snapDir);
    assert.deepEqual(await src.versions(), ["0.5.5"]);
    await assert.rejects(() => src.read("0.5.5", "../secret.json", 1024));
    await assert.rejects(() => src.read("..", "manifest.json", 1024));

    const singleSrc = createFilesystemSnapshotSource(path.join(snapDir, "0.5.5"));
    assert.deepEqual(await singleSrc.versions(), ["0.5.5"]);
    const manifestBytes = await singleSrc.read("0.5.5", "manifest.json", 1024);
    assert.equal(new TextDecoder().decode(manifestBytes), "{}");
    await assert.rejects(
      () => singleSrc.read("0.5.4", "manifest.json", 1024),
      (err: unknown) => err instanceof AppError && err.code === "POE2-BRIDGE-ERROR",
    );
  });

  it("blocks prototype keys in mappers and node_power, forwards customMods, and falls back empty skill group labels", async () => {
    const rawOutput = JSON.parse(
      '{"__proto__":99,"constructor":88,"prototype":77,"Life":2400,"toString":"ok"}',
    );
    const stats = mapEvaluateOutputToStats(rawOutput);
    assert.equal(Object.hasOwn(stats, "__proto__"), false);
    assert.equal(Object.hasOwn(stats, "constructor"), false);
    assert.equal(Object.hasOwn(stats, "prototype"), false);
    assert.equal(stats.Life, 2400);
    assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);

    const cfg = mapBuildViewToConfig({
      config: [
        { option: "__proto__", value: { polluted: true } },
        { option: "constructor", value: "bad" },
        { option: "prototype", value: "bad" },
        { option: "customMods", value: "+15% to Fire Resistance" },
        { option: "enemyIsBoss", value: "Pinnacle" },
      ],
    });
    assert.equal(cfg.customMods, "+15% to Fire Resistance");
    assert.equal(isRecord(cfg.inputs) && Object.hasOwn(cfg.inputs, "__proto__"), false);
    assert.equal(isRecord(cfg.inputs) && Object.hasOwn(cfg.inputs, "constructor"), false);
    assert.equal(isRecord(cfg.inputs) ? cfg.inputs.enemyIsBoss : undefined, "Pinnacle");

    const skills = mapBuildViewToSkills({
      skills: {
        mainSkill: { group: 1, skill: 1 },
        groups: [{ group: 2, label: "   ", enabled: true, gems: [] }],
      },
    });
    const groups = Array.isArray(skills.groups) ? skills.groups : [];
    assert.equal(groups.length, 1);
    assert.equal(isRecord(groups[0]) ? groups[0].displayLabel : undefined, "Group #2");

    const config = resolveTsEngineConfig({
      engineEntry: entryPath,
      snapshotsDir: snapDir,
      beyondUpstream: false,
    });
    const client = new TsEngineClient({ slotName: "proto-np", config });
    try {
      await client.call("import_code", { code: xmlToShareCode(SAMPLE_POE2_XML), mode: "replace" });
      for (const dangerousStat of ["toString", "constructor"]) {
        const np = await client.callRaw("node_power", { stat: dangerousStat, maxDepth: 1 });
        const report = Array.isArray(np.report) ? np.report : [];
        assert.equal(report.length, 1);
        assert.equal(isRecord(report[0]) ? report[0].dpsPct : "bad", undefined);
      }
    } finally {
      await client.close();
    }
  });

  it("extracts Notes and Items safely while ignoring XML comments and decoding entities", () => {
    const xml = `<PathOfBuilding2>
      <!-- <Notes>Commented fake note</Notes> -->
      <!-- <Item id="99">Rarity: RARE\nGhost\nGhost Base</Item><Slot name="Ring 1" itemId="99"/> -->
      <Items>
        <Item id="1">
Rarity: RARE
Storm &amp; Fire
&lt;Volatile&gt; Wand
--------
+25 to Intelligence
        </Item>
        <Item id="2">
Rarity: UNIQUE
Author&#39;s Band
Gold Ring
        </Item>
        <ItemSet id="1">
          <Slot name="Weapon 1" itemId="1"/>
          <Slot name="Ring 1" itemId="2"/>
        </ItemSet>
      </Items>
      <Notes>Real &lt;b&gt;notes&lt;/b&gt; &amp; &apos;ok&apos;</Notes>
    </PathOfBuilding2>`;
    assert.equal(extractNotesTextFromXml(xml), "Real <b>notes</b> & 'ok'");
    const items = extractRawItemsBySlotFromXml(xml);
    assert.equal(items.size, 2);
    assert.equal(items.get("Weapon 1")?.includes("Storm & Fire"), true);
    assert.equal(items.get("Weapon 1")?.includes("<Volatile> Wand"), true);
    assert.equal(items.get("Ring 1")?.includes("Author's Band"), true);
  });

  it("prevents start/close race leaks, serializes concurrent calls, and validates dynamic boundaries", async () => {
    const slowEntry = path.join(tmpDir, "slow-engine.mjs");
    fs.writeFileSync(
      slowEntry,
      `
export const ENGINE_VERSION = "0.5.5-slow";
export const ENGINE_UPSTREAM = { tag: "v0.23.1", commit: "1234" };
export const ENGINE_METHODS = ["hello", "importBuild", "closeBuild", "applyEdits", "getBuildView"];
export function createEngine() {
  let seq = 0;
  const active = new Map();
  let inFlightEdits = 0;
  let maxConcurrentEdits = 0;
  return {
    async handle(req) {
      const ok = (result) => ({ protocolVersion: req.protocolVersion, id: req.id, result });
      if (req.method === "hello") {
        await new Promise((r) => setTimeout(r, 40));
        return ok({ engineVersion: ENGINE_VERSION, upstream: ENGINE_UPSTREAM, gameVersions: ["0.5.5"] });
      }
      if (req.method === "importBuild") {
        seq += 1;
        const h = "s_" + seq;
        active.set(h, { level: 80 });
        return ok({ build: h, gameVersion: "0.5.5", warnings: [], unparsedLines: [], beyondUpstream: [] });
      }
      if (req.method === "closeBuild") {
        active.delete(req.params.build);
        return ok({});
      }
      if (req.method === "getBuildView") {
        const st = active.get(req.params.build) ?? { level: 80 };
        return ok({
          build: req.params.build,
          gameVersion: "0.5.5",
          treeVersion: "0_5",
          character: { level: st.level, classId: 1, className: "Witch", ascendancyName: "" },
          nodes: [],
          items: [],
          skills: { groups: [{ group: 1, enabled: true, gems: [{ gem: "Spark", name: "Spark", level: 20, quality: 0, enabled: true, support: false }] }], mainSkill: { group: 1, skill: 1 } },
          config: [],
        });
      }
      if (req.method === "applyEdits") {
        inFlightEdits += 1;
        if (inFlightEdits > maxConcurrentEdits) maxConcurrentEdits = inFlightEdits;
        await new Promise((r) => setTimeout(r, 15));
        inFlightEdits -= 1;
        const prev = active.get(req.params.build);
        if (!prev) return { protocolVersion: req.protocolVersion, id: req.id, error: { code: "unknown_build", params: {} } };
        if (req.params.edits[0]?.op === "setAttribute") {
          return ok({ build: req.params.build, warnings: [{ code: "edit_ignored", params: { reason: "not_attribute_node" } }], unparsedLines: [], beyondUpstream: [] });
        }
        seq += 1;
        const h = "s_" + seq;
        const nextLevel = req.params.edits[0]?.op === "setLevel" ? req.params.edits[0].level : prev.level;
        active.set(h, { level: nextLevel });
        return ok({ build: h, warnings: [{ code: "concurrency", params: { maxConcurrentEdits } }], unparsedLines: [], beyondUpstream: [] });
      }
      return { protocolVersion: req.protocolVersion, id: req.id, error: { code: "not_implemented", params: {} } };
    },
  };
}
`,
      "utf8",
    );

    const slowConfig = resolveTsEngineConfig({
      engineEntry: slowEntry,
      snapshotsDir: snapDir,
      beyondUpstream: false,
    });

    // 1. close() called while start() is awaiting hello must not resurrect alive.
    const racingClient = new TsEngineClient({ slotName: "race", config: slowConfig });
    const startTask = racingClient.start();
    await new Promise((r) => setTimeout(r, 10));
    await racingClient.close();
    const startOutcome = await startTask;
    assert.equal(startOutcome.ok, false);
    assert.equal(racingClient.isAlive(), false);

    // 2. Concurrent mutations serialize cleanly via per-client AsyncMutex + boundary validations.
    const serClient = new TsEngineClient({ slotName: "serial", config: slowConfig });
    try {
      await serClient.call("import_code", {
        code: xmlToShareCode(SAMPLE_POE2_XML),
        mode: "replace",
      });
      const [r1, r2] = await Promise.all([
        serClient.call("set_build_field", { field: "level", value: 91 }),
        serClient.call("set_build_field", { field: "level", value: 92 }),
      ]);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      const info = await serClient.call("get_build_info", {});
      assert.equal(info.level, 92);

      // Ignored edit warning propagates changed=false, noOp=true, blocked.
      const blockedAttr = await serClient.call("tree_attribute", { id: 100, attribute: 1 });
      assert.equal(blockedAttr.changed, false);
      assert.equal(blockedAttr.noOp, true);
      assert.equal(blockedAttr.blocked, "not_attribute_node");

      // Invalid set_gem level/quality, ts_evaluate mode, and ts_apply_edits op are rejected.
      await assert.rejects(
        () => serClient.callRaw("set_gem", { group: 1, index: 1, level: 99 }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
      await assert.rejects(
        () => serClient.callRaw("ts_evaluate", { mode: "BOGUS" }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
      await assert.rejects(
        () => serClient.callRaw("ts_apply_edits", { edits: [{ op: "dropTable" }] }),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
    } finally {
      await serClient.close();
    }

    // 3. Invalid createEngine() return value is rejected cleanly.
    const badEntry = path.join(tmpDir, "bad-engine.mjs");
    fs.writeFileSync(
      badEntry,
      "export function createEngine() { return { notHandle: true }; }\n",
      "utf8",
    );
    await assert.rejects(
      () =>
        loadTsEngineRuntime(
          resolveTsEngineConfig({ engineEntry: badEntry, snapshotsDir: snapDir }),
        ),
      (err: unknown) => err instanceof AppError && err.code === "POE2-ENGINE-NOT-FOUND",
    );
  });
});

describe("Real upstream @pob2/engine integration (env-gated)", () => {
  const envEntry = process.env[POB2_ENV_KEYS.TS_ENGINE_ENTRY]?.trim() ?? "";
  const envSnap = process.env[POB2_ENV_KEYS.TS_SNAPSHOTS_DIR]?.trim() ?? "";
  const envDb = process.env[POB2_ENV_KEYS.TS_DB_PATH]?.trim() ?? "";
  const hasRealEnv = envEntry.length > 0 && (envSnap.length > 0 || envDb.length > 0);

  it("imports, evaluates, edits with CoW rollback, and diffs against live @pob2/engine", async (t) => {
    if (!hasRealEnv) {
      t.skip(
        "Set POB2_TS_ENGINE_ENTRY and POB2_TS_SNAPSHOTS_DIR (or POB2_TS_DB_PATH/ENTRY) to run.",
      );
      return;
    }
    const config = resolveTsEngineConfig({ env: process.env, beyondUpstream: false });
    const client = new TsEngineClient({ slotName: "integration", config });
    try {
      const startRes = await client.start();
      assert.equal(startRes.ok, true);
      const code = xmlToShareCode(SAMPLE_POE2_XML);
      const imp = await client.call("import_code", { code, mode: "replace" });
      assert.equal(imp.ok, true);
      const statsRes = await client.call("get_stats", {});
      assert.equal(isRecord(statsRes.stats), true);
      const life = isRecord(statsRes.stats) ? statsRes.stats.Life : undefined;
      assert.equal(typeof life, "number");
      assert.ok(typeof life === "number" && life > 0);

      const snap = await client.call("cow_snapshot", { isolateDerivedStats: [] });
      await client.call("set_build_field", { field: "level", value: 90 });
      const statsAfter = await client.call("get_stats", {});
      const lifeAfter = isRecord(statsAfter.stats) ? statsAfter.stats.Life : undefined;
      assert.ok(typeof lifeAfter === "number" && typeof life === "number" && lifeAfter > life);

      await client.call("cow_restore", {
        snapId: String(snap.snapId),
        clearDerivedStats: [],
        drop: true,
      });
      const statsRestored = await client.call("get_stats", {});
      assert.equal(isRecord(statsRestored.stats) ? statsRestored.stats.Life : undefined, life);

      await assert.rejects(
        () => client.call("eval_honest_dehydration", {}),
        (err: unknown) => err instanceof AppError && err.code === "POE2-TS-ENGINE-UNSUPPORTED",
      );
    } finally {
      await client.close();
    }
  });
});
