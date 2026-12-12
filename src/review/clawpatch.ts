import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export type ClawpatchErrorCode =
  | 'FINDING_REQUIRED'
  | 'FINDING_NOT_APPROVED'
  | 'APPROVAL_SIGNATURE_INVALID'
  | 'DIRTY_WORKTREE_DENIED'
  | 'PATCH_OUT_OF_SCOPE'
  | 'VERIFICATION_REQUIRED';

export class ClawpatchError extends Error {
  public readonly code: ClawpatchErrorCode;

  constructor(code: ClawpatchErrorCode, message: string) {
    super(message);
    this.name = 'ClawpatchError';
    this.code = code;
  }
}

export interface ReviewFinding {
  readonly findingId: string;
  readonly severity: 'P0' | 'P1' | 'P2';
  readonly ruleId: string;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly approvedBy?: string;
  readonly approvalSignature?: string;
}

export interface PatchHunk {
  readonly file: string;
  readonly diff: string;
}

export interface TestReceipt {
  readonly command: string;
  readonly exitCode: number;
  readonly passed: number;
  readonly failed: number;
  readonly signature: string;
}

export interface FindingFixProposal {
  readonly findingId?: string;
  readonly worktreeClean: boolean;
  readonly isolatedWorktreePath: string;
  readonly hunks: readonly PatchHunk[];
  readonly beforeTest: TestReceipt;
  readonly afterTest: TestReceipt;
}

export interface AppliedFindingPatch {
  readonly findingId: string;
  readonly approvedBy: string;
  readonly filesTouched: readonly string[];
  readonly patchDigest: string;
  readonly beforeTest: TestReceipt;
  readonly afterTest: TestReceipt;
}

function constantTimeHexEq(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function signFindingApproval(findingId: string, approver: string, signingKey: string): string {
  return createHmac('sha256', signingKey)
    .update(`clawpatch:approval:v1:${findingId}:${approver}`, 'utf8')
    .digest('hex');
}

export function signTestReceipt(
  receipt: Omit<TestReceipt, 'signature'>,
  signingKey: string,
): TestReceipt {
  const sig = createHmac('sha256', signingKey)
    .update(
      JSON.stringify({
        command: receipt.command,
        exitCode: receipt.exitCode,
        passed: receipt.passed,
        failed: receipt.failed,
      }),
      'utf8',
    )
    .digest('hex');
  return { ...receipt, signature: sig };
}

/**
 * First-party `openclaw/clawpatch` (MIT) finding-centric review engine (SPEC §6.4):
 * - Verifies HMAC-signed finding approval (authorized approver) and HMAC-signed test receipts.
 * - Rejects dirty worktrees, drive-by edits outside finding scope, or unverified test runs.
 */
export class ClawpatchReviewer {
  private readonly findings = new Map<string, ReviewFinding>();
  private readonly signingKey: string;
  private readonly authorizedApprovers: ReadonlySet<string>;

  constructor(options: { signingKey: string; authorizedApprovers: readonly string[] }) {
    if (!options?.signingKey || options.signingKey.length < 16) {
      throw new ClawpatchError('APPROVAL_SIGNATURE_INVALID', 'signingKey (>= 16 chars) is required');
    }
    this.signingKey = options.signingKey;
    this.authorizedApprovers = new Set(options.authorizedApprovers);
  }

  registerFinding(finding: ReviewFinding): void {
    this.findings.set(finding.findingId, finding);
  }

  approveFinding(findingId: string, approver: string, approvalSignature: string): ReviewFinding {
    const existing = this.findings.get(findingId);
    if (!existing) {
      throw new ClawpatchError('FINDING_REQUIRED', `Finding "${findingId}" does not exist`);
    }
    if (!this.authorizedApprovers.has(approver)) {
      throw new ClawpatchError('FINDING_NOT_APPROVED', `Approver "${approver}" is not authorized`);
    }
    const expected = signFindingApproval(findingId, approver, this.signingKey);
    if (!constantTimeHexEq(approvalSignature, expected)) {
      throw new ClawpatchError('APPROVAL_SIGNATURE_INVALID', `Invalid approval signature for "${findingId}"`);
    }
    const updated: ReviewFinding = { ...existing, approvedBy: approver, approvalSignature };
    this.findings.set(findingId, updated);
    return updated;
  }

  validateAndStageFix(proposal: FindingFixProposal): AppliedFindingPatch {
    if (!proposal.findingId || proposal.findingId.trim() === '') {
      throw new ClawpatchError('FINDING_REQUIRED', 'Cannot apply fix without an explicit findingId');
    }
    const finding = this.findings.get(proposal.findingId);
    if (!finding) {
      throw new ClawpatchError('FINDING_REQUIRED', `Unknown finding "${proposal.findingId}"`);
    }
    if (!finding.approvedBy || !finding.approvalSignature) {
      throw new ClawpatchError('FINDING_NOT_APPROVED', `Finding "${finding.findingId}" is not approved for patching`);
    }
    if (!proposal.worktreeClean || !proposal.isolatedWorktreePath.trim()) {
      throw new ClawpatchError('DIRTY_WORKTREE_DENIED', 'Patch application requires a clean, isolated worktree');
    }
    if (proposal.hunks.length === 0) {
      throw new ClawpatchError('PATCH_OUT_OF_SCOPE', 'Patch must include at least one hunk for the finding file');
    }

    const expectedFile = finding.file.replace(/\\/g, '/');
    const touched: string[] = [];
    for (const hunk of proposal.hunks) {
      const normalized = hunk.file.replace(/\\/g, '/');
      if (normalized !== expectedFile) {
        throw new ClawpatchError(
          'PATCH_OUT_OF_SCOPE',
          `Drive-by edit rejected: hunk targets "${normalized}" outside finding "${finding.findingId}" file "${expectedFile}"`,
        );
      }
      touched.push(normalized);
    }

    const expectedAfterSig = signTestReceipt(
      {
        command: proposal.afterTest.command,
        exitCode: proposal.afterTest.exitCode,
        passed: proposal.afterTest.passed,
        failed: proposal.afterTest.failed,
      },
      this.signingKey,
    ).signature;
    if (!constantTimeHexEq(proposal.afterTest.signature ?? '', expectedAfterSig)) {
      throw new ClawpatchError('VERIFICATION_REQUIRED', 'After-fix test receipt signature is invalid');
    }
    if (proposal.afterTest.exitCode !== 0 || proposal.afterTest.failed > 0) {
      throw new ClawpatchError(
        'VERIFICATION_REQUIRED',
        `After-fix test receipt failed (exit=${proposal.afterTest.exitCode}, failed=${proposal.afterTest.failed})`,
      );
    }

    const patchDigest = createHash('sha256')
      .update(JSON.stringify({ findingId: finding.findingId, hunks: proposal.hunks }))
      .digest('hex');

    return {
      findingId: finding.findingId,
      approvedBy: finding.approvedBy,
      filesTouched: [...new Set(touched)],
      patchDigest,
      beforeTest: proposal.beforeTest,
      afterTest: proposal.afterTest,
    };
  }

  /** Backward-compatible alias for validateAndStageFix. */
  applyFix(proposal: FindingFixProposal): AppliedFindingPatch {
    return this.validateAndStageFix(proposal);
  }
}
