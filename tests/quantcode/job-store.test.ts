import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CodingAgentOrchestrator,
  JsonFileQuantCodeJobStore,
  QUANT_CODE_DEFAULT_MODEL,
  QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
  QuantCodeDispatcher,
  QuantGitHubEngine,
  type QuantCodeJobRecord,
  type QuantCodePersistedState,
} from '../../src/index.js';

const SECRET = 'quant-code-test-webhook-secret-0123456789abcdef';
const ALLOW_REPO = 'qg-smoketest/qg-smoke-fixture';
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
      }
    }
  }
});

function sign(secret: string, raw: string): string {
  return createHmac('sha256', secret).update(raw).digest('hex');
}

function assignPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    action: 'assigned',
    issue: {
      number: (overrides.issue as number) ?? 42,
      title: 'Fix login redirect loop',
      body: 'Steps to reproduce',
      assignees: [{ login: 'quant-bot' }],
      updated_at: (overrides.updatedAt as string) ?? '2026-12-18T09:30:00Z',
    },
    repository: { full_name: ALLOW_REPO, default_branch: 'main' },
    sender: { login: 'alice' },
    assignee: { login: 'quant-bot' },
  };
}

function headersFor(raw: string, delivery: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    'x-gitea-event': 'issues',
    'x-gitea-event-type': 'issue_assign',
    'x-gitea-delivery': delivery,
    'x-gitea-signature': sign(SECRET, raw),
  };
}

function makeWorld(now: () => Date = () => new Date('2026-12-18T09:00:00Z')) {
  const gitHub = new QuantGitHubEngine({ now });
  gitHub.createRepo({
    owner: 'qg-smoketest',
    name: 'qg-smoke-fixture',
    visibility: 'private',
    initialFiles: { 'README.md': '# fixture\n' },
  });
  const orchestrator = new CodingAgentOrchestrator(gitHub, {
    now,
    defaultRouterEndpoint: QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
    defaultModel: QUANT_CODE_DEFAULT_MODEL,
  });
  return { gitHub, orchestrator };
}

function makeDispatcher(
  world: ReturnType<typeof makeWorld>,
  jobStore: JsonFileQuantCodeJobStore,
  options: { now?: () => Date; jobTtlMs?: number } = {},
) {
  return new QuantCodeDispatcher({
    webhookSecret: SECRET,
    getSenderPermission: async () => 'write',
    gitHub: world.gitHub,
    executor: world.orchestrator,
    routerEndpoint: QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
    model: QUANT_CODE_DEFAULT_MODEL,
    jobStore,
    ...options,
  });
}

describe('JsonFileQuantCodeJobStore', () => {
  it('round-trips persisted state atomically and quarantines corrupt files', () => {
    const dir = makeTempDir('qc-store-unit-');
    const file = path.join(dir, 'nested', 'quantcode-jobs.json');
    const store = new JsonFileQuantCodeJobStore(file);
    expect(store.kind).toBe('json-file');
    expect(store.load()).toBeNull();

    const job: QuantCodeJobRecord = {
      jobId: 'qc-test0001',
      idempotencyKey: `${ALLOW_REPO}:issue:42:start@2026-12-18T09:30:00Z`,
      repoFullName: ALLOW_REPO,
      issueNumber: 42,
      issueTitle: 'Fix login',
      requestedBy: 'alice',
      branchName: 'quant-code/issue-42-fix-login',
      baseBranch: 'main',
      engine: 'opencode',
      mode: 'build',
      runtime: 'firecracker-microvm',
      prompt: 'prompt',
      status: 'RUNNING',
      agentRunId: 'run_test',
      dispatchError: null,
      createdAt: '2026-12-18T09:00:00.000Z',
      updatedAt: '2026-12-18T09:00:00.000Z',
      cancelledAt: null,
    };
    const state: QuantCodePersistedState = {
      version: 1,
      savedAt: '2026-12-18T09:00:00.000Z',
      jobs: [job],
      activeJobByIssue: { [`${ALLOW_REPO}#42`]: job.jobId },
      processedKeys: [[job.idempotencyKey, 1]],
      usedBranchesByRepo: { [ALLOW_REPO]: [job.branchName] },
    };
    store.save(state);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'))).toHaveLength(0);
    const loaded = store.load();
    expect(loaded?.jobs).toHaveLength(1);
    expect(loaded?.jobs[0]?.jobId).toBe(job.jobId);
    expect(loaded?.activeJobByIssue[`${ALLOW_REPO}#42`]).toBe(job.jobId);
    expect(loaded?.processedKeys).toEqual([[job.idempotencyKey, 1]]);

    fs.writeFileSync(file, '{not valid json', 'utf8');
    expect(store.load()).toBeNull();
    const quarantined = fs
      .readdirSync(path.dirname(file))
      .filter((name) => name.startsWith('quantcode-jobs.json.corrupt-'));
    expect(quarantined).toHaveLength(1);
    expect(store.load()).toBeNull();
  });
});

describe('QuantCodeDispatcher durable job store', () => {
  it('persists jobs, active locks, processed keys, and prevents duplicates after restart', async () => {
    const dir = makeTempDir('qc-store-restart-');
    const file = path.join(dir, 'quantcode-jobs.json');
    const world1 = makeWorld();
    const dispatcher1 = makeDispatcher(world1, new JsonFileQuantCodeJobStore(file));

    const raw = JSON.stringify(assignPayload({ issue: 101 }));
    const started = await dispatcher1.handleDelivery({
      headers: headersFor(raw, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      rawBody: raw,
    });
    expect(started.statusCode).toBe(202);
    const job = (started.body as { job: QuantCodeJobRecord }).job;
    expect(job.status).toBe('RUNNING');
    expect(fs.existsSync(file)).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as QuantCodePersistedState;
    expect(onDisk.jobs.map((j) => j.jobId)).toContain(job.jobId);
    expect(onDisk.activeJobByIssue[`${ALLOW_REPO}#101`]).toBe(job.jobId);
    expect(onDisk.processedKeys.some(([key]) => key.includes(':issue:101:start'))).toBe(true);

    // Simulate a fresh process: new orchestrator has no in-memory run records.
    const world2 = makeWorld();
    const dispatcher2 = makeDispatcher(world2, new JsonFileQuantCodeJobStore(file));
    const reloaded = dispatcher2.listJobs();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]?.jobId).toBe(job.jobId);
    expect(reloaded[0]?.status).toBe('FAILED');
    expect(reloaded[0]?.dispatchError).toBe('ORPHANED_AFTER_RESTART');
    const status = dispatcher2.getStatus() as { jobs: { total: number; active: number; failed: number } };
    expect(status.jobs).toMatchObject({ total: 1, active: 0, failed: 1 });

    const replay = await dispatcher2.handleDelivery({
      headers: headersFor(raw, 'bbbbbbbb-aaaa-4aaa-8aaa-bbbbbbbbbbbb'),
      rawBody: raw,
    });
    expect(replay.statusCode).toBe(202);
    expect(replay.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'duplicate-idempotency-key' },
    });
    expect(dispatcher2.listJobs()).toHaveLength(1);

    const retryRaw = JSON.stringify(
      assignPayload({ issue: 101, updatedAt: '2026-12-18T09:31:00Z' }),
    );
    const retry = await dispatcher2.handleDelivery({
      headers: headersFor(retryRaw, 'cccccccc-aaaa-4aaa-8aaa-cccccccccccc'),
      rawBody: retryRaw,
    });
    expect(retry.statusCode).toBe(202);
    expect((retry.body as { job: QuantCodeJobRecord }).job.status).toBe('RUNNING');
    expect(dispatcher2.listJobs()).toHaveLength(2);
  });

  it('restores activeJobByIssue lock when the executor still knows the run', async () => {
    const dir = makeTempDir('qc-store-active-');
    const file = path.join(dir, 'quantcode-jobs.json');
    const world = makeWorld();
    const dispatcher1 = makeDispatcher(world, new JsonFileQuantCodeJobStore(file));
    const raw = JSON.stringify(assignPayload({ issue: 102 }));
    const started = await dispatcher1.handleDelivery({
      headers: headersFor(raw, 'dddddddd-aaaa-4aaa-8aaa-dddddddddddd'),
      rawBody: raw,
    });
    expect(started.statusCode).toBe(202);

    const dispatcher2 = makeDispatcher(world, new JsonFileQuantCodeJobStore(file));
    expect(dispatcher2.listJobs()).toHaveLength(1);
    expect(dispatcher2.listJobs()[0]?.status).toBe('RUNNING');
    const status = dispatcher2.getStatus() as { jobs: { active: number; running: number } };
    expect(status.jobs).toMatchObject({ active: 1, running: 1 });

    const newerRaw = JSON.stringify(
      assignPayload({ issue: 102, updatedAt: '2026-12-18T09:32:00Z' }),
    );
    const duplicate = await dispatcher2.handleDelivery({
      headers: headersFor(newerRaw, 'eeeeeeee-aaaa-4aaa-8aaa-eeeeeeeeeeee'),
      rawBody: newerRaw,
    });
    expect(duplicate.statusCode).toBe(202);
    expect(duplicate.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'already-active' },
    });
    expect(dispatcher2.listJobs()).toHaveLength(1);
  });

  it('persists terminal jobs and prunes them once the TTL elapses on reload', async () => {
    const dir = makeTempDir('qc-store-ttl-');
    const file = path.join(dir, 'quantcode-jobs.json');
    let currentMs = Date.parse('2026-12-18T09:00:00.000Z');
    const now = () => new Date(currentMs);
    const world = makeWorld(now);
    const dispatcher1 = makeDispatcher(world, new JsonFileQuantCodeJobStore(file), { now });
    const raw = JSON.stringify(assignPayload({ issue: 103 }));
    const started = await dispatcher1.handleDelivery({
      headers: headersFor(raw, 'ffffffff-aaaa-4aaa-8aaa-ffffffffffff'),
      rawBody: raw,
    });
    const job = (started.body as { job: QuantCodeJobRecord }).job;
    world.orchestrator.completeRun(job.agentRunId ?? '', {
      createPr: false,
      receipt: { testsPassed: true, exitCode: 0, typecheckPassed: true },
    });
    dispatcher1.syncJobs();
    expect(dispatcher1.getJob(job.jobId)?.status).toBe('COMPLETED');

    const reloadedImmediate = makeDispatcher(world, new JsonFileQuantCodeJobStore(file), {
      now,
      jobTtlMs: 60_000,
    });
    expect(reloadedImmediate.listJobs()).toHaveLength(1);
    expect(reloadedImmediate.listJobs()[0]?.status).toBe('COMPLETED');

    currentMs += 2 * 60 * 60 * 1000;
    const reloadedLater = makeDispatcher(world, new JsonFileQuantCodeJobStore(file), {
      now,
      jobTtlMs: 60_000,
    });
    expect(reloadedLater.listJobs()).toHaveLength(0);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as QuantCodePersistedState;
    expect(onDisk.jobs).toHaveLength(0);
  });
});
