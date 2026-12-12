import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQuantDevServer, type QuantDevServerInstance } from '../src/server.js';
import { signWorkItemReceipt } from '../src/workitems/work-item-worker.js';

describe('Wave 5D — QuantDev Live HTTP Server Integration (open-code-review & work-item worker)', () => {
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

  it('POST /v1/review/pr blocks SQLi/XSS/JWT secrets and redacts values', async () => {
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.sig1234567890abcd';
    const res = await fetch(`${baseUrl}/v1/review/pr`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        files: [
          {
            file: 'src/auth.ts',
            addedLines: [
              { line: 8, content: `const token = "${fakeJwt}";` },
              { line: 12, content: 'el.innerHTML = rawInput;' },
            ],
          },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain(fakeJwt);
    const parsed = JSON.parse(raw) as { review: { blocked: boolean; summary: { blocking: number } } };
    expect(parsed.review.blocked).toBe(true);
    expect(parsed.review.summary.blocking).toBe(2);
  });

  it('POST /v1/workitems/events blocks refs/heads/main and queues valid signed draft PR awaiting human approval', async () => {
    const receipt = signWorkItemReceipt(
      { testCommand: 'vitest run', testExitCode: 0 },
      'quant-dev-local-ephemeral-receipt-key-012345',
    );
    const baseEvent = {
      eventId: 'evt-http-1',
      kind: 'issue',
      repo: 'Kundan854410/quant-dev',
      number: 99,
      actor: 'owner',
      body: 'Fix edge case',
      explicitlyRequested: true,
      permittedByPolicy: true,
    };

    const blocked = await fetch(`${baseUrl}/v1/workitems/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event: baseEvent,
        plan: {
          branchName: 'refs/heads/main',
          summarySteps: ['bad'],
          diffFiles: [],
          verificationReceipt: receipt,
        },
      }),
    });
    expect(blocked.status).toBe(403);

    const queued = await fetch(`${baseUrl}/v1/workitems/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event: baseEvent,
        plan: {
          branchName: 'fix/issue-99',
          summarySteps: ['patch', 'verify'],
          diffFiles: [{ file: 'src/ok.ts', addedLines: [{ line: 1, content: 'export const ok = true;' }] }],
          verificationReceipt: receipt,
        },
      }),
    });
    expect(queued.status).toBe(201);
    const body = (await queued.json()) as { workItem: { state: string; prDraft: { merged: boolean } } };
    expect(body.workItem.state).toBe('AWAITING_HUMAN_APPROVAL');
    expect(body.workItem.prDraft.merged).toBe(false);
  });
});
