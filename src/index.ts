// ============================================================================
// @quant-os/quant-dev — Public Package Exports
// ============================================================================

export {
  QuantGitError,
  QuantGitHubEngine,
  parseModelCardYaml,
  type CloudDeploySpec,
  type CommitAuthor,
  type CommitFilesInput,
  type CreatePullRequestInput,
  type CreateRepoInput,
  type FileChangeEntry,
  type FileConflict,
  type GitBlobObject,
  type GitCommitObject,
  type GitTreeEntry,
  type GitTreeObject,
  type HfModelInfo,
  type LfsArtifactFormat,
  type LfsArtifactRecord,
  type MergePullRequestInput,
  type MergePullRequestResult,
  type MergeStrategy,
  type ModelCardMetadata,
  type PullRequestRecord,
  type PullRequestStatus,
  type PullRequestVerificationReceipt,
  type QuantGitErrorCode,
  type QuantGitHubEngineOptions,
  type RegisterLfsArtifactInput,
  type RegisterLfsArtifactResult,
  type RepoKind,
  type RepoVisibility,
  type RepositoryRecord,
  type SearchReposQuery,
} from './git-hf-hub.js';

export {
  CodingAgentError,
  CodingAgentOrchestrator,
  type AgentBillingMode,
  type AgentEngine,
  type AgentRouterWiring,
  type AgentRunMode,
  type AgentRunRecord,
  type AgentRunStatus,
  type AgentSandboxWiring,
  type CodingAgentErrorCode,
  type CodingAgentOrchestratorOptions,
  type CompleteAgentRunInput,
  type CompleteAgentRunResult,
  type DispatchAgentRunInput,
  type SandboxRuntime,
  type StoredVerificationReceipt,
  type VerificationReceiptInput,
} from './coding-agent-bridge.js';

export {
  DEFAULT_PLATFORM_COMMISSION_RATE,
  QUANTSTORE_ALLOWED_LICENSES,
  QuantStoreError,
  QuantStoreService,
  calculateRevenueSplit,
  evaluateStoreLicense,
  type InstallListingInput,
  type LicenseCheckResult,
  type ListStoreListingsQuery,
  type PublishListingInput,
  type PublishListingResult,
  type QuantPayPurchasePayload,
  type QuantPayPurchasePort,
  type QuantPayPurchaseSettlement,
  type QuantShieldReport,
  type QuantStoreErrorCode,
  type QuantStoreServiceOptions,
  type RevenueSplit,
  type StoreInstallReceipt,
  type StoreListingKind,
  type StoreListingManifest,
  type StoreListingRecord,
} from './quant-store.js';

export {
  McpApprovalRegistry,
  QUANT_DEV_MCP_TOOLS,
  createQuantDevServer,
  getQuantDevMcpManifest,
  type IssueMcpGrantInput,
  type McpApprovalGrantRecord,
  type QuantDevMcpToolDescriptor,
  type QuantDevServerDeps,
  type QuantDevServerInstance,
} from './server.js';

export {
  HarnessError,
  SingleHarnessRegistry,
  revalidateHarnesses,
  type AgentHarness,
  type HarnessCapabilities,
  type HarnessErrorCode,
  type HarnessResult,
  type HarnessRunOptions,
  type RevalidationReport,
  type RevalidationTaskScore,
  type WorkTask,
} from './harness/agent-harness.js';

export {
  CANONICAL_QUANT_V1_ENDPOINT,
  OpenCodeHarnessAdapter,
  type OpenCodeAdapterOptions,
} from './harness/opencode-adapter.js';

export {
  compareExperiments,
  runHarnessExperiment,
  type ExperimentComparison,
  type ExperimentRunEvidence,
  type HarnessExperimentSpec,
} from './harness/better-harness.js';

export {
  AcpxBridge,
  AcpxBridgeError,
  signScopedRepoGrant,
  type AcpxErrorCode,
  type AcpxSessionConfig,
  type AcpxSessionRecord,
  type ScopedRepoGrant,
  type ScopedRepoGrantPayload,
} from './bridge/acpx-bridge.js';

export {
  ClawpatchError,
  ClawpatchReviewer,
  signFindingApproval,
  signTestReceipt,
  type AppliedFindingPatch,
  type ClawpatchErrorCode,
  type FindingFixProposal,
  type PatchHunk,
  type ReviewFinding,
  type TestReceipt,
} from './review/clawpatch.js';

export {
  redactSecretsInComment,
  runPullRequestReview,
  type DiffFileInput,
  type LlmReviewSuggestion,
  type PullRequestReviewResult,
  type ReviewComment,
  type ReviewPipelineOptions,
} from './review/open-code-review.js';

export {
  AutonomousWorkItemWorker,
  WorkItemError,
  canonicalizeBranchRef,
  signWorkItemReceipt,
  type IncomingGitEvent,
  type SignedWorkItemReceipt,
  type WorkItemAuditEntry,
  type WorkItemErrorCode,
  type WorkItemExecutionPlan,
  type WorkItemRecord,
  type WorkItemState,
} from './workitems/work-item-worker.js';

export * from './quantcode/types.js';
export {
  FailureDiagnoser,
  QuantCodeError,
  VerificationGate,
  computeFailureFingerprint,
  normalizeErrorText,
} from './quantcode/verification-gate.js';
export {
  ParallelWorktreeOrchestrator,
  normalizePosixOwnedPath,
  type ParallelWorktreeManifest,
  type SubagentOrchestratorOptions,
  type SubagentWorkerOutcome,
} from './quantcode/subagent-orchestrator.js';
export {
  QuantCodeEngine,
  type CommitPlanInput,
  type RecordMutationInput,
  type RunVerificationInput,
  type StartQuantCodeRunInput,
} from './quantcode/plan-execute-controller.js';
export {
  PermissionResolverError,
  QUANT_CODE_DEFAULT_ALLOW_REPOS,
  QUANT_CODE_DEFAULT_BOT_LOGIN,
  QUANT_CODE_DEFAULT_MODEL,
  QUANT_CODE_DEFAULT_ROUTER_ENDPOINT,
  QUANT_CODE_MAX_WEBHOOK_BODY_BYTES,
  QUANT_CODE_WEBHOOK_PATH,
  QUANT_CODE_WEBHOOK_SECRET_MIN_BYTES,
  QuantCodeDispatcher,
  buildQuantCodeBranchName,
  buildQuantCodePrompt,
  createGiteaSenderPermissionResolver,
  decideQuantCodeWebhook,
  fenceUntrustedText,
  parseQuantCodeAllowlist,
  resolveQuantCodeRouterEndpoint,
  resolveQuantCodeRouterModel,
  validateQuantCodeRouterEndpoint,
  verifyGiteaSignature,
  type GiteaSenderPermissionResolverOptions,
  type QuantCodeAuditEntry,
  type QuantCodeDispatcherOptions,
  type QuantCodeExecutor,
  type QuantCodeJobRecord,
  type QuantCodeJobStatus,
  type QuantCodeJobSummary,
  type QuantCodeSenderPermissionResolver,
  type QuantCodeWebhookDecision,
  type QuantCodeWebhookResult,
} from './quantcode/gitea-webhook-dispatcher.js';
export {
  extractGiteaAuthCredential,
  isQuantCodeRepoAllowed,
  normalizeQuantCodeRepoFullName,
  parseQuantCodeAllowedRepos,
  verifyGiteaCredential,
  verifyGiteaRepoAccess,
  type GiteaAuthCredential,
  type GiteaAuthOptions,
  type GiteaAuthUser,
  type GiteaRepoAccessOptions,
  type QuantCodeAllowedRepos,
} from './quantcode/gitea-auth.js';
export {
  JsonFileQuantCodeJobStore,
  QUANTCODE_JOB_STATE_FILENAME,
  QUANTCODE_JOB_STATE_VERSION,
  type QuantCodeJobStore,
  type QuantCodePersistedState,
} from './quantcode/job-store.js';
export {
  LocalOpenCodeExecutor,
  QUANTCODE_DEFAULT_GATE_TIMEOUT_MS,
  QUANTCODE_DEFAULT_LOG_TAIL_CHARS,
  QUANTCODE_DEFAULT_OPENCODE_MAX_OUTPUT_BYTES,
  QUANTCODE_DEFAULT_OPENCODE_TIMEOUT_MS,
  QUANTCODE_GATES_CONFIG_PATH,
  type LocalOpenCodeExecutorOptions,
  type QuantCodeLocalGateResult,
  type QuantCodeLocalRunResult,
  type QuantCodeLocalRunStatus,
} from './quantcode/local-opencode-executor.js';
