import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AutonomousWorkItemWorker,
  signWorkItemReceipt,
} from '../../src/workitems/work-item-worker.js';

const RECEIPT_KEY = 'quant-dev-workitem-receipt-key-0123456789';

describe('Phase 3 F2 — Autonomous Work-Item Worker (dsh-superagent-prototype pattern)', () => {
  const baseEvent = {
    eventId: 'evt-42',
    kind: 'issue' as const,
    repo: 'Kundan854410/quant-dev',
    number: 42,
    actor: 'owner',
    body: 'Fix validation bug on input parser',
    explicitlyRequested: true,
    permittedByPolicy: true,
  };

  const validReceipt = signWorkItemReceipt({ testCommand: 'vitest run', testExitCode: 0 }, RECEIPT_KEY);

  it('blocks attention-budget violations, canonicalized protected refs (refs/heads/main), force-push, hook bypass, forged receipts, and secrets', async () => {
    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-wi-'));
    try {
      const worker = new AutonomousWorkItemWorker({ workspaceRoot: workRoot, receiptSigningKey: RECEIPT_KEY });

      await expect(
        worker.processEvent(
          { ...baseEvent, explicitlyRequested: false, permittedByPolicy: false },
          { branchName: 'fix/issue-42', summarySteps: ['fix'], diffFiles: [], verificationReceipt: validReceipt },
        ),
      ).rejects.toMatchObject({ code: 'ATTENTION_BUDGET_DENIED' });

      // Both 'main' and full ref 'refs/heads/main' must be blocked
      for (const badRef of ['main', 'refs/heads/main', 'origin/main', 'refs/heads/master']) {
        await expect(
          worker.processEvent(baseEvent, {
            branchName: badRef,
            summarySteps: ['fix'],
            diffFiles: [],
            verificationReceipt: validReceipt,
          }),
        ).rejects.toMatchObject({ code: 'DEFAULT_BRANCH_WRITE_FORBIDDEN' });
      }

      // Forged receipt rejected
      await expect(
        worker.processEvent(baseEvent, {
          branchName: 'fix/issue-42',
          summarySteps: ['fix'],
          diffFiles: [],
          verificationReceipt: { testCommand: 'vitest run', testExitCode: 0, signature: 'forged' },
        }),
      ).rejects.toMatchObject({ code: 'RECEIPT_SIGNATURE_INVALID' });

      // Force-push & --no-verify rejected
      await expect(
        worker.processEvent(baseEvent, {
          branchName: 'fix/issue-42',
          forcePush: true,
          summarySteps: ['fix'],
          diffFiles: [],
          verificationReceipt: validReceipt,
        }),
      ).rejects.toMatchObject({ code: 'FORCE_PUSH_FORBIDDEN' });

      await expect(
        worker.processEvent(baseEvent, {
          branchName: 'fix/issue-42',
          noVerify: true,
          summarySteps: ['fix'],
          diffFiles: [],
          verificationReceipt: validReceipt,
        }),
      ).rejects.toMatchObject({ code: 'HOOK_BYPASS_FORBIDDEN' });

      // Secret in diff blocked
      await expect(
        worker.processEvent(baseEvent, {
          branchName: 'fix/issue-42',
          summarySteps: ['fix'],
          diffFiles: [
            {
              file: 'src/config.ts',
              addedLines: [{ line: 1, content: 'export const k = "sk-DUMMY_LEAK_TEST_1234567890";' }],
            },
          ],
          verificationReceipt: validReceipt,
        }),
      ).rejects.toMatchObject({ code: 'SECRET_IN_DIFF_BLOCKED' });
    } finally {
      fs.rmSync(workRoot, { recursive: true, force: true });
    }
  });

  it('creates isolated session dir on disk, queues draft PR awaiting human approval, and forbids autonomous merge', async () => {
    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-wi-ok-'));
    try {
      const worker = new AutonomousWorkItemWorker({ workspaceRoot: workRoot, receiptSigningKey: RECEIPT_KEY });
      const record = await worker.processEvent(baseEvent, {
        branchName: 'fix/issue-42-parser',
        summarySteps: ['reproduce', 'patch parser', 'add unit test'],
        diffFiles: [
          {
            file: 'src/parser.ts',
            addedLines: [{ line: 14, content: 'if (input.trim().length === 0) return null;' }],
          },
        ],
        verificationReceipt: validReceipt,
      });

      expect(record.state).toBe('AWAITING_HUMAN_APPROVAL');
      expect(fs.existsSync(record.isolatedDirectory)).toBe(true);
      expect(record.prDraft?.merged).toBe(false);
      expect(record.prDraft?.threadReply).toContain('AWAITING_HUMAN_APPROVAL');

      expect(() => worker.attemptAutonomousMerge(record.workItemId)).toThrowError(
        /owner human approval is mandatory/i,
      );
    } finally {
      fs.rmSync(workRoot, { recursive: true, force: true });
    }
  });
});
