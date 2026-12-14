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
