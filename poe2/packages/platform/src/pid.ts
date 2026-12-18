// SPDX-License-Identifier: GPL-3.0-only
import { isRecord } from "@pob4agents/core";

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0xffffffff) {
    return false;
  }
  if (pid === process.pid) {
    return true;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (isRecord(err) && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}
