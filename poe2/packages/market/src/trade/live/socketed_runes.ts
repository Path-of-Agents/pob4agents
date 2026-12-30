// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  stripRichLinks,
} from "@pob4agents/core";

const JEWEL_SOCKET_BASES: ReadonlySet<string> = new Set([
  "Ruby",
  "Emerald",
  "Sapphire",
  "Diamond",
  "Time-Lost Ruby",
  "Time-Lost Emerald",
  "Time-Lost Sapphire",
  "Time-Lost Diamond",
  "Timeless Jewel",
]);

type SocketKind = "rune" | "jewel" | "gem";

export interface ExtractedTradeSockets {
  readonly runeSocketCount: number;
  readonly jewelSocketCount: number;
  readonly runeNames: readonly string[];
}

function classifySocketType(sock: unknown): SocketKind | null {
  if (!isRecord(sock)) {
    return "rune";
  }
  const rawType = readOptionalString(sock, "type")?.trim().toLowerCase();
  if (
    rawType === undefined ||
    rawType.length === 0 ||
    rawType === "rune" ||
    rawType === "augment"
  ) {
    return "rune";
  }
  if (rawType === "jewel") {
    return "jewel";
  }
  if (rawType === "gem") {
    return "gem";
  }
  return null;
}

function isSkillGemSocketedItem(entry: Readonly<Record<string, unknown>>): boolean {
  return (
    readOptionalNumber(entry, "frameType") === 4 ||
    readOptionalString(entry, "frameTypeId")?.trim().toLowerCase() === "gem" ||
    readOptionalBoolean(entry, "support") === true
  );
}

/**
 * Extract PoB2 equipment socket counts (`Sockets: S ...` / `Sockets: J ...`) and ordered
 * `Rune: <name>` headers from a Trade2 item's `sockets` and `socketedItems`.
 *
 * Skips granted skill gems (`frameType === 4` / `frameTypeId === "Gem"`), support gems,
 * gem sockets, and equipment jewels so only real socketed augments become `Rune:` headers.
 */
export function extractTradeSocketHeaders(
  item: Readonly<Record<string, unknown>>,
): ExtractedTradeSockets {
  const socketKindByIndex = new Map<number, SocketKind>();
  const rawToRunePos = new Map<number, number>();
  let explicitRuneSockets = 0;
  let jewelSocketCount = 0;

  if (isUnknownArray(item.sockets)) {
    for (let rawIdx = 0; rawIdx < item.sockets.length; rawIdx += 1) {
      const kind = classifySocketType(item.sockets[rawIdx]);
      if (kind === null) {
        continue;
      }
      socketKindByIndex.set(rawIdx, kind);
      if (kind === "rune") {
        rawToRunePos.set(rawIdx, explicitRuneSockets);
        explicitRuneSockets += 1;
      } else if (kind === "jewel") {
        jewelSocketCount += 1;
      }
    }
  }

  if (!isUnknownArray(item.socketedItems) || item.socketedItems.length === 0) {
    return { runeSocketCount: explicitRuneSockets, jewelSocketCount, runeNames: [] };
  }

  const indexed: Array<{ readonly pos: number; readonly order: number; readonly name: string }> =
    [];
  const unindexed: string[] = [];
  let maxRunePos = explicitRuneSockets - 1;

  for (let order = 0; order < item.socketedItems.length; order += 1) {
    const entry = item.socketedItems[order];
    if (!isRecord(entry) || isSkillGemSocketedItem(entry)) {
      continue;
    }

    const rawSocket = readOptionalNumber(entry, "socket");
    const hasSocketIdx = rawSocket !== undefined && Number.isInteger(rawSocket) && rawSocket >= 0;
    if (hasSocketIdx) {
      const targetKind = socketKindByIndex.get(rawSocket);
      if (targetKind === "jewel" || targetKind === "gem") {
        continue;
      }
    }

    const rawName =
      readNonBlankString(entry, "baseType") ??
      readNonBlankString(entry, "typeLine") ??
      readNonBlankString(entry, "name") ??
      "";
    const cleaned = stripRichLinks(rawName, { strictPipe: true }).trim();
    if (
      cleaned.length === 0 ||
      cleaned.toLowerCase() === "none" ||
      JEWEL_SOCKET_BASES.has(cleaned)
    ) {
      continue;
    }

    if (hasSocketIdx) {
      const pos = rawToRunePos.get(rawSocket) ?? rawSocket;
      if (pos > maxRunePos) {
        maxRunePos = pos;
      }
      indexed.push({ pos, order, name: cleaned });
    } else {
      unindexed.push(cleaned);
    }
  }

  indexed.sort((a, b) => a.pos - b.pos || a.order - b.order);
  const runeNames = [...indexed.map((entry) => entry.name), ...unindexed];
  const runeSocketCount =
    runeNames.length > 0
      ? Math.max(explicitRuneSockets, maxRunePos + 1, runeNames.length)
      : explicitRuneSockets;

  return { runeSocketCount, jewelSocketCount, runeNames };
}
