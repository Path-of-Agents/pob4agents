// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, ownValue, readNonBlankString, readOptionalNumber } from "@pob4agents/core";
import type { AttributeKey, AttributeNodeInfo } from "@pob4agents/solvers";

export function parseOverrideAttr(rawOv: unknown): AttributeKey | null {
  if (typeof rawOv === "number") {
    if (rawOv === 1) return "str";
    if (rawOv === 2) return "dex";
    if (rawOv === 3) return "int";
    return null;
  }
  if (typeof rawOv === "string") {
    const low = rawOv.trim().toLowerCase();
    if (low === "1" || low === "str" || low === "strength") return "str";
    if (low === "2" || low === "dex" || low === "dexterity") return "dex";
    if (low === "3" || low === "int" || low === "intelligence") return "int";
    return null;
  }
  if (isRecord(rawOv)) {
    const name =
      `${readNonBlankString(rawOv, "name") ?? ""} ${readNonBlankString(rawOv, "attr") ?? ""}`.toLowerCase();
    if (name.includes("str")) return "str";
    if (name.includes("dex")) return "dex";
    if (name.includes("int")) return "int";
    if ((readOptionalNumber(rawOv, "grantedStrength") ?? 0) > 0) return "str";
    if ((readOptionalNumber(rawOv, "grantedDexterity") ?? 0) > 0) return "dex";
    if ((readOptionalNumber(rawOv, "grantedIntelligence") ?? 0) > 0) return "int";
  }
  return null;
}

export function collectAttributeNodes(
  nodesMap: Readonly<Record<string, unknown>>,
  allocatedNodes: readonly unknown[],
  overrides: Readonly<Record<string, unknown>>,
  nodeModes: Readonly<Record<string, unknown>>,
  ws1Set: ReadonlySet<number>,
  ws2Set: ReadonlySet<number>,
  ws3Set: ReadonlySet<number>,
  radiusJewelNodes: readonly number[],
  radiusProtection: number,
): AttributeNodeInfo[] {
  const jewelCoords: Array<readonly [number, number]> = [];
  for (const jnid of radiusJewelNodes) {
    const jnd = ownValue(nodesMap, String(jnid));
    if (isRecord(jnd)) {
      const x = readOptionalNumber(jnd, "x");
      const y = readOptionalNumber(jnd, "y");
      if (x !== undefined && y !== undefined) {
        jewelCoords.push([x, y]);
      }
    }
  }

  const out: AttributeNodeInfo[] = [];
  for (const rawNid of allocatedNodes) {
    if (typeof rawNid !== "number" || !Number.isFinite(rawNid)) {
      continue;
    }
    const nid = Math.trunc(rawNid);
    const nd = ownValue(nodesMap, String(nid));
    if (!isRecord(nd)) {
      continue;
    }
    const isAttrNode =
      nd.attribute === true ||
      nd.isAttribute === true ||
      readNonBlankString(nd, "name")?.toLowerCase() === "attribute";
    if (!isAttrNode) {
      continue;
    }
    const curAttr = parseOverrideAttr(ownValue(overrides, String(nid)));
    if (curAttr === null) {
      continue;
    }
    const rawMode = readOptionalNumber(nodeModes, String(nid));
    const modeNum =
      rawMode !== undefined
        ? Math.trunc(rawMode)
        : ws1Set.has(nid)
          ? 1
          : ws2Set.has(nid)
            ? 2
            : ws3Set.has(nid)
              ? 3
              : 0;
    const allocMode: 0 | 1 | 2 | 3 = modeNum === 1 ? 1 : modeNum === 2 ? 2 : modeNum === 3 ? 3 : 0;

    let inRadiusJewel = false;
    const nx = readOptionalNumber(nd, "x");
    const ny = readOptionalNumber(nd, "y");
    if (jewelCoords.length > 0 && nx !== undefined && ny !== undefined) {
      for (const [jx, jy] of jewelCoords) {
        if (Math.hypot(nx - jx, ny - jy) <= radiusProtection) {
          inRadiusJewel = true;
          break;
        }
      }
    }
    out.push({ nodeId: nid, currentAttr: curAttr, allocMode, inRadiusJewel });
  }
  return out;
}
