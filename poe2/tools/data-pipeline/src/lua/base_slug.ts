// SPDX-License-Identifier: GPL-3.0-only

const UNTAGGED_ARMOUR_SLUGS: Readonly<Record<string, string>> = {
  "Body Armour": "Body_Armours_str_dex_int",
  Boots: "Boots_int",
  Gloves: "Gloves_int",
  Helmet: "Helmets_int",
  Shield: "Shields_str",
};

/**
 * Derive the canonical PoE2 craft item-class slug for a base item from its
 * `Bases/*.lua` `type`, `subType`, `tags`, and display `name`.
 */
export function deriveBaseSlug(
  type: string,
  subType: string | undefined,
  tags: readonly string[],
  name: string,
): string {
  const cleanType = type.trim();
  const lowerSub = (subType ?? "").toLowerCase();
  if (cleanType === "Focus") return "Foci";
  if (cleanType === "TrapTool") return "Traps";
  if (cleanType === "Quarterstaff") return "Quarterstaves";
  if (cleanType === "Staff") {
    return lowerSub === "warstaff" || tags.includes("warstaff") ? "Quarterstaves" : "Staves";
  }
  if (cleanType === "Flask") {
    return lowerSub === "life" ? "Life_Flasks" : lowerSub === "mana" ? "Mana_Flasks" : "Flasks";
  }
  if (cleanType === "Jewel") {
    return lowerSub === "timeless" ? "Diamond" : name.trim().replace(/\s+/g, "_");
  }
  if (cleanType === "Buckler") return "Bucklers";
  if (cleanType === "Tower Shield") return "Shields_str";
  if (cleanType === "Targe") return "Shields_str_dex";
  if (cleanType === "Crest Shield") return "Shields_str_int";
  if (cleanType === "Shield" && (lowerSub === "evasion" || tags.includes("buckler"))) {
    return "Bucklers";
  }
  const typeToken = cleanType.replace(/\s+/g, "_");
  const pluralized = typeToken.endsWith("s") ? typeToken : `${typeToken}s`;
  const attrParts: string[] = [];
  if (
    lowerSub.includes("armour") ||
    tags.some((t) => t === "str_armour" || (t.startsWith("str_") && t.endsWith("_armour")))
  ) {
    attrParts.push("str");
  }
  if (
    lowerSub.includes("evasion") ||
    tags.some((t) => t === "dex_armour" || (t.includes("dex") && t.endsWith("_armour")))
  ) {
    attrParts.push("dex");
  }
  if (
    lowerSub.includes("energy shield") ||
    tags.some((t) => t === "int_armour" || (t.includes("int") && t.endsWith("_armour")))
  ) {
    attrParts.push("int");
  }
  if (attrParts.length > 0) return `${pluralized}_${attrParts.join("_")}`;
  return Object.hasOwn(UNTAGGED_ARMOUR_SLUGS, cleanType)
    ? (UNTAGGED_ARMOUR_SLUGS[cleanType] ?? pluralized)
    : pluralized;
}
