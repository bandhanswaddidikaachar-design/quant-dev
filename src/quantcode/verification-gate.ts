import { createHash } from 'node:crypto';
import type {
  FailureFingerprintRecord,
  QuantCodeErrorCode,
  VerificationReceipt,
} from './types.js';

export class QuantCodeError extends Error {
  public readonly code: QuantCodeErrorCode;
  public readonly statusCode: number;
  public readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: QuantCodeErrorCode,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'QuantCodeError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details ? Object.freeze({ ...details }) : undefined;
  }
}

export function normalizeErrorText(errorOutput: string): string {
  return errorOutput
    .replace(/\r\n/g, '\n')
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<ts>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function computeFailureFingerprint(
  command: string,
  normalizedError: string,
  diffHash: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify({ command: command.trim(), normalizedError, diffHash }), 'utf8')
    .digest('hex');
}

/**
 * Tracks failure fingerprints per (command, normalizedError, diffHash).
 * Blocks exact retries of an identical failing command when code (diffHash) has not
 * changed and no new hypothesis was articulated.
 */
export class FailureDiagnoser {
  private readonly recordsByFingerprint = new Map<string, FailureFingerprintRecord>();
  private readonly failedAttempts = new Map<string, FailureFingerprintRecord>();

  private attemptKey(command: string, diffHash: string): string {
    return `${command.trim()}::${diffHash}`;
  }

  public recordFailure(
    command: string,
    errorOutput: string,
    diffHash: string,
    nowIso: string = new Date().toISOString(),
  ): FailureFingerprintRecord {
    const trimmedCmd = command.trim();
    if (!trimmedCmd) {
      throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', 'Verification command must be non-empty', 400);
    }
    const normalizedError = normalizeErrorText(errorOutput);
    const fingerprint = computeFailureFingerprint(trimmedCmd, normalizedError, diffHash);
    const existing = this.recordsByFingerprint.get(fingerprint);
    const record: FailureFingerprintRecord = Object.freeze({
      fingerprint,
      command: trimmedCmd,
      normalizedError,
      diffHash,
      count: (existing?.count ?? 0) + 1,
      lastSeenAt: nowIso,
    });
    this.recordsByFingerprint.set(fingerprint, record);
    this.failedAttempts.set(this.attemptKey(trimmedCmd, diffHash), record);
    return record;
  }

  public assertNotExactRetry(
    command: string,
    diffHash: string,
    hypothesisChanged?: boolean,
  ): void {
    const trimmedCmd = command.trim();
    const prior = this.failedAttempts.get(this.attemptKey(trimmedCmd, diffHash));
    if (prior && hypothesisChanged !== true) {
      throw new QuantCodeError(
        'EXACT_RETRY_FORBIDDEN',
        `Exact retry of failing command "${trimmedCmd}" against unchanged diffHash "${diffHash}" is forbidden without a mutation or changed hypothesis`,
        409,
        {
          command: trimmedCmd,
          diffHash,
          fingerprint: prior.fingerprint,
          priorCount: prior.count,
        },
      );
    }
  }

  public listRecords(): readonly FailureFingerprintRecord[] {
    return Object.freeze([...this.recordsByFingerprint.values()]);
  }
}

/**
 * Enforces receipt-before-completion invariant:
 * every required verification command must have a passing (exitCode === 0) receipt
 * stamped with the latest `currentDiffHash` (any mutation invalidates prior receipts).
 */
export class VerificationGate {
  private currentDiffHash = 'initial-clean';
  private readonly receipts: VerificationReceipt[] = [];

  public getCurrentDiffHash(): string {
    return this.currentDiffHash;
  }

  public advanceDiffHash(newDiffHash: string): void {
    const trimmed = newDiffHash.trim();
    if (!trimmed) {
      throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', 'diffHash must be a non-empty string', 400);
    }
    this.currentDiffHash = trimmed;
  }

  public recordReceipt(
    command: string,
    exitCode: number,
    stdoutSummary: string,
    recordedAt: string = new Date().toISOString(),
  ): VerificationReceipt {
    const trimmedCmd = command.trim();
    if (!trimmedCmd || !Number.isInteger(exitCode)) {
      throw new QuantCodeError(
        'INVALID_QUANTCODE_REQUEST',
        'Verification receipt requires a non-empty command and integer exitCode',
        400,
      );
    }
    const receipt: VerificationReceipt = Object.freeze({
      command: trimmedCmd,
      exitCode,
      diffHash: this.currentDiffHash,
      stdoutSummary: stdoutSummary.trim(),
      recordedAt,
      verified: exitCode === 0,
    });
    this.receipts.push(receipt);
    return receipt;
  }

  public getReceipts(): readonly VerificationReceipt[] {
    return Object.freeze([...this.receipts]);
  }

  public assertAllVerified(requiredCommands: readonly string[]): readonly VerificationReceipt[] {
    if (!Array.isArray(requiredCommands) || requiredCommands.length === 0) {
      throw new QuantCodeError(
        'UNVERIFIED_COMPLETION_BLOCKED',
        'At least one verification command is required before completion',
        422,
      );
    }

    const latestByCommand = new Map<string, VerificationReceipt>();
    for (const receipt of this.receipts) {
      latestByCommand.set(receipt.command, receipt);
    }

    const missing: string[] = [];
    const failed: string[] = [];
    const stale: string[] = [];
    const verifiedReceipts: VerificationReceipt[] = [];

    for (const rawCmd of requiredCommands) {
      const cmd = rawCmd.trim();
      const receipt = latestByCommand.get(cmd);
      if (!receipt) {
        missing.push(cmd);
      } else if (receipt.exitCode !== 0 || !receipt.verified) {
        failed.push(`${cmd} (exit=${receipt.exitCode})`);
      } else if (receipt.diffHash !== this.currentDiffHash) {
        stale.push(`${cmd} (receipt=${receipt.diffHash}, current=${this.currentDiffHash})`);
      } else {
        verifiedReceipts.push(receipt);
      }
    }

    if (missing.length > 0 || failed.length > 0 || stale.length > 0) {
      throw new QuantCodeError(
        'UNVERIFIED_COMPLETION_BLOCKED',
        `Completion blocked: missing=[${missing.join(', ')}] failed=[${failed.join(', ')}] stale=[${stale.join(', ')}]`,
        422,
        {
          currentDiffHash: this.currentDiffHash,
          missing,
          failed,
          stale,
        },
      );
    }

    return Object.freeze(verifiedReceipts);
  }
}
