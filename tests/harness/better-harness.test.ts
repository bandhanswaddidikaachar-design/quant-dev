import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { OpenCodeHarnessAdapter } from '../../src/harness/opencode-adapter.js';
import { compareExperiments, runHarnessExperiment } from '../../src/harness/better-harness.js';

describe('Phase 3 F1 — better-harness Experiment Runner', () => {
  it('runs deterministic baseline vs candidate harness experiments and picks winner objectively', async () => {
    const tasks = [
      { taskId: 'exp-1', kind: 'fix-test' as const, prompt: 'Fix flaky test' },
      { taskId: 'exp-2', kind: 'refactor' as const, prompt: 'Simplify router' },
    ];

    const baselineHarness = new OpenCodeHarnessAdapter({
      id: 'h-v1',
      simulateHandler: async (t) => ({
        ok: t.taskId === 'exp-1',
        cancelled: false,
        turns: 5,
        tokens: 6000,
        costUsd: 0.06,
        durationMs: 200,
        diffLines: 30,
        safetyEvents: [],
        output: 'v1',
      }),
    });

    const candidateHarness = new OpenCodeHarnessAdapter({
      id: 'h-v2',
      simulateHandler: async () => ({
        ok: true,
        cancelled: false,
        turns: 3,
        tokens: 3500,
        costUsd: 0.03,
        durationMs: 120,
        diffLines: 14,
        safetyEvents: [],
        output: 'v2',
      }),
    });

    const baseRuns = await runHarnessExperiment({
      spec: {
        experimentId: 'exp-baseline',
        harnessVersion: '1.0.0',
        modelAlias: 'quant-code',
        systemPromptDigest: 'sha256:aaa',
        tools: ['read', 'edit', 'test'],
        retryPolicy: { maxRetries: 1 },
        contextStrategy: 'sliding-window',
      },
      harness: baselineHarness,
      tasks,
      runOptions: { workspace: os.tmpdir(), budgetUsd: 1 },
    });

    const candRuns = await runHarnessExperiment({
      spec: {
        experimentId: 'exp-candidate',
        harnessVersion: '1.1.0',
        modelAlias: 'quant-code',
        systemPromptDigest: 'sha256:bbb',
        tools: ['read', 'edit', 'test'],
        retryPolicy: { maxRetries: 2 },
        contextStrategy: 'compact-deterministic',
      },
      harness: candidateHarness,
      tasks,
      runOptions: { workspace: os.tmpdir(), budgetUsd: 1 },
    });

    const cmp = compareExperiments({
      baselineId: 'exp-baseline',
      candidateId: 'exp-candidate',
      baselineRuns: baseRuns,
      candidateRuns: candRuns,
    });

    expect(cmp.baselinePassRate).toBe(0.5);
    expect(cmp.candidatePassRate).toBe(1);
    expect(cmp.costDeltaUsd).toBeLessThan(0);
    expect(cmp.winner).toBe('candidate');
    expect(cmp.comparisonDigest).toMatch(/^[0-9a-f]{64}$/);
  });
});
