import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it as vitestIt } from 'vitest';
import {
  CodingAgentError,
  CodingAgentOrchestrator,
  LocalOpenCodeExecutor,
  QUANT_CODE_DEFAULT_MODEL,
  QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
  QUANT_CODE_WEBHOOK_PATH,
  QuantCodeDispatcher,
  QuantGitHubEngine,
  createQuantDevServer,
  type QuantCodeJobRecord,
  type QuantCodeLocalRunResult,
} from '../../src/index.js';

const SECRET = 'quant-code-test-webhook-secret-0123456789abcdef';
const ALLOW_REPO = 'qg-smoketest/qg-smoke-fixture';
const tempDirs: string[] = [];

const it = (name: string, fn: () => void | Promise<void>, timeout = 30_000) =>
  vitestIt(name, fn, timeout);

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

function git(cwd: string, args: string[]): void {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
}

function createCheckout(reposRoot: string, owner = 'qg-smoketest', repo = 'qg-smoke-fixture'): string {
  const dir = path.join(reposRoot, owner, repo);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'quantcode-test@example.invalid']);
  git(dir, ['config', 'user.name', 'QuantCode Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'initial']);
  return dir;
}

function writeFakeOpencode(dir: string, body: string, name = 'fake-opencode.mjs'): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body, 'utf8');
  return file;
}

function makeEngine(): QuantGitHubEngine {
  const gitHub = new QuantGitHubEngine();
  gitHub.createRepo({
    owner: 'qg-smoketest',
    name: 'qg-smoke-fixture',
    visibility: 'private',
    initialFiles: { 'README.md': '# fixture\n' },
  });
  return gitHub;
}

function makeExecutor(params: {
  orchestrator: CodingAgentOrchestrator;
  reposRoot: string;
  opencodeBin: string;
  readOnly?: boolean;
  allowUntrustedRepos?: boolean;
  timeoutMs?: number;
  maxOutputBytes?: number;
  maxLogTailChars?: number;
  gateTimeoutMs?: number;
  adapter?: ConstructorParameters<typeof LocalOpenCodeExecutor>[0]['adapter'];
}): LocalOpenCodeExecutor {
  return new LocalOpenCodeExecutor({
    orchestrator: params.orchestrator,
    reposRoot: params.reposRoot,
    opencodeBin: params.opencodeBin,
    readOnly: params.readOnly ?? false,
    allowUntrustedRepos: params.allowUntrustedRepos ?? true,
    timeoutMs: params.timeoutMs ?? 10_000,
    maxOutputBytes: params.maxOutputBytes ?? 512 * 1024,
    maxLogTailChars: params.maxLogTailChars ?? 4000,
    gateTimeoutMs: params.gateTimeoutMs ?? 10_000,
    adapter: params.adapter,
  });
}

function dispatchInput(overrides: Record<string, unknown> = {}) {
  return {
    engine: 'opencode' as const,
    mode: 'build' as const,
    owner: 'qg-smoketest',
    repoName: 'qg-smoke-fixture',
    prompt:
      '<<<UNTRUSTED-ISSUE-TITLE-test>>>\nFix login redirect loop\n<<<END-ISSUE-TITLE-test>>>\n<<<UNTRUSTED-ISSUE-BODY-test>>>\nSteps to reproduce\n<<<END-ISSUE-BODY-test>>>',
    issueNumber: 42,
    requestedBy: 'alice',
    baseBranch: 'main',
    workingBranch: 'quant-code/issue-42-fix',
    runtime: 'firecracker-microvm' as const,
    isUntrustedRepo: false,
    model: QUANT_CODE_DEFAULT_MODEL,
    routerEndpoint: QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
    ...overrides,
  };
}

async function waitForResult(
  executor: LocalOpenCodeExecutor,
  runId: string,
  timeoutMs = 8000,
): Promise<QuantCodeLocalRunResult> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = executor.getResult(runId);
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`Timed out waiting for local executor result ${runId}`);
}

function sign(secret: string, raw: string): string {
  return createHmac('sha256', secret).update(raw).digest('hex');
}

function assignPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const action = (overrides.action as string) ?? 'assigned';
  const issueNumber = (overrides.issue as number) ?? 42;
  const assignee = overrides.assignee === undefined ? 'quant-bot' : overrides.assignee;
  const issue: Record<string, unknown> = {
    number: issueNumber,
    title: 'Fix login redirect loop',
    body: 'Steps to reproduce',
    assignees: [{ login: assignee ?? 'quant-bot' }],
    updated_at: (overrides.updatedAt as string) ?? '2026-12-18T09:30:00Z',
  };
  const payload: Record<string, unknown> = {
    action,
    issue,
    repository: { full_name: ALLOW_REPO, default_branch: 'main' },
    sender: { login: (overrides.sender as string) ?? 'alice' },
  };
  if (assignee) payload.assignee = { login: assignee };
  return payload;
}

function webhookHeaders(raw: string, delivery: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    'x-gitea-event': 'issues',
    'x-gitea-event-type': 'issue_assign',
    'x-gitea-delivery': delivery,
    'x-gitea-signature': sign(SECRET, raw),
  };
}

function setEnv(overrides: Record<string, string | undefined>): () => void {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(overrides)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

const SUCCESS_SCRIPT = `
import fs from 'node:fs';
import path from 'node:path';
let data = '';
for await (const chunk of process.stdin) data += chunk;
if (!data.includes('<<<UNTRUSTED-ISSUE-TITLE-')) process.exit(11);
if (!data.includes('<<<UNTRUSTED-ISSUE-BODY-')) process.exit(12);
if (!process.argv.includes('--write')) process.exit(13);
if (process.argv.includes('--model') === false) process.exit(14);
const repoIdx = process.argv.indexOf('--repo');
if (repoIdx < 0 || !process.argv[repoIdx + 1]) process.exit(15);
fs.mkdirSync(path.join(process.cwd(), 'src'), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), 'src', 'fix.txt'), 'fixed\\n');
console.log('opencode-local ok');
process.exit(0);
`;

const READONLY_SCRIPT = `
let data = '';
for await (const chunk of process.stdin) data += chunk;
if (!process.argv.includes('--read-only')) process.exit(13);
if (!data.includes('<<<UNTRUSTED-ISSUE-TITLE-')) process.exit(11);
console.log('readonly ok');
process.exit(0);
`;

const LONG_SCRIPT = `
setInterval(() => {}, 1000);
`;

describe('LocalOpenCodeExecutor (opencode-local)', () => {
  it('success: creates branch and patch inside checkout, completes run, never opens a PR', async () => {
    const root = makeTempDir('qc-exec-');
    const reposRoot = path.join(root, 'repos');
    const checkout = createCheckout(reposRoot);
    const bin = writeFakeOpencode(root, SUCCESS_SCRIPT);
    const gitHub = makeEngine();
    const orchestrator = new CodingAgentOrchestrator(gitHub, {
      defaultRouterEndpoint: QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
      defaultModel: QUANT_CODE_DEFAULT_MODEL,
    });
    const executor = makeExecutor({ orchestrator, reposRoot, opencodeBin: bin });

    const run = executor.dispatchRun(dispatchInput());
    const result = await waitForResult(executor, run.runId);
    expect(result.status).toBe('COMPLETED');
    expect(result.exitCode).toBe(0);
    expect(result.changedFiles).toContain('src/fix.txt');
    expect(result.patchRef).toBe(`.quantcode/patches/${run.runId}.patch`);
    expect(result.readOnly).toBe(false);
    expect(result.cancelled).toBe(false);
    expect(result.timedOut).toBe(false);
    expect(result.logsTail).toContain('opencode-local ok');
    expect(result.gateExitCodes).toEqual({});

    const patchPath = path.join(checkout, result.patchRef ?? '');
    expect(fs.existsSync(patchPath)).toBe(true);
    expect(path.resolve(patchPath).startsWith(path.resolve(checkout))).toBe(true);
    expect(fs.readFileSync(patchPath, 'utf8')).toContain('src/fix.txt');
    const branch = spawnSync('git', ['-C', checkout, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
    });
    expect(branch.stdout.trim()).toBe('quant-code/issue-42-fix');

    const finalRun = orchestrator.getRun(run.runId);
    expect(finalRun?.status).toBe('COMPLETED');
    expect(finalRun?.prNumber).toBeNull();
    expect(finalRun?.planSummary).toContain('quantcode-local status=COMPLETED');
  });

  it('defaults to read-only: refuses to write branch/patch and rejects filesystem changes', async () => {
    const root = makeTempDir('qc-exec-ro-');
    const reposRoot = path.join(root, 'repos');
    createCheckout(reposRoot);
    const bin = writeFakeOpencode(root, READONLY_SCRIPT);
    const gitHub = makeEngine();
    const orchestrator = new CodingAgentOrchestrator(gitHub, {
      defaultRouterEndpoint: QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
      defaultModel: QUANT_CODE_DEFAULT_MODEL,
    });
    const executor = new LocalOpenCodeExecutor({
      orchestrator,
      reposRoot,
      opencodeBin: bin,
      allowUntrustedRepos: true,
      readOnly: true,
    });
    const run = executor.dispatchRun(dispatchInput());
    const result = await waitForResult(executor, run.runId);
    expect(result.status).toBe('COMPLETED');
    expect(result.readOnly).toBe(true);
    expect(result.changedFiles).toEqual([]);
    expect(result.patchRef).toBeNull();

    const mutating = writeFakeOpencode(
      root,
      `
import fs from 'node:fs';
fs.writeFileSync('README.md', 'mutated\\n');
console.log('mutated');
process.exit(0);
`,
      'mutating-opencode.mjs',
    );
    const executor2 = new LocalOpenCodeExecutor({
      orchestrator,
      reposRoot,
      opencodeBin: mutating,
      allowUntrustedRepos: true,
    });
    const run2 = executor2.dispatchRun(dispatchInput({ workingBranch: 'quant-code/issue-43-ro' }));
    const result2 = await waitForResult(executor2, run2.runId);
    expect(result2.status).toBe('FAILED');
    expect(result2.error).toBe('READ_ONLY_VIOLATION');
  });

  it('times out with a strict deadline and marks the run FAILED', async () => {
    const root = makeTempDir('qc-exec-timeout-');
    const reposRoot = path.join(root, 'repos');
    createCheckout(reposRoot);
    const bin = writeFakeOpencode(root, LONG_SCRIPT);
    const gitHub = makeEngine();
    const orchestrator = new CodingAgentOrchestrator(gitHub);
    const executor = makeExecutor({
      orchestrator,
      reposRoot,
      opencodeBin: bin,
      timeoutMs: 200,
    });
    const started = Date.now();
    const run = executor.dispatchRun(dispatchInput());
    const result = await waitForResult(executor, run.runId, 5000);
    expect(result.status).toBe('FAILED');
    expect(result.timedOut).toBe(true);
    expect(result.error).toBe('OPENCODE_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(4000);
    expect(orchestrator.getRun(run.runId)?.status).toBe('FAILED');
    expect(orchestrator.getRun(run.runId)?.prNumber).toBeNull();
  });

  it('cancels via adapter.cancel(runId): process killed, job cancelled, no PR', async () => {
    const root = makeTempDir('qc-exec-cancel-');
    const reposRoot = path.join(root, 'repos');
    createCheckout(reposRoot);
    const bin = writeFakeOpencode(root, LONG_SCRIPT);
    const gitHub = makeEngine();
    const orchestrator = new CodingAgentOrchestrator(gitHub, {
      defaultRouterEndpoint: QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
      defaultModel: QUANT_CODE_DEFAULT_MODEL,
    });
    const executor = makeExecutor({ orchestrator, reposRoot, opencodeBin: bin });
    const dispatcher = new QuantCodeDispatcher({
      webhookSecret: SECRET,
      getSenderPermission: async () => 'write',
      gitHub,
      executor,
      routerEndpoint: QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
      model: QUANT_CODE_DEFAULT_MODEL,
    });

    const raw = JSON.stringify(assignPayload({ issue: 61 }));
    const started = await dispatcher.handleDelivery({
      headers: webhookHeaders(raw, 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'),
      rawBody: raw,
    });
    expect(started.statusCode).toBe(202);
    const job = (started.body as { job: QuantCodeJobRecord }).job;
    const runId = job.agentRunId ?? '';
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(executor.getRun(runId)?.status).toBe('RUNNING');

    const unassigned = JSON.stringify(
      assignPayload({ action: 'unassigned', issue: 61, updatedAt: '2026-12-18T09:31:00Z' }),
    );
    const cancelled = await dispatcher.handleDelivery({
      headers: webhookHeaders(unassigned, 'bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb'),
      rawBody: unassigned,
    });
    expect(cancelled.statusCode).toBe(202);
    expect((cancelled.body as { job: QuantCodeJobRecord }).job.status).toBe('CANCELLED');
    expect(executor.getRun(runId)?.status).toBe('CANCELLED');

    const result = await waitForResult(executor, runId, 4000);
    expect(result.status).toBe('CANCELLED');
    expect(result.cancelled).toBe(true);
    expect(result.patchRef).toBeNull();

    expect(() =>
      orchestrator.completeRun(runId, {
        createPr: true,
        receipt: { testsPassed: true, exitCode: 0, typecheckPassed: true },
        files: { 'src/nope.ts': 'export {};\n' },
      }),
    ).toThrowError(/cancelled/i);
    expect(orchestrator.getRun(runId)?.prNumber).toBeNull();
  });

  it('rejects path traversal and symlink escape outside QUANTCODE_REPOS_ROOT', async () => {
    const root = makeTempDir('qc-exec-traversal-');
    const reposRoot = path.join(root, 'repos');
    fs.mkdirSync(reposRoot, { recursive: true });
    const outsideRoot = path.join(root, 'outside');
    const outsideCheckout = createCheckout(outsideRoot);
    const bin = writeFakeOpencode(root, READONLY_SCRIPT);
    const gitHub = makeEngine();
    const orchestrator = new CodingAgentOrchestrator(gitHub);
    const executor = new LocalOpenCodeExecutor({
      orchestrator,
      reposRoot,
      opencodeBin: bin,
      allowUntrustedRepos: true,
    });

    expect(() =>
      executor.dispatchRun(dispatchInput({ owner: '..', repoName: 'fixture' })),
    ).toThrow(CodingAgentError);
    expect(() =>
      executor.dispatchRun(dispatchInput({ owner: 'qg-smoketest', repoName: '../outside/qg-smoketest/qg-smoke-fixture' })),
    ).toThrowError(/unsafe repository path|rejected/i);
    expect(() => executor.dispatchRun(dispatchInput())).toThrowError(/not found under the repos root/i);

    const linkParent = path.join(reposRoot, 'qg-smoketest');
    fs.mkdirSync(linkParent, { recursive: true });
    const linkPath = path.join(linkParent, 'qg-smoke-fixture');
    try {
      fs.symlinkSync(outsideCheckout, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
    }
    if (fs.existsSync(linkPath)) {
      expect(() => executor.dispatchRun(dispatchInput())).toThrowError(/symlink escapes|not found/i);
    }
  });

  it('handles untrusted repo flags fail-closed unless explicitly allowed', async () => {
    const root = makeTempDir('qc-exec-untrusted-');
    const reposRoot = path.join(root, 'repos');
    createCheckout(reposRoot);
    const bin = writeFakeOpencode(root, READONLY_SCRIPT);
    const gitHub = makeEngine();
    const orchestrator = new CodingAgentOrchestrator(gitHub);

    const strict = new LocalOpenCodeExecutor({
      orchestrator,
      reposRoot,
      opencodeBin: bin,
      readOnly: true,
    });
    expect(() => strict.dispatchRun(dispatchInput({ isUntrustedRepo: true }))).toThrowError(
      /untrusted/i,
    );
    expect(orchestrator.listRuns()).toHaveLength(0);

    const allowed = new LocalOpenCodeExecutor({
      orchestrator,
      reposRoot,
      opencodeBin: bin,
      readOnly: true,
      allowUntrustedRepos: true,
    });
    const run = allowed.dispatchRun(dispatchInput({ isUntrustedRepo: true }));
    const result = await waitForResult(allowed, run.runId);
    expect(result.status).toBe('COMPLETED');
    expect(result.readOnly).toBe(true);
  });

  it('fails closed when the OpenCode binary is missing', () => {
    const root = makeTempDir('qc-exec-missing-');
    const reposRoot = path.join(root, 'repos');
    createCheckout(reposRoot);
    const gitHub = makeEngine();
    const orchestrator = new CodingAgentOrchestrator(gitHub);
    const executor = new LocalOpenCodeExecutor({
      orchestrator,
      reposRoot,
      opencodeBin: path.join(root, 'does-not-exist-opencode'),
      allowUntrustedRepos: true,
    });
    expect(executor.isAvailable()).toBe(false);
    expect(executor.preflightError()).toContain('QUANTCODE_OPENCODE_BIN');
    expect(() => executor.dispatchRun(dispatchInput())).toThrowError(/binary/i);
    expect(orchestrator.listRuns()).toHaveLength(0);
  });

  it('runs repo gate commands from .quantcode/gates.json and fails on non-zero gate', async () => {
    const root = makeTempDir('qc-exec-gates-');
    const reposRoot = path.join(root, 'repos');
    const checkout = createCheckout(reposRoot);
    const bin = writeFakeOpencode(root, SUCCESS_SCRIPT);
    const gitHub = makeEngine();
    const orchestrator = new CodingAgentOrchestrator(gitHub);
    const executor = makeExecutor({ orchestrator, reposRoot, opencodeBin: bin });
    fs.mkdirSync(path.join(checkout, '.quantcode'), { recursive: true });
    fs.writeFileSync(
      path.join(checkout, '.quantcode', 'gates.json'),
      JSON.stringify({
        typecheck: [process.execPath, '-e', 'process.exit(0)'],
        test: [process.execPath, '-e', 'process.exit(1)'],
      }),
      'utf8',
    );
    const run = executor.dispatchRun(dispatchInput());
    const result = await waitForResult(executor, run.runId);
    expect(result.status).toBe('FAILED');
    expect(result.error).toBe('GATE_FAILED:test');
    expect(result.gateExitCodes).toEqual({ typecheck: 0, test: 1 });
    expect(result.patchRef).toBeNull();
    expect(orchestrator.getRun(run.runId)?.status).toBe('FAILED');
  });

  it('caps process output and returns only the bounded logs tail', async () => {
    const root = makeTempDir('qc-exec-cap-');
    const reposRoot = path.join(root, 'repos');
    createCheckout(reposRoot);
    const bin = writeFakeOpencode(
      root,
      `
import fs from 'node:fs';
import path from 'node:path';
let data = '';
for await (const chunk of process.stdin) data += chunk;
fs.mkdirSync(path.join(process.cwd(), 'src'), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), 'src', 'cap.txt'), 'x');
console.log('A'.repeat(5000) + 'ENDMARK');
process.exit(0);
`,
      'noisy-opencode.mjs',
    );
    const gitHub = makeEngine();
    const orchestrator = new CodingAgentOrchestrator(gitHub);
    const executor = makeExecutor({
      orchestrator,
      reposRoot,
      opencodeBin: bin,
      maxOutputBytes: 300,
      maxLogTailChars: 80,
    });
    const run = executor.dispatchRun(dispatchInput());
    const result = await waitForResult(executor, run.runId);
    expect(result.status).toBe('COMPLETED');
    expect(result.logsTail.length).toBeLessThanOrEqual(80);
    expect(result.logsTail.endsWith('ENDMARK')).toBe(true);
  });
});

describe('LocalOpenCodeExecutor wired through HTTP server env', () => {
  it('opencode-local mode runs through webhook env config and persists jobs in state dir', async () => {
    const root = makeTempDir('qc-exec-http-');
    const reposRoot = path.join(root, 'repos');
    const checkout = createCheckout(reposRoot);
    const bin = writeFakeOpencode(root, SUCCESS_SCRIPT);
    const stateDir = path.join(root, 'state');
    const restoreEnv = setEnv({
      QUANTCODE_EXECUTOR_MODE: 'opencode-local',
      QUANTCODE_OPENCODE_BIN: bin,
      QUANTCODE_REPOS_ROOT: reposRoot,
      QUANTCODE_OPENCODE_READ_ONLY: '0',
      QUANTCODE_ALLOW_UNTRUSTED_LOCAL: '1',
      QUANTCODE_STATE_DIR: stateDir,
      QUANTCODE_GITEA_BASE_URL: undefined,
      GITEA_BASE_URL: undefined,
      QUANTCODE_GITEA_TOKEN: undefined,
      GITEA_TOKEN: undefined,
      QUANTCODE_ROUTER_ENDPOINT: undefined,
      QUANT_ROUTER_URL: undefined,
      QUANTCODE_MODEL: undefined,
      QUANT_ROUTER_MODEL: undefined,
    });
    const app = createQuantDevServer({
      quantCodeWebhookSecret: SECRET,
      quantCodeAllowRepos: [ALLOW_REPO],
      quantCodeSenderPermission: async () => 'write',
      quantCodeAdminToken: 'admin-token',
    });
    app.gitHub.createRepo({
      owner: 'qg-smoketest',
      name: 'qg-smoke-fixture',
      visibility: 'private',
      initialFiles: { 'README.md': '# fixture\n' },
    });
    const info = await app.listen(0, '127.0.0.1');
    try {
      const raw = JSON.stringify(assignPayload({ issue: 71 }));
      const res = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: webhookHeaders(raw, 'cccccccc-1111-4111-8111-cccccccccccc'),
        body: raw,
      });
      expect(res.status).toBe(202);
      const body = (await res.json()) as { job: QuantCodeJobRecord };
      expect(body.job.status).toBe('RUNNING');

      let completed = false;
      for (let i = 0; i < 150; i += 1) {
        const statusRes = await fetch(`${info.url}/v1/quantcode/status`, {
          headers: { 'x-quant-admin-token': 'admin-token' },
        });
        const status = (await statusRes.json()) as {
          webhook: { executorMode: string; jobStore: string };
          recentJobs: QuantCodeJobRecord[];
        };
        expect(status.webhook.executorMode).toBe('opencode-local');
        expect(status.webhook.jobStore).toBe('json-file');
        const job = status.recentJobs.find((j) => j.jobId === body.job.jobId);
        if (job?.status === 'COMPLETED') {
          completed = true;
          break;
        }
        if (job?.status === 'FAILED') {
          throw new Error(`job failed: ${job.dispatchError ?? 'unknown'}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      expect(completed).toBe(true);
      expect(fs.existsSync(path.join(stateDir, 'quantcode-jobs.json'))).toBe(true);
      expect(fs.existsSync(path.join(checkout, '.quantcode', 'patches'))).toBe(true);
    } finally {
      restoreEnv();
      await app.close();
    }
  });

  it('opencode-local mode stays fail-closed (503 EXECUTOR_NOT_CONFIGURED) when bin/root missing', async () => {
    const restoreEnv = setEnv({
      QUANTCODE_EXECUTOR_MODE: 'opencode-local',
      QUANTCODE_OPENCODE_BIN: undefined,
      QUANTCODE_REPOS_ROOT: undefined,
      QUANTCODE_STATE_DIR: undefined,
      QUANTCODE_GITEA_BASE_URL: undefined,
      GITEA_BASE_URL: undefined,
      QUANTCODE_GITEA_TOKEN: undefined,
      GITEA_TOKEN: undefined,
    });
    const app = createQuantDevServer({
      quantCodeWebhookSecret: SECRET,
      quantCodeAllowRepos: [ALLOW_REPO],
      quantCodeSenderPermission: async () => 'write',
    });
    app.gitHub.createRepo({
      owner: 'qg-smoketest',
      name: 'qg-smoke-fixture',
      visibility: 'private',
      initialFiles: { 'README.md': '# fixture\n' },
    });
    const info = await app.listen(0, '127.0.0.1');
    try {
      const raw = JSON.stringify(assignPayload({ issue: 72 }));
      const res = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: webhookHeaders(raw, 'dddddddd-1111-4111-8111-dddddddddddd'),
        body: raw,
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({
        ok: false,
        error: { code: 'EXECUTOR_NOT_CONFIGURED' },
      });
      expect(app.quantCodeDispatcher.listJobs()).toHaveLength(0);
    } finally {
      restoreEnv();
      await app.close();
    }
  });

  it('executor mode disabled yields 503 EXECUTOR_NOT_CONFIGURED', async () => {
    const restoreEnv = setEnv({
      QUANTCODE_EXECUTOR_MODE: 'disabled',
      QUANTCODE_STATE_DIR: undefined,
      QUANTCODE_GITEA_BASE_URL: undefined,
      GITEA_BASE_URL: undefined,
      QUANTCODE_GITEA_TOKEN: undefined,
      GITEA_TOKEN: undefined,
    });
    const app = createQuantDevServer({
      quantCodeWebhookSecret: SECRET,
      quantCodeAllowRepos: [ALLOW_REPO],
      quantCodeSenderPermission: async () => 'write',
    });
    app.gitHub.createRepo({
      owner: 'qg-smoketest',
      name: 'qg-smoke-fixture',
      visibility: 'private',
      initialFiles: { 'README.md': '# fixture\n' },
    });
    const info = await app.listen(0, '127.0.0.1');
    try {
      const raw = JSON.stringify(assignPayload({ issue: 73 }));
      const res = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: webhookHeaders(raw, 'eeeeeeee-1111-4111-8111-eeeeeeeeeeee'),
        body: raw,
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({
        ok: false,
        error: { code: 'EXECUTOR_NOT_CONFIGURED' },
      });
    } finally {
      restoreEnv();
      await app.close();
    }
  });
});
