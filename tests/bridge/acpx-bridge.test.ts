import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { AcpxBridge, signScopedRepoGrant } from '../../src/bridge/acpx-bridge.js';

const TEST_SIGNING_KEY = 'quant-dev-acpx-test-signing-key-0123456789';

describe('Phase 3 E2 — acpx Bridge', () => {
  const baseGrant = signScopedRepoGrant(
    {
      grantId: 'grant_1',
      repo: 'Kundan854410/quant-dev',
      actor: 'dev-user',
      operations: ['read', 'write'],
      expiresAtMs: Date.now() + 60_000,
    },
    TEST_SIGNING_KEY,
  );

  it('defaults to read-only and blocks writes and forged unsigned grants', () => {
    const bridge = new AcpxBridge({ grantSigningKey: TEST_SIGNING_KEY });

    expect(() =>
      bridge.openSession({
        repo: 'Kundan854410/quant-dev',
        workspaceDir: os.tmpdir(),
        worktreeClean: true,
        grant: { ...baseGrant, signature: 'forged-signature' },
      }),
    ).toThrowError(/signature/i);

    const session = bridge.openSession({
      repo: 'Kundan854410/quant-dev',
      workspaceDir: os.tmpdir(),
      worktreeClean: true,
      grant: baseGrant,
    });
    expect(session.mode).toBe('read-only');
    expect(() => bridge.assertCanWrite(session.sessionId, 'src/index.ts')).toThrowError(/read-only/i);
  });

  it('blocks dirty worktrees, expired grants, traversal write-scope escapes, and vendor keys', () => {
    const bridge = new AcpxBridge({ grantSigningKey: TEST_SIGNING_KEY });

    expect(() =>
      bridge.openSession({
        repo: 'Kundan854410/quant-dev',
        workspaceDir: os.tmpdir(),
        mode: 'write',
        writeScope: ['src/'],
        worktreeClean: false,
        grant: baseGrant,
      }),
    ).toThrowError(/clean isolated worktree/i);

    const expiredGrant = signScopedRepoGrant(
      { ...baseGrant, expiresAtMs: Date.now() - 1 },
      TEST_SIGNING_KEY,
    );
    expect(() =>
      bridge.openSession({
        repo: 'Kundan854410/quant-dev',
        workspaceDir: os.tmpdir(),
        worktreeClean: true,
        grant: expiredGrant,
      }),
    ).toThrowError(/expired/i);

    expect(() =>
      bridge.openSession({
        repo: 'Kundan854410/quant-dev',
        workspaceDir: os.tmpdir(),
        worktreeClean: true,
        grant: baseGrant,
        env: { ANTHROPIC_API_KEY: 'sk-DUMMY_NOT_REAL_1234567890' },
      }),
    ).toThrowError(/vendor key forbidden/i);

    const writeSession = bridge.openSession({
      repo: 'Kundan854410/quant-dev',
      workspaceDir: os.tmpdir(),
      mode: 'write',
      writeScope: ['src/review'],
      worktreeClean: true,
      grant: baseGrant,
    });
    expect(() => bridge.assertCanWrite(writeSession.sessionId, 'src/review/clawpatch.ts')).not.toThrow();
    expect(() => bridge.assertCanWrite(writeSession.sessionId, 'src/review/../../package.json')).toThrowError(
      /outside session writeScope|Traversal/i,
    );
    expect(() => bridge.assertCanWrite(writeSession.sessionId, 'package.json')).toThrowError(/outside session writeScope/i);
  });

  it('propagates cancellation to child processes leaving zero orphans', async () => {
    const bridge = new AcpxBridge({ grantSigningKey: TEST_SIGNING_KEY });
    const session = bridge.openSession({
      repo: 'Kundan854410/quant-dev',
      workspaceDir: os.tmpdir(),
      worktreeClean: true,
      grant: baseGrant,
    });
    bridge.spawnTracked(session.sessionId, [process.execPath, '-e', 'setInterval(() => {}, 1000)']);
    expect(bridge.activeChildCount(session.sessionId)).toBe(1);

    const res = await bridge.cancelSession(session.sessionId);
    expect(res.killedCount).toBe(1);
    expect(bridge.activeChildCount(session.sessionId)).toBe(0);
  });
});
