#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import { loadMcpServerConfig } from "./config.js";
import { type RunningMcpHttpServer, startMcpHttpServer } from "./http/server.js";
import { loadOAuthServerConfig } from "./oauth/config.js";
import { createOAuthRuntime, type OAuthRuntime } from "./oauth/runtime.js";
import { sanitizeErrorMessage } from "./security.js";

const MIN_NODE_MAJOR = 26;

async function main(): Promise<void> {
  const major = Number.parseInt(process.versions.node, 10);
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    process.stderr.write(
      `pob2-mcp requires Node.js >= ${MIN_NODE_MAJOR} (detected ${process.versions.node}).\n`,
    );
    process.exitCode = 1;
    return;
  }

  const config = loadMcpServerConfig();
  const oauthConfig = loadOAuthServerConfig();
  let oauthRuntime: OAuthRuntime | null = null;
  if (oauthConfig !== null) {
    oauthRuntime = createOAuthRuntime({
      dataDir: config.dataDir,
      oauthConfig,
    });
  }

  let running: RunningMcpHttpServer;
  try {
    running = await startMcpHttpServer({
      config,
      ...(oauthRuntime !== null
        ? {
            authenticateRequest: oauthRuntime.authenticateRequest,
            extraRoutes: oauthRuntime.extraRoutes,
          }
        : {}),
      onError: (err) => {
        process.stderr.write(`[pob2-mcp] request error: ${sanitizeErrorMessage(err)}\n`);
      },
    });
  } catch (err) {
    oauthRuntime?.close();
    throw err;
  }

  const authMode = oauthRuntime !== null ? "oauth2.1" : "dev-unauthenticated";
  process.stderr.write(`[pob2-mcp] listening on ${running.url}/mcp (auth=${authMode})\n`);

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stderr.write(`[pob2-mcp] received ${signal}, shutting down...\n`);
    void running
      .close()
      .catch(() => {})
      .finally(() => {
        oauthRuntime?.close();
        process.exit(0);
      });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  process.stderr.write(`[pob2-mcp] fatal: ${sanitizeErrorMessage(err)}\n`);
  process.exitCode = 1;
});
