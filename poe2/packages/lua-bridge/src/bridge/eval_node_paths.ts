// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import {
  type EvalNodePathsRequest,
  EvalNodePathsRequestSchema,
  type EvalNodePathsResponse,
  EvalNodePathsResponseSchema,
} from "@pob4agents/schema";
import type { EngineMethod, EngineMethodParams } from "./methods.js";

export interface EvalNodePathsCaller {
  call<M extends EngineMethod>(
    method: M,
    params: EngineMethodParams[M],
    timeoutMs?: number | undefined,
  ): Promise<Record<string, unknown>>;
}

export async function callEvalNodePaths(
  caller: EvalNodePathsCaller,
  request: EvalNodePathsRequest,
  timeoutMs = 60_000,
): Promise<EvalNodePathsResponse> {
  const checkedReq = EvalNodePathsRequestSchema.safeParse(request);
  if (!checkedReq.success) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid eval_node_paths request: ${checkedReq.error.issues[0]?.message ?? "schema validation failed"}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const raw = await caller.call("eval_node_paths", checkedReq.data, timeoutMs);
  const checkedRes = EvalNodePathsResponseSchema.safeParse(raw);
  if (!checkedRes.success) {
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      `Invalid eval_node_paths response from engine: ${checkedRes.error.issues[0]?.message ?? "schema validation failed"}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  return checkedRes.data;
}
