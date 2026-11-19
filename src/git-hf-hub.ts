// ============================================================================
// QuantGit — Unified Git + Hugging Face Hub Engine (CSGHub + Gitea Pattern)
// ============================================================================
//
// Modeled on OpenCSG/csghub (Apache-2.0) wrapping go-gitea/gitea (MIT):
//   - Unified multi-kind repositories: CODE, MODEL, DATASET, SPACE under owner/name
//   - Content-addressed SHA-256 Git-style blob/tree/commit storage + branch refs
//   - Optimistic concurrency protection (`expectedHeadSha` -> 409 Conflict)
//   - Pull Requests with true 3-way file-level conflict detection + MERGE | SQUASH | REBASE
//   - Hugging Face SDK-compatible LFS artifact registry (.safetensors, .gguf, .parquet)
//     with YAML model card metadata & 1-click QuantCloud / vLLM deploy spec generator.

import { createHash, randomUUID } from 'node:crypto';

export type RepoKind = 'CODE' | 'MODEL' | 'DATASET' | 'SPACE';
export type RepoVisibility = 'public' | 'private';
export type MergeStrategy = 'MERGE' | 'SQUASH' | 'REBASE';
export type PullRequestStatus = 'OPEN' | 'MERGED' | 'CLOSED';
export type LfsArtifactFormat = 'safetensors' | 'gguf' | 'parquet' | 'onnx' | 'metadata' | 'binary';

export type QuantGitErrorCode =
  | 'INVALID_REPO_SLUG'
  | 'INVALID_REQUEST'
  | 'INVALID_PATH'
  | 'REPO_ALREADY_EXISTS'
  | 'REPO_NOT_FOUND'
  | 'BRANCH_NOT_FOUND'
  | 'BRANCH_ALREADY_EXISTS'
  | 'STALE_HEAD_CONFLICT'
  | 'COMMIT_NOT_FOUND'
  | 'PR_NOT_FOUND'
  | 'PR_ALREADY_CLOSED'
  | 'MERGE_CONFLICT'
  | 'NOTHING_TO_MERGE'
  | 'INVALID_LFS_ARTIFACT'
  | 'INVALID_MODEL_REPO';

export class QuantGitError extends Error {
  public readonly code: QuantGitErrorCode;
  public readonly statusCode: number;
  public readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: QuantGitErrorCode,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'QuantGitError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details ? Object.freeze({ ...details }) : undefined;
  }
}

export interface CommitAuthor {
  readonly name: string;
  readonly email: string;
}

export interface GitBlobObject {
  readonly type: 'blob';
  readonly sha: string;
  readonly size: number;
  readonly content: string;
}

export interface GitTreeEntry {
  readonly path: string;
  readonly mode: '100644' | '100755' | '120000';
  readonly blobSha: string;
  readonly size: number;
}

export interface GitTreeObject {
  readonly type: 'tree';
  readonly sha: string;
  readonly entries: readonly GitTreeEntry[];
}

export interface GitCommitObject {
  readonly type: 'commit';
  readonly sha: string;
  readonly repoFullName: string;
  readonly treeSha: string;
  readonly parents: readonly string[];
  readonly branch: string;
  readonly author: CommitAuthor;
  readonly message: string;
  readonly timestamp: string;
  readonly addedPaths: readonly string[];
  readonly modifiedPaths: readonly string[];
  readonly deletedPaths: readonly string[];
}

export interface ModelCardMetadata {
  readonly license?: string;
  readonly baseModel?: string;
  readonly pipelineTag?: string;
  readonly libraryName?: string;
  readonly quantization?: string;
  readonly architecture?: string;
  readonly parameterCountBillions?: number;
  readonly contextLength?: number;
  readonly tags?: readonly string[];
  readonly datasets?: readonly string[];
  readonly languages?: readonly string[];
}

export interface LfsArtifactRecord {
  readonly id: string;
  readonly filename: string;
  readonly format: LfsArtifactFormat;
  readonly sha256: string;
  readonly oid: string;
  readonly sizeBytes: number;
  readonly pointerSize: number;
  readonly s3Uri: string;
  readonly revision: string;
  readonly mediaType: string;
  readonly registeredAt: string;
}

export interface CloudDeploySpec {
  readonly provider: 'quant-cloud';
  readonly targetEndpoint: string;
  readonly repoFullName: string;
  readonly repoKind: RepoKind;
  readonly revision: string;
  readonly runtime: 'firecracker-microvm';
  readonly servingEngine: 'vllm' | 'vllm-gguf' | 'quant-dataset-viewer' | 'quant-space-runtime';
  readonly containerImage: string;
  readonly command: readonly string[];
  readonly port: number;
  readonly healthCheckPath: string;
  readonly gpu: {
    readonly required: boolean;
    readonly tier: string;
    readonly count: number;
    readonly estimatedVramGib: number;
    readonly tensorParallelSize: number;
  };
  readonly env: Readonly<Record<string, string>>;
  readonly artifacts: readonly {
    readonly filename: string;
    readonly oid: string;
    readonly sizeBytes: number;
    readonly s3Uri: string;
  }[];
  readonly openAiCompatibleEndpoint: string;
  readonly quantRouterRegistration: {
    readonly modelAlias: string;
    readonly upstreamProvider: 'vllm' | 'quant-cloud';
    readonly billingMode: 'byo-first-quant-fallback';
  };
}

export interface FileConflict {
  readonly path: string;
  readonly reason: 'MODIFY_MODIFY' | 'ADD_ADD' | 'MODIFY_DELETE' | 'DELETE_MODIFY';
  readonly baseBlobSha: string | null;
  readonly sourceBlobSha: string | null;
  readonly targetBlobSha: string | null;
}

export interface PullRequestVerificationReceipt {
  readonly runId: string;
  readonly engine: string;
  readonly testsPassed: boolean;
  readonly typecheckPassed: boolean;
  readonly exitCode: number;
  readonly receiptHash: string;
  readonly verifiedAt: string;
}

export interface PullRequestRecord {
  readonly number: number;
  readonly repoFullName: string;
  readonly title: string;
  readonly description: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly author: string;
  readonly status: PullRequestStatus;
  readonly mergeBaseSha: string;
  readonly sourceHeadSha: string;
  readonly targetHeadSha: string;
  readonly changedFiles: readonly string[];
  readonly conflicts: readonly FileConflict[];
  readonly mergeable: boolean;
  readonly mergeStrategy?: MergeStrategy;
  readonly mergeCommitSha?: string;
  readonly rebasedCommitShas?: readonly string[];
  readonly mergedBy?: string;
  readonly mergedAt?: string;
  readonly verificationReceipt?: PullRequestVerificationReceipt;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RepositoryRecord {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly kind: RepoKind;
  readonly visibility: RepoVisibility;
  readonly defaultBranch: string;
  readonly description: string;
  readonly license: string;
  readonly topics: readonly string[];
  readonly upstreamEngine: 'gitea-mit' | 'csghub-apache2';
  readonly headSha: string;
  readonly branches: Readonly<Record<string, string>>;
  readonly cloneUrls: {
    readonly git: string;
    readonly https: string;
    readonly hfEndpoint?: string;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateRepoInput {
  readonly owner: string;
  readonly name: string;
  readonly kind?: RepoKind;
  readonly visibility?: RepoVisibility;
  readonly defaultBranch?: string;
  readonly description?: string;
  readonly license?: string;
  readonly topics?: readonly string[];
  readonly initialFiles?: Readonly<Record<string, string>>;
  readonly author?: CommitAuthor | string;
  readonly modelCard?: ModelCardMetadata;
}

export interface FileChangeEntry {
  readonly path: string;
  readonly content?: string;
  readonly action?: 'upsert' | 'delete';
}

export interface CommitFilesInput {
  readonly branch?: string;
  readonly createBranchFrom?: string;
  readonly expectedHeadSha?: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly deletePaths?: readonly string[];
  readonly changes?: readonly FileChangeEntry[];
  readonly message: string;
  readonly author?: CommitAuthor | string;
}

export interface CreatePullRequestInput {
  readonly title: string;
  readonly description?: string;
  readonly sourceBranch: string;
  readonly targetBranch?: string;
  readonly author?: string;
  readonly verificationReceipt?: PullRequestVerificationReceipt;
}

export interface MergePullRequestInput {
  readonly strategy?: MergeStrategy;
  readonly mergedBy?: string;
  readonly commitMessage?: string;
  readonly expectedTargetHeadSha?: string;
}

export interface MergePullRequestResult {
  readonly pullRequest: PullRequestRecord;
  readonly mergeCommit: GitCommitObject;
  readonly rebasedCommits?: readonly GitCommitObject[];
}

export interface RegisterLfsArtifactInput {
  readonly filename: string;
  readonly oid: string;
  readonly sizeBytes: number;
  readonly revision?: string;
  readonly mediaType?: string;
  readonly modelCard?: ModelCardMetadata;
  readonly modelCardYaml?: string;
  readonly author?: CommitAuthor | string;
}

export interface RegisterLfsArtifactResult {
  readonly artifact: LfsArtifactRecord;
  readonly lfsPointer: string;
  readonly commit: GitCommitObject;
  readonly modelCard: ModelCardMetadata;
  readonly deploySpec: CloudDeploySpec;
}

export interface HfModelInfo {
  readonly id: string;
  readonly modelId: string;
  readonly repoKind: RepoKind;
  readonly sha: string;
  readonly private: boolean;
  readonly license: string;
  readonly pipeline_tag?: string;
  readonly library_name?: string;
  readonly base_model?: string;
  readonly tags: readonly string[];
  readonly cardData: ModelCardMetadata;
  readonly modelCardYaml: string;
  readonly siblings: readonly {
    readonly rfilename: string;
    readonly size: number;
    readonly format: LfsArtifactFormat;
    readonly lfs: {
      readonly sha256: string;
      readonly oid: string;
      readonly size: number;
      readonly pointerSize: number;
      readonly s3Uri: string;
    };
  }[];
  readonly totalLfsBytes: number;
  readonly hfCloneUrl: string;
  readonly deploySpec: CloudDeploySpec;
}

export interface SearchReposQuery {
  readonly query?: string;
  readonly kind?: RepoKind;
  readonly owner?: string;
  readonly visibility?: RepoVisibility;
  readonly limit?: number;
}

export interface QuantGitHubEngineOptions {
  readonly gitBaseUrl?: string;
  readonly cloudBaseUrl?: string;
  readonly lfsBucket?: string;
  readonly now?: () => Date;
}

interface InternalRepoState {
  id: string;
  owner: string;
  name: string;
  fullName: string;
  kind: RepoKind;
  visibility: RepoVisibility;
  defaultBranch: string;
  description: string;
  license: string;
  topics: string[];
  upstreamEngine: 'gitea-mit' | 'csghub-apache2';
  branches: Map<string, string>;
  commits: Map<string, GitCommitObject>;
  commitOrder: string[];
  pullRequests: Map<number, PullRequestRecord>;
  nextPrNumber: number;
  lfsArtifacts: Map<string, LfsArtifactRecord>;
  modelCard: ModelCardMetadata;
  commitSeq: number;
  createdAt: string;
  updatedAt: string;
}

const SLUG_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const BRANCH_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/;
const SHA256_OID_RE = /^(?:sha256:)?([a-f0-9]{64})$/i;
const VALID_REPO_KINDS: ReadonlySet<string> = new Set<RepoKind>(['CODE', 'MODEL', 'DATASET', 'SPACE']);
const VALID_MERGE_STRATEGIES: ReadonlySet<string> = new Set<MergeStrategy>(['MERGE', 'SQUASH', 'REBASE']);

const SUPPORTED_LFS_EXTENSIONS: Readonly<Record<string, { format: LfsArtifactFormat; mediaType: string }>> =
  Object.freeze({
    '.safetensors': { format: 'safetensors', mediaType: 'application/x-safetensors' },
    '.gguf': { format: 'gguf', mediaType: 'application/x-gguf' },
    '.parquet': { format: 'parquet', mediaType: 'application/vnd.apache.parquet' },
    '.onnx': { format: 'onnx', mediaType: 'application/x-onnx' },
    '.bin': { format: 'binary', mediaType: 'application/octet-stream' },
    '.pt': { format: 'binary', mediaType: 'application/octet-stream' },
    '.pth': { format: 'binary', mediaType: 'application/octet-stream' },
    '.arrow': { format: 'parquet', mediaType: 'application/vnd.apache.arrow.file' },
    '.msgpack': { format: 'binary', mediaType: 'application/msgpack' },
    '.model': { format: 'metadata', mediaType: 'application/octet-stream' },
    '.json': { format: 'metadata', mediaType: 'application/json' },
    '.txt': { format: 'metadata', mediaType: 'text/plain' },
  });

function sha256Hex(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function normalizeRepoKey(owner: string, name: string): string {
  return `${owner.trim().toLowerCase()}/${name.trim().toLowerCase()}`;
}

function assertValidSlugSegment(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new QuantGitError('INVALID_REPO_SLUG', `${field} must be a non-empty string`, 400);
  }
  const trimmed = value.trim();
  if (!SLUG_SEGMENT_RE.test(trimmed) || trimmed === '.' || trimmed === '..' || trimmed.includes('..')) {
    throw new QuantGitError(
      'INVALID_REPO_SLUG',
      `Invalid ${field} "${trimmed}": must match ${SLUG_SEGMENT_RE.source} and contain no '..'`,
      400,
    );
  }
  return trimmed;
}

function assertValidBranchName(branch: unknown): string {
  if (typeof branch !== 'string') {
    throw new QuantGitError('INVALID_REQUEST', 'Branch name must be a non-empty string', 400);
  }
  const trimmed = branch.trim();
  if (
    !BRANCH_NAME_RE.test(trimmed) ||
    trimmed.includes('..') ||
    trimmed.includes('//') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.lock')
  ) {
    throw new QuantGitError('INVALID_REQUEST', `Invalid branch name "${trimmed}"`, 400);
  }
  return trimmed;
}

function assertSafeRepoPath(filePath: unknown): string {
  if (typeof filePath !== 'string') {
    throw new QuantGitError('INVALID_PATH', 'File path must be a non-empty string', 400);
  }
  const normalized = filePath.replace(/\\/g, '/').trim();
  if (
    normalized.length === 0 ||
    normalized.startsWith('/') ||
    normalized.endsWith('/') ||
    normalized.includes('\0')
  ) {
    throw new QuantGitError('INVALID_PATH', `Invalid file path "${filePath}"`, 400);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      throw new QuantGitError('INVALID_PATH', `Unsafe path segment in "${filePath}"`, 400);
    }
  }
  return normalized;
}

function normalizeAuthor(author?: CommitAuthor | string): CommitAuthor {
  if (!author) {
    return { name: 'QuantDev System', email: 'dev@quantrinity.in' };
  }
  if (typeof author === 'string') {
    const clean = author.trim() || 'QuantDev System';
    const localPart = clean.toLowerCase().replace(/[^a-z0-9._-]/g, '.') || 'dev';
    return { name: clean, email: `${localPart}@quantmail.in` };
  }
  const name = author.name?.trim() || 'QuantDev System';
  const email = author.email?.trim() || 'dev@quantrinity.in';
  return { name, email };
}

function serializeModelCardYaml(card: ModelCardMetadata): string {
  const lines: string[] = ['---'];
  if (card.license) lines.push(`license: ${card.license}`);
  if (card.pipelineTag) lines.push(`pipeline_tag: ${card.pipelineTag}`);
  if (card.libraryName) lines.push(`library_name: ${card.libraryName}`);
  if (card.baseModel) lines.push(`base_model: ${card.baseModel}`);
  if (card.architecture) lines.push(`architecture: ${card.architecture}`);
  if (card.quantization) lines.push(`quantization: ${card.quantization}`);
  if (card.parameterCountBillions !== undefined) {
    lines.push(`parameter_count_billions: ${card.parameterCountBillions}`);
  }
  if (card.contextLength !== undefined) {
    lines.push(`context_length: ${card.contextLength}`);
  }
  if (card.languages && card.languages.length > 0) {
    lines.push('language:');
    for (const lang of card.languages) lines.push(`  - ${lang}`);
  }
  if (card.datasets && card.datasets.length > 0) {
    lines.push('datasets:');
    for (const ds of card.datasets) lines.push(`  - ${ds}`);
  }
  if (card.tags && card.tags.length > 0) {
    lines.push('tags:');
    for (const tag of card.tags) lines.push(`  - ${tag}`);
  }
  lines.push('---');
  return lines.join('\n');
}

export function parseModelCardYaml(rawYaml: string): ModelCardMetadata {
  const cleaned = rawYaml
    .replace(/\r\n/g, '\n')
    .replace(/^---\s*\n/, '')
    .replace(/\n---\s*[\s\S]*$/, '');
  const lines = cleaned.split('\n');

  const scalars: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  let activeListKey: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const listMatch = /^-\s+(.+)$/.exec(trimmed);
    if (listMatch && listMatch[1] && activeListKey) {
      const val = listMatch[1].trim().replace(/^['"]|['"]$/g, '');
      const list = lists[activeListKey] ?? [];
      list.push(val);
      lists[activeListKey] = list;
      continue;
    }

    const kvMatch = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (kvMatch && kvMatch[1]) {
      const key = kvMatch[1].trim();
      const rawVal = (kvMatch[2] ?? '').trim();
      if (rawVal.length === 0) {
        activeListKey = key;
        if (!lists[key]) lists[key] = [];
      } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        activeListKey = null;
        lists[key] = rawVal
          .slice(1, -1)
          .split(',')
          .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
          .filter(Boolean);
      } else {
        activeListKey = null;
        scalars[key] = rawVal.replace(/^['"]|['"]$/g, '');
      }
    }
  }

  const paramBillions = scalars['parameter_count_billions']
    ? Number(scalars['parameter_count_billions'])
    : undefined;
  const ctxLen = scalars['context_length'] ? Number(scalars['context_length']) : undefined;

  return {
    ...(scalars['license'] ? { license: scalars['license'] } : {}),
    ...(scalars['base_model'] ? { baseModel: scalars['base_model'] } : {}),
    ...(scalars['pipeline_tag'] ? { pipelineTag: scalars['pipeline_tag'] } : {}),
    ...(scalars['library_name'] ? { libraryName: scalars['library_name'] } : {}),
    ...(scalars['quantization'] ? { quantization: scalars['quantization'] } : {}),
    ...(scalars['architecture'] ? { architecture: scalars['architecture'] } : {}),
    ...(paramBillions !== undefined && Number.isFinite(paramBillions)
      ? { parameterCountBillions: paramBillions }
      : {}),
    ...(ctxLen !== undefined && Number.isFinite(ctxLen) ? { contextLength: ctxLen } : {}),
    ...(lists['tags'] ? { tags: lists['tags'] } : {}),
    ...(lists['datasets'] ? { datasets: lists['datasets'] } : {}),
    ...(lists['language'] || lists['languages']
      ? { languages: lists['language'] ?? lists['languages'] }
      : {}),
  };
}

function mergeModelCards(base: ModelCardMetadata, patch?: ModelCardMetadata): ModelCardMetadata {
  if (!patch) return base;
  return {
    license: patch.license ?? base.license,
    baseModel: patch.baseModel ?? base.baseModel,
    pipelineTag: patch.pipelineTag ?? base.pipelineTag,
    libraryName: patch.libraryName ?? base.libraryName,
    quantization: patch.quantization ?? base.quantization,
    architecture: patch.architecture ?? base.architecture,
    parameterCountBillions: patch.parameterCountBillions ?? base.parameterCountBillions,
    contextLength: patch.contextLength ?? base.contextLength,
    tags: patch.tags ? Array.from(new Set(patch.tags)) : base.tags,
    datasets: patch.datasets ? Array.from(new Set(patch.datasets)) : base.datasets,
    languages: patch.languages ? Array.from(new Set(patch.languages)) : base.languages,
  };
}

function detectLfsExtension(filename: string): { format: LfsArtifactFormat; mediaType: string } | null {
  const lower = filename.toLowerCase();
  for (const [ext, info] of Object.entries(SUPPORTED_LFS_EXTENSIONS)) {
    if (lower.endsWith(ext)) {
      return info;
    }
  }
  return null;
}

function buildLfsPointer(sha256: string, sizeBytes: number): string {
  return [
    'version https://git-lfs.github.com/spec/v1',
    `oid sha256:${sha256}`,
    `size ${sizeBytes}`,
    '',
  ].join('\n');
}

interface ThreeWayMergeOutcome {
  readonly mergedTree: Map<string, string>; // path -> blobSha
  readonly conflicts: readonly FileConflict[];
  readonly changedFiles: readonly string[];
}

function computeThreeWayMerge(
  baseTree: ReadonlyMap<string, string>,
  targetTree: ReadonlyMap<string, string>,
  sourceTree: ReadonlyMap<string, string>,
): ThreeWayMergeOutcome {
  const allPaths = Array.from(
    new Set([...baseTree.keys(), ...targetTree.keys(), ...sourceTree.keys()]),
  ).sort();

  const mergedTree = new Map<string, string>();
  const conflicts: FileConflict[] = [];
  const changedFiles: string[] = [];

  for (const filePath of allPaths) {
    const baseSha = baseTree.get(filePath);
    const targetSha = targetTree.get(filePath);
    const sourceSha = sourceTree.get(filePath);

    if (sourceSha !== baseSha) {
      changedFiles.push(filePath);
    }

    if (sourceSha === targetSha) {
      if (targetSha !== undefined) {
        mergedTree.set(filePath, targetSha);
      }
      continue;
    }

    if (sourceSha === baseSha) {
      // Only target modified/deleted/added this path -> keep target
      if (targetSha !== undefined) {
        mergedTree.set(filePath, targetSha);
      }
      continue;
    }

    if (targetSha === baseSha) {
      // Only source modified/deleted/added this path -> take source
      if (sourceSha !== undefined) {
        mergedTree.set(filePath, sourceSha);
      }
      continue;
    }

    // Both target and source diverged from base on the same path -> conflict!
    let reason: FileConflict['reason'];
    if (baseSha === undefined) {
      reason = 'ADD_ADD';
    } else if (sourceSha === undefined) {
      reason = 'DELETE_MODIFY';
    } else if (targetSha === undefined) {
      reason = 'MODIFY_DELETE';
    } else {
      reason = 'MODIFY_MODIFY';
    }

    conflicts.push({
      path: filePath,
      reason,
      baseBlobSha: baseSha ?? null,
      sourceBlobSha: sourceSha ?? null,
      targetBlobSha: targetSha ?? null,
    });
  }

  return { mergedTree, conflicts, changedFiles };
}

export class QuantGitHubEngine {
  private readonly gitBaseUrl: string;
  private readonly cloudBaseUrl: string;
  private readonly lfsBucket: string;
  private readonly now: () => Date;

  // Global content-addressed Git object stores (SHA-256 deduplicated across all repos)
  private readonly blobs = new Map<string, GitBlobObject>();
  private readonly trees = new Map<string, GitTreeObject>();
  private readonly repos = new Map<string, InternalRepoState>();

  constructor(options: QuantGitHubEngineOptions = {}) {
    this.gitBaseUrl = (options.gitBaseUrl ?? 'https://git.quantrinity.in').replace(/\/+$/, '');
    this.cloudBaseUrl = (options.cloudBaseUrl ?? 'http://127.0.0.1:4100').replace(/\/+$/, '');
    this.lfsBucket = options.lfsBucket ?? 'quant-git-lfs';
    this.now = options.now ?? (() => new Date());
  }

  private storeBlob(content: string): GitBlobObject {
    const byteLength = Buffer.byteLength(content, 'utf8');
    const sha = sha256Hex(`blob ${byteLength}\0${content}`);
    const existing = this.blobs.get(sha);
    if (existing) return existing;

    const blob: GitBlobObject = Object.freeze({
      type: 'blob',
      sha,
      size: byteLength,
      content,
    });
    this.blobs.set(sha, blob);
    return blob;
  }

  private storeTree(pathToBlobSha: ReadonlyMap<string, string>): GitTreeObject {
    const sortedPaths = Array.from(pathToBlobSha.keys()).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const entries: GitTreeEntry[] = [];
    const lines: string[] = [];

    for (const filePath of sortedPaths) {
      const blobSha = pathToBlobSha.get(filePath);
      if (!blobSha) continue;
      const blob = this.blobs.get(blobSha);
      const size = blob ? blob.size : 0;
      const entry: GitTreeEntry = Object.freeze({
        path: filePath,
        mode: '100644',
        blobSha,
        size,
      });
      entries.push(entry);
      lines.push(`${entry.mode} ${entry.blobSha} ${entry.path}`);
    }

    const payload = lines.join('\n');
    const sha = sha256Hex(`tree ${Buffer.byteLength(payload, 'utf8')}\0${payload}`);
    const existing = this.trees.get(sha);
    if (existing) return existing;

    const tree: GitTreeObject = Object.freeze({
      type: 'tree',
      sha,
      entries: Object.freeze(entries),
    });
    this.trees.set(sha, tree);
    return tree;
  }

  private createCommitObject(
    repo: InternalRepoState,
    params: {
      treeSha: string;
      parents: readonly string[];
      branch: string;
      author: CommitAuthor;
      message: string;
      addedPaths: readonly string[];
      modifiedPaths: readonly string[];
      deletedPaths: readonly string[];
    },
  ): GitCommitObject {
    const timestamp = this.now().toISOString();
    repo.commitSeq += 1;
    const canonical = JSON.stringify({
      repo: repo.fullName,
      tree: params.treeSha,
      parents: params.parents,
      author: params.author,
      message: params.message,
      timestamp,
      seq: repo.commitSeq,
    });
    const sha = sha256Hex(`commit ${Buffer.byteLength(canonical, 'utf8')}\0${canonical}`);

    const commit: GitCommitObject = Object.freeze({
      type: 'commit',
      sha,
      repoFullName: repo.fullName,
      treeSha: params.treeSha,
      parents: Object.freeze([...params.parents]),
      branch: params.branch,
      author: Object.freeze({ ...params.author }),
      message: params.message,
      timestamp,
      addedPaths: Object.freeze([...params.addedPaths].sort()),
      modifiedPaths: Object.freeze([...params.modifiedPaths].sort()),
      deletedPaths: Object.freeze([...params.deletedPaths].sort()),
    });

    repo.commits.set(sha, commit);
    repo.commitOrder.push(sha);
    return commit;
  }

  private getInternalRepo(owner: string, name: string): InternalRepoState {
    const cleanOwner = assertValidSlugSegment(owner, 'owner');
    const cleanName = assertValidSlugSegment(name, 'name');
    const key = normalizeRepoKey(cleanOwner, cleanName);
    const repo = this.repos.get(key);
    if (!repo) {
      throw new QuantGitError(
        'REPO_NOT_FOUND',
        `Repository '${cleanOwner}/${cleanName}' not found`,
        404,
      );
    }
    return repo;
  }

  private getTreePathMap(treeSha: string): Map<string, string> {
    const tree = this.trees.get(treeSha);
    const map = new Map<string, string>();
    if (!tree) return map;
    for (const entry of tree.entries) {
      map.set(entry.path, entry.blobSha);
    }
    return map;
  }

  private toPublicRepo(repo: InternalRepoState): RepositoryRecord {
    const branchesObj: Record<string, string> = {};
    for (const [bName, bSha] of repo.branches.entries()) {
      branchesObj[bName] = bSha;
    }
    const headSha = repo.branches.get(repo.defaultBranch) ?? '';
    const hfPrefix =
      repo.kind === 'MODEL'
        ? 'models'
        : repo.kind === 'DATASET'
          ? 'datasets'
          : repo.kind === 'SPACE'
            ? 'spaces'
            : undefined;

    return Object.freeze({
      id: repo.id,
      owner: repo.owner,
      name: repo.name,
      fullName: repo.fullName,
      kind: repo.kind,
      visibility: repo.visibility,
      defaultBranch: repo.defaultBranch,
      description: repo.description,
      license: repo.license,
      topics: Object.freeze([...repo.topics]),
      upstreamEngine: repo.upstreamEngine,
      headSha,
      branches: Object.freeze(branchesObj),
      cloneUrls: Object.freeze({
        git: `git@git.quantrinity.in:${repo.fullName}.git`,
        https: `${this.gitBaseUrl}/${repo.fullName}.git`,
        ...(hfPrefix ? { hfEndpoint: `${this.gitBaseUrl}/hf/${hfPrefix}/${repo.fullName}` } : {}),
      }),
      createdAt: repo.createdAt,
      updatedAt: repo.updatedAt,
    });
  }

  public getBlob(sha: string): GitBlobObject | undefined {
    return this.blobs.get(sha);
  }

  public getTree(sha: string): GitTreeObject | undefined {
    return this.trees.get(sha);
  }

  public createRepo(input: CreateRepoInput): RepositoryRecord {
    const owner = assertValidSlugSegment(input?.owner, 'owner');
    const name = assertValidSlugSegment(input?.name, 'name');
    const kind: RepoKind = input.kind ?? 'CODE';
    if (!VALID_REPO_KINDS.has(kind)) {
      throw new QuantGitError(
        'INVALID_REQUEST',
        `Invalid repository kind '${String(kind)}' (expected CODE | MODEL | DATASET | SPACE)`,
        400,
      );
    }
    const visibility: RepoVisibility = input.visibility ?? 'private';
    if (visibility !== 'public' && visibility !== 'private') {
      throw new QuantGitError(
        'INVALID_REQUEST',
        `Invalid visibility '${String(visibility)}' (expected public | private)`,
        400,
      );
    }

    const defaultBranch = assertValidBranchName(input.defaultBranch ?? 'main');
    const key = normalizeRepoKey(owner, name);
    if (this.repos.has(key)) {
      throw new QuantGitError('REPO_ALREADY_EXISTS', `Repository '${owner}/${name}' already exists`, 409);
    }

    const nowIso = this.now().toISOString();
    const license = (input.license ?? 'MIT').trim() || 'MIT';
    const description = (input.description ?? '').trim();
    const topics = Array.from(
      new Set((input.topics ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)),
    );

    const initialModelCard: ModelCardMetadata =
      kind === 'CODE'
        ? {}
        : mergeModelCards(
            {
              license,
              pipelineTag:
                kind === 'MODEL'
                  ? 'text-generation'
                  : kind === 'DATASET'
                    ? 'tabular-classification'
                    : 'gradio-space',
              libraryName: kind === 'MODEL' ? 'transformers' : kind === 'DATASET' ? 'datasets' : 'quant-space',
              tags: topics.length > 0 ? topics : [kind.toLowerCase(), 'quant-git'],
            },
            input.modelCard,
          );

    const repoState: InternalRepoState = {
      id: `repo_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
      owner,
      name,
      fullName: `${owner}/${name}`,
      kind,
      visibility,
      defaultBranch,
      description,
      license,
      topics,
      upstreamEngine: kind === 'CODE' ? 'gitea-mit' : 'csghub-apache2',
      branches: new Map<string, string>(),
      commits: new Map<string, GitCommitObject>(),
      commitOrder: [],
      pullRequests: new Map<number, PullRequestRecord>(),
      nextPrNumber: 1,
      lfsArtifacts: new Map<string, LfsArtifactRecord>(),
      modelCard: initialModelCard,
      commitSeq: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    // Build initial file tree
    const initialTreeMap = new Map<string, string>();
    const rawFiles: Record<string, string> = input.initialFiles ? { ...input.initialFiles } : {};
    if (Object.keys(rawFiles).length === 0) {
      if (kind === 'CODE') {
        rawFiles['README.md'] = `# ${repoState.fullName}\n\n${description || 'Initialized on QuantGit.'}\n`;
      } else {
        rawFiles['README.md'] = `${serializeModelCardYaml(initialModelCard)}\n\n# ${repoState.fullName}\n\n${description || `QuantGit ${kind} repository.`}\n`;
      }
    }

    const addedPaths: string[] = [];
    for (const [rawPath, content] of Object.entries(rawFiles)) {
      const safePath = assertSafeRepoPath(rawPath);
      const blob = this.storeBlob(String(content));
      initialTreeMap.set(safePath, blob.sha);
      addedPaths.push(safePath);
    }

    const rootTree = this.storeTree(initialTreeMap);
    const rootCommit = this.createCommitObject(repoState, {
      treeSha: rootTree.sha,
      parents: [],
      branch: defaultBranch,
      author: normalizeAuthor(input.author ?? owner),
      message: `Initial commit for ${repoState.fullName} (${kind})`,
      addedPaths,
      modifiedPaths: [],
      deletedPaths: [],
    });

    repoState.branches.set(defaultBranch, rootCommit.sha);
    this.repos.set(key, repoState);
    return this.toPublicRepo(repoState);
  }

  public getRepo(owner: string, name: string): RepositoryRecord | undefined {
    const key = normalizeRepoKey(owner, name);
    const repo = this.repos.get(key);
    return repo ? this.toPublicRepo(repo) : undefined;
  }

  public getRepoOrThrow(owner: string, name: string): RepositoryRecord {
    return this.toPublicRepo(this.getInternalRepo(owner, name));
  }

  public listRepos(): readonly RepositoryRecord[] {
    return Object.freeze(Array.from(this.repos.values()).map((r) => this.toPublicRepo(r)));
  }

  public searchRepos(params: SearchReposQuery = {}): readonly RepositoryRecord[] {
    const q = (params.query ?? '').trim().toLowerCase();
    const limit = params.limit && params.limit > 0 ? Math.min(params.limit, 200) : 50;
    const ownerFilter = params.owner?.trim().toLowerCase();

    const matches: RepositoryRecord[] = [];
    for (const repo of this.repos.values()) {
      if (params.kind && repo.kind !== params.kind) continue;
      if (params.visibility && repo.visibility !== params.visibility) continue;
      if (ownerFilter && repo.owner.toLowerCase() !== ownerFilter) continue;

      if (q.length > 0) {
        const haystack = [
          repo.fullName,
          repo.description,
          repo.kind,
          repo.license,
          ...repo.topics,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) continue;
      }

      matches.push(this.toPublicRepo(repo));
      if (matches.length >= limit) break;
    }

    return Object.freeze(matches);
  }

  public createBranch(
    owner: string,
    name: string,
    branchName: string,
    fromRef?: string,
  ): { readonly branch: string; readonly headSha: string } {
    const repo = this.getInternalRepo(owner, name);
    const cleanBranch = assertValidBranchName(branchName);
    if (repo.branches.has(cleanBranch)) {
      throw new QuantGitError(
        'BRANCH_ALREADY_EXISTS',
        `Branch '${cleanBranch}' already exists in '${repo.fullName}'`,
        409,
      );
    }

    const baseRef = fromRef ?? repo.defaultBranch;
    const baseSha = repo.branches.get(baseRef) ?? (repo.commits.has(baseRef) ? baseRef : undefined);
    if (!baseSha) {
      throw new QuantGitError(
        'BRANCH_NOT_FOUND',
        `Base ref '${baseRef}' not found in '${repo.fullName}'`,
        404,
      );
    }

    repo.branches.set(cleanBranch, baseSha);
    repo.updatedAt = this.now().toISOString();
    return Object.freeze({ branch: cleanBranch, headSha: baseSha });
  }

  public readTreeFiles(owner: string, name: string, refOrSha?: string): Readonly<Record<string, string>> {
    const repo = this.getInternalRepo(owner, name);
    const targetRef = refOrSha ?? repo.defaultBranch;
    const commitSha = repo.branches.get(targetRef) ?? (repo.commits.has(targetRef) ? targetRef : undefined);
    if (!commitSha) {
      throw new QuantGitError(
        'COMMIT_NOT_FOUND',
        `Ref or commit '${targetRef}' not found in '${repo.fullName}'`,
        404,
      );
    }
    const commit = repo.commits.get(commitSha);
    if (!commit) {
      throw new QuantGitError('COMMIT_NOT_FOUND', `Commit '${commitSha}' not found`, 404);
    }
    const tree = this.trees.get(commit.treeSha);
    const out: Record<string, string> = {};
    if (tree) {
      for (const entry of tree.entries) {
        const blob = this.blobs.get(entry.blobSha);
        if (blob) {
          out[entry.path] = blob.content;
        }
      }
    }
    return Object.freeze(out);
  }

  public getCommit(owner: string, name: string, commitSha: string): GitCommitObject | undefined {
    const repo = this.getInternalRepo(owner, name);
    return repo.commits.get(commitSha);
  }

  public listCommits(owner: string, name: string, limit = 50): readonly GitCommitObject[] {
    const repo = this.getInternalRepo(owner, name);
    const slice = repo.commitOrder.slice(-Math.max(1, limit)).reverse();
    const out: GitCommitObject[] = [];
    for (const sha of slice) {
      const c = repo.commits.get(sha);
      if (c) out.push(c);
    }
    return Object.freeze(out);
  }

  /**
   * Commit file upserts/deletions onto a branch with optimistic concurrency control.
   * Rejects stale writes with 409 STALE_HEAD_CONFLICT when `expectedHeadSha` does not match
   * the current branch head SHA.
   */
  public commitFiles(
    owner: string,
    name: string,
    input: CommitFilesInput,
  ): { readonly commit: GitCommitObject; readonly branch: string; readonly headSha: string } {
    const repo = this.getInternalRepo(owner, name);
    if (typeof input?.message !== 'string' || input.message.trim().length === 0) {
      throw new QuantGitError('INVALID_REQUEST', 'Commit message is required', 400);
    }

    const branch = assertValidBranchName(input.branch ?? repo.defaultBranch);
    let currentHeadSha = repo.branches.get(branch);

    if (!currentHeadSha) {
      if (input.createBranchFrom) {
        const baseRef = input.createBranchFrom;
        const resolved = repo.branches.get(baseRef) ?? (repo.commits.has(baseRef) ? baseRef : undefined);
        if (!resolved) {
          throw new QuantGitError(
            'BRANCH_NOT_FOUND',
            `Base ref '${baseRef}' not found in '${repo.fullName}'`,
            404,
          );
        }
        currentHeadSha = resolved;
      } else {
        throw new QuantGitError(
          'BRANCH_NOT_FOUND',
          `Branch '${branch}' does not exist in '${repo.fullName}' (pass createBranchFrom to fork a new branch)`,
          404,
        );
      }
    }

    // OPTIMISTIC CONCURRENCY CHECK (409 Conflict on stale expectedHeadSha)
    if (input.expectedHeadSha !== undefined && input.expectedHeadSha !== currentHeadSha) {
      throw new QuantGitError(
        'STALE_HEAD_CONFLICT',
        `Stale write rejected on '${repo.fullName}@${branch}': expectedHeadSha=${input.expectedHeadSha}, actualHeadSha=${currentHeadSha}`,
        409,
        {
          repoFullName: repo.fullName,
          branch,
          expectedHeadSha: input.expectedHeadSha,
          actualHeadSha: currentHeadSha,
        },
      );
    }

    const parentCommit = repo.commits.get(currentHeadSha);
    if (!parentCommit) {
      throw new QuantGitError('COMMIT_NOT_FOUND', `Parent commit '${currentHeadSha}' missing`, 500);
    }

    const nextTreeMap = this.getTreePathMap(parentCommit.treeSha);
    const addedPaths: string[] = [];
    const modifiedPaths: string[] = [];
    const deletedPaths: string[] = [];

    const applyUpsert = (rawPath: string, content: string) => {
      const safePath = assertSafeRepoPath(rawPath);
      const blob = this.storeBlob(content);
      const prevSha = nextTreeMap.get(safePath);
      if (prevSha === undefined) {
        addedPaths.push(safePath);
      } else if (prevSha !== blob.sha) {
        modifiedPaths.push(safePath);
      }
      nextTreeMap.set(safePath, blob.sha);
    };

    const applyDelete = (rawPath: string) => {
      const safePath = assertSafeRepoPath(rawPath);
      if (nextTreeMap.delete(safePath)) {
        deletedPaths.push(safePath);
      }
    };

    if (input.files) {
      for (const [rawPath, content] of Object.entries(input.files)) {
        applyUpsert(rawPath, String(content));
      }
    }
    if (input.deletePaths) {
      for (const rawPath of input.deletePaths) {
        applyDelete(rawPath);
      }
    }
    if (input.changes) {
      for (const change of input.changes) {
        if (change.action === 'delete') {
          applyDelete(change.path);
        } else {
          if (typeof change.content !== 'string') {
            throw new QuantGitError(
              'INVALID_REQUEST',
              `File upsert for '${change.path}' requires string content`,
              400,
            );
          }
          applyUpsert(change.path, change.content);
        }
      }
    }

    if (addedPaths.length === 0 && modifiedPaths.length === 0 && deletedPaths.length === 0) {
      throw new QuantGitError(
        'INVALID_REQUEST',
        'Commit must contain at least one file addition, modification, or deletion',
        400,
      );
    }

    const nextTree = this.storeTree(nextTreeMap);
    const commit = this.createCommitObject(repo, {
      treeSha: nextTree.sha,
      parents: [currentHeadSha],
      branch,
      author: normalizeAuthor(input.author),
      message: input.message.trim(),
      addedPaths,
      modifiedPaths,
      deletedPaths,
    });

    repo.branches.set(branch, commit.sha);
    repo.updatedAt = commit.timestamp;

    return Object.freeze({ commit, branch, headSha: commit.sha });
  }

  private findMergeBase(repo: InternalRepoState, shaA: string, shaB: string): string {
    const distA = new Map<string, number>();
    const queueA: Array<{ sha: string; dist: number }> = [{ sha: shaA, dist: 0 }];
    while (queueA.length > 0) {
      const current = queueA.shift()!;
      if (distA.has(current.sha)) continue;
      distA.set(current.sha, current.dist);
      const commit = repo.commits.get(current.sha);
      if (!commit) continue;
      for (const parent of commit.parents) {
        if (!distA.has(parent)) {
          queueA.push({ sha: parent, dist: current.dist + 1 });
        }
      }
    }

    let bestSha: string | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    const visitedB = new Set<string>();
    const queueB: Array<{ sha: string; dist: number }> = [{ sha: shaB, dist: 0 }];

    while (queueB.length > 0) {
      const current = queueB.shift()!;
      if (visitedB.has(current.sha)) continue;
      visitedB.add(current.sha);

      const dA = distA.get(current.sha);
      if (dA !== undefined) {
        const score = dA + current.dist;
        if (score < bestScore) {
          bestScore = score;
          bestSha = current.sha;
        }
      }

      const commit = repo.commits.get(current.sha);
      if (!commit) continue;
      for (const parent of commit.parents) {
        if (!visitedB.has(parent)) {
          queueB.push({ sha: parent, dist: current.dist + 1 });
        }
      }
    }

    if (!bestSha) {
      throw new QuantGitError(
        'MERGE_CONFLICT',
        `No common merge base between commits ${shaA} and ${shaB}`,
        409,
      );
    }
    return bestSha;
  }

  public createPullRequest(
    owner: string,
    name: string,
    input: CreatePullRequestInput,
  ): PullRequestRecord {
    const repo = this.getInternalRepo(owner, name);
    if (typeof input?.title !== 'string' || input.title.trim().length === 0) {
      throw new QuantGitError('INVALID_REQUEST', 'Pull request title is required', 400);
    }

    const sourceBranch = assertValidBranchName(input.sourceBranch);
    const targetBranch = assertValidBranchName(input.targetBranch ?? repo.defaultBranch);
    if (sourceBranch === targetBranch) {
      throw new QuantGitError(
        'INVALID_REQUEST',
        'sourceBranch and targetBranch must be different',
        400,
      );
    }

    const sourceHeadSha = repo.branches.get(sourceBranch);
    if (!sourceHeadSha) {
      throw new QuantGitError(
        'BRANCH_NOT_FOUND',
        `Source branch '${sourceBranch}' not found in '${repo.fullName}'`,
        404,
      );
    }
    const targetHeadSha = repo.branches.get(targetBranch);
    if (!targetHeadSha) {
      throw new QuantGitError(
        'BRANCH_NOT_FOUND',
        `Target branch '${targetBranch}' not found in '${repo.fullName}'`,
        404,
      );
    }

    const mergeBaseSha = this.findMergeBase(repo, sourceHeadSha, targetHeadSha);
    const baseCommit = repo.commits.get(mergeBaseSha)!;
    const sourceCommit = repo.commits.get(sourceHeadSha)!;
    const targetCommit = repo.commits.get(targetHeadSha)!;

    const preview = computeThreeWayMerge(
      this.getTreePathMap(baseCommit.treeSha),
      this.getTreePathMap(targetCommit.treeSha),
      this.getTreePathMap(sourceCommit.treeSha),
    );

    const prNumber = repo.nextPrNumber;
    repo.nextPrNumber += 1;
    const nowIso = this.now().toISOString();

    const pr: PullRequestRecord = Object.freeze({
      number: prNumber,
      repoFullName: repo.fullName,
      title: input.title.trim(),
      description: (input.description ?? '').trim(),
      sourceBranch,
      targetBranch,
      author: (input.author ?? repo.owner).trim(),
      status: 'OPEN',
      mergeBaseSha,
      sourceHeadSha,
      targetHeadSha,
      changedFiles: Object.freeze([...preview.changedFiles]),
      conflicts: Object.freeze([...preview.conflicts]),
      mergeable: preview.conflicts.length === 0,
      ...(input.verificationReceipt
        ? { verificationReceipt: Object.freeze({ ...input.verificationReceipt }) }
        : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    repo.pullRequests.set(prNumber, pr);
    repo.updatedAt = nowIso;
    return pr;
  }

  public getPullRequest(owner: string, name: string, prNumber: number): PullRequestRecord | undefined {
    const repo = this.getInternalRepo(owner, name);
    return repo.pullRequests.get(prNumber);
  }

  public listPullRequests(owner: string, name: string): readonly PullRequestRecord[] {
    const repo = this.getInternalRepo(owner, name);
    return Object.freeze(Array.from(repo.pullRequests.values()));
  }

  /**
   * Merge an open Pull Request with live 3-way file-level conflict detection.
   * Supports MERGE (2-parent merge commit), SQUASH (single squashed commit),
   * and REBASE (linear replay of source commits onto target head).
   */
  public mergePullRequest(
    owner: string,
    name: string,
    prNumber: number,
    input: MergePullRequestInput = {},
  ): MergePullRequestResult {
    const repo = this.getInternalRepo(owner, name);
    const pr = repo.pullRequests.get(prNumber);
    if (!pr) {
      throw new QuantGitError(
        'PR_NOT_FOUND',
        `Pull request #${prNumber} not found in '${repo.fullName}'`,
        404,
      );
    }
    if (pr.status !== 'OPEN') {
      throw new QuantGitError(
        'PR_ALREADY_CLOSED',
        `Pull request #${prNumber} is already ${pr.status}`,
        409,
      );
    }

    const strategy: MergeStrategy = input.strategy ?? 'MERGE';
    if (!VALID_MERGE_STRATEGIES.has(strategy)) {
      throw new QuantGitError(
        'INVALID_REQUEST',
        `Invalid merge strategy '${String(strategy)}' (expected MERGE | SQUASH | REBASE)`,
        400,
      );
    }

    const sourceHeadSha = repo.branches.get(pr.sourceBranch);
    const targetHeadSha = repo.branches.get(pr.targetBranch);
    if (!sourceHeadSha || !targetHeadSha) {
      throw new QuantGitError(
        'BRANCH_NOT_FOUND',
        `PR branches '${pr.sourceBranch}' or '${pr.targetBranch}' no longer exist`,
        404,
      );
    }

    if (input.expectedTargetHeadSha !== undefined && input.expectedTargetHeadSha !== targetHeadSha) {
      throw new QuantGitError(
        'STALE_HEAD_CONFLICT',
        `Target branch '${pr.targetBranch}' moved: expected ${input.expectedTargetHeadSha}, actual ${targetHeadSha}`,
        409,
        {
          expectedHeadSha: input.expectedTargetHeadSha,
          actualHeadSha: targetHeadSha,
          branch: pr.targetBranch,
        },
      );
    }

    const mergeBaseSha = this.findMergeBase(repo, sourceHeadSha, targetHeadSha);
    if (sourceHeadSha === mergeBaseSha) {
      throw new QuantGitError(
        'NOTHING_TO_MERGE',
        `Source branch '${pr.sourceBranch}' has no new commits ahead of '${pr.targetBranch}'`,
        409,
      );
    }

    const baseTree = this.getTreePathMap(repo.commits.get(mergeBaseSha)!.treeSha);
    const targetTree = this.getTreePathMap(repo.commits.get(targetHeadSha)!.treeSha);
    const sourceTree = this.getTreePathMap(repo.commits.get(sourceHeadSha)!.treeSha);

    const outcome = computeThreeWayMerge(baseTree, targetTree, sourceTree);
    if (outcome.conflicts.length > 0) {
      const updatedPr: PullRequestRecord = Object.freeze({
        ...pr,
        mergeBaseSha,
        sourceHeadSha,
        targetHeadSha,
        changedFiles: Object.freeze([...outcome.changedFiles]),
        conflicts: Object.freeze([...outcome.conflicts]),
        mergeable: false,
        updatedAt: this.now().toISOString(),
      });
      repo.pullRequests.set(prNumber, updatedPr);

      throw new QuantGitError(
        'MERGE_CONFLICT',
        `Cannot merge PR #${prNumber} (${pr.sourceBranch} -> ${pr.targetBranch}): ${outcome.conflicts.length} file conflict(s) detected (${outcome.conflicts.map((c) => c.path).join(', ')})`,
        409,
        {
          prNumber,
          strategy,
          conflicts: outcome.conflicts,
        },
      );
    }

    const mergedBy = (input.mergedBy ?? 'quant-dev').trim() || 'quant-dev';
    const mergerAuthor = normalizeAuthor(mergedBy);

    const diffStats = (prevMap: ReadonlyMap<string, string>, nextMap: ReadonlyMap<string, string>) => {
      const added: string[] = [];
      const modified: string[] = [];
      const deleted: string[] = [];
      for (const [p, sha] of nextMap.entries()) {
        const prev = prevMap.get(p);
        if (prev === undefined) added.push(p);
        else if (prev !== sha) modified.push(p);
      }
      for (const p of prevMap.keys()) {
        if (!nextMap.has(p)) deleted.push(p);
      }
      return { added, modified, deleted };
    };

    let finalCommit: GitCommitObject;
    let rebasedCommits: GitCommitObject[] | undefined;

    if (strategy === 'MERGE') {
      const mergedTreeObj = this.storeTree(outcome.mergedTree);
      const stats = diffStats(targetTree, outcome.mergedTree);
      finalCommit = this.createCommitObject(repo, {
        treeSha: mergedTreeObj.sha,
        parents: [targetHeadSha, sourceHeadSha],
        branch: pr.targetBranch,
        author: mergerAuthor,
        message:
          input.commitMessage?.trim() ||
          `Merge pull request #${pr.number} from ${pr.sourceBranch}: ${pr.title}`,
        addedPaths: stats.added,
        modifiedPaths: stats.modified,
        deletedPaths: stats.deleted,
      });
    } else if (strategy === 'SQUASH') {
      const mergedTreeObj = this.storeTree(outcome.mergedTree);
      const stats = diffStats(targetTree, outcome.mergedTree);
      finalCommit = this.createCommitObject(repo, {
        treeSha: mergedTreeObj.sha,
        parents: [targetHeadSha],
        branch: pr.targetBranch,
        author: mergerAuthor,
        message: input.commitMessage?.trim() || `${pr.title} (#${pr.number})`,
        addedPaths: stats.added,
        modifiedPaths: stats.modified,
        deletedPaths: stats.deleted,
      });
    } else {
      // REBASE: collect linear chain of commits from mergeBaseSha -> sourceHeadSha and replay on targetHeadSha
      const chain: GitCommitObject[] = [];
      let cursor: string | undefined = sourceHeadSha;
      const seen = new Set<string>();
      while (cursor && cursor !== mergeBaseSha && !seen.has(cursor)) {
        seen.add(cursor);
        const commitObj = repo.commits.get(cursor);
        if (!commitObj) break;
        chain.push(commitObj);
        cursor = commitObj.parents[0];
      }
      chain.reverse();

      if (chain.length === 0) {
        throw new QuantGitError('NOTHING_TO_MERGE', 'No commits available to rebase', 409);
      }

      // First validate every replay step purely before writing new commits so partial state never leaks
      const replayPlans: Array<{
        original: GitCommitObject;
        nextTreeMap: Map<string, string>;
        prevTreeMap: Map<string, string>;
      }> = [];
      let rollingTree = new Map(targetTree);

      for (const orig of chain) {
        const origParentTree = orig.parents[0]
          ? this.getTreePathMap(repo.commits.get(orig.parents[0])!.treeSha)
          : new Map<string, string>();
        const origCommitTree = this.getTreePathMap(orig.treeSha);
        const stepOutcome = computeThreeWayMerge(origParentTree, rollingTree, origCommitTree);
        if (stepOutcome.conflicts.length > 0) {
          throw new QuantGitError(
            'MERGE_CONFLICT',
            `Rebase conflict replaying commit ${orig.sha.slice(0, 12)}: ${stepOutcome.conflicts.map((c) => c.path).join(', ')}`,
            409,
            { prNumber, strategy: 'REBASE', commitSha: orig.sha, conflicts: stepOutcome.conflicts },
          );
        }
        replayPlans.push({
          original: orig,
          prevTreeMap: rollingTree,
          nextTreeMap: stepOutcome.mergedTree,
        });
        rollingTree = stepOutcome.mergedTree;
      }

      rebasedCommits = [];
      let currentParentSha = targetHeadSha;
      for (const plan of replayPlans) {
        const treeObj = this.storeTree(plan.nextTreeMap);
        const stats = diffStats(plan.prevTreeMap, plan.nextTreeMap);
        const rebased = this.createCommitObject(repo, {
          treeSha: treeObj.sha,
          parents: [currentParentSha],
          branch: pr.targetBranch,
          author: plan.original.author,
          message: plan.original.message,
          addedPaths: stats.added,
          modifiedPaths: stats.modified,
          deletedPaths: stats.deleted,
        });
        rebasedCommits.push(rebased);
        currentParentSha = rebased.sha;
      }
      finalCommit = rebasedCommits[rebasedCommits.length - 1]!;
    }

    // Advance target branch to merged/squashed/rebased head
    repo.branches.set(pr.targetBranch, finalCommit.sha);
    const mergedAt = finalCommit.timestamp;
    repo.updatedAt = mergedAt;

    const mergedPr: PullRequestRecord = Object.freeze({
      ...pr,
      status: 'MERGED',
      mergeBaseSha,
      sourceHeadSha,
      targetHeadSha,
      changedFiles: Object.freeze([...outcome.changedFiles]),
      conflicts: Object.freeze([]),
      mergeable: true,
      mergeStrategy: strategy,
      mergeCommitSha: finalCommit.sha,
      ...(rebasedCommits
        ? { rebasedCommitShas: Object.freeze(rebasedCommits.map((c) => c.sha)) }
        : {}),
      mergedBy,
      mergedAt,
      updatedAt: mergedAt,
    });
    repo.pullRequests.set(prNumber, mergedPr);

    return Object.freeze({
      pullRequest: mergedPr,
      mergeCommit: finalCommit,
      ...(rebasedCommits ? { rebasedCommits: Object.freeze(rebasedCommits) } : {}),
    });
  }

  /**
   * Hugging Face SDK-compatible LFS artifact registration (.safetensors, .gguf, .parquet).
   * Commits an LFS pointer file + updates model card YAML metadata and returns a 1-click
   * QuantCloud / vLLM deploy spec.
   */
  public registerLfsArtifact(
    owner: string,
    name: string,
    input: RegisterLfsArtifactInput,
  ): RegisterLfsArtifactResult {
    const repo = this.getInternalRepo(owner, name);
    if (repo.kind === 'CODE') {
      throw new QuantGitError(
        'INVALID_MODEL_REPO',
        `Repository '${repo.fullName}' has kind 'CODE'; Hugging Face LFS artifacts require kind MODEL, DATASET, or SPACE`,
        400,
      );
    }

    const safeFilename = assertSafeRepoPath(input?.filename);
    const detected = detectLfsExtension(safeFilename);
    if (!detected) {
      throw new QuantGitError(
        'INVALID_LFS_ARTIFACT',
        `Unsupported LFS artifact extension for '${safeFilename}'. Expected .safetensors, .gguf, .parquet, .onnx, .bin, .pt, .arrow, .json, etc.`,
        400,
      );
    }

    if (typeof input.oid !== 'string' || !SHA256_OID_RE.test(input.oid.trim())) {
      throw new QuantGitError(
        'INVALID_LFS_ARTIFACT',
        'oid must be a valid 64-character SHA-256 hex digest (optional "sha256:" prefix)',
        400,
      );
    }
    const oidMatch = SHA256_OID_RE.exec(input.oid.trim())!;
    const sha256 = oidMatch[1]!.toLowerCase();
    const canonicalOid = `sha256:${sha256}`;

    if (
      typeof input.sizeBytes !== 'number' ||
      !Number.isInteger(input.sizeBytes) ||
      input.sizeBytes <= 0
    ) {
      throw new QuantGitError(
        'INVALID_LFS_ARTIFACT',
        'sizeBytes must be a positive whole integer',
        400,
      );
    }

    const revision = assertValidBranchName(input.revision ?? repo.defaultBranch);
    if (!repo.branches.has(revision)) {
      throw new QuantGitError(
        'BRANCH_NOT_FOUND',
        `Revision branch '${revision}' not found in '${repo.fullName}'`,
        404,
      );
    }

    // Merge optional model card metadata (structured object and/or raw YAML frontmatter)
    let updatedCard = repo.modelCard;
    if (input.modelCardYaml) {
      updatedCard = mergeModelCards(updatedCard, parseModelCardYaml(input.modelCardYaml));
    }
    if (input.modelCard) {
      updatedCard = mergeModelCards(updatedCard, input.modelCard);
    }
    repo.modelCard = updatedCard;

    const lfsPointer = buildLfsPointer(sha256, input.sizeBytes);
    const pointerSize = Buffer.byteLength(lfsPointer, 'utf8');
    const s3Uri = `s3://${this.lfsBucket}/${repo.owner}/${repo.name}/${sha256}/${safeFilename}`;
    const nowIso = this.now().toISOString();

    const artifact: LfsArtifactRecord = Object.freeze({
      id: `lfs_${sha256.slice(0, 16)}`,
      filename: safeFilename,
      format: detected.format,
      sha256,
      oid: canonicalOid,
      sizeBytes: input.sizeBytes,
      pointerSize,
      s3Uri,
      revision,
      mediaType: input.mediaType?.trim() || detected.mediaType,
      registeredAt: nowIso,
    });

    repo.lfsArtifacts.set(safeFilename, artifact);

    // Commit LFS pointer + refreshed README.md YAML model card into repo branch
    const filesToCommit: Record<string, string> = {
      [safeFilename]: lfsPointer,
    };
    if (input.modelCard || input.modelCardYaml) {
      const yamlBlock = serializeModelCardYaml(updatedCard);
      filesToCommit['README.md'] = `${yamlBlock}\n\n# ${repo.fullName}\n\n${repo.description || `QuantGit ${repo.kind} repository.`}\n`;
    }

    const { commit } = this.commitFiles(repo.owner, repo.name, {
      branch: revision,
      files: filesToCommit,
      author: input.author ?? repo.owner,
      message: `Register LFS artifact ${safeFilename} (${canonicalOid.slice(0, 19)}…)`,
    });

    const deploySpec = this.generateCloudDeploySpec(repo);
    return Object.freeze({
      artifact,
      lfsPointer,
      commit,
      modelCard: Object.freeze({ ...repo.modelCard }),
      deploySpec,
    });
  }

  public generateCloudDeploySpec(repoOrOwner: InternalRepoState | string, maybeName?: string): CloudDeploySpec {
    const repo =
      typeof repoOrOwner === 'string'
        ? this.getInternalRepo(repoOrOwner, maybeName ?? '')
        : repoOrOwner;

    const artifacts = Array.from(repo.lfsArtifacts.values());
    const totalWeightBytes = artifacts
      .filter((a) => a.format === 'safetensors' || a.format === 'gguf' || a.format === 'onnx' || a.format === 'binary')
      .reduce((acc, a) => acc + a.sizeBytes, 0);

    const hasGguf = artifacts.some((a) => a.format === 'gguf');
    const hasParquet = artifacts.some((a) => a.format === 'parquet');
    const headSha = repo.branches.get(repo.defaultBranch) ?? '';

    const weightGib = totalWeightBytes / (1024 ** 3);
    const estimatedVramGib =
      repo.kind === 'MODEL'
        ? Math.max(8, Math.ceil(weightGib * 1.25))
        : 0;

    let servingEngine: CloudDeploySpec['servingEngine'];
    let containerImage: string;
    let command: string[];
    let gpuRequired = false;
    let gpuTier = 'CPU-ONLY';
    let gpuCount = 0;
    let tensorParallelSize = 1;

    if (repo.kind === 'DATASET' || (hasParquet && repo.kind !== 'MODEL')) {
      servingEngine = 'quant-dataset-viewer';
      containerImage = 'ghcr.io/quantrinitylab/quant-dataset-viewer:3.0';
      command = ['quant-dataset-viewer', '--repo', repo.fullName, '--port', '8000'];
    } else if (repo.kind === 'SPACE') {
      servingEngine = 'quant-space-runtime';
      containerImage = 'ghcr.io/quantrinitylab/quant-space-runner:3.0';
      command = ['quant-space-runner', '--repo', repo.fullName, '--port', '8000'];
    } else {
      gpuRequired = true;
      if (estimatedVramGib <= 24) {
        gpuTier = 'A10G-24GB';
        gpuCount = 1;
      } else if (estimatedVramGib <= 48) {
        gpuTier = 'L40S-48GB';
        gpuCount = 1;
      } else if (estimatedVramGib <= 80) {
        gpuTier = 'H100-80GB';
        gpuCount = 1;
      } else {
        gpuTier = 'H100-80GB';
        gpuCount = Math.max(2, Math.ceil(estimatedVramGib / 72));
        tensorParallelSize = gpuCount;
      }

      if (hasGguf) {
        servingEngine = 'vllm-gguf';
        containerImage = 'vllm/vllm-openai:v0.7.3';
        const ggufFile = artifacts.find((a) => a.format === 'gguf')!.filename;
        command = [
          'vllm',
          'serve',
          `/models/${repo.fullName}/${ggufFile}`,
          '--served-model-name',
          repo.fullName,
          '--quantization',
          'gguf',
          '--port',
          '8000',
          '--tensor-parallel-size',
          String(tensorParallelSize),
        ];
      } else {
        servingEngine = 'vllm';
        containerImage = 'vllm/vllm-openai:v0.7.3';
        command = [
          'vllm',
          'serve',
          `/models/${repo.fullName}`,
          '--served-model-name',
          repo.fullName,
          '--port',
          '8000',
          '--tensor-parallel-size',
          String(tensorParallelSize),
          ...(repo.modelCard.contextLength
            ? ['--max-model-len', String(repo.modelCard.contextLength)]
            : []),
        ];
      }
    }

    return Object.freeze({
      provider: 'quant-cloud',
      targetEndpoint: `${this.cloudBaseUrl}/v1/deployments`,
      repoFullName: repo.fullName,
      repoKind: repo.kind,
      revision: headSha,
      runtime: 'firecracker-microvm',
      servingEngine,
      containerImage,
      command: Object.freeze(command),
      port: 8000,
      healthCheckPath: '/health',
      gpu: Object.freeze({
        required: gpuRequired,
        tier: gpuTier,
        count: gpuCount,
        estimatedVramGib,
        tensorParallelSize,
      }),
      env: Object.freeze({
        HF_HUB_ENDPOINT: `${this.gitBaseUrl}/hf`,
        QUANT_GIT_REPO: repo.fullName,
        QUANT_GIT_REVISION: headSha,
        QUANT_LFS_BUCKET: this.lfsBucket,
      }),
      artifacts: Object.freeze(
        artifacts.map((a) =>
          Object.freeze({
            filename: a.filename,
            oid: a.oid,
            sizeBytes: a.sizeBytes,
            s3Uri: a.s3Uri,
          }),
        ),
      ),
      openAiCompatibleEndpoint: `https://${repo.owner}-${repo.name}.models.cloud.quantrinity.in/v1`,
      quantRouterRegistration: Object.freeze({
        modelAlias: repo.fullName,
        upstreamProvider: repo.kind === 'MODEL' ? 'vllm' : 'quant-cloud',
        billingMode: 'byo-first-quant-fallback',
      }),
    });
  }

  public getHfModelInfo(owner: string, name: string): HfModelInfo {
    const repo = this.getInternalRepo(owner, name);
    if (repo.kind === 'CODE') {
      throw new QuantGitError(
        'INVALID_MODEL_REPO',
        `Repository '${repo.fullName}' is a CODE repository; use /v1/repos/${repo.fullName} instead`,
        400,
      );
    }

    const artifacts = Array.from(repo.lfsArtifacts.values());
    const totalLfsBytes = artifacts.reduce((sum, item) => sum + item.sizeBytes, 0);
    const cardData: ModelCardMetadata = {
      ...repo.modelCard,
      license: repo.modelCard.license ?? repo.license,
    };

    return Object.freeze({
      id: repo.fullName,
      modelId: repo.fullName,
      repoKind: repo.kind,
      sha: repo.branches.get(repo.defaultBranch) ?? '',
      private: repo.visibility === 'private',
      license: cardData.license ?? repo.license,
      ...(cardData.pipelineTag ? { pipeline_tag: cardData.pipelineTag } : {}),
      ...(cardData.libraryName ? { library_name: cardData.libraryName } : {}),
      ...(cardData.baseModel ? { base_model: cardData.baseModel } : {}),
      tags: Object.freeze([...(cardData.tags ?? repo.topics)]),
      cardData: Object.freeze({ ...cardData }),
      modelCardYaml: serializeModelCardYaml(cardData),
      siblings: Object.freeze(
        artifacts.map((a) =>
          Object.freeze({
            rfilename: a.filename,
            size: a.sizeBytes,
            format: a.format,
            lfs: Object.freeze({
              sha256: a.sha256,
              oid: a.oid,
              size: a.sizeBytes,
              pointerSize: a.pointerSize,
              s3Uri: a.s3Uri,
            }),
          }),
        ),
      ),
      totalLfsBytes,
      hfCloneUrl: `${this.gitBaseUrl}/hf/${repo.fullName}`,
      deploySpec: this.generateCloudDeploySpec(repo),
    });
  }

  public listLfsArtifacts(owner: string, name: string): readonly LfsArtifactRecord[] {
    const repo = this.getInternalRepo(owner, name);
    return Object.freeze(Array.from(repo.lfsArtifacts.values()));
  }

  public getStats(): {
    readonly repos: number;
    readonly pullRequests: number;
    readonly lfsArtifacts: number;
    readonly blobs: number;
    readonly trees: number;
  } {
    let pullRequests = 0;
    let lfsArtifacts = 0;
    for (const repo of this.repos.values()) {
      pullRequests += repo.pullRequests.size;
      lfsArtifacts += repo.lfsArtifacts.size;
    }
    return Object.freeze({
      repos: this.repos.size,
      pullRequests,
      lfsArtifacts,
      blobs: this.blobs.size,
      trees: this.trees.size,
    });
  }
}
