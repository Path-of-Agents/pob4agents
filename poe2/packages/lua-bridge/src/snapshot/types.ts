// SPDX-License-Identifier: GPL-3.0-only

import type { EngineCaps } from "../bridge/caps.js";
import type { EngineCall, EngineMethod, EngineMethodParams } from "../bridge/methods.js";

export type BuildScope = "ACTIVE_SETS" | "SETS" | "REPLACES_BUILD";

export interface SnapshotWorker {
  readonly slotName: string;
  lastGoodCode: string | null;
  hasLoadedBuild: boolean;
  isAlive(): boolean;
  getGeneration(): number;
  getRequestCount(): number;
  getCaps(): EngineCaps;
  getLocale?(): string | undefined;
  call<M extends EngineMethod>(
    method: M,
    params: EngineMethodParams[M],
    timeoutMs?: number,
  ): Promise<Record<string, unknown>>;
  callBatch?(
    calls: readonly EngineCall[],
    timeoutMs?: number,
  ): Promise<Array<Record<string, unknown>>>;
}

export interface BuildSnapshot {
  kind: "cow" | "code";
  token: string;
  fallbackCode: string | null;
  generation: number | null;
  capturedLevel: number | null;
  capturedDerivedStats: Readonly<Record<string, unknown>>;
}

export interface BuildDigest {
  readonly game: "poe2";
  readonly stats: Readonly<Record<string, unknown>>;
  readonly warnings: readonly string[];
  readonly buildInfo: Readonly<Record<string, unknown>>;
  readonly buildHeader: Readonly<Record<string, unknown>>;
  readonly primaryDpsKey: string;
  readonly primaryDps: number | string;
  readonly totalEhp: number | string;
  readonly life: number | string;
  readonly spirit: number | string;
  readonly pointsUsed?: number | undefined;
  readonly skillFlags?: Readonly<Record<string, unknown>> | undefined;
}

export interface HeadlineOffenceDigest {
  readonly averageDamage: number | string;
  readonly speed: number | string;
  readonly manaCost: number | string;
}

export interface HeadlineDigest {
  readonly primaryDpsKey: string;
  readonly primaryDps: number | string;
  readonly totalEhp: number | string;
  readonly life: number | string;
  readonly mana: number | string;
  readonly spirit: number | string;
  readonly spiritUnreserved: number | string;
  readonly offence: HeadlineOffenceDigest;
  readonly points: Readonly<Record<string, unknown>>;
}

export interface StatDeltaRow {
  readonly stat: string;
  readonly label: string;
  readonly unit: string;
  readonly before: number | string;
  readonly after: number | string;
  readonly delta: number | null;
  readonly pct: number | null;
  readonly beforeStr: string;
  readonly afterStr: string;
  readonly deltaStr: string;
}

export interface DigestDiff {
  readonly deltas: readonly StatDeltaRow[];
  readonly newWarnings: readonly string[];
  readonly resolvedWarnings: readonly string[];
  readonly allWarningsAfter: readonly string[];
  readonly pointsBefore: Readonly<Record<string, unknown>>;
  readonly pointsAfter: Readonly<Record<string, unknown>>;
}

export interface VerifyBuildResult {
  readonly verified: boolean;
  readonly detail: string;
  readonly differing?: readonly string[] | undefined;
  readonly fallback?: string | undefined;
}

export interface CowSnapshotOptions {
  readonly apply?: boolean | undefined;
  readonly scope?: BuildScope | undefined;
  readonly verifyRestore?: boolean | undefined;
  readonly isolatedDerivedStats?: readonly string[] | undefined;
}

export interface CowSnapshotResult<T> {
  readonly game: "poe2";
  readonly applied: boolean;
  readonly mode: string;
  readonly detail: T;
  readonly before: HeadlineDigest;
  readonly after: HeadlineDigest;
  /** Complete pre/post engine stat snapshots (includes all 5 *MaximumHitTaken & defensive chassis). */
  readonly beforeStats?: Readonly<Record<string, unknown>> | undefined;
  readonly afterStats?: Readonly<Record<string, unknown>> | undefined;
  readonly diff: DigestDiff;
  readonly verified: boolean;
  readonly restoreFallback?: string | undefined;
}
