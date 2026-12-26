// SPDX-License-Identifier: GPL-3.0-only
import type { Trade2Client } from "@pob4agents/market";
import { escapeMdTableCell } from "../../output.js";
import type { ResolvedCliStatMapping } from "./stats.js";

type Trade2LiveSearchResult = Awaited<ReturnType<Trade2Client["search"]>>;

const CATEGORY_ALIAS_MAP: ReadonlyMap<string, string> = new Map([
  ["ring", "accessory.ring"],
  ["rings", "accessory.ring"],
  ["amulet", "accessory.amulet"],
  ["amulets", "accessory.amulet"],
  ["belt", "accessory.belt"],
  ["belts", "accessory.belt"],
  ["accessory", "accessory"],
  ["helmet", "armour.helmet"],
  ["helmets", "armour.helmet"],
  ["helm", "armour.helmet"],
  ["body", "armour.chest"],
  ["chest", "armour.chest"],
  ["body armour", "armour.chest"],
  ["body armor", "armour.chest"],
  ["gloves", "armour.gloves"],
  ["glove", "armour.gloves"],
  ["boots", "armour.boots"],
  ["boot", "armour.boots"],
  ["shield", "armour.shield"],
  ["shields", "armour.shield"],
  ["focus", "armour.focus"],
  ["foci", "armour.focus"],
  ["buckler", "armour.buckler"],
  ["quiver", "armour.quiver"],
  ["quivers", "armour.quiver"],
  ["armour", "armour"],
  ["armor", "armour"],
  ["weapon", "weapon"],
  ["bow", "weapon.bow"],
  ["bows", "weapon.bow"],
  ["crossbow", "weapon.crossbow"],
  ["crossbows", "weapon.crossbow"],
  ["wand", "weapon.wand"],
  ["wands", "weapon.wand"],
  ["staff", "weapon.staff"],
  ["staves", "weapon.staff"],
  ["quarterstaff", "weapon.warstaff"],
  ["warstaff", "weapon.warstaff"],
  ["sceptre", "weapon.sceptre"],
  ["sceptres", "weapon.sceptre"],
  ["spear", "weapon.spear"],
  ["spears", "weapon.spear"],
  ["claw", "weapon.claw"],
  ["dagger", "weapon.dagger"],
  ["flail", "weapon.flail"],
  ["sword", "weapon.onesword"],
  ["axe", "weapon.oneaxe"],
  ["mace", "weapon.onemace"],
  ["jewel", "jewel"],
  ["jewels", "jewel"],
  ["flask", "flask"],
  ["charm", "flask.charm"],
]);

const GENERIC_TYPE_HINT_EXAMPLES: ReadonlyMap<string, string> = new Map([
  ["accessory.ring", "'Gold Ring', 'Breach Ring', 'Amethyst Ring'"],
  ["accessory.amulet", "'Solar Amulet', 'Stellar Amulet'"],
  ["accessory.belt", "'Heavy Belt', 'Fine Belt'"],
  ["weapon.staff", "'Voltaic Staff', 'Chiming Staff'"],
  ["weapon.wand", "'Siphoning Wand', 'Attuned Wand'"],
  ["weapon.bow", "'Dualstring Bow', 'Gemini Bow'"],
  ["weapon.crossbow", "'Dyad Crossbow', 'Bombard Crossbow'"],
  ["armour.chest", "'Vile Robe', 'Expert Hexer's Robe'"],
  ["armour.helmet", "'Kamasan Tiara', 'Viper Cap'"],
  ["armour.gloves", "'Intricate Gloves', 'Goldcast Cuffs'"],
  ["armour.boots", "'Studded Boots', 'Sekhema Sandals'"],
  ["armour.focus", "'Tasalio Focus', 'Antler Focus'"],
  ["armour.shield", "'Oaksworn Shield', 'Tower Shield'"],
  ["armour.quiver", "'Primed Quiver', 'Visceral Quiver'"],
  ["jewel", "'Ruby', 'Emerald', 'Sapphire', 'Diamond'"],
]);

/**
 * Normalize a `--category` flag value: maps friendly category shorthands (`ring`, `staff`,
 * `amulet`, `belt`, `boots`, ...) to official Trade2 category options while passing dotted
 * Trade2 category IDs (`accessory.ring`, `weapon.staff`, ...) through verbatim.
 */
export function resolveTrade2CategoryFlag(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const low = trimmed.toLowerCase();
  return CATEGORY_ALIAS_MAP.get(low) ?? trimmed;
}

/**
 * Detect when a user mistakenly passes a broad item category (e.g. `--type Ring` or `--type Staff`)
 * instead of a concrete base type, returning an actionable `--category` hint warning.
 */
export function buildCategoryAsTypeWarning(typeRaw: string | undefined): string | null {
  if (typeRaw === undefined) {
    return null;
  }
  const trimmed = typeRaw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const mappedCat = CATEGORY_ALIAS_MAP.get(trimmed.toLowerCase());
  if (mappedCat === undefined) {
    return null;
  }
  const examples = GENERIC_TYPE_HINT_EXAMPLES.get(mappedCat);
  const exampleNote = examples !== undefined ? ` (e.g. ${examples})` : "";
  return `--type '${trimmed}' is a broad item category, not a specific PoE2 base type${exampleNote}; use --category ${mappedCat} to search across all bases in that category.`;
}

function formatListingPrice(row: Trade2LiveSearchResult["listings"][number]): string {
  if (row.priceAmount === null) {
    return "N/A";
  }
  const cur = row.priceCurrency.trim() || "exalted";
  const base = `${row.priceAmount} ${cur}`;
  if (row.priceEx !== null && cur !== "exalted") {
    return escapeMdTableCell(`${base} (~${row.priceEx} ex)`);
  }
  return escapeMdTableCell(base);
}

function formatListingModsPreview(mods: readonly string[]): string {
  if (mods.length === 0) {
    return "-";
  }
  const shown = mods.slice(0, 4).join("; ");
  const suffix = mods.length > 4 ? ` (+${mods.length - 4})` : "";
  const full = `${shown}${suffix}`;
  return escapeMdTableCell(full.length > 140 ? `${full.slice(0, 137)}...` : full);
}

/**
 * Render `trade search` Markdown output:
 * - Always exposes live listings in a readable table with `Base Type` (`baseType`) column (T-2/T-3).
 * - Surfaces real HTTP status / errorCode / errorMessage on L0 degradation (T-1).
 */
export function renderTradeSearchMarkdown(
  res: Omit<Trade2LiveSearchResult, "rawEntries">,
  safeWarnings: readonly string[],
  resolvedStats: readonly ResolvedCliStatMapping[] = [],
): string {
  const lines: string[] = [
    `### PoE2 Trade2 Search (${res.tier} | realm=${res.realm} | league=${res.league} | authTier=${res.authTier})`,
    `- Total: ${res.total ?? "N/A"} | Fetched: ${res.listings.length} (${res.distinctAccounts} distinct accounts) | Fallback=${res.authFallback}`,
    `- URL: ${res.searchUrl ?? res.tradeUrl}`,
  ];
  const mappedNonExplicit = resolvedStats.filter((r) => r.resolution !== "explicit_id");
  if (mappedNonExplicit.length > 0) {
    const summary = mappedNonExplicit
      .map((r) => {
        const label = r.text ?? r.intlText;
        return label !== undefined
          ? `"${r.input}" -> \`${r.id}\` (${label})`
          : `"${r.input}" -> \`${r.id}\``;
      })
      .join("; ");
    lines.push(`- Resolved stats: ${summary}`);
  }
  if (res.tier === "L0" && res.degradedReason !== undefined) {
    const parts: string[] = [res.degradedReason];
    if (res.httpStatus !== undefined) {
      parts.push(`HTTP ${res.httpStatus}`);
    }
    if (res.errorCode !== undefined) {
      parts.push(`code=${res.errorCode}`);
    }
    if (res.errorMessage !== undefined && res.errorMessage.length > 0) {
      parts.push(res.errorMessage);
    }
    lines.push(`- Degraded: ${parts.join(" | ")}`);
  }
  for (const w of safeWarnings) {
    lines.push(`- [warning] ${w}`);
  }
  if (res.listings.length > 0) {
    lines.push(
      "",
      "| # | Name | Base Type | iLvl | Price | Mods |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (let i = 0; i < res.listings.length; i += 1) {
      const row = res.listings[i];
      if (row === undefined) {
        continue;
      }
      const rawName = row.name.trim() || row.baseType.trim() || row.id;
      const nameLabel = row.corrupted ? `${rawName} [corrupted]` : rawName;
      const baseLabel = row.baseType.trim() || "-";
      const ilvlLabel = row.ilvl !== null ? String(row.ilvl) : "-";
      lines.push(
        `| ${i + 1} | ${escapeMdTableCell(nameLabel)} | ${escapeMdTableCell(baseLabel)} | ${ilvlLabel} | ${formatListingPrice(row)} | ${formatListingModsPreview(row.mods)} |`,
      );
    }
  }
  return lines.join("\n");
}
