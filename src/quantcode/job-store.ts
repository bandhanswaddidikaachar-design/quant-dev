import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { QuantCodeJobRecord } from './gitea-webhook-dispatcher.js';

export const QUANTCODE_JOB_STATE_VERSION = 1;
export const QUANTCODE_JOB_STATE_FILENAME = 'quantcode-jobs.json';

export interface QuantCodePersistedState {
  readonly version: number;
  readonly savedAt: string;
  readonly jobs: readonly QuantCodeJobRecord[];
  readonly activeJobByIssue: Readonly<Record<string, string>>;
  readonly processedKeys: ReadonlyArray<readonly [string, number]>;
  readonly usedBranchesByRepo: Readonly<Record<string, readonly string[]>>;
}

export interface QuantCodeJobStore {
  readonly kind: string;
  load(): QuantCodePersistedState | null;
  save(state: QuantCodePersistedState): void;
}

export class JsonFileQuantCodeJobStore implements QuantCodeJobStore {
  public readonly kind = 'json-file' as const;
  public readonly filePath: string;

  constructor(filePath: string) {
    if (typeof filePath !== 'string' || filePath.trim().length === 0) {
      throw new Error('QuantCode job store file path is required');
    }
    this.filePath = path.resolve(filePath);
  }

  public load(): QuantCodePersistedState | null {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.quarantineCorrupt();
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.quarantineCorrupt();
      return null;
    }
    const state = parsed as Partial<QuantCodePersistedState>;
    if (state.version !== QUANTCODE_JOB_STATE_VERSION || !Array.isArray(state.jobs)) {
      this.quarantineCorrupt();
      return null;
    }
    const jobs = state.jobs.filter(isValidJob);
    const activeJobByIssue: Record<string, string> = {};
    if (state.activeJobByIssue && typeof state.activeJobByIssue === 'object') {
      for (const [key, value] of Object.entries(state.activeJobByIssue)) {
        if (typeof value === 'string') activeJobByIssue[key] = value;
      }
    }
    const processedKeys: Array<readonly [string, number]> = [];
    if (Array.isArray(state.processedKeys)) {
      for (const entry of state.processedKeys) {
        if (
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === 'string' &&
          typeof entry[1] === 'number' &&
          Number.isFinite(entry[1])
        ) {
          processedKeys.push([entry[0], entry[1]]);
        }
      }
    }
    const usedBranchesByRepo: Record<string, string[]> = {};
    if (state.usedBranchesByRepo && typeof state.usedBranchesByRepo === 'object') {
      for (const [repo, branches] of Object.entries(state.usedBranchesByRepo)) {
        if (Array.isArray(branches)) {
          usedBranchesByRepo[repo] = branches.filter((b): b is string => typeof b === 'string');
        }
      }
    }
    return Object.freeze({
      version: QUANTCODE_JOB_STATE_VERSION,
      savedAt: typeof state.savedAt === 'string' ? state.savedAt : new Date(0).toISOString(),
      jobs: Object.freeze(jobs),
      activeJobByIssue: Object.freeze(activeJobByIssue),
      processedKeys: Object.freeze(processedKeys),
      usedBranchesByRepo: Object.freeze(usedBranchesByRepo),
    });
  }

  public save(state: QuantCodePersistedState): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload = JSON.stringify({ ...state, version: QUANTCODE_JOB_STATE_VERSION });
    const tmp = `${this.filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    let fd: number | undefined;
    try {
      fd = fs.openSync(tmp, 'w', 0o600);
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(tmp, this.filePath);
      try {
        const dirFd = fs.openSync(dir, 'r');
        try {
          fs.fsyncSync(dirFd);
        } finally {
          fs.closeSync(dirFd);
        }
      } catch {
      }
    } catch (err) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
        }
      }
      try {
        fs.unlinkSync(tmp);
      } catch {
      }
      throw err;
    }
  }

  private quarantineCorrupt(): void {
    try {
      fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
    } catch {
    }
  }
}

function isValidJob(value: unknown): value is QuantCodeJobRecord {
  if (!value || typeof value !== 'object') return false;
  const job = value as Partial<QuantCodeJobRecord>;
  return (
    typeof job.jobId === 'string' &&
    job.jobId.length > 0 &&
    typeof job.idempotencyKey === 'string' &&
    typeof job.repoFullName === 'string' &&
    typeof job.issueNumber === 'number' &&
    typeof job.branchName === 'string' &&
    typeof job.status === 'string' &&
    typeof job.createdAt === 'string' &&
    typeof job.updatedAt === 'string'
  );
}
