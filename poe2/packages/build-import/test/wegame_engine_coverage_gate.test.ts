// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { POB2_ENV_KEYS } from "@pob4agents/core";
import { GameDataStore } from "@pob4agents/game-store";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import { extractWeGameItemMods } from "../src/build_import/wegame/item_render.js";
import type { WeGameTranslator } from "../src/build_import/wegame/translate.js";

interface LocalEnginePaths {
  readonly pob2DataDir: string;
  readonly zhDataDir: string;
}

function discoverLocalEngineAndL10n(): LocalEnginePaths | null {
  const candidates: string[] = [];
  const envEngine = (process.env[POB2_ENV_KEYS.ENGINE_DIR] ?? "").trim();
  if (envEngine.length > 0) {
    candidates.push(envEngine, path.dirname(envEngine));
  }
  const envRuntime = (process.env[POB2_ENV_KEYS.RUNTIME_DIR] ?? "").trim();
  if (envRuntime.length > 0) {
    candidates.push(path.join(envRuntime, "engine"));
  }
  const localAppData = (process.env.LOCALAPPDATA ?? "").trim();
  if (localAppData.length > 0) {
    candidates.push(path.join(localAppData, "pob4agents2", "engine"));
  }
  candidates.push(path.join(os.homedir(), ".local", "share", "pob4agents2", "engine"));

  const envL10n = (process.env[POB2_ENV_KEYS.L10N_DIR] ?? "").trim();

  for (const base of candidates) {
    const pob2DataDir = fs.existsSync(path.join(base, "PoE2", "Data", "ModRunes.lua"))
      ? path.join(base, "PoE2", "Data")
      : fs.existsSync(path.join(base, "Data", "ModRunes.lua"))
        ? path.join(base, "Data")
        : null;
    if (pob2DataDir === null) {
      continue;
    }
    const zhCandidates = [
      ...(envL10n.length > 0 ? [envL10n, path.join(envL10n, "Data", "poe2")] : []),
      path.join(base, "Data", "poe2"),
      path.join(path.dirname(base), "Data", "poe2"),
    ];
    for (const zhCand of zhCandidates) {
      if (
        fs.existsSync(path.join(zhCand, "zh-rCN", "stats.json")) &&
        fs.existsSync(path.join(zhCand, "zh-rTW", "stats.json"))
      ) {
        return { pob2DataDir, zhDataDir: zhCand };
      }
    }
  }
  return null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readStatsEntries(filePath: string): Record<string, string> {
  const raw: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!isRecord(raw) || !isRecord(raw.entries)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.entries)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

const SKIP_LUA_STR_RE =
  /^(?:Metadata\/|Art\/|Audio\/|affix|group|type|Prefix|Suffix|Corrupted|Implicit|Rune|SoulCore|Idol|weapon|armour|caster|sceptre|wand|bow|quiver|body armour|boots|gloves|helmet|shield|focus|ring|amulet|belt|jewel)/i;

function extractLuaQuotedModLines(filePaths: readonly string[]): readonly string[] {
  const lines = new Set<string>();
  for (const fp of filePaths) {
    if (!fs.existsSync(fp)) continue;
    const text = fs.readFileSync(fp, "utf8");
    for (const m of text.matchAll(/"([^"\r\n]{6,})"/g)) {
      const s = m[1];
      if (s === undefined || SKIP_LUA_STR_RE.test(s)) continue;
      if (/[a-zA-Z]/.test(s) && /\s/.test(s) && !s.includes("/") && !s.startsWith("{tags:")) {
        lines.add(s);
      }
    }
  }
  return [...lines];
}

function extractUniqueModLines(uniquesDir: string): readonly string[] {
  if (!fs.existsSync(uniquesDir)) return [];
  const lines = new Set<string>();
  for (const f of fs.readdirSync(uniquesDir).filter((x) => x.endsWith(".lua"))) {
    const text = fs.readFileSync(path.join(uniquesDir, f), "utf8");
    for (const block of text.matchAll(/\[\[\r?\n([\s\S]*?)\r?\n\]\]/g)) {
      const body = block[1];
      if (body === undefined) continue;
      const rows = body.split(/\r?\n/).slice(2);
      for (const raw of rows) {
        const line = raw.replace(/^\{[^}]+\}/g, "").trim();
        if (
          line.length < 6 ||
          /^(?:Variant:|League:|Source:|Implicits:|Requires|LevelReq:|Sockets:|Radius:|Limited|Has Alt|Selected|Flavour|Corrupted|Mirrored|Sanctified)/i.test(
            line,
          )
        ) {
          continue;
        }
        lines.add(line);
      }
    }
  }
  return [...lines];
}

function enToTemplateCandidates(enLine: string): readonly string[] {
  const cleaned = enLine
    .replace(/^\{[^}]+\}/g, "")
    .replace(/^Bonded:\s*/i, "")
    .trim();
  let idx = 0;
  const braceTmpl = cleaned.replace(
    /\([+-]?\d+(?:\.\d+)?-[+-]?\d+(?:\.\d+)?\)|\b\d+(?:\.\d+)?\b/g,
    () => `{${idx++}}`,
  );
  const hashTmpl = cleaned.replace(
    /\([+-]?\d+(?:\.\d+)?-[+-]?\d+(?:\.\d+)?\)|\b\d+(?:\.\d+)?\b/g,
    "#",
  );
  return [
    cleaned,
    braceTmpl,
    hashTmpl,
    braceTmpl.replace(/\+\{/g, "{"),
    hashTmpl.replace(/\+#/g, "#"),
  ];
}

function fillSampleNumbers(tmpl: string): string {
  return tmpl
    .replace(/\{0(?::[^}]+)?\}/g, "12")
    .replace(/\{1(?::[^}]+)?\}/g, "24")
    .replace(/\{2(?::[^}]+)?\}/g, "4")
    .replace(/#/g, "12");
}

function measureTranslatedRatio(
  enLines: readonly string[],
  cnStats: Readonly<Record<string, string>>,
  tr: WeGameTranslator,
): { readonly available: number; readonly translated: number; readonly ratio: number } {
  let available = 0;
  let translated = 0;
  for (const enLine of enLines) {
    let zh: string | undefined;
    for (const cand of enToTemplateCandidates(enLine)) {
      if (Object.hasOwn(cnStats, cand)) {
        zh = cnStats[cand];
        break;
      }
    }
    if (zh === undefined) continue;
    available += 1;
    const sample = fillSampleNumbers(zh);
    if (tr.translateStatLine(sample).matched) {
      translated += 1;
    }
  }
  return {
    available,
    translated,
    ratio: available > 0 ? translated / available : 1,
  };
}

describe("WeGame engine full-corpus coverage regression gate (runs when local PoB2 Data + Data/poe2 are present)", () => {
  it("enforces coverage lower bounds across Uniques, ModItem, ModItemExclusive, ModRunes, ModVeiled, ModJewel, Bases, instills, and multiline", (t) => {
    const paths = discoverLocalEngineAndL10n();
    if (paths === null) {
      t.skip("Local PoB2 engine Data/ or Data/poe2 not present in this CI environment");
      return;
    }

    const cnStats = readStatsEntries(path.join(paths.zhDataDir, "zh-rCN", "stats.json"));
    const twStats = readStatsEntries(path.join(paths.zhDataDir, "zh-rTW", "stats.json"));
    const store = new GameDataStore();
    const tr = createWeGameTranslatorFromStore(store, undefined, {
      POB2_L10N_DIR: paths.zhDataDir,
    });

    const pools: ReadonlyArray<{
      readonly name: string;
      readonly lines: readonly string[];
      readonly minRatio: number;
    }> = [
      {
        name: "Uniques/*.lua",
        lines: extractUniqueModLines(path.join(paths.pob2DataDir, "Uniques")),
        minRatio: 0.95,
      },
      {
        name: "ModItem.lua",
        lines: extractLuaQuotedModLines([path.join(paths.pob2DataDir, "ModItem.lua")]),
        minRatio: 0.98,
      },
      {
        name: "ModItemExclusive.lua",
        lines: extractLuaQuotedModLines([path.join(paths.pob2DataDir, "ModItemExclusive.lua")]),
        minRatio: 0.98,
      },
      {
        name: "ModRunes.lua",
        lines: extractLuaQuotedModLines([path.join(paths.pob2DataDir, "ModRunes.lua")]),
        minRatio: 0.98,
      },
      {
        name: "ModVeiled.lua",
        lines: extractLuaQuotedModLines([path.join(paths.pob2DataDir, "ModVeiled.lua")]),
        minRatio: 0.98,
      },
      {
        name: "ModJewel.lua",
        lines: extractLuaQuotedModLines([path.join(paths.pob2DataDir, "ModJewel.lua")]),
        minRatio: 0.98,
      },
      {
        name: "Bases/*.lua",
        lines: extractLuaQuotedModLines(
          fs
            .readdirSync(path.join(paths.pob2DataDir, "Bases"))
            .filter((f) => f.endsWith(".lua"))
            .map((f) => path.join(paths.pob2DataDir, "Bases", f)),
        ),
        minRatio: 0.95,
      },
    ];

    for (const pool of pools) {
      const m = measureTranslatedRatio(pool.lines, cnStats, tr);
      assert.ok(m.available > 0, `Expected non-empty CN stat coverage for ${pool.name}`);
      assert.ok(
        m.ratio >= pool.minRatio,
        `${pool.name} coverage regressed: ${m.translated}/${m.available} (${(m.ratio * 100).toFixed(2)}%) < ${(pool.minRatio * 100).toFixed(0)}%`,
      );
    }

    // zh-rTW multiline stats (88 entries) >= 95% matched via sliding window
    const twMulti = Object.entries(twStats).filter(
      ([en, zh]) => en.includes("\n") || zh.includes("\n"),
    );
    let twMultiMatched = 0;
    for (const [, zh] of twMulti) {
      const sample = fillSampleNumbers(zh);
      const warnings = new Set<string>();
      const mods = extractWeGameItemMods(
        { explicitMods: [sample] },
        "explicitMods",
        tr,
        warnings,
        false,
      );
      if (warnings.size === 0 && mods.length > 0) {
        twMultiMatched += 1;
      }
    }
    const twMultiRatio = twMulti.length > 0 ? twMultiMatched / twMulti.length : 1;
    assert.ok(
      twMultiRatio >= 0.95,
      `zh-rTW multiline coverage regressed: ${twMultiMatched}/${twMulti.length} (${(twMultiRatio * 100).toFixed(1)}%) < 95%`,
    );

    // Exposure family retains explicit elements with real zh-rTW + zh-rCN overlays
    assert.equal(
      tr.translateStatLine("擊中時造成火焰曝曬").translated,
      "Inflict Fire Exposure on Hit",
    );
    assert.equal(
      tr.translateStatLine("擊中時造成閃電曝曬").translated,
      "Inflict Lightning Exposure on Hit",
    );

    // Instills Allocates regression floor
    const instills = store.getRuneInstillData().instills;
    let exactSpaced = 0;
    for (const ins of instills) {
      const res = tr.translateStatLine(`配置 ${ins.zhCn}`);
      if (res.matched && res.translated === `Allocates ${ins.name.trim()}`) {
        exactSpaced += 1;
      }
    }
    assert.ok(
      exactSpaced >= 810,
      `Instills spaced Allocates exact matches regressed: ${exactSpaced}/${instills.length} < 810`,
    );

    // Zero-placeholder real lines zero-regression floor (>= 99.6%, resilient to minor upstream Data/poe2 drift)
    let zpTotal = 0;
    let zpMatched = 0;
    const zpMisses: string[] = [];
    for (const dict of [cnStats, twStats]) {
      for (const [en, zh] of Object.entries(dict)) {
        if (
          en.includes("{") ||
          zh.includes("{") ||
          en.includes("#") ||
          zh.includes("#") ||
          en.includes("\n") ||
          zh.includes("\n") ||
          !/[\u3400-\u9fff\uf900-\ufaff]/.test(zh)
        ) {
          continue;
        }
        zpTotal += 1;
        if (tr.translateStatLine(zh).matched) {
          zpMatched += 1;
        } else if (zpMisses.length < 20) {
          zpMisses.push(`${zh} (en: ${en})`);
        }
      }
    }
    assert.ok(zpTotal >= 14_000, `Expected >=14000 zero-placeholder lines, got ${zpTotal}`);
    const zpRatio = zpMatched / zpTotal;
    assert.ok(
      zpRatio >= 0.996,
      `Zero-placeholder coverage regressed: ${zpMatched}/${zpTotal} (${(zpRatio * 100).toFixed(2)}%) < 99.6%; first ${zpMisses.length} unmatched:\n  - ${zpMisses.join("\n  - ")}`,
    );
  });
});
