import type { WorkTask } from '../harness/agent-harness.js';
import type { PullRequestReviewResult } from '../review/open-code-review.js';

export type QuantCodePhase =
  | 'PLANNING'
  | 'AWAITING_PLAN_APPROVAL'
  | 'EXECUTING'
  | 'VERIFYING'
  | 'REPLANNING'
  | 'AWAITING_HUMAN_APPROVAL'
  | 'COMPLETED'
  | 'FAILED';

export type StepStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';

export interface QuantCodeStep {
  readonly title: string;
  readonly status: StepStatus;
}

export interface StructuredPlan {
  readonly goal: string;
  readonly steps: readonly QuantCodeStep[];
  readonly targetFiles: readonly string[];
  readonly verificationCommands: readonly string[];
  readonly replanTriggers: readonly string[];
  readonly createdAt: string;
}

export type ToolRiskTier = 'read' | 'write' | 'destructive';

export interface VerificationReceipt {
  readonly command: string;
  readonly exitCode: number;
  readonly diffHash: string;
  readonly stdoutSummary: string;
  readonly recordedAt: string;
  readonly verified: boolean;
}

export interface SubagentWorkSpec {
  readonly id: string;
  readonly role: string;
  readonly ownedPaths: readonly string[];
  readonly task: WorkTask;
}

export interface QuantCodeEvent {
  readonly type: string;
  readonly phase: QuantCodePhase;
  readonly detail: string;
  readonly timestamp: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface FailureFingerprintRecord {
  readonly fingerprint: string;
  readonly command: string;
  readonly normalizedError: string;
  readonly diffHash: string;
  readonly count: number;
  readonly lastSeenAt: string;
}

export type QuantCodeErrorCode =
  | 'INVALID_QUANTCODE_REQUEST'
  | 'RUN_NOT_FOUND'
  | 'WRITE_FORBIDDEN_IN_PLAN_PHASE'
  | 'APPROVAL_REQUIRED'
  | 'EXACT_RETRY_FORBIDDEN'
  | 'UNVERIFIED_COMPLETION_BLOCKED'
  | 'SECRET_IN_DIFF_BLOCKED'
  | 'WORKTREE_PATH_CONFLICT';

export interface QuantCodeRunSnapshot {
  readonly runId: string;
  readonly owner: string;
  readonly repoName: string;
  readonly repoFullName: string;
  readonly goal: string;
  readonly workspaceRoot: string;
  readonly requestedBy: string;
  readonly phase: QuantCodePhase;
  readonly focus: string;
  readonly requirePlanApproval: boolean;
  readonly requireHumanMergeApproval: boolean;
  readonly plan: StructuredPlan | null;
  readonly planApprovedBy: string | null;
  readonly steps: readonly QuantCodeStep[];
  readonly currentDiffHash: string;
  readonly verificationReceipts: readonly VerificationReceipt[];
  readonly failureFingerprints: readonly FailureFingerprintRecord[];
  readonly lastReview: PullRequestReviewResult | null;
  readonly events: readonly QuantCodeEvent[];
  readonly createdAt: string;
  readonly updatedAt: string;
}
