// SPDX-License-Identifier: GPL-3.0-only
import type { CalloutBox, TreeCallout } from "./types.js";

export interface CalloutLayoutInput {
  readonly nodeId: number;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly text: string;
  readonly accent?: TreeCallout["accent"] | undefined;
}

export interface CalloutLayoutBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface CalloutLayoutOptions {
  readonly fontSizePx?: number | undefined;
  readonly paddingX?: number | undefined;
  readonly paddingY?: number | undefined;
  readonly gapPx?: number | undefined;
  readonly initialOffsetPx?: number | undefined;
  readonly maxIterations?: number | undefined;
}

interface MutableBox {
  readonly nodeId: number;
  readonly anchorX: number;
  readonly anchorY: number;
  boxX: number;
  boxY: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
  readonly accent: NonNullable<TreeCallout["accent"]>;
}

/** Estimate rendered label width accounting for full-width CJK characters vs ASCII. */
export function estimateLabelWidthPx(text: string, fontSizePx = 12): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    units += code > 0x7f ? 1.0 : 0.58;
  }
  return Math.max(fontSizePx * 2.5, Math.ceil(units * fontSizePx));
}

function clamp(val: number, lo: number, hi: number): number {
  if (hi <= lo) return lo;
  return Math.max(lo, Math.min(hi, val));
}

/**
 * Deterministic 2D repulsion layout for callout bubbles so labels never overlap each other
 * and remain strictly inside the viewport rectangle. Shared by Tier 1 HTML and Tier 2 SVG.
 */
export function layoutCalloutBoxes(
  inputs: readonly CalloutLayoutInput[],
  bounds: CalloutLayoutBounds,
  options: CalloutLayoutOptions = {},
): readonly CalloutBox[] {
  if (inputs.length === 0) return [];

  const fontSize = options.fontSizePx ?? 12;
  const padX = options.paddingX ?? 8;
  const padY = options.paddingY ?? 5;
  const gap = options.gapPx ?? 6;
  const initialOffset = options.initialOffsetPx ?? 28;
  const maxIter = options.maxIterations ?? 48;

  let sumX = 0;
  let sumY = 0;
  for (const item of inputs) {
    sumX += item.anchorX;
    sumY += item.anchorY;
  }
  const centroidX = sumX / inputs.length;
  const centroidY = sumY / inputs.length;

  const boxes: MutableBox[] = inputs.map((item, idx) => {
    const width = Math.min(
      Math.max(48, bounds.maxX - bounds.minX - 8),
      estimateLabelWidthPx(item.text, fontSize) + padX * 2,
    );
    const height = Math.ceil(fontSize * 1.45) + padY * 2;
    let dx = item.anchorX - centroidX;
    let dy = item.anchorY - centroidY;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) {
      const fallbackAngle = ((idx * 137.508) % 360) * (Math.PI / 180);
      dx = Math.cos(fallbackAngle);
      dy = Math.sin(fallbackAngle);
    } else {
      dx /= len;
      dy /= len;
    }
    const rawX = item.anchorX + dx * initialOffset - width / 2;
    const rawY = item.anchorY + dy * initialOffset - height / 2;
    return {
      nodeId: item.nodeId,
      anchorX: item.anchorX,
      anchorY: item.anchorY,
      boxX: clamp(rawX, bounds.minX + 4, bounds.maxX - width - 4),
      boxY: clamp(rawY, bounds.minY + 4, bounds.maxY - height - 4),
      width,
      height,
      text: item.text,
      accent: item.accent ?? "gold",
    };
  });

  for (let iter = 0; iter < maxIter; iter += 1) {
    let moved = false;
    for (let i = 0; i < boxes.length; i += 1) {
      const a = boxes[i];
      if (a === undefined) continue;
      for (let j = i + 1; j < boxes.length; j += 1) {
        const b = boxes[j];
        if (b === undefined) continue;
        const aCx = a.boxX + a.width / 2;
        const aCy = a.boxY + a.height / 2;
        const bCx = b.boxX + b.width / 2;
        const bCy = b.boxY + b.height / 2;
        const overlapX = (a.width + b.width) / 2 + gap - Math.abs(bCx - aCx);
        const overlapY = (a.height + b.height) / 2 + gap - Math.abs(bCy - aCy);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          if (overlapX < overlapY) {
            const sign = bCx >= aCx ? 1 : -1;
            const shift = overlapX / 2 + 0.5;
            a.boxX -= sign * shift;
            b.boxX += sign * shift;
          } else {
            const sign = bCy >= aCy ? 1 : -1;
            const shift = overlapY / 2 + 0.5;
            a.boxY -= sign * shift;
            b.boxY += sign * shift;
          }
          a.boxX = clamp(a.boxX, bounds.minX + 4, bounds.maxX - a.width - 4);
          a.boxY = clamp(a.boxY, bounds.minY + 4, bounds.maxY - a.height - 4);
          b.boxX = clamp(b.boxX, bounds.minX + 4, bounds.maxX - b.width - 4);
          b.boxY = clamp(b.boxY, bounds.minY + 4, bounds.maxY - b.height - 4);
        }
      }
    }
    if (!moved) break;
  }

  return boxes.map((b) => ({
    nodeId: b.nodeId,
    anchorX: b.anchorX,
    anchorY: b.anchorY,
    boxX: Math.round(b.boxX * 10) / 10,
    boxY: Math.round(b.boxY * 10) / 10,
    width: b.width,
    height: b.height,
    text: b.text,
    accent: b.accent,
  }));
}
