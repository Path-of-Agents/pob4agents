// SPDX-License-Identifier: GPL-3.0-only

const TWO_HAND_OFFHAND_BLOCKING_TYPES: ReadonlySet<string> = new Set([
  "crossbow",
  "quarterstaff",
  "warstaff",
  "staff",
  "talisman",
  "fishing rod",
  "two hand axe",
  "two hand mace",
  "two hand sword",
  "two handed axe",
  "two handed mace",
  "two handed sword",
]);

/**
 * Fallback check for whether an equipped mainhand weapon type occupies the paired offhand slot.
 * Callers prefer engine `slots[].valid` (when non-empty, keystones such as Giant's Blood,
 * Instruments of Power, or Lord of the Wilds allow an offhand) and skip this when an offhand is
 * already equipped. Bow allows Quiver and is intentionally excluded.
 */
export function isTwoHandBlockingOffhand(itemType: string): boolean {
  const low = itemType.trim().toLowerCase();
  if (low.length === 0) {
    return false;
  }
  return (
    TWO_HAND_OFFHAND_BLOCKING_TYPES.has(low) ||
    low.startsWith("two hand") ||
    low.startsWith("two-hand")
  );
}
