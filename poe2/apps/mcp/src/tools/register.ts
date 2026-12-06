// SPDX-License-Identifier: GPL-3.0-only
import { McpServer } from "@modelcontextprotocol/server";
import type { AuthContext } from "../auth.js";
import { MCP_SERVER_NAME, MCP_SERVER_VERSION } from "../config.js";
import { registerBuildTools } from "./build_tools.js";
import { registerCraftAndItemTool } from "./craft_tool.js";
import { registerGroundTool } from "./ground_tool.js";
import { registerTradeAndRegexTool } from "./trade_regex_tool.js";
import type { McpRuntimeServices, McpToolContext } from "./types.js";
import { registerWhatIfAndExportTools } from "./what_if_export_tools.js";

export const POE2_MCP_TOOL_NAMES = [
  "poe2_import_build",
  "poe2_diagnose_build",
  "poe2_inspect_build",
  "poe2_what_if",
  "poe2_export_build",
  "poe2_ground",
  "poe2_craft_and_item",
  "poe2_trade_and_regex",
] as const;

/**
 * Construct a fresh per-request `McpServer` instance bound to `auth` (multi-tenant isolation)
 * and register all 8 strongly-typed `poe2-v0.1.6` tools.
 */
export function createPoe2McpServer(services: McpRuntimeServices, auth: AuthContext): McpServer {
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });
  const ctx: McpToolContext = { services, auth };
  registerBuildTools(server, ctx);
  registerWhatIfAndExportTools(server, ctx);
  registerGroundTool(server, ctx);
  registerCraftAndItemTool(server, ctx);
  registerTradeAndRegexTool(server, ctx);
  return server;
}
