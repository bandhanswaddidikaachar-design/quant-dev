// ============================================================================
// QuantDev — Production Node 24 HTTP & MCP Server (Default Port 4230)
// ============================================================================
//
// Zero external runtime dependencies — uses built-in node:http, node:crypto,
// node:path, node:url.
// Unifies:
//   - QuantGit (CSGHub + Gitea multi-kind Git + HF LFS Hub)
//   - Coding Agent Bridge (OpenCode MIT + OpenHands MIT -> QuantRouter & QuantCloud)
//   - QuantStore Marketplace (Mini-Programs, MCP Skills, AI Models, App Templates)
//   - Quanty MCP Server (`/mcp` manifest + `/mcp/invoke` with fail-closed 403
//     APPROVAL_REQUIRED gate on destructive `git_merge_pr`)

import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CodingAgentError,
  CodingAgentOrchestrator,
  type AgentEngine,
  type AgentRunMode,
  type CompleteAgentRunInput,
  type DispatchAgentRunInput,
  type SandboxRuntime,
} from './coding-agent-bridge.js';
import {
  QuantGitError,
  QuantGitHubEngine,
  type CommitFilesInput,
  type CreatePullRequestInput,
  type CreateRepoInput,
  type MergePullRequestInput,
  type MergeStrategy,
  type RegisterLfsArtifactInput,
  type RepoKind,
  type RepoVisibility,
} from './git-hf-hub.js';
import {
  QuantStoreError,
  QuantStoreService,
  type InstallListingInput,
  type PublishListingInput,
  type StoreListingKind,
} from './quant-store.js';
import { renderQuantDevHtml } from './quant-dev-ui.js';
import { runPullRequestReview, type DiffFileInput } from './review/open-code-review.js';
import {
  AutonomousWorkItemWorker,
  WorkItemError,
  type IncomingGitEvent,
  type WorkItemExecutionPlan,
} from './workitems/work-item-worker.js';
import { QuantCodeEngine, type CommitPlanInput, type RecordMutationInput, type RunVerificationInput, type StartQuantCodeRunInput } from './quantcode/plan-execute-controller.js';
import type { QuantCodeStep } from './quantcode/types.js';
import { QuantCodeError } from './quantcode/verification-gate.js';
import {
  QUANT_CODE_MAX_WEBHOOK_BODY_BYTES,
  QUANT_CODE_WEBHOOK_PATH,
  QuantCodeDispatcher,
  buildQuantCodeBranchName,
  buildQuantCodePrompt,
  createGiteaSenderPermissionResolver,
  resolveQuantCodeRouterEndpoint,
  resolveQuantCodeRouterModel,
  type QuantCodeExecutor,
} from './quantcode/gitea-webhook-dispatcher.js';
import {
  IssueAnalysisError,
  buildIssueAnalysisMessages,
  fetchGiteaIssue,
  normalizeAnalysisRepo,
  normalizeInstruction,
  parseIssueNumber,
  requestIssuePlan,
} from './quantcode/issue-analysis.js';
import {
  extractGiteaAuthCredential,
  isQuantCodeRepoAllowed,
  parseQuantCodeAllowedRepos,
  verifyGiteaCredential,
  verifyGiteaRepoAccess,
} from './quantcode/gitea-auth.js';
import { renderQuantCodePanelHtml } from './quantcode/panel-page.js';
import {
  JsonFileQuantCodeJobStore,
  QUANTCODE_JOB_STATE_FILENAME,
  type QuantCodeJobStore,
} from './quantcode/job-store.js';
import {
  LocalOpenCodeExecutor,
  QUANTCODE_DEFAULT_GATE_TIMEOUT_MS,
  QUANTCODE_DEFAULT_OPENCODE_MAX_OUTPUT_BYTES,
  QUANTCODE_DEFAULT_OPENCODE_TIMEOUT_MS,
} from './quantcode/local-opencode-executor.js';
import os from 'node:os';

export interface QuantDevMcpToolDescriptor {
  readonly name: 'git_search_repos' | 'git_dispatch_agent' | 'git_merge_pr';
  readonly category: 'read' | 'write' | 'destructive';
  readonly riskLevel: 'read' | 'write' | 'destructive';
  readonly approvalRequired: boolean;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export const QUANT_DEV_MCP_TOOLS: readonly QuantDevMcpToolDescriptor[] = Object.freeze([
  {
    name: 'git_search_repos',
    category: 'read',
    riskLevel: 'read',
    approvalRequired: false,
    description:
      'Search QuantGit CODE, MODEL, DATASET, and SPACE repositories by query, kind, owner, or visibility.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive substring match against slug, description, and topics.' },
        kind: { type: 'string', enum: ['CODE', 'MODEL', 'DATASET', 'SPACE'] },
        owner: { type: 'string' },
        visibility: { type: 'string', enum: ['public', 'private'] },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
    },
  },
  {
    name: 'git_dispatch_agent',
    category: 'write',
    riskLevel: 'write',
    approvalRequired: false,
    description:
      'Dispatch an OpenCode (plan/build) or OpenHands (ISSUE_TO_PR) coding agent wired to QuantRouter and QuantCloud Firecracker MicroVMs.',
    inputSchema: {
      type: 'object',
      required: ['engine', 'owner', 'repoName', 'prompt'],
      properties: {
        engine: { type: 'string', enum: ['opencode', 'openhands'] },
        mode: { type: 'string', enum: ['plan', 'build', 'ISSUE_TO_PR'] },
        owner: { type: 'string' },
        repoName: { type: 'string' },
        prompt: { type: 'string' },
        issueNumber: { type: 'integer' },
        requestedBy: { type: 'string' },
        model: { type: 'string' },
        runtime: { type: 'string', enum: ['firecracker-microvm', 'docker', 'local-trusted'] },
      },
    },
  },
  {
    name: 'git_merge_pr',
    category: 'destructive',
    riskLevel: 'destructive',
    approvalRequired: true,
    description:
      'Merge an open Pull Request (MERGE | SQUASH | REBASE) onto the target branch. Destructive: FAILS CLOSED without a verified approvalGrantId.',
    inputSchema: {
      type: 'object',
      required: ['owner', 'repoName', 'prNumber'],
      properties: {
        owner: { type: 'string' },
        repoName: { type: 'string' },
        prNumber: { type: 'integer', minimum: 1 },
        strategy: { type: 'string', enum: ['MERGE', 'SQUASH', 'REBASE'] },
        mergedBy: { type: 'string' },
        commitMessage: { type: 'string' },
      },
    },
  },
]);

export function getQuantDevMcpManifest() {
  return {
    service: 'quant-dev',
    protocolVersion: '2025-03-26',
    natsPrefix: 'quant.dev',
    endpoint: '/mcp',
    invokeEndpoint: '/mcp/invoke',
    tools: QUANT_DEV_MCP_TOOLS,
  };
}

export interface McpApprovalGrantRecord {
  readonly approvalGrantId: string;
  readonly toolName: string;
  readonly approvedBy: string;
  readonly repoFullName?: string;
  readonly prNumber?: number;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly consumed: boolean;
}

export interface IssueMcpGrantInput {
  readonly toolName: string;
  readonly approvedBy: string;
  readonly repoFullName?: string;
  readonly prNumber?: number;
  readonly ttlMs?: number;
}

export class McpApprovalRegistry {
  private readonly grants = new Map<string, McpApprovalGrantRecord>();
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  public issueGrant(input: IssueMcpGrantInput): McpApprovalGrantRecord {
    if (!input.toolName?.trim() || !input.approvedBy?.trim()) {
      throw new QuantGitError(
        'INVALID_REQUEST',
        'toolName and approvedBy are required to issue an MCP approval grant',
        400,
      );
    }
    const nowMs = this.now().getTime();
    const ttlMs = input.ttlMs && input.ttlMs > 0 ? Math.min(input.ttlMs, 30 * 60_000) : 5 * 60_000;
    const approvalGrantId = `apr_${randomUUID().replace(/-/g, '')}`;
    const grant: McpApprovalGrantRecord = Object.freeze({
      approvalGrantId,
      toolName: input.toolName.trim(),
      approvedBy: input.approvedBy.trim(),
      ...(input.repoFullName ? { repoFullName: input.repoFullName.trim().toLowerCase() } : {}),
      ...(input.prNumber !== undefined ? { prNumber: input.prNumber } : {}),
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      consumed: false,
    });
    this.grants.set(approvalGrantId, grant);
    return grant;
  }

  public verifyAndConsume(
    approvalGrantId: unknown,
    expectedTool: string,
    target?: { repoFullName?: string; prNumber?: number },
  ): { readonly ok: true; readonly grant: McpApprovalGrantRecord } | { readonly ok: false; readonly reason: string } {
    if (typeof approvalGrantId !== 'string' || approvalGrantId.trim().length === 0) {
      return { ok: false, reason: 'Missing approvalGrantId for destructive MCP tool invocation' };
    }
    const grant = this.grants.get(approvalGrantId.trim());
    if (!grant) {
      return { ok: false, reason: `Unknown or unverified approvalGrantId '${approvalGrantId.trim()}'` };
    }
    if (grant.consumed) {
      return { ok: false, reason: `Approval grant '${grant.approvalGrantId}' has already been consumed` };
    }
    if (grant.toolName !== expectedTool) {
      return {
        ok: false,
        reason: `Approval grant '${grant.approvalGrantId}' is scoped to '${grant.toolName}', not '${expectedTool}'`,
      };
    }
    if (this.now().getTime() >= Date.parse(grant.expiresAt)) {
      return { ok: false, reason: `Approval grant '${grant.approvalGrantId}' expired at ${grant.expiresAt}` };
    }
    if (
      grant.repoFullName &&
      target?.repoFullName &&
      grant.repoFullName !== target.repoFullName.toLowerCase()
    ) {
      return {
        ok: false,
        reason: `Approval grant '${grant.approvalGrantId}' is bound to repo '${grant.repoFullName}'`,
      };
    }
    if (
      grant.prNumber !== undefined &&
      target?.prNumber !== undefined &&
      grant.prNumber !== target.prNumber
    ) {
      return {
        ok: false,
        reason: `Approval grant '${grant.approvalGrantId}' is bound to PR #${grant.prNumber}`,
      };
    }

    const consumedGrant: McpApprovalGrantRecord = Object.freeze({ ...grant, consumed: true });
    this.grants.set(grant.approvalGrantId, consumedGrant);
    return { ok: true, grant: consumedGrant };
  }
}

export interface QuantDevServerDeps {
  readonly gitHub?: QuantGitHubEngine;
  readonly agentOrchestrator?: CodingAgentOrchestrator;
  readonly store?: QuantStoreService;
  readonly mcpApprovals?: McpApprovalRegistry;
  readonly quantCodeEngine?: QuantCodeEngine;
  readonly quantCodeDispatcher?: QuantCodeDispatcher;
  readonly quantCodeWebhookSecret?: string;
  readonly quantCodeAllowRepos?: readonly string[] | string;
  readonly quantCodeAllowedRepos?: readonly string[] | string;
  readonly quantCodeGiteaAuthTimeoutMs?: number;
  readonly quantCodeSenderPermission?: (
    repo: string,
    sender: string,
  ) => Promise<string | undefined> | string | undefined;
  readonly quantCodeGiteaBaseUrl?: string;
  readonly quantCodeGiteaToken?: string;
  readonly quantCodePermissionTimeoutMs?: number;
  readonly quantCodeRouterEndpoint?: string;
  readonly quantCodeModel?: string;
  readonly quantCodeBotLogin?: string;
  readonly quantCodeAdminToken?: string;
  readonly quantCodeStatusTrustLoopback?: boolean;
  readonly quantCodeExecutor?: QuantCodeExecutor;
  readonly quantCodeExecutorMode?: string;
  readonly quantCodeOpencodeBin?: string;
  readonly quantCodeReposRoot?: string;
  readonly quantCodeOpencodeTimeoutMs?: number;
  readonly quantCodeOpencodeMaxOutputBytes?: number;
  readonly quantCodeOpencodeReadOnly?: boolean;
  readonly quantCodeAllowUntrustedLocal?: boolean;
  readonly quantCodeGateTimeoutMs?: number;
  readonly quantCodeStateDir?: string;
  readonly quantCodeJobStore?: QuantCodeJobStore;
  readonly quantCodeJobTtlMs?: number;
  readonly quantCodeRouterApiKey?: string;
  readonly quantCodeAnalysisTimeoutMs?: number;
  readonly quantCodeIssueFetchTimeoutMs?: number;
  readonly quantCodeDispatchRateLimitPerMin?: number;
  readonly quantCodeFetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

export interface QuantDevServerInstance {
  readonly server: Server;
  readonly gitHub: QuantGitHubEngine;
  readonly agentOrchestrator: CodingAgentOrchestrator;
  readonly store: QuantStoreService;
  readonly mcpApprovals: McpApprovalRegistry;
  readonly quantCodeEngine: QuantCodeEngine;
  readonly quantCodeDispatcher: QuantCodeDispatcher;
  listen: (port?: number, host?: string) => Promise<{ port: number; host: string; url: string }>;
  close: () => Promise<void>;
}

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-powered-by': 'QuantDev-Engine/3.0',
  });
  res.end(body);
}

/**
 * MCP Streamable HTTP (2025-03-26) compliant chunked JSON response helper.
 * Uses explicit RFC 9112 chunked framing so streaming MCP intermediaries and
 * strict HTTP/1.1 clients parse `/mcp` endpoints cleanly.
 */
function sendChunkedJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'transfer-encoding': 'chunked',
    'cache-control': 'no-store',
    'x-powered-by': 'QuantDev-Engine/3.0',
  });
  res.write(body);
  res.end();
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new QuantGitError('INVALID_REQUEST', 'Request JSON body exceeds 2 MiB limit', 413);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) {
    return {} as T;
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new QuantGitError('INVALID_REQUEST', 'Request body must be valid JSON', 400);
  }
}

async function readRawBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ readonly ok: true; readonly body: Buffer } | { readonly ok: false; readonly status: 400 | 413 }> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume();
    return { ok: false, status: 413 };
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        req.resume();
        return { ok: false, status: 413 };
      }
      chunks.push(buf);
    }
  } catch {
    return { ok: false, status: 400 };
  }
  return { ok: true, body: Buffer.concat(chunks) };
}

interface McpInvokeBody {
  tool?: string;
  toolName?: string;
  arguments?: Record<string, unknown>;
  approvalGrantId?: string;
  principal?: { sub?: string; tenantId?: string };
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function timingSafeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

function extractAdminToken(
  headers: IncomingMessage['headers'],
): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw !== 'string') continue;
    if (lower === 'x-quant-admin-token' && raw.trim()) return raw.trim();
    if (lower === 'authorization' && /^Bearer\s+/i.test(raw)) {
      const token = raw.replace(/^Bearer\s+/i, '').trim();
      if (token) return token;
    }
  }
  return undefined;
}

function headerByName(
  headers: IncomingMessage['headers'],
  name: string,
): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw === 'string') return raw;
  }
  return undefined;
}

export function createQuantDevServer(deps: QuantDevServerDeps = {}): QuantDevServerInstance {
  const now = deps.now ?? (() => new Date());
  const gitHub = deps.gitHub ?? new QuantGitHubEngine({ now });
  const routerEndpoint = resolveQuantCodeRouterEndpoint(
    deps.quantCodeRouterEndpoint ??
      process.env.QUANTCODE_ROUTER_ENDPOINT ??
      process.env.QUANT_ROUTER_URL,
  );
  const routerModel = resolveQuantCodeRouterModel(
    deps.quantCodeModel ?? process.env.QUANTCODE_MODEL ?? process.env.QUANT_ROUTER_MODEL,
  );
  const agentOrchestrator =
    deps.agentOrchestrator ??
    new CodingAgentOrchestrator(gitHub, {
      now,
      defaultRouterEndpoint: routerEndpoint,
      defaultModel: routerModel,
    });
  const store = deps.store ?? new QuantStoreService({ gitHub, now });
  const mcpApprovals = deps.mcpApprovals ?? new McpApprovalRegistry(now);
  const quantCodeEngine = deps.quantCodeEngine ?? new QuantCodeEngine({ mcpApprovals, now });
  const envAllowRepos =
    process.env.QUANTCODE_ALLOWED_REPOS ?? process.env.QUANTCODE_ALLOW_REPOS;
  const configuredAllowRepos =
    deps.quantCodeAllowedRepos ??
    deps.quantCodeAllowRepos ??
    (envAllowRepos && envAllowRepos.trim().length > 0 ? envAllowRepos : undefined);
  const panelAllowedRepos = parseQuantCodeAllowedRepos(configuredAllowRepos);
  const giteaBaseUrl =
    deps.quantCodeGiteaBaseUrl ??
    process.env.QUANTCODE_GITEA_BASE_URL ??
    process.env.GITEA_BASE_URL;
  const giteaToken =
    deps.quantCodeGiteaToken ??
    process.env.QUANTCODE_GITEA_TOKEN ??
    process.env.GITEA_TOKEN;
  const envTimeout = Number(process.env.QUANTCODE_PERMISSION_TIMEOUT_MS);
  const permissionTimeoutMs =
    deps.quantCodePermissionTimeoutMs ??
    (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : undefined);
  const senderPermission =
    deps.quantCodeSenderPermission ??
    (giteaBaseUrl && giteaToken
      ? createGiteaSenderPermissionResolver({
          baseUrl: giteaBaseUrl,
          token: giteaToken,
          ...(permissionTimeoutMs !== undefined ? { timeoutMs: permissionTimeoutMs } : {}),
        })
      : undefined);
  const botLogin =
    deps.quantCodeBotLogin ?? process.env.QUANTCODE_BOT_LOGIN ?? undefined;
  const executorMode = String(
    deps.quantCodeExecutorMode ?? process.env.QUANTCODE_EXECUTOR_MODE ?? 'orchestrator',
  )
    .trim()
    .toLowerCase();
  const positiveNumber = (value: string | undefined, fallback: number): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  const boolFlag = (value: string | undefined, fallback: boolean): boolean => {
    if (value === undefined || value.trim() === '') return fallback;
    const normalized = value.trim().toLowerCase();
    if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
      return true;
    }
    if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
      return false;
    }
    return fallback;
  };
  let selectedExecutor: QuantCodeExecutor | undefined = deps.quantCodeExecutor;
  if (!selectedExecutor) {
    if (executorMode === 'opencode-local') {
      const opencodeBin =
        deps.quantCodeOpencodeBin ?? process.env.QUANTCODE_OPENCODE_BIN ?? '';
      const reposRoot = deps.quantCodeReposRoot ?? process.env.QUANTCODE_REPOS_ROOT ?? '';
      const candidate = new LocalOpenCodeExecutor({
        orchestrator: agentOrchestrator,
        opencodeBin,
        reposRoot,
        allowedV1Endpoints: [routerEndpoint],
        timeoutMs:
          deps.quantCodeOpencodeTimeoutMs ??
          positiveNumber(process.env.QUANTCODE_OPENCODE_TIMEOUT_MS, QUANTCODE_DEFAULT_OPENCODE_TIMEOUT_MS),
        maxOutputBytes:
          deps.quantCodeOpencodeMaxOutputBytes ??
          positiveNumber(
            process.env.QUANTCODE_OPENCODE_MAX_OUTPUT_BYTES,
            QUANTCODE_DEFAULT_OPENCODE_MAX_OUTPUT_BYTES,
          ),
        readOnly:
          deps.quantCodeOpencodeReadOnly ??
          boolFlag(process.env.QUANTCODE_OPENCODE_READ_ONLY, true),
        allowUntrustedRepos:
          deps.quantCodeAllowUntrustedLocal ??
          boolFlag(process.env.QUANTCODE_ALLOW_UNTRUSTED_LOCAL, false),
        gateTimeoutMs:
          deps.quantCodeGateTimeoutMs ??
          positiveNumber(process.env.QUANTCODE_GATE_TIMEOUT_MS, QUANTCODE_DEFAULT_GATE_TIMEOUT_MS),
      });
      if (candidate.preflightError() === null) {
        selectedExecutor = candidate;
      }
    } else if (executorMode === 'orchestrator' || executorMode === '') {
      selectedExecutor = agentOrchestrator;
    } else {
      selectedExecutor = undefined;
    }
  }
  const stateDirRaw = (deps.quantCodeStateDir ?? process.env.QUANTCODE_STATE_DIR ?? '').trim();
  const jobStore =
    deps.quantCodeJobStore ??
    (stateDirRaw
      ? new JsonFileQuantCodeJobStore(
          path.join(path.resolve(stateDirRaw), QUANTCODE_JOB_STATE_FILENAME),
        )
      : undefined);
  const envJobTtl = Number(process.env.QUANTCODE_JOB_TTL_MS);
  const jobTtlMs =
    deps.quantCodeJobTtlMs ??
    (Number.isFinite(envJobTtl) && envJobTtl > 0 ? envJobTtl : undefined);
  const quantCodeDispatcher =
    deps.quantCodeDispatcher ??
    new QuantCodeDispatcher({
      webhookSecret: deps.quantCodeWebhookSecret ?? process.env.QUANTCODE_WEBHOOK_SECRET ?? '',
      ...(configuredAllowRepos !== undefined ? { allowRepos: configuredAllowRepos } : {}),
      ...(senderPermission ? { getSenderPermission: senderPermission } : {}),
      ...(botLogin ? { botLogin } : {}),
      executor: selectedExecutor,
      ...(jobStore ? { jobStore } : {}),
      ...(jobTtlMs !== undefined ? { jobTtlMs } : {}),
      gitHub,
      routerEndpoint,
      model: routerModel,
      now,
    });
  const adminToken =
    deps.quantCodeAdminToken ?? process.env.QUANTCODE_ADMIN_TOKEN ?? undefined;
  const trustLoopbackStatus =
    deps.quantCodeStatusTrustLoopback ??
    process.env.QUANTCODE_STATUS_TRUST_LOOPBACK !== '0';
  const giteaAuthTimeoutMs = (() => {
    if (deps.quantCodeGiteaAuthTimeoutMs !== undefined && deps.quantCodeGiteaAuthTimeoutMs > 0) {
      return deps.quantCodeGiteaAuthTimeoutMs;
    }
    const envValue = Number(process.env.QUANTCODE_GITEA_AUTH_TIMEOUT_MS);
    return Number.isFinite(envValue) && envValue > 0 ? envValue : 8000;
  })();
  const routerApiKey = String(
    deps.quantCodeRouterApiKey ??
      process.env.QUANTCODE_ROUTER_API_KEY ??
      process.env.QUANTY_API_KEY ??
      '',
  ).trim();
  const analysisFetchImpl: typeof fetch = deps.quantCodeFetchImpl ?? fetch;
  const analysisTimeoutMs = (() => {
    const envValue = Number(process.env.QUANTCODE_ANALYSIS_TIMEOUT_MS);
    if (deps.quantCodeAnalysisTimeoutMs !== undefined && deps.quantCodeAnalysisTimeoutMs > 0) {
      return deps.quantCodeAnalysisTimeoutMs;
    }
    return Number.isFinite(envValue) && envValue > 0 ? envValue : 90_000;
  })();
  const issueFetchTimeoutMs = deps.quantCodeIssueFetchTimeoutMs ?? 10_000;
  const dispatchRateLimitPerMin = (() => {
    const envValue = Number(process.env.QUANTCODE_PANEL_RATE_LIMIT_PER_MIN);
    if (deps.quantCodeDispatchRateLimitPerMin !== undefined && deps.quantCodeDispatchRateLimitPerMin > 0) {
      return deps.quantCodeDispatchRateLimitPerMin;
    }
    return Number.isFinite(envValue) && envValue > 0 ? envValue : 10;
  })();
  const panelRateBuckets = new Map<string, number[]>();
  const authenticateGiteaRequest = async (
    headers: IncomingMessage['headers'],
  ): Promise<{
    readonly credential: NonNullable<ReturnType<typeof extractGiteaAuthCredential>>;
    readonly user: NonNullable<Awaited<ReturnType<typeof verifyGiteaCredential>>>;
  } | null> => {
    const credential = extractGiteaAuthCredential(headers);
    if (!credential) return null;
    const user = await verifyGiteaCredential({
      baseUrl: giteaBaseUrl,
      credential,
      fetchImpl: analysisFetchImpl,
      timeoutMs: giteaAuthTimeoutMs,
    });
    if (!user) return null;
    return { credential, user };
  };
  const panelClientKey = (
    headers: IncomingMessage['headers'],
    remoteAddress: string | undefined,
  ): string => {
    const forwarded = headerByName(headers, 'x-forwarded-for');
    if (forwarded) {
      const first = forwarded.split(',')[0]?.trim();
      if (first) return first;
    }
    return remoteAddress ?? 'unknown';
  };
  const allowPanelDispatch = (key: string): boolean => {
    const nowMs = now().getTime();
    const cutoff = nowMs - 60_000;
    const existing = panelRateBuckets.get(key) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length >= dispatchRateLimitPerMin) {
      panelRateBuckets.set(key, recent);
      return false;
    }
    recent.push(nowMs);
    panelRateBuckets.set(key, recent);
    if (panelRateBuckets.size > 2000) {
      for (const [bucketKey, timestamps] of panelRateBuckets) {
        if (panelRateBuckets.size <= 1000) break;
        if (timestamps.every((ts) => ts <= cutoff)) panelRateBuckets.delete(bucketKey);
      }
    }
    return true;
  };
  const workItemWorker = new AutonomousWorkItemWorker({
    workspaceRoot: path.join(os.tmpdir(), 'quant-dev-workitems'),
    receiptSigningKey:
      process.env.QUANT_WORKITEM_RECEIPT_KEY ?? 'quant-dev-local-ephemeral-receipt-key-012345',
  });

  const server = createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    try {
      // GET / — Standalone QuantGit & QuantStore Luxury Obsidian Web UI
      if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '')) {
        const html = renderQuantDevHtml();
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-powered-by': 'QuantDev/3.0',
        });
        if (method === 'HEAD') res.end();
        else { res.write(html); res.end(); }
        return;
      }

      // GET /health
      if (method === 'GET' && pathname === '/health') {
        const gitStats = gitHub.getStats();
        const storeStats = store.getStats();
        sendJson(res, 200, {
          status: 'ok',
          service: 'quant-dev',
          version: '3.0.0',
          modules: ['quant-git-hub', 'quant-hf-lfs', 'quant-coding-agents', 'quant-store', 'quantcode-antigravity', 'quantcode-webhook-dispatcher'],
          stats: {
            repos: gitStats.repos,
            pullRequests: gitStats.pullRequests,
            lfsArtifacts: gitStats.lfsArtifacts,
            agentRuns: agentOrchestrator.listRuns().length,
            quantCodeRuns: quantCodeEngine.listRuns().length,
            quantCodeWebhookJobs: quantCodeDispatcher.listJobs().length,
            storeListings: storeStats.listings,
            storeInstalls: storeStats.installs,
          },
          timestamp: now().toISOString(),
        });
        return;
      }

      // POST /hooks/gitea — Gitea webhook dispatcher for Quant Code (raw-body HMAC, fail-closed)
      if (pathname === QUANT_CODE_WEBHOOK_PATH) {
        if (method !== 'POST') {
          sendJson(res, 405, {
            ok: false,
            error: { code: 'METHOD_NOT_ALLOWED', message: 'Webhook endpoint accepts POST only' },
          });
          return;
        }
        if (!quantCodeDispatcher.isWebhookConfigured()) {
          req.resume();
          const result = quantCodeDispatcher.handleUnconfigured();
          sendJson(res, result.statusCode, result.body);
          return;
        }
        const raw = await readRawBody(req, QUANT_CODE_MAX_WEBHOOK_BODY_BYTES);
        if (!raw.ok) {
          if (raw.status === 413) {
            const result = quantCodeDispatcher.handleOversizedBody();
            sendJson(res, result.statusCode, result.body);
            return;
          }
          sendJson(res, 400, {
            ok: false,
            error: { code: 'INVALID_REQUEST', message: 'Webhook body could not be read' },
          });
          return;
        }
        const result = await quantCodeDispatcher.handleDelivery({
          headers: req.headers,
          rawBody: raw.body,
        });
        sendJson(res, result.statusCode, result.body);
        return;
      }

      // GET /mcp
      if (method === 'GET' && pathname === '/mcp') {
        sendChunkedJson(res, 200, getQuantDevMcpManifest());
        return;
      }

      // POST /mcp/approvals (explicit human-operator grant issuance for destructive tools)
      if (method === 'POST' && pathname === '/mcp/approvals') {
        const body = await readJsonBody<IssueMcpGrantInput>(req);
        const grant = mcpApprovals.issueGrant(body);
        sendChunkedJson(res, 201, { grant });
        return;
      }

      // POST /mcp/invoke
      if (method === 'POST' && pathname === '/mcp/invoke') {
        const body = await readJsonBody<McpInvokeBody>(req);
        const toolName = (body.tool ?? body.toolName ?? '').trim();
        const args = body.arguments ?? {};

        if (toolName === 'git_search_repos') {
          const repos = gitHub.searchRepos({
            query: typeof args['query'] === 'string' ? args['query'] : undefined,
            kind: typeof args['kind'] === 'string' ? (args['kind'] as RepoKind) : undefined,
            owner: typeof args['owner'] === 'string' ? args['owner'] : undefined,
            visibility:
              typeof args['visibility'] === 'string'
                ? (args['visibility'] as RepoVisibility)
                : undefined,
            limit: typeof args['limit'] === 'number' ? args['limit'] : undefined,
          });
          sendChunkedJson(res, 200, {
            ok: true,
            tool: 'git_search_repos',
            result: { repos, total: repos.length },
          });
          return;
        }

        if (toolName === 'git_dispatch_agent') {
          const run = agentOrchestrator.dispatchRun({
            engine: args['engine'] as AgentEngine,
            mode: args['mode'] as AgentRunMode | undefined,
            owner: String(args['owner'] ?? ''),
            repoName: String(args['repoName'] ?? ''),
            prompt: String(args['prompt'] ?? ''),
            issueNumber: typeof args['issueNumber'] === 'number' ? args['issueNumber'] : undefined,
            requestedBy:
              typeof args['requestedBy'] === 'string'
                ? args['requestedBy']
                : body.principal?.sub,
            model: typeof args['model'] === 'string' ? args['model'] : undefined,
            runtime: args['runtime'] as SandboxRuntime | undefined,
          });
          sendChunkedJson(res, 200, {
            ok: true,
            tool: 'git_dispatch_agent',
            result: { run },
          });
          return;
        }

        if (toolName === 'git_merge_pr') {
          const owner = typeof args['owner'] === 'string' ? args['owner'].trim() : '';
          const repoName = typeof args['repoName'] === 'string' ? args['repoName'].trim() : '';
          const prNumber = Number(args['prNumber']);
          const repoFullName = owner && repoName ? `${owner}/${repoName}` : undefined;

          // DESTRUCTIVE TOOL GATE — FAILS CLOSED WITH 403 APPROVAL_REQUIRED!
          const verification = mcpApprovals.verifyAndConsume(body.approvalGrantId, 'git_merge_pr', {
            repoFullName,
            prNumber: Number.isInteger(prNumber) ? prNumber : undefined,
          });
          if (!verification.ok) {
            const nowMs = now().getTime();
            sendChunkedJson(res, 403, {
              error: {
                code: 'APPROVAL_REQUIRED',
                message: `Destructive MCP tool 'git_merge_pr' requires a valid human approvalGrantId: ${verification.reason}`,
              },
              approvalCard: {
                toolName: 'git_merge_pr',
                riskLevel: 'destructive',
                summary: `Merge Pull Request #${Number.isFinite(prNumber) ? prNumber : '?'} in ${repoFullName ?? 'unknown repo'}`,
                argumentsPreview: args,
                issuedAt: new Date(nowMs).toISOString(),
                expiresAt: new Date(nowMs + 5 * 60_000).toISOString(),
              },
            });
            return;
          }

          if (!owner || !repoName || !Number.isInteger(prNumber) || prNumber < 1) {
            sendChunkedJson(res, 400, {
              error: {
                code: 'INVALID_REQUEST',
                message: 'git_merge_pr requires owner, repoName, and positive integer prNumber',
              },
            });
            return;
          }

          const merged = gitHub.mergePullRequest(owner, repoName, prNumber, {
            strategy: args['strategy'] as MergeStrategy | undefined,
            mergedBy:
              typeof args['mergedBy'] === 'string'
                ? args['mergedBy']
                : verification.grant.approvedBy,
            commitMessage:
              typeof args['commitMessage'] === 'string' ? args['commitMessage'] : undefined,
          });

          sendChunkedJson(res, 200, {
            ok: true,
            tool: 'git_merge_pr',
            approvalGrantId: verification.grant.approvalGrantId,
            approvedBy: verification.grant.approvedBy,
            result: merged,
          });
          return;
        }

        sendChunkedJson(res, 404, {
          error: {
            code: 'UNKNOWN_MCP_TOOL',
            message: `MCP tool '${toolName || '(empty)'}' is not registered on quant-dev`,
          },
        });
        return;
      }

      // POST /v1/repos
      if (method === 'POST' && pathname === '/v1/repos') {
        const body = await readJsonBody<CreateRepoInput>(req);
        const repo = gitHub.createRepo(body);
        sendJson(res, 201, { repo });
        return;
      }

      // GET /v1/repos
      if (method === 'GET' && pathname === '/v1/repos') {
        const q = parsedUrl.searchParams.get('q') ?? undefined;
        const kind = (parsedUrl.searchParams.get('kind') as RepoKind | null) ?? undefined;
        const owner = parsedUrl.searchParams.get('owner') ?? undefined;
        const repos = gitHub.searchRepos({ query: q, kind, owner });
        sendJson(res, 200, { repos });
        return;
      }

      // POST /v1/repos/:owner/:name/pulls/:number/merge
      const prMergeMatch = /^\/v1\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/merge$/.exec(pathname);
      if (method === 'POST' && prMergeMatch) {
        const owner = decodeURIComponent(prMergeMatch[1] ?? '');
        const name = decodeURIComponent(prMergeMatch[2] ?? '');
        const prNumber = Number(prMergeMatch[3]);
        const body = await readJsonBody<MergePullRequestInput>(req);
        const result = gitHub.mergePullRequest(owner, name, prNumber, body);
        sendJson(res, 200, result);
        return;
      }

      // POST /v1/repos/:owner/:name/pulls
      const prCreateMatch = /^\/v1\/repos\/([^/]+)\/([^/]+)\/pulls$/.exec(pathname);
      if (method === 'POST' && prCreateMatch) {
        const owner = decodeURIComponent(prCreateMatch[1] ?? '');
        const name = decodeURIComponent(prCreateMatch[2] ?? '');
        const body = await readJsonBody<CreatePullRequestInput>(req);
        const pullRequest = gitHub.createPullRequest(owner, name, body);
        sendJson(res, 201, { pullRequest });
        return;
      }

      // GET /v1/repos/:owner/:name/pulls
      if (method === 'GET' && prCreateMatch) {
        const owner = decodeURIComponent(prCreateMatch[1] ?? '');
        const name = decodeURIComponent(prCreateMatch[2] ?? '');
        const pullRequests = gitHub.listPullRequests(owner, name);
        sendJson(res, 200, { pullRequests });
        return;
      }

      // POST /v1/repos/:owner/:name/commits
      const commitMatch = /^\/v1\/repos\/([^/]+)\/([^/]+)\/commits$/.exec(pathname);
      if (method === 'POST' && commitMatch) {
        const owner = decodeURIComponent(commitMatch[1] ?? '');
        const name = decodeURIComponent(commitMatch[2] ?? '');
        const body = await readJsonBody<CommitFilesInput>(req);
        const result = gitHub.commitFiles(owner, name, body);
        sendJson(res, 201, result);
        return;
      }

      // POST /v1/repos/:owner/:name/branches
      const branchMatch = /^\/v1\/repos\/([^/]+)\/([^/]+)\/branches$/.exec(pathname);
      if (method === 'POST' && branchMatch) {
        const owner = decodeURIComponent(branchMatch[1] ?? '');
        const name = decodeURIComponent(branchMatch[2] ?? '');
        const body = await readJsonBody<{ branch: string; fromRef?: string }>(req);
        const created = gitHub.createBranch(owner, name, body.branch, body.fromRef);
        sendJson(res, 201, created);
        return;
      }

      // GET /v1/repos/:owner/:name
      const repoGetMatch = /^\/v1\/repos\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && repoGetMatch) {
        const owner = decodeURIComponent(repoGetMatch[1] ?? '');
        const name = decodeURIComponent(repoGetMatch[2] ?? '');
        const ref = parsedUrl.searchParams.get('ref') ?? undefined;
        const repo = gitHub.getRepoOrThrow(owner, name);
        const files = gitHub.readTreeFiles(owner, name, ref);
        const recentCommits = gitHub.listCommits(owner, name, 20);
        const pullRequests = gitHub.listPullRequests(owner, name);
        const lfsArtifacts = gitHub.listLfsArtifacts(owner, name);
        sendJson(res, 200, {
          repo,
          files,
          recentCommits,
          pullRequests,
          lfsArtifacts,
        });
        return;
      }

      // POST /v1/hf/models/:owner/:name/lfs
      const hfLfsMatch = /^\/v1\/hf\/models\/([^/]+)\/([^/]+)\/lfs$/.exec(pathname);
      if (method === 'POST' && hfLfsMatch) {
        const owner = decodeURIComponent(hfLfsMatch[1] ?? '');
        const name = decodeURIComponent(hfLfsMatch[2] ?? '');
        const body = await readJsonBody<RegisterLfsArtifactInput>(req);
        const result = gitHub.registerLfsArtifact(owner, name, body);
        sendJson(res, 201, result);
        return;
      }

      // GET /v1/hf/models/:owner/:name
      const hfGetMatch = /^\/v1\/hf\/models\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && hfGetMatch) {
        const owner = decodeURIComponent(hfGetMatch[1] ?? '');
        const name = decodeURIComponent(hfGetMatch[2] ?? '');
        const modelInfo = gitHub.getHfModelInfo(owner, name);
        sendJson(res, 200, modelInfo);
        return;
      }

      // GET /v1/agents/runs
      if (method === 'GET' && pathname === '/v1/agents/runs') {
        sendJson(res, 200, { runs: agentOrchestrator.listRuns() });
        return;
      }

      // POST /v1/agents/runs
      if (method === 'POST' && pathname === '/v1/agents/runs') {
        const body = await readJsonBody<DispatchAgentRunInput>(req);
        const run = agentOrchestrator.dispatchRun(body);
        sendJson(res, 201, { run });
        return;
      }

      // POST /v1/agents/runs/:runId/complete
      const agentCompleteMatch = /^\/v1\/agents\/runs\/([^/]+)\/complete$/.exec(pathname);
      if (method === 'POST' && agentCompleteMatch) {
        const runId = decodeURIComponent(agentCompleteMatch[1] ?? '');
        const body = await readJsonBody<CompleteAgentRunInput>(req);
        const result = agentOrchestrator.completeRun(runId, body);
        quantCodeDispatcher.syncJobs();
        sendJson(res, 200, result);
        return;
      }

      // GET /v1/agents/runs/:runId
      const agentGetMatch = /^\/v1\/agents\/runs\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && agentGetMatch) {
        const runId = decodeURIComponent(agentGetMatch[1] ?? '');
        const run = agentOrchestrator.getRun(runId);
        if (!run) {
          sendJson(res, 404, {
            error: { code: 'RUN_NOT_FOUND', message: `Agent run '${runId}' not found` },
          });
          return;
        }
        sendJson(res, 200, { run });
        return;
      }

      // POST /v1/store/listings
      if (method === 'POST' && pathname === '/v1/store/listings') {
        const body = await readJsonBody<PublishListingInput>(req);
        const result = store.publishListing(body);
        sendJson(res, 201, result);
        return;
      }

      // GET /v1/store/listings
      if (method === 'GET' && pathname === '/v1/store/listings') {
        const kind = (parsedUrl.searchParams.get('kind') as StoreListingKind | null) ?? undefined;
        const query = parsedUrl.searchParams.get('q') ?? undefined;
        const creatorId = parsedUrl.searchParams.get('creatorId') ?? undefined;
        const maxPriceParam = parsedUrl.searchParams.get('maxPriceCredits');
        const maxPriceCredits = maxPriceParam !== null ? Number(maxPriceParam) : undefined;
        const listings = store.listListings({
          kind,
          query,
          creatorId,
          maxPriceCredits: Number.isFinite(maxPriceCredits) ? maxPriceCredits : undefined,
        });
        sendJson(res, 200, { listings });
        return;
      }

      // POST /v1/store/listings/:listingId/install
      const storeInstallMatch = /^\/v1\/store\/listings\/([^/]+)\/install$/.exec(pathname);
      if (method === 'POST' && storeInstallMatch) {
        const listingId = decodeURIComponent(storeInstallMatch[1] ?? '');
        const body = await readJsonBody<InstallListingInput>(req);
        const install = await store.installListing(listingId, body);
        sendJson(res, install.replayed ? 200 : 201, { install });
        return;
      }

      // POST /v1/review/pr — Deterministic open-code-review pipeline
      if (method === 'POST' && pathname === '/v1/review/pr') {
        const body = await readJsonBody<{ files?: DiffFileInput[]; advisoryThreshold?: number }>(req);
        const files = Array.isArray(body.files) ? body.files : [];
        const review = await runPullRequestReview(files, {
          advisoryThreshold: typeof body.advisoryThreshold === 'number' ? body.advisoryThreshold : undefined,
        });
        sendJson(res, 200, { review });
        return;
      }

      // POST /v1/workitems/events — Autonomous issue->PR draft worker (always stops at human approval)
      if (method === 'POST' && pathname === '/v1/workitems/events') {
        const body = await readJsonBody<{ event: IncomingGitEvent; plan: WorkItemExecutionPlan }>(req);
        const record = await workItemWorker.processEvent(body.event, body.plan);
        sendJson(res, record.state === 'AWAITING_HUMAN_APPROVAL' ? 201 : 422, { workItem: record });
        return;
      }

      // GET /quantcode — self-contained QuantCode panel (Gitea session required)
      if ((method === 'GET' || method === 'HEAD') && (pathname === '/quantcode' || pathname === '/quantcode/')) {
        const auth = await authenticateGiteaRequest(req.headers);
        if (!auth) {
          res.writeHead(302, {
            location: `/user/login?redirect_to=${encodeURIComponent(pathname)}`,
            'cache-control': 'no-store',
            'content-length': 0,
          });
          res.end();
          return;
        }
        const html = renderQuantCodePanelHtml();
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': Buffer.byteLength(html),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'same-origin',
          'x-frame-options': 'SAMEORIGIN',
          'content-security-policy':
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com; img-src 'self' data:; base-uri 'none'; frame-ancestors 'self'",
          'x-powered-by': 'QuantDev-Engine/3.0',
        });
        if (method === 'HEAD') res.end();
        else res.end(html);
        return;
      }

      // GET /quantcode/api/status — redacted panel status (Gitea session required)
      if (method === 'GET' && pathname === '/quantcode/api/status') {
        const auth = await authenticateGiteaRequest(req.headers);
        if (!auth) {
          sendJson(res, 401, {
            ok: false,
            error: {
              code: 'UNAUTHORIZED',
              message: 'QuantCode requires a valid QuantGit session or token',
            },
          });
          return;
        }
        const rawStatus = quantCodeDispatcher.getStatus({ detail: true }) as Readonly<
          Record<string, unknown>
        >;
        const rawJobsBlock = (rawStatus.jobs ?? {}) as Readonly<Record<string, unknown>>;
        const jobsBlock: Record<string, unknown> = {};
        for (const key of [
          'total',
          'queued',
          'running',
          'blocked',
          'cancelled',
          'failed',
          'completed',
          'active',
        ]) {
          if (typeof rawJobsBlock[key] === 'number') jobsBlock[key] = rawJobsBlock[key];
        }
        const recentJobsRaw = Array.isArray(rawStatus.recentJobs)
          ? (rawStatus.recentJobs as readonly unknown[])
          : [];
        const recentJobs = recentJobsRaw.map((entry) => {
          const job = (entry ?? {}) as Readonly<Record<string, unknown>>;
          const safe: Record<string, unknown> = {};
          for (const key of [
            'jobId',
            'repoFullName',
            'issueNumber',
            'issueTitle',
            'mode',
            'status',
            'dispatchError',
            'plan',
            'createdAt',
            'updatedAt',
          ]) {
            const value = job[key];
            if (value !== undefined) safe[key] = value;
          }
          return safe;
        });
        const auditRaw = Array.isArray(rawStatus.auditTail)
          ? (rawStatus.auditTail as readonly unknown[])
          : [];
        const auditTail = auditRaw.map((entry) => {
          const audit = (entry ?? {}) as Readonly<Record<string, unknown>>;
          const safe: Record<string, unknown> = {};
          for (const key of ['ts', 'event', 'repo', 'issue', 'decision', 'job_id', 'error']) {
            const value = audit[key];
            if (value !== undefined && value !== null) safe[key] = value;
          }
          return safe;
        });
        sendJson(res, 200, {
          ok: true,
          service: 'quantcode',
          redacted: true,
          jobs: jobsBlock,
          recentJobs,
          auditTail,
          analysis: {
            available: Boolean(giteaBaseUrl && giteaToken),
          },
        });
        return;
      }

      // POST /quantcode/api/dispatch — run a real read-only Quanty analysis for a QuantGit issue
      if (pathname === '/quantcode/api/dispatch') {
        const auth = await authenticateGiteaRequest(req.headers);
        if (!auth) {
          req.resume();
          sendJson(res, 401, {
            ok: false,
            error: {
              code: 'UNAUTHORIZED',
              message: 'QuantCode dispatch requires a valid QuantGit session or token',
            },
          });
          return;
        }
        if (method !== 'POST') {
          sendJson(res, 405, {
            ok: false,
            error: { code: 'METHOD_NOT_ALLOWED', message: 'QuantCode dispatch accepts POST only' },
          });
          return;
        }
        if ((headerByName(req.headers, 'x-quantcode-request') ?? '').trim().toLowerCase() !== 'analyze') {
          req.resume();
          sendJson(res, 403, {
            ok: false,
            error: {
              code: 'CSRF_HEADER_REQUIRED',
              message: 'QuantCode dispatch requires the X-QuantCode-Request: analyze header',
            },
          });
          return;
        }
        const contentType = (headerByName(req.headers, 'content-type') ?? '').toLowerCase();
        if (!contentType.includes('application/json')) {
          req.resume();
          sendJson(res, 415, {
            ok: false,
            error: { code: 'JSON_REQUIRED', message: 'QuantCode dispatch requires application/json' },
          });
          return;
        }
        const body = await readJsonBody<{
          repo?: unknown;
          issueNumber?: unknown;
          instruction?: unknown;
        }>(req);
        const repo = normalizeAnalysisRepo(body.repo);
        const issueNum = parseIssueNumber(body.issueNumber);
        const instruction = normalizeInstruction(body.instruction);
        if (!giteaBaseUrl || !giteaToken) {
          sendJson(res, 503, {
            ok: false,
            error: {
              code: 'GITEA_NOT_CONFIGURED',
              message: 'QuantCode dispatcher has no QuantGit read token configured',
            },
          });
          return;
        }
        if (!isQuantCodeRepoAllowed(panelAllowedRepos, repo)) {
          sendJson(res, 403, {
            ok: false,
            error: {
              code: 'REPO_NOT_ALLOWED',
              message: 'Repository is not in the QuantCode allowlist',
            },
          });
          return;
        }
        const repoAccess = await verifyGiteaRepoAccess({
          baseUrl: giteaBaseUrl,
          repoFullName: repo,
          credential: auth.credential,
          fetchImpl: analysisFetchImpl,
          timeoutMs: giteaAuthTimeoutMs,
        });
        if (!repoAccess) {
          sendJson(res, 403, {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Authenticated QuantGit user cannot access this repository',
            },
          });
          return;
        }
        const activeJob = quantCodeDispatcher.getActiveJobForIssue(repo, issueNum);
        if (activeJob) {
          sendJson(res, 409, {
            ok: false,
            error: {
              code: 'ANALYSIS_ALREADY_RUNNING',
              message: `QuantCode already has an active job for ${repo} #${issueNum}`,
            },
            job: activeJob,
          });
          return;
        }
        if (!allowPanelDispatch(panelClientKey(req.headers, req.socket.remoteAddress))) {
          sendJson(res, 429, {
            ok: false,
            error: {
              code: 'RATE_LIMITED',
              message: `QuantCode dispatch is limited to ${dispatchRateLimitPerMin} analyses per minute`,
            },
          });
          return;
        }
        const issue = await fetchGiteaIssue({
          baseUrl: giteaBaseUrl,
          token: giteaToken,
          repo,
          issueNumber: issueNum,
          fetchImpl: analysisFetchImpl,
          timeoutMs: issueFetchTimeoutMs,
        });
        const requestedBy = auth.user.login;
        const branchName = buildQuantCodeBranchName(
          issue.number,
          issue.title || `issue-${issue.number}`,
        );
        const prompt = buildQuantCodePrompt({
          repoFullName: repo,
          issueNumber: issue.number,
          title: issue.title,
          body: issue.body,
          branchName,
          requestedBy,
        });
        const job = quantCodeDispatcher.startAnalysisJob({
          repoFullName: repo,
          issueNumber: issue.number,
          issueTitle: issue.title,
          requestedBy,
          ...(instruction ? { instruction } : {}),
          ...(issue.htmlUrl ? { issueUrl: issue.htmlUrl } : {}),
          prompt,
          idempotencyKey: `analysis:${repo}:issue:${issue.number}:${randomUUID().slice(0, 8)}`,
        });
        const messages = buildIssueAnalysisMessages({
          repoFullName: repo,
          issue,
          ...(instruction ? { instruction } : {}),
        });
        void (async () => {
          try {
            const plan = await requestIssuePlan({
              endpoint: routerEndpoint,
              model: routerModel,
              ...(routerApiKey ? { apiKey: routerApiKey } : {}),
              messages,
              fetchImpl: analysisFetchImpl,
              timeoutMs: analysisTimeoutMs,
            });
            quantCodeDispatcher.completeAnalysisJob(job.jobId, plan);
          } catch (err) {
            const code = err instanceof IssueAnalysisError ? err.code : 'ANALYSIS_FAILED';
            quantCodeDispatcher.failAnalysisJob(job.jobId, code);
          }
        })();
        sendJson(res, 202, { ok: true, job });
        return;
      }

      // Catch-all for any other /quantcode* path: still requires a verified Gitea session
      if (pathname === '/quantcode' || pathname.startsWith('/quantcode/')) {
        const auth = await authenticateGiteaRequest(req.headers);
        if (pathname.startsWith('/quantcode/api/')) {
          if (!auth) {
            sendJson(res, 401, {
              ok: false,
              error: { code: 'UNAUTHORIZED', message: 'QuantCode requires a valid QuantGit session or token' },
            });
            return;
          }
          sendJson(res, 404, {
            ok: false,
            error: { code: 'NOT_FOUND', message: 'Unknown QuantCode API endpoint' },
          });
          return;
        }
        if (!auth) {
          res.writeHead(302, {
            location: `/user/login?redirect_to=${encodeURIComponent(pathname)}`,
            'cache-control': 'no-store',
            'content-length': 0,
          });
          res.end();
          return;
        }
        sendJson(res, 404, {
          ok: false,
          error: { code: 'NOT_FOUND', message: 'Unknown QuantCode endpoint' },
        });
        return;
      }

      // QuantCode webhook dispatcher status (loopback or admin token; detail requires admin token)
      if (method === 'GET' && pathname === '/v1/quantcode/status') {
        const providedToken = extractAdminToken(req.headers);
        let allowed = false;
        let detail = false;
        if (providedToken !== undefined) {
          if (adminToken && timingSafeTokenEqual(providedToken, adminToken)) {
            allowed = true;
            detail = true;
          }
        } else if (trustLoopbackStatus && isLoopbackAddress(req.socket.remoteAddress)) {
          allowed = true;
        }
        if (!allowed) {
          sendJson(res, 401, {
            ok: false,
            error: {
              code: 'STATUS_UNAUTHORIZED',
              message: 'QuantCode status requires loopback access or a valid admin token',
            },
          });
          return;
        }
        sendJson(res, 200, quantCodeDispatcher.getStatus({ detail }));
        return;
      }

      // QuantCode Antigravity Plan -> Execute -> Verify endpoints
      if (method === 'GET' && pathname === '/v1/quantcode/runs') {
        sendJson(res, 200, { runs: quantCodeEngine.listRuns() });
        return;
      }

      if (method === 'POST' && pathname === '/v1/quantcode/runs') {
        const body = await readJsonBody<StartQuantCodeRunInput>(req);
        const run = quantCodeEngine.startRun(body);
        sendJson(res, 201, { run });
        return;
      }

      const qcActionMatch = /^\/v1\/quantcode\/runs\/([^/]+)\/(plan|approve|mutate|verify|replan|telemetry|complete)$/.exec(
        pathname,
      );
      if (method === 'POST' && qcActionMatch) {
        const runId = decodeURIComponent(qcActionMatch[1] ?? '');
        const action = qcActionMatch[2] ?? '';
        if (action === 'plan') {
          const body = await readJsonBody<CommitPlanInput & { approve?: boolean; approvedBy?: string }>(req);
          const run = quantCodeEngine.commitPlan(runId, body, {
            approve: body.approve,
            approvedBy: body.approvedBy,
          });
          sendJson(res, 200, { run });
          return;
        }
        if (action === 'approve') {
          const body = await readJsonBody<{ approvedBy: string }>(req);
          const run = quantCodeEngine.approvePlan(runId, body.approvedBy);
          sendJson(res, 200, { run });
          return;
        }
        if (action === 'mutate') {
          const body = await readJsonBody<RecordMutationInput>(req);
          const result = await quantCodeEngine.recordMutation(runId, body);
          sendJson(res, 200, result);
          return;
        }
        if (action === 'verify') {
          const body = await readJsonBody<RunVerificationInput>(req);
          const result = quantCodeEngine.runVerificationCommand(runId, body);
          sendJson(res, 200, result);
          return;
        }
        if (action === 'replan') {
          const body = await readJsonBody<{ reason: string }>(req);
          const run = quantCodeEngine.requestReplan(runId, body.reason);
          sendJson(res, 200, { run });
          return;
        }
        if (action === 'telemetry') {
          const body = await readJsonBody<{ focus?: string; steps?: readonly QuantCodeStep[] }>(req);
          const run = quantCodeEngine.updateTelemetry(runId, body);
          sendJson(res, 200, { run });
          return;
        }
        if (action === 'complete') {
          const body = await readJsonBody<{ mergeRequested?: boolean }>(req);
          const run = quantCodeEngine.completeRun(runId, body);
          sendJson(res, 200, { run });
          return;
        }
      }

      const qcGetMatch = /^\/v1\/quantcode\/runs\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && qcGetMatch) {
        const runId = decodeURIComponent(qcGetMatch[1] ?? '');
        const run = quantCodeEngine.getRun(runId);
        sendJson(res, 200, { run });
        return;
      }

      sendJson(res, 404, {
        error: { code: 'NOT_FOUND', message: `Route ${method} ${pathname} not found` },
      });
    } catch (err) {
      if (
        err instanceof QuantGitError ||
        err instanceof CodingAgentError ||
        err instanceof QuantStoreError ||
        err instanceof QuantCodeError
      ) {
        sendJson(res, err.statusCode, {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        });
        return;
      }
      if (err instanceof IssueAnalysisError) {
        sendJson(res, err.statusCode, {
          ok: false,
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        });
        return;
      }
      if (err instanceof WorkItemError) {
        sendJson(res, 403, { error: { code: err.code, message: err.message } });
        return;
      }

      sendJson(res, 500, {
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: err instanceof Error ? err.message : 'Unexpected server error',
        },
      });
    }
  });

  return {
    server,
    gitHub,
    agentOrchestrator,
    store,
    mcpApprovals,
    quantCodeEngine,
    quantCodeDispatcher,
    listen: (port = Number(process.env.PORT ?? 4230), host = '127.0.0.1') =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address() as AddressInfo | null;
          const boundPort = addr ? addr.port : port;
          const resolvedHost = addr && addr.address !== '::' ? addr.address : host;
          resolve({ port: boundPort, host: resolvedHost, url: `http://${resolvedHost}:${boundPort}` });
        });
      }),
    close: () =>
      new Promise((resolve, reject) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

const isDirectMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectMain) {
  const port = Number(process.env.PORT ?? 4230);
  const host = (process.env.HOST ?? '0.0.0.0').trim() || '0.0.0.0';
  const instance = createQuantDevServer();
  instance
    .listen(port, host)
    .then(({ url }) => {
      console.log(`[quant-dev] QuantGit + Coding Agents + QuantStore listening on ${url}`);
    })
    .catch((err) => {
      console.error('[quant-dev] failed to start:', err);
      process.exitCode = 1;
    });
}
