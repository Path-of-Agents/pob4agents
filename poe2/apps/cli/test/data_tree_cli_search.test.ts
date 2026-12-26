// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { captureCli } from "./support/cli.js";

function parseJsonObj(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${raw.slice(0, 200)}`);
  return parsed;
}

function readItemNodeIds(obj: Record<string, unknown>): number[] {
  if (!Array.isArray(obj.items)) {
    return [];
  }
  const ids: number[] = [];
  for (const item of obj.items) {
    if (isRecord(item) && typeof item.nodeId === "number") {
      ids.push(item.nodeId);
    }
  }
  return ids;
}

describe("CLI data tree 1.0 search & stat formatting", () => {
  it("returns full 1.0 charge-cap nodes consistently for singular/plural queries and renders stat lines in Markdown", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cli-data-tree-"));
    try {
      const env = { POB2_RUNTIME_DIR: tmpDir, POB2_NO_CHANGELOG_NOTICE: "1" };

      const singJson = await captureCli(["data", "tree", "maximum Power Charge", "--json"], {
        env,
      });
      const plurJson = await captureCli(["data", "tree", "maximum Power Charges", "--json"], {
        env,
      });
      assert.equal(singJson.code, 0, singJson.stderr);
      assert.equal(plurJson.code, 0, plurJson.stderr);

      const singObj = parseJsonObj(singJson.stdout);
      const plurObj = parseJsonObj(plurJson.stdout);
      const singIds = readItemNodeIds(singObj);
      const plurIds = readItemNodeIds(plurObj);
      assert.deepEqual(singIds, plurIds);
      assert.ok(singIds.includes(65204), "must include Overflowing Power (#65204)");
      assert.ok(singIds.includes(54289), "must include Gift of the Plains (#54289)");
      assert.ok(singIds.includes(13228), "must include small passive #13228");

      const mdRes = await captureCli(["data", "tree", "maximum Power Charge"], { env });
      assert.equal(mdRes.code, 0, mdRes.stderr);
      assert.ok(mdRes.stdout.includes("**Overflowing Power** (#65204)"));
      assert.ok(
        mdRes.stdout.includes("+1 to Maximum Power Charges"),
        `Markdown output must display stat line, got:\n${mdRes.stdout}`,
      );
      assert.ok(mdRes.stdout.includes("**Gift of the Plains** (#54289)"));

      // Frenzy & Endurance singular/plural parity via CLI
      for (const [sing, plur, expectedNotableId] of [
        ["maximum Frenzy Charge", "maximum Frenzy Charges", 21537],
        ["maximum Endurance Charge", "maximum Endurance Charges", 5663],
      ] as const) {
        const a = parseJsonObj(
          (await captureCli(["data", "tree", sing, "--json"], { env })).stdout,
        );
        const b = parseJsonObj(
          (await captureCli(["data", "tree", plur, "--json"], { env })).stdout,
        );
        const aIds = readItemNodeIds(a);
        assert.deepEqual(aIds, readItemNodeIds(b), `${sing} vs ${plur}`);
        assert.ok(aIds.includes(expectedNotableId), `${sing} must include #${expectedNotableId}`);
      }

      // 1.0 Keystone lookup renders [Keystone] tag, bundled CN name, and stat lines in Markdown
      const ksMd = await captureCli(["data", "tree", "Embrace the Night"], { env });
      assert.equal(ksMd.code, 0, ksMd.stderr);
      assert.ok(ksMd.stdout.includes("**Embrace the Night** (#14793) — 拥抱黑夜 [Keystone]"));
      assert.ok(ksMd.stdout.includes("Base Maximum Nightguard is 100"));

      // Non-ascendancy conditional unlock nodes render explicit Unlock: #<nodeId> badges in Markdown
      const ambushMd = await captureCli(["data", "tree", "Ambush Damage", "--limit", "10"], {
        env,
      });
      assert.equal(ambushMd.code, 0, ambushMd.stderr);
      assert.ok(
        ambushMd.stdout.includes("**Ambush Damage** (#2024) [Passive · Unlock: #10451]"),
        `expected non-ascendancy Unlock badge for #2024, got:\n${ambushMd.stdout}`,
      );

      // -us / -uses singular/plural symmetry via CLI
      const bonusSing = parseJsonObj(
        (
          await captureCli(["data", "tree", "Critical Damage Bonus", "--limit", "10", "--json"], {
            env,
          })
        ).stdout,
      );
      const bonusPlur = parseJsonObj(
        (
          await captureCli(["data", "tree", "Critical Damage Bonuses", "--limit", "10", "--json"], {
            env,
          })
        ).stdout,
      );
      assert.ok(readItemNodeIds(bonusSing).length > 0);
      assert.deepEqual(readItemNodeIds(bonusSing), readItemNodeIds(bonusPlur));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
