// SPDX-License-Identifier: GPL-3.0-only
export const TARGET_GAME_PATCH = "1.0.0" as const;
export const TARGET_MAJOR_MINOR = "1.0" as const;

const TREE_VER_RE = /^(\d+)_(\d+)/;

export interface VersionStamp {
  readonly pob2Version: string;
  readonly gamePatch: string;
  readonly targetGamePatch: string;
  readonly treeVersion: string;
  readonly patchMismatch: boolean;
  readonly reviewStatus: "ok" | "[待复核]";
  readonly reviewFlag?: "[待复核]" | undefined;
  readonly reviewReason?: string | undefined;
}

export interface VersionStampMeta {
  readonly pob2Version: string;
  readonly gamePatch: string;
  readonly versionStamp: VersionStamp;
  readonly reviewFlag?: "[待复核]" | undefined;
}

export interface BuildVersionStampOptions {
  readonly pob2Version?: string | null | undefined;
  readonly treeVersion?: string | null | undefined;
  readonly gamePatch?: string | null | undefined;
  /** True only when a legacy 0.5.5 engine is still running with the transitional 1.0 tree overlay. */
  readonly tree10OverlayActive?: boolean | undefined;
}

export function inferPatchFromTreeVersion(treeVersion?: string | null): string {
  const tv = (treeVersion ?? "").trim();
  const match = TREE_VER_RE.exec(tv);
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return TARGET_GAME_PATCH;
  }
  const majorMinor = `${match[1]}.${match[2]}`;
  if (majorMinor === TARGET_MAJOR_MINOR) {
    return TARGET_GAME_PATCH;
  }
  return majorMinor;
}

const LEGACY_OVERLAY_REVIEW_REASON =
  "Legacy PoE2 0.5.5 engine with 1.0 passive tree overlay active; upgrade engine to PoB2 1.0 for native 1.0 gems, items, and passive ModParser lines.";

export function buildVersionStamp(options: BuildVersionStampOptions = {}): VersionStamp {
  const pob2Version =
    options.pob2Version && options.pob2Version.trim().length > 0
      ? options.pob2Version.trim()
      : "unknown";
  const treeVersion =
    options.treeVersion && options.treeVersion.trim().length > 0
      ? options.treeVersion.trim()
      : "1_0";
  const detectedPatch =
    options.gamePatch && options.gamePatch.trim().length > 0
      ? options.gamePatch.trim()
      : inferPatchFromTreeVersion(treeVersion);

  const parts = detectedPatch.split(".");
  const detectedMajorMinor = parts.length >= 2 ? `${parts[0]}.${parts[1]}` : detectedPatch;
  const overlayTransitional =
    detectedMajorMinor === TARGET_MAJOR_MINOR && options.tree10OverlayActive === true;
  const patchMismatch = detectedMajorMinor !== TARGET_MAJOR_MINOR || overlayTransitional;

  if (patchMismatch) {
    const reviewReason = overlayTransitional
      ? LEGACY_OVERLAY_REVIEW_REASON
      : detectedMajorMinor === "0.5"
        ? `Build tree/patch (${detectedPatch}) is legacy PoE2 0.5 and differs from target PoE2 ${TARGET_GAME_PATCH}; mechanics & numbers require manual re-verification.`
        : `Build tree/patch (${detectedPatch}) differs from target PoE2 ${TARGET_GAME_PATCH}; mechanics & numbers require manual re-verification.`;
    return {
      pob2Version,
      gamePatch: detectedPatch,
      targetGamePatch: TARGET_GAME_PATCH,
      treeVersion,
      patchMismatch: true,
      reviewStatus: "[待复核]",
      reviewFlag: "[待复核]",
      reviewReason,
    };
  }

  return {
    pob2Version,
    gamePatch: detectedPatch,
    targetGamePatch: TARGET_GAME_PATCH,
    treeVersion,
    patchMismatch: false,
    reviewStatus: "ok",
  };
}

export function attachVersionStamp<T extends Record<string, unknown>>(
  payload: T,
  options: BuildVersionStampOptions = {},
): T & VersionStampMeta {
  const stamp = buildVersionStamp(options);
  return {
    ...payload,
    pob2Version: stamp.pob2Version,
    gamePatch: stamp.gamePatch,
    versionStamp: stamp,
    ...(stamp.patchMismatch ? { reviewFlag: "[待复核]" as const } : {}),
  };
}
