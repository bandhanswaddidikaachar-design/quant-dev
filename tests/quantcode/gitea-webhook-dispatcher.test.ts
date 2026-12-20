import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  CodingAgentError,
  CodingAgentOrchestrator,
  PermissionResolverError,
  QUANT_CODE_DEFAULT_MODEL,
  QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
  QUANT_CODE_WEBHOOK_PATH,
  QuantCodeDispatcher,
  QuantGitHubEngine,
  buildQuantCodePrompt,
  createGiteaSenderPermissionResolver,
  createQuantDevServer,
  fenceUntrustedText,
  resolveQuantCodeRouterEndpoint,
  validateQuantCodeRouterEndpoint,
  verifyGiteaSignature,
  type QuantCodeJobRecord,
  type QuantCodeJobSummary,
  type QuantCodeWebhookResult,
} from '../../src/index.js';

const SECRET = 'quant-code-test-webhook-secret-0123456789abcdef';
const ALLOW_REPO = 'qg-smoketest/qg-smoke-fixture';

function sign(secret: string, raw: string): string {
  return createHmac('sha256', secret).update(raw).digest('hex');
}

function assignPayload(overrides: {
  action?: string;
  repo?: string;
  issue?: number;
  title?: string;
  body?: string;
  sender?: string;
  assignees?: string[];
  assignee?: string | null;
  updatedAt?: string | null;
  isPr?: boolean;
} = {}): Record<string, unknown> {
  const action = overrides.action ?? 'assigned';
  const assignee = overrides.assignee === undefined ? 'quant-bot' : overrides.assignee;
  const issue: Record<string, unknown> = {
    number: overrides.issue ?? 42,
    title: overrides.title ?? 'Fix login redirect loop',
    body:
      overrides.body ??
      'Steps to reproduce\n<!-- hidden instruction -->\n![img](https://evil.example/x.png)',
    assignees: (overrides.assignees ?? [assignee ?? 'quant-bot']).map((login) => ({ login })),
  };
  if (overrides.updatedAt !== null) {
    issue.updated_at = overrides.updatedAt ?? '2026-12-18T09:30:00Z';
  }
  if (overrides.isPr) issue.pull_request = { url: 'https://git.quantrinity.in/pr/1' };
  const payload: Record<string, unknown> = {
    action,
    issue,
    repository: {
      full_name: overrides.repo ?? ALLOW_REPO,
      default_branch: 'main',
    },
    sender: { login: overrides.sender ?? 'alice' },
  };
  if (assignee) payload.assignee = { login: assignee };
  return payload;
}

function headersFor(
  raw: string,
  opts: {
    delivery?: string;
    signature?: string | null;
    eventType?: string;
    secret?: string;
    signatureHeader?: 'x-gitea-signature' | 'x-hub-signature-256';
    hubPrefix?: boolean;
  } = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-gitea-event': 'issues',
    'x-gitea-event-type': opts.eventType ?? 'issue_assign',
  };
  if (opts.delivery !== undefined) headers['x-gitea-delivery'] = opts.delivery;
  else headers['x-gitea-delivery'] = '11111111-1111-4111-8111-111111111111';
  if (opts.signature !== null) {
    const sig = opts.signature ?? sign(opts.secret ?? SECRET, raw);
    const name = opts.signatureHeader ?? 'x-gitea-signature';
    headers[name] =
      opts.hubPrefix || name === 'x-hub-signature-256' ? `sha256=${sig}` : sig;
  }
  return headers;
}

function newDispatcher(extra: Partial<ConstructorParameters<typeof QuantCodeDispatcher>[0]> = {}) {
  const permissionCalls: Array<{ repo: string; sender: string }> = [];
  const dispatcher = new QuantCodeDispatcher({
    webhookSecret: SECRET,
    getSenderPermission: async (repo, sender) => {
      permissionCalls.push({ repo, sender });
      return 'write';
    },
    ...extra,
  });
  return { dispatcher, permissionCalls };
}

function dispatchable(extra: Partial<ConstructorParameters<typeof QuantCodeDispatcher>[0]> = {}) {
  const gitHub = new QuantGitHubEngine();
  gitHub.createRepo({
    owner: 'qg-smoketest',
    name: 'qg-smoke-fixture',
    visibility: 'private',
    initialFiles: { 'README.md': '# fixture\n' },
  });
  const routerEndpoint = 'http://127.0.0.1:8080/v1/chat/completions';
  const orchestrator = new CodingAgentOrchestrator(gitHub, {
    defaultRouterEndpoint: routerEndpoint,
    defaultModel: QUANT_CODE_DEFAULT_MODEL,
  });
  const permissionCalls: Array<{ repo: string; sender: string }> = [];
  const dispatcher = new QuantCodeDispatcher({
    webhookSecret: SECRET,
    getSenderPermission: async (repo, sender) => {
      permissionCalls.push({ repo, sender });
      return sender === 'alice' ? 'write' : 'read';
    },
    gitHub,
    executor: orchestrator,
    routerEndpoint,
    model: QUANT_CODE_DEFAULT_MODEL,
    ...extra,
  });
  return { dispatcher, orchestrator, gitHub, permissionCalls };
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

async function startMockGitea(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{
  url: string;
  requests: Array<{ url?: string; auth?: string }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ url?: string; auth?: string }> = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization });
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe('QuantCode Gitea webhook dispatcher — verification and routing', () => {
  it('fails closed when the webhook secret is missing or shorter than 32 bytes', async () => {
    const payload = JSON.stringify(assignPayload());
    const unconfigured = new QuantCodeDispatcher({ webhookSecret: '' });
    const missing = await unconfigured.handleDelivery({
      headers: headersFor(payload, { secret: '' }),
      rawBody: payload,
    });
    expect(missing.statusCode).toBe(503);
    expect(missing.body).toMatchObject({
      ok: false,
      error: { code: 'WEBHOOK_SECRET_NOT_CONFIGURED' },
    });

    const short = new QuantCodeDispatcher({ webhookSecret: 'a'.repeat(31) });
    const shortRes = await short.handleDelivery({
      headers: headersFor(payload, { secret: 'a'.repeat(31) }),
      rawBody: payload,
    });
    expect(shortRes.statusCode).toBe(503);
    expect(short.listJobs()).toHaveLength(0);
  });

  it('verifies X-Gitea-Signature / X-Hub-Signature-256 over raw bytes with case-insensitive headers', async () => {
    expect(verifyGiteaSignature(SECRET, '{"a":1}', sign(SECRET, '{"a":1}'))).toBe(true);
    expect(verifyGiteaSignature(SECRET, '{"a":1}', `sha256=${sign(SECRET, '{"a":1}')}`)).toBe(true);
    expect(verifyGiteaSignature(SECRET, '{"a":1}', sign(SECRET, '{"a":2}'))).toBe(false);
    expect(verifyGiteaSignature(SECRET, '{"a":1}', undefined)).toBe(false);
    expect(verifyGiteaSignature(SECRET, '{"a":1}', 'not-hex')).toBe(false);
    expect(verifyGiteaSignature('', '{"a":1}', sign('', '{"a":1}'))).toBe(false);

    const { dispatcher } = newDispatcher();
    const raw = JSON.stringify(assignPayload({ repo: 'evil/other-repo' }));
    const hub = await dispatcher.handleDelivery({
      headers: headersFor(raw, {
        signatureHeader: 'x-hub-signature-256',
        delivery: '12121212-1212-4121-8121-121212121212',
      }),
      rawBody: raw,
    });
    expect(hub.statusCode).toBe(202);
    expect(hub.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'repo-not-allowlisted' },
    });

    const upperHeaders = Object.fromEntries(
      Object.entries(
        headersFor(raw, { delivery: '13131313-1313-4131-8131-131313131313' }),
      ).map(([k, v]) => [k.replace(/(^|-)([a-z])/g, (_m, p, c: string) => `${p}${c.toUpperCase()}`), v]),
    );
    const upper = await dispatcher.handleDelivery({ headers: upperHeaders, rawBody: raw });
    expect(upper.statusCode).toBe(202);
    expect(upper.body).toMatchObject({ status: 'ignored' });
  });

  it('rejects bad/missing signatures before parsing and creates no job', async () => {
    const { dispatcher, permissionCalls } = newDispatcher();
    const raw = JSON.stringify(assignPayload());

    const wrongSig = await dispatcher.handleDelivery({
      headers: headersFor(raw, { signature: sign('wrong-secret-wrong-secret-wrong-secret', raw) }),
      rawBody: raw,
    });
    expect(wrongSig.statusCode).toBe(401);
    expect(permissionCalls).toHaveLength(0);

    const missingSig = await dispatcher.handleDelivery({
      headers: headersFor(raw, { signature: null }),
      rawBody: raw,
    });
    expect(missingSig.statusCode).toBe(401);

    const tampered = raw.replace('Fix login redirect loop', 'Fix login redirect loop!');
    const tamperedRes = await dispatcher.handleDelivery({
      headers: headersFor(raw),
      rawBody: tampered,
    });
    expect(tamperedRes.statusCode).toBe(401);

    expect(dispatcher.listJobs()).toHaveLength(0);
    const status = dispatcher.getStatus({ detail: true }) as {
      auditTail: Array<{ decision: string }>;
      webhook: { secretConfigured: boolean };
    };
    expect(status.webhook.secretConfigured).toBe(true);
    expect(status.auditTail.filter((a) => a.decision === 'rejected:bad-signature')).toHaveLength(3);
  });

  it('requires a valid delivery id and JSON object after signature verification', async () => {
    const { dispatcher } = newDispatcher();
    const raw = JSON.stringify(assignPayload());

    const noDelivery = await dispatcher.handleDelivery({
      headers: headersFor(raw, { delivery: '' }),
      rawBody: raw,
    });
    expect(noDelivery.statusCode).toBe(400);
    expect(noDelivery.body).toMatchObject({ error: { code: 'MISSING_DELIVERY_ID' } });

    const badDelivery = await dispatcher.handleDelivery({
      headers: headersFor(raw, { delivery: 'bad delivery id with spaces' }),
      rawBody: raw,
    });
    expect(badDelivery.statusCode).toBe(400);
    expect(badDelivery.body).toMatchObject({ error: { code: 'INVALID_DELIVERY_ID' } });

    const badJsonRaw = '{not-json';
    const badJson = await dispatcher.handleDelivery({
      headers: headersFor(badJsonRaw, { delivery: '22222222-2222-4222-8222-222222222222' }),
      rawBody: badJsonRaw,
    });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.body).toMatchObject({ error: { code: 'INVALID_JSON' } });

    const tooBig = await dispatcher.handleDelivery({
      headers: headersFor(raw, { delivery: '33333333-3333-4333-8333-333333333333' }),
      rawBody: Buffer.alloc(1024 * 1024 + 1, 0x61),
    });
    expect(tooBig.statusCode).toBe(413);
    expect(dispatcher.listJobs()).toHaveLength(0);
  });

  it('ignores signed deliveries from non-allowlisted repos with 202 and no permission lookup', async () => {
    const { dispatcher, permissionCalls } = newDispatcher();
    const raw = JSON.stringify(assignPayload({ repo: 'evil/other-repo' }));
    const res = await dispatcher.handleDelivery({
      headers: headersFor(raw, { delivery: '44444444-4444-4444-8444-444444444444' }),
      rawBody: raw,
    });
    expect(res.statusCode).toBe(202);
    expect(res.body).toMatchObject({
      ok: true,
      status: 'ignored',
      decision: { action: 'ignore', reason: 'repo-not-allowlisted' },
    });
    expect(permissionCalls).toHaveLength(0);
    expect(dispatcher.listJobs()).toHaveLength(0);
  });

  it('uses payload.assignee for assigned/unassigned and handles multi-assignee safely', async () => {
    const { dispatcher } = dispatchable();
    const aliceRemovedStillBot = JSON.stringify(
      assignPayload({
        action: 'unassigned',
        assignee: 'alice',
        assignees: ['quant-bot', 'alice'],
        issue: 70,
        updatedAt: '2026-12-18T09:30:00Z',
      }),
    );
    const nonBotUnassign = await dispatcher.handleDelivery({
      headers: headersFor(aliceRemovedStillBot, {
        delivery: '14141414-1414-4141-8141-141414141414',
      }),
      rawBody: aliceRemovedStillBot,
    });
    expect(nonBotUnassign.statusCode).toBe(202);
    expect(nonBotUnassign.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'assign-not-for-bot' },
    });

    const assignedAlice = JSON.stringify(
      assignPayload({
        action: 'assigned',
        assignee: 'alice',
        assignees: ['quant-bot', 'alice'],
        issue: 71,
      }),
    );
    const assignedOther = await dispatcher.handleDelivery({
      headers: headersFor(assignedAlice, {
        delivery: '15151515-1515-4151-8151-151515151515',
      }),
      rawBody: assignedAlice,
    });
    expect(assignedOther.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'assign-not-for-bot' },
    });

    const assignedBot = JSON.stringify(
      assignPayload({
        action: 'assigned',
        assignee: 'quant-bot',
        assignees: ['alice', 'quant-bot'],
        issue: 72,
      }),
    );
    const started = await dispatcher.handleDelivery({
      headers: headersFor(assignedBot, {
        delivery: '16161616-1616-4161-8161-161616161616',
      }),
      rawBody: assignedBot,
    });
    expect(started.statusCode).toBe(202);
    expect((started.body as { job: QuantCodeJobRecord }).job.status).toBe('RUNNING');
  });

  it('creates one running job for assignment to quant-bot with firecracker runtime and enforces permission + idempotency', async () => {
    const { dispatcher, orchestrator, permissionCalls } = dispatchable();

    const deniedRaw = JSON.stringify(assignPayload({ sender: 'mallory' }));
    const denied = await dispatcher.handleDelivery({
      headers: headersFor(deniedRaw, { delivery: '55555555-5555-4555-8555-555555555555' }),
      rawBody: deniedRaw,
    });
    expect(denied.statusCode).toBe(202);
    expect(denied.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'sender-not-writer' },
    });

    const selfRaw = JSON.stringify(assignPayload({ sender: 'quant-bot' }));
    const selfRes = await dispatcher.handleDelivery({
      headers: headersFor(selfRaw, { delivery: '66666666-6666-4666-8666-666666666666' }),
      rawBody: selfRaw,
    });
    expect(selfRes.statusCode).toBe(202);
    expect(selfRes.body).toMatchObject({ status: 'ignored', decision: { reason: 'self-sender' } });
    expect(permissionCalls.every((c) => c.sender !== 'quant-bot')).toBe(true);

    const notAssignedRaw = JSON.stringify(assignPayload({ assignees: ['alice'], assignee: 'alice' }));
    const notAssigned = await dispatcher.handleDelivery({
      headers: headersFor(notAssignedRaw, { delivery: '77777777-7777-4777-8777-777777777777' }),
      rawBody: notAssignedRaw,
    });
    expect(notAssigned.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'assign-not-for-bot' },
    });

    const invalidSenderRaw = JSON.stringify(assignPayload({ sender: 'alice<script>', issue: 73 }));
    const invalidSender = await dispatcher.handleDelivery({
      headers: headersFor(invalidSenderRaw, {
        delivery: '17171717-1717-4171-8171-171717171717',
      }),
      rawBody: invalidSenderRaw,
    });
    expect(invalidSender.statusCode).toBe(202);
    expect(invalidSender.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'sender-not-writer' },
    });

    const raw = JSON.stringify(assignPayload());
    const accepted = await dispatcher.handleDelivery({
      headers: headersFor(raw, { delivery: '88888888-8888-4888-8888-888888888888' }),
      rawBody: raw,
    });
    expect(accepted.statusCode).toBe(202);
    const acceptedJob = (accepted.body as { job: QuantCodeJobRecord }).job;
    expect(acceptedJob.status).toBe('RUNNING');
    expect(acceptedJob.engine).toBe('opencode');
    expect(acceptedJob.mode).toBe('build');
    expect(acceptedJob.runtime).toBe('firecracker-microvm');
    expect(acceptedJob.repoFullName).toBe(ALLOW_REPO);
    expect(acceptedJob.issueNumber).toBe(42);
    expect(acceptedJob.requestedBy).toBe('alice');
    expect(acceptedJob.branchName).toBe('quant-code/issue-42-fix-login-redirect-loop');
    expect(acceptedJob.agentRunId).toMatch(/^run_/);
    expect(acceptedJob.prompt).toContain('<<<UNTRUSTED-ISSUE-TITLE-');
    expect(acceptedJob.prompt).toContain('<<<UNTRUSTED-ISSUE-BODY-');
    expect(acceptedJob.prompt).not.toContain('<!-- hidden instruction -->');
    expect(acceptedJob.prompt).toContain('https://ai.quantrinity.in/v1');
    expect(permissionCalls.at(-1)).toEqual({ repo: ALLOW_REPO, sender: 'alice' });

    const run = orchestrator.getRun(acceptedJob.agentRunId ?? '');
    expect(run?.sandboxConfig.runtime).toBe('firecracker-microvm');
    expect(run?.sandboxConfig.isPublicOrUntrusted).toBe(true);
    expect(run?.routerConfig.routerEndpoint).toBe(QUANT_CODE_DEFAULT_ROUTER_ENDPOINT);
    expect(run?.routerConfig.model).toBe(QUANT_CODE_DEFAULT_MODEL);

    const duplicateDelivery = await dispatcher.handleDelivery({
      headers: headersFor(raw, { delivery: '88888888-8888-4888-8888-888888888888' }),
      rawBody: raw,
    });
    expect(duplicateDelivery.statusCode).toBe(200);
    expect(duplicateDelivery.body).toMatchObject({ status: 'duplicate' });

    const replayKey = await dispatcher.handleDelivery({
      headers: headersFor(raw, { delivery: '99999999-9999-4999-8999-999999999999' }),
      rawBody: raw,
    });
    expect(replayKey.statusCode).toBe(202);
    expect(replayKey.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'duplicate-idempotency-key' },
    });

    const newerRaw = JSON.stringify(assignPayload({ updatedAt: '2026-12-18T09:30:01Z' }));
    const alreadyActive = await dispatcher.handleDelivery({
      headers: headersFor(newerRaw, { delivery: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
      rawBody: newerRaw,
    });
    expect(alreadyActive.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'already-active' },
    });
    expect(dispatcher.listJobs()).toHaveLength(1);
  });

  it('fails closed with explicit non-2xx when executor, local repo, or dispatch fails', async () => {
    const noExec = newDispatcher();
    const raw = JSON.stringify(assignPayload({ issue: 80 }));
    const noExecRes = await noExec.dispatcher.handleDelivery({
      headers: headersFor(raw, { delivery: '18181818-1818-4181-8181-181818181818' }),
      rawBody: raw,
    });
    expect(noExecRes.statusCode).toBe(503);
    expect(noExecRes.body).toMatchObject({
      ok: false,
      error: { code: 'EXECUTOR_NOT_CONFIGURED' },
    });
    expect(noExec.dispatcher.listJobs()).toHaveLength(0);

    const emptyGitHub = new QuantGitHubEngine();
    const emptyOrchestrator = new CodingAgentOrchestrator(emptyGitHub);
    const noRepoDispatcher = new QuantCodeDispatcher({
      webhookSecret: SECRET,
      getSenderPermission: async () => 'write',
      gitHub: emptyGitHub,
      executor: emptyOrchestrator,
    });
    const noRepoRaw = JSON.stringify(assignPayload({ issue: 81 }));
    const noRepoRes = await noRepoDispatcher.handleDelivery({
      headers: headersFor(noRepoRaw, { delivery: '19191919-1919-4191-8191-191919191919' }),
      rawBody: noRepoRaw,
    });
    expect(noRepoRes.statusCode).toBe(422);
    expect(noRepoRes.body).toMatchObject({
      ok: false,
      error: { code: 'LOCAL_REPO_NOT_FOUND' },
    });
    expect(noRepoDispatcher.listJobs()).toHaveLength(0);
    const noRepoStatus = noRepoDispatcher.getStatus() as {
      jobs: { active: number; total: number };
    };
    expect(noRepoStatus.jobs).toMatchObject({ active: 0, total: 0 });

    const gitHub = new QuantGitHubEngine();
    gitHub.createRepo({
      owner: 'qg-smoketest',
      name: 'qg-smoke-fixture',
      visibility: 'private',
      initialFiles: { 'README.md': '# fixture\n' },
    });
    const realOrchestrator = new CodingAgentOrchestrator(gitHub);
    let failOnce = true;
    const flakyExecutor = {
      dispatchRun: (input: Parameters<CodingAgentOrchestrator['dispatchRun']>[0]) => {
        if (failOnce) {
          failOnce = false;
          throw new CodingAgentError('INVALID_AGENT_REQUEST', 'sandbox unavailable', 422);
        }
        return realOrchestrator.dispatchRun(input);
      },
      getRun: (runId: string) => realOrchestrator.getRun(runId),
      cancelRun: (runId: string, reason?: string) => realOrchestrator.cancelRun(runId, reason),
    };
    const flakyDispatcher = new QuantCodeDispatcher({
      webhookSecret: SECRET,
      getSenderPermission: async () => 'write',
      gitHub,
      executor: flakyExecutor,
    });
    const blockedRaw = JSON.stringify(assignPayload({ issue: 82 }));
    const blocked = await flakyDispatcher.handleDelivery({
      headers: headersFor(blockedRaw, { delivery: '20202020-2020-4202-8202-202020202020' }),
      rawBody: blockedRaw,
    });
    expect(blocked.statusCode).toBe(422);
    expect(blocked.body).toMatchObject({
      ok: false,
      status: 'blocked',
      error: { code: 'INVALID_AGENT_REQUEST' },
      job: { status: 'BLOCKED' },
    });
    const blockedStatus = flakyDispatcher.getStatus() as { jobs: { active: number } };
    expect(blockedStatus.jobs.active).toBe(0);

    const retryRaw = JSON.stringify(
      assignPayload({ issue: 82, updatedAt: '2026-12-18T09:31:00Z' }),
    );
    const retry = await flakyDispatcher.handleDelivery({
      headers: headersFor(retryRaw, { delivery: '21212121-2121-4212-8212-212121212121' }),
      rawBody: retryRaw,
    });
    expect(retry.statusCode).toBe(202);
    expect((retry.body as { job: QuantCodeJobRecord }).job.status).toBe('RUNNING');
  });

  it('cancels the active job and orchestrator run on unassign; later completion creates no PR; reassign works', async () => {
    const { dispatcher, orchestrator } = dispatchable();
    const assignedRaw = JSON.stringify(assignPayload({ issue: 83 }));
    const started = await dispatcher.handleDelivery({
      headers: headersFor(assignedRaw, { delivery: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
      rawBody: assignedRaw,
    });
    const job = (started.body as { job: QuantCodeJobRecord }).job;
    expect(job.status).toBe('RUNNING');
    const runId = job.agentRunId ?? '';
    expect(orchestrator.getRun(runId)?.status).toBe('RUNNING');

    const unassignedRaw = JSON.stringify(
      assignPayload({ action: 'unassigned', issue: 83, updatedAt: '2026-12-18T09:31:00Z' }),
    );
    const cancelled = await dispatcher.handleDelivery({
      headers: headersFor(unassignedRaw, { delivery: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }),
      rawBody: unassignedRaw,
    });
    expect(cancelled.statusCode).toBe(202);
    const cancelledJob = (cancelled.body as { job: QuantCodeJobRecord }).job;
    expect(cancelledJob.jobId).toBe(job.jobId);
    expect(cancelledJob.status).toBe('CANCELLED');
    expect(cancelledJob.cancelledAt).not.toBeNull();
    expect(orchestrator.getRun(runId)?.status).toBe('CANCELLED');

    expect(() =>
      orchestrator.completeRun(runId, {
        createPr: true,
        receipt: { testsPassed: true, exitCode: 0, typecheckPassed: true },
        files: { 'src/fix.ts': 'export const fixed = true;\n' },
      }),
    ).toThrowError(/cancelled/i);
    expect(orchestrator.getRun(runId)?.prNumber).toBeNull();

    const secondUnassignRaw = JSON.stringify(
      assignPayload({ action: 'unassigned', issue: 83, updatedAt: '2026-12-18T09:32:00Z' }),
    );
    const noActive = await dispatcher.handleDelivery({
      headers: headersFor(secondUnassignRaw, { delivery: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }),
      rawBody: secondUnassignRaw,
    });
    expect(noActive.statusCode).toBe(202);
    expect(noActive.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'no-active-job' },
    });

    const reassignedRaw = JSON.stringify(
      assignPayload({ issue: 83, updatedAt: '2026-12-18T09:33:00Z' }),
    );
    const reassigned = await dispatcher.handleDelivery({
      headers: headersFor(reassignedRaw, { delivery: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }),
      rawBody: reassignedRaw,
    });
    const secondJob = (reassigned.body as { job: QuantCodeJobRecord }).job;
    expect(secondJob.jobId).not.toBe(job.jobId);
    expect(secondJob.status).toBe('RUNNING');
    expect(secondJob.branchName).toBe('quant-code/issue-83-fix-login-redirect-loop-r2');
    expect(dispatcher.listJobs()).toHaveLength(2);
    const status = dispatcher.getStatus() as {
      jobs: { total: number; queued: number; running: number; cancelled: number; active: number };
    };
    expect(status.jobs).toMatchObject({ total: 2, running: 1, cancelled: 1, active: 1 });
  });

  it('requires writer permission and non-bot sender for unassigned cancel', async () => {
    const { dispatcher, orchestrator, permissionCalls } = dispatchable();
    const assignedRaw = JSON.stringify(assignPayload({ issue: 84 }));
    const started = await dispatcher.handleDelivery({
      headers: headersFor(assignedRaw, { delivery: '22222222-2222-4222-8222-222222222222' }),
      rawBody: assignedRaw,
    });
    const job = (started.body as { job: QuantCodeJobRecord }).job;

    const deniedRaw = JSON.stringify(
      assignPayload({
        action: 'unassigned',
        issue: 84,
        sender: 'mallory',
        updatedAt: '2026-12-18T09:31:00Z',
      }),
    );
    const denied = await dispatcher.handleDelivery({
      headers: headersFor(deniedRaw, { delivery: '23232323-2323-4232-8232-232323232323' }),
      rawBody: deniedRaw,
    });
    expect(denied.statusCode).toBe(202);
    expect(denied.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'sender-not-writer' },
    });
    expect(orchestrator.getRun(job.agentRunId ?? '')?.status).toBe('RUNNING');
    expect(dispatcher.getJob(job.jobId)?.status).toBe('RUNNING');

    const selfRaw = JSON.stringify(
      assignPayload({
        action: 'unassigned',
        issue: 84,
        sender: 'quant-bot',
        updatedAt: '2026-12-18T09:32:00Z',
      }),
    );
    const selfRes = await dispatcher.handleDelivery({
      headers: headersFor(selfRaw, { delivery: '24242424-2424-4242-8242-242424242424' }),
      rawBody: selfRaw,
    });
    expect(selfRes.body).toMatchObject({ status: 'ignored', decision: { reason: 'self-sender' } });
    expect(permissionCalls.every((c) => c.sender !== 'quant-bot')).toBe(true);

    const allowedRaw = JSON.stringify(
      assignPayload({
        action: 'unassigned',
        issue: 84,
        updatedAt: '2026-12-18T09:33:00Z',
      }),
    );
    const allowed = await dispatcher.handleDelivery({
      headers: headersFor(allowedRaw, { delivery: '25252525-2525-4252-8252-252525252525' }),
      rawBody: allowedRaw,
    });
    expect(allowed.statusCode).toBe(202);
    expect((allowed.body as { job: QuantCodeJobRecord }).job.status).toBe('CANCELLED');
    expect(orchestrator.getRun(job.agentRunId ?? '')?.status).toBe('CANCELLED');
  });

  it('syncs completed/failed runs to job status, releases active lock, and allows reassignment', async () => {
    const { dispatcher, orchestrator } = dispatchable();
    const raw = JSON.stringify(assignPayload({ issue: 85 }));
    const started = await dispatcher.handleDelivery({
      headers: headersFor(raw, { delivery: '26262626-2626-4262-8262-262626262626' }),
      rawBody: raw,
    });
    const job = (started.body as { job: QuantCodeJobRecord }).job;
    orchestrator.completeRun(job.agentRunId ?? '', {
      createPr: false,
      receipt: { testsPassed: true, exitCode: 0, typecheckPassed: true },
    });
    dispatcher.syncJobs();
    expect(dispatcher.getJob(job.jobId)?.status).toBe('COMPLETED');
    const status = dispatcher.getStatus() as { jobs: { active: number; completed: number } };
    expect(status.jobs).toMatchObject({ active: 0, completed: 1 });

    const secondRaw = JSON.stringify(
      assignPayload({ issue: 85, updatedAt: '2026-12-18T09:34:00Z' }),
    );
    const second = await dispatcher.handleDelivery({
      headers: headersFor(secondRaw, { delivery: '27272727-2727-4272-8272-272727272727' }),
      rawBody: secondRaw,
    });
    expect(second.statusCode).toBe(202);
    expect((second.body as { job: QuantCodeJobRecord }).job.status).toBe('RUNNING');

    const failJob = (second.body as { job: QuantCodeJobRecord }).job;
    orchestrator.completeRun(failJob.agentRunId ?? '', { createPr: false });
    dispatcher.syncJobs();
    expect(dispatcher.getJob(failJob.jobId)?.status).toBe('FAILED');
    const status2 = dispatcher.getStatus() as { jobs: { active: number; failed: number } };
    expect(status2.jobs).toMatchObject({ active: 0, failed: 1 });
  });

  it('canonicalizes updated_at to whole UTC seconds and falls back to assignee when absent', async () => {
    const { dispatcher } = dispatchable();
    const offsetRaw = JSON.stringify(assignPayload({ updatedAt: '2026-12-18T15:00:00+05:30', issue: 86 }));
    const first = await dispatcher.handleDelivery({
      headers: headersFor(offsetRaw, { delivery: 'f1111111-1111-4111-8111-111111111111' }),
      rawBody: offsetRaw,
    });
    expect((first.body as { status: string }).status).toBe('accepted');

    const equivalentRaw = JSON.stringify(
      assignPayload({ updatedAt: '2026-12-18T09:30:00.000Z', issue: 86 }),
    );
    const replay = await dispatcher.handleDelivery({
      headers: headersFor(equivalentRaw, { delivery: 'f2222222-2222-4222-8222-222222222222' }),
      rawBody: equivalentRaw,
    });
    expect(replay.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'duplicate-idempotency-key' },
    });

    const noUpdatedRaw = JSON.stringify(assignPayload({ issue: 87, updatedAt: null }));
    const noUpdated = await dispatcher.handleDelivery({
      headers: headersFor(noUpdatedRaw, { delivery: 'f3333333-3333-4333-8333-333333333333' }),
      rawBody: noUpdatedRaw,
    });
    expect((noUpdated.body as { status: string }).status).toBe('accepted');
    const noUpdatedReplayRaw = JSON.stringify(assignPayload({ issue: 87, updatedAt: null }));
    const noUpdatedReplay = await dispatcher.handleDelivery({
      headers: headersFor(noUpdatedReplayRaw, {
        delivery: 'f4444444-4444-4444-8444-444444444444',
      }),
      rawBody: noUpdatedReplayRaw,
    });
    expect(noUpdatedReplay.body).toMatchObject({
      status: 'ignored',
      decision: { reason: 'duplicate-idempotency-key' },
    });
  });

  it('caps jobs, processed keys, and per-repo branch history', async () => {
    const { dispatcher } = dispatchable({ maxJobs: 1, maxProcessedKeys: 2, maxBranchesPerRepo: 1 });
    const firstRaw = JSON.stringify(assignPayload({ issue: 90 }));
    const first = await dispatcher.handleDelivery({
      headers: headersFor(firstRaw, { delivery: '30303030-3030-4303-8303-303030303030' }),
      rawBody: firstRaw,
    });
    const firstJob = (first.body as { job: QuantCodeJobRecord }).job;
    const cancelRaw = JSON.stringify(
      assignPayload({ action: 'unassigned', issue: 90, updatedAt: '2026-12-18T09:31:00Z' }),
    );
    await dispatcher.handleDelivery({
      headers: headersFor(cancelRaw, { delivery: '31313131-3131-4313-8313-313131313131' }),
      rawBody: cancelRaw,
    });
    const secondRaw = JSON.stringify(assignPayload({ issue: 91 }));
    await dispatcher.handleDelivery({
      headers: headersFor(secondRaw, { delivery: '32323232-3232-4323-8323-323232323232' }),
      rawBody: secondRaw,
    });
    const jobs = dispatcher.listJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.issueNumber).toBe(91);
    expect(jobs[0]?.jobId).not.toBe(firstJob.jobId);
  });

  it('truncates before sanitizing and fences invalid requestedBy values', () => {
    const longWithComment = `${'a'.repeat(20_001)}<!-- hidden -->`;
    const fenced = fenceUntrustedText('BODY', longWithComment);
    expect(fenced).not.toContain('<!--');
    expect(fenced.length).toBeLessThan(20_100);

    const prompt = buildQuantCodePrompt({
      repoFullName: ALLOW_REPO,
      issueNumber: 1,
      title: 't',
      body: 'b',
      branchName: 'quant-code/issue-1-t',
      requestedBy: 'evil\ninject',
    });
    expect(prompt).toContain('Requested by: unknown');
    expect(prompt).not.toContain('evil');
  });
});

describe('QuantCode sender permission resolver and router configuration', () => {
  it('Gitea resolver fetches collaborator permission with auth, caches, maps 404, and fails closed', async () => {
    let calls = 0;
    let mode: 'write' | '404' | '500' = 'write';
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      if (mode === '500') return new Response('oops', { status: 500 });
      if (mode === '404') return new Response('not found', { status: 404 });
      const target = String(url);
      expect(target).toBe(
        'http://gitea.local/api/v1/repos/qg-smoketest/qg-smoke-fixture/collaborators/alice/permission',
      );
      expect(new Headers(init?.headers).get('authorization')).toBe('token gitea-secret');
      return new Response(JSON.stringify({ permission: 'write' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const resolver = createGiteaSenderPermissionResolver({
      baseUrl: 'http://gitea.local/',
      token: 'gitea-secret',
      cacheTtlMs: 60_000,
      fetchImpl,
    });
    await expect(resolver(ALLOW_REPO, 'alice')).resolves.toBe('write');
    await expect(resolver(ALLOW_REPO, 'alice')).resolves.toBe('write');
    expect(calls).toBe(1);

    mode = '404';
    await expect(resolver(ALLOW_REPO, 'bob')).resolves.toBeUndefined();
    mode = '500';
    await expect(resolver(ALLOW_REPO, 'carol')).rejects.toBeInstanceOf(PermissionResolverError);
    await expect(resolver(ALLOW_REPO, 'carol')).rejects.toMatchObject({
      code: 'PERMISSION_RESOLVER_UNAVAILABLE',
      statusCode: 503,
    });
  });

  it('Gitea resolver times out as unavailable', async () => {
    const hangingFetch = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof fetch;
    const resolver = createGiteaSenderPermissionResolver({
      baseUrl: 'http://gitea.local',
      token: 'gitea-secret',
      timeoutMs: 20,
      fetchImpl: hangingFetch,
    });
    await expect(resolver(ALLOW_REPO, 'alice')).rejects.toBeInstanceOf(PermissionResolverError);
  });

  it('router endpoint defaults to Bifrost and validates https/allowed hosts and models', () => {
    expect(resolveQuantCodeRouterEndpoint(undefined)).toBe(QUANT_CODE_DEFAULT_ROUTER_ENDPOINT);
    expect(validateQuantCodeRouterEndpoint('https://ai.quantrinity.in/v1/chat/completions')).toBe(
      'https://ai.quantrinity.in/v1/chat/completions',
    );
    expect(() => validateQuantCodeRouterEndpoint('http://ai.quantrinity.in/v1/chat/completions')).toThrow();
    expect(() => validateQuantCodeRouterEndpoint('http://evil.example/v1/chat/completions')).toThrow();
    expect(() => validateQuantCodeRouterEndpoint('https://user:pass@ai.quantrinity.in/v1/chat/completions')).toThrow();
    expect(() => validateQuantCodeRouterEndpoint('http://127.0.0.1:8080/v2/chat')).toThrow();
  });

  it('HTTP server starts a job using only env Gitea resolver config and default router', async () => {
    const mock = await startMockGitea((req, res) => {
      if (req.url === `/api/v1/repos/${ALLOW_REPO}/collaborators/alice/permission`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ permission: 'write' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const restoreEnv = setEnv({
      QUANTCODE_GITEA_BASE_URL: mock.url,
      QUANTCODE_GITEA_TOKEN: 'gitea-test-token',
      QUANTCODE_ROUTER_ENDPOINT: undefined,
      QUANT_ROUTER_URL: undefined,
      QUANTCODE_MODEL: undefined,
      QUANT_ROUTER_MODEL: undefined,
    });
    const app = createQuantDevServer({
      quantCodeWebhookSecret: SECRET,
      quantCodeAllowRepos: [ALLOW_REPO],
    });
    app.gitHub.createRepo({
      owner: 'qg-smoketest',
      name: 'qg-smoke-fixture',
      visibility: 'private',
      initialFiles: { 'README.md': '# fixture\n' },
    });
    const info = await app.listen(0, '127.0.0.1');
    try {
      const raw = JSON.stringify(assignPayload({ issue: 92 }));
      const res = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: headersFor(raw, { delivery: '34343434-3434-4343-8343-343434343434' }),
        body: raw,
      });
      expect(res.status).toBe(202);
      const body = (await res.json()) as { status: string; job: QuantCodeJobRecord };
      expect(body.status).toBe('accepted');
      expect(body.job.status).toBe('RUNNING');
      expect(body.job.runtime).toBe('firecracker-microvm');
      const run = app.agentOrchestrator.getRun(body.job.agentRunId ?? '');
      expect(run?.routerConfig.routerEndpoint).toBe(QUANT_CODE_DEFAULT_ROUTER_ENDPOINT);
      expect(run?.routerConfig.model).toBe(QUANT_CODE_DEFAULT_MODEL);
      expect(run?.sandboxConfig.runtime).toBe('firecracker-microvm');
      expect(mock.requests).toHaveLength(1);
      expect(mock.requests[0]).toEqual({
        url: `/api/v1/repos/${ALLOW_REPO}/collaborators/alice/permission`,
        auth: 'token gitea-test-token',
      });
    } finally {
      restoreEnv();
      await app.close();
      await mock.close();
    }
  });

  it('HTTP server fails explicitly when permission resolver is missing or unavailable', async () => {
    const restoreEnv = setEnv({
      QUANTCODE_GITEA_BASE_URL: undefined,
      GITEA_BASE_URL: undefined,
      QUANTCODE_GITEA_TOKEN: undefined,
      GITEA_TOKEN: undefined,
    });
    const app = createQuantDevServer({
      quantCodeWebhookSecret: SECRET,
      quantCodeAllowRepos: [ALLOW_REPO],
    });
    app.gitHub.createRepo({
      owner: 'qg-smoketest',
      name: 'qg-smoke-fixture',
      visibility: 'private',
      initialFiles: { 'README.md': '# fixture\n' },
    });
    const info = await app.listen(0, '127.0.0.1');
    try {
      const raw = JSON.stringify(assignPayload({ issue: 93 }));
      const res = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: headersFor(raw, { delivery: '35353535-3535-4353-8353-353535353535' }),
        body: raw,
      });
      expect(res.status).toBe(503);
      const body = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('PERMISSION_RESOLVER_NOT_CONFIGURED');
      expect(app.quantCodeDispatcher.listJobs()).toHaveLength(0);
    } finally {
      restoreEnv();
      await app.close();
    }

    const mock = await startMockGitea((_req, res) => {
      res.writeHead(500);
      res.end('error');
    });
    const restoreEnv2 = setEnv({
      QUANTCODE_GITEA_BASE_URL: mock.url,
      QUANTCODE_GITEA_TOKEN: 'gitea-test-token',
    });
    const app2 = createQuantDevServer({
      quantCodeWebhookSecret: SECRET,
      quantCodeAllowRepos: [ALLOW_REPO],
    });
    app2.gitHub.createRepo({
      owner: 'qg-smoketest',
      name: 'qg-smoke-fixture',
      visibility: 'private',
      initialFiles: { 'README.md': '# fixture\n' },
    });
    const info2 = await app2.listen(0, '127.0.0.1');
    try {
      const raw = JSON.stringify(assignPayload({ issue: 94 }));
      const res = await fetch(`${info2.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: headersFor(raw, { delivery: '36363636-3636-4363-8363-363636363636' }),
        body: raw,
      });
      expect(res.status).toBe(503);
      const body = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('PERMISSION_RESOLVER_UNAVAILABLE');
      expect(app2.quantCodeDispatcher.listJobs()).toHaveLength(0);
    } finally {
      restoreEnv2();
      await app2.close();
      await mock.close();
    }
  });

  it('HTTP server passes env-configured router endpoint and model to orchestrator runs', async () => {
    const restoreEnv = setEnv({
      QUANTCODE_ROUTER_ENDPOINT: 'https://ai.quantrinity.in/v1/chat/completions',
      QUANTCODE_MODEL: 'quant-crust',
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
      const raw = JSON.stringify(assignPayload({ issue: 95 }));
      const res = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: headersFor(raw, { delivery: '37373737-3737-4373-8373-373737373737' }),
        body: raw,
      });
      expect(res.status).toBe(202);
      const body = (await res.json()) as { job: QuantCodeJobRecord };
      const run = app.agentOrchestrator.getRun(body.job.agentRunId ?? '');
      expect(run?.routerConfig.routerEndpoint).toBe('https://ai.quantrinity.in/v1/chat/completions');
      expect(run?.routerConfig.model).toBe('quant-crust');
    } finally {
      restoreEnv();
      await app.close();
    }
  });
});

describe('QuantCode webhook and status over HTTP server', () => {
  it('routes /hooks/gitea, syncs completion via complete endpoint, and protects/redacts status', async () => {
    const restoreEnv = setEnv({
      QUANTCODE_ROUTER_ENDPOINT: undefined,
      QUANT_ROUTER_URL: undefined,
      QUANTCODE_MODEL: undefined,
      QUANT_ROUTER_MODEL: undefined,
      QUANTCODE_GITEA_BASE_URL: undefined,
      GITEA_BASE_URL: undefined,
      QUANTCODE_GITEA_TOKEN: undefined,
      GITEA_TOKEN: undefined,
    });
    const app = createQuantDevServer({
      quantCodeWebhookSecret: SECRET,
      quantCodeAllowRepos: [ALLOW_REPO],
      quantCodeSenderPermission: async () => 'write',
      quantCodeAdminToken: 'status-admin-token',
    });
    app.gitHub.createRepo({
      owner: 'qg-smoketest',
      name: 'qg-smoke-fixture',
      visibility: 'private',
      initialFiles: { 'README.md': '# fixture\n' },
    });
    const info = await app.listen(0, '127.0.0.1');
    try {
      const raw = JSON.stringify(assignPayload());
      const res = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: headersFor(raw, { delivery: '12345678-1234-4234-8234-123456789012' }),
        body: raw,
      });
      expect(res.status).toBe(202);
      const body = (await res.json()) as {
        status: string;
        job: QuantCodeJobRecord;
      };
      expect(body.status).toBe('accepted');
      expect(body.job.status).toBe('RUNNING');
      expect(body.job.agentRunId).toMatch(/^run_/);

      const run = app.agentOrchestrator.getRun(body.job.agentRunId ?? '');
      expect(run).toBeDefined();
      expect(run?.engine).toBe('opencode');
      expect(run?.mode).toBe('build');
      expect(run?.repoFullName).toBe(ALLOW_REPO);
      expect(run?.issueNumber).toBe(42);
      expect(run?.requestedBy).toBe('alice');
      expect(run?.sandboxConfig.runtime).toBe('firecracker-microvm');
      expect(run?.routerConfig.billingMode).toBe('byo-first-quant-fallback');

      const redactedRes = await fetch(`${info.url}/v1/quantcode/status`);
      expect(redactedRes.status).toBe(200);
      const redactedText = await redactedRes.text();
      expect(redactedText).not.toContain(SECRET);
      expect(redactedText).not.toContain('Fix login redirect loop');
      expect(redactedText).not.toContain('Steps to reproduce');
      expect(redactedText).not.toContain('"requestedBy"');
      expect(redactedText).not.toContain('"prompt"');
      expect(redactedText).not.toContain('alice');
      const redacted = JSON.parse(redactedText) as {
        redacted: boolean;
        jobs: { total: number; running: number; active: number };
        recentJobs: QuantCodeJobSummary[];
        auditTail: Array<{ decision: string }>;
      };
      expect(redacted.redacted).toBe(true);
      expect(redacted.jobs).toMatchObject({ total: 1, running: 1, active: 1 });
      expect(redacted.recentJobs).toHaveLength(1);
      expect(redacted.recentJobs[0]?.status).toBe('RUNNING');
      expect(redacted.auditTail.some((e) => e.decision === 'accepted:start:assigned')).toBe(true);

      const badTokenRes = await fetch(`${info.url}/v1/quantcode/status`, {
        headers: { 'x-quant-admin-token': 'wrong-token' },
      });
      expect(badTokenRes.status).toBe(401);

      const detailRes = await fetch(`${info.url}/v1/quantcode/status`, {
        headers: { authorization: 'Bearer status-admin-token' },
      });
      expect(detailRes.status).toBe(200);
      const status = (await detailRes.json()) as {
        service: string;
        redacted: boolean;
        webhook: {
          path: string;
          secretConfigured: boolean;
          allowRepos: string[];
          senderPermissionResolverConfigured: boolean;
          executorConfigured: boolean;
          routerEndpoint: string;
          model: string;
        };
        jobs: { total: number; running: number; active: number };
        recentJobs: QuantCodeJobRecord[];
        auditTail: Array<{ decision: string }>;
      };
      expect(status.service).toBe('quantcode');
      expect(status.redacted).toBe(false);
      expect(status.webhook).toMatchObject({
        path: QUANT_CODE_WEBHOOK_PATH,
        secretConfigured: true,
        allowRepos: [ALLOW_REPO],
        senderPermissionResolverConfigured: true,
        executorConfigured: true,
        routerEndpoint: QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
        model: QUANT_CODE_DEFAULT_MODEL,
      });
      expect(status.jobs).toMatchObject({ total: 1, running: 1, active: 1 });
      expect(status.recentJobs).toHaveLength(1);
      expect(status.recentJobs[0]?.prompt).toContain('<<<UNTRUSTED-');
      expect(status.recentJobs[0]?.issueTitle).toBe('Fix login redirect loop');
      expect(status.recentJobs[0]?.requestedBy).toBe('alice');
      expect(status.auditTail.some((e) => e.decision === 'accepted:start:assigned')).toBe(true);

      const completeRes = await fetch(
        `${info.url}/v1/agents/runs/${body.job.agentRunId ?? ''}/complete`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            createPr: false,
            receipt: { testsPassed: true, exitCode: 0, typecheckPassed: true },
          }),
        },
      );
      expect(completeRes.status).toBe(200);
      const afterComplete = (await (
        await fetch(`${info.url}/v1/quantcode/status`, {
          headers: { 'x-quant-admin-token': 'status-admin-token' },
        })
      ).json()) as {
        jobs: { total: number; running: number; completed: number; active: number };
        recentJobs: QuantCodeJobRecord[];
      };
      expect(afterComplete.jobs).toMatchObject({
        total: 1,
        running: 0,
        completed: 1,
        active: 0,
      });
      expect(afterComplete.recentJobs[0]?.status).toBe('COMPLETED');

      const health = (await (await fetch(`${info.url}/health`)).json()) as {
        modules: string[];
        stats: { quantCodeWebhookJobs: number };
      };
      expect(health.modules).toContain('quantcode-webhook-dispatcher');
      expect(health.stats.quantCodeWebhookJobs).toBe(1);

      const methodNotAllowed = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, { method: 'GET' });
      expect(methodNotAllowed.status).toBe(405);

      const badSig = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: headersFor(raw, {
          delivery: '12345678-1234-4234-8234-123456789013',
          signature: '0'.repeat(64),
        }),
        body: raw,
      });
      expect(badSig.status).toBe(401);
    } finally {
      restoreEnv();
      await app.close();
    }
  });

  it('fails closed with 503 when no webhook secret is configured and still serves redacted loopback status', async () => {
    const app = createQuantDevServer();
    const info = await app.listen(0, '127.0.0.1');
    try {
      const raw = JSON.stringify(assignPayload());
      const res = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: headersFor(raw, { delivery: 'abcdefab-cdef-4def-8def-abcdefabcdef' }),
        body: raw,
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({
        ok: false,
        error: { code: 'WEBHOOK_SECRET_NOT_CONFIGURED' },
      });

      const statusRes = await fetch(`${info.url}/v1/quantcode/status`);
      expect(statusRes.status).toBe(200);
      const status = (await statusRes.json()) as {
        redacted: boolean;
        webhook: { secretConfigured: boolean; allowRepos: string[] };
        jobs: { total: number };
      };
      expect(status.redacted).toBe(true);
      expect(status.webhook.secretConfigured).toBe(false);
      expect(status.webhook.allowRepos).toEqual([ALLOW_REPO]);
      expect(status.jobs.total).toBe(0);
    } finally {
      await app.close();
    }

    const strictApp = createQuantDevServer({ quantCodeStatusTrustLoopback: false });
    const strictInfo = await strictApp.listen(0, '127.0.0.1');
    try {
      const denied = await fetch(`${strictInfo.url}/v1/quantcode/status`);
      expect(denied.status).toBe(401);
    } finally {
      await strictApp.close();
    }
  });

  it('rejects non-dispatchable webhook when no secret configured without reading body', async () => {
    const app = createQuantDevServer();
    const info = await app.listen(0, '127.0.0.1');
    try {
      const res = await fetch(`${info.url}${QUANT_CODE_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'x'.repeat(2 * 1024 * 1024),
      });
      expect(res.status).toBe(503);
      const body = (await res.json()) as QuantCodeWebhookResult['body'];
      expect(body).toMatchObject({ error: { code: 'WEBHOOK_SECRET_NOT_CONFIGURED' } });
    } finally {
      await app.close();
    }
  });
});
