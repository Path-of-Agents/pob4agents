// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runCli } from "@pob4agents/pob2-cli";
import { STATE_UPDATED } from "@pob4agents/updater";

async function captureStatus(
  argv: readonly string[],
  options: {
    readonly runtimeDir: string;
    readonly env: Readonly<NodeJS.ProcessEnv>;
    readonly platform?: NodeJS.Platform | undefined;
  },
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    argv,
    {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      readStdin: () => "",
    },
    {
      runtimeDir: options.runtimeDir,
      env: { ...options.env, POB2_NO_CHANGELOG_NOTICE: "1" },
      platform: options.platform,
    },
  );
  return { code, stdout: out.join(""), stderr: err.join("") };
}

describe("status command engineDir state matching across win32 casing and blank legacy snapshots", () => {
  it("matches win32 case-folded engineDir in status output and rejects blank legacy engineDir", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-status-engdir-"));
    try {
      const rtWin = path.join(tmp, "rt-win");
      const engMixed = path.join(tmp, "PoB2CaseTest");
      const engLower = path.join(tmp, "pob2casetest");
      fs.mkdirSync(rtWin, { recursive: true });
      fs.mkdirSync(engMixed, { recursive: true });

      fs.writeFileSync(
        path.join(rtWin, "update_state.json"),
        JSON.stringify({
          game: "poe2",
          state: STATE_UPDATED,
          engineDir: engMixed,
          upstreamCommit: "e149e23ace8f0af29a50b385d0703c28b3b74701",
          engineDowngradeBlocked: true,
          engineUpdateSkippedReason: "pinned-to-0.28.0",
        }),
        "utf8",
      );

      // Under win32, lowercase POB2_ENGINE_DIR matches the mixed-case snapshot and surfaces diagnostics.
      const winRes = await captureStatus(["status", "--no-start"], {
        runtimeDir: rtWin,
        env: { POB2_RUNTIME_DIR: rtWin, POB2_ENGINE_DIR: engLower },
        platform: "win32",
      });
      assert.equal(winRes.code, 5, winRes.stdout + winRes.stderr);
      assert.match(winRes.stdout, /upstreamCommit=e149e23ace8f/);
      assert.match(winRes.stdout, /engineDowngradeBlocked=true \(pinned-to-0\.28\.0\)/);

      // Under POSIX, lowercase POB2_ENGINE_DIR is a distinct engine dir and must not inherit mixed-case state.
      const posixRes = await captureStatus(["status", "--no-start"], {
        runtimeDir: rtWin,
        env: { POB2_RUNTIME_DIR: rtWin, POB2_ENGINE_DIR: engLower },
        platform: "linux",
      });
      assert.equal(posixRes.code, 5, posixRes.stdout + posixRes.stderr);
      assert.doesNotMatch(posixRes.stdout, /upstreamCommit=e149e23ace8f/);
      assert.doesNotMatch(posixRes.stdout, /engineDowngradeBlocked/);

      // Legacy snapshot with missing/empty/whitespace engineDir must never leak into status output.
      for (const [label, rawEngDir] of [
        ["missing", undefined],
        ["empty", ""],
        ["whitespace", "   "],
      ] as const) {
        const rtLegacy = path.join(tmp, `rt-${label}`);
        const engB = path.join(tmp, `eng-b-${label}`);
        fs.mkdirSync(rtLegacy, { recursive: true });
        fs.mkdirSync(engB, { recursive: true });
        fs.writeFileSync(
          path.join(rtLegacy, "update_state.json"),
          JSON.stringify({
            game: "poe2",
            state: STATE_UPDATED,
            upstreamCommit: "deadbeefcafe0000",
            engineDowngradeBlocked: true,
            engineUpdateSkippedReason: "leaked-reason",
            ...(rawEngDir !== undefined ? { engineDir: rawEngDir } : {}),
          }),
          "utf8",
        );

        const res = await captureStatus(["status", "--no-start"], {
          runtimeDir: rtLegacy,
          env: { POB2_RUNTIME_DIR: rtLegacy, POB2_ENGINE_DIR: engB },
          platform: "win32",
        });
        assert.equal(res.code, 5, `${label}: ${res.stdout}${res.stderr}`);
        assert.doesNotMatch(res.stdout, /deadbeefcafe/, `${label}: must not leak upstreamCommit`);
        assert.doesNotMatch(res.stdout, /leaked-reason/, `${label}: must not leak skip reason`);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
