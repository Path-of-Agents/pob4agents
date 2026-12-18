// SPDX-License-Identifier: GPL-3.0-only
/**
 * The quality flags take their upper bound from the game-rule caps. Each flag
 * must accept the cap and refuse the next value, so a bound that drifts from
 * its constant fails here whichever way it drifts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { DAEMON_STATE_FILENAME, isRecord } from "@pob4agents/core";
import { catalysingModWeight } from "@pob4agents/craft";
import { DAEMON_PROTOCOL_VERSION, MAX_GEM_QUALITY, MAX_ITEM_QUALITY } from "@pob4agents/schema";
import { CLI_VERSION } from "../src/version.js";
import { captureCli } from "./support/cli.js";

interface RecordedCall {
  readonly action: string;
  readonly params: unknown;
}

/** A `what_if` answer whose DPS rises, so `verify --expect up` is met and exits 0. */
const RISING_WHAT_IF = {
  applied: false,
  verified: true,
  rev: 3,
  before: { primaryDpsKey: "CombinedDPS", primaryDps: 100_000, totalEhp: 25_000 },
  after: { primaryDpsKey: "CombinedDPS", primaryDps: 104_000, totalEhp: 25_000 },
  delta: { CombinedDPS: { before: 100_000, after: 104_000, delta: 4_000 } },
};

/**
 * Stand in for the daemon so no engine starts: answer every action and record
 * what the CLI sent, in arrival order (the `status` probes left out).
 */
async function withRecordingDaemon(
  runtimeDir: string,
  run: (calls: readonly RecordedCall[]) => Promise<void>,
): Promise<void> {
  const calls: RecordedCall[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    req.on("end", () => {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const action = isRecord(parsed) && typeof parsed.action === "string" ? parsed.action : "";
      res.writeHead(200, { "Content-Type": "application/json" });
      if (action === "status") {
        const result = {
          game: "poe2",
          alive: true,
          protocol: DAEMON_PROTOCOL_VERSION,
          cli_version: CLI_VERSION,
        };
        res.end(JSON.stringify({ ok: true, result }));
        return;
      }
      calls.push({ action, params: isRecord(parsed) ? parsed.params : undefined });
      const result = action === "what_if" ? RISING_WHAT_IF : {};
      res.end(JSON.stringify({ ok: true, result: { game: "poe2", ...result } }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const addr = server.address();
  assert.ok(addr !== null && typeof addr !== "string", "stub daemon must bind to a TCP port");

  const statePath = path.join(runtimeDir, DAEMON_STATE_FILENAME);
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      game: "poe2",
      pid: process.pid,
      host: "127.0.0.1",
      port: addr.port,
      token: "quality-caps-stub-token",
      started_at: new Date().toISOString(),
      pob_dir: runtimeDir,
      protocol: DAEMON_PROTOCOL_VERSION,
      cli_version: CLI_VERSION,
    }),
    "utf8",
  );
  try {
    await run(calls);
  } finally {
    fs.rmSync(statePath, { force: true });
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

function jsonRecord(stdout: string): Record<string, unknown> {
  const body: unknown = JSON.parse(stdout);
  assert.ok(isRecord(body), `expected a JSON object, got: ${stdout}`);
  return body;
}

/** The record under `key` of a JSON answer, e.g. `evaluation` or `session`. */
function childRecord(stdout: string, key: string): Record<string, unknown> {
  const child = jsonRecord(stdout)[key];
  assert.ok(isRecord(child), `expected '${key}' to be an object in: ${stdout}`);
  return child;
}

function refusalOf(stdout: string): { readonly code: unknown; readonly error: unknown } {
  const body = jsonRecord(stdout);
  return { code: body.code, error: body.error };
}

describe("quality flags bounded by the game-rule caps", () => {
  let runtimeDir = "";
  const env = { POB2_OFFLINE: "1", POB2_NO_CHANGELOG_NOTICE: "1" } as const;

  before(() => {
    runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-quality-caps-"));
  });
  after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  // Command, its argv without the flag, and the daemon action that carries gem_quality.
  const gemQualityCommands: readonly (readonly [string, readonly string[], string])[] = [
    ["what-if skill", ["what-if", "skill", "--gem-group", "1", "--gem-index", "1"], "what_if"],
    [
      "verify gem",
      ["verify", "gem", "--group", "1", "--gem-index", "1", "--expect", "up"],
      "what_if",
    ],
    ["skills supports", ["skills", "supports"], "skills_supports"],
  ];

  for (const [name, argv, action] of gemQualityCommands) {
    it(`${name} --gem-quality accepts ${MAX_GEM_QUALITY} and refuses ${MAX_GEM_QUALITY + 1}`, async () => {
      await withRecordingDaemon(runtimeDir, async (calls) => {
        const accepted = await captureCli(
          [...argv, "--gem-quality", String(MAX_GEM_QUALITY), "--json"],
          { env, runtimeDir },
        );
        assert.equal(accepted.code, 0, `${accepted.stdout}\n${accepted.stderr}`);
        assert.equal(calls.length, 1);
        const sent = calls[0];
        assert.equal(sent?.action, action);
        assert.equal(isRecord(sent?.params) ? sent.params.gem_quality : null, MAX_GEM_QUALITY);

        const refused = await captureCli(
          [...argv, "--gem-quality", String(MAX_GEM_QUALITY + 1), "--json"],
          { env, runtimeDir },
        );
        assert.equal(refused.code, 1, refused.stdout);
        assert.deepEqual(refusalOf(refused.stdout), {
          code: "POE2-INVALID-ARGS",
          error: `Option '--gem-quality' must be <= ${MAX_GEM_QUALITY} (got ${MAX_GEM_QUALITY + 1}).`,
        });
        assert.equal(calls.length, 1, "a refused flag must not reach the daemon");
      });
    });
  }

  const catalysingExalt = ["--lever", "Exalted Orb", "--omen", "Omen of Catalysing Exaltation"];
  const itemQualityRefusal = {
    code: "POE2-INVALID-ARGS",
    error: `Option '--quality' must be <= ${MAX_ITEM_QUALITY} (got ${MAX_ITEM_QUALITY + 1}).`,
  };

  it(`craft odds --quality accepts ${MAX_ITEM_QUALITY} and refuses ${MAX_ITEM_QUALITY + 1}`, async () => {
    const odds = ["craft", "odds", "--base", "Amethyst Ring", "--want", "T1 Cast Speed"];
    const run = (extra: readonly string[]) =>
      captureCli([...odds, ...catalysingExalt, ...extra, "--json"], { env, runtimeDir });

    // Without quality the omen boosts nothing, and the hint names the range the flag accepts.
    const plain = await run([]);
    assert.equal(plain.code, 0, `${plain.stdout}\n${plain.stderr}`);
    const plainEval = childRecord(plain.stdout, "evaluation");
    assert.ok(
      String(plainEval.notes).includes(`--quality <1..${MAX_ITEM_QUALITY}>`),
      String(plainEval.notes),
    );

    const capped = await run(["--quality", String(MAX_ITEM_QUALITY), "--catalyst", "caster"]);
    assert.equal(capped.code, 0, `${capped.stdout}\n${capped.stderr}`);
    assert.equal(
      childRecord(capped.stdout, "evaluation").targetWeight,
      catalysingModWeight(Number(plainEval.targetWeight), MAX_ITEM_QUALITY),
    );

    const refused = await run(["--quality", String(MAX_ITEM_QUALITY + 1), "--catalyst", "caster"]);
    assert.equal(refused.code, 1, refused.stdout);
    assert.deepEqual(refusalOf(refused.stdout), itemQualityRefusal);
  });

  it(`craft emulate --quality accepts ${MAX_ITEM_QUALITY} and refuses ${MAX_ITEM_QUALITY + 1}`, async () => {
    const session = path.join(runtimeDir, "quality_bench.json");
    const emulate = (action: string, extra: readonly string[]) =>
      captureCli(["craft", "emulate", action, ...extra, "--session", session, "--json"], {
        env,
        runtimeDir,
      });
    const atCap = ["--quality", String(MAX_ITEM_QUALITY), "--catalyst", "caster"];
    const overCap = ["--quality", String(MAX_ITEM_QUALITY + 1), "--catalyst", "caster"];

    const started = await emulate("start", ["--base", "Amethyst Ring"]);
    assert.equal(started.code, 0, `${started.stdout}\n${started.stderr}`);

    // An action that does not consume the quality keeps it in the saved session.
    const applied = await emulate("apply", ["--lever", "Orb of Alchemy", ...atCap]);
    assert.equal(applied.code, 0, `${applied.stdout}\n${applied.stderr}`);
    const appliedState = childRecord(applied.stdout, "session").state;
    assert.equal(isRecord(appliedState) ? appliedState.quality : null, MAX_ITEM_QUALITY);

    const hovered = await emulate("hover", [...catalysingExalt, ...atCap]);
    assert.equal(hovered.code, 0, `${hovered.stdout}\n${hovered.stderr}`);
    const hover = jsonRecord(hovered.stdout);
    assert.equal(hover.isLegal, true, hovered.stdout);
    assert.equal(JSON.stringify(hover.warnings).includes("catalyst_inactive"), false);

    for (const action of ["hover", "apply"]) {
      const refused = await emulate(action, [...catalysingExalt, ...overCap]);
      assert.equal(refused.code, 1, `${action}: ${refused.stdout}`);
      assert.deepEqual(refusalOf(refused.stdout), itemQualityRefusal);
    }

    // The refused apply left the session at its one applied step.
    const inspected = await emulate("inspect", []);
    assert.equal(inspected.code, 0, `${inspected.stdout}\n${inspected.stderr}`);
    assert.equal(childRecord(inspected.stdout, "session").stepCount, 1);
  });

  for (const sub of ["odds", "emulate"]) {
    it(`craft ${sub} usage names --quality with its range and --catalyst`, async () => {
      const help = await captureCli(["help", "craft", sub], { env, runtimeDir });
      assert.equal(help.code, 0, `${help.stdout}\n${help.stderr}`);
      // The line under "Usage:", not the title line that starts the answer.
      const usage = help.stdout.split("\n").find((line) => line.startsWith(`  pob2 craft ${sub} `));
      assert.ok(usage !== undefined, help.stdout);
      assert.ok(
        usage.includes(`[--quality 0..${MAX_ITEM_QUALITY}] [--catalyst <tag>]`),
        `usage omits the quality and catalyst flags: ${usage}`,
      );
    });
  }

  it(`craft verify-playbook bounds a step's quality like --quality (0..${MAX_ITEM_QUALITY})`, async () => {
    const verify = (quality: unknown) =>
      captureCli(
        [
          "craft",
          "verify-playbook",
          "--text",
          JSON.stringify({
            base: "Amethyst Ring",
            ilvl: 79,
            goalTargets: ["T2 maximum Mana"],
            steps: [
              { id: "seed", lever: "Perfect Orb of Transmutation", onHit: "next", onMiss: "next" },
              { id: "boost", lever: "Orb of Augmentation", quality, catalyst: "caster" },
            ],
          }),
          "--sims",
          "20",
          "--json",
        ],
        { env, runtimeDir },
      );

    for (const quality of [0, MAX_ITEM_QUALITY, null]) {
      const accepted = await verify(quality);
      assert.equal(accepted.code, 0, `${String(quality)}: ${accepted.stdout}\n${accepted.stderr}`);
    }

    const field = "Playbook step[1] 'quality'";
    const refusals: readonly (readonly [unknown, string])[] = [
      [MAX_ITEM_QUALITY + 1, `must be <= ${MAX_ITEM_QUALITY} (got ${MAX_ITEM_QUALITY + 1}).`],
      [-1, "must be >= 0 (got -1)."],
      [20.5, "requires an integer value (got 20.5)."],
      ["20", "requires an integer value (got string)."],
    ];
    for (const [quality, reason] of refusals) {
      const refused = await verify(quality);
      assert.equal(refused.code, 1, `${String(quality)}: ${refused.stdout}`);
      assert.deepEqual(refusalOf(refused.stdout), {
        code: "POE2-INVALID-ARGS",
        error: `${field} ${reason}`,
      });
    }
  });

  it("craft emulate refuses a saved session whose quality is out of range", async () => {
    const session = path.join(runtimeDir, "edited_bench.json");
    const emulate = (action: string, extra: readonly string[]) =>
      captureCli(["craft", "emulate", action, ...extra, "--session", session, "--json"], {
        env,
        runtimeDir,
      });
    const started = await emulate("start", ["--base", "Amethyst Ring"]);
    assert.equal(started.code, 0, `${started.stdout}\n${started.stderr}`);

    const saved = fs.readFileSync(session, "utf8");
    const edited = saved.replace('"quality": 0', `"quality": ${MAX_ITEM_QUALITY + 1}`);
    assert.notEqual(edited, saved, "the saved session must carry a quality to edit");
    fs.writeFileSync(session, edited, "utf8");

    const actions: readonly (readonly [string, readonly string[]])[] = [
      ["inspect", []],
      ["hover", catalysingExalt],
      ["apply", ["--lever", "Orb of Alchemy"]],
    ];
    for (const [action, extra] of actions) {
      const refused = await emulate(action, extra);
      assert.equal(refused.code, 1, `${action}: ${refused.stdout}`);
      assert.deepEqual(refusalOf(refused.stdout), {
        code: "POE2-INVALID-ARGS",
        error: `Invalid emulate session payload: 'quality' must be <= ${MAX_ITEM_QUALITY} (got ${MAX_ITEM_QUALITY + 1}).`,
      });
    }
    assert.equal(fs.readFileSync(session, "utf8"), edited, "a refused action must not rewrite it");
  });
});
