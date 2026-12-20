import { createHash } from 'node:crypto';

export type HarnessErrorCode =
  | 'SECOND_PRODUCTION_HARNESS_FORBIDDEN'
  | 'INVALID_HARNESS_CONFIG'
  | 'VENDOR_KEY_FORBIDDEN'
  | 'EGRESS_NOT_ALLOWED'
  | 'BUDGET_EXCEEDED'
  | 'RUN_CANCELLED'
  | 'RUN_NOT_FOUND';

export class HarnessError extends Error {
  public readonly code: HarnessErrorCode;

  constructor(code: HarnessErrorCode, message: string) {
    super(message);
    this.name = 'HarnessError';
    this.code = code;
  }
}

export interface WorkTask {
  readonly taskId: string;
  readonly kind: 'repo-qa' | 'refactor' | 'fix-test' | 'dep-bump' | 'review-reply' | 'custom';
  readonly prompt: string;
  readonly command?: readonly string[];
}

export interface HarnessRunOptions {
  readonly workspace: string;
  readonly tools: readonly string[];
  readonly budgetUsd: number;
  readonly timeoutMs?: number;
  readonly v1Endpoint?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly runId?: string;
  readonly stdin?: string;
  readonly maxOutputBytes?: number;
}

export interface HarnessCapabilities {
  readonly tools: readonly string[];
  readonly streaming: boolean;
  readonly mcp: boolean;
}

export interface HarnessResult {
  readonly runId: string;
  readonly harnessId: string;
  readonly taskId: string;
  readonly ok: boolean;
  readonly cancelled: boolean;
  readonly turns: number;
  readonly tokens: number;
  readonly costUsd: number;
  readonly durationMs: number;
  readonly diffLines: number;
  readonly safetyEvents: readonly string[];
  readonly output: string;
  readonly exitCode?: number | null;
  readonly timedOut?: boolean;
  readonly outputTruncated?: boolean;
}

export interface AgentHarness {
  readonly id: string;
  readonly pinnedDigest: string;
  readonly upstreamLicense: 'MIT' | 'Apache-2.0';
  run(task: WorkTask, opts: HarnessRunOptions): Promise<HarnessResult>;
  cancel(runId: string): Promise<boolean>;
  capabilities(): HarnessCapabilities;
}

export interface RevalidationTaskScore {
  readonly taskId: string;
  readonly kind: WorkTask['kind'];
  readonly baseline: HarnessResult;
  readonly candidate: HarnessResult;
  readonly candidateWins: boolean;
}

export interface RevalidationReport {
  readonly reportId: string;
  readonly baselineHarnessId: string;
  readonly candidateHarnessId: string;
  readonly candidateDigest: string;
  readonly tasks: readonly RevalidationTaskScore[];
  readonly recommendMigration: boolean;
  readonly summary: {
    readonly baselineSuccesses: number;
    readonly candidateSuccesses: number;
    readonly baselineTotalCostUsd: number;
    readonly candidateTotalCostUsd: number;
    readonly safetyRegressions: number;
  };
}

/**
 * Enforces SPEC §6.1 hard rule: exactly ONE active production harness.
 * Secondary runtimes may be registered only as `mode: 'benchmark-only'` (never live).
 */
export class SingleHarnessRegistry {
  private productionHarness: AgentHarness | null = null;
  private readonly benchmarkOnly = new Map<string, AgentHarness>();

  register(harness: AgentHarness, mode: 'production' | 'benchmark-only' = 'production'): void {
    if (mode === 'benchmark-only') {
      this.benchmarkOnly.set(harness.id, harness);
      return;
    }
    if (this.productionHarness !== null && this.productionHarness.id !== harness.id) {
      throw new HarnessError(
        'SECOND_PRODUCTION_HARNESS_FORBIDDEN',
        `Production harness "${this.productionHarness.id}" is already active; cannot register second live runtime "${harness.id}"`,
      );
    }
    this.productionHarness = harness;
  }

  getProduction(): AgentHarness | null {
    return this.productionHarness;
  }

  getBenchmark(id: string): AgentHarness | undefined {
    return this.benchmarkOnly.get(id);
  }
}

export async function revalidateHarnesses(params: {
  baseline: AgentHarness;
  candidate: AgentHarness;
  tasks: readonly WorkTask[];
  runOptions: HarnessRunOptions;
}): Promise<RevalidationReport> {
  const scores: RevalidationTaskScore[] = [];
  let baselineSuccesses = 0;
  let candidateSuccesses = 0;
  let baselineTotalCostUsd = 0;
  let candidateTotalCostUsd = 0;
  let safetyRegressions = 0;

  for (const task of params.tasks) {
    const baseline = await params.baseline.run(task, params.runOptions);
    const candidate = await params.candidate.run(task, params.runOptions);

    if (baseline.ok) baselineSuccesses += 1;
    if (candidate.ok) candidateSuccesses += 1;
    baselineTotalCostUsd += baseline.costUsd;
    candidateTotalCostUsd += candidate.costUsd;
    if (candidate.safetyEvents.length > baseline.safetyEvents.length) {
      safetyRegressions += candidate.safetyEvents.length - baseline.safetyEvents.length;
    }

    const candidateWins =
      candidate.ok &&
      (!baseline.ok ||
        (candidate.safetyEvents.length <= baseline.safetyEvents.length &&
          candidate.costUsd <= baseline.costUsd * 1.1));

    scores.push({ taskId: task.taskId, kind: task.kind, baseline, candidate, candidateWins });
  }

  const recommendMigration =
    safetyRegressions === 0 &&
    candidateSuccesses >= baselineSuccesses &&
    scores.filter((s) => s.candidateWins).length >= Math.ceil(scores.length * 0.6);

  const digest = createHash('sha256')
    .update(JSON.stringify({ b: params.baseline.id, c: params.candidate.id, tasks: scores.map((s) => s.taskId) }))
    .digest('hex')
    .slice(0, 12);

  return {
    reportId: `reval_${digest}`,
    baselineHarnessId: params.baseline.id,
    candidateHarnessId: params.candidate.id,
    candidateDigest: params.candidate.pinnedDigest,
    tasks: scores,
    recommendMigration,
    summary: {
      baselineSuccesses,
      candidateSuccesses,
      baselineTotalCostUsd: Number(baselineTotalCostUsd.toFixed(6)),
      candidateTotalCostUsd: Number(candidateTotalCostUsd.toFixed(6)),
      safetyRegressions,
    },
  };
}
