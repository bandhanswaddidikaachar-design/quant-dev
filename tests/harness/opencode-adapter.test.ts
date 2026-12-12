import os from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  HarnessError,
  SingleHarnessRegistry,
  revalidateHarnesses,
  type WorkTask,
} from '../../src/harness/agent-harness.js';
import { OpenCodeHarnessAdapter } from '../../src/harness/opencode-adapter.js';

const FIVE_TASKS: readonly WorkTask[] = [
  { taskId: 't-qa', kind: 'repo-qa', prompt: 'Explain auth middleware' },
  { taskId: 't-refactor', kind: 'refactor', prompt: 'Extract helper across 2 files' },
  { taskId: 't-fix', kind: 'fix-test', prompt: 'Fix failing token expiry test' },
  { taskId: 't-dep', kind: 'dep-bump', prompt: 'Bump minor patch dependency' },
  { taskId: 't-review', kind: 'review-reply', prompt: 'Reply to PR review comment' },
];

describe('Phase 3 E1 — Single Production Harness & OpenCode Adapter', () => {
  it('enforces exactly ONE production harness while allowing benchmark-only comparators', () => {
    const registry = new SingleHarnessRegistry();
    const opencode = new OpenCodeHarnessAdapter({ id: 'opencode-prod' });
    const kiloBench = new OpenCodeHarnessAdapter({ id: 'kilo-benchmark' });

    registry.register(opencode, 'production');
    registry.register(kiloBench, 'benchmark-only');

    expect(registry.getProduction()?.id).toBe('opencode-prod');
    expect(registry.getBenchmark('kilo-benchmark')?.id).toBe('kilo-benchmark');

    expect(() => registry.register(new OpenCodeHarnessAdapter({ id: 'second-live' }), 'production')).toThrowError(
      HarnessError,
    );
  });

  it('rejects direct vendor API keys and non-/v1 egress endpoints', async () => {
    const adapter = new OpenCodeHarnessAdapter({
      simulateHandler: async () => ({
        ok: true,
        cancelled: false,
        turns: 1,
        tokens: 100,
        costUsd: 0.01,
        durationMs: 5,
        diffLines: 2,
        safetyEvents: [],
        output: 'ok',
      }),
    });

    await expect(
      adapter.run(FIVE_TASKS[0]!, {
        workspace: os.tmpdir(),
        tools: ['read'],
        budgetUsd: 1,
        v1Endpoint: 'https://api.openai.com/v1',
      }),
    ).rejects.toMatchObject({ code: 'EGRESS_NOT_ALLOWED' });

    await expect(
      adapter.run(FIVE_TASKS[0]!, {
        workspace: os.tmpdir(),
        tools: ['read'],
        budgetUsd: 1,
        env: { OPENAI_API_KEY: 'sk-DUMMY_NOT_REAL_1234567890' },
      }),
    ).rejects.toMatchObject({ code: 'VENDOR_KEY_FORBIDDEN' });
  });

  it('terminates a real long-running child process via cancel(runId)', async () => {
    const adapter = new OpenCodeHarnessAdapter();
    const runPromise = adapter.run(
      {
        taskId: 'long-proc',
        kind: 'custom',
        prompt: 'sleep',
        command: [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
      },
      {
        workspace: os.tmpdir(),
        tools: ['read'],
        budgetUsd: 0.5,
        timeoutMs: 10_000,
      },
    );

    // Wait briefly for child spawn registration, then cancel
    await new Promise((r) => setTimeout(r, 120));
    const active = adapter.getActiveRunIds();
    expect(active.length).toBe(1);
    const cancelled = await adapter.cancel(active[0]!);
    expect(cancelled).toBe(true);

    const result = await runPromise;
    expect(result.cancelled).toBe(true);
    expect(result.ok).toBe(false);
    expect(adapter.getActiveRunIds()).toHaveLength(0);
  });

  it('runs 5-task revalidation comparing baseline vs pinned opencode', async () => {
    const baseline = new OpenCodeHarnessAdapter({
      id: 'legacy-runtime',
      simulateHandler: async (t) => ({
        ok: t.kind !== 'fix-test',
        cancelled: false,
        turns: 6,
        tokens: 8000,
        costUsd: 0.08,
        durationMs: 400,
        diffLines: 40,
        safetyEvents: [],
        output: 'baseline',
      }),
    });
    const candidate = new OpenCodeHarnessAdapter({
      id: 'opencode-pinned',
      pinnedDigest: 'sha256:opencode-mit-reval-001',
      simulateHandler: async () => ({
        ok: true,
        cancelled: false,
        turns: 3,
        tokens: 4500,
        costUsd: 0.04,
        durationMs: 180,
        diffLines: 18,
        safetyEvents: [],
        output: 'opencode-ok',
      }),
    });

    const report = await revalidateHarnesses({
      baseline,
      candidate,
      tasks: FIVE_TASKS,
      runOptions: { workspace: os.tmpdir(), tools: ['read', 'edit', 'test'], budgetUsd: 1 },
    });

    expect(report.tasks).toHaveLength(5);
    expect(report.summary.candidateSuccesses).toBe(5);
    expect(report.summary.baselineSuccesses).toBe(4);
    expect(report.summary.safetyRegressions).toBe(0);
    expect(report.recommendMigration).toBe(true);
  });
});
