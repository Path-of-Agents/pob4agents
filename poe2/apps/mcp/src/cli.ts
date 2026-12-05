#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import { loadMcpServerConfig } from "./config.js";
import { startMcpHttpServer } from "./http/server.js";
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
  const running = await startMcpHttpServer({
    config,
    onError: (err) => {
      process.stderr.write(`[pob2-mcp] request error: ${sanitizeErrorMessage(err)}\n`);
    },
  });
  process.stderr.write(`[pob2-mcp] listening on ${running.url}/mcp\n`);

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stderr.write(`[pob2-mcp] received ${signal}, shutting down...\n`);
    void running.close().finally(() => {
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
