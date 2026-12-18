// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readOptionalNumber,
  readOptionalString,
  roundDecimals as roundTo,
} from "@pob4agents/core";
import {
  ANCHOR_META_CHAOS,
  ANCHOR_META_DIVINE,
  ANCHOR_META_EXALTED,
  CX_METADATA_TO_CANONICAL_KEY,
  DEFAULT_CHAOS_RATE_EX,
  DEFAULT_CRAFTING_PRICES_EX,
  DEFAULT_DIVINE_RATE_EX,
  HIGH_CONFIDENCE_VOLUME_DIV,
  MIN_TRUSTED_VOLUME_DIV,
  resolveCxCanonicalKey,
  TIERED_CURRENCY_CHAINS,
  thinFloorForKey,
} from "./cx_tables.js";

export {
  CX_METADATA_TO_CANONICAL_KEY,
  DEFAULT_CHAOS_RATE_EX,
  DEFAULT_CRAFTING_PRICES_EX,
  DEFAULT_DIVINE_RATE_EX,
  HIGH_CONFIDENCE_VOLUME_DIV,
  MIN_TRUSTED_VOLUME_DIV,
  resolveCxCanonicalKey,
  TIERED_CURRENCY_CHAINS,
};

export interface CxPriceQuote {
  readonly key: string;
  readonly exalted: number;
  readonly volumeDiv: number;
  readonly source: "ggg_cx_api" | "poe2scout" | "poe.ninja" | "baseline";
  readonly thinBookWarning: boolean;
  readonly tierInversionNotice?: string | undefined;
}

export interface CxPriceBook {
  readonly league: string;
  readonly divineRateEx: number;
  readonly chaosRateEx: number;
  readonly pricesByKey: Readonly<Record<string, number>>;
  readonly quotesByKey: Readonly<Record<string, CxPriceQuote>>;
  readonly sourceSummary: string;
  readonly stale: boolean;
  readonly hoursAggregated: readonly number[];
  readonly warnings: readonly string[];
}

export interface SecondaryPriceFeed {
  readonly source: "poe2scout" | "poe.ninja";
  readonly pricesEx: Readonly<Record<string, number>>;
  readonly volumesDiv: Readonly<Record<string, number>>;
}

interface AggregatedMarket {
  readonly left: string;
  readonly right: string;
  volLeft: number;
  volRight: number;
  minRatio: number | null;
  maxRatio: number | null;
}

interface AnchorCandidate {
  readonly priceEx: number;
  readonly volAsset: number;
  readonly volDiv: number;
  readonly ratioSpan: number;
}

function readRatioNumber(obj: unknown, key: string): number | null {
  if (!isRecord(obj)) {
    return null;
  }
  const v = obj[key];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function aggregateMarkets(
  snapshots: readonly unknown[],
  league: string | undefined,
): Map<string, AggregatedMarket> {
  const map = new Map<string, AggregatedMarket>();
  const targetLeague = league?.trim().toLowerCase();

  for (const snap of snapshots) {
    if (!isRecord(snap) || !isUnknownArray(snap.markets)) {
      continue;
    }
    for (const m of snap.markets) {
      if (!isRecord(m)) {
        continue;
      }
      const mLeague = (readOptionalString(m, "league") ?? "").trim().toLowerCase();
      if (targetLeague !== undefined && targetLeague.length > 0 && mLeague !== targetLeague) {
        continue;
      }
      let left = "";
      let right = "";
      if (isUnknownArray(m.market_pair) && m.market_pair.length >= 2) {
        left = typeof m.market_pair[0] === "string" ? m.market_pair[0] : "";
        right = typeof m.market_pair[1] === "string" ? m.market_pair[1] : "";
      } else {
        const marketId = readOptionalString(m, "market_id") ?? "";
        const parts = marketId.split("|");
        left = parts[0]?.trim() ?? "";
        right = parts[1]?.trim() ?? "";
      }
      if (left.length === 0 || right.length === 0 || !isRecord(m.volume_traded)) {
        continue;
      }
      const vL = readOptionalNumber(m.volume_traded, left) ?? 0;
      const vR = readOptionalNumber(m.volume_traded, right) ?? 0;
      if (vL <= 0 || vR <= 0) {
        continue;
      }
      const key = `${left}|${right}`;
      const existing = map.get(key) ?? {
        left,
        right,
        volLeft: 0,
        volRight: 0,
        minRatio: null,
        maxRatio: null,
      };
      existing.volLeft += vL;
      existing.volRight += vR;

      const loL = readRatioNumber(m.lowest_ratio, left);
      const loR = readRatioNumber(m.lowest_ratio, right);
      const hiL = readRatioNumber(m.highest_ratio, left);
      const hiR = readRatioNumber(m.highest_ratio, right);
      if (loL !== null && loR !== null) {
        const r = loR / loL;
        existing.minRatio = existing.minRatio === null ? r : Math.min(existing.minRatio, r);
      }
      if (hiL !== null && hiR !== null) {
        const r = hiR / hiL;
        existing.maxRatio = existing.maxRatio === null ? r : Math.max(existing.maxRatio, r);
      }
      map.set(key, existing);
    }
  }
  return map;
}

function findPairVolume(
  markets: ReadonlyMap<string, AggregatedMarket>,
  a: string,
  b: string,
): { readonly volA: number; readonly volB: number } | null {
  const fwd = markets.get(`${a}|${b}`);
  const rev = markets.get(`${b}|${a}`);
  let volA = 0;
  let volB = 0;
  if (fwd !== undefined) {
    volA += fwd.volLeft;
    volB += fwd.volRight;
  }
  if (rev !== undefined) {
    volA += rev.volRight;
    volB += rev.volLeft;
  }
  return volA > 0 && volB > 0 ? { volA, volB } : null;
}

function computeAnchors(markets: ReadonlyMap<string, AggregatedMarket>): {
  readonly divineRateEx: number;
  readonly chaosRateEx: number;
  readonly hasLiveDivine: boolean;
  readonly hasLiveChaos: boolean;
} {
  const divEx = findPairVolume(markets, ANCHOR_META_DIVINE, ANCHOR_META_EXALTED);
  const divChaos = findPairVolume(markets, ANCHOR_META_DIVINE, ANCHOR_META_CHAOS);
  const chaosEx = findPairVolume(markets, ANCHOR_META_CHAOS, ANCHOR_META_EXALTED);

  let divineRateEx = DEFAULT_DIVINE_RATE_EX;
  let hasLiveDivine = false;
  if (divEx !== null && divEx.volA >= 10 && divEx.volB >= 500) {
    divineRateEx = divEx.volB / divEx.volA;
    hasLiveDivine = true;
  } else if (divChaos !== null && chaosEx !== null && divChaos.volA >= 5 && chaosEx.volA >= 20) {
    divineRateEx = (divChaos.volB / divChaos.volA) * (chaosEx.volB / chaosEx.volA);
    hasLiveDivine = true;
  }

  let chaosRateEx = DEFAULT_CHAOS_RATE_EX;
  let hasLiveChaos = false;
  let weightedChaosNum = 0;
  let weightedChaosDen = 0;
  if (divChaos !== null && divChaos.volA >= 5) {
    const rateViaDiv = divineRateEx / (divChaos.volB / divChaos.volA);
    weightedChaosNum += rateViaDiv * divChaos.volA;
    weightedChaosDen += divChaos.volA;
  }
  if (chaosEx !== null && chaosEx.volA >= 10) {
    const rateDirect = chaosEx.volB / chaosEx.volA;
    const weight = chaosEx.volB / divineRateEx;
    weightedChaosNum += rateDirect * weight;
    weightedChaosDen += weight;
  }
  if (weightedChaosDen > 0) {
    chaosRateEx = weightedChaosNum / weightedChaosDen;
    hasLiveChaos = true;
  }
  return { divineRateEx, chaosRateEx, hasLiveDivine, hasLiveChaos };
}

function collectAnchorCandidates(
  markets: ReadonlyMap<string, AggregatedMarket>,
  anchorRateMap: Readonly<Record<string, number>>,
  divineRateEx: number,
  extraMetaMap?: Readonly<Record<string, string>> | undefined,
): Map<string, AnchorCandidate[]> {
  const candidatesByKey = new Map<string, AnchorCandidate[]>();
  for (const m of markets.values()) {
    const span =
      m.minRatio !== null && m.maxRatio !== null && m.minRatio > 0
        ? Math.max(m.maxRatio, m.minRatio) / Math.min(m.maxRatio, m.minRatio)
        : 1.0;

    let side: { asset: string; quote: string; volAsset: number; volQuote: number } | null = null;
    if (anchorRateMap[m.right] !== undefined && anchorRateMap[m.left] === undefined) {
      side = { asset: m.left, quote: m.right, volAsset: m.volLeft, volQuote: m.volRight };
    } else if (anchorRateMap[m.left] !== undefined && anchorRateMap[m.right] === undefined) {
      side = { asset: m.right, quote: m.left, volAsset: m.volRight, volQuote: m.volLeft };
    }
    if (side === null) {
      continue;
    }
    const qRate = anchorRateMap[side.quote];
    if (qRate === undefined || side.volAsset <= 0 || side.volQuote <= 0) {
      continue;
    }
    const priceEx = (side.volQuote / side.volAsset) * qRate;
    const volDiv = (side.volQuote * qRate) / divineRateEx;
    const isBigTicket = priceEx >= 10 * divineRateEx;
    const passGate = isBigTicket
      ? side.volAsset >= 1 && volDiv >= 10.0
      : side.volAsset >= 3 && volDiv >= MIN_TRUSTED_VOLUME_DIV;
    if (!passGate) {
      continue;
    }
    const key = resolveCxCanonicalKey(side.asset, extraMetaMap);
    const list = candidatesByKey.get(key) ?? [];
    list.push({ priceEx, volAsset: side.volAsset, volDiv, ratioSpan: span });
    candidatesByKey.set(key, list);
  }
  return candidatesByKey;
}

const SOURCE_PRIORITY: Readonly<Record<CxPriceQuote["source"], number>> = {
  ggg_cx_api: 3,
  "poe.ninja": 2,
  poe2scout: 1,
  baseline: 0,
};

function mergeSecondaryAndBaselines(
  quotes: Map<string, CxPriceQuote>,
  sourcesUsed: Set<string>,
  secondaryFeeds: readonly SecondaryPriceFeed[],
  extraMetaMap?: Readonly<Record<string, string>> | undefined,
): void {
  // Enforce strict §1.4 priority: 1st ggg_cx_api -> 2nd poe.ninja -> 3rd poe2scout -> 4th baseline.
  const orderedFeeds = [...secondaryFeeds].sort(
    (a, b) => SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source],
  );
  for (const feed of orderedFeeds) {
    let addedFromFeed = false;
    const incomingPriority = SOURCE_PRIORITY[feed.source];
    for (const [rawKey, rawPrice] of Object.entries(feed.pricesEx)) {
      if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
        continue;
      }
      const key = resolveCxCanonicalKey(rawKey, extraMetaMap);
      const existing = quotes.get(key);
      if (existing !== undefined) {
        const existingPriority = SOURCE_PRIORITY[existing.source];
        if (existingPriority > incomingPriority) {
          continue;
        }
        if (existingPriority === incomingPriority && existing.volumeDiv >= MIN_TRUSTED_VOLUME_DIV) {
          continue;
        }
      }
      const vol = ownValue(feed.volumesDiv, rawKey) ?? ownValue(feed.volumesDiv, key) ?? 0;
      quotes.set(key, {
        key,
        exalted: roundTo(rawPrice, 4),
        volumeDiv: roundTo(vol, 4),
        source: feed.source,
        thinBookWarning: vol < MIN_TRUSTED_VOLUME_DIV,
      });
      addedFromFeed = true;
    }
    if (addedFromFeed) {
      sourcesUsed.add(feed.source);
    }
  }

  for (const [key, val] of Object.entries(DEFAULT_CRAFTING_PRICES_EX)) {
    if (!quotes.has(key)) {
      quotes.set(key, {
        key,
        exalted: val,
        volumeDiv: 0,
        source: "baseline",
        thinBookWarning: false,
      });
    }
  }
}

function applyPostValuationGuardrails(quotes: Map<string, CxPriceQuote>, warnings: string[]): void {
  for (const [key, q] of quotes.entries()) {
    if (q.volumeDiv < MIN_TRUSTED_VOLUME_DIV) {
      const floor = thinFloorForKey(key);
      if (floor !== null && q.exalted < floor) {
        warnings.push(
          `Thin-book quote (${q.volumeDiv.toFixed(3)} Div) for '${key}' (${q.exalted} Ex) clamped to floor ${floor} Ex.`,
        );
        quotes.set(key, { ...q, exalted: floor, thinBookWarning: true });
      }
    }
  }

  for (const [lowK, midK, highK] of TIERED_CURRENCY_CHAINS) {
    const qLow = quotes.get(lowK);
    const qMid = quotes.get(midK);
    if (qLow !== undefined && qMid !== undefined && qMid.exalted < qLow.exalted) {
      if (qMid.volumeDiv < HIGH_CONFIDENCE_VOLUME_DIV) {
        quotes.set(midK, { ...qMid, exalted: roundTo(qLow.exalted * 1.25, 4) });
      } else {
        quotes.set(midK, {
          ...qMid,
          tierInversionNotice: `${midK} (${qMid.exalted} Ex) < ${lowK} (${qLow.exalted} Ex) on deep book`,
        });
      }
    }
    const updatedMid = quotes.get(midK);
    const qHigh = quotes.get(highK);
    if (updatedMid !== undefined && qHigh !== undefined && qHigh.exalted < updatedMid.exalted) {
      if (qHigh.volumeDiv < HIGH_CONFIDENCE_VOLUME_DIV) {
        quotes.set(highK, { ...qHigh, exalted: roundTo(updatedMid.exalted * 1.5, 4) });
      } else {
        quotes.set(highK, {
          ...qHigh,
          tierInversionNotice: `${highK} (${qHigh.exalted} Ex) < ${midK} (${updatedMid.exalted} Ex) on deep book`,
        });
      }
    }
  }

  const exQ = quotes.get("exalted_orb");
  const chQ = quotes.get("chaos_orb");
  const dvQ = quotes.get("divine_orb");
  if (exQ !== undefined && chQ !== undefined && chQ.exalted < exQ.exalted) {
    warnings.push(
      `3-tier currency sanity violation: chaos_orb (${chQ.exalted} Ex) < exalted_orb (${exQ.exalted} Ex); clamped to >= exalted.`,
    );
    quotes.set("chaos_orb", { ...chQ, exalted: exQ.exalted, thinBookWarning: true });
  }
  const latestCh = quotes.get("chaos_orb");
  if (latestCh !== undefined && dvQ !== undefined && dvQ.exalted < latestCh.exalted) {
    warnings.push(
      `3-tier currency sanity violation: divine_orb (${dvQ.exalted} Ex) < chaos_orb (${latestCh.exalted} Ex); clamped to >= chaos.`,
    );
    quotes.set("divine_orb", { ...dvQ, exalted: latestCh.exalted, thinBookWarning: true });
  }
}

/**
 * Pure deterministic 3-anchor VWAP + anti-spike + thin-book floor + monotonic chain pricer.
 */
export function buildCxPriceBook(
  snapshots: readonly unknown[],
  options: {
    readonly league?: string | undefined;
    readonly hoursAggregated?: readonly number[] | undefined;
    readonly secondaryFeeds?: readonly SecondaryPriceFeed[] | undefined;
    readonly stale?: boolean | undefined;
    readonly extraMetaMap?: Readonly<Record<string, string>> | undefined;
    readonly extraWarnings?: readonly string[] | undefined;
  } = {},
): CxPriceBook {
  const warnings: string[] = [...(options.extraWarnings ?? [])];
  const markets = aggregateMarkets(snapshots, options.league);
  const anchors = computeAnchors(markets);
  const anchorRateMap: Readonly<Record<string, number>> = {
    [ANCHOR_META_EXALTED]: 1.0,
    [ANCHOR_META_CHAOS]: anchors.chaosRateEx,
    [ANCHOR_META_DIVINE]: anchors.divineRateEx,
  };

  const candidatesByKey = collectAnchorCandidates(
    markets,
    anchorRateMap,
    anchors.divineRateEx,
    options.extraMetaMap,
  );
  const quotes = new Map<string, CxPriceQuote>();
  const sourcesUsed = new Set<string>();
  const hasLiveGggQuotes =
    anchors.hasLiveDivine || anchors.hasLiveChaos || candidatesByKey.size > 0;
  if (hasLiveGggQuotes) {
    sourcesUsed.add("ggg_cx_api");
  }

  quotes.set("exalted_orb", {
    key: "exalted_orb",
    exalted: 1.0,
    volumeDiv: 9999,
    source: hasLiveGggQuotes ? "ggg_cx_api" : "baseline",
    thinBookWarning: false,
  });
  quotes.set("divine_orb", {
    key: "divine_orb",
    exalted: roundTo(anchors.divineRateEx, 4),
    volumeDiv: anchors.hasLiveDivine ? 9999 : 0,
    source: anchors.hasLiveDivine ? "ggg_cx_api" : "baseline",
    thinBookWarning: false,
  });
  quotes.set("chaos_orb", {
    key: "chaos_orb",
    exalted: roundTo(anchors.chaosRateEx, 4),
    volumeDiv: anchors.hasLiveChaos ? 9999 : 0,
    source: anchors.hasLiveChaos ? "ggg_cx_api" : "baseline",
    thinBookWarning: false,
  });

  for (const [key, list] of candidatesByKey.entries()) {
    const maxVol = Math.max(...list.map((c) => c.volDiv));
    const kept = list.filter((c) => c.volDiv >= 0.05 * maxVol);
    let num = 0;
    let den = 0;
    let maxSpan = 1.0;
    for (const c of kept) {
      num += c.priceEx * c.volDiv;
      den += c.volDiv;
      maxSpan = Math.max(maxSpan, c.ratioSpan);
    }
    if (den <= 0) {
      continue;
    }
    quotes.set(key, {
      key,
      exalted: roundTo(num / den, 4),
      volumeDiv: roundTo(den, 4),
      source: "ggg_cx_api",
      thinBookWarning: maxSpan > 5.0 && den < HIGH_CONFIDENCE_VOLUME_DIV,
    });
  }

  mergeSecondaryAndBaselines(
    quotes,
    sourcesUsed,
    options.secondaryFeeds ?? [],
    options.extraMetaMap,
  );
  applyPostValuationGuardrails(quotes, warnings);

  const pricesByKey: Record<string, number> = {};
  const quotesByKey: Record<string, CxPriceQuote> = {};
  for (const [k, q] of quotes.entries()) {
    const safePrice = Number.isFinite(q.exalted) && q.exalted > 0 ? q.exalted : 1.0;
    pricesByKey[k] = safePrice;
    quotesByKey[k] = { ...q, exalted: safePrice };
  }

  return {
    league: options.league ?? "Standard",
    divineRateEx: pricesByKey.divine_orb ?? DEFAULT_DIVINE_RATE_EX,
    chaosRateEx: pricesByKey.chaos_orb ?? DEFAULT_CHAOS_RATE_EX,
    pricesByKey,
    quotesByKey,
    sourceSummary: sourcesUsed.size > 0 ? [...sourcesUsed].join("+") : "offline_baseline",
    stale: options.stale === true,
    hoursAggregated: options.hoursAggregated ?? [],
    warnings,
  };
}

export function parsePoe2ScoutPayload(
  payload: unknown,
  divineRateEx = DEFAULT_DIVINE_RATE_EX,
): SecondaryPriceFeed {
  const pricesEx: Record<string, number> = {};
  const volumesDiv: Record<string, number> = {};
  const items = isRecord(payload) && isUnknownArray(payload.items) ? payload.items : [];
  for (const row of items) {
    if (!isRecord(row)) {
      continue;
    }
    const name = readOptionalString(row, "text") ?? readOptionalString(row, "apiId") ?? "";
    const price = readOptionalNumber(row, "currentPrice");
    if (name.length === 0 || price === undefined || price <= 0) {
      continue;
    }
    const key = resolveCxCanonicalKey(name);
    pricesEx[key] = price;
    const vol = readOptionalNumber(row, "volume") ?? 0;
    volumesDiv[key] = vol > 0 ? (vol * price) / divineRateEx : 0;
  }
  return { source: "poe2scout", pricesEx, volumesDiv };
}

export function parsePoeNinjaExchangePayload(
  payload: unknown,
  divineRateEx = DEFAULT_DIVINE_RATE_EX,
): SecondaryPriceFeed {
  const pricesEx: Record<string, number> = {};
  const volumesDiv: Record<string, number> = {};
  if (!isRecord(payload) || !isUnknownArray(payload.lines)) {
    return { source: "poe.ninja", pricesEx, volumesDiv };
  }
  const core = isRecord(payload.core) ? payload.core : {};
  const rates = isRecord(core.rates) ? core.rates : {};
  const exPerPrimary = readOptionalNumber(rates, "exalted") ?? divineRateEx;
  const primaryId = (readOptionalString(core, "primary") ?? "divine").trim().toLowerCase();
  if (primaryId === "divine" && Number.isFinite(exPerPrimary) && exPerPrimary > 0) {
    pricesEx.divine_orb = exPerPrimary;
    volumesDiv.divine_orb = 100;
  }

  const idToName = new Map<string, string>();
  if (isUnknownArray(payload.items)) {
    for (const it of payload.items) {
      if (!isRecord(it)) {
        continue;
      }
      const id = readOptionalString(it, "id");
      const name = readOptionalString(it, "name");
      if (id !== undefined && name !== undefined) {
        idToName.set(id, name);
      }
    }
  }

  for (const row of payload.lines) {
    if (!isRecord(row)) {
      continue;
    }
    const cid = readOptionalString(row, "id") ?? "";
    const primaryVal = readOptionalNumber(row, "primaryValue");
    if (cid.length === 0 || primaryVal === undefined || primaryVal <= 0) {
      continue;
    }
    const exVal = primaryVal * exPerPrimary;
    const volPrimary = readOptionalNumber(row, "volumePrimaryValue") ?? 0;
    const key = resolveCxCanonicalKey(cid);
    pricesEx[key] = exVal;
    volumesDiv[key] = volPrimary;
    const name = idToName.get(cid);
    if (name !== undefined) {
      const nkey = resolveCxCanonicalKey(name);
      pricesEx[nkey] = exVal;
      volumesDiv[nkey] = volPrimary;
    }
  }
  return { source: "poe.ninja", pricesEx, volumesDiv };
}
