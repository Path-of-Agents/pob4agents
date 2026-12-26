// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { groundQuery } from "@pob4agents/game-store";
import { getCachedGzReadCount } from "@pob4agents/game-store/gz-cache";
import { shouldRunStartupChangelogNotice } from "../src/cli/changelog.js";
import { parseGlobalArgs } from "../src/cli/global_args.js";
import { extractContextualGlossaryTerms } from "../src/cli/glossary_footer.js";
import { captureCli } from "./support/cli.js";

describe("CLI short -q scoping, shared gz JSON cache, and read-only global skill isolation", () => {
  it("keeps -q global only before a command, rejects -q on non-query commands, and avoids changelog -q false-quiet", async () => {
    // 1. Leading `-q` before command sets global quiet
    const leading = parseGlobalArgs(["-q", "lang"]);
    assert.equal(leading.flags.quiet, true);
    assert.equal(leading.command, "lang");
    assert.deepEqual(leading.subArgs, []);

    // 2. `--quiet` remains global anywhere
    const longQuiet = parseGlobalArgs(["lang", "--quiet"]);
    assert.equal(longQuiet.flags.quiet, true);
    assert.equal(longQuiet.command, "lang");

    // 3. `-q` after a command is NOT silently hijacked as global quiet
    const gemWithShortQ = parseGlobalArgs(["data", "gem", "-q", "Spark"]);
    assert.equal(gemWithShortQ.flags.quiet, false);
    assert.deepEqual(gemWithShortQ.subArgs, ["gem", "-q", "Spark"]);

    const groundWithShortQ = parseGlobalArgs(["ground", "-q", "Spirit"]);
    assert.equal(groundWithShortQ.flags.quiet, false);
    assert.deepEqual(groundWithShortQ.subArgs, ["-q", "Spirit"]);

    // 4. `data gem -q Spark` runs a multi-query batch, while non-query commands (`lang -q`) still reject `-q` explicitly
    const okGem = await captureCli(["data", "gem", "-q", "Spark", "--json"]);
    assert.equal(okGem.code, 0, okGem.stderr);
    assert.ok(okGem.stdout.includes('"batch": true'));

    const badLang = await captureCli(["lang", "-q", "--json"]);
    assert.equal(badLang.code, 1);
    assert.ok(badLang.stdout.includes("POE2-INVALID-ARGS"));
    assert.ok(badLang.stdout.includes("--quiet"));

    // 5. `shouldRunStartupChangelogNotice` treats leading `-q` as quiet, NOT subcommand `-q`
    assert.equal(
      shouldRunStartupChangelogNotice("data", ["-q", "data", "translate", "Spirit"], 0),
      false,
    );
    assert.equal(
      shouldRunStartupChangelogNotice("data", ["data", "translate", "-q", "Spirit"], 0),
      true,
    );
    assert.equal(shouldRunStartupChangelogNotice("ground", ["ground", "-q", "Spirit"], 0), false);
    assert.equal(shouldRunStartupChangelogNotice("ground", ["ground", "--verify"], 0), true);
    assert.equal(shouldRunStartupChangelogNotice("ground", ["-q", "ground", "--verify"], 0), false);
  });

  it("deduplicates synchronous gunzipSync reads across groundQuery and glossary_footer via shared cache", () => {
    const firstLookup = groundQuery("Blueflame Bracers", { limit: 3 });
    assert.ok(firstLookup.cards.length >= 1);
    const md = firstLookup.cards.map((c) => `${c.title}\n${c.slug}`).join("\n");
    extractContextualGlossaryTerms(
      { cards: firstLookup.cards, referenceEntries: firstLookup.referenceEntries },
      md,
    );

    const countAfterWarmup = getCachedGzReadCount();
    // Subsequent groundQuery + glossary extraction in the same process must perform ZERO new gunzipSync reads.
    const secondLookup = groundQuery("Vampiric Shrine", { limit: 3 });
    assert.ok(secondLookup.cards.length >= 1);
    extractContextualGlossaryTerms(
      { cards: secondLookup.cards, referenceEntries: secondLookup.referenceEntries },
      secondLookup.cards.map((c) => `${c.title}\n${c.slug}`).join("\n"),
    );
    assert.equal(getCachedGzReadCount(), countAfterWarmup);
  });

  it("ensures read-only CLI commands never implicitly write or overwrite ~/.agents, ~/.claude, or ~/.codex skills", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-readonly-nosync-"));
    const homeDir = path.join(tmp, "home");
    const runtimeDir = path.join(tmp, "rt");
    const skillDirs = [
      path.join(homeDir, ".agents", "skills", "pob2"),
      path.join(homeDir, ".claude", "skills", "pob2"),
      path.join(homeDir, ".codex", "skills", "pob2"),
    ];
    for (const dir of skillDirs) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "SKILL.md"), "# sentinel-do-not-overwrite\n", "utf8");
    }
    try {
      const env = { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_CHANGELOG_NOTICE: "1" };
      for (const argv of [
        ["ground", "Vampiric Shrine"],
        ["data", "base", "蓝玉咒符", "--realm", "cn"],
        ["data", "tree", "--realm", "cn", "--id", "32905"],
        ["data", "translate", "守魂者"],
        ["status", "--no-start"],
        ["about"],
        ["lang"],
      ] as const) {
        const res = await captureCli(argv, { homeDir, runtimeDir, cwd: tmp, env });
        assert.ok(
          res.code === 0 || (argv[0] === "status" && res.code === 5),
          `${argv.join(" ")}: ${res.stderr}`,
        );
        assert.doesNotMatch(res.stderr, /Auto-refreshed global agent skill/);
        for (const dir of skillDirs) {
          assert.equal(
            fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"),
            "# sentinel-do-not-overwrite\n",
            `read-only command '${argv.join(" ")}' unexpectedly modified ${dir}`,
          );
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
