// SPDX-License-Identifier: GPL-3.0-only
/**
 * Limits on PoE2 build inputs, each defined once. Flag validators, RPC schemas,
 * solvers and MCP schemas bound their inputs with these instead of repeating
 * the number. Each comment says whether the limit is a rule poe2/AGENTS.md
 * states or only the bound the code already used. Help and describe strings
 * that spell a range by hand remain separate copies, and a value its callers
 * still disagree on stays a literal at each site until the rule is settled.
 */

/**
 * Node allocMode: 0 is the main tree (active in every weapon set), 1..3 is one
 * weapon set, the third unlocked by Duelist Master at Arms (poe2/AGENTS.md,
 * mechanics red lines).
 */
export const NODE_ALLOC_MODES = [0, 1, 2, 3] as const;
export type NodeAllocMode = (typeof NODE_ALLOC_MODES)[number];

/** Highest node allocMode, the third weapon set (poe2/AGENTS.md, mechanics red lines). */
export const MAX_NODE_ALLOC_MODE = 3;

/**
 * Highest gem level an input may ask for. An input bound, the one every
 * validator used before this module, not a statement about the game.
 */
export const MAX_GEM_LEVEL = 40;

/**
 * Highest gem quality, in percent, an input may ask for: the 1.0 gem quality
 * cap as the product owner states it. poe2/AGENTS.md does not list this one.
 */
export const MAX_GEM_QUALITY = 50;

/**
 * Highest quality, in percent, an input may give an item: the 1.0 hard cap on
 * an item's own quality (poe2/AGENTS.md, mechanics red lines). Quality granted
 * to the item from outside it is not under this cap.
 */
export const MAX_ITEM_QUALITY = 50;

/**
 * Highest character level an input may carry. An input bound, the one every
 * validator used before this module, not a statement about the game.
 */
export const MAX_CHARACTER_LEVEL = 100;

/**
 * Default weapon-set passive point cap of a standard 2-set build, used when an
 * input names no cap. A planner default, not a rule poe2/AGENTS.md states.
 */
export const MAX_WEAPON_SET_POINTS = 24;

/**
 * Default cap per weapon set once Duelist Master at Arms unlocks the third
 * set. A planner default as well; the route solver also reads a cap of exactly
 * this value as a 3-set build.
 */
export const MASTER_AT_ARMS_MAX_WEAPON_SET_POINTS = 30;

/**
 * Highest weapon-set point cap an input may ask for. An input bound as well:
 * it is the cap the offline router suggests for Witchhunter Weapon Master (the
 * warning in resolveOfflineClassAndCap, analyzer tree/offline_graph.ts).
 */
export const WEAPON_SET_POINTS_CEILING = 124;
