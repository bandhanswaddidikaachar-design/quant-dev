import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { CANONICAL_QUANT_V1_ENDPOINT } from '../harness/opencode-adapter.js';

export type AcpxErrorCode =
  | 'READ_ONLY_WRITE_DENIED'
  | 'DIRTY_WORKTREE_DENIED'
  | 'GRANT_EXPIRED'
  | 'GRANT_INVALID_SIGNATURE'
  | 'GRANT_SCOPE_MISMATCH'
  | 'VENDOR_KEY_FORBIDDEN'
  | 'SESSION_NOT_FOUND';

export class AcpxBridgeError extends Error {
  public readonly code: AcpxErrorCode;

  constructor(code: AcpxErrorCode, message: string) {
    super(message);
    this.name = 'AcpxBridgeError';
    this.code = code;
  }
}

export interface ScopedRepoGrantPayload {
  readonly grantId: string;
  readonly repo: string;
  readonly actor: string;
  readonly operations: readonly ('read' | 'write')[];
  readonly expiresAtMs: number;
}

export interface ScopedRepoGrant extends ScopedRepoGrantPayload {
  readonly signature: string;
}

export interface AcpxSessionConfig {
  readonly repo: string;
  readonly workspaceDir: string;
  readonly mode?: 'read-only' | 'write';
  readonly writeScope?: readonly string[];
  readonly worktreeClean: boolean;
  readonly grant: ScopedRepoGrant;
  readonly v1Endpoint?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface AcpxSessionRecord {
  readonly sessionId: string;
  readonly repo: string;
  readonly mode: 'read-only' | 'write';
  readonly writeScope: readonly string[];
  readonly v1Endpoint: string;
}

const RAW_SECRET_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{35}|ghp_[A-Za-z0-9_]{36,})\b/;

export function signScopedRepoGrant(payload: ScopedRepoGrantPayload, signingKey: string): ScopedRepoGrant {
  const canonical = JSON.stringify({
    grantId: payload.grantId,
    repo: payload.repo,
    actor: payload.actor,
    operations: [...payload.operations].sort(),
    expiresAtMs: payload.expiresAtMs,
  });
  const signature = createHmac('sha256', signingKey).update(canonical, 'utf8').digest('hex');
  return { ...payload, signature };
}

function verifyGrantSignature(grant: ScopedRepoGrant, signingKey: string): boolean {
  if (!grant || typeof grant.signature !== 'string') return false;
  const expected = signScopedRepoGrant(grant, signingKey).signature;
  const a = Buffer.from(grant.signature, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * First-party `openclaw/acpx` (MIT) bridge pattern (SPEC §6.3, PLAN §4.2 E2):
 * - Verifies HMAC-SHA256 signed repo grants (prevents caller-forged grants).
 * - Default mode is `read-only`; write mode requires explicit `writeScope` + clean worktree.
 * - Normalizes POSIX paths and rejects `..` traversal outside `writeScope`.
 * - Spawns child processes with minimal sanitized env (never inherits platform secrets).
 */
export class AcpxBridge {
  private readonly sessions = new Map<string, { config: AcpxSessionConfig; record: AcpxSessionRecord; children: Set<ChildProcess> }>();
  private readonly signingKey: string;
  private readonly now: () => number;

  constructor(options: { grantSigningKey: string; now?: () => number }) {
    if (!options?.grantSigningKey || options.grantSigningKey.length < 16) {
      throw new AcpxBridgeError('GRANT_INVALID_SIGNATURE', 'grantSigningKey (>= 16 chars) is required');
    }
    this.signingKey = options.grantSigningKey;
    this.now = options.now ?? (() => Date.now());
  }

  openSession(config: AcpxSessionConfig): AcpxSessionRecord {
    const mode = config.mode ?? 'read-only';
    const v1Endpoint = config.v1Endpoint ?? CANONICAL_QUANT_V1_ENDPOINT;

    if (config.env) {
      for (const [k, v] of Object.entries(config.env)) {
        if (/API_KEY$|SECRET$|TOKEN$/i.test(k) || RAW_SECRET_RE.test(v)) {
          throw new AcpxBridgeError('VENDOR_KEY_FORBIDDEN', `Raw vendor key forbidden in acpx session env ("${k}")`);
        }
      }
    }

    if (!config.grant || !verifyGrantSignature(config.grant, this.signingKey)) {
      throw new AcpxBridgeError('GRANT_INVALID_SIGNATURE', 'Repo grant signature is missing or invalid');
    }
    if (config.grant.expiresAtMs <= this.now()) {
      throw new AcpxBridgeError('GRANT_EXPIRED', `Repo grant ${config.grant.grantId} is expired`);
    }
    if (config.grant.repo !== config.repo) {
      throw new AcpxBridgeError('GRANT_SCOPE_MISMATCH', `Grant repo "${config.grant.repo}" does not match "${config.repo}"`);
    }
    if (!config.grant.operations.includes(mode === 'write' ? 'write' : 'read')) {
      throw new AcpxBridgeError('GRANT_SCOPE_MISMATCH', `Grant does not permit "${mode}" operation`);
    }

    if (mode === 'write') {
      if (!config.worktreeClean) {
        throw new AcpxBridgeError('DIRTY_WORKTREE_DENIED', 'Write-mode acpx session requires a clean isolated worktree');
      }
      if (!config.writeScope || config.writeScope.length === 0) {
        throw new AcpxBridgeError('READ_ONLY_WRITE_DENIED', 'Write-mode acpx session requires an explicit non-empty writeScope');
      }
    }

    const record: AcpxSessionRecord = {
      sessionId: `acpx_${randomUUID()}`,
      repo: config.repo,
      mode,
      writeScope: mode === 'write' ? [...(config.writeScope ?? [])] : [],
      v1Endpoint,
    };
    this.sessions.set(record.sessionId, { config, record, children: new Set() });
    return record;
  }

  assertCanWrite(sessionId: string, targetPath: string): void {
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new AcpxBridgeError('SESSION_NOT_FOUND', `Unknown session ${sessionId}`);
    if (entry.config.grant.expiresAtMs <= this.now()) {
      throw new AcpxBridgeError('GRANT_EXPIRED', `Grant expired during session ${sessionId}`);
    }
    if (entry.record.mode !== 'write') {
      throw new AcpxBridgeError('READ_ONLY_WRITE_DENIED', `Session ${sessionId} is read-only; write to "${targetPath}" denied`);
    }
    const rawPosix = targetPath.replace(/\\/g, '/');
    if (rawPosix.startsWith('/') || /^[A-Za-z]:/.test(rawPosix) || rawPosix.includes('\0')) {
      throw new AcpxBridgeError('GRANT_SCOPE_MISMATCH', `Absolute or malformed write target "${targetPath}" denied`);
    }
    const norm = path.posix.normalize(rawPosix).replace(/^\.\//, '');
    if (norm === '..' || norm.startsWith('../') || norm.includes('/../')) {
      throw new AcpxBridgeError('GRANT_SCOPE_MISMATCH', `Traversal write target "${targetPath}" denied`);
    }
    const allowed = entry.record.writeScope.some((prefix) => {
      const clean = path.posix.normalize(prefix.replace(/\\/g, '/')).replace(/^\.\//, '').replace(/\/$/, '');
      return norm === clean || norm.startsWith(`${clean}/`);
    });
    if (!allowed) {
      throw new AcpxBridgeError('GRANT_SCOPE_MISMATCH', `Write target "${norm}" is outside session writeScope`);
    }
  }

  spawnTracked(sessionId: string, command: readonly string[]): ChildProcess {
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new AcpxBridgeError('SESSION_NOT_FOUND', `Unknown session ${sessionId}`);
    // Minimal sanitized env: NEVER inherit full process.env secrets.
    const child = spawn(command[0]!, command.slice(1), {
      cwd: entry.config.workspaceDir,
      env: {
        PATH: process.env.PATH ?? '',
        QUANT_V1_BASE_URL: entry.record.v1Endpoint,
        ...(entry.config.env ?? {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    entry.children.add(child);
    child.on('error', () => entry.children.delete(child));
    child.once('close', () => entry.children.delete(child));
    return child;
  }

  async cancelSession(sessionId: string): Promise<{ killedCount: number }> {
    const entry = this.sessions.get(sessionId);
    if (!entry) return { killedCount: 0 };
    let killedCount = 0;
    const waits: Promise<void>[] = [];
    for (const child of entry.children) {
      killedCount += 1;
      waits.push(
        new Promise((resolve) => {
          if (child.exitCode !== null || child.killed) return resolve();
          child.once('close', () => resolve());
          try {
            child.kill('SIGKILL');
          } catch {
            resolve();
          }
        }),
      );
    }
    await Promise.all(waits);
    entry.children.clear();
    this.sessions.delete(sessionId);
    return { killedCount };
  }

  activeChildCount(sessionId: string): number {
    return this.sessions.get(sessionId)?.children.size ?? 0;
  }
}
