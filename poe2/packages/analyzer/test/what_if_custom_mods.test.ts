// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createTransportWorkerAdapter,
  inspectBuildConfig,
  runWhatIf,
  runWhatIfVariants,
  whatIfConfig,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { WhatIfOutputSchema } from "@pob4agents/schema";
import { extractNormalizedCustomMods } from "../src/what_if/helpers.js";
import { createStatefulMockBridge } from "./mock_bridge.js";

const HYPOTHETICAL_LABEL = "[用户假设推演，非 PoB2 原生实算]";

const MINIMAL_POE2_RANGER_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<PathOfBuilding2>",
  '  <Build level="90" targetVersion="0_1" className="Ranger" ascendClassName="None" mainSocketGroup="1"/>',
  '  <Tree activeSpec="1">',
  '    <Spec treeVersion="0_5" classId="2" ascendClassId="0" nodes=""/>',
  "  </Tree>",
  '  <Items activeItemSet="1">',
  '    <ItemSet id="1" useSecondWeaponSet="false"/>',
  "  </Items>",
  '  <Config activeConfigSet="1">',
  '    <ConfigSet id="1" title="Default"/>',
  "  </Config>",
  "</PathOfBuilding2>",
].join("\n");

describe("@pob4agents/analyzer — what-if customMods real-engine calculation, CoW rollback & hypothetical stamping", () => {
  it("extractNormalizedCustomMods falls back to input.customMods and inputs.customMods safely", () => {
    assert.equal(
      extractNormalizedCustomMods({ customMods: " +10 to Strength \r\n" }),
      "+10 to Strength",
    );
    assert.equal(
      extractNormalizedCustomMods({
        customMods: [
          { title: "A", enabled: true, text: "+10 to Strength" },
          { title: "B", enabled: false, text: "+99 to Life" },
          { title: "C", enabled: true, text: "+20 to Dexterity" },
        ],
      }),
      "+10 to Strength\n+20 to Dexterity",
    );
    assert.equal(
      extractNormalizedCustomMods({
        customMods: "",
        input: { customMods: "+500 to maximum Life\r\n" },
      }),
      "+500 to maximum Life",
    );
    assert.equal(
      extractNormalizedCustomMods({
        customMods: [],
        inputs: { customMods: "+250 to maximum Life" },
      }),
      "+250 to maximum Life",
    );
    assert.equal(
      extractNormalizedCustomMods({
        customMods: [],
        sections: [
          {
            name: "Custom Modifiers",
            items: [{ var: "customMods", type: "text", value: "+150 to maximum Life\r\n" }],
          },
        ],
      }),
      "+150 to maximum Life",
    );
    assert.equal(extractNormalizedCustomMods({}), "");
  });

  it("stamps hypothetical: true and label for configKey, configVars, custom-mod modEdits, nested ops, and variants", async () => {
    const { transport } = createStatefulMockBridge({ customMods: "+10 to Strength" });
    const worker = createTransportWorkerAdapter(transport, { pobVersion: "0.23.1" });

    const viaConfigKey = await whatIfConfig(worker, {
      configKey: "customMods",
      configValue: "+500 to maximum Life",
    });
    WhatIfOutputSchema.parse(viaConfigKey);
    assert.equal(viaConfigKey.hypothetical, true);
    assert.equal(viaConfigKey.label, HYPOTHETICAL_LABEL);

    const viaSnakeConfigKey = await whatIfConfig(worker, {
      configKey: "custom_mods",
      configValue: "+500 to maximum Life",
    });
    assert.equal(viaSnakeConfigKey.hypothetical, true);
    assert.equal(viaSnakeConfigKey.label, HYPOTHETICAL_LABEL);

    const viaConfigVars = await whatIfConfig(worker, {
      configVars: { customMods: "+500 to maximum Life" },
    });
    assert.equal(viaConfigVars.hypothetical, true);
    assert.equal(viaConfigVars.label, HYPOTHETICAL_LABEL);

    const viaExplicitCustomModEdit = await runWhatIf(worker, {
      modEdits: [
        {
          target: "custom_mods",
          match: "+10 to Strength",
          replace: "+500 to maximum Life",
        },
      ],
    });
    assert.equal(viaExplicitCustomModEdit.hypothetical, true);
    assert.equal(viaExplicitCustomModEdit.label, HYPOTHETICAL_LABEL);

    const viaSlotlessModEdit = await runWhatIf(worker, {
      modEdits: [
        {
          match: "+10 to Strength",
          replace: "+300 to maximum Life",
        },
      ],
    });
    assert.equal(viaSlotlessModEdit.hypothetical, true);
    assert.equal(viaSlotlessModEdit.label, HYPOTHETICAL_LABEL);

    const viaNestedOp = await runWhatIf(worker, {
      ops: [{ configKey: "customMods", configValue: "+500 to maximum Life" }],
    });
    assert.equal(viaNestedOp.hypothetical, true);
    assert.equal(viaNestedOp.label, HYPOTHETICAL_LABEL);

    // Clearing customMods to "" via configKey or configVars is NOT adding a hypothetical mod.
    const clearByKey = await whatIfConfig(worker, { configKey: "customMods", configValue: "" });
    assert.equal(clearByKey.hypothetical, undefined);
    assert.equal(clearByKey.label, undefined);

    const clearByVars = await whatIfConfig(worker, { configVars: { customMods: "   " } });
    assert.equal(clearByVars.hypothetical, undefined);
    assert.equal(clearByVars.label, undefined);

    // Item-targeted modEdits must NOT be falsely stamped as hypothetical.
    const itemModEdit = await runWhatIf(worker, {
      modEdits: [
        {
          slot: "Weapon 1",
          match: "+90 to Maximum Life",
          replace: "+120 to Maximum Life",
        },
      ],
    });
    assert.equal(itemModEdit.hypothetical, undefined);
    assert.equal(itemModEdit.label, undefined);

    // Variants using configKey, configVars, or custom-mod modEdits stamp both matching variant and top-level.
    const variants = await runWhatIfVariants(worker, [
      { level: 93 },
      { configKey: "customMods", configValue: "+500 to maximum Life" },
      { configVars: { custom_mods: "+250 to maximum Life" } },
      { modEdits: [{ target: "custom_mods", match: "Strength", replace: "+100 to maximum Life" }] },
    ]);
    assert.equal(variants.hypothetical, true);
    assert.equal(variants.label, HYPOTHETICAL_LABEL);
    assert.equal(variants.results[0]?.hypothetical, undefined);
    assert.equal(variants.results[1]?.hypothetical, true);
    assert.equal(variants.results[1]?.label, HYPOTHETICAL_LABEL);
    assert.equal(variants.results[2]?.hypothetical, true);
    assert.equal(variants.results[2]?.label, HYPOTHETICAL_LABEL);
    assert.equal(variants.results[3]?.hypothetical, true);
    assert.equal(variants.results[3]?.label, HYPOTHETICAL_LABEL);
  });

  it("rejects non-string customMods configKey/configVars values with POE2-INVALID-ARGS before set_custom_mods or set_config", async () => {
    const mock = createStatefulMockBridge();
    const seenCalls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const baseTransport = mock.transport;
    const spyTransport = {
      ...baseTransport,
      request: async (req: Parameters<typeof baseTransport.request>[0]) => {
        seenCalls.push({ method: req.method, params: req.params });
        return baseTransport.request(req);
      },
    };
    const worker = createTransportWorkerAdapter(spyTransport, { pobVersion: "0.26.0" });

    await assert.rejects(
      () => whatIfConfig(worker, { configKey: "customMods", configValue: 42 }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.exitCode === EXIT_CODES.INVALID_ARGS,
    );
    await assert.rejects(
      () => whatIfConfig(worker, { configVars: { customMods: true } }),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === "POE2-INVALID-ARGS" &&
        err.exitCode === EXIT_CODES.INVALID_ARGS,
    );

    assert.equal(
      seenCalls.some((c) => c.method === "set_custom_mods"),
      false,
      "non-string customMods values must not be coerced into set_custom_mods",
    );
    assert.equal(
      seenCalls.filter((c) => c.method === "set_config").length,
      0,
      "non-string customMods values must not fall through to Lua set_config",
    );
  });

  const envEngineDir = process.env.POB2_ENGINE_DIR?.trim() ?? "";
  const hasRealEngine = envEngineDir.length > 0 && isValidEngineDir(envEngineDir);

  it("computes real PoB2 Life delta for what-if customMods and rolls back cleanly with zero POE2-NO-OP leak on consecutive runs", {
    skip: !hasRealEngine,
  }, async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-whatif-cmods-live-"));
    const client = new BridgeClient({
      engineDir: envEngineDir,
      runtimeDir,
      slotName: "whatif-cmods-live",
    });
    try {
      const started = await client.start();
      assert.equal(started.ok, true, started.ok ? undefined : started.error.message);
      const worker = createTransportWorkerAdapter(client, { engineDir: envEngineDir });
      await client.call(
        "import_code",
        { code: xmlToShareCode(MINIMAL_POE2_RANGER_XML), mode: "replace" },
        30_000,
      );

      const first = await runWhatIf(worker, { customMods: "+500 to maximum Life" });
      WhatIfOutputSchema.parse(first);
      assert.equal(first.applied, false);
      assert.equal(first.verified, true);
      assert.equal(first.hypothetical, true);
      assert.equal(first.label, HYPOTHETICAL_LABEL);
      assert.ok(
        first.after.life > first.before.life,
        `expected after.life (${first.after.life}) > before.life (${first.before.life})`,
      );
      assert.ok(Object.keys(first.delta).length > 0, "expected non-empty delta");
      assert.ok((first.delta.Life?.delta ?? 0) > 0, "expected positive Life delta");

      // Verify list_config has zero leaked customMods after CoW rollback.
      const cfgAfterFirst = await client.call("list_config", {}, 15_000);
      assert.equal(extractNormalizedCustomMods(cfgAfterFirst), "");

      // Running the exact same what-if a 2nd consecutive time on the same worker must succeed with identical Life.
      const second = await runWhatIf(worker, { customMods: "+500 to maximum Life" });
      assert.equal(second.applied, false);
      assert.equal(second.verified, true);
      assert.equal(second.hypothetical, true);
      assert.equal(second.label, HYPOTHETICAL_LABEL);
      assert.equal(second.before.life, first.before.life);
      assert.equal(second.after.life, first.after.life);

      // configKey: "customMods" produces the same real calculation and is also stamped hypothetical.
      const byConfigKey = await runWhatIf(worker, {
        configKey: "customMods",
        configValue: "+500 to maximum Life",
      });
      assert.equal(byConfigKey.hypothetical, true);
      assert.equal(byConfigKey.label, HYPOTHETICAL_LABEL);
      assert.equal(byConfigKey.before.life, first.before.life);
      assert.equal(byConfigKey.after.life, first.after.life);

      // Variants containing configKey: "customMods" stamp both the variant and top-level payload.
      const variants = await runWhatIfVariants(worker, [
        { level: 91 },
        { configKey: "customMods", configValue: "+500 to maximum Life" },
      ]);
      assert.equal(variants.hypothetical, true);
      assert.equal(variants.label, HYPOTHETICAL_LABEL);
      assert.equal(variants.results[0]?.hypothetical, undefined);
      assert.equal(variants.results[1]?.hypothetical, true);
      assert.equal(variants.results[1]?.after.life, first.after.life);

      // Pre-populated customMods: list_config reads it cleanly, same text fails fast with POE2-NO-OP,
      // and custom_mods modEdits computes real Life delta + stamps hypothetical + rolls back.
      const preCustomXml = MINIMAL_POE2_RANGER_XML.replace(
        '    <ConfigSet id="1" title="Default"/>',
        '    <ConfigSet id="1" title="Default">\n      <Input name="customMods" string="+100 to maximum Life"/>\n    </ConfigSet>',
      );
      await client.call(
        "import_code",
        { code: xmlToShareCode(preCustomXml), mode: "replace" },
        30_000,
      );
      const preCfg = await client.call("list_config", {}, 15_000);
      assert.equal(
        extractNormalizedCustomMods(preCfg),
        "+100 to maximum Life",
        `list_config shape: keys=${JSON.stringify(Object.keys(preCfg))} customMods=${JSON.stringify(preCfg.customMods)}`,
      );
      const inspectedCfg = await inspectBuildConfig(worker);
      assert.equal(inspectedCfg.customMods, "+100 to maximum Life");
      await assert.rejects(
        () => runWhatIf(worker, { customMods: "+100 to maximum Life" }),
        /POE2-NO-OP/,
      );
      const edited = await runWhatIf(worker, {
        modEdits: [{ target: "custom_mods", match: "+100", replace: "+500 to maximum Life" }],
      });
      assert.equal(edited.hypothetical, true);
      assert.equal(edited.label, HYPOTHETICAL_LABEL);
      assert.ok(
        edited.after.life > edited.before.life,
        `expected modEdit after.life (${edited.after.life}) > before.life (${edited.before.life})`,
      );
      const postEditCfg = await client.call("list_config", {}, 15_000);
      assert.equal(extractNormalizedCustomMods(postEditCfg), "+100 to maximum Life");
    } finally {
      await client.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
