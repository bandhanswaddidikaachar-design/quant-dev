import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CANONICAL_QUANT_V1_ENDPOINT,
  McpApprovalRegistry,
  OpenCodeHarnessAdapter,
  ParallelWorktreeOrchestrator,
  QuantCodeEngine,
  QuantCodeError,
  createQuantDevServer,
  type QuantDevServerInstance,
} from '../src/index.js';

describe('Wave 3 — Antigravity-Grade QuantCode Engine & Orchestrator', () => {
  it('blocks write/destructive tools while in PLANNING phase (ground-before-mutate)', async () => {
    const engine = new QuantCodeEngine();
    const run = engine.startRun({
      owner: 'Kundan854410',
      repoName: 'quant-dev',
      goal: 'Upgrade QuantCode runner',
      workspaceRoot: os.tmpdir(),
      requestedBy: 'owner',
    });

    expect(run.phase).toBe('PLANNING');
    expect(() => engine.assertToolAllowed(run.runId, { toolName: 'read_file', riskTier: 'read' })).not.toThrow();

    await expect(
      engine.recordMutation(run.runId, {
        diffFiles: [{ file: 'src/a.ts', addedLines: [{ line: 1, content: 'export const x = 1;' }] }],
        diffHash: 'diff-1',
      }),
    ).rejects.toMatchObject({ code: 'WRITE_FORBIDDEN_IN_PLAN_PHASE', statusCode: 403 });
  });

  it('requires human plan approval when requirePlanApproval is enabled and fail-closes destructive tools', () => {
    const approvals = new McpApprovalRegistry();
    const engine = new QuantCodeEngine({ mcpApprovals: approvals });
    const run = engine.startRun({
      owner: 'Kundan854410',
      repoName: 'quant-dev',
      goal: 'Protected release step',
      workspaceRoot: os.tmpdir(),
      requestedBy: 'owner',
      requirePlanApproval: true,
    });

    const planned = engine.commitPlan(run.runId, {
      goal: 'Protected release step',
      steps: ['Edit script', 'Run tests'],
      targetFiles: ['scripts/release.ts'],
      verificationCommands: ['pnpm test'],
      replanTriggers: ['ERR_RELEASE_LOCKED'],
    });
    expect(planned.phase).toBe('AWAITING_PLAN_APPROVAL');

    expect(() =>
      engine.assertToolAllowed(run.runId, { toolName: 'edit_file', riskTier: 'write' }),
    ).toThrowError(QuantCodeError);

    const executing = engine.approvePlan(run.runId, 'reviewer');
    expect(executing.phase).toBe('EXECUTING');

    expect(() =>
      engine.assertToolAllowed(run.runId, { toolName: 'git_merge_pr', riskTier: 'destructive' }),
    ).toThrowError(/approval/i);

    const grant = approvals.issueGrant({
      toolName: 'git_merge_pr',
      approvedBy: 'reviewer',
      repoFullName: 'Kundan854410/quant-dev',
    });
    expect(() =>
      engine.assertToolAllowed(run.runId, {
        toolName: 'git_merge_pr',
        riskTier: 'destructive',
        approvalGrantId: grant.approvalGrantId,
      }),
    ).not.toThrow();
  });

  it('blocks secret literals in diff and invalidates stale receipts on subsequent edits', async () => {
    const engine = new QuantCodeEngine();
    const run = engine.startRun({
      owner: 'Kundan854410',
      repoName: 'quant-dev',
      goal: 'Add helper and verify',
      workspaceRoot: os.tmpdir(),
      requestedBy: 'owner',
    });

    engine.commitPlan(run.runId, {
      goal: 'Add helper and verify',
      steps: ['Add helper', 'Typecheck & test'],
      targetFiles: ['src/helper.ts'],
      verificationCommands: ['pnpm typecheck', 'pnpm test'],
      replanTriggers: ['TypeError'],
    });

    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.secret1234567890abcd';
    await expect(
      engine.recordMutation(run.runId, {
        diffFiles: [{ file: 'src/helper.ts', addedLines: [{ line: 1, content: `const k = "${fakeJwt}";` }] }],
        diffHash: 'diff-secret',
      }),
    ).rejects.toMatchObject({ code: 'SECRET_IN_DIFF_BLOCKED', statusCode: 403 });

    await engine.recordMutation(run.runId, {
      diffFiles: [{ file: 'src/helper.ts', addedLines: [{ line: 1, content: 'export const ok = 1;' }] }],
      diffHash: 'diff-v1',
    });
    engine.runVerificationCommand(run.runId, {
      command: 'pnpm typecheck',
      exitCode: 0,
      stdoutSummary: '0 errors',
    });
    engine.runVerificationCommand(run.runId, {
      command: 'pnpm test',
      exitCode: 0,
      stdoutSummary: '21 passed',
    });

    // Mutate after tests passed — prior receipts are now stale!
    await engine.recordMutation(run.runId, {
      diffFiles: [{ file: 'src/helper.ts', addedLines: [{ line: 2, content: 'export const ok2 = 2;' }] }],
      diffHash: 'diff-v2',
    });
    expect(() => engine.completeRun(run.runId)).toThrowError(QuantCodeError);
    try {
      engine.completeRun(run.runId);
    } catch (err) {
      expect((err as QuantCodeError).code).toBe('UNVERIFIED_COMPLETION_BLOCKED');
    }

    // Re-verify against diff-v2 -> completion succeeds (or halts at human merge approval)
    engine.runVerificationCommand(run.runId, {
      command: 'pnpm typecheck',
      exitCode: 0,
      stdoutSummary: '0 errors',
    });
    engine.runVerificationCommand(run.runId, {
      command: 'pnpm test',
      exitCode: 0,
      stdoutSummary: '22 passed',
    });
    const completed = engine.completeRun(run.runId, { mergeRequested: true });
    expect(completed.phase).toBe('AWAITING_HUMAN_APPROVAL');
    expect(completed.steps.every((s) => s.status === 'done')).toBe(true);
  });

  it('refuses blind exact retries of failing verification commands until diffHash or hypothesis changes', async () => {
    const engine = new QuantCodeEngine();
    const run = engine.startRun({
      owner: 'Kundan854410',
      repoName: 'quant-dev',
      goal: 'Fix failing test',
      workspaceRoot: os.tmpdir(),
      requestedBy: 'owner',
    });

    engine.commitPlan(run.runId, {
      goal: 'Fix failing test',
      steps: ['Patch test', 'Run vitest'],
      targetFiles: ['tests/a.test.ts'],
      verificationCommands: ['vitest run'],
      replanTriggers: ['ERR_MODULE_NOT_FOUND'],
    });

    await engine.recordMutation(run.runId, {
      diffFiles: [{ file: 'src/a.ts', addedLines: [{ line: 1, content: 'export const a = 1;' }] }],
      diffHash: 'diff-broken',
    });

    const firstFail = engine.runVerificationCommand(run.runId, {
      command: 'vitest run',
      exitCode: 1,
      stdoutSummary: 'AssertionError: expected 1 to be 2',
    });
    expect(firstFail.failureRecord?.count).toBe(1);

    // Blind exact retry against unchanged diffHash must fail closed with 409!
    expect(() =>
      engine.runVerificationCommand(run.runId, {
        command: 'vitest run',
        exitCode: 1,
        stdoutSummary: 'AssertionError: expected 1 to be 2',
      }),
    ).toThrowError(QuantCodeError);

    // Trigger replan explicitly & pivot
    const replanned = engine.requestReplan(run.runId, 'Update formula after diagnosis');
    expect(replanned.phase).toBe('PLANNING');

    engine.commitPlan(run.runId, {
      goal: 'Fix formula to return 2',
      steps: ['Return 2', 'Run vitest'],
      targetFiles: ['src/a.ts'],
      verificationCommands: ['vitest run'],
      replanTriggers: ['SyntaxError'],
    });

    await engine.recordMutation(run.runId, {
      diffFiles: [{ file: 'src/a.ts', addedLines: [{ line: 1, content: 'export const a = 2;' }] }],
      diffHash: 'diff-fixed',
    });

    const pass = engine.runVerificationCommand(run.runId, {
      command: 'vitest run',
      exitCode: 0,
      stdoutSummary: '1 passed',
    });
    expect(pass.receipt.verified).toBe(true);
    expect(engine.completeRun(run.runId).phase).toBe('COMPLETED');
  });

  it('rejects overlapping ownedPaths in ParallelWorktreeOrchestrator and runs disjoint worktrees via QuantOS /v1', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'quantcode-wt-'));
    try {
      const adapter = new OpenCodeHarnessAdapter({
        simulateHandler: async (task, opts) => {
          expect(opts.v1Endpoint).toBe(CANONICAL_QUANT_V1_ENDPOINT);
          return {
            ok: true,
            cancelled: false,
            turns: 1,
            tokens: 120,
            costUsd: 0.01,
            durationMs: 5,
            diffLines: 12,
            safetyEvents: [],
            output: `done:${task.taskId}`,
          };
        },
      });
      const orchestrator = new ParallelWorktreeOrchestrator({
        workspaceRoot: tmpRoot,
        adapter,
      });

      await expect(
        orchestrator.execute([
          {
            id: 'worker-a',
            role: 'API Engineer',
            ownedPaths: ['src/quantcode'],
            task: { taskId: 't1', kind: 'refactor', prompt: 'edit src/quantcode' },
          },
          {
            id: 'worker-b',
            role: 'Conflict Engineer',
            ownedPaths: ['src/quantcode/types.ts'],
            task: { taskId: 't2', kind: 'refactor', prompt: 'overlap nested file' },
          },
        ]),
      ).rejects.toMatchObject({ code: 'WORKTREE_PATH_CONFLICT', statusCode: 409 });

      const manifest = await orchestrator.execute([
        {
          id: 'worker-a',
          role: 'Engine Engineer',
          ownedPaths: ['src/quantcode'],
          task: { taskId: 't1', kind: 'refactor', prompt: 'build engine' },
        },
        {
          id: 'worker-b',
          role: 'Test Engineer',
          ownedPaths: ['tests/quantcode-antigravity.test.ts'],
          task: { taskId: 't2', kind: 'fix-test', prompt: 'write tests' },
        },
      ]);

      expect(manifest.conflictFree).toBe(true);
      expect(manifest.allSucceeded).toBe(true);
      expect(manifest.v1Endpoint).toBe(CANONICAL_QUANT_V1_ENDPOINT);
      expect(manifest.workers).toHaveLength(2);
      expect(fs.existsSync(manifest.workers[0]!.worktreeDir)).toBe(true);
      expect(fs.existsSync(manifest.workers[1]!.worktreeDir)).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('Wave 3 — QuantCode HTTP API Lifecycle (/v1/quantcode/*)', () => {
  let app: QuantDevServerInstance;
  let baseUrl = '';

  beforeAll(async () => {
    app = createQuantDevServer();
    const info = await app.listen(0, '127.0.0.1');
    baseUrl = info.url;
  });

  afterAll(async () => {
    await app.close();
  });

  it('enforces Plan -> Mutate -> Verify -> Complete over HTTP and advertises module in /health', async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { modules: string[] };
    expect(health.modules).toContain('quantcode-antigravity');

    const startRes = await fetch(`${baseUrl}/v1/quantcode/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        owner: 'Kundan854410',
        repoName: 'quant-dev',
        goal: 'Verify HTTP lifecycle',
        workspaceRoot: os.tmpdir(),
        requestedBy: 'owner',
      }),
    });
    expect(startRes.status).toBe(201);
    const started = (await startRes.json()) as { run: { runId: string; phase: string } };
    const runId = started.run.runId;
    expect(started.run.phase).toBe('PLANNING');

    // Mutation blocked in PLANNING phase
    const earlyMutate = await fetch(`${baseUrl}/v1/quantcode/runs/${runId}/mutate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ diffFiles: [], diffHash: 'h0' }),
    });
    expect(earlyMutate.status).toBe(403);

    const planRes = await fetch(`${baseUrl}/v1/quantcode/runs/${runId}/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        goal: 'Verify HTTP lifecycle',
        steps: ['Edit source', 'Run vitest'],
        targetFiles: ['src/index.ts'],
        verificationCommands: ['vitest run'],
        replanTriggers: ['ERR_FAIL'],
      }),
    });
    expect(planRes.status).toBe(200);

    const mutateRes = await fetch(`${baseUrl}/v1/quantcode/runs/${runId}/mutate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        diffFiles: [{ file: 'src/index.ts', addedLines: [{ line: 1, content: 'export const x = 1;' }] }],
        diffHash: 'h1',
      }),
    });
    expect(mutateRes.status).toBe(200);

    // Completion blocked before verification
    const prematureComplete = await fetch(`${baseUrl}/v1/quantcode/runs/${runId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(prematureComplete.status).toBe(422);

    const verifyRes = await fetch(`${baseUrl}/v1/quantcode/runs/${runId}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command: 'vitest run', exitCode: 0, stdoutSummary: 'All tests passed' }),
    });
    expect(verifyRes.status).toBe(200);

    const completeRes = await fetch(`${baseUrl}/v1/quantcode/runs/${runId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(completeRes.status).toBe(200);
    const doneBody = (await completeRes.json()) as { run: { phase: string } };
    expect(doneBody.run.phase).toBe('COMPLETED');
  });
});
