// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { type AnalyzerWorker, createTransportWorkerAdapter } from "@pob4agents/analyzer";
import { AppError, isRecord, ok } from "@pob4agents/core";
import { computeDivineRollHitProb } from "@pob4agents/craft";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { type DaemonRpcAction, safeParseDaemonRpcParams } from "@pob4agents/schema";
import { formatAblationMarkdown } from "../src/cli/commands/craft/format.js";
import { handleCraftInspect } from "../src/cli/commands/craft/inspect_cmd.js";
import type { CliCommandContext, CliCommandRegistry } from "../src/cli/types.js";
import { registerAblateHandler } from "../src/daemon/handlers/ablate.js";
import { registerItemEvalHandlers } from "../src/daemon/handlers/item_eval.js";
import type { DaemonRpcHost } from "../src/daemon/types.js";

type Handler = (params: Readonly<Record<string, unknown>>) => Promise<Record<string, unknown>>;

function fakeHost(): {
  handlers: Map<DaemonRpcAction, Handler>;
  host: Pick<DaemonRpcHost, "registerRpcHandler">;
} {
  const handlers = new Map<DaemonRpcAction, Handler>();
  return {
    handlers,
    host: {
      registerRpcHandler: (action, handler) => {
        handlers.set(action, async (rawParams) => {
          const checked = safeParseDaemonRpcParams(action, rawParams);
          if (!checked.success) {
            throw new AppError(
              "POE2-INVALID-ARGS",
              "InvalidArgs",
              checked.error.issues[0]?.message ?? "invalid",
            );
          }
          return await handler(checked.data);
        });
      },
    },
  };
}

describe("ablate daemon handler", () => {
  it("registers exactly one ablate action", () => {
    const { handlers, host } = fakeHost();
    registerAblateHandler(host, async () => ({}));
    assert.deepEqual([...handlers.keys()], ["ablate"]);
  });

  it("passes the red-text ack and autonomous flag to the gated runner", async () => {
    const { handlers, host } = fakeHost();
    const seen: Array<{
      readonly ack?: string | undefined;
      readonly autonomous?: boolean | undefined;
    }> = [];
    registerAblateHandler(host, async (_target, gateOpts, run) => {
      seen.push(gateOpts);
      // The gated runner owns the engine call, so the handler only supplies it.
      return { gated: true, ranOnWorker: typeof run === "function" };
    });
    const handler = handlers.get("ablate");
    assert.ok(handler);
    const out = await handler({ target: "main", red_text_ack: "gate-1", kind: "node" });
    assert.deepEqual(seen, [{ ack: "gate-1", autonomous: false }]);
    assert.deepEqual(out, { gated: true, ranOnWorker: true });
  });

  it("defaults kind and metric, and rejects anything else before running", async () => {
    const { handlers, host } = fakeHost();
    let ran = 0;
    registerAblateHandler(host, async () => {
      ran += 1;
      return {};
    });
    const handler = handlers.get("ablate");
    assert.ok(handler);

    await assert.rejects(
      handler({ kind: "weapon" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    await assert.rejects(
      handler({ metric: "speed" }),
      (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
    );
    assert.equal(ran, 0);
    await handler({});
    assert.equal(ran, 1);
  });

  it("hands the analyzer a worker run callback", async () => {
    const { handlers, host } = fakeHost();
    let sawRunCallback = false;
    registerAblateHandler(host, async (_target, _ack, run) => {
      // The real runner owns the engine call; here we only prove it is supplied.
      sawRunCallback = typeof run === "function";
      return {};
    });
    const handler = handlers.get("ablate");
    assert.ok(handler);
    await handler({ kind: "gem", metric: "ehp", dry_run: true });
    assert.equal(sawRunCallback, true);
  });

  it("populates real red-text blindspotNote via ablate daemon handler without caller-supplied unsupportedMods", async () => {
    const { handlers, host } = fakeHost();
    const mockWorker: AnalyzerWorker = createTransportWorkerAdapter({
      start: async () => ok(undefined),
      request: async (req) => {
        const resByMethod: Readonly<Record<string, Record<string, unknown>>> = {
          get_build_info: { level: 90, treeVersion: "1_0", className: "Witch" },
          get_tree_state: { allocatedNodes: [54321, 11111] },
          get_tree_topology: {
            nodes: [
              { id: 54321, name: "Mystic Harvest", isKeystone: true },
              { id: 11111, name: "Strong Damage", isNotable: true },
            ],
          },
          get_stats: { stats: { CombinedDPS: 100_000, TotalEHP: 40_000 } },
          eval_node_paths: {
            useFullDPS: false,
            baseStats: { CombinedDPS: 100_000, TotalEHP: 40_000 },
            evaluatedCount: 2,
            elapsedMs: 1,
            results: [
              {
                key: "node:54321",
                mode: "remove",
                nodeCount: 1,
                deltas: { CombinedDPS: 0, TotalEHP: 0 },
                outputStats: { CombinedDPS: 100_000, TotalEHP: 40_000 },
              },
              {
                key: "node:11111",
                mode: "remove",
                nodeCount: 1,
                deltas: { CombinedDPS: -5_000, TotalEHP: 0 },
                outputStats: { CombinedDPS: 95_000, TotalEHP: 40_000 },
              },
            ],
          },
          red_text_probe: {
            activeWeaponSet: 1,
            passives: [
              {
                nodeId: 54321,
                dn: "Mystic Harvest",
                nodeType: "Keystone",
                allocMode: 0,
                line: "Gain 20% of Damage as Extra Chaos Damage when triggered",
              },
            ],
          },
        };
        const result = Object.hasOwn(resByMethod, req.method) ? resByMethod[req.method] : {};
        return ok({ id: req.id, result: result ?? {}, durationMs: 0 });
      },
      health: async () => ok({ ready: true, backend: "mock" }),
      close: async () => {},
    });
    const capsWorker: AnalyzerWorker = {
      ...mockWorker,
      getCaps: () => ({ evalNodePaths: true }),
    };

    registerAblateHandler(host, async (_target, _ack, run) => run(capsWorker));
    const handler = handlers.get("ablate");
    assert.ok(handler);
    const out = await handler({ kind: "node", metric: "dps" });
    assert.ok(Array.isArray(out.ranked));
    const zeroRow = out.ranked.find((r) => isRecord(r) && r.id === "node:54321");
    assert.ok(isRecord(zeroRow));
    assert.equal(typeof zeroRow.blindspotNote, "string");
    assert.ok(
      typeof zeroRow.blindspotNote === "string" && zeroRow.blindspotNote.includes("未解析红字"),
    );
  });

  it("wires real loadCraftEngine into item_ablate daemon handler for plain item_raw and renders sacrifice markdown", async () => {
    const { handlers, host } = fakeHost();
    const assets = locatePoe2Assets();
    const plainPobRaw = [
      "Rarity: RARE",
      "Tempest Band",
      "Ruby Ring",
      "Item Level: 82",
      "Implicits: 1",
      "+25% to Fire Resistance",
      "+95 to maximum Life",
      "+30% to Cold Resistance",
      "+12 to Accuracy Rating",
    ].join("\n");
    const mockWorker = createTransportWorkerAdapter({
      start: async () => ok(undefined),
      request: async (req) => {
        const resByMethod: Readonly<Record<string, Record<string, unknown>>> = {
          get_build_info: { level: 90, treeVersion: "1_0" },
          get_build_header: {},
          get_sidebar: { warnings: [] },
          get_stats: {
            stats: { CombinedDPS: 100_000, TotalEHP: 40_000, Life: 2500, Spirit: 130 },
          },
          list_items: {
            slots: [{ name: "Ring 1", selItemId: 7 }],
            items: [{ id: 7, name: "Tempest Band", baseName: "Ruby Ring" }],
          },
          item_raw: { raw: plainPobRaw },
          trade_eval_items: {
            results: [
              // 0: implicit Fire Res
              { valid: true, dpsPct: 0, ehpPct: -2, lifeDelta: 0, spiritDelta: 0 },
              // 1: +95 to maximum Life (prefix, load-bearing)
              { valid: true, dpsPct: 0, ehpPct: -8, lifeDelta: -95, spiritDelta: 0 },
              // 2: +30% to Cold Resistance (suffix, load-bearing)
              { valid: true, dpsPct: 0, ehpPct: -7, lifeDelta: 0, spiritDelta: 0 },
              // 3: +12 to Accuracy Rating (suffix junk, lowest reqLv)
              { valid: true, dpsPct: -0.1, ehpPct: 0, lifeDelta: 0, spiritDelta: 0 },
            ],
          },
        };
        const result = Object.hasOwn(resByMethod, req.method) ? resByMethod[req.method] : {};
        return ok({ id: req.id, result: result ?? {}, durationMs: 0 });
      },
      health: async () => ok({ ready: true, backend: "mock" }),
      close: async () => {},
    });

    registerItemEvalHandlers(host, async (_target, run) => run(mockWorker), {
      assetsDir: assets.assetsRoot,
    });
    const handler = handlers.get("item_ablate");
    assert.ok(handler);
    const out = await handler({ slot: "Ring 1" });
    assert.equal(out.ok, true);
    assert.ok(isRecord(out.sacrificeAnalysis));
    const sideRisk = out.sacrificeAnalysis.sideRisk;
    assert.ok(isRecord(sideRisk));
    assert.equal(sideRisk.unknownSideCount, 0);
    // +12 to Accuracy Rating is a Prefix junk mod on PoE2 Rings -> Sinistral lock omen.
    assert.equal(sideRisk.recommendedLockOmen, "Sinistral");
    assert.ok(isRecord(out.sacrificeAnalysis.whittlingTargetAlert));

    const md = formatAblationMarkdown(out);
    assert.ok(md.includes("dLife +95"));
    assert.ok(md.includes("sacrifice#1"));
    assert.ok(md.includes("Sinistral"));
    assert.ok(md.includes("Whittling:"));
  });

  it("rejects craft inspect --base combined with --divine and exposes computeDivineRollHitProb from barrel", () => {
    const assets = locatePoe2Assets();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-craft-inspect-divine-"));
    try {
      const registry: CliCommandRegistry = {
        register: () => {},
        get: () => undefined,
        list: () => [],
        formatBriefHelp: () => "",
        formatFullHelp: () => "",
        formatCommandHelp: () => null,
      };
      const ctx: CliCommandContext = {
        command: "craft",
        rawArgv: ["craft", "inspect", "--base", "Gold Ring", "--divine"],
        subArgs: ["inspect", "--base", "Gold Ring", "--divine"],
        flags: {
          json: true,
          compact: false,
          fields: undefined,
          section: undefined,
          outPath: undefined,
          redTextAck: undefined,
          autonomous: false,
          offline: true,
          quiet: true,
          help: false,
          version: false,
        },
        version: "0.2.22",
        io: { stdout: () => {}, stderr: () => {} },
        options: { assetsDir: assets.assetsRoot },
        env: {},
        cwd: tmpDir,
        runtimeDir: tmpDir,
        registry,
      };
      assert.throws(
        () => handleCraftInspect(ctx, ["--base", "Gold Ring", "--divine"]),
        (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const hitRes = computeDivineRollHitProb([{ ranges: [{ min: 10, max: 19 }], target: 15 }]);
    assert.equal(hitRes.ok, true);
    if (hitRes.ok) {
      assert.equal(hitRes.hitProb, 0.5);
    }
  });
});
