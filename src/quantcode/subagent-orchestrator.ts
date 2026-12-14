import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HarnessResult, HarnessRunOptions } from '../harness/agent-harness.js';
import { CANONICAL_QUANT_V1_ENDPOINT, OpenCodeHarnessAdapter } from '../harness/opencode-adapter.js';
import type { SubagentWorkSpec } from './types.js';
import { QuantCodeError } from './verification-gate.js';

export interface SubagentOrchestratorOptions {
  readonly workspaceRoot: string;
  readonly adapter?: OpenCodeHarnessAdapter;
  readonly runOptions?: Partial<Omit<HarnessRunOptions, 'workspace'>>;
}

export interface SubagentWorkerOutcome {
  readonly workerId: string;
  readonly role: string;
  readonly ownedPaths: readonly string[];
  readonly worktreeDir: string;
  readonly ok: boolean;
  readonly result?: HarnessResult;
  readonly error?: { readonly code?: string; readonly message: string };
}

export interface ParallelWorktreeManifest {
  readonly sessionTag: string;
  readonly workspaceRoot: string;
  readonly v1Endpoint: string;
  readonly conflictFree: true;
  readonly allSucceeded: boolean;
  readonly workers: readonly SubagentWorkerOutcome[];
}

export function normalizePosixOwnedPath(rawPath: string): string {
  const converted = rawPath.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  const trimmed = converted.replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  if (!trimmed || trimmed === '.' || trimmed.split('/').some((seg) => seg === '..')) {
    throw new QuantCodeError(
      'INVALID_QUANTCODE_REQUEST',
      `Invalid ownedPath "${rawPath}": must be a normalized non-empty relative path without traversal`,
      400,
    );
  }
  return trimmed;
}

function pathsConflict(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * Coordinates concurrent OpenCode subagent workers across disjoint path scopes
 * in isolated worktree directories, rejecting overlapping or nested ownership
 * before any execution begins.
 */
export class ParallelWorktreeOrchestrator {
  private readonly workspaceRoot: string;
  private readonly adapter: OpenCodeHarnessAdapter;
  private readonly runOptions: Partial<Omit<HarnessRunOptions, 'workspace'>>;

  constructor(options: SubagentOrchestratorOptions) {
    if (!options?.workspaceRoot?.trim()) {
      throw new QuantCodeError('INVALID_QUANTCODE_REQUEST', 'workspaceRoot is required for orchestrator', 400);
    }
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.adapter = options.adapter ?? new OpenCodeHarnessAdapter();
    this.runOptions = options.runOptions ?? {};
  }

  public validateDisjointOwnership(
    specs: readonly SubagentWorkSpec[],
  ): readonly { readonly spec: SubagentWorkSpec; readonly normalizedPaths: readonly string[] }[] {
    if (!Array.isArray(specs) || specs.length === 0) {
      throw new QuantCodeError(
        'INVALID_QUANTCODE_REQUEST',
        'At least one SubagentWorkSpec is required for parallel orchestration',
        400,
      );
    }

    const seenIds = new Set<string>();
    const normalizedEntries: { spec: SubagentWorkSpec; normalizedPaths: string[] }[] = [];

    for (const spec of specs) {
      const id = spec.id?.trim();
      if (!id || !spec.role?.trim() || !Array.isArray(spec.ownedPaths) || spec.ownedPaths.length === 0) {
        throw new QuantCodeError(
          'INVALID_QUANTCODE_REQUEST',
          'Each SubagentWorkSpec requires id, role, non-empty ownedPaths, and task',
          400,
        );
      }
      if (seenIds.has(id)) {
        throw new QuantCodeError(
          'WORKTREE_PATH_CONFLICT',
          `Duplicate subagent worker id "${id}"`,
          409,
          { workerId: id },
        );
      }
      seenIds.add(id);

      const normalizedPaths = spec.ownedPaths.map((p: string) => normalizePosixOwnedPath(p));
      for (const prev of normalizedEntries) {
        for (const pathA of prev.normalizedPaths) {
          for (const pathB of normalizedPaths) {
            if (pathsConflict(pathA, pathB)) {
              throw new QuantCodeError(
                'WORKTREE_PATH_CONFLICT',
                `Owned path conflict between workers "${prev.spec.id}" (${pathA}) and "${id}" (${pathB})`,
                409,
                {
                  workerA: prev.spec.id,
                  workerB: id,
                  pathA,
                  pathB,
                },
              );
            }
          }
        }
      }

      normalizedEntries.push({ spec, normalizedPaths });
    }

    return normalizedEntries;
  }

  public async execute(specs: readonly SubagentWorkSpec[]): Promise<ParallelWorktreeManifest> {
    const validated = this.validateDisjointOwnership(specs);
    const sessionTag = `qc_${randomUUID().slice(0, 8)}`;
    const v1Endpoint = this.runOptions.v1Endpoint ?? CANONICAL_QUANT_V1_ENDPOINT;

    const prepared = validated.map(({ spec, normalizedPaths }) => {
      const safeId = spec.id.trim().replace(/[^A-Za-z0-9_.-]/g, '_');
      const worktreeDir = path.join(this.workspaceRoot, 'worktrees', `${sessionTag}-${safeId}`);
      fs.mkdirSync(worktreeDir, { recursive: true });
      return { spec, normalizedPaths, worktreeDir };
    });

    const settled = await Promise.allSettled(
      prepared.map(({ spec, worktreeDir }) =>
        this.adapter.run(spec.task, {
          workspace: worktreeDir,
          tools: this.runOptions.tools ?? ['read', 'grep', 'glob', 'edit', 'test'],
          budgetUsd: this.runOptions.budgetUsd ?? 1,
          timeoutMs: this.runOptions.timeoutMs,
          v1Endpoint,
          env: this.runOptions.env,
        }),
      ),
    );

    const workers: SubagentWorkerOutcome[] = prepared.map((entry, idx) => {
      const res = settled[idx]!;
      if (res.status === 'fulfilled') {
        return Object.freeze({
          workerId: entry.spec.id,
          role: entry.spec.role,
          ownedPaths: Object.freeze([...entry.normalizedPaths]),
          worktreeDir: entry.worktreeDir,
          ok: res.value.ok,
          result: res.value,
        });
      }
      const err = res.reason as { code?: string; message?: string } | undefined;
      return Object.freeze({
        workerId: entry.spec.id,
        role: entry.spec.role,
        ownedPaths: Object.freeze([...entry.normalizedPaths]),
        worktreeDir: entry.worktreeDir,
        ok: false,
        error: {
          ...(err?.code ? { code: err.code } : {}),
          message: err?.message ?? String(res.reason),
        },
      });
    });

    return Object.freeze({
      sessionTag,
      workspaceRoot: this.workspaceRoot,
      v1Endpoint,
      conflictFree: true as const,
      allSucceeded: workers.every((w) => w.ok),
      workers: Object.freeze(workers),
    });
  }
}
