import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runPullRequestReview, type DiffFileInput, type PullRequestReviewResult } from '../review/open-code-review.js';

export type WorkItemErrorCode =
  | 'ATTENTION_BUDGET_DENIED'
  | 'DEFAULT_BRANCH_WRITE_FORBIDDEN'
  | 'FORCE_PUSH_FORBIDDEN'
  | 'HOOK_BYPASS_FORBIDDEN'
  | 'SECRET_IN_DIFF_BLOCKED'
  | 'RECEIPT_SIGNATURE_INVALID'
  | 'AUTO_MERGE_FORBIDDEN'
  | 'WORKITEM_NOT_FOUND';

export class WorkItemError extends Error {
  public readonly code: WorkItemErrorCode;

  constructor(code: WorkItemErrorCode, message: string) {
    super(message);
    this.name = 'WorkItemError';
    this.code = code;
  }
}

export interface IncomingGitEvent {
  readonly eventId: string;
  readonly kind: 'issue' | 'pull_request' | 'comment';
  readonly repo: string;
  readonly number: number;
  readonly actor: string;
  readonly body: string;
  readonly explicitlyRequested: boolean;
  readonly permittedByPolicy: boolean;
}

export interface SignedWorkItemReceipt {
  readonly testCommand: string;
  readonly testExitCode: number;
  readonly signature: string;
}

export interface WorkItemExecutionPlan {
  readonly branchName: string;
  readonly baseBranch?: string;
  readonly forcePush?: boolean;
  readonly noVerify?: boolean;
  readonly summarySteps: readonly string[];
  readonly diffFiles: readonly DiffFileInput[];
  readonly verificationReceipt: SignedWorkItemReceipt;
}

export type WorkItemState =
  | 'PLANNED'
  | 'EXECUTED'
  | 'VERIFIED'
  | 'AWAITING_HUMAN_APPROVAL'
  | 'BLOCKED';

export interface WorkItemAuditEntry {
  readonly stage: string;
  readonly detail: string;
  readonly timestamp: string;
}

export interface WorkItemRecord {
  readonly workItemId: string;
  readonly sessionId: string;
  readonly isolatedDirectory: string;
  readonly event: IncomingGitEvent;
  readonly branchName: string;
  readonly state: WorkItemState;
  readonly prDraft: {
    readonly title: string;
    readonly headBranch: string;
    readonly baseBranch: string;
    readonly threadReply: string;
    readonly review: PullRequestReviewResult;
    readonly merged: false;
  } | null;
  readonly auditTrail: readonly WorkItemAuditEntry[];
}

const PROTECTED_BRANCHES = new Set(['main', 'master', 'production', 'release']);

export function canonicalizeBranchRef(branchName: string): string {
  return branchName
    .trim()
    .replace(/^refs\/heads\//i, '')
    .replace(/^refs\/remotes\/[^/]+\//i, '')
    .replace(/^origin\//i, '')
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
}

export function signWorkItemReceipt(
  receipt: Omit<SignedWorkItemReceipt, 'signature'>,
  signingKey: string,
): SignedWorkItemReceipt {
  const sig = createHmac('sha256', signingKey)
    .update(JSON.stringify({ testCommand: receipt.testCommand, testExitCode: receipt.testExitCode }), 'utf8')
    .digest('hex');
  return { ...receipt, signature: sig };
}

function escapeMarkdownInline(text: string): string {
  return text.replace(/[`\\*_{}[\]()#+\-.!|<>]/g, '\\$&').replace(/[\r\n]+/g, ' ');
}

/**
 * First-party `deepseek-ai/dsh-superagent-prototype` (MIT) work-item worker (SPEC §6.7, PLAN §4.3 F2):
 * - Canonicalizes full git refs (`refs/heads/main`, `origin/main`) before checking protected branches.
 * - Verifies HMAC-signed verification receipts (rejects caller-asserted fake test passes).
 * - Creates the isolated session directory on disk and escapes markdown in thread replies.
 * - Strictly forbids autonomous merges (`AUTO_MERGE_FORBIDDEN`).
 */
export class AutonomousWorkItemWorker {
  private readonly workspaceRoot: string;
  private readonly receiptSigningKey: string;
  private readonly items = new Map<string, WorkItemRecord>();

  constructor(options: { workspaceRoot: string; receiptSigningKey: string }) {
    if (!options?.receiptSigningKey || options.receiptSigningKey.length < 16) {
      throw new WorkItemError('RECEIPT_SIGNATURE_INVALID', 'receiptSigningKey (>= 16 chars) is required');
    }
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.receiptSigningKey = options.receiptSigningKey;
  }

  async processEvent(
    event: IncomingGitEvent,
    plan: WorkItemExecutionPlan,
  ): Promise<WorkItemRecord> {
    if (!event.explicitlyRequested && !event.permittedByPolicy) {
      throw new WorkItemError(
        'ATTENTION_BUDGET_DENIED',
        `Event ${event.eventId} rejected by attention budget (neither explicitly requested nor policy-permitted)`,
      );
    }

    const baseBranch = plan.baseBranch ?? 'main';
    const canonicalBranch = canonicalizeBranchRef(plan.branchName);
    if (!canonicalBranch || PROTECTED_BRANCHES.has(canonicalBranch) || canonicalBranch.includes('..')) {
      throw new WorkItemError(
        'DEFAULT_BRANCH_WRITE_FORBIDDEN',
        `Work item cannot write directly to protected or invalid branch "${plan.branchName}"`,
      );
    }
    if (plan.forcePush === true) {
      throw new WorkItemError('FORCE_PUSH_FORBIDDEN', 'git push --force is strictly forbidden');
    }
    if (plan.noVerify === true) {
      throw new WorkItemError('HOOK_BYPASS_FORBIDDEN', 'git --no-verify hook bypass is strictly forbidden');
    }

    const expectedSig = signWorkItemReceipt(
      {
        testCommand: plan.verificationReceipt.testCommand,
        testExitCode: plan.verificationReceipt.testExitCode,
      },
      this.receiptSigningKey,
    ).signature;
    const providedBuf = Buffer.from(plan.verificationReceipt.signature ?? '', 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new WorkItemError('RECEIPT_SIGNATURE_INVALID', 'Verification receipt signature is invalid');
    }

    const workItemId = `wi_${createHash('sha256').update(`${event.repo}#${event.number}:${event.eventId}`).digest('hex').slice(0, 12)}`;
    const sessionId = `sess_${randomUUID()}`;
    const isolatedDirectory = path.join(this.workspaceRoot, sessionId);
    fs.mkdirSync(isolatedDirectory, { recursive: true });

    const audit: WorkItemAuditEntry[] = [
      { stage: 'INGEST', detail: `Accepted ${event.kind} #${event.number} on ${event.repo}`, timestamp: new Date().toISOString() },
      { stage: 'ISOLATE', detail: `Created isolated session directory ${isolatedDirectory}`, timestamp: new Date().toISOString() },
      { stage: 'PLAN', detail: `${plan.summarySteps.length} steps targeting branch ${canonicalBranch}`, timestamp: new Date().toISOString() },
    ];

    const review = await runPullRequestReview(plan.diffFiles);
    if (review.comments.some((c) => c.ruleId === 'OCR_SECRET_LITERAL')) {
      throw new WorkItemError(
        'SECRET_IN_DIFF_BLOCKED',
        'Secret scanner detected a credential in work-item diff; PR draft creation blocked',
      );
    }

    audit.push({
      stage: 'VERIFY',
      detail: `Verified signed receipt exit=${plan.verificationReceipt.testExitCode}; review blocking=${review.summary.blocking}`,
      timestamp: new Date().toISOString(),
    });

    if (plan.verificationReceipt.testExitCode !== 0 || review.blocked) {
      const blockedRecord: WorkItemRecord = {
        workItemId,
        sessionId,
        isolatedDirectory,
        event,
        branchName: canonicalBranch,
        state: 'BLOCKED',
        prDraft: null,
        auditTrail: audit,
      };
      this.items.set(workItemId, blockedRecord);
      return blockedRecord;
    }

    const safeCmd = escapeMarkdownInline(plan.verificationReceipt.testCommand);
    const safeBranch = escapeMarkdownInline(canonicalBranch);
    const threadReply = [
      `Draft PR prepared on branch ${safeBranch} for #${event.number}.`,
      `Verification: ${safeCmd} passed (exit 0); deterministic review: ${review.summary.blocking} blocking, ${review.summary.advisory} advisory.`,
      `Status: **AWAITING_HUMAN_APPROVAL** (autonomous merge is disabled).`,
    ].join('\n');

    audit.push({
      stage: 'HUMAN_PANEL',
      detail: 'Draft PR queued for owner approval; merge remains disabled',
      timestamp: new Date().toISOString(),
    });

    const record: WorkItemRecord = {
      workItemId,
      sessionId,
      isolatedDirectory,
      event,
      branchName: canonicalBranch,
      state: 'AWAITING_HUMAN_APPROVAL',
      prDraft: {
        title: `fix(#${event.number}): autonomous draft on ${canonicalBranch}`,
        headBranch: canonicalBranch,
        baseBranch,
        threadReply,
        review,
        merged: false,
      },
      auditTrail: audit,
    };

    this.items.set(workItemId, record);
    return record;
  }

  attemptAutonomousMerge(workItemId: string): never {
    if (!this.items.has(workItemId)) {
      throw new WorkItemError('WORKITEM_NOT_FOUND', `Unknown work item ${workItemId}`);
    }
    throw new WorkItemError(
      'AUTO_MERGE_FORBIDDEN',
      `Work item ${workItemId} cannot be merged autonomously; owner human approval is mandatory`,
    );
  }

  getWorkItem(workItemId: string): WorkItemRecord | undefined {
    return this.items.get(workItemId);
  }
}
