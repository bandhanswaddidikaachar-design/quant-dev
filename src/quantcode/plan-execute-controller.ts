import { randomUUID } from 'node:crypto';
import { runPullRequestReview, type DiffFileInput, type PullRequestReviewResult } from '../review/open-code-review.js';
import { McpApprovalRegistry } from '../server.js';
import type {
  FailureFingerprintRecord,
  QuantCodeEvent,
  QuantCodePhase,
  QuantCodeRunSnapshot,
  QuantCodeStep,
  StepStatus,
  StructuredPlan,
  ToolRiskTier,
  VerificationReceipt,
} from './types.js';
import { FailureDiagnoser, QuantCodeError, VerificationGate } from './verification-gate.js';

export interface StartQuantCodeRunInput {
  readonly owner: string;
  readonly repoName: string;
  readonly goal: string;
  readonly workspaceRoot: string;
  readonly requestedBy: string;
  readonly requirePlanApproval?: boolean;
  readonly requireHumanMergeApproval?: boolean;
}

export interface CommitPlanInput {
  readonly goal: string;
  readonly steps: readonly (string | { readonly title: string; readonly status?: StepStatus })[];
  readonly targetFiles: readonly string[];
  readonly verificationCommands: readonly string[];
  readonly replanTriggers: readonly string[];
}

export interface RecordMutationInput {
  readonly diffFiles: readonly DiffFileInput[];
  readonly diffHash: string;
  readonly toolName?: string;
  readonly riskTier?: ToolRiskTier;
  readonly approvalGrantId?: string;
}

export interface RunVerificationInput {
  readonly command: string;
  readonly exitCode: number;
  readonly stdoutSummary: string;
  readonly hypothesisChanged?: boolean;
  readonly replanFailureThreshold?: number;
}

interface InternalRunState {
  readonly runId: string;
  readonly owner: string;
  readonly repoName: string;
  readonly repoFullName: string;
  readonly goal: string;
  readonly workspaceRoot: string;
  readonly requestedBy: string;
  phase: QuantCodePhase;
  focus: string;
  readonly requirePlanApproval: boolean;
  readonly requireHumanMergeApproval: boolean;
  plan: StructuredPlan | null;
  planApprovedBy: string | null;
  steps: QuantCodeStep[];
  readonly verificationGate: VerificationGate;
  readonly failureDiagnoser: FailureDiagnoser;
  lastReview: PullRequestReviewResult | null;
  readonly events: QuantCodeEvent[];
  readonly createdAt: string;
  updatedAt: string;
}

const VALID_STEP_STATUSES = new Set<StepStatus>(['pending', 'in_progress', 'done', 'skipped', 'failed']);

function requireNonEmptyString(val: unknown, field: string): string {
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', `${field} must be a non-empty string`, 400);
  }
  return val.trim();
}

function requireNonEmptyStringArray(arr: unknown, field: string): readonly string[] {
  if (!Array.isArray(arr) || arr.length === 0) {
    throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', `${field} must be a non-empty array`, 400);
  }
  return Object.freeze(arr.map((item, idx) => requireNonEmptyString(item, `${field}[${idx}]`)));
}

/**
 * Antigravity-grade Plan -> Execute -> Verify state-machine controller:
 *  - Blocks write/destructive tools while in PLANNING / REPLANNING / AWAITING_PLAN_APPROVAL.
 *  - Requires scoped McpApprovalRegistry grants for destructive tools.
 *  - Enforces secret scanning on mutations and invalidates stale verification receipts.
 *  - Enforces FailureDiagnoser exact-retry prohibition (409 EXACT_RETRY_FORBIDDEN).
 *  - Enforces fresh verification receipts before completion (422 UNVERIFIED_COMPLETION_BLOCKED).
 */
export class QuantCodeEngine {
  private readonly runs = new Map<string, InternalRunState>();
  private readonly mcpApprovals: McpApprovalRegistry;
  private readonly now: () => Date;

  constructor(deps: { mcpApprovals?: McpApprovalRegistry; now?: () => Date } = {}) {
    this.now = deps.now ?? (() => new Date());
    this.mcpApprovals = deps.mcpApprovals ?? new McpApprovalRegistry(this.now);
  }

  private getRunOrThrow(runId: string): InternalRunState {
    const run = this.runs.get(runId);
    if (!run) {
      throw new QuantCodeError('RUN_NOT_FOUND', `QuantCode run '${runId}' not found`, 404);
    }
    return run;
  }

  private pushEvent(
    run: InternalRunState,
    type: string,
    detail: string,
    metadata?: Record<string, unknown>,
  ): void {
    const timestamp = this.now().toISOString();
    run.updatedAt = timestamp;
    run.events.push(
      Object.freeze({
        type,
        phase: run.phase,
        detail,
        timestamp,
        ...(metadata ? { metadata: Object.freeze({ ...metadata }) } : {}),
      }),
    );
  }

  private toSnapshot(run: InternalRunState): QuantCodeRunSnapshot {
    return Object.freeze({
      runId: run.runId,
      owner: run.owner,
      repoName: run.repoName,
      repoFullName: run.repoFullName,
      goal: run.goal,
      workspaceRoot: run.workspaceRoot,
      requestedBy: run.requestedBy,
      phase: run.phase,
      focus: run.focus,
      requirePlanApproval: run.requirePlanApproval,
      requireHumanMergeApproval: run.requireHumanMergeApproval,
      plan: run.plan,
      planApprovedBy: run.planApprovedBy,
      steps: Object.freeze([...run.steps]),
      currentDiffHash: run.verificationGate.getCurrentDiffHash(),
      verificationReceipts: run.verificationGate.getReceipts(),
      failureFingerprints: run.failureDiagnoser.listRecords(),
      lastReview: run.lastReview,
      events: Object.freeze([...run.events]),
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
    });
  }

  public startRun(input: StartQuantCodeRunInput): QuantCodeRunSnapshot {
    const owner = requireNonEmptyString(input?.owner, 'owner');
    const repoName = requireNonEmptyString(input?.repoName, 'repoName');
    const goal = requireNonEmptyString(input?.goal, 'goal');
    const workspaceRoot = requireNonEmptyString(input?.workspaceRoot, 'workspaceRoot');
    const requestedBy = requireNonEmptyString(input?.requestedBy, 'requestedBy');

    const timestamp = this.now().toISOString();
    const runId = `qcr_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const run: InternalRunState = {
      runId,
      owner,
      repoName,
      repoFullName: `${owner}/${repoName}`,
      goal,
      workspaceRoot,
      requestedBy,
      phase: 'PLANNING',
      focus: 'Investigating codebase and grounding plan',
      requirePlanApproval: input.requirePlanApproval ?? false,
      requireHumanMergeApproval: input.requireHumanMergeApproval ?? true,
      plan: null,
      planApprovedBy: null,
      steps: [],
      verificationGate: new VerificationGate(),
      failureDiagnoser: new FailureDiagnoser(),
      lastReview: null,
      events: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.pushEvent(run, 'RUN_STARTED', `Started QuantCode run for ${run.repoFullName}`, { goal });
    this.runs.set(runId, run);
    return this.toSnapshot(run);
  }

  public assertToolAllowed(
    runId: string,
    opts: { readonly toolName: string; readonly riskTier: ToolRiskTier; readonly approvalGrantId?: string },
  ): void {
    const run = this.getRunOrThrow(runId);
    const toolName = requireNonEmptyString(opts?.toolName, 'toolName');
    const riskTier = opts?.riskTier;

    if (riskTier !== 'read' && riskTier !== 'write' && riskTier !== 'destructive') {
      throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', `Unsupported tool risk tier '${String(riskTier)}'`, 400);
    }

    if (riskTier === 'read') {
      if (run.phase === 'COMPLETED' || run.phase === 'FAILED') {
        throw new QuantCodeError(
          'INVALID_QUANTCODE_REQUEST',
          `Cannot invoke tool '${toolName}' on terminal run phase '${run.phase}'`,
          409,
        );
      }
      return;
    }

    if (
      run.phase === 'PLANNING' ||
      run.phase === 'REPLANNING' ||
      run.phase === 'AWAITING_PLAN_APPROVAL'
    ) {
      throw new QuantCodeError(
        'WRITE_FORBIDDEN_IN_PLAN_PHASE',
        `Tool '${toolName}' (${riskTier}) is forbidden while run '${runId}' is in phase '${run.phase}'`,
        403,
        { runId, phase: run.phase, toolName, riskTier },
      );
    }

    if (run.phase !== 'EXECUTING' && run.phase !== 'VERIFYING') {
      throw new QuantCodeError(
        'INVALID_QUANTCODE_REQUEST',
        `Tool '${toolName}' (${riskTier}) is not allowed in phase '${run.phase}'`,
        409,
        { runId, phase: run.phase, toolName, riskTier },
      );
    }

    if (riskTier === 'destructive') {
      const check = this.mcpApprovals.verifyAndConsume(opts.approvalGrantId, toolName, {
        repoFullName: run.repoFullName,
      });
      if (!check.ok) {
        throw new QuantCodeError(
          'APPROVAL_REQUIRED',
          `Destructive tool '${toolName}' requires a valid scoped McpApprovalRegistry grant: ${check.reason}`,
          403,
          { runId, toolName, reason: check.reason },
        );
      }
    }
  }

  public commitPlan(
    runId: string,
    planInput: CommitPlanInput,
    opts?: { readonly approve?: boolean; readonly approvedBy?: string },
  ): QuantCodeRunSnapshot {
    const run = this.getRunOrThrow(runId);
    if (
      run.phase !== 'PLANNING' &&
      run.phase !== 'REPLANNING' &&
      run.phase !== 'AWAITING_PLAN_APPROVAL'
    ) {
      throw new QuantCodeError(
        'INVALID_QUANTCODE_REQUEST',
        `Cannot commit plan while run '${runId}' is in phase '${run.phase}'`,
        409,
      );
    }

    const goal = requireNonEmptyString(planInput?.goal, 'plan.goal');
    if (!Array.isArray(planInput?.steps) || planInput.steps.length === 0) {
      throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', 'plan.steps must be a non-empty array', 400);
    }

    const normalizedSteps: QuantCodeStep[] = planInput.steps.map((rawStep, idx) => {
      if (typeof rawStep === 'string') {
        return Object.freeze({ title: requireNonEmptyString(rawStep, `plan.steps[${idx}]`), status: 'pending' });
      }
      const title = requireNonEmptyString(rawStep?.title, `plan.steps[${idx}].title`);
      const status: StepStatus = rawStep?.status ?? 'pending';
      if (!VALID_STEP_STATUSES.has(status)) {
        throw new QuantCodeError(
          'INVALID_QUANTCODE_REQUEST',
          `Invalid step status '${String(status)}' at plan.steps[${idx}]`,
          400,
        );
      }
      return Object.freeze({ title, status });
    });

    const targetFiles = requireNonEmptyStringArray(planInput?.targetFiles, 'plan.targetFiles');
    const verificationCommands = requireNonEmptyStringArray(
      planInput?.verificationCommands,
      'plan.verificationCommands',
    );
    const replanTriggers = requireNonEmptyStringArray(planInput?.replanTriggers, 'plan.replanTriggers');

    const timestamp = this.now().toISOString();
    const structuredPlan: StructuredPlan = Object.freeze({
      goal,
      steps: Object.freeze(normalizedSteps),
      targetFiles,
      verificationCommands,
      replanTriggers,
      createdAt: timestamp,
    });

    run.plan = structuredPlan;
    run.steps = [...normalizedSteps];

    if (run.requirePlanApproval && opts?.approve !== true) {
      run.phase = 'AWAITING_PLAN_APPROVAL';
      run.focus = 'Awaiting human plan approval';
      this.pushEvent(run, 'PLAN_COMMITTED', 'Structured plan committed; awaiting approval', {
        stepCount: normalizedSteps.length,
        targetFiles: targetFiles.length,
      });
    } else {
      run.phase = 'EXECUTING';
      run.planApprovedBy = opts?.approvedBy?.trim() || (run.requirePlanApproval ? run.requestedBy : null);
      run.focus = normalizedSteps.find((s) => s.status !== 'done')?.title ?? 'Executing grounded plan';
      this.pushEvent(run, 'PLAN_COMMITTED', 'Structured plan committed and execution started', {
        stepCount: normalizedSteps.length,
        targetFiles: targetFiles.length,
      });
    }

    return this.toSnapshot(run);
  }

  public approvePlan(runId: string, approvedBy: string): QuantCodeRunSnapshot {
    const run = this.getRunOrThrow(runId);
    const approver = requireNonEmptyString(approvedBy, 'approvedBy');
    if (run.phase !== 'AWAITING_PLAN_APPROVAL' || !run.plan) {
      throw new QuantCodeError(
        'INVALID_QUANTCODE_REQUEST',
        `Run '${runId}' is in phase '${run.phase}', not AWAITING_PLAN_APPROVAL`,
        409,
      );
    }

    run.planApprovedBy = approver;
    run.phase = 'EXECUTING';
    run.focus = run.steps.find((s) => s.status !== 'done')?.title ?? 'Executing approved plan';
    this.pushEvent(run, 'PLAN_APPROVED', `Plan approved by ${approver}`, { approvedBy: approver });
    return this.toSnapshot(run);
  }

  public updateTelemetry(
    runId: string,
    update: { readonly focus?: string; readonly steps?: readonly QuantCodeStep[] },
  ): QuantCodeRunSnapshot {
    const run = this.getRunOrThrow(runId);
    if (update.focus !== undefined) {
      run.focus = requireNonEmptyString(update.focus, 'focus');
    }
    if (update.steps !== undefined) {
      if (!Array.isArray(update.steps) || update.steps.length === 0) {
        throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', 'steps must be a non-empty array', 400);
      }
      run.steps = update.steps.map((s, idx) => {
        const title = requireNonEmptyString(s?.title, `steps[${idx}].title`);
        if (!VALID_STEP_STATUSES.has(s?.status)) {
          throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', `Invalid step status at steps[${idx}]`, 400);
        }
        return Object.freeze({ title, status: s.status });
      });
    }
    this.pushEvent(run, 'TELEMETRY_UPDATED', `Telemetry updated (${run.focus})`);
    return this.toSnapshot(run);
  }

  public async recordMutation(
    runId: string,
    input: RecordMutationInput,
  ): Promise<{ readonly run: QuantCodeRunSnapshot; readonly review: PullRequestReviewResult }> {
    const run = this.getRunOrThrow(runId);
    this.assertToolAllowed(runId, {
      toolName: input?.toolName ?? 'edit_file',
      riskTier: input?.riskTier ?? 'write',
      approvalGrantId: input?.approvalGrantId,
    });

    const diffHash = requireNonEmptyString(input?.diffHash, 'diffHash');
    const diffFiles = Array.isArray(input?.diffFiles) ? input.diffFiles : [];

    const review = await runPullRequestReview(diffFiles);
    if (review.comments.some((c) => c.ruleId === 'OCR_SECRET_LITERAL')) {
      throw new QuantCodeError(
        'SECRET_IN_DIFF_BLOCKED',
        'Secret scanner detected a credential literal in diff; mutation rejected',
        403,
        { blocking: review.summary.blocking },
      );
    }

    run.verificationGate.advanceDiffHash(diffHash);
    run.lastReview = review;
    if (run.phase === 'VERIFYING') {
      run.phase = 'EXECUTING';
    }
    this.pushEvent(run, 'MUTATION_RECORDED', `Recorded mutation diffHash=${diffHash}`, {
      diffHash,
      files: diffFiles.length,
      blockingFindings: review.summary.blocking,
    });

    return Object.freeze({ run: this.toSnapshot(run), review });
  }

  public runVerificationCommand(
    runId: string,
    input: RunVerificationInput,
  ): {
    readonly run: QuantCodeRunSnapshot;
    readonly receipt: VerificationReceipt;
    readonly failureRecord: FailureFingerprintRecord | null;
  } {
    const run = this.getRunOrThrow(runId);
    if (run.phase === 'COMPLETED' || run.phase === 'FAILED') {
      throw new QuantCodeError(
        'INVALID_QUANTCODE_REQUEST',
        `Cannot run verification on terminal run phase '${run.phase}'`,
        409,
      );
    }

    const command = requireNonEmptyString(input?.command, 'command');
    if (typeof input?.exitCode !== 'number' || !Number.isInteger(input.exitCode)) {
      throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', 'exitCode must be an integer', 400);
    }
    const stdoutSummary = typeof input?.stdoutSummary === 'string' ? input.stdoutSummary : '';

    const diffHash = run.verificationGate.getCurrentDiffHash();
    run.failureDiagnoser.assertNotExactRetry(command, diffHash, input?.hypothesisChanged);

    const timestamp = this.now().toISOString();
    const receipt = run.verificationGate.recordReceipt(command, input.exitCode, stdoutSummary, timestamp);

    let failureRecord: FailureFingerprintRecord | null = null;
    if (input.exitCode !== 0) {
      failureRecord = run.failureDiagnoser.recordFailure(
        command,
        stdoutSummary || `Command exited with code ${input.exitCode}`,
        diffHash,
        timestamp,
      );

      const threshold = input.replanFailureThreshold ?? 2;
      const hitTrigger =
        failureRecord.count >= threshold ||
        (run.plan?.replanTriggers.some((t) =>
          stdoutSummary.toLowerCase().includes(t.trim().toLowerCase()),
        ) ?? false);

      if (hitTrigger) {
        run.phase = 'REPLANNING';
        run.focus = `Replanning after verification failure on "${command}"`;
      } else {
        run.phase = 'VERIFYING';
        run.focus = `Diagnosing failed command "${command}" (exit=${input.exitCode})`;
      }
      this.pushEvent(run, 'VERIFICATION_FAILED', `Command "${command}" failed with exit=${input.exitCode}`, {
        command,
        exitCode: input.exitCode,
        fingerprint: failureRecord.fingerprint,
        count: failureRecord.count,
      });
    } else {
      run.phase = 'VERIFYING';
      run.focus = `Verified "${command}" on diffHash=${diffHash}`;
      this.pushEvent(run, 'VERIFICATION_PASSED', `Command "${command}" passed on diffHash=${diffHash}`, {
        command,
        diffHash,
      });
    }

    return Object.freeze({
      run: this.toSnapshot(run),
      receipt,
      failureRecord,
    });
  }

  public requestReplan(runId: string, reason: string): QuantCodeRunSnapshot {
    const run = this.getRunOrThrow(runId);
    const trimmedReason = requireNonEmptyString(reason, 'reason');
    if (run.phase === 'COMPLETED' || run.phase === 'FAILED') {
      throw new QuantCodeError(
        'INVALID_QUANTCODE_REQUEST',
        `Cannot replan run '${runId}' from terminal phase '${run.phase}'`,
        409,
      );
    }

    run.phase = 'PLANNING';
    run.focus = `Replanning: ${trimmedReason}`;
    this.pushEvent(run, 'REPLAN_REQUESTED', trimmedReason);
    return this.toSnapshot(run);
  }

  public completeRun(
    runId: string,
    opts: { readonly mergeRequested?: boolean } = {},
  ): QuantCodeRunSnapshot {
    const run = this.getRunOrThrow(runId);
    if (!run.plan) {
      throw new QuantCodeError(
        'UNVERIFIED_COMPLETION_BLOCKED',
        `Cannot complete run '${runId}' before committing and verifying a structured plan`,
        422,
      );
    }

    const verifiedReceipts = run.verificationGate.assertAllVerified(run.plan.verificationCommands);

    run.steps = run.steps.map((step) =>
      step.status === 'pending' || step.status === 'in_progress'
        ? Object.freeze({ ...step, status: 'done' as const })
        : step,
    );

    if (opts.mergeRequested && run.requireHumanMergeApproval) {
      run.phase = 'AWAITING_HUMAN_APPROVAL';
      run.focus = 'Verified; awaiting human approval to merge (autonomous merge disabled)';
      this.pushEvent(
        run,
        'RUN_AWAITING_HUMAN_APPROVAL',
        `All ${verifiedReceipts.length} verification commands passed; queued for human merge approval`,
      );
    } else {
      run.phase = 'COMPLETED';
      run.focus = 'Completed and verified';
      this.pushEvent(
        run,
        'RUN_COMPLETED',
        `Run completed with ${verifiedReceipts.length} fresh verification receipts`,
      );
    }

    return this.toSnapshot(run);
  }

  public getRun(runId: string): QuantCodeRunSnapshot {
    return this.toSnapshot(this.getRunOrThrow(runId));
  }

  public listRuns(): readonly QuantCodeRunSnapshot[] {
    return Object.freeze([...this.runs.values()].map((r) => this.toSnapshot(r)));
  }
}
