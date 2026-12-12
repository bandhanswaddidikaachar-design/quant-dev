import { describe, expect, it } from 'vitest';
import {
  ClawpatchReviewer,
  signFindingApproval,
  signTestReceipt,
} from '../../src/review/clawpatch.js';

const SIGNING_KEY = 'quant-dev-clawpatch-signing-key-0123456789';

describe('Phase 3 E2 — clawpatch Finding-Centric Review', () => {
  const passReceipt = signTestReceipt(
    { command: 'vitest run', exitCode: 0, passed: 10, failed: 0 },
    SIGNING_KEY,
  );
  const failBefore = signTestReceipt(
    { command: 'vitest run', exitCode: 1, passed: 9, failed: 1 },
    SIGNING_KEY,
  );

  it('requires authorized signed finding approvals, signed test receipts, clean worktrees, and strict scope', () => {
    const reviewer = new ClawpatchReviewer({
      signingKey: SIGNING_KEY,
      authorizedApprovers: ['owner@quantrinity.in'],
    });
    reviewer.registerFinding({
      findingId: 'F-101',
      severity: 'P0',
      ruleId: 'OCR_SQLI_INTERPOLATION',
      file: 'src/db/query.ts',
      line: 42,
      message: 'Parameterized query required',
    });

    // Unauthorized approver rejected
    const fakeSig = signFindingApproval('F-101', 'attacker@evil.test', SIGNING_KEY);
    expect(() => reviewer.approveFinding('F-101', 'attacker@evil.test', fakeSig)).toThrowError(/not authorized/i);

    // Forged signature rejected
    expect(() => reviewer.approveFinding('F-101', 'owner@quantrinity.in', 'bad-sig')).toThrowError(/Invalid approval signature/i);

    // Valid authorized signature succeeds
    const validSig = signFindingApproval('F-101', 'owner@quantrinity.in', SIGNING_KEY);
    reviewer.approveFinding('F-101', 'owner@quantrinity.in', validSig);

    // Unsigned/forged afterTest receipt rejected
    expect(() =>
      reviewer.applyFix({
        findingId: 'F-101',
        worktreeClean: true,
        isolatedWorktreePath: '/tmp/wt-1',
        hunks: [{ file: 'src/db/query.ts', diff: '+fixed' }],
        beforeTest: failBefore,
        afterTest: { ...passReceipt, signature: 'forged-receipt' },
      }),
    ).toThrowError(/receipt signature is invalid/i);

    // Drive-by edit rejected
    expect(() =>
      reviewer.applyFix({
        findingId: 'F-101',
        worktreeClean: true,
        isolatedWorktreePath: '/tmp/wt-1',
        hunks: [
          { file: 'src/db/query.ts', diff: '+fixed' },
          { file: 'src/unrelated.ts', diff: '+drive-by' },
        ],
        beforeTest: failBefore,
        afterTest: passReceipt,
      }),
    ).toThrowError(/Drive-by edit rejected/i);

    // Valid scoped patch with signed approval + signed receipt succeeds
    const applied = reviewer.applyFix({
      findingId: 'F-101',
      worktreeClean: true,
      isolatedWorktreePath: '/tmp/wt-1',
      hunks: [{ file: 'src/db/query.ts', diff: '+db.query("SELECT * FROM t WHERE id=$1", [id])' }],
      beforeTest: failBefore,
      afterTest: passReceipt,
    });
    expect(applied.findingId).toBe('F-101');
    expect(applied.filesTouched).toEqual(['src/db/query.ts']);
    expect(applied.patchDigest).toMatch(/^[0-9a-f]{64}$/);
  });
});
