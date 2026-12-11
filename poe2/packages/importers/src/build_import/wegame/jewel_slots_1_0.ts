// SPDX-License-Identifier: GPL-3.0-only
import { PASSIVE_JEWEL_SLOTS } from "./tables.js";

/**
 * Complete 68-slot PoE2 1.0 passive tree jewel socket mapping (0-based WeGame `PassiveJewel_<N>`
 * index -> passive tree node ID), extracted from official GGG `tree_1_0.lua.gz` `jewelSlots`.
 * Indices `0..30` match 0.5.5 `PASSIVE_JEWEL_SLOTS` 1:1; `31..67` cover 1.0 additions offline.
 */
export const PASSIVE_JEWEL_SLOTS_1_0: Readonly<Record<number, number>> = {
  ...PASSIVE_JEWEL_SLOTS,
  31: 36578,
  32: 20785,
  33: 42961,
  34: 11753,
  35: 23788,
  36: 54258,
  37: 39047,
  38: 45196,
  39: 40415,
  40: 58953,
  41: 19598,
  42: 15484,
  43: 24912,
  44: 22613,
  45: 42747,
  46: 51396,
  47: 47055,
  48: 17820,
  49: 38296,
  50: 53779,
  51: 32671,
  52: 25809,
  53: 15438,
  54: 28544,
  55: 36130,
  56: 50864,
  57: 29123,
  58: 13511,
  59: 25970,
  60: 344,
  61: 60028,
  62: 38615,
  63: 60234,
  64: 57242,
  65: 27860,
  66: 16878,
  67: 43398,
};
