// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CLI_VERSION, writeDaemonState } from "@pob4agents/pob2-cli";
import { DAEMON_PROTOCOL_VERSION } from "@pob4agents/schema";
import { formatCompareMarkdown } from "../src/cli/commands/builds/compare_format.js";
import { captureCli } from "./support/cli.js";

function listenRecordingDaemon(): Promise<{
  readonly port: number;
  readonly pid: number;
  readonly params: unknown[];
  close(): Promise<void>;
}> {
  const params: unknown[] = [];
  const proc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      const parsed: unknown = JSON.parse(body);
      const action =
        typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "action") : undefined;
      params.push(
        typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "params") : undefined,
      );
      if (action === "stop") proc.kill();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ ok: true, game: "poe2", result: { ok: true, game: "poe2", action } }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = addr !== null && typeof addr === "object" ? addr.port : 0;
      resolve({
        port,
        pid: proc.pid ?? 0,
        params,
        close: () =>
          new Promise<void>((done) => {
            proc.kill();
            server.close(() => done());
          }),
      });
    });
  });
}

describe("CLI compare --normalize-config / --slot-gaps routing and Markdown output", () => {
  it("routes --normalize-config and --slot-gaps without altering bare compare params", async () => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-compare-gaps-"));
    const daemon = await listenRecordingDaemon();
    try {
      writeDaemonState(runtimeDir, {
        game: "poe2",
        pid: daemon.pid,
        host: "127.0.0.1",
        port: daemon.port,
        token: "t".repeat(64),
        started_at: new Date().toISOString(),
        pob_dir: runtimeDir,
        protocol: DAEMON_PROTOCOL_VERSION,
        cli_version: CLI_VERSION,
      });
      const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      const bare = await captureCli(["compare", "ref", "--json"], { env });
      assert.equal(bare.code, 0, bare.stdout + bare.stderr);
      assert.deepEqual(daemon.params.at(-1), { target: "main", ref_target: "ref" });

      const norm = await captureCli(["compare", "ref", "--normalize-config", "--json"], { env });
      assert.equal(norm.code, 0, norm.stdout + norm.stderr);
      assert.deepEqual(daemon.params.at(-1), {
        target: "main",
        ref_target: "ref",
        normalize_config: true,
      });

      const slots = await captureCli(["compare", "ref", "--slot-gaps", "--json"], { env });
      assert.equal(slots.code, 0, slots.stdout + slots.stderr);
      assert.deepEqual(daemon.params.at(-1), {
        target: "main",
        ref_target: "ref",
        slot_gaps: true,
      });
    } finally {
      await daemon.close();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("renders Config Normalization, Per-Slot Top 3, unmetRequirements, and Prereq Diff Card in Markdown", () => {
    const md = formatCompareMarkdown(
      {
        reference: "ref",
        main: { className: "Sorceress", level: 82, primaryDps: 100000, totalEhp: 10000 },
        ref: { className: "Sorceress", level: 95, primaryDps: 400000, totalEhp: 25000 },
        gap: { deltaDpsPct: 300, deltaEhpPct: 150 },
        topBottleneck: "items",
        dimensions: [
          {
            rank: 1,
            dimension: "items",
            label: "Items",
            labelZh: "装备",
            deltaDpsPct: 80,
            deltaEhpPct: 40,
            impactScore: 100,
          },
        ],
        configNormalization: {
          preset: "PinnacleSustained",
          main: { strippedConfigDiffs: [] },
          ref: {
            strippedConfigDiffs: [
              "enemyIsBoss: None -> Pinnacle",
              "usePowerCharges: true -> false",
            ],
          },
          dps: {
            rawRatio: 4,
            configInflationRatio: 2,
            normalizedRatio: 2,
            mainNormalized: 100000,
            refNormalized: 200000,
          },
          ehp: {
            rawRatio: 2.5,
            configInflationRatio: 2,
            normalizedRatio: 1.25,
            mainNormalized: 10000,
            refNormalized: 12500,
          },
        },
        slotAttribution: {
          normalizedConfig: true,
          mainActiveWeaponSet: 1,
          topGaps: [
            {
              rank: 1,
              slot: "Weapon 1 + Weapon 2",
              refItemNames: ["Inferno Pillar, Ashen Staff"],
              atomicWeaponPair: true,
              deltaDpsPct: 31.2,
              deltaEhpPct: 2.1,
              carriedGrantedSkills: [
                { slot: "Weapon 1", skillName: "Firebolt", supportCount: 2, supports: [] },
              ],
            },
          ],
          blockedByRequirements: [
            {
              slot: "Body Armour",
              refItemNames: ["Mirror Regalia, Hexer's Robe"],
              unmetRequirements: [{ stat: "Int", required: 212, current: 168 }],
            },
          ],
          skippedInactiveWeaponSet: [{ slot: "Weapon 1 Swap", weaponSet: 2 }],
        },
        prereqDiff: {
          mainSkill: {
            mainActiveName: "Arc",
            refActiveName: "Arc",
            mainLevel: 18,
            refLevel: 21,
            levelDelta: 3,
            mainQuality: 10,
            refQuality: 20,
            qualityDelta: 10,
            mainSupportCount: 1,
            refSupportCount: 2,
            commonSupports: [
              {
                name: "Controlled Destruction",
                mainLevel: 18,
                refLevel: 20,
                levelDelta: 2,
                mainQuality: 0,
                refQuality: 20,
                qualityDelta: 20,
              },
            ],
            missingSupports: [{ name: "Considered Casting", level: 20, quality: 20 }],
          },
          progression: {
            level: { main: 82, ref: 95, delta: 13 },
            passivePoints: { main: 80, ref: 95, delta: 15 },
            ascendancyPoints: { main: 4, ref: 8, delta: 4, known: true },
          },
          spirit: {
            mainTotal: 120,
            mainUsed: 60,
            mainUnreserved: 60,
            refTotal: 220,
            refUsed: 180,
            refUnreserved: 40,
            refReservedExceedsMainTotal: true,
            shortfallForRefSetup: 60,
          },
          missingUtilityGroups: [{ name: "Archmage", category: "aura_buff", status: "missing" }],
          staleBuild: {
            anyStale: true,
            warnings: ["[stale-pre-1.0-build] (Ref) legacy treeVersion='0_5'"],
          },
        },
      },
      "en",
    );

    assert.ok(md.includes("Config Normalization (PinnacleSustained)"));
    assert.ok(md.includes("raw 4.00x = config inflation 2.00x x real build gap 2.00x"));
    assert.ok(md.includes("Per-Slot Gear Attribution Top"));
    assert.ok(md.includes("Weapon 1 + Weapon 2"));
    assert.ok(md.includes("atomic weapon pair"));
    assert.ok(md.includes("granted-skill supports carried"));
    assert.ok(md.includes("Blocked by unmet requirements"));
    assert.ok(md.includes("Int 168/212"));
    assert.ok(md.includes("Skipped inactive weapon-set slots: Weapon 1 Swap (WS2)"));
    assert.ok(md.includes("Prerequisites & Hard-Threshold Diff"));
    assert.ok(
      md.includes(
        "Common support gem diffs: Controlled Destruction (18/0 -> 20/20, dLv +2, dQ +20)",
      ),
    );
    assert.ok(md.includes("SHORTFALL: ref uses 60 more than Main total"));
    assert.ok(md.includes("[stale-pre-1.0-build]"));
  });
});
