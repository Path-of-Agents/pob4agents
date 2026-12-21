// SPDX-License-Identifier: GPL-3.0-only
import type { SocketParityResult } from "./socket_rules.js";

export interface SingleSocketRunePlan {
  readonly targetRunes: readonly string[];
  readonly targetSocketIndex: number;
  readonly filledOpenSocket: boolean;
}

/**
 * Single source of truth for replacing or filling exactly ONE socket on an item while
 * preserving all locked (`isSocketBound`) sockets, all other existing runes, and any
 * caller-protected socket indices (e.g. previous remediation rounds).
 * Returns `null` when no editable/unprotected socket is available.
 */
export function buildSingleSocketRunePlan(
  parity: SocketParityResult,
  newRuneName: string,
  protectedSocketIndices?: ReadonlySet<number>,
): SingleSocketRunePlan | null {
  if (parity.isMirrored || parity.runeSocketCount <= 0) {
    return null;
  }
  const lockedIdxSet = new Set<number>(parity.lockedSocketIndices);
  const existing = [...parity.existingRunes];

  // 1. Prefer filling an open (empty) socket so all existing runes are preserved intact.
  if (existing.length < parity.runeSocketCount) {
    const targetSocketIndex = existing.length;
    return {
      targetRunes: [...existing, newRuneName],
      targetSocketIndex,
      filledOpenSocket: true,
    };
  }

  // 2. Otherwise replace exactly ONE non-locked, non-protected socket while preserving all others.
  for (let i = 0; i < existing.length; i += 1) {
    if (lockedIdxSet.has(i) || protectedSocketIndices?.has(i) === true) {
      continue;
    }
    const next = [...existing];
    next[i] = newRuneName;
    return {
      targetRunes: next,
      targetSocketIndex: i,
      filledOpenSocket: false,
    };
  }

  return null;
}
