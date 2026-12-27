// SPDX-License-Identifier: GPL-3.0-only
import type { CliCommandContext, CliCommandRegistry } from "../types.js";
import { ATLAS_COMMAND_SPECS } from "./command_specs_atlas.js";
import {
  CORE_AND_BUILD_COMMAND_SPECS,
  type CommandGroupId,
  type LazyCommandSpec,
} from "./command_specs_core.js";
import { DOMAIN_COMMAND_SPECS } from "./command_specs_domain.js";

export type { CommandGroupId, LazyCommandSpec };

export const ALL_COMMAND_SPECS: readonly LazyCommandSpec[] = [
  ...CORE_AND_BUILD_COMMAND_SPECS,
  ...DOMAIN_COMMAND_SPECS,
  ...ATLAS_COMMAND_SPECS,
];

const COMMAND_SPECS_BY_NAME: ReadonlyMap<string, LazyCommandSpec> = new Map(
  ALL_COMMAND_SPECS.map((spec) => [spec.name, spec]),
);

/**
 * Register a CLI command using its single-source-of-truth pure metadata spec from
 * `command_specs_{core,domain}.ts` so lazy help and eager registrars never drift.
 */
export function registerCommandFromSpec(
  registry: CliCommandRegistry,
  name: string,
  handler: (ctx: CliCommandContext) => Promise<number> | number,
): void {
  const spec = COMMAND_SPECS_BY_NAME.get(name);
  if (spec === undefined) {
    throw new Error(`Missing static command spec for '${name}'.`);
  }
  registry.register({
    name: spec.name,
    summary: spec.summary,
    usage: spec.usage,
    ...(spec.helpNotice !== undefined ? { helpNotice: spec.helpNotice } : {}),
    ...(spec.examples !== undefined ? { examples: spec.examples } : {}),
    ...(spec.subcommands !== undefined ? { subcommands: spec.subcommands } : {}),
    ...(spec.hidden === true ? { hidden: true } : {}),
    handler,
  });
}
