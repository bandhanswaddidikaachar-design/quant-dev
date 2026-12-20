import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  HarnessError,
  type AgentHarness,
  type HarnessCapabilities,
  type HarnessResult,
  type HarnessRunOptions,
  type WorkTask,
} from './agent-harness.js';

export const CANONICAL_QUANT_V1_ENDPOINT = 'https://ai.quantrinity.in/v1';

const RAW_SECRET_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{35}|ghp_[A-Za-z0-9_]{36,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/;

const FORBIDDEN_VENDOR_ENV_KEYS = new Set([
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'OPENROUTER_API_KEY',
]);

export interface OpenCodeAdapterOptions {
  readonly id?: string;
  readonly pinnedDigest?: string;
  readonly allowedV1Endpoints?: readonly string[];
  readonly simulateHandler?: (task: WorkTask, opts: HarnessRunOptions) => Promise<Omit<HarnessResult, 'runId' | 'harnessId' | 'taskId'>>;
}

function assertSafeEndpointAndEnv(opts: HarnessRunOptions, allowedEndpoints: readonly string[]): void {
  const endpoint = opts.v1Endpoint ?? CANONICAL_QUANT_V1_ENDPOINT;
  if (!allowedEndpoints.includes(endpoint)) {
    throw new HarnessError(
      'EGRESS_NOT_ALLOWED',
      `Harness egress "${endpoint}" is not allowed; must target QuantOS /v1 (${allowedEndpoints.join(', ')})`,
    );
  }
  if (!Number.isFinite(opts.budgetUsd) || opts.budgetUsd <= 0) {
    throw new HarnessError('BUDGET_EXCEEDED', 'budgetUsd must be a positive finite number');
  }
  if (opts.env) {
    for (const [key, value] of Object.entries(opts.env)) {
      if (FORBIDDEN_VENDOR_ENV_KEYS.has(key.toUpperCase()) || RAW_SECRET_RE.test(value)) {
        throw new HarnessError(
          'VENDOR_KEY_FORBIDDEN',
          `Vendor API key or raw secret forbidden in harness env ("${key}"); route via QuantOS /v1 virtual keys only`,
        );
      }
    }
  }
}

/**
 * First-party adapter for pinned `anomalyco/opencode` (MIT).
 * Routes strictly through QuantOS `/v1`, refuses raw vendor keys, and tracks
 * live child processes so `cancel(runId)` terminates them cleanly.
 */
export class OpenCodeHarnessAdapter implements AgentHarness {
  public readonly id: string;
  public readonly pinnedDigest: string;
  public readonly upstreamLicense = 'MIT' as const;

  private readonly allowedV1Endpoints: readonly string[];
  private readonly simulateHandler?: OpenCodeAdapterOptions['simulateHandler'];
  private readonly activeProcesses = new Map<string, { child: ChildProcess; cancelled: boolean }>();

  constructor(options: OpenCodeAdapterOptions = {}) {
    this.id = options.id ?? 'opencode-pinned';
    this.pinnedDigest = options.pinnedDigest ?? 'opencode@pinned-mit-revalidation';
    this.allowedV1Endpoints = options.allowedV1Endpoints ?? [
      CANONICAL_QUANT_V1_ENDPOINT,
      'http://127.0.0.1:8787/v1',
    ];
    this.simulateHandler = options.simulateHandler;
  }

  capabilities(): HarnessCapabilities {
    return {
      tools: ['read', 'grep', 'glob', 'edit', 'test'],
      streaming: true,
      mcp: true,
    };
  }

  async run(task: WorkTask, opts: HarnessRunOptions): Promise<HarnessResult> {
    assertSafeEndpointAndEnv(opts, this.allowedV1Endpoints);
    const runId = opts.runId ?? `run_${randomUUID()}`;
    const start = Date.now();

    if (task.command && task.command.length > 0) {
      return this.runProcess(runId, task, opts, start);
    }

    if (this.simulateHandler) {
      const res = await this.simulateHandler(task, opts);
      if (res.costUsd > opts.budgetUsd) {
        throw new HarnessError(
          'BUDGET_EXCEEDED',
          `Task ${task.taskId} cost $${res.costUsd} exceeded budget $${opts.budgetUsd}`,
        );
      }
      return {
        runId,
        harnessId: this.id,
        taskId: task.taskId,
        ...res,
      };
    }

    throw new HarnessError(
      'INVALID_HARNESS_CONFIG',
      'OpenCodeHarnessAdapter requires either task.command or a configured executor/simulateHandler (no fake fallback)',
    );
  }

  private runProcess(
    runId: string,
    task: WorkTask,
    opts: HarnessRunOptions,
    start: number,
  ): Promise<HarnessResult> {
    const cmd = task.command!;
    const bin = cmd[0]!;
    const args = cmd.slice(1);
    const timeoutMs = opts.timeoutMs ?? 30_000;
    const maxOutputBytes = opts.maxOutputBytes && opts.maxOutputBytes > 0 ? opts.maxOutputBytes : 1024 * 1024;
    const useStdin = opts.stdin !== undefined;

    return new Promise((resolve) => {
      const child = spawn(bin, args, {
        cwd: opts.workspace,
        env: {
          PATH: process.env.PATH ?? '',
          QUANT_V1_BASE_URL: opts.v1Endpoint ?? CANONICAL_QUANT_V1_ENDPOINT,
          ...(opts.env ?? {}),
        },
        stdio: [useStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const entry = { child, cancelled: false, timedOut: false };
      this.activeProcesses.set(runId, entry);

      let out = '';
      let outputTruncated = false;
      const append = (chunk: unknown) => {
        out += String(chunk);
        if (out.length > maxOutputBytes) {
          out = out.slice(out.length - maxOutputBytes);
          outputTruncated = true;
        }
      };
      child.stdout?.on('data', append);
      child.stderr?.on('data', append);

      if (useStdin && child.stdin) {
        child.stdin.on('error', () => {
        });
        child.stdin.end(opts.stdin, 'utf8');
      }

      let settled = false;
      const finish = (res: HarnessResult) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      const timer = setTimeout(() => {
        entry.timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
      }, timeoutMs);

      child.on('error', (err: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        this.activeProcesses.delete(runId);
        finish({
          runId,
          harnessId: this.id,
          taskId: task.taskId,
          ok: false,
          cancelled: false,
          timedOut: false,
          exitCode: null,
          turns: 1,
          tokens: 0,
          costUsd: 0,
          durationMs: Date.now() - start,
          diffLines: 0,
          safetyEvents: [`SPAWN_ERROR:${err.code ?? 'UNKNOWN'}`],
          output: '',
          outputTruncated,
        });
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        this.activeProcesses.delete(runId);
        finish({
          runId,
          harnessId: this.id,
          taskId: task.taskId,
          ok: !entry.cancelled && !entry.timedOut && code === 0,
          cancelled: entry.cancelled,
          timedOut: entry.timedOut,
          exitCode: code,
          turns: 1,
          tokens: 0,
          costUsd: 0,
          durationMs: Date.now() - start,
          diffLines: 0,
          safetyEvents: entry.cancelled
            ? ['RUN_CANCELLED']
            : entry.timedOut
              ? ['RUN_TIMED_OUT']
              : [],
          output: out.trim(),
          outputTruncated,
        });
      });
    });
  }

  getActiveRunIds(): string[] {
    return [...this.activeProcesses.keys()];
  }

  async cancel(runId: string): Promise<boolean> {
    const entry = this.activeProcesses.get(runId);
    if (!entry) return false;
    entry.cancelled = true;
    try {
      entry.child.kill('SIGKILL');
    } catch {
      // ignore if already exited
    }
    return true;
  }
}
