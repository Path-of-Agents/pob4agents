// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import type { AnalyzerWorker, BridgeLoadClient } from "@pob4agents/analyzer";
import { isRecord, readOptionalString, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import type { EngineCaller } from "@pob4agents/lua-bridge";
import type { AuthMiddleware, McpEngineWorker, RunningMcpHttpServer } from "../../src/index.js";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
} as const;

export const TENANT_A_ID = "github:alice-private-tenant-9981";
export const TENANT_B_ID = "google:bob-private-tenant-7742";

export const DOOM_BOW_TEXT =
  "Rarity: RARE\nDoom Bow\nGemini Bow\nImplicits: 0\n+80 to maximum Life";
export const STORM_BOW_TEXT =
  "Rarity: RARE\nStorm Bow\nGemini Bow\nImplicits: 0\n+120 to maximum Life";
export const IVORY_STAFF_TEXT =
  "Rarity: RARE\nIvory Staff\nQuarterstaff\nImplicits: 0\n+70 to maximum Life";

export function buildTestXml(opts: {
  readonly level: number;
  readonly className: string;
  readonly ascendClassName: string;
  readonly classId: number;
  readonly weaponText: string;
  readonly extraItemsXml?: string | undefined;
  readonly customMods?: string | undefined;
  readonly notes: string;
}): string {
  const customInput =
    opts.customMods && opts.customMods.length > 0
      ? `\n      <Input name="customMods" string="${opts.customMods}" />`
      : "";
  const extraItemsBlock =
    opts.extraItemsXml && opts.extraItemsXml.length > 0 ? `\n${opts.extraItemsXml}` : "";
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<PathOfBuilding2>",
    `  <Build level="${opts.level}" className="${opts.className}" ascendClassName="${opts.ascendClassName}" />`,
    `  <Notes>${opts.notes}</Notes>`,
    `  <Tree activeSpec="1"><Spec treeVersion="0_5" classId="${opts.classId}" nodes="10,20,30" /></Tree>`,
    '  <Items activeItemSet="1">',
    `    <Item id="1">${opts.weaponText}</Item>${extraItemsBlock}`,
    '    <ItemSet id="1"><Slot name="Weapon 1" itemId="1" /></ItemSet>',
    "  </Items>",
    '  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>',
    `  <Config activeConfigSet="1"><ConfigSet id="1">${customInput}</ConfigSet></Config>`,
    "</PathOfBuilding2>",
  ].join("\n");
}

export const BUILD_A_XML = buildTestXml({
  level: 94,
  className: "Witch",
  ascendClassName: "Infernalist",
  classId: 1,
  weaponText: DOOM_BOW_TEXT,
  notes: "Tenant A baseline notes",
});

export const BUILD_B_XML = buildTestXml({
  level: 95,
  className: "Monk",
  ascendClassName: "Invoker",
  classId: 10,
  weaponText: IVORY_STAFF_TEXT,
  notes: "Tenant B baseline notes",
});

interface StatefulWorkerState {
  level: number;
  className: string;
  ascendClassName: string;
  classId: number;
  weaponText: string;
  extraItemsXml: string;
  customMods: string;
  notes: string;
}

function parseStateFromXml(xml: string): StatefulWorkerState {
  const levelMatch = /level="(\d+)"/.exec(xml);
  const classMatch = /className="([^"]+)"/.exec(xml);
  const ascMatch = /ascendClassName="([^"]*)"/.exec(xml);
  const classIdMatch = /classId="(\d+)"/.exec(xml);
  const itemMatch = /<Item id="1">([\s\S]*?)<\/Item>/.exec(xml);
  const extraItemsMatch = /<\/Item>\n([\s\S]*?)\n\s*<ItemSet id="1">/.exec(xml);
  const customMatch = /name="customMods" string="([^"]*)"/.exec(xml);
  const notesMatch = /<Notes>([\s\S]*?)<\/Notes>/.exec(xml);
  return {
    level: levelMatch?.[1] !== undefined ? Number.parseInt(levelMatch[1], 10) : 90,
    className: classMatch?.[1] ?? "Witch",
    ascendClassName: ascMatch?.[1] ?? "",
    classId: classIdMatch?.[1] !== undefined ? Number.parseInt(classIdMatch[1], 10) : 1,
    weaponText: itemMatch?.[1] ?? DOOM_BOW_TEXT,
    extraItemsXml: extraItemsMatch?.[1] ?? "",
    customMods: customMatch?.[1] ?? "",
    notes: notesMatch?.[1] ?? "",
  };
}

export interface StatefulWorkerHooks {
  readonly redTextItems?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly failRedTextProbe?: (() => boolean) | undefined;
  readonly saveXmlOverride?: (() => string | undefined) | undefined;
  readonly exportCodeOverride?: (() => string | undefined) | undefined;
  readonly onImport?: (() => void) | undefined;
  readonly mutateDelayMs?: number | undefined;
}

function computeMockBuildStats(state: StatefulWorkerState): Record<string, unknown> {
  const baseDps = state.className === "Monk" ? 95_000 : 120_000;
  const equipBonus = state.weaponText.includes("Storm Bow") ? 15_000 : 0;
  const modBonus = state.customMods.length > 0 ? 25_000 : 0;
  return {
    stats: {
      CombinedDPS: baseDps + equipBonus + modBonus,
      TotalDPS: baseDps + equipBonus + modBonus,
      TotalEHP: 22_000,
      Life: 2400,
      EnergyShield: 1100,
      Mana: 800,
      Spirit: 140,
      SpiritUnreserved: 30,
      FireResist: 75,
      ColdResist: 75,
      LightningResist: 75,
      ChaosResist: 35,
      Armour: 1200,
      Evasion: 1800,
    },
  };
}

export function createStatefulTestWorker(
  workerId: string,
  hooks: StatefulWorkerHooks = {},
): McpEngineWorker {
  let alive = true;
  let lastGoodCode: string | null = null;
  let hasLoadedBuild = false;
  let reqCount = 0;
  let snapSeq = 0;
  let state: StatefulWorkerState = parseStateFromXml(BUILD_A_XML);
  const snaps = new Map<string, StatefulWorkerState>();

  const renderXml = (): string =>
    buildTestXml({
      level: state.level,
      className: state.className,
      ascendClassName: state.ascendClassName,
      classId: state.classId,
      weaponText: state.weaponText,
      extraItemsXml: state.extraItemsXml,
      customMods: state.customMods,
      notes: state.notes,
    });

  const call: EngineCaller = async (method, params) => {
    reqCount += 1;
    const m: string = method;
    const p: Record<string, unknown> = isRecord(params) ? params : {};
    switch (m) {
      case "import_code": {
        const code = readOptionalString(p, "code") ?? "";
        state = parseStateFromXml(shareCodeToXml(code));
        hooks.onImport?.();
        return { ok: true };
      }
      case "get_build_info":
        return {
          level: state.level,
          classId: state.classId,
          className: state.className,
          ascendClassName: state.ascendClassName,
          treeVersion: "0_5",
          pointsUsed: 3,
          pointsTotal: 120,
          ascUsed: 8,
        };
      case "get_stats":
        return computeMockBuildStats(state);
      case "get_notes":
        return { text: state.notes };
      case "save_xml":
        return { xml: hooks.saveXmlOverride?.() ?? renderXml() };
      case "export_code":
        return { code: hooks.exportCodeOverride?.() ?? xmlToShareCode(renderXml()) };
      case "get_tree_state":
        return { allocatedNodes: [10, 20, 30], treeVersion: "0_5" };
      case "list_items": {
        const lines = state.weaponText.split("\n");
        return {
          slots: [{ name: "Weapon 1", selItemId: 1 }],
          items: [
            {
              id: 1,
              name: lines[1] ?? "Unknown",
              baseName: lines[2] ?? "Unknown",
              rarity: "RARE",
              raw: state.weaponText,
            },
          ],
        };
      }
      case "list_skills":
        return { mainSocketGroup: 1, groups: [] };
      case "add_item": {
        if (hooks.mutateDelayMs !== undefined && hooks.mutateDelayMs > 0) {
          await new Promise((r) => setTimeout(r, hooks.mutateDelayMs));
        }
        const raw = readOptionalString(p, "raw");
        if (raw !== undefined) {
          state = { ...state, weaponText: raw };
        }
        return { ok: true, id: 1 };
      }
      case "set_custom_mods": {
        if (hooks.mutateDelayMs !== undefined && hooks.mutateDelayMs > 0) {
          await new Promise((r) => setTimeout(r, hooks.mutateDelayMs));
        }
        const text = readOptionalString(p, "text");
        if (text !== undefined) {
          state = { ...state, customMods: text };
        }
        return { ok: true };
      }
      case "set_alloc_mode":
        return { ok: true, changed: true };
      case "cow_snapshot": {
        snapSeq += 1;
        const snapId = `snap-${snapSeq}`;
        snaps.set(snapId, { ...state });
        return { snapId };
      }
      case "cow_restore": {
        const snap = snaps.get(readOptionalString(p, "snapId") ?? "");
        if (snap !== undefined) {
          state = { ...snap };
        }
        return { ok: true };
      }
      case "cow_drop":
        snaps.delete(readOptionalString(p, "snapId") ?? "");
        return { ok: true };
      case "red_text_probe": {
        if (hooks.failRedTextProbe?.() === true) {
          throw new Error("simulated red_text_probe failure");
        }
        const weaponLines = state.weaponText.split("\n");
        return {
          treeVersion: "0_5",
          activeWeaponSet: 1,
          ascendClassName: state.ascendClassName,
          equippedActiveItems: [
            {
              slot: "Weapon 1",
              itemName: weaponLines[1] ?? "Unknown",
              baseName: weaponLines[2] ?? "Unknown",
            },
          ],
          allocatedPassiveHighlights: [],
          items: hooks.redTextItems ?? [],
          passives: [],
          customMods: [],
          unsimulatedSkills: [],
          foxIdolUnsimulated: [],
        };
      }
      case "eval_honest_dehydration":
        return { dpsInflationRatio: 1.0, ehpInflationRatio: 1.0 };
      case "get_engine_diagnostics":
        return { bridgeHealthy: true };
      default:
        return { ok: true };
    }
  };

  const analyzerWorker: AnalyzerWorker = {
    slotName: workerId,
    get lastGoodCode() {
      return lastGoodCode;
    },
    set lastGoodCode(v: string | null) {
      lastGoodCode = v;
    },
    get hasLoadedBuild() {
      return hasLoadedBuild;
    },
    set hasLoadedBuild(v: boolean) {
      hasLoadedBuild = v;
    },
    pobVersion: "0.5.5-test",
    engineDir: "/fake/engine",
    isAlive: () => alive,
    getGeneration: () => 1,
    getRequestCount: () => reqCount,
    getCaps: () => ({ cowSnapshot: true }),
    call,
    async callBatch(calls) {
      const out: Record<string, unknown>[] = [];
      for (const c of calls) {
        out.push(await call(c.method, c.params ?? {}));
      }
      return out;
    },
    getEngineDiagnostics: () => call("get_engine_diagnostics", {}),
  };

  const loadClient: BridgeLoadClient = {
    call,
    getCaps: () => ({ cowSnapshot: true }),
    recordLoadedBuild(code) {
      lastGoodCode = code;
      hasLoadedBuild = true;
    },
  };

  return {
    workerId,
    analyzerWorker,
    loadClient,
    isAlive: () => alive,
    async close() {
      alive = false;
    },
  };
}

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  assert.ok(isRecord(parsed), `Expected JSON object, got: ${text.slice(0, 200)}`);
  return parsed;
}

export async function callModernTool(
  server: RunningMcpHttpServer,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  isError: boolean;
  payload: Record<string, unknown>;
  rawRpc: Record<string, unknown>;
}> {
  const res = await fetch(`${server.url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: MODERN_META },
    }),
  });
  assert.equal(res.status, 200);
  const rawRpc = parseJsonRecord(await res.text());
  if (isRecord(rawRpc.error)) {
    return { isError: true, payload: rawRpc.error, rawRpc };
  }
  const result = rawRpc.result;
  assert.ok(isRecord(result));
  const content = result.content;
  assert.ok(Array.isArray(content) && content.length > 0 && isRecord(content[0]));
  const text = String(content[0].text);
  let payload: Record<string, unknown>;
  try {
    payload = parseJsonRecord(text);
  } catch {
    payload = { rawText: text };
  }
  return {
    isError: result.isError === true,
    payload,
    rawRpc,
  };
}

export const tenantAuthMiddleware: AuthMiddleware = (request) => {
  const authHeader = request.headers.get("authorization") ?? "";
  if (authHeader === "Bearer token-alice") {
    return { ok: true, auth: { userId: TENANT_A_ID, scopes: ["mcp:tools"] } };
  }
  if (authHeader === "Bearer token-bob") {
    return { ok: true, auth: { userId: TENANT_B_ID, scopes: ["mcp:tools"] } };
  }
  return {
    ok: false,
    status: 401,
    error: "invalid_token",
    errorDescription: "Unauthorized",
  };
};
