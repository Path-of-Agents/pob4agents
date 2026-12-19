// SPDX-License-Identifier: GPL-3.0-only
import {
  createGitCodeWaiter,
  type GitCodeWaitEvent,
  type GitCodeWaiter,
  gitCodeNotReadyFile,
} from "@pob4agents/updater";
import type { CliCommandContext } from "./types.js";

function minSec(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function formatGitCodeWait(event: GitCodeWaitEvent): string {
  return `GitCode is still preparing ${event.file} (HTTP 403); retrying in ${Math.round(event.retryInMs / 1000)} s (${minSec(event.waitedMs)} of up to ${minSec(event.budgetMs)}). Ctrl-C stops; --source github avoids it.`;
}

export function formatGitCodeGiveUp(event: GitCodeWaitEvent): string {
  return `GitCode still refuses ${event.file} (HTTP 403) after ${minSec(event.waitedMs)}; try again later or use --source github.`;
}

/**
 * The patience of an explicit, interactive command (`update`, `update --check`, `bootstrap`)
 * with GitCode's HTTP 403 for a changed file. Its lines go to stderr, so `--json` stays parseable.
 */
export function createCliGitCodeWaiter(ctx: CliCommandContext): GitCodeWaiter {
  return createGitCodeWaiter({
    onWait: (event) => ctx.io.stderr(`${formatGitCodeWait(event)}\n`),
    onGiveUp: (event) => ctx.io.stderr(`${formatGitCodeGiveUp(event)}\n`),
    sleep: ctx.options.sleep,
  });
}

/**
 * Run `call` again after each wait `waiter` grants while its snapshot or error names a GitCode
 * file that answered HTTP 403. For the daemon's `update` action, which never waits itself: the
 * daemon is shared, and its stderr is a log nobody watches.
 */
export async function retryWhileGitCodeNotReady(
  call: () => Promise<Record<string, unknown>>,
  waiter: GitCodeWaiter,
): Promise<Record<string, unknown>> {
  while (true) {
    let snap: Record<string, unknown>;
    try {
      snap = await call();
    } catch (err) {
      const file = gitCodeNotReadyFile(err);
      if (file === null || !(await waiter.wait(file))) {
        throw err;
      }
      continue;
    }
    const file = gitCodeNotReadyFile(snap);
    if (file === null || !(await waiter.wait(file))) {
      return snap;
    }
  }
}
