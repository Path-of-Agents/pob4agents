// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { formatSummaryMarkdown } from "../src/cli/commands/builds/inspect_format.js";
import { captureCli } from "./support/cli.js";

describe("CLI zero-model --card vet/self-fix flow and strict CI formatting", () => {
  it("renders honest no-link short card offline on load/diagnose --card (md, qq, json) and validates bad card flags", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-vet-card-cli-"));
    const runtimeDir = path.join(tmp, "rt");
    fs.mkdirSync(runtimeDir, { recursive: true });
    const guideFile = path.join(tmp, "guide.txt");
    fs.writeFileSync(
      guideFile,
      [
        "1.0 骨刺召唤巫妖攻略（无 PoB 链接，仅口播）：",
        "UP 主宣称全身 50 崇高、秒伤 50 万、通 T15，参考 https://example.com/fake-video",
      ].join("\n"),
      "utf8",
    );

    try {
      const mdRes = await captureCli(["load", guideFile, "--card", "vet", "--offline"], {
        runtimeDir,
        cwd: tmp,
        env: { POB2_RUNTIME_DIR: runtimeDir, POB2_OFFLINE: "1" },
      });
      assert.equal(mdRes.code, 0, mdRes.stderr);
      assert.ok(mdRes.stdout.includes("验车首屏"));
      assert.ok(mdRes.stdout.includes("缺原盘"));
      assert.ok(Buffer.byteLength(mdRes.stdout, "utf8") <= 3072);

      const qqRes = await captureCli(
        ["diagnose", guideFile, "--card", "self-fix", "--card-format", "qq", "--offline"],
        {
          runtimeDir,
          cwd: tmp,
          env: { POB2_RUNTIME_DIR: runtimeDir, POB2_OFFLINE: "1" },
        },
      );
      assert.equal(qqRes.code, 0, qqRes.stderr);
      assert.ok(qqRes.stdout.includes("单步决策首屏"));
      assert.equal(/https?:\/\//i.test(qqRes.stdout), false, "QQ card must emit zero URLs");
      assert.ok(Buffer.byteLength(qqRes.stdout, "utf8") <= 1800);

      const jsonRes = await captureCli(
        ["load", guideFile, "--card", "--card-format", "json", "--offline"],
        {
          runtimeDir,
          cwd: tmp,
          env: { POB2_RUNTIME_DIR: runtimeDir, POB2_OFFLINE: "1" },
        },
      );
      assert.equal(jsonRes.code, 0, jsonRes.stderr);
      const parsed: unknown = JSON.parse(jsonRes.stdout);
      assert.ok(isRecord(parsed));
      assert.equal(parsed.ok, true);
      assert.equal(parsed.cardMode, "vet");
      assert.ok(isRecord(parsed.facts));

      const badMode = await captureCli(["load", guideFile, "--card", "bogus", "--offline"], {
        runtimeDir,
        cwd: tmp,
        env: { POB2_RUNTIME_DIR: runtimeDir, POB2_OFFLINE: "1" },
      });
      assert.equal(badMode.code, 1);

      const orphanFormat = await captureCli(
        ["load", guideFile, "--card-format", "qq", "--offline"],
        {
          runtimeDir,
          cwd: tmp,
          env: { POB2_RUNTIME_DIR: runtimeDir, POB2_OFFLINE: "1" },
        },
      );
      assert.equal(orphanFormat.code, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("formatSummaryMarkdown requires strict life > 0 && life <= 1 for Chaos Inoculation", () => {
    const zeroLifeMd = formatSummaryMarkdown({
      build: { level: 90, className: "Witch", ascendClassName: "Lich" },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 50_000,
      totalEhp: 20_000,
      life: 0,
      spirit: 100,
      defence: {
        EnergyShield: 5000,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 10,
      },
    });
    assert.equal(zeroLifeMd.includes("Chaos 100% (CI)"), false);

    const realCiMd = formatSummaryMarkdown({
      build: { level: 90, className: "Witch", ascendClassName: "Lich" },
      primaryDpsKey: "CombinedDPS",
      primaryDps: 50_000,
      totalEhp: 20_000,
      life: 1,
      spirit: 100,
      defence: {
        EnergyShield: 5000,
        FireResist: 75,
        ColdResist: 75,
        LightningResist: 75,
        ChaosResist: 4,
      },
    });
    assert.ok(realCiMd.includes("Chaos 100% (CI)"));
  });
});
