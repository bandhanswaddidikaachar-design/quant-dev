import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  CodingAgentError,
  type AgentRunRecord,
  type CodingAgentOrchestrator,
  type DispatchAgentRunInput,
} from '../coding-agent-bridge.js';
import {
  CANONICAL_QUANT_V1_ENDPOINT,
  OpenCodeHarnessAdapter,
} from '../harness/opencode-adapter.js';
import type { HarnessRunOptions, HarnessResult } from '../harness/agent-harness.js';
import type { QuantCodeExecutor } from './gitea-webhook-dispatcher.js';

export const QUANTCODE_DEFAULT_OPENCODE_TIMEOUT_MS = 10 * 60_000;
export const QUANTCODE_DEFAULT_OPENCODE_MAX_OUTPUT_BYTES = 1024 * 1024;
export const QUANTCODE_DEFAULT_LOG_TAIL_CHARS = 4000;
export const QUANTCODE_DEFAULT_GATE_TIMEOUT_MS = 5 * 60_000;
export const QUANTCODE_GATES_CONFIG_PATH = '.quantcode/gates.json';

const SAFE_REPO_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const DEFAULT_ALLOWED_ENDPOINTS = [
  CANONICAL_QUANT_V1_ENDPOINT,
  'http://127.0.0.1:8787/v1',
  'http://127.0.0.1:8080/v1/chat/completions',
] as const;

export interface LocalOpenCodeExecutorOptions {
  readonly orchestrator: CodingAgentOrchestrator;
  readonly reposRoot: string;
  readonly opencodeBin: string;
  readonly adapter?: OpenCodeHarnessAdapter;
  readonly allowedV1Endpoints?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly readOnly?: boolean;
  readonly allowUntrustedRepos?: boolean;
  readonly gateTimeoutMs?: number;
  readonly maxLogTailChars?: number;
  readonly now?: () => Date;
}

export interface QuantCodeLocalGateResult {
  readonly name: string;
  readonly command: readonly string[];
  readonly exitCode: number | null;
  readonly ok: boolean;
  readonly timedOut: boolean;
  readonly outputTail: string;
  readonly error: string | null;
}

export type QuantCodeLocalRunStatus = 'COMPLETED' | 'FAILED' | 'CANCELLED';

export interface QuantCodeLocalRunResult {
  readonly runId: string;
  readonly status: QuantCodeLocalRunStatus;
  readonly changedFiles: readonly string[];
  readonly patchRef: string | null;
  readonly exitCode: number | null;
  readonly gateExitCodes: Readonly<Record<string, number | null>>;
  readonly gates: readonly QuantCodeLocalGateResult[];
  readonly logsTail: string;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly readOnly: boolean;
  readonly branchName: string;
  readonly repoPath: string;
  readonly error: string | null;
  readonly durationMs: number;
}

interface ActiveRunContext {
  readonly runId: string;
  readonly input: DispatchAgentRunInput;
  readonly record: AgentRunRecord;
  readonly repoPath: string;
  readonly binaryPath: string;
  readonly routerEndpoint: string;
  readonly readOnly: boolean;
  readonly startedAtMs: number;
}

interface GitResult {
  readonly ok: boolean;
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error: string | null;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function tailOf(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(text.length - maxChars);
}

function resolveExecutablePath(raw: string): string | null {
  const bin = typeof raw === 'string' ? raw.trim() : '';
  if (!bin) return null;
  const hasSeparator = bin.includes('/') || bin.includes('\\');
  const candidates: string[] = [];
  if (path.isAbsolute(bin) || hasSeparator) {
    candidates.push(path.resolve(bin));
  } else {
    const pathEnv = process.env.PATH ?? '';
    const exts =
      process.platform === 'win32'
        ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
            .split(';')
            .filter(Boolean)
        : [''];
    for (const dir of pathEnv.split(path.delimiter)) {
      if (!dir) continue;
      for (const ext of exts) {
        candidates.push(path.join(dir, bin.endsWith(ext) ? bin : `${bin}${ext}`));
      }
    }
  }
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return fs.realpathSync(candidate);
    } catch {
    }
  }
  return null;
}

function runGit(repoDir: string, args: readonly string[], timeoutMs = 30_000): GitResult {
  const res = spawnSync('git', ['-C', repoDir, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    shell: false,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  const error = res.error ? res.error.message : null;
  return {
    ok: !res.error && res.status === 0,
    status: typeof res.status === 'number' ? res.status : null,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error,
  };
}

function resolveSafeRepoCheckout(reposRootRaw: string, owner: string, repoName: string): string {
  const reposRoot = typeof reposRootRaw === 'string' ? reposRootRaw.trim() : '';
  if (!reposRoot) {
    throw new CodingAgentError(
      'INVALID_AGENT_REQUEST',
      'QuantCode repos root is not configured (set QUANTCODE_REPOS_ROOT)',
      422,
    );
  }
  if (
    typeof owner !== 'string' ||
    typeof repoName !== 'string' ||
    !SAFE_REPO_SEGMENT_RE.test(owner) ||
    !SAFE_REPO_SEGMENT_RE.test(repoName) ||
    owner.includes('..') ||
    repoName.includes('..')
  ) {
    throw new CodingAgentError(
      'INVALID_AGENT_REQUEST',
      `Rejected unsafe repository path components '${String(owner)}/${String(repoName)}'`,
      422,
    );
  }
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(reposRoot);
  } catch {
    throw new CodingAgentError(
      'INVALID_AGENT_REQUEST',
      'QuantCode repos root does not exist',
      422,
    );
  }
  if (!fs.statSync(rootReal).isDirectory()) {
    throw new CodingAgentError('INVALID_AGENT_REQUEST', 'QuantCode repos root is not a directory', 422);
  }
  const candidate = path.resolve(rootReal, owner, repoName);
  if (!isInsideRoot(rootReal, candidate)) {
    throw new CodingAgentError(
      'INVALID_AGENT_REQUEST',
      'Repository path escapes the configured QuantCode repos root',
      422,
    );
  }
  let real: string;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    throw new CodingAgentError(
      'INVALID_AGENT_REQUEST',
      `Local checkout for '${owner}/${repoName}' was not found under the repos root`,
      422,
    );
  }
  if (!isInsideRoot(rootReal, real)) {
    throw new CodingAgentError(
      'INVALID_AGENT_REQUEST',
      'Repository checkout symlink escapes the configured QuantCode repos root',
      422,
    );
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new CodingAgentError('INVALID_AGENT_REQUEST', 'Repository checkout is not a directory', 422);
  }
  if (!fs.existsSync(path.join(real, '.git'))) {
    throw new CodingAgentError(
      'INVALID_AGENT_REQUEST',
      `Repository checkout '${owner}/${repoName}' is not a git checkout`,
      422,
    );
  }
  return real;
}

function buildCommand(binaryPath: string, args: readonly string[]): string[] {
  if (/\.(?:mjs|cjs|js)$/i.test(binaryPath)) {
    return [process.execPath, binaryPath, ...args];
  }
  return [binaryPath, ...args];
}

interface GateConfig {
  readonly typecheck?: readonly string[];
  readonly test?: readonly string[];
}

function readGateConfig(repoDir: string): { readonly config: GateConfig; readonly error: string | null } {
  const configPath = path.join(repoDir, QUANTCODE_GATES_CONFIG_PATH);
  if (!fs.existsSync(configPath)) return { config: {}, error: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    return { config: {}, error: 'INVALID_GIT_GATE_CONFIG' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { config: {}, error: 'INVALID_GIT_GATE_CONFIG' };
  }
  const source = parsed as Record<string, unknown>;
  const out: { typecheck?: readonly string[]; test?: readonly string[] } = {};
  for (const key of ['typecheck', 'test'] as const) {
    if (source[key] === undefined) continue;
    const raw = source[key];
    if (
      !Array.isArray(raw) ||
      raw.length === 0 ||
      raw.some((part) => typeof part !== 'string' || part.length === 0 || part.length > 2000)
    ) {
      return { config: {}, error: `INVALID_${key.toUpperCase()}_GATE_CONFIG` };
    }
    out[key] = Object.freeze([...(raw as string[])]);
  }
  return { config: Object.freeze(out), error: null };
}

/**
 * Real local OpenCode executor for QuantCode.
 *
 * - Resolves OWNER/REPO under QUANTCODE_REPOS_ROOT with realpath containment.
 * - Spawns the pinned OpenCode adapter with a configured binary; prompt data is
 *   delivered on stdin, never interpolated into a shell.
 * - Read-only by default. Write mode creates/uses the branch inside the checkout
 *   and stores a patch under `<checkout>/.quantcode/patches/`.
 * - Refuses untrusted/public repos unless `allowUntrustedRepos` is explicitly set.
 * - Never pushes or opens a PR.
 */
export class LocalOpenCodeExecutor implements QuantCodeExecutor {
  public readonly kind = 'opencode-local' as const;

  private readonly orchestrator: CodingAgentOrchestrator;
  private readonly reposRoot: string;
  private readonly opencodeBin: string;
  private readonly adapter: OpenCodeHarnessAdapter;
  private readonly allowedV1Endpoints: ReadonlySet<string>;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly readOnly: boolean;
  private readonly allowUntrustedRepos: boolean;
  private readonly gateTimeoutMs: number;
  private readonly maxLogTailChars: number;
  private readonly now: () => Date;
  private readonly results = new Map<string, QuantCodeLocalRunResult>();
  private readonly cancelledRunIds = new Set<string>();

  constructor(options: LocalOpenCodeExecutorOptions) {
    this.orchestrator = options.orchestrator;
    this.reposRoot = String(options.reposRoot ?? '').trim();
    this.opencodeBin = String(options.opencodeBin ?? '').trim();
    this.timeoutMs = options.timeoutMs ?? QUANTCODE_DEFAULT_OPENCODE_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? QUANTCODE_DEFAULT_OPENCODE_MAX_OUTPUT_BYTES;
    this.readOnly = options.readOnly !== false;
    this.allowUntrustedRepos = options.allowUntrustedRepos === true;
    this.gateTimeoutMs = options.gateTimeoutMs ?? QUANTCODE_DEFAULT_GATE_TIMEOUT_MS;
    this.maxLogTailChars = options.maxLogTailChars ?? QUANTCODE_DEFAULT_LOG_TAIL_CHARS;
    this.now = options.now ?? (() => new Date());
    this.allowedV1Endpoints = new Set<string>([
      ...DEFAULT_ALLOWED_ENDPOINTS,
      ...(options.allowedV1Endpoints ?? []),
    ]);
    this.adapter =
      options.adapter ??
      new OpenCodeHarnessAdapter({
        id: 'opencode-local',
        allowedV1Endpoints: [...this.allowedV1Endpoints],
      });
  }

  public isAvailable(): boolean {
    if (!this.reposRoot || !this.opencodeBin) return false;
    try {
      if (!fs.statSync(this.reposRoot).isDirectory()) return false;
    } catch {
      return false;
    }
    return resolveExecutablePath(this.opencodeBin) !== null;
  }

  public preflightError(): string | null {
    if (!this.reposRoot) return 'QUANTCODE_REPOS_ROOT is not configured';
    if (!this.opencodeBin) return 'QUANTCODE_OPENCODE_BIN is not configured';
    let rootOk = false;
    try {
      rootOk = fs.statSync(this.reposRoot).isDirectory();
    } catch {
      rootOk = false;
    }
    if (!rootOk) return 'QUANTCODE_REPOS_ROOT does not exist or is not a directory';
    if (resolveExecutablePath(this.opencodeBin) === null) {
      return 'QUANTCODE_OPENCODE_BIN was not found';
    }
    return null;
  }

  public dispatchRun(input: DispatchAgentRunInput): AgentRunRecord {
    const binaryPath = resolveExecutablePath(this.opencodeBin);
    if (!binaryPath) {
      throw new CodingAgentError(
        'INVALID_AGENT_REQUEST',
        'QuantCode OpenCode binary is not configured or was not found (set QUANTCODE_OPENCODE_BIN)',
        422,
      );
    }
    if (input?.isUntrustedRepo === true && !this.allowUntrustedRepos) {
      throw new CodingAgentError(
        'UNSAFE_SANDBOX_RUNTIME',
        'opencode-local refuses untrusted repositories unless explicitly allowed (QUANTCODE_ALLOW_UNTRUSTED_LOCAL=1)',
        403,
        { repoFullName: `${input.owner}/${input.repoName}`, reason: 'UNTRUSTED_LOCAL_FORBIDDEN' },
      );
    }
    const repoPath = resolveSafeRepoCheckout(this.reposRoot, input.owner, input.repoName);
    const record = this.orchestrator.dispatchRun(input);
    if (record.sandboxConfig.isPublicOrUntrusted && !this.allowUntrustedRepos) {
      const cancelled = this.orchestrator.cancelRun(record.runId, 'untrusted-local-refused');
      void cancelled;
      throw new CodingAgentError(
        'UNSAFE_SANDBOX_RUNTIME',
        'opencode-local refuses public/untrusted repositories unless explicitly allowed (QUANTCODE_ALLOW_UNTRUSTED_LOCAL=1)',
        403,
        { repoFullName: record.repoFullName, reason: 'UNTRUSTED_LOCAL_FORBIDDEN' },
      );
    }
    const routerEndpoint = record.routerConfig.routerEndpoint;
    if (!this.allowedV1Endpoints.has(routerEndpoint)) {
      this.orchestrator.cancelRun(record.runId, 'router-endpoint-not-allowed');
      throw new CodingAgentError(
        'INVALID_AGENT_REQUEST',
        `Router endpoint '${routerEndpoint}' is not allowed for the local OpenCode executor`,
        422,
      );
    }

    const context: ActiveRunContext = {
      runId: record.runId,
      input,
      record,
      repoPath,
      binaryPath,
      routerEndpoint,
      readOnly: this.readOnly,
      startedAtMs: Date.now(),
    };
    void Promise.resolve().then(() => this.executeRun(context));
    return record;
  }

  public getRun(runId: string): AgentRunRecord | undefined {
    return this.orchestrator.getRun(runId);
  }

  public cancelRun(runId: string, reason = 'cancelled'): AgentRunRecord {
    const existing = this.orchestrator.getRun(runId);
    if (!existing) {
      throw new CodingAgentError('RUN_NOT_FOUND', `Agent run '${runId}' not found`, 404);
    }
    if (existing.status === 'COMPLETED') {
      throw new CodingAgentError(
        'RUN_ALREADY_COMPLETED',
        `Agent run '${runId}' has already completed`,
        409,
      );
    }
    if (existing.status === 'CANCELLED') return existing;
    this.cancelledRunIds.add(runId);
    void this.adapter.cancel(runId).catch(() => false);
    return this.orchestrator.cancelRun(runId, reason);
  }

  public getResult(runId: string): QuantCodeLocalRunResult | undefined {
    return this.results.get(runId);
  }

  public getResults(): readonly QuantCodeLocalRunResult[] {
    return Object.freeze([...this.results.values()]);
  }

  private async executeRun(context: ActiveRunContext): Promise<void> {
    const { runId, record, repoPath, readOnly } = context;
    let statusSnapshotBefore: string | null = null;

    if (this.cancelledRunIds.has(runId)) {
      this.finalize(context, {
        status: 'CANCELLED',
        cancelled: true,
        timedOut: false,
        exitCode: null,
        changedFiles: [],
        patchRef: null,
        gates: [],
        logsTail: '',
        error: null,
      });
      return;
    }

    try {
      if (!readOnly) {
        const checkout = runGit(repoPath, ['checkout', '-B', record.workingBranch], 30_000);
        if (!checkout.ok) {
          throw new Error(
            `Unable to create branch '${record.workingBranch}': ${checkout.error ?? checkout.stderr.trim()}`,
          );
        }
      } else {
        const before = runGit(repoPath, ['status', '--porcelain'], 15_000);
        statusSnapshotBefore = before.stdout;
      }

      if (this.cancelledRunIds.has(runId)) {
        this.finalize(context, {
          status: 'CANCELLED',
          cancelled: true,
          timedOut: false,
          exitCode: null,
          changedFiles: [],
          patchRef: null,
          gates: [],
          logsTail: '',
          error: null,
        });
        return;
      }

      const args = [
        'run',
        '--repo',
        repoPath,
        '--branch',
        record.workingBranch,
        '--model',
        record.routerConfig.model,
        '--server',
        context.routerEndpoint,
        readOnly ? '--read-only' : '--write',
      ];
      const command = buildCommand(context.binaryPath, args);
      const runOptions: HarnessRunOptions = {
        workspace: repoPath,
        tools: readOnly ? ['read', 'grep', 'glob'] : ['read', 'grep', 'glob', 'edit', 'test'],
        budgetUsd: 1,
        timeoutMs: this.timeoutMs,
        v1Endpoint: context.routerEndpoint,
        runId,
        stdin: record.prompt,
        maxOutputBytes: this.maxOutputBytes,
      };
      const harness = await this.adapter.run(
        { taskId: runId, kind: 'custom', prompt: record.prompt, command },
        runOptions,
      );

      if (this.cancelledRunIds.has(runId) || harness.cancelled || record.status === 'CANCELLED') {
        this.finalize(context, {
          status: 'CANCELLED',
          cancelled: true,
          timedOut: harness.timedOut === true,
          exitCode: harness.exitCode ?? null,
          changedFiles: [],
          patchRef: null,
          gates: [],
          logsTail: tailOf(harness.output, this.maxLogTailChars),
          error: null,
        });
        return;
      }

      if (harness.timedOut === true) {
        this.finalize(context, {
          status: 'FAILED',
          cancelled: false,
          timedOut: true,
          exitCode: harness.exitCode ?? null,
          changedFiles: [],
          patchRef: null,
          gates: [],
          logsTail: tailOf(harness.output, this.maxLogTailChars),
          error: 'OPENCODE_TIMEOUT',
        });
        return;
      }

      if (!harness.ok) {
        const spawnEvent = harness.safetyEvents.find((e) => e.startsWith('SPAWN_ERROR:'));
        this.finalize(context, {
          status: 'FAILED',
          cancelled: false,
          timedOut: false,
          exitCode: harness.exitCode ?? null,
          changedFiles: [],
          patchRef: null,
          gates: [],
          logsTail: tailOf(harness.output, this.maxLogTailChars),
          error: spawnEvent ?? `OPENCODE_EXIT_${harness.exitCode ?? 'UNKNOWN'}`,
        });
        return;
      }

      const gateConfig = readGateConfig(repoPath);
      if (gateConfig.error) {
        this.finalize(context, {
          status: 'FAILED',
          cancelled: false,
          timedOut: false,
          exitCode: harness.exitCode ?? 0,
          changedFiles: [],
          patchRef: null,
          gates: [],
          logsTail: tailOf(harness.output, this.maxLogTailChars),
          error: gateConfig.error,
        });
        return;
      }
      const gates: QuantCodeLocalGateResult[] = [];
      for (const name of ['typecheck', 'test'] as const) {
        const gateCommand = gateConfig.config[name];
        if (!gateCommand) continue;
        const [bin = '', ...gateArgs] = gateCommand;
        const res = spawnSync(bin, gateArgs, {
          cwd: repoPath,
          encoding: 'utf8',
          timeout: this.gateTimeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          shell: false,
          env: process.env,
        });
        const timedOut = Boolean(res.error && (res.error as NodeJS.ErrnoException).code === 'ETIMEDOUT');
        const exitCode = typeof res.status === 'number' ? res.status : null;
        const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
        gates.push(
          Object.freeze({
            name,
            command: gateCommand,
            exitCode,
            ok: !res.error && exitCode === 0,
            timedOut,
            outputTail: tailOf(output, this.maxLogTailChars),
            error: res.error ? res.error.message : null,
          }),
        );
      }
      if (gates.some((g) => !g.ok)) {
        this.finalize(context, {
          status: 'FAILED',
          cancelled: false,
          timedOut: gates.some((g) => g.timedOut),
          exitCode: harness.exitCode ?? 0,
          changedFiles: [],
          patchRef: null,
          gates,
          logsTail: tailOf(harness.output, this.maxLogTailChars),
          error: `GATE_FAILED:${gates.filter((g) => !g.ok).map((g) => g.name).join(',')}`,
        });
        return;
      }

      let statusSnapshotAfter: string | null = null;
      if (readOnly) {
        const after = runGit(repoPath, ['status', '--porcelain'], 15_000);
        statusSnapshotAfter = after.stdout;
        if (statusSnapshotBefore !== statusSnapshotAfter) {
          this.finalize(context, {
            status: 'FAILED',
            cancelled: false,
            timedOut: false,
            exitCode: harness.exitCode ?? 0,
            changedFiles: [],
            patchRef: null,
            gates,
            logsTail: tailOf(harness.output, this.maxLogTailChars),
            error: 'READ_ONLY_VIOLATION',
          });
          return;
        }
      }

      let changedFiles: string[] = [];
      let patchRef: string | null = null;
      if (!readOnly) {
        const add = runGit(
          repoPath,
          ['add', '-A', '--', '.', ':(exclude).quantcode'],
          60_000,
        );
        if (!add.ok) {
          throw new Error(`git add failed: ${add.error ?? add.stderr.trim()}`);
        }
        const names = runGit(repoPath, ['diff', '--cached', '--name-only'], 30_000);
        if (!names.ok) {
          throw new Error(`git diff names failed: ${names.error ?? names.stderr.trim()}`);
        }
        const diff = runGit(repoPath, ['diff', '--cached', '--binary'], 60_000);
        if (!diff.ok) {
          throw new Error(`git diff failed: ${diff.error ?? diff.stderr.trim()}`);
        }
        changedFiles = names.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
        const patchDir = path.join(repoPath, '.quantcode', 'patches');
        fs.mkdirSync(patchDir, { recursive: true });
        const patchDirReal = fs.realpathSync(patchDir);
        if (!isInsideRoot(repoPath, patchDirReal)) {
          throw new Error('Patch directory escapes the repository checkout');
        }
        const patchPath = path.join(patchDirReal, `${runId}.patch`);
        fs.writeFileSync(patchPath, diff.stdout, 'utf8');
        patchRef = path.relative(repoPath, patchPath).split(path.sep).join('/');
      }

      this.finalize(context, {
        status: 'COMPLETED',
        cancelled: false,
        timedOut: false,
        exitCode: harness.exitCode ?? 0,
        changedFiles,
        patchRef,
        gates,
        logsTail: tailOf(harness.output, this.maxLogTailChars),
        error: null,
      });
    } catch (err) {
      this.finalize(context, {
        status: 'FAILED',
        cancelled: false,
        timedOut: false,
        exitCode: null,
        changedFiles: [],
        patchRef: null,
        gates: [],
        logsTail: '',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private finalize(
    context: ActiveRunContext,
    outcome: {
      readonly status: QuantCodeLocalRunStatus;
      readonly cancelled: boolean;
      readonly timedOut: boolean;
      readonly exitCode: number | null;
      readonly changedFiles: readonly string[];
      readonly patchRef: string | null;
      readonly gates: readonly QuantCodeLocalGateResult[];
      readonly logsTail: string;
      readonly error: string | null;
    },
  ): void {
    const { runId, record } = context;
    const gateExitCodes: Record<string, number | null> = {};
    for (const gate of outcome.gates) gateExitCodes[gate.name] = gate.exitCode;
    const result: QuantCodeLocalRunResult = Object.freeze({
      runId,
      status: outcome.status,
      changedFiles: Object.freeze([...outcome.changedFiles]),
      patchRef: outcome.patchRef,
      exitCode: outcome.exitCode,
      gateExitCodes: Object.freeze(gateExitCodes),
      gates: Object.freeze([...outcome.gates]),
      logsTail: outcome.logsTail,
      timedOut: outcome.timedOut,
      cancelled: outcome.cancelled,
      readOnly: context.readOnly,
      branchName: record.workingBranch,
      repoPath: context.repoPath,
      error: outcome.error,
      durationMs: Math.max(0, Date.now() - context.startedAtMs),
    });
    this.results.set(runId, result);

    const current = this.orchestrator.getRun(runId);
    if (!current) return;
    if (outcome.status === 'CANCELLED') {
      if (current.status === 'RUNNING') {
        try {
          this.orchestrator.cancelRun(runId, 'cancelled');
        } catch {
        }
      }
      return;
    }
    if (current.status !== 'RUNNING') return;
    const summary = `quantcode-local status=${outcome.status} exit=${String(outcome.exitCode)} changed=${outcome.changedFiles.length} patch=${outcome.patchRef ?? 'none'}${outcome.error ? ` error=${outcome.error}` : ''}`;
    try {
      if (outcome.status === 'COMPLETED') {
        this.orchestrator.completeRun(runId, {
          createPr: false,
          receipt: {
            testsPassed: true,
            exitCode: outcome.exitCode ?? 0,
            typecheckPassed: true,
            command: 'opencode-local',
            logSummary: summary,
            durationMs: result.durationMs,
          },
          planSummary: summary,
        });
      } else {
        this.orchestrator.completeRun(runId, {
          createPr: false,
          receipt: {
            testsPassed: false,
            exitCode: outcome.exitCode ?? 1,
            typecheckPassed: false,
            command: 'opencode-local',
            logSummary: summary,
            durationMs: result.durationMs,
          },
          planSummary: summary,
        });
      }
    } catch {
    }
  }
}
