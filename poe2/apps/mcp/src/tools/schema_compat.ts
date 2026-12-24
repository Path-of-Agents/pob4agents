// SPDX-License-Identifier: GPL-3.0-only
import type {
  CallToolResult,
  McpServer,
  StandardSchemaV1,
  StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { isRecord, ownValue } from "@pob4agents/core";
import type { z } from "zod";
import { formatToolError, McpGuardError } from "../security.js";

const STRIPPED_SCHEMA_KEYS: ReadonlySet<string> = new Set([
  "$schema",
  "additionalProperties",
  "propertyNames",
]);

function sanitizeSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeSchemaNode(item));
  }
  if (!isRecord(node)) {
    return node;
  }

  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(node)) {
    if (STRIPPED_SCHEMA_KEYS.has(key)) {
      continue;
    }
    if (key === "properties" && isRecord(value)) {
      const propEntries: Array<[string, unknown]> = [];
      for (const [propName, propSchema] of Object.entries(value)) {
        propEntries.push([propName, sanitizeSchemaNode(propSchema)]);
      }
      entries.push(["properties", Object.fromEntries(propEntries)]);
      continue;
    }
    entries.push([key, sanitizeSchemaNode(value)]);
  }
  return Object.fromEntries(entries);
}

/**
 * Strip JSON Schema keywords that Gemini's FunctionDeclaration / Protobuf schema
 * validator rejects (`$schema`, `additionalProperties`, `propertyNames`) while ensuring
 * the root always declares `type: "object"` and a `properties` map.
 */
function sanitizeJsonSchemaForGemini(
  raw: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const cleaned = sanitizeSchemaNode(raw);
  const root: Record<string, unknown> = isRecord(cleaned) ? cleaned : {};
  if (root.type === undefined) {
    root.type = "object";
  }
  if (!isRecord(root.properties)) {
    root.properties = {};
  }
  return root;
}

/**
 * Wrap a Zod v4 schema as a `StandardSchemaWithJSON` whose advertised JSON Schema
 * (emitted by `tools/list`) is sanitized for Gemini compatibility, while runtime
 * `validate()` runs against `runtimeSchema` (preserving `.strict()` unknown-key
 * rejection and any backwards-compatible scalar coercion without polluting JSON Schema).
 */
export function wrapDualGeminiInputSchema<TRuntime extends z.ZodType>(
  jsonSchemaSource: z.ZodType,
  runtimeSchema: TRuntime,
): StandardSchemaWithJSON<z.input<TRuntime>, z.output<TRuntime>> {
  const jsonStd = jsonSchemaSource["~standard"];
  const valStd = runtimeSchema["~standard"];

  const convert = (io: "input" | "output") => {
    return (options: {
      readonly target: string;
      readonly libraryOptions?: Record<string, unknown> | undefined;
    }): Record<string, unknown> => {
      const raw = jsonStd.jsonSchema[io](options);
      return sanitizeJsonSchemaForGemini(raw);
    };
  };

  return {
    "~standard": {
      version: 1,
      vendor: valStd.vendor,
      validate: (value) => valStd.validate(value),
      jsonSchema: {
        input: convert("input"),
        output: convert("output"),
      },
    },
  };
}

export function wrapGeminiCompatibleInputSchema<TSchema extends z.ZodType>(
  schema: TSchema,
): StandardSchemaWithJSON<z.input<TSchema>, z.output<TSchema>> {
  return wrapDualGeminiInputSchema(schema, schema);
}

function formatSchemaValidationIssues(issues: readonly StandardSchemaV1.Issue[]): string {
  const parts: string[] = [];
  for (const issue of issues.slice(0, 4)) {
    const pathLabel =
      issue.path !== undefined && issue.path.length > 0
        ? issue.path
            .map((seg) => (typeof seg === "object" && seg !== null && "key" in seg ? seg.key : seg))
            .map((k) => String(k))
            .join(".")
        : "";
    const prefix = pathLabel.length > 0 ? `${pathLabel}: ` : "";
    parts.push(`${prefix}${issue.message}`);
  }
  const joined = parts.join("; ").trim();
  return joined.length > 0 ? `Invalid tool arguments: ${joined}` : "Invalid tool arguments.";
}

export interface DualTrackToolConfig<TArgs> {
  readonly title: string;
  readonly description: string;
  readonly inputSchema: StandardSchemaWithJSON<unknown, TArgs>;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
  };
  readonly maxResponseBytes: number;
}

/**
 * Register an MCP tool whose advertised JSON Schema (`tools/list`) stays Gemini-compatible
 * while runtime argument validation runs inside our handler boundary so ALL validation failures
 * (`lang`, `views`, `.strict()` unknown keys, enums, bounds) consistently return dual-track
 * `content` + `structuredContent` (`{ ok: false, error: { code: "POE2-INVALID-ARGS", message } }`,
 * `isError: true`) across both 2026-07-28 and 2025-11-25 protocol eras.
 */
export function registerDualTrackTool<TArgs>(
  server: McpServer,
  name: string,
  spec: DualTrackToolConfig<TArgs>,
  handler: (args: TArgs) => Promise<CallToolResult> | CallToolResult,
): void {
  const std = spec.inputSchema["~standard"];
  const passthroughSchema: StandardSchemaWithJSON<unknown, unknown> = {
    "~standard": {
      version: 1,
      vendor: std.vendor,
      validate: (value) => ({ value }),
      jsonSchema: {
        input: (options) => std.jsonSchema.input(options),
        output: (options) => std.jsonSchema.output(options),
      },
    },
  };

  server.registerTool(
    name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: passthroughSchema,
      annotations: spec.annotations,
    },
    async (rawArgs: unknown): Promise<CallToolResult> => {
      try {
        const candidate = rawArgs === undefined ? {} : rawArgs;
        const checked = await std.validate(candidate);
        if (checked.issues !== undefined) {
          throw new McpGuardError(
            "POE2-INVALID-ARGS",
            formatSchemaValidationIssues(checked.issues),
          );
        }
        return await handler(checked.value);
      } catch (err) {
        return formatToolError(err, spec.maxResponseBytes);
      }
    },
  );
}

/**
 * Enforce that a flattened multi-mode tool invocation only provides parameters belonging
 * to its selected discriminator branch (`action` or `mode`), using prototype-safe lookup.
 */
export function assertAllowedBranchKeys(
  args: Readonly<Record<string, unknown>>,
  branchField: string,
  branchValue: string,
  allowedByBranch: Readonly<Record<string, ReadonlySet<string>>>,
  toolLabel: string,
): void {
  const allowed = ownValue(allowedByBranch, branchValue);
  if (allowed === undefined) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      `Unsupported ${branchField}='${branchValue}' for ${toolLabel}.`,
    );
  }
  for (const [key, val] of Object.entries(args)) {
    if (val !== undefined && !allowed.has(key)) {
      throw new McpGuardError(
        "POE2-INVALID-ARGS",
        `Parameter '${key}' is not allowed for ${toolLabel} ${branchField}='${branchValue}'.`,
      );
    }
  }
}

export function requireNonEmptyParam(
  val: string | undefined,
  field: string,
  contextLabel: string,
): string {
  if (val === undefined || val.trim().length === 0) {
    throw new McpGuardError(
      "POE2-INVALID-ARGS",
      `Parameter '${field}' is required for ${contextLabel}.`,
    );
  }
  return val;
}
