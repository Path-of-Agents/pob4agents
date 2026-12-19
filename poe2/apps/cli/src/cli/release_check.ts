// SPDX-License-Identifier: GPL-3.0-only
import { CLI_NAME, compareSemver } from "@pob4agents/core";
import {
  type GitCodeWaiter,
  type HttpFetcher,
  latestReleaseTag,
  releasesPageUrl,
} from "@pob4agents/updater";

/** What `pob2 update --check --cli` reports: the CLI's own release, never the engine's. */
export interface CliReleaseCheck {
  readonly current: string;
  readonly latest: string | null;
  readonly upToDate: boolean | null;
  readonly releasesUrl: string;
}

export interface CliReleaseCheckOptions {
  readonly current: string;
  readonly offline: boolean;
  /** Injected by tests (and embedders) so a check never has to touch the network. */
  readonly fetcher?: HttpFetcher | undefined;
  readonly proxy?: string | null | undefined;
  readonly mirror?: string | null | undefined;
  readonly source?: string | null | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  /** Waits out GitCode's HTTP 403 for a changed bucket/pob2.json; explicit commands only. */
  readonly gitcodeWait?: GitCodeWaiter | undefined;
}

const RELEASE_TAG_PREFIX_RE = /^poe2-v/i;

/**
 * Compare `CLI_VERSION` against the release channel manifest (`bucket/pob2.json`).
 * Offline, or a manifest that cannot be resolved, leaves `latest`/`upToDate` null:
 * a check that could not read the channel is not evidence of being up to date.
 */
export async function checkCliRelease(options: CliReleaseCheckOptions): Promise<CliReleaseCheck> {
  const releasesUrl = releasesPageUrl({ source: options.source, env: options.env });
  const unresolved: CliReleaseCheck = {
    current: options.current,
    latest: null,
    upToDate: null,
    releasesUrl,
  };
  if (options.offline) {
    return unresolved;
  }
  const tag = await latestReleaseTag({
    fetcher: options.fetcher,
    proxy: options.proxy,
    mirror: options.mirror,
    source: options.source,
    env: options.env,
    gitcodeWait: options.gitcodeWait,
  });
  if (tag === null) {
    return unresolved;
  }
  const latest = tag.replace(RELEASE_TAG_PREFIX_RE, "");
  return {
    current: options.current,
    latest,
    upToDate: compareSemver(latest, options.current) <= 0,
    releasesUrl,
  };
}

export function formatCliReleaseCheck(check: CliReleaseCheck, offline: boolean): string {
  if (check.upToDate === null || check.latest === null) {
    return offline
      ? `${CLI_NAME} ${check.current}: release check skipped (offline).`
      : `${CLI_NAME} ${check.current}: latest release unresolved (release check failed).`;
  }
  if (check.upToDate) {
    return `${CLI_NAME} ${check.current} is up to date (latest ${check.latest}).`;
  }
  return `${CLI_NAME} ${check.current}: newer release ${check.latest} available — ${check.releasesUrl}/tag/poe2-v${check.latest}`;
}
