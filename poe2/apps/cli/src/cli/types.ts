// SPDX-License-Identifier: GPL-3.0-only
import type { KnownFolderExecRunner } from "@pob4agents/build-import";
import type { HttpTransport } from "@pob4agents/platform";
import type { HttpFetcher } from "@pob4agents/updater";

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly readStdin?: (() => string) | undefined;
}

export interface ClipboardExecResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly errorCode?: string | undefined;
}

export type ClipboardExecRunner = (command: string, args: readonly string[]) => ClipboardExecResult;

export interface BrowserOpenRequest {
  readonly target: string;
  readonly kind: "file" | "url";
  readonly platform: NodeJS.Platform;
  readonly command: string;
  readonly args: readonly string[];
}

export interface BrowserOpenResult {
  readonly opened: boolean;
  readonly command: string;
  readonly args: readonly string[];
  readonly error?: string | undefined;
}

export type BrowserOpener = (request: BrowserOpenRequest) => BrowserOpenResult;

export interface CliRunOptions {
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly cwd?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly version?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly metaDir?: string | undefined;
  readonly bricksPath?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly clipboardRunner?: ClipboardExecRunner | undefined;
  /** Optional Windows SHGetKnownFolderPath PowerShell seam for cross-platform `export --format build --write-game-dir` tests. */
  readonly knownFolderRunner?: KnownFolderExecRunner | undefined;
  /** Optional argv-only browser opener override for deterministic `tree view --open` tests. */
  readonly browserOpener?: BrowserOpener | undefined;
  readonly skillsSourceDir?: string | undefined;
  /** So `update --check --cli` and bootstrap/update can be exercised without network access. */
  readonly fetcher?: HttpFetcher | undefined;
  /** Waits of explicit update commands on a GitCode HTTP 403; injected by tests so none takes real time. */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  /** Optional Ed25519 public-key override for deterministic bootstrap/update tests. */
  readonly publicKeys?: readonly string[] | undefined;
  /** Optional HTTP transport override for deterministic loopback tests (e.g. `export --share poe2db`). */
  readonly httpTransport?: HttpTransport | undefined;
}

export interface GlobalCliFlags {
  readonly json: boolean;
  readonly compact: boolean;
  readonly fields: string | undefined;
  readonly section: string | undefined;
  readonly outPath: string | undefined;
  /** Hard cap on the bytes a command may write; unset means no cap. */
  readonly maxOutputBytes?: number | undefined;
  readonly redTextAck: string | undefined;
  readonly autonomous: boolean;
  readonly offline: boolean;
  readonly quiet: boolean;
  readonly help: boolean;
  readonly version: boolean;
}

export interface CliCommandContext {
  readonly command: string;
  readonly rawArgv: readonly string[];
  readonly subArgs: readonly string[];
  readonly flags: GlobalCliFlags;
  readonly version: string;
  readonly io: CliIo;
  readonly options: CliRunOptions;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly cwd: string;
  readonly runtimeDir: string;
  readonly registry: CliCommandRegistry;
}

export interface CliSubcommandSummary {
  readonly name: string;
  readonly usage: string;
  readonly summary: string;
  readonly examples?: readonly string[] | undefined;
}

export interface CliCommandDef {
  readonly name: string;
  readonly summary: string;
  readonly usage: string;
  readonly helpNotice?: string | undefined;
  readonly examples?: readonly string[] | undefined;
  readonly subcommands?: readonly CliSubcommandSummary[] | undefined;
  readonly hidden?: boolean | undefined;
  readonly handler: (ctx: CliCommandContext) => Promise<number> | number;
}

export interface CliCommandRegistry {
  register(def: CliCommandDef): void;
  get(name: string): CliCommandDef | undefined;
  list(includeHidden?: boolean): readonly CliCommandDef[];
  formatBriefHelp(version: string): string;
  formatFullHelp(version: string): string;
  formatCommandHelp(topic: readonly string[], version: string): string | null;
}
