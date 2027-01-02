// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AnalyzerWorker } from "@pob4agents/analyzer";
import { isRecord } from "@pob4agents/core";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { loadRuneInstillCatalog } from "../src/assets/data_loader.js";
import { formatSummaryMarkdown } from "../src/cli/commands/builds/inspect_format.js";
import { runLiveSpiritAudit } from "../src/daemon/handlers/rebalance_rune.js";
import { CLI_VERSION } from "../src/version.js";
import { captureCli } from "./support/cli.js";

const SAMPLE_CI_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="98" className="Mercenary" ascendClassName="Gemling Legionnaire" mainSocketGroup="1"/>
  <Tree activeSpec="1"><Spec treeVersion="1_0" classId="9" ascendClassId="3" nodes="56349,10,20"/></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1"><Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Frostbolt" level="20" quality="20" enabled="true"/></Skill></SkillSet></Skills>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
</PathOfBuilding2>`;

async function startVetMockDaemon(
  runtimeDir: string,
  gateKey: string,
): Promise<{ readonly stop: () => Promise<void> }> {
  const token = "vet-mock-token";
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const action = isRecord(parsed) && typeof parsed.action === "string" ? parsed.action : "";
      let body: Record<string, unknown>;
      if (action === "export") {
        body = { ok: true, game: "poe2", xml: SAMPLE_CI_XML };
      } else {
        body = {
          ok: true,
          game: "poe2",
          redTextGate: { required: true, coreCount: 1, gateKey },
          summary: {
            build: { level: 98, className: "Mercenary", ascendClassName: "Gemling Legionnaire" },
            primaryDps: 10_000,
            totalEhp: 500_000,
            life: 1,
            spirit: 135,
            defence: { EnergyShield: 14_000, Mana: 700 },
            coreStats: { Mana: 700 },
          },
          spirit: { unreserved: 15, duplicateFreeCount: 0 },
          audit: {
            resistances: {
              elements: {
                Fire: { final: 75, cap: 75, overcapBuffer: 5 },
                Cold: { final: 75, cap: 75, overcapBuffer: 5 },
                Lightning: { final: 75, cap: 75, overcapBuffer: 5 },
                Chaos: { final: 4, cap: 75, overcapBuffer: 0 },
              },
            },
            esChaosCi: { isCI: true },
            dehydration: {
              conditionDependencyDpsRatio: 1.1,
              scenarioDeltaDpsRatio: 1.2,
              scenarios: {
                asLoaded: { dps: 10_000, totalEhp: 500_000 },
                SameEnemySustained: { dps: 9_090, totalEhp: 490_000 },
                PinnacleSustained: { dps: 7_575, totalEhp: 450_000 },
              },
            },
            questRewards: { missingSpiritTotal: 0 },
            unsupportedMods: {
              coreSuspects: [{ sourceNameZh: "共鸣", line: "Gain Endurance instead of Power" }],
              impactful: [],
            },
          },
        };
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: body }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  fs.writeFileSync(
    path.join(runtimeDir, "daemon_poe2.json"),
    JSON.stringify({
      game: "poe2",
      pid: process.pid,
      host: "127.0.0.1",
      port,
      token,
      started_at: new Date().toISOString(),
      pob_dir: runtimeDir,
      protocol: DAEMON_PROTOCOL_VERSION,
      cli_version: CLI_VERSION,
    }),
    "utf8",
  );
  return {
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("CLI zero-model --card vet/self-fix flow and strict CI formatting", () => {
  it("handles --card before or after positional source, rejects invalid modes/formats, and strips internalGateKey from JSON/MD/QQ", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-vet-card-cli-"));
    const runtimeDir = path.join(tmp, "rt");
    fs.mkdirSync(runtimeDir, { recursive: true });
    const guideFile = path.join(tmp, "guide.txt");
    fs.writeFileSync(
      guideFile,
      [
        "1.0 骨刺召唤巫妖攻略（无 PoB 链接，仅口播）：",
        "UP 主宣称全身 50 崇高、秒伤 50 万、通 T15，参考 https://www.wegame.com.cn/helper/poe2/#/share/xyz",
      ].join("\n"),
      "utf8",
    );
    const xmlFile = path.join(tmp, "ci_build.xml");
    fs.writeFileSync(xmlFile, SAMPLE_CI_XML, "utf8");

    try {
      // P2-4: --card BEFORE positional file does NOT swallow filename as card mode!
      const beforePos = await captureCli(["load", "--card", guideFile, "--offline"], {
        runtimeDir,
        cwd: tmp,
        env: { POB2_RUNTIME_DIR: runtimeDir, POB2_OFFLINE: "1" },
      });
      assert.equal(beforePos.code, 0, beforePos.stderr);
      assert.ok(beforePos.stdout.includes("验车首屏"));
      assert.ok(beforePos.stdout.includes("缺原盘"));

      const explicitBeforePos = await captureCli(
        ["load", "--card", "vet", guideFile, "--offline"],
        {
          runtimeDir,
          cwd: tmp,
          env: { POB2_RUNTIME_DIR: runtimeDir, POB2_OFFLINE: "1" },
        },
      );
      assert.equal(explicitBeforePos.code, 0, explicitBeforePos.stderr);
      assert.ok(explicitBeforePos.stdout.includes("验车首屏"));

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
      assert.equal(
        qqRes.stdout.includes("wegame.com.cn"),
        false,
        "QQ card must scrub wegame.com.cn",
      );
      assert.ok(Buffer.byteLength(qqRes.stdout, "utf8") <= 1800);

      // Invalid --card=bogus, trailing bogus, --card-format xml, and orphan --card-format all fail with rc=1
      for (const badArgs of [
        ["load", guideFile, "--card=bogus", "--offline"],
        ["load", guideFile, "--card", "bogus", "--offline"],
        ["load", guideFile, "--card", "vet", "--card-format", "xml", "--offline"],
        ["load", guideFile, "--card-format", "qq", "--offline"],
      ]) {
        const res = await captureCli(badArgs, {
          runtimeDir,
          cwd: tmp,
          env: { POB2_RUNTIME_DIR: runtimeDir, POB2_OFFLINE: "1" },
        });
        assert.equal(res.code, 1, `expected exit 1 for args: ${badArgs.join(" ")}`);
      }

      // P3-1 + P3-4: Live mock daemon load/diagnose --card with active redTextGate strips internalGateKey
      const secretGate = "secretgate99a1";
      const daemon = await startVetMockDaemon(runtimeDir, secretGate);
      try {
        const jsonRes = await captureCli(
          ["load", xmlFile, "--card", "vet", "--card-format", "json"],
          {
            runtimeDir,
            cwd: tmp,
            env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" },
          },
        );
        assert.equal(jsonRes.code, 0, jsonRes.stderr);
        assert.equal(jsonRes.stdout.includes("internalGateKey"), false);
        assert.equal(jsonRes.stdout.includes(secretGate), false);
        const parsed: unknown = JSON.parse(jsonRes.stdout);
        assert.ok(isRecord(parsed) && isRecord(parsed.facts) && isRecord(parsed.facts.redTextGate));
        assert.equal(parsed.facts.redTextGate.active, true);
        assert.ok(typeof parsed.card === "string" && parsed.card.includes("红字停闸"));
        assert.ok(parsed.card.includes("混 100%(CI)"));

        const diagQq = await captureCli(["diagnose", "--card", "vet", "--card-format", "qq"], {
          runtimeDir,
          cwd: tmp,
          env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" },
        });
        assert.equal(diagQq.code, 0, diagQq.stderr);
        assert.equal(diagQq.stdout.includes(secretGate), false);
        assert.ok(diagQq.stdout.includes("红字停闸"));
        assert.ok(Buffer.byteLength(diagQq.stdout, "utf8") <= 1800);
      } finally {
        await daemon.stop();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces strict life > 0 && life <= 1 in formatSummaryMarkdown and rebalance_rune runLiveSpiritAudit", async () => {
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

    // P3-2: rebalance_rune runLiveSpiritAudit rejects life=0 and NaN, accepts life=1+ES>0
    const catalog = loadRuneInstillCatalog();
    const makeFakeWorker = (life: number): AnalyzerWorker => ({
      slotName: "main",
      hasLoadedBuild: true,
      lastGoodCode: null,
      isAlive: () => true,
      getGeneration: () => 1,
      getRequestCount: () => 0,
      getCaps: () => ({}),
      call: async (method: string): Promise<Record<string, unknown>> => {
        if (method === "get_stats") {
          return {
            stats: { Life: life, EnergyShield: 5000, Mana: 500, Spirit: 100, SpiritUnreserved: 40 },
          };
        }
        if (method === "get_build_info") {
          return { level: 90, className: "Witch", ascendClassName: "Lich" };
        }
        if (method === "get_spirit_breakdown") {
          return { entries: [] };
        }
        return {};
      },
    });
    const auditOpts = { target: "main", metric: "CombinedDPS", fullRepack: false, catalog };

    const zeroAudit = await runLiveSpiritAudit(makeFakeWorker(0), auditOpts);
    const nanAudit = await runLiveSpiritAudit(makeFakeWorker(Number.NaN), auditOpts);
    const ciAudit = await runLiveSpiritAudit(makeFakeWorker(1), auditOpts);
    assert.equal(zeroAudit.isCI, false);
    assert.equal(nanAudit.isCI, false);
    assert.equal(ciAudit.isCI, true);
  });
});
