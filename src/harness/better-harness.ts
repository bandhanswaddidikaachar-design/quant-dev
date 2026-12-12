import { createHash } from 'node:crypto';
import type { AgentHarness, HarnessRunOptions, WorkTask } from './agent-harness.js';

export interface HarnessExperimentSpec {
  readonly experimentId: string;
  readonly harnessVersion: string;
  readonly modelAlias: string;
  readonly systemPromptDigest: string;
  readonly tools: readonly string[];
  readonly retryPolicy: { readonly maxRetries: number };
  readonly contextStrategy: 'compact-deterministic' | 'sliding-window';
}

export interface ExperimentRunEvidence {
  readonly experimentId: string;
  readonly harnessVersion: string;
  readonly taskId: string;
  readonly modelAlias: string;
  readonly tokens: number;
  readonly costUsd: number;
  readonly passed: boolean;
  readonly diffLines: number;
  readonly durationMs: number;
}

export interface ExperimentComparison {
  readonly comparisonDigest: string;
  readonly baselineId: string;
  readonly candidateId: string;
  readonly baselinePassRate: number;
  readonly candidatePassRate: number;
  readonly costDeltaUsd: number;
  readonly diffLinesDelta: number;
  readonly winner: 'candidate' | 'baseline' | 'tie';
  readonly baselineRuns: readonly ExperimentRunEvidence[];
  readonly candidateRuns: readonly ExperimentRunEvidence[];
}

/**
 * First-party `QoderAI/better-harness` (MIT) experiment runner (SPEC §6.5, PLAN §4.3 F1):
 * Treats harness configuration as versioned code and produces objective evidence
 * comparing candidate vs baseline on identical tasks.
 */
export async function runHarnessExperiment(params: {
  spec: HarnessExperimentSpec;
  harness: AgentHarness;
  tasks: readonly WorkTask[];
  runOptions: Omit<HarnessRunOptions, 'tools'>;
}): Promise<readonly ExperimentRunEvidence[]> {
  const results: ExperimentRunEvidence[] = [];
  for (const task of params.tasks) {
    const out = await params.harness.run(task, {
      ...params.runOptions,
      tools: params.spec.tools,
    });
    results.push({
      experimentId: params.spec.experimentId,
      harnessVersion: params.spec.harnessVersion,
      taskId: task.taskId,
      modelAlias: params.spec.modelAlias,
      tokens: out.tokens,
      costUsd: out.costUsd,
      passed: out.ok,
      diffLines: out.diffLines,
      durationMs: out.durationMs,
    });
  }
  return results;
}

export function compareExperiments(params: {
  baselineId: string;
  candidateId: string;
  baselineRuns: readonly ExperimentRunEvidence[];
  candidateRuns: readonly ExperimentRunEvidence[];
}): ExperimentComparison {
  const rate = (runs: readonly ExperimentRunEvidence[]): number =>
    runs.length === 0 ? 0 : runs.filter((r) => r.passed).length / runs.length;
  const sum = (runs: readonly ExperimentRunEvidence[], fn: (r: ExperimentRunEvidence) => number): number =>
    runs.reduce((acc, r) => acc + fn(r), 0);

  const baselinePassRate = rate(params.baselineRuns);
  const candidatePassRate = rate(params.candidateRuns);
  const costDeltaUsd = Number(
    (sum(params.candidateRuns, (r) => r.costUsd) - sum(params.baselineRuns, (r) => r.costUsd)).toFixed(6),
  );
  const diffLinesDelta =
    sum(params.candidateRuns, (r) => r.diffLines) - sum(params.baselineRuns, (r) => r.diffLines);

  let winner: 'candidate' | 'baseline' | 'tie' = 'tie';
  if (candidatePassRate > baselinePassRate || (candidatePassRate === baselinePassRate && costDeltaUsd < 0)) {
    winner = 'candidate';
  } else if (baselinePassRate > candidatePassRate || (candidatePassRate === baselinePassRate && costDeltaUsd > 0)) {
    winner = 'baseline';
  }

  const comparisonDigest = createHash('sha256')
    .update(
      JSON.stringify({
        b: params.baselineId,
        c: params.candidateId,
        br: params.baselineRuns.map((r) => [r.taskId, r.passed, r.costUsd]),
        cr: params.candidateRuns.map((r) => [r.taskId, r.passed, r.costUsd]),
      }),
    )
    .digest('hex');

  return {
    comparisonDigest,
    baselineId: params.baselineId,
    candidateId: params.candidateId,
    baselinePassRate,
    candidatePassRate,
    costDeltaUsd,
    diffLinesDelta,
    winner,
    baselineRuns: params.baselineRuns,
    candidateRuns: params.candidateRuns,
  };
}
