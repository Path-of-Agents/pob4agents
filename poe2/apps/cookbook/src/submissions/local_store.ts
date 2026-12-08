// SPDX-License-Identifier: GPL-3.0-only
import { createHmac, randomBytes } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { ValidatedSubmission } from "../security/submission_schema.js";

export type SubmissionRecordStatus = "queued_local" | "bridged_github" | "local_only";

export interface StoredSubmissionRecord {
  readonly recordType: "submission";
  readonly submissionId: string;
  readonly receivedAt: string;
  readonly status: SubmissionRecordStatus;
  readonly clientIpHash: string;
  readonly mechanicName: string;
  readonly gamePatch: string;
  readonly suggestedSeverity: "gate" | "advisory";
  readonly misconception: string;
  readonly conclusion: string;
  readonly reproAndEvidence: string;
  readonly contributor?: string | undefined;
}

export interface StoredBridgeUpdateRecord {
  readonly recordType: "bridge_update";
  readonly submissionId: string;
  readonly updatedAt: string;
  readonly status: SubmissionRecordStatus;
  readonly issueNumber?: number | undefined;
  readonly issueUrl?: string | undefined;
  readonly bridgeError?: string | undefined;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function generateSubmissionId(nowMs: number, entropy?: Buffer): string {
  const date = new Date(nowMs);
  const y = date.getUTCFullYear();
  const m = pad2(date.getUTCMonth() + 1);
  const d = pad2(date.getUTCDate());
  const hex = (entropy ?? randomBytes(4)).subarray(0, 4).toString("hex");
  return `CB-${y}${m}${d}-${hex}`;
}

export function hashClientIp(clientIp: string, salt: Buffer): string {
  return createHmac("sha256", salt).update(clientIp, "utf8").digest("hex").slice(0, 16);
}

export class LocalSubmissionStore {
  readonly filePath: string;
  private readonly dataDir: string;
  private readonly ipHashSalt: Buffer;
  private dirEnsured = false;

  constructor(dataDir: string, ipHashSalt: Buffer) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, "submissions.jsonl");
    this.ipHashSalt = Buffer.from(ipHashSalt);
  }

  private async ensureDir(): Promise<void> {
    if (this.dirEnsured) {
      return;
    }
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    this.dirEnsured = true;
  }

  async appendSubmission(input: {
    readonly submissionId: string;
    readonly receivedAt: string;
    readonly status: SubmissionRecordStatus;
    readonly clientIp: string;
    readonly submission: ValidatedSubmission;
  }): Promise<StoredSubmissionRecord> {
    await this.ensureDir();
    const record: StoredSubmissionRecord = {
      recordType: "submission",
      submissionId: input.submissionId,
      receivedAt: input.receivedAt,
      status: input.status,
      clientIpHash: hashClientIp(input.clientIp, this.ipHashSalt),
      mechanicName: input.submission.mechanicName,
      gamePatch: input.submission.gamePatch,
      suggestedSeverity: input.submission.suggestedSeverity,
      misconception: input.submission.misconception,
      conclusion: input.submission.conclusion,
      reproAndEvidence: input.submission.reproAndEvidence,
      ...(input.submission.contributor !== undefined
        ? { contributor: input.submission.contributor }
        : {}),
    };
    const line = `${JSON.stringify(record)}\n`;
    await appendFile(this.filePath, line, { encoding: "utf8", mode: 0o600 });
    return record;
  }

  async appendBridgeUpdate(input: {
    readonly submissionId: string;
    readonly updatedAt: string;
    readonly status: SubmissionRecordStatus;
    readonly issueNumber?: number | undefined;
    readonly issueUrl?: string | undefined;
    readonly bridgeError?: string | undefined;
  }): Promise<StoredBridgeUpdateRecord> {
    await this.ensureDir();
    const record: StoredBridgeUpdateRecord = {
      recordType: "bridge_update",
      submissionId: input.submissionId,
      updatedAt: input.updatedAt,
      status: input.status,
      ...(input.issueNumber !== undefined ? { issueNumber: input.issueNumber } : {}),
      ...(input.issueUrl !== undefined ? { issueUrl: input.issueUrl } : {}),
      ...(input.bridgeError !== undefined ? { bridgeError: input.bridgeError } : {}),
    };
    const line = `${JSON.stringify(record)}\n`;
    await appendFile(this.filePath, line, { encoding: "utf8", mode: 0o600 });
    return record;
  }
}
