// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, hasStrictTraditionalHan, isPrototypePollutionKey } from "@pob4agents/core";
import { TRI_REALM_TABLET_AND_RELIC_BASES } from "./base_catalog.js";
import type { CraftCnPatchRawData, CraftL10nRawData } from "./schemas.js";
import type { CraftCnTermSnapshot } from "./store_snapshot.js";

/**
 * Pure isomorphic official CN lookup index for crafting bases, currencies, omens,
 * essences, alloys, catalysts, and abyssal bones sourced from `wegame_cn_stat_patch`
 * and clean non-Traditional entries in `poe2_craft_l10n`.
 */
export class CraftCnTermIndex {
  readonly baseEnToCn = new Map<string, string>();
  private readonly baseEnLowToCn = new Map<string, string>();
  readonly staticEnToCn = new Map<string, string>();
  private readonly staticEnLowToCn = new Map<string, string>();
  readonly staticCnToEn = new Map<string, string>();

  constructor(
    l10n?: CraftL10nRawData,
    cnPatch?: CraftCnPatchRawData,
    precompiled?: CraftCnTermSnapshot,
  ) {
    if (precompiled !== undefined) {
      for (const [k, v] of precompiled.baseEnToCn) this.baseEnToCn.set(k, v);
      for (const [k, v] of precompiled.baseEnLowToCn) this.baseEnLowToCn.set(k, v);
      for (const [k, v] of precompiled.staticEnToCn) this.staticEnToCn.set(k, v);
      for (const [k, v] of precompiled.staticEnLowToCn) this.staticEnLowToCn.set(k, v);
      for (const [k, v] of precompiled.staticCnToEn) this.staticCnToEn.set(k, v);
      return;
    }
    // 1. Authoritative tri-realm Tablet & Relic CN base names
    for (const entry of TRI_REALM_TABLET_AND_RELIC_BASES) {
      this.registerBaseCn(entry.canonicalEn, entry.cn, true);
    }

    // 2. Official WeGame CN patch (`base_en_to_cn` & `static_en_to_cn`)
    if (cnPatch !== undefined) {
      for (const [en, cn] of Object.entries(cnPatch.base_en_to_cn)) {
        this.registerBaseCn(en, cn, true);
      }
      for (const [en, cn] of Object.entries(cnPatch.static_en_to_cn)) {
        this.registerStaticCn(en, cn);
      }
    }

    // 3. Unambiguous official CN base names from `poe2_craft_l10n.zh_to_base`
    if (l10n !== undefined) {
      const cnCandsByBase = new Map<string, string[]>();
      for (const [zh, en] of Object.entries(l10n.zh_to_base)) {
        const cleanZh = zh.trim();
        const cleanEn = en.trim();
        if (
          cleanZh.length === 0 ||
          cleanEn.length === 0 ||
          isPrototypePollutionKey(cleanEn) ||
          hasStrictTraditionalHan(cleanZh)
        ) {
          continue;
        }
        const list = cnCandsByBase.get(cleanEn);
        if (list === undefined) {
          cnCandsByBase.set(cleanEn, [cleanZh]);
        } else if (!list.includes(cleanZh)) {
          list.push(cleanZh);
        }
      }
      for (const [en, cands] of cnCandsByBase) {
        if (cands.length === 1 && cands[0] !== undefined) {
          this.registerBaseCn(en, cands[0], false);
        }
      }
    }
  }

  private registerBaseCn(en: string, cn: string, overwrite: boolean): void {
    const cleanEn = en.trim();
    const cleanCn = cn.trim();
    if (
      cleanEn.length === 0 ||
      cleanCn.length === 0 ||
      isPrototypePollutionKey(cleanEn) ||
      hasStrictTraditionalHan(cleanCn)
    ) {
      return;
    }
    if (!overwrite && this.baseEnToCn.has(cleanEn)) {
      return;
    }
    this.baseEnToCn.set(cleanEn, cleanCn);
    this.baseEnLowToCn.set(cleanEn.toLowerCase(), cleanCn);
  }

  private registerStaticCn(en: string, cn: string): void {
    const cleanEn = en.trim();
    const cleanCn = cn.trim();
    if (
      cleanEn.length === 0 ||
      cleanCn.length === 0 ||
      isPrototypePollutionKey(cleanEn) ||
      hasStrictTraditionalHan(cleanCn)
    ) {
      return;
    }
    this.staticEnToCn.set(cleanEn, cleanCn);
    this.staticEnLowToCn.set(cleanEn.toLowerCase(), cleanCn);
    if (!this.staticCnToEn.has(cleanCn)) {
      this.staticCnToEn.set(cleanCn, cleanEn);
    }
    const folded = foldHan(cleanCn);
    if (!this.staticCnToEn.has(folded)) {
      this.staticCnToEn.set(folded, cleanEn);
    }
  }

  lookupBaseCn(enBase: string): string | undefined {
    const clean = enBase.trim();
    if (clean.length === 0) {
      return undefined;
    }
    return this.baseEnToCn.get(clean) ?? this.baseEnLowToCn.get(clean.toLowerCase());
  }

  lookupTermCn(enTerm: string): string | undefined {
    const clean = enTerm.trim();
    if (clean.length === 0) {
      return undefined;
    }
    const low = clean.toLowerCase();
    return (
      this.staticEnToCn.get(clean) ??
      this.staticEnLowToCn.get(low) ??
      this.baseEnToCn.get(clean) ??
      this.baseEnLowToCn.get(low)
    );
  }

  resolveCnLeverName(rawZh: string): string | undefined {
    const clean = rawZh.trim();
    if (clean.length === 0) {
      return undefined;
    }
    return this.staticCnToEn.get(clean) ?? this.staticCnToEn.get(foldHan(clean));
  }

  toSnapshot(): CraftCnTermSnapshot {
    return {
      baseEnToCn: new Map(this.baseEnToCn),
      baseEnLowToCn: new Map(this.baseEnLowToCn),
      staticEnToCn: new Map(this.staticEnToCn),
      staticEnLowToCn: new Map(this.staticEnLowToCn),
      staticCnToEn: new Map(this.staticCnToEn),
    };
  }
}
