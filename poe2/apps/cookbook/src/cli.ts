#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import { echoText, redactSecrets } from "@pob4agents/core";
import { loadCookbookServerConfig } from "./config.js";
import { startCookbookServer } from "./http/server.js";

const MIN_NODE_MAJOR = 26;

function formatSafeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return echoText(redactSecrets(raw));
}

async function main(): Promise<void> {
  const major = Number.parseInt(process.versions.node, 10);
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    process.stderr.write(
      `pob2-cookbook requires Node.js >= ${MIN_NODE_MAJOR} (detected ${process.versions.node}).\n`,
    );
    process.exitCode = 1;
    return;
  }

  const config = loadCookbookServerConfig();
  const running = await startCookbookServer({
    config,
    onError: (err) => {
      process.stderr.write(`[pob2-cookbook] request error: ${formatSafeError(err)}\n`);
    },
  });

  const bridgeStatus = config.githubToken !== undefined ? "github-bridge" : "local-only";
  process.stderr.write(
    `[pob2-cookbook] listening on ${running.url} (entries=${running.catalog.counts.total}, active=${running.catalog.counts.active}, mode=${bridgeStatus})\n`,
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stderr.write(`[pob2-cookbook] received ${signal}, shutting down...\n`);
    void running
      .close()
      .catch(() => {})
      .finally(() => {
        process.exit(0);
      });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  process.stderr.write(`[pob2-cookbook] fatal: ${formatSafeError(err)}\n`);
  process.exitCode = 1;
});
