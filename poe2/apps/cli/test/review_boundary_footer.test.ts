// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildVersionStamp } from "@pob4agents/analyzer";
import {
  appendReviewBoundaryLine,
  formatReviewBoundaryLine,
  formatSummaryMarkdown,
} from "../src/cli/commands/builds/inspect_format.js";
import { captureCli } from "./support/cli.js";

const BUILD = {
  level: 92,
  classId: 9,
  className: "Mercenary",
  ascendClassName: "Gemling Legionnaire",
} as const;

function summaryPayload(treeVersion: string, tree10OverlayActive?: boolean) {
  const versionStamp = buildVersionStamp({
    pob2Version: "0.26.0",
    treeVersion,
    ...(tree10OverlayActive ? { tree10OverlayActive: true } : {}),
  });
  return {
    ok: true,
    game: "poe2",
    build: { ...BUILD, treeVersion },
    primaryDpsKey: "CombinedDPS",
    primaryDps: 123729.47,
    totalEhp: 10702.3,
    life: 2409,
    spirit: 160,
    pob2Version: versionStamp.pob2Version,
    gamePatch: versionStamp.gamePatch,
    versionStamp,
    ...(versionStamp.patchMismatch ? { reviewFlag: "[待复核]" } : {}),
  };
}

describe("PoE2 1.0 target and legacy boundary line", () => {
  it("leaves native 1_0 summary text byte-identical (versionStamp.reviewStatus === 'ok')", () => {
    const payload = summaryPayload("1_0");
    const plain = formatSummaryMarkdown(payload, undefined, "en");
    assert.equal(formatReviewBoundaryLine(payload), null);
    assert.equal(appendReviewBoundaryLine(plain, payload), plain);
    assert.equal(plain.includes("[待复核]"), false);
  });

  it("appends exactly one trailing [待复核] line for a legacy 0_5 build and for transitional overlay builds", () => {
    for (const payload of [summaryPayload("0_5"), summaryPayload("1_0", true)]) {
      const stamp = payload.versionStamp;
      assert.equal(stamp.reviewStatus, "[待复核]");
      const reason = stamp.reviewReason;
      assert.equal(typeof reason, "string");

      const plain = formatSummaryMarkdown(payload, undefined, "en");
      const withFooter = appendReviewBoundaryLine(plain, payload);
      assert.equal(withFooter, `${plain}\n\n[待复核] ${String(reason)}`);
      const lines = withFooter.split("\n");
      assert.equal(lines.at(-1), `[待复核] ${String(reason)}`);
      assert.equal(withFooter.match(/\[待复核\]/g)?.length, 1);
    }
  });

  it("reads the same source as --json (buildVersionStamp), so a non-1.0 mismatch keeps its own reason", () => {
    const payload = summaryPayload("0_4");
    const stamp = buildVersionStamp({ treeVersion: "0_4" });
    assert.equal(formatReviewBoundaryLine(payload), `[待复核] ${String(stamp.reviewReason)}`);
  });

  it("documents --target-dir in bootstrap help", async () => {
    const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-bootstrap-help-"));
    try {
      const help = await captureCli(["help", "bootstrap"], {
        env: { POB2_RUNTIME_DIR: tmpRuntime, POB2_NO_CHANGELOG_NOTICE: "1" },
      });
      assert.equal(help.code, 0);
      assert.match(help.stdout, /--target-dir <dir>/);
    } finally {
      fs.rmSync(tmpRuntime, { recursive: true, force: true });
    }
  });
});
