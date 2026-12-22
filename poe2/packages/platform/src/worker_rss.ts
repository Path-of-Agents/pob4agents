// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs/promises";

/**
 * Shared idle LuaJIT worker RSS recycle ceiling (`650 MiB`) for both CLI Daemon and MCP pools.
 * Sized above a warm PoE2 1.0 build + batch-GC working set so healthy workers are reused while
 * oversized idle workers are retired cleanly without disturbing in-flight requests.
 */
export const DEFAULT_MAX_IDLE_WORKER_RSS_BYTES = 650 * 1024 * 1024;
const DEFAULT_LINUX_PAGE_SIZE_BYTES = 4096;

export type WorkerRssReader = (pid: number) => Promise<number | null>;

/**
 * Parse resident memory (`VmRSS`) in bytes from Linux `/proc/<pid>/status`.
 * Uses kernel-computed kilobytes so it stays accurate across 4 KiB and 64 KiB page sizes.
 */
export function parseProcStatusVmRssBytes(statusText: string): number | null {
  const match = /^VmRSS:\s+(\d+)\s+kB\r?$/m.exec(statusText);
  if (match?.[1] === undefined) {
    return null;
  }
  const kb = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(kb) || kb < 0) {
    return null;
  }
  return kb * 1024;
}

/**
 * Parse resident set size (field 2, resident pages) in bytes from Linux `/proc/<pid>/statm`.
 */
export function parseProcStatmRssBytes(
  statmText: string,
  pageSizeBytes: number = DEFAULT_LINUX_PAGE_SIZE_BYTES,
): number | null {
  const parts = statmText.trim().split(/\s+/);
  const residentRaw = parts[1];
  if (residentRaw === undefined || !/^\d+$/.test(residentRaw)) {
    return null;
  }
  const pages = Number.parseInt(residentRaw, 10);
  if (
    !Number.isSafeInteger(pages) ||
    pages < 0 ||
    !Number.isFinite(pageSizeBytes) ||
    pageSizeBytes <= 0
  ) {
    return null;
  }
  return pages * pageSizeBytes;
}

/**
 * Best-effort read-only process RSS probe.
 * On Linux, reads `/proc/<pid>/status` (`VmRSS`) with `/proc/<pid>/statm` fallback.
 * On non-Linux hosts or any read failure, gracefully returns `null` without throwing.
 */
export async function readProcessRssBytes(pid: number): Promise<number | null> {
  if (process.platform !== "linux" || !Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  try {
    const statusText = await fs.readFile(`/proc/${pid}/status`, "utf8");
    const vmRss = parseProcStatusVmRssBytes(statusText);
    if (vmRss !== null) {
      return vmRss;
    }
  } catch {
    // Fall through to /proc/<pid>/statm or return null if process already exited.
  }
  try {
    const statmText = await fs.readFile(`/proc/${pid}/statm`, "utf8");
    return parseProcStatmRssBytes(statmText);
  } catch {
    return null;
  }
}
