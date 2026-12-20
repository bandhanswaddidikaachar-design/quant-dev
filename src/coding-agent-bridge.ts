// ============================================================================
// QuantDev — Coding Agent Bridge (OpenCode MIT + OpenHands MIT)
// ============================================================================
//
// Bridges:
//   - anomalyco/opencode (MIT): interactive `plan` and `build` sessions
//   - OpenHands/OpenHands (MIT): autonomous cloud `ISSUE_TO_PR` execution
//
// Architectural Invariants:
//   1. QUANTROUTER WIRING: Every run targets QuantRouter (`routerEndpoint`) with
//      `billingMode: 'byo-first-quant-fallback'`.
//   2. QUANTCLOUD ISOLATION: `runtime: 'firecracker-microvm'` is MANDATORY for
//      all public/untrusted repos and all OpenHands autonomous cloud runs.
//      Non-Firecracker runtime requests on untrusted repos FAIL CLOSED (403).
//   3. RECEIPT-BEFORE-PR CONTRACT: Autonomous PR creation is HARD-BLOCKED (422)
//      unless the sandbox run submits a passing test/typecheck verification
//      receipt (`testsPassed: true`, `exitCode: 0`, `typecheckPassed !== false`).

import { createHash, randomUUID } from 'node:crypto';
import type {
  GitCommitObject,
  PullRequestRecord,
  PullRequestVerificationReceipt,
  QuantGitHubEngine,
} from './git-hf-hub.js';

export type AgentEngine = 'opencode' | 'openhands';
export type AgentRunMode = 'plan' | 'build' | 'ISSUE_TO_PR';
export type SandboxRuntime = 'firecracker-microvm' | 'docker' | 'local-trusted';
export type AgentBillingMode = 'byo-first-quant-fallback';
export type AgentRunStatus =
  | 'RUNNING'
  | 'BLOCKED_UNVERIFIED_RECEIPT'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type CodingAgentErrorCode =
  | 'INVALID_AGENT_REQUEST'
  | 'UNSAFE_SANDBOX_RUNTIME'
  | 'RUN_NOT_FOUND'
  | 'RUN_ALREADY_COMPLETED'
  | 'RUN_CANCELLED'
  | 'RECEIPT_VERIFICATION_FAILED';

export class CodingAgentError extends Error {
  public readonly code: CodingAgentErrorCode;
  public readonly statusCode: number;
  public readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: CodingAgentErrorCode,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CodingAgentError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details ? Object.freeze({ ...details }) : undefined;
  }
}

export interface AgentRouterWiring {
  readonly routerEndpoint: string;
  readonly billingMode: AgentBillingMode;
  readonly model: string;
  readonly byoAccountId?: string;
}

export interface AgentSandboxWiring {
  readonly sandboxId: string;
  readonly cloudEndpoint: string;
  readonly runtime: SandboxRuntime;
  readonly isPublicOrUntrusted: boolean;
  readonly vcpu: number;
  readonly ramMib: number;
  readonly egressPolicy: 'allowlist-quant-router-only' | 'private-vpc';
}

export interface VerificationReceiptInput {
  readonly testsPassed: boolean;
  readonly exitCode: number;
  readonly typecheckPassed?: boolean;
  readonly command?: string;
  readonly logSummary?: string;
  readonly durationMs?: number;
}

export interface StoredVerificationReceipt {
  readonly testsPassed: boolean;
  readonly typecheckPassed: boolean;
  readonly exitCode: number;
  readonly verified: boolean;
  readonly command: string;
  readonly logSummary: string;
  readonly durationMs: number;
  readonly receiptHash: string;
  readonly recordedAt: string;
}

export interface AgentRunRecord {
  readonly runId: string;
  readonly engine: AgentEngine;
  readonly upstreamRepo: 'anomalyco/opencode' | 'OpenHands/OpenHands';
  readonly upstreamLicense: 'MIT';
  readonly mode: AgentRunMode;
  readonly owner: string;
  readonly repoName: string;
  readonly repoFullName: string;
  readonly issueNumber?: number;
  readonly prompt: string;
  readonly requestedBy: string;
  readonly baseBranch: string;
  readonly baseHeadSha: string;
  readonly workingBranch: string;
  readonly routerConfig: AgentRouterWiring;
  readonly sandboxConfig: AgentSandboxWiring;
  readonly status: AgentRunStatus;
  readonly receipt: StoredVerificationReceipt | null;
  readonly commitSha: string | null;
  readonly prNumber: number | null;
  readonly planSummary?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DispatchAgentRunInput {
  readonly engine: AgentEngine;
  readonly mode?: AgentRunMode;
  readonly owner: string;
  readonly repoName: string;
  readonly prompt: string;
  readonly issueNumber?: number;
  readonly requestedBy?: string;
  readonly baseBranch?: string;
  readonly workingBranch?: string;
  readonly model?: string;
  readonly routerEndpoint?: string;
  readonly byoAccountId?: string;
  readonly cloudEndpoint?: string;
  readonly runtime?: SandboxRuntime;
  readonly isUntrustedRepo?: boolean;
  readonly vcpu?: number;
  readonly ramMib?: number;
}

export interface CompleteAgentRunInput {
  readonly receipt?: VerificationReceiptInput;
  readonly createPr?: boolean;
  readonly files?: Readonly<Record<string, string>>;
  readonly deletePaths?: readonly string[];
  readonly commitMessage?: string;
  readonly prTitle?: string;
  readonly prDescription?: string;
  readonly planSummary?: string;
}

export interface CompleteAgentRunResult {
  readonly run: AgentRunRecord;
  readonly receiptVerified: boolean;
  readonly commit?: GitCommitObject;
  readonly pullRequest?: PullRequestRecord;
}

export interface CodingAgentOrchestratorOptions {
  readonly defaultRouterEndpoint?: string;
  readonly defaultCloudEndpoint?: string;
  readonly defaultModel?: string;
  readonly now?: () => Date;
}

const VALID_ENGINES: ReadonlySet<string> = new Set<AgentEngine>(['opencode', 'openhands']);
const VALID_RUNTIMES: ReadonlySet<string> = new Set<SandboxRuntime>([
  'firecracker-microvm',
  'docker',
  'local-trusted',
]);

function computeReceiptHash(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

export class CodingAgentOrchestrator {
  private readonly gitHub: QuantGitHubEngine;
  private readonly defaultRouterEndpoint: string;
  private readonly defaultCloudEndpoint: string;
  private readonly defaultModel: string;
  private readonly now: () => Date;
  private readonly runs = new Map<string, AgentRunRecord>();

  constructor(gitHub: QuantGitHubEngine, options: CodingAgentOrchestratorOptions = {}) {
    this.gitHub = gitHub;
    this.defaultRouterEndpoint =
      options.defaultRouterEndpoint ??
      process.env.QUANT_ROUTER_URL ??
      'http://127.0.0.1:4003/v1/chat/completions';
    this.defaultCloudEndpoint =
      options.defaultCloudEndpoint ??
      process.env.QUANT_CLOUD_URL ??
      'http://127.0.0.1:4100/v1/sandboxes';
    this.defaultModel = options.defaultModel ?? 'quant-coder-auto';
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Dispatch an interactive OpenCode (`plan`/`build`) or autonomous OpenHands (`ISSUE_TO_PR`) run
   * wired to QuantRouter (`byo-first-quant-fallback`) and QuantCloud (`firecracker-microvm`).
   */
  public dispatchRun(input: DispatchAgentRunInput): AgentRunRecord {
    if (!input || !VALID_ENGINES.has(input.engine)) {
      throw new CodingAgentError(
        'INVALID_AGENT_REQUEST',
        `Unsupported coding agent engine '${String(input?.engine)}' (expected 'opencode' | 'openhands')`,
        400,
      );
    }

    const mode: AgentRunMode =
      input.mode ?? (input.engine === 'openhands' ? 'ISSUE_TO_PR' : 'build');

    if (input.engine === 'opencode' && mode !== 'plan' && mode !== 'build') {
      throw new CodingAgentError(
        'INVALID_AGENT_REQUEST',
        `OpenCode supports 'plan' or 'build' modes; received '${mode}'`,
        400,
      );
    }
    if (input.engine === 'openhands' && mode !== 'ISSUE_TO_PR' && mode !== 'build') {
      throw new CodingAgentError(
        'INVALID_AGENT_REQUEST',
        `OpenHands supports 'ISSUE_TO_PR' or 'build' modes; received '${mode}'`,
        400,
      );
    }

    if (typeof input.prompt !== 'string' || input.prompt.trim().length === 0) {
      throw new CodingAgentError('INVALID_AGENT_REQUEST', 'Agent prompt is required', 400);
    }

    const repo = this.gitHub.getRepoOrThrow(input.owner, input.repoName);
    const baseBranch = input.baseBranch?.trim() || repo.defaultBranch;
    const baseHeadSha = repo.branches[baseBranch];
    if (!baseHeadSha) {
      throw new CodingAgentError(
        'INVALID_AGENT_REQUEST',
        `Base branch '${baseBranch}' does not exist in '${repo.fullName}'`,
        404,
      );
    }

    const requestedRuntime: SandboxRuntime = input.runtime ?? 'firecracker-microvm';
    if (!VALID_RUNTIMES.has(requestedRuntime)) {
      throw new CodingAgentError(
        'INVALID_AGENT_REQUEST',
        `Unsupported sandbox runtime '${String(requestedRuntime)}'`,
        400,
      );
    }

    // SECURITY INVARIANT: Firecracker MicroVM is MANDATORY for public/untrusted repos & OpenHands cloud runs!
    const isPublicOrUntrusted =
      repo.visibility === 'public' ||
      input.isUntrustedRepo === true ||
      input.engine === 'openhands';

    if (isPublicOrUntrusted && requestedRuntime !== 'firecracker-microvm') {
      throw new CodingAgentError(
        'UNSAFE_SANDBOX_RUNTIME',
        `Security policy violation: runtime '${requestedRuntime}' is forbidden for ${repo.visibility} / untrusted or autonomous cloud runs on '${repo.fullName}'. 'firecracker-microvm' is mandatory.`,
        403,
        {
          repoFullName: repo.fullName,
          visibility: repo.visibility,
          engine: input.engine,
          requestedRuntime,
          requiredRuntime: 'firecracker-microvm',
        },
      );
    }

    const vcpu = input.vcpu ?? (input.engine === 'openhands' ? 4 : 2);
    const ramMib = input.ramMib ?? (input.engine === 'openhands' ? 4096 : 2048);
    if (!Number.isInteger(vcpu) || vcpu < 1 || vcpu > 32) {
      throw new CodingAgentError('INVALID_AGENT_REQUEST', 'vcpu must be an integer between 1 and 32', 400);
    }
    if (!Number.isInteger(ramMib) || ramMib < 256 || ramMib > 65536) {
      throw new CodingAgentError(
        'INVALID_AGENT_REQUEST',
        'ramMib must be an integer between 256 and 65536',
        400,
      );
    }

    const runId = `run_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const sandboxId = `sbx_fc_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const nowIso = this.now().toISOString();
    const issueSuffix = input.issueNumber !== undefined ? `issue-${input.issueNumber}-` : '';
    let workingBranch = `agent/${input.engine}/${issueSuffix}${runId}`;
    if (input.workingBranch !== undefined) {
      const requestedBranch = input.workingBranch.trim();
      const validBranch =
        requestedBranch.length > 0 &&
        requestedBranch.length <= 200 &&
        /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(requestedBranch) &&
        !requestedBranch.includes('..') &&
        !requestedBranch.includes('//') &&
        !requestedBranch.endsWith('/') &&
        !requestedBranch.endsWith('.lock');
      if (!validBranch) {
        throw new CodingAgentError(
          'INVALID_AGENT_REQUEST',
          `Invalid working branch '${requestedBranch.slice(0, 80)}'`,
          400,
        );
      }
      workingBranch = requestedBranch;
    }

    const record: AgentRunRecord = Object.freeze({
      runId,
      engine: input.engine,
      upstreamRepo: input.engine === 'opencode' ? 'anomalyco/opencode' : 'OpenHands/OpenHands',
      upstreamLicense: 'MIT',
      mode,
      owner: repo.owner,
      repoName: repo.name,
      repoFullName: repo.fullName,
      ...(input.issueNumber !== undefined ? { issueNumber: input.issueNumber } : {}),
      prompt: input.prompt.trim(),
      requestedBy: (input.requestedBy ?? repo.owner).trim() || repo.owner,
      baseBranch,
      baseHeadSha,
      workingBranch,
      routerConfig: Object.freeze({
        routerEndpoint: (input.routerEndpoint ?? this.defaultRouterEndpoint).trim(),
        billingMode: 'byo-first-quant-fallback',
        model: (input.model ?? this.defaultModel).trim() || this.defaultModel,
        ...(input.byoAccountId ? { byoAccountId: input.byoAccountId.trim() } : {}),
      }),
      sandboxConfig: Object.freeze({
        sandboxId,
        cloudEndpoint: (input.cloudEndpoint ?? this.defaultCloudEndpoint).trim(),
        runtime: requestedRuntime,
        isPublicOrUntrusted,
        vcpu,
        ramMib,
        egressPolicy: isPublicOrUntrusted ? 'allowlist-quant-router-only' : 'private-vpc',
      }),
      status: 'RUNNING',
      receipt: null,
      commitSha: null,
      prNumber: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    this.runs.set(runId, record);
    return record;
  }

  public getRun(runId: string): AgentRunRecord | undefined {
    return this.runs.get(runId);
  }

  public cancelRun(runId: string, reason = 'cancelled'): AgentRunRecord {
    const existing = this.runs.get(runId);
    if (!existing) {
      throw new CodingAgentError('RUN_NOT_FOUND', `Agent run '${runId}' not found`, 404);
    }
    if (existing.status === 'COMPLETED') {
      throw new CodingAgentError(
        'RUN_ALREADY_COMPLETED',
        `Agent run '${runId}' has already completed`,
        409,
      );
    }
    if (existing.status === 'CANCELLED') return existing;
    const cancelled: AgentRunRecord = Object.freeze({
      ...existing,
      status: 'CANCELLED',
      planSummary: existing.planSummary ?? `Cancelled: ${reason}`,
      updatedAt: this.now().toISOString(),
    });
    this.runs.set(runId, cancelled);
    return cancelled;
  }

  public listRuns(filters?: { repoFullName?: string; engine?: AgentEngine }): readonly AgentRunRecord[] {
    const out: AgentRunRecord[] = [];
    for (const run of this.runs.values()) {
      if (filters?.repoFullName && run.repoFullName.toLowerCase() !== filters.repoFullName.toLowerCase()) {
        continue;
      }
      if (filters?.engine && run.engine !== filters.engine) {
        continue;
      }
      out.push(run);
    }
    return Object.freeze(out);
  }

  /**
   * Complete an agent run and enforce the Receipt-Before-PR Contract:
   *   - If creating a Pull Request (default true for ISSUE_TO_PR), the run MUST present
   *     a verified sandbox proof receipt (`testsPassed: true`, `exitCode: 0`,
   *     `typecheckPassed !== false`). Otherwise PR creation is BLOCKED with 422.
   */
  public completeRun(runId: string, input: CompleteAgentRunInput = {}): CompleteAgentRunResult {
    const existing = this.runs.get(runId);
    if (!existing) {
      throw new CodingAgentError('RUN_NOT_FOUND', `Agent run '${runId}' not found`, 404);
    }
    if (existing.status === 'COMPLETED') {
      throw new CodingAgentError(
        'RUN_ALREADY_COMPLETED',
        `Agent run '${runId}' has already completed`,
        409,
      );
    }
    if (existing.status === 'CANCELLED') {
      throw new CodingAgentError(
        'RUN_CANCELLED',
        `Agent run '${runId}' was cancelled and cannot be completed or open a PR`,
        409,
      );
    }

    const shouldCreatePr =
      input.createPr !== undefined
        ? input.createPr
        : existing.mode === 'ISSUE_TO_PR';

    const nowIso = this.now().toISOString();
    const rawReceipt = input.receipt;
    const testsPassed = rawReceipt?.testsPassed === true;
    const exitCode = typeof rawReceipt?.exitCode === 'number' ? rawReceipt.exitCode : -1;
    const typecheckPassed =
      rawReceipt?.typecheckPassed !== undefined
        ? rawReceipt.typecheckPassed === true
        : testsPassed && exitCode === 0;

    const receiptVerified =
      rawReceipt !== undefined &&
      testsPassed === true &&
      exitCode === 0 &&
      typecheckPassed === true;

    const command = rawReceipt?.command?.trim() || 'pnpm exec tsc --noEmit && pnpm test';
    const logSummary =
      rawReceipt?.logSummary?.trim() ||
      (receiptVerified ? 'All sandbox tests and typechecks passed.' : 'Verification receipt missing or failed.');
    const durationMs =
      typeof rawReceipt?.durationMs === 'number' && rawReceipt.durationMs >= 0
        ? rawReceipt.durationMs
        : 0;

    const receiptHash = computeReceiptHash({
      runId: existing.runId,
      repoFullName: existing.repoFullName,
      baseHeadSha: existing.baseHeadSha,
      testsPassed,
      typecheckPassed,
      exitCode,
      command,
      files: input.files ? Object.keys(input.files).sort() : [],
      deletePaths: input.deletePaths ? [...input.deletePaths].sort() : [],
    });

    const storedReceipt: StoredVerificationReceipt = Object.freeze({
      testsPassed,
      typecheckPassed,
      exitCode,
      verified: receiptVerified,
      command,
      logSummary,
      durationMs,
      receiptHash,
      recordedAt: nowIso,
    });

    // RECEIPT-BEFORE-PR CONTRACT: Fail closed (422) if autonomous PR is attempted without verified passing proof!
    if (shouldCreatePr && !receiptVerified) {
      const blockedRun: AgentRunRecord = Object.freeze({
        ...existing,
        status: 'BLOCKED_UNVERIFIED_RECEIPT',
        receipt: storedReceipt,
        updatedAt: nowIso,
      });
      this.runs.set(runId, blockedRun);

      throw new CodingAgentError(
        'RECEIPT_VERIFICATION_FAILED',
        `Receipt-Before-PR contract blocked PR creation for run '${runId}': passing sandbox proof receipt required (testsPassed=true, typecheckPassed=true, exitCode=0; received testsPassed=${String(testsPassed)}, typecheckPassed=${String(typecheckPassed)}, exitCode=${String(exitCode)})`,
        422,
        {
          runId,
          repoFullName: existing.repoFullName,
          prCreated: false,
          receipt: storedReceipt,
        },
      );
    }

    // Non-PR completion (e.g. OpenCode `plan` or local `build` verification)
    if (!shouldCreatePr) {
      const completedRun: AgentRunRecord = Object.freeze({
        ...existing,
        status: existing.mode === 'plan' || receiptVerified ? 'COMPLETED' : 'FAILED',
        receipt: rawReceipt ? storedReceipt : null,
        ...(input.planSummary ? { planSummary: input.planSummary.trim() } : {}),
        updatedAt: nowIso,
      });
      this.runs.set(runId, completedRun);
      return Object.freeze({
        run: completedRun,
        receiptVerified: existing.mode === 'plan' ? true : receiptVerified,
      });
    }

    // Verified PR creation path: commit sandbox changes on workingBranch and open real PR with receipt attached
    const hasFileChanges =
      (input.files && Object.keys(input.files).length > 0) ||
      (input.deletePaths && input.deletePaths.length > 0);
    if (!hasFileChanges) {
      throw new CodingAgentError(
        'INVALID_AGENT_REQUEST',
        'Verified PR creation requires at least one file change in `files` or `deletePaths`',
        400,
      );
    }

    const commitRes = this.gitHub.commitFiles(existing.owner, existing.repoName, {
      branch: existing.workingBranch,
      createBranchFrom: existing.baseBranch,
      expectedHeadSha: existing.baseHeadSha,
      files: input.files,
      deletePaths: input.deletePaths,
      message:
        input.commitMessage?.trim() ||
        `[${existing.engine}] ${existing.issueNumber ? `Fix #${existing.issueNumber}: ` : ''}${existing.prompt.slice(0, 72)}`,
      author: {
        name: `${existing.engine}-agent`,
        email: `${existing.engine}@agents.quantrinity.in`,
      },
    });

    const prReceipt: PullRequestVerificationReceipt = Object.freeze({
      runId: existing.runId,
      engine: existing.engine,
      testsPassed: storedReceipt.testsPassed,
      typecheckPassed: storedReceipt.typecheckPassed,
      exitCode: storedReceipt.exitCode,
      receiptHash: storedReceipt.receiptHash,
      verifiedAt: storedReceipt.recordedAt,
    });

    const pr = this.gitHub.createPullRequest(existing.owner, existing.repoName, {
      title:
        input.prTitle?.trim() ||
        `${existing.issueNumber ? `Fix #${existing.issueNumber}: ` : ''}${existing.prompt.slice(0, 80)}`,
      description:
        input.prDescription?.trim() ||
        `Autonomous PR generated by ${existing.engine} (${existing.upstreamRepo}) in QuantCloud Firecracker sandbox \`${existing.sandboxConfig.sandboxId}\`.\n\nVerification Receipt: \`${storedReceipt.receiptHash}\` (exitCode=${storedReceipt.exitCode}, testsPassed=${String(storedReceipt.testsPassed)}).`,
      sourceBranch: existing.workingBranch,
      targetBranch: existing.baseBranch,
      author: `${existing.engine}-agent`,
      verificationReceipt: prReceipt,
    });

    const completedRun: AgentRunRecord = Object.freeze({
      ...existing,
      status: 'COMPLETED',
      receipt: storedReceipt,
      commitSha: commitRes.commit.sha,
      prNumber: pr.number,
      ...(input.planSummary ? { planSummary: input.planSummary.trim() } : {}),
      updatedAt: nowIso,
    });
    this.runs.set(runId, completedRun);

    return Object.freeze({
      run: completedRun,
      receiptVerified: true,
      commit: commitRes.commit,
      pullRequest: pr,
    });
  }
}
