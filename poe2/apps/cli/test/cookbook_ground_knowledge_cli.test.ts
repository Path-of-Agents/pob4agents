// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { z } from "zod";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import { captureCli } from "./support/cli.js";

const GroundCookbookJsonSchema = z.object({
  ok: z.literal(true),
  cookbookCount: z.number().int().nonnegative(),
  cookbookEntries: z.array(
    z.object({
      slug: z.string(),
      title: z.string(),
      titleZh: z.string(),
      effectiveSeverity: z.enum(["gate", "advisory"]),
      evidenceTier: z.enum(["engine_verified", "empirical_verified", "wiki_cross_checked"]),
      stale: z.boolean(),
    }),
  ),
});

const KnowledgeStatusCookbookSchema = z.object({
  ok: z.literal(true),
  activeEnginePatch: z.string().optional(),
  cookbook: z.object({
    total: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    needsReverify: z.number().int().nonnegative(),
    staleByPatch: z.number().int().nonnegative(),
    upstreamFixed: z.number().int().nonnegative(),
    retired: z.number().int().nonnegative(),
    byEvidenceTier: z.object({
      engine_verified: z.number().int().nonnegative(),
      empirical_verified: z.number().int().nonnegative(),
      wiki_cross_checked: z.number().int().nonnegative(),
    }),
  }),
});

const KnowledgeAuditCookbookSchema = z.object({
  ok: z.literal(true),
  passed: z.boolean(),
  cookbook: z.object({
    staleByPatch: z.number().int().nonnegative(),
    staleSlugs: z.array(z.string()),
  }),
  findings: z.array(z.string()),
});

describe("Cookbook CLI integration: ground, knowledge status/audit/show, and diagnose formatting", () => {
  let runtimeDir = "";
  const env = { POB2_OFFLINE: "1" } as const;

  before(() => {
    runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-cookbook-cli-"));
  });
  after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  it("surfaces Cookbook entries in `pob2 ground` for both EN and ZH queries", async () => {
    const enRes = await captureCli(["ground", "glacial bolt", "--json"], { env, runtimeDir });
    assert.equal(enRes.code, 0, enRes.stderr);
    const enParsed = GroundCookbookJsonSchema.parse(JSON.parse(enRes.stdout));
    assert.ok(enParsed.cookbookCount >= 1);
    assert.ok(
      enParsed.cookbookEntries.some((e) => e.slug === "glacial-bolt-crystal-overlap-500ms"),
    );

    const zhRes = await captureCli(["ground", "雨淞"], { env, runtimeDir });
    assert.equal(zhRes.code, 0, zhRes.stderr);
    assert.ok(zhRes.stdout.includes("verglas-ice-crystal-extra-cold"));
    assert.ok(zhRes.stdout.includes("Verified Mechanics Cookbook Matches"));

    const rampageRes = await captureCli(["ground", "Rampage", "--json"], { env, runtimeDir });
    assert.equal(rampageRes.code, 0, rampageRes.stderr);
    const rampageParsed = GroundCookbookJsonSchema.parse(JSON.parse(rampageRes.stdout));
    assert.ok(
      rampageParsed.cookbookEntries.some((e) => e.slug === "rampage-stomp-cadence-speed-scaling"),
    );

    const bellRes = await captureCli(["ground", "风雷钟", "--json"], { env, runtimeDir });
    assert.equal(bellRes.code, 0, bellRes.stderr);
    const bellParsed = GroundCookbookJsonSchema.parse(JSON.parse(bellRes.stdout));
    assert.ok(
      bellParsed.cookbookEntries.some((e) => e.slug === "tempest-bell-shockwave-and-ailment-extra"),
    );

    const slamRes = await captureCli(["ground", "余震溢出", "--json"], { env, runtimeDir });
    assert.equal(slamRes.code, 0, slamRes.stderr);
    const slamParsed = GroundCookbookJsonSchema.parse(JSON.parse(slamRes.stdout));
    assert.ok(
      slamParsed.cookbookEntries.some((e) => e.slug === "surpassing-slam-aftershocks-unsimulated"),
    );

    for (const q of ["hollow form", "shield wall", "虚空魅影", "盾墙"]) {
      const hfRes = await captureCli(["ground", q, "--json"], { env, runtimeDir });
      assert.equal(hfRes.code, 0, hfRes.stderr);
      const hfParsed = GroundCookbookJsonSchema.parse(JSON.parse(hfRes.stdout));
      assert.ok(
        hfParsed.cookbookEntries.some((e) => e.slug === "hollow-form-shield-wall-mainhand-aps"),
        `Expected pob2 ground '${q}' to hit hollow-form-shield-wall-mainhand-aps`,
      );
    }
  });

  it("reports Cookbook evidence tiers and stale counts in `pob2 knowledge status/audit/show`", async () => {
    const statusJson = await captureCli(["knowledge", "status", "--json"], { env, runtimeDir });
    assert.equal(statusJson.code, 0, statusJson.stderr);
    const statusParsed = KnowledgeStatusCookbookSchema.parse(JSON.parse(statusJson.stdout));
    // The tier counts follow the committed entries, so a new entry does not need
    // a test edit; only a lost tier does. The tiers cover every entry, the
    // active count only the ones a build still gets.
    const tierTotal =
      statusParsed.cookbook.byEvidenceTier.engine_verified +
      statusParsed.cookbook.byEvidenceTier.empirical_verified +
      statusParsed.cookbook.byEvidenceTier.wiki_cross_checked;
    assert.equal(tierTotal, statusParsed.cookbook.total);
    assert.ok(statusParsed.cookbook.active <= statusParsed.cookbook.total);
    assert.ok(statusParsed.cookbook.byEvidenceTier.engine_verified > 0);
    assert.ok(statusParsed.cookbook.byEvidenceTier.empirical_verified > 0);

    const statusText = await captureCli(["knowledge", "status"], { env, runtimeDir });
    assert.equal(statusText.code, 0, statusText.stderr);
    assert.ok(
      statusText.stdout.includes(
        `empirical_verified=${statusParsed.cookbook.byEvidenceTier.empirical_verified}`,
      ),
    );
    assert.ok(statusText.stdout.includes("https://cookbook.moulei.win"));
    assert.equal(statusJson.stdout.includes("cookbook.moulei.win"), false);

    const auditStale = await captureCli(["knowledge", "audit", "--patch", "1.0", "--json"], {
      env,
      runtimeDir,
    });
    assert.equal(auditStale.code, 0, auditStale.stderr);
    const auditParsed = KnowledgeAuditCookbookSchema.parse(JSON.parse(auditStale.stdout));
    assert.equal(auditParsed.cookbook.staleByPatch, 0);
    assert.equal(
      auditParsed.cookbook.staleSlugs.includes("surpassing-slam-aftershocks-unsimulated"),
      false,
    );
    // Every entry is verified for 1.0 now, so the audit reports no stale finding and refuses to
    // name any entry as lagging behind the active patch.
    assert.deepEqual(auditParsed.findings, []);

    const auditStrictClean = await captureCli(
      ["knowledge", "audit", "--patch", "1.0", "--strict", "--json"],
      { env, runtimeDir },
    );
    assert.equal(auditStrictClean.code, 0, auditStrictClean.stderr);

    const shown = await captureCli(
      ["knowledge", "show", "glacial-bolt-crystal-overlap-500ms", "--json"],
      { env, runtimeDir },
    );
    assert.equal(shown.code, 0, shown.stderr);
    assert.ok(shown.stdout.includes("glacial-bolt-crystal-overlap-500ms"));
  });

  it("discloses mismatched 0.5 engine tree patch in `pob2 knowledge status` while keeping 1.0/offline output clean", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-knowledge-engine-patch-"));
    try {
      const rt = path.join(tmp, "rt");
      const cacheDir = path.join(tmp, "cache");
      fs.mkdirSync(rt, { recursive: true });

      // 1. Offline / no installed engine: header uses target patch 1.0.0 and omits activeEnginePatch
      const noEngMd = await captureCli(["knowledge", "status"], {
        env: { POB2_OFFLINE: "1" },
        runtimeDir: rt,
      });
      assert.equal(noEngMd.code, 0, noEngMd.stderr);
      assert.equal(noEngMd.stdout.split(/\r?\n/)[0], "PoE2 Knowledge (target patch 1.0.0)");
      const noEngJson = await captureCli(["knowledge", "status", "--json"], {
        env: { POB2_OFFLINE: "1" },
        runtimeDir: rt,
      });
      assert.equal(noEngJson.code, 0, noEngJson.stderr);
      const noEngParsed = KnowledgeStatusCookbookSchema.parse(JSON.parse(noEngJson.stdout));
      assert.equal(noEngParsed.activeEnginePatch, undefined);

      // 2. Installed legacy 0.5 engine (differs from target 1.0.0): header discloses active engine tree 0.5
      const eng05 = path.join(tmp, "eng-0_5");
      fs.mkdirSync(path.join(eng05, "PoE2", "TreeData", "0_5"), { recursive: true });
      fs.writeFileSync(
        path.join(eng05, "PoE2", "TreeData", "0_5", "tree.lua"),
        "return { classes = {} }\n",
        "utf8",
      );
      const legacyPatchMd = await captureCli(["knowledge", "status"], {
        env: { POB2_OFFLINE: "1", POB2_ENGINE_DIR: eng05 },
        runtimeDir: rt,
      });
      assert.equal(legacyPatchMd.code, 0, legacyPatchMd.stderr);
      assert.equal(
        legacyPatchMd.stdout.split(/\r?\n/)[0],
        "PoE2 Knowledge (target patch 1.0.0; active engine tree 0.5)",
      );
      const legacyPatchJson = await captureCli(["knowledge", "status", "--json"], {
        env: { POB2_OFFLINE: "1", POB2_ENGINE_DIR: eng05 },
        runtimeDir: rt,
      });
      assert.equal(legacyPatchJson.code, 0, legacyPatchJson.stderr);
      const legacyPatchParsed = KnowledgeStatusCookbookSchema.parse(
        JSON.parse(legacyPatchJson.stdout),
      );
      assert.equal(legacyPatchParsed.activeEnginePatch, "0.5");

      // 3. Installed engine with active 1.0 tree overlay matches target 1.0.0
      //    WITHOUT materializing or writing any overlay cache files to disk.
      const engOverlay = path.join(tmp, "eng-overlay");
      fs.mkdirSync(path.join(engOverlay, "PoE2", "Classes"), { recursive: true });
      fs.mkdirSync(path.join(engOverlay, "PoE2", "TreeData", "0_5"), { recursive: true });
      fs.writeFileSync(
        path.join(engOverlay, "PoE2", "Classes", "PassiveTree.lua"),
        "-- mock\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(engOverlay, "PoE2", "TreeData", "0_5", "tree.lua"),
        "return { classes = {} }\n",
        "utf8",
      );
      const overlayEnv = {
        POB2_OFFLINE: "1",
        POB2_ENGINE_DIR: engOverlay,
        POB2_CACHE_DIR: cacheDir,
      };
      const overlayMd = await captureCli(["knowledge", "status"], {
        env: overlayEnv,
        runtimeDir: rt,
      });
      assert.equal(overlayMd.code, 0, overlayMd.stderr);
      assert.equal(overlayMd.stdout.split(/\r?\n/)[0], "PoE2 Knowledge (target patch 1.0.0)");
      assert.equal(
        fs.existsSync(cacheDir),
        false,
        "knowledge status must stay read-only and never write overlay cache files",
      );

      // Even when cacheDir points to an unwritable file-as-dir path, read-only probing succeeds
      const blockingFile = path.join(tmp, "not-a-dir");
      fs.writeFileSync(blockingFile, "lock", "utf8");
      const overlayJson = await captureCli(["knowledge", "status", "--json"], {
        env: { ...overlayEnv, POB2_CACHE_DIR: blockingFile },
        runtimeDir: rt,
      });
      assert.equal(overlayJson.code, 0, overlayJson.stderr);
      const overlayParsed = KnowledgeStatusCookbookSchema.parse(JSON.parse(overlayJson.stdout));
      assert.equal(overlayParsed.activeEnginePatch, undefined);

      // 4. Real-layout engine with POB2_DISABLE_TREE_1_0_OVERLAY=1 reverts cleanly to 0.5 disclosure
      const disabledOverlayEnv = {
        ...overlayEnv,
        POB2_DISABLE_TREE_1_0_OVERLAY: "1",
      };
      const disabledMd = await captureCli(["knowledge", "status"], {
        env: disabledOverlayEnv,
        runtimeDir: rt,
      });
      assert.equal(disabledMd.code, 0, disabledMd.stderr);
      assert.equal(
        disabledMd.stdout.split(/\r?\n/)[0],
        "PoE2 Knowledge (target patch 1.0.0; active engine tree 0.5)",
      );
      const disabledJson = await captureCli(["knowledge", "status", "--json"], {
        env: disabledOverlayEnv,
        runtimeDir: rt,
      });
      assert.equal(disabledJson.code, 0, disabledJson.stderr);
      const disabledParsed = KnowledgeStatusCookbookSchema.parse(JSON.parse(disabledJson.stdout));
      assert.equal(disabledParsed.activeEnginePatch, "0.5");

      // 5. Native TreeData/1_0 engine matches target 1.0.0 with clean header
      const engNative10 = path.join(tmp, "eng-native-1_0");
      fs.mkdirSync(path.join(engNative10, "PoE2", "TreeData", "1_0"), { recursive: true });
      fs.writeFileSync(
        path.join(engNative10, "PoE2", "TreeData", "1_0", "tree.lua"),
        "return { classes = {} }\n",
        "utf8",
      );
      const native10Env = { POB2_OFFLINE: "1", POB2_ENGINE_DIR: engNative10 };
      const native10Md = await captureCli(["knowledge", "status"], {
        env: native10Env,
        runtimeDir: rt,
      });
      assert.equal(native10Md.code, 0, native10Md.stderr);
      assert.equal(native10Md.stdout.split(/\r?\n/)[0], "PoE2 Knowledge (target patch 1.0.0)");
      const native10Json = await captureCli(["knowledge", "status", "--json"], {
        env: native10Env,
        runtimeDir: rt,
      });
      assert.equal(native10Json.code, 0, native10Json.stderr);
      const native10Parsed = KnowledgeStatusCookbookSchema.parse(JSON.parse(native10Json.stdout));
      assert.equal(native10Parsed.activeEnginePatch, undefined);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("renders compact Cookbook notes with stale notices in diagnose/audit Markdown output", () => {
    const md = formatAuditMarkdown(
      {
        resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
        findings: [],
        cookbookNotes: [
          {
            slug: "glacial-bolt-crystal-overlap-500ms",
            title: "Glacial Bolt",
            titleZh: "冰川弩箭",
            summary: "Single crystal baseline.",
            summaryZh: "单冰晶基线。",
            category: "skill",
            patchVerified: "0.5.5",
            stale: true,
            staleNotice: "[Last verified in 0.5.5, pending re-verification for 1.0]",
            staleNoticeZh: "[上次验证于 0.5.5，当前 1.0 待复核]",
            downgradedFromGate: true,
            evidenceTier: "engine_verified",
            matchedBy: ["skill:glacial bolt"],
          },
        ],
      },
      { lang: "zh" },
    );

    assert.ok(md.includes("PoE2 实测机制备注 (Cookbook)"));
    assert.ok(md.includes("https://cookbook.moulei.win"));
    assert.ok(md.includes("glacial-bolt-crystal-overlap-500ms"));
    assert.ok(md.includes("上次验证于 0.5.5，当前 1.0 待复核"));
    assert.ok(md.includes("gate->advisory"));

    const enMd = formatAuditMarkdown(
      {
        resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
        findings: [],
        cookbookNotes: [
          {
            slug: "glacial-bolt-crystal-overlap-500ms",
            title: "Glacial Bolt",
            titleZh: "冰川弩箭",
            summary: "Single crystal baseline.",
            summaryZh: "单冰晶基线。",
            category: "skill",
            patchVerified: "1.0.0",
            stale: false,
            downgradedFromGate: false,
            evidenceTier: "engine_verified",
            matchedBy: ["skill:glacial bolt"],
          },
        ],
      },
      { lang: "en" },
    );
    assert.ok(enMd.includes("PoE2 Mechanics Notes (Cookbook)"));
    assert.ok(enMd.includes("https://cookbook.moulei.win"));
  });
});
