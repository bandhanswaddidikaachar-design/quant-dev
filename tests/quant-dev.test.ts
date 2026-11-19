import { afterEach, describe, expect, it } from 'vitest';
import {
  CodingAgentError,
  CodingAgentOrchestrator,
  QuantGitError,
  QuantGitHubEngine,
  QuantStoreError,
  QuantStoreService,
  calculateRevenueSplit,
  createQuantDevServer,
  type QuantDevServerInstance,
  type QuantPayPurchasePayload,
  type QuantPayPurchasePort,
  type QuantPayPurchaseSettlement,
} from '../src/index.js';

const VALID_SHA256_A = 'a'.repeat(64);
const VALID_SHA256_B = 'b'.repeat(64);
const VALID_SHA256_C = 'c'.repeat(64);

describe('QuantGitHubEngine (CSGHub + Gitea Unified Git & HF LFS Hub)', () => {
  it('supports CODE, MODEL, DATASET, SPACE repos, SHA-256 content-addressing, and rejects stale expectedHeadSha with 409', () => {
    const hub = new QuantGitHubEngine();

    const codeRepo = hub.createRepo({
      owner: 'quantrinity',
      name: 'core-engine',
      kind: 'CODE',
      visibility: 'public',
      initialFiles: {
        'src/app.ts': 'export const version = 1;\n',
      },
    });
    const modelRepo = hub.createRepo({
      owner: 'quantrinity',
      name: 'quant-coder-7b',
      kind: 'MODEL',
      visibility: 'public',
      license: 'Apache-2.0',
    });
    const datasetRepo = hub.createRepo({
      owner: 'quantrinity',
      name: 'code-bench',
      kind: 'DATASET',
    });
    const spaceRepo = hub.createRepo({
      owner: 'quantrinity',
      name: 'coder-playground',
      kind: 'SPACE',
    });

    expect(codeRepo.upstreamEngine).toBe('gitea-mit');
    expect(modelRepo.upstreamEngine).toBe('csghub-apache2');
    expect(modelRepo.cloneUrls.hfEndpoint).toContain('/hf/models/quantrinity/quant-coder-7b');
    expect(datasetRepo.kind).toBe('DATASET');
    expect(spaceRepo.kind).toBe('SPACE');
    expect(codeRepo.headSha).toMatch(/^[a-f0-9]{64}$/);

    // Commit #1 with fresh expectedHeadSha succeeds
    const firstCommit = hub.commitFiles('quantrinity', 'core-engine', {
      branch: 'main',
      expectedHeadSha: codeRepo.headSha,
      files: { 'src/app.ts': 'export const version = 2;\n' },
      message: 'Bump version to 2',
      author: 'alice',
    });
    expect(firstCommit.headSha).not.toBe(codeRepo.headSha);
    expect(firstCommit.commit.parents).toEqual([codeRepo.headSha]);

    // Stale concurrent writer reusing initial headSha MUST fail with 409 STALE_HEAD_CONFLICT
    let caught: unknown;
    try {
      hub.commitFiles('quantrinity', 'core-engine', {
        branch: 'main',
        expectedHeadSha: codeRepo.headSha, // stale!
        files: { 'src/app.ts': 'export const version = 999;\n' },
        message: 'Stale write attempt',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(QuantGitError);
    const gitErr = caught as QuantGitError;
    expect(gitErr.statusCode).toBe(409);
    expect(gitErr.code).toBe('STALE_HEAD_CONFLICT');

    // Main branch remains uncorrupted at firstCommit.headSha
    const files = hub.readTreeFiles('quantrinity', 'core-engine', 'main');
    expect(files['src/app.ts']).toBe('export const version = 2;\n');
  });

  it('detects 3-way file conflicts and executes MERGE, SQUASH, and REBASE strategies cleanly', () => {
    const hub = new QuantGitHubEngine();
    const repo = hub.createRepo({
      owner: 'acme',
      name: 'service',
      kind: 'CODE',
      initialFiles: {
        'src/shared.ts': 'export const mode = "base";\n',
        'src/a.ts': 'export const a = 1;\n',
        'src/b.ts': 'export const b = 1;\n',
      },
    });

    // Branch 1: clean feature touching src/a.ts (2 commits)
    hub.createBranch('acme', 'service', 'feat/a', 'main');
    const c1 = hub.commitFiles('acme', 'service', {
      branch: 'feat/a',
      files: { 'src/a.ts': 'export const a = 2;\n' },
      message: 'feat(a): step 1',
    });
    hub.commitFiles('acme', 'service', {
      branch: 'feat/a',
      expectedHeadSha: c1.headSha,
      files: { 'src/a-extra.ts': 'export const extra = true;\n' },
      message: 'feat(a): step 2',
    });

    // Branch 2: conflicting branch touching src/shared.ts
    hub.createBranch('acme', 'service', 'feat/conflict', 'main');
    hub.commitFiles('acme', 'service', {
      branch: 'feat/conflict',
      files: { 'src/shared.ts': 'export const mode = "from-feature";\n' },
      message: 'Change shared mode on feature',
    });

    // Advance main on src/shared.ts AND src/b.ts
    const mainMove = hub.commitFiles('acme', 'service', {
      branch: 'main',
      expectedHeadSha: repo.headSha,
      files: {
        'src/shared.ts': 'export const mode = "from-main";\n',
        'src/b.ts': 'export const b = 2;\n',
      },
      message: 'Main changes shared + b',
    });

    // 1. Conflicting PR is flagged non-mergeable and merge fails with 409 MERGE_CONFLICT
    const conflictPr = hub.createPullRequest('acme', 'service', {
      title: 'Conflicting shared change',
      sourceBranch: 'feat/conflict',
      targetBranch: 'main',
      author: 'bob',
    });
    expect(conflictPr.mergeable).toBe(false);
    expect(conflictPr.conflicts).toHaveLength(1);
    expect(conflictPr.conflicts[0]?.path).toBe('src/shared.ts');
    expect(conflictPr.conflicts[0]?.reason).toBe('MODIFY_MODIFY');

    expect(() =>
      hub.mergePullRequest('acme', 'service', conflictPr.number, { strategy: 'MERGE' }),
    ).toThrowError(QuantGitError);
    try {
      hub.mergePullRequest('acme', 'service', conflictPr.number, { strategy: 'MERGE' });
    } catch (err) {
      expect((err as QuantGitError).statusCode).toBe(409);
      expect((err as QuantGitError).code).toBe('MERGE_CONFLICT');
    }
    expect(hub.getRepoOrThrow('acme', 'service').headSha).toBe(mainMove.headSha);

    // 2. Clean PR merged via REBASE replays both commits linearly onto moved main
    const rebasePr = hub.createPullRequest('acme', 'service', {
      title: 'Add feature A cleanly',
      sourceBranch: 'feat/a',
      targetBranch: 'main',
      author: 'alice',
    });
    expect(rebasePr.mergeable).toBe(true);
    const rebased = hub.mergePullRequest('acme', 'service', rebasePr.number, {
      strategy: 'REBASE',
      mergedBy: 'alice',
    });
    expect(rebased.pullRequest.status).toBe('MERGED');
    expect(rebased.rebasedCommits).toHaveLength(2);
    expect(rebased.rebasedCommits?.[0]?.parents).toEqual([mainMove.headSha]);
    expect(rebased.rebasedCommits?.[1]?.parents).toEqual([rebased.rebasedCommits?.[0]?.sha]);

    // 3. Test SQUASH strategy on another branch
    hub.createBranch('acme', 'service', 'feat/squash', 'main');
    hub.commitFiles('acme', 'service', {
      branch: 'feat/squash',
      files: { 'src/squashed.ts': 'export const s = 1;\n' },
      message: 'wip 1',
    });
    hub.commitFiles('acme', 'service', {
      branch: 'feat/squash',
      files: { 'src/squashed.ts': 'export const s = 2;\n' },
      message: 'wip 2',
    });
    const squashPr = hub.createPullRequest('acme', 'service', {
      title: 'Squashed feature',
      sourceBranch: 'feat/squash',
      targetBranch: 'main',
    });
    const squashed = hub.mergePullRequest('acme', 'service', squashPr.number, {
      strategy: 'SQUASH',
    });
    expect(squashed.mergeCommit.parents).toHaveLength(1);
    expect(squashed.mergeCommit.message).toContain(`(#${squashPr.number})`);

    // 4. Test 2-parent MERGE commit strategy
    hub.createBranch('acme', 'service', 'feat/merge', 'main');
    const mergeBranchCommit = hub.commitFiles('acme', 'service', {
      branch: 'feat/merge',
      files: { 'src/merged.ts': 'export const m = true;\n' },
      message: 'Add merged module',
    });
    const mergePr = hub.createPullRequest('acme', 'service', {
      title: 'Merge commit feature',
      sourceBranch: 'feat/merge',
      targetBranch: 'main',
    });
    const merged = hub.mergePullRequest('acme', 'service', mergePr.number, {
      strategy: 'MERGE',
    });
    expect(merged.mergeCommit.parents).toHaveLength(2);
    expect(merged.mergeCommit.parents[1]).toBe(mergeBranchCommit.headSha);

    const finalFiles = hub.readTreeFiles('acme', 'service', 'main');
    expect(finalFiles['src/a.ts']).toBe('export const a = 2;\n');
    expect(finalFiles['src/a-extra.ts']).toBe('export const extra = true;\n');
    expect(finalFiles['src/b.ts']).toBe('export const b = 2;\n');
    expect(finalFiles['src/squashed.ts']).toBe('export const s = 2;\n');
    expect(finalFiles['src/merged.ts']).toBe('export const m = true;\n');
  });

  it('registers Hugging Face LFS artifacts (.safetensors, .gguf, .parquet) and builds 1-click QuantCloud vLLM deploy specs', () => {
    const hub = new QuantGitHubEngine();
    hub.createRepo({
      owner: 'quantai',
      name: 'qwen-quant-14b',
      kind: 'MODEL',
      visibility: 'public',
      license: 'Apache-2.0',
      description: 'Quantized 14B coding model',
    });

    const safetensors = hub.registerLfsArtifact('quantai', 'qwen-quant-14b', {
      filename: 'model-00001-of-00001.safetensors',
      oid: `sha256:${VALID_SHA256_A}`,
      sizeBytes: 14_500_000_000,
      modelCardYaml: [
        '---',
        'license: apache-2.0',
        'pipeline_tag: text-generation',
        'base_model: Qwen/Qwen2.5-Coder-14B',
        'context_length: 32768',
        'tags:',
        '  - coding',
        '  - vllm',
        '---',
      ].join('\n'),
    });

    expect(safetensors.artifact.format).toBe('safetensors');
    expect(safetensors.artifact.oid).toBe(`sha256:${VALID_SHA256_A}`);
    expect(safetensors.lfsPointer).toContain(`oid sha256:${VALID_SHA256_A}`);
    expect(safetensors.deploySpec.servingEngine).toBe('vllm');
    expect(safetensors.deploySpec.runtime).toBe('firecracker-microvm');
    expect(safetensors.deploySpec.gpu.required).toBe(true);
    expect(safetensors.deploySpec.command).toContain('--max-model-len');
    expect(safetensors.deploySpec.quantRouterRegistration.billingMode).toBe(
      'byo-first-quant-fallback',
    );

    const hfInfo = hub.getHfModelInfo('quantai', 'qwen-quant-14b');
    expect(hfInfo.modelId).toBe('quantai/qwen-quant-14b');
    expect(hfInfo.pipeline_tag).toBe('text-generation');
    expect(hfInfo.siblings).toHaveLength(1);
    expect(hfInfo.siblings[0]?.lfs.sha256).toBe(VALID_SHA256_A);
    expect(hfInfo.modelCardYaml).toContain('base_model: Qwen/Qwen2.5-Coder-14B');

    // Dataset repo with .parquet artifact
    hub.createRepo({ owner: 'quantai', name: 'eval-suite', kind: 'DATASET' });
    const parquet = hub.registerLfsArtifact('quantai', 'eval-suite', {
      filename: 'data/train-00000.parquet',
      oid: VALID_SHA256_B,
      sizeBytes: 250_000_000,
    });
    expect(parquet.artifact.format).toBe('parquet');
    expect(parquet.deploySpec.servingEngine).toBe('quant-dataset-viewer');
    expect(parquet.deploySpec.gpu.required).toBe(false);

    // GGUF model repo
    hub.createRepo({ owner: 'quantai', name: 'quant-coder-gguf', kind: 'MODEL' });
    const gguf = hub.registerLfsArtifact('quantai', 'quant-coder-gguf', {
      filename: 'quant-coder-q4_k_m.gguf',
      oid: VALID_SHA256_C,
      sizeBytes: 4_800_000_000,
    });
    expect(gguf.artifact.format).toBe('gguf');
    expect(gguf.deploySpec.servingEngine).toBe('vllm-gguf');
    expect(gguf.deploySpec.command).toContain('--quantization');
  });
});

describe('CodingAgentOrchestrator (OpenCode + OpenHands + Receipt-Before-PR Contract)', () => {
  it('enforces Firecracker MicroVM on public/untrusted repos and blocks unverified PRs while allowing verified PRs', () => {
    const hub = new QuantGitHubEngine();
    hub.createRepo({
      owner: 'quantlabs',
      name: 'billing-sdk',
      kind: 'CODE',
      visibility: 'public',
      initialFiles: { 'src/calc.ts': 'export const add = (a: number, b: number) => a - b;\n' },
    });

    const orchestrator = new CodingAgentOrchestrator(hub);

    // Security invariant: docker runtime rejected (403) on public repo
    expect(() =>
      orchestrator.dispatchRun({
        engine: 'opencode',
        mode: 'build',
        owner: 'quantlabs',
        repoName: 'billing-sdk',
        prompt: 'Fix add bug',
        runtime: 'docker',
      }),
    ).toThrowError(CodingAgentError);
    try {
      orchestrator.dispatchRun({
        engine: 'opencode',
        mode: 'build',
        owner: 'quantlabs',
        repoName: 'billing-sdk',
        prompt: 'Fix add bug',
        runtime: 'docker',
      });
    } catch (err) {
      expect((err as CodingAgentError).statusCode).toBe(403);
      expect((err as CodingAgentError).code).toBe('UNSAFE_SANDBOX_RUNTIME');
    }

    // Valid OpenHands ISSUE_TO_PR run wires QuantRouter BYO-first & Firecracker MicroVM
    const run = orchestrator.dispatchRun({
      engine: 'openhands',
      mode: 'ISSUE_TO_PR',
      owner: 'quantlabs',
      repoName: 'billing-sdk',
      issueNumber: 42,
      prompt: 'Fix subtraction typo in add() helper',
      requestedBy: 'founder',
    });
    expect(run.routerConfig.billingMode).toBe('byo-first-quant-fallback');
    expect(run.sandboxConfig.runtime).toBe('firecracker-microvm');
    expect(run.upstreamRepo).toBe('OpenHands/OpenHands');

    // RECEIPT-BEFORE-PR BLOCK: Failing tests / nonzero exitCode MUST block PR creation (422)
    let blockErr: unknown;
    try {
      orchestrator.completeRun(run.runId, {
        receipt: {
          testsPassed: false,
          typecheckPassed: true,
          exitCode: 1,
          command: 'pnpm test',
          logSummary: '1 test failed: add(2, 3) expected 5',
        },
        files: { 'src/calc.ts': 'export const add = (a: number, b: number) => a * b;\n' },
      });
    } catch (err) {
      blockErr = err;
    }

    expect(blockErr).toBeInstanceOf(CodingAgentError);
    expect((blockErr as CodingAgentError).statusCode).toBe(422);
    expect((blockErr as CodingAgentError).code).toBe('RECEIPT_VERIFICATION_FAILED');
    expect(orchestrator.getRun(run.runId)?.status).toBe('BLOCKED_UNVERIFIED_RECEIPT');
    expect(hub.listPullRequests('quantlabs', 'billing-sdk')).toHaveLength(0);

    // RECEIPT-BEFORE-PR PASS: Verified receipt (testsPassed: true, exitCode: 0) creates commit + PR
    const completed = orchestrator.completeRun(run.runId, {
      receipt: {
        testsPassed: true,
        typecheckPassed: true,
        exitCode: 0,
        command: 'pnpm exec tsc --noEmit && pnpm test',
        logSummary: 'All 12 tests green',
        durationMs: 1420,
      },
      files: { 'src/calc.ts': 'export const add = (a: number, b: number) => a + b;\n' },
    });

    expect(completed.receiptVerified).toBe(true);
    expect(completed.run.status).toBe('COMPLETED');
    expect(completed.pullRequest).toBeDefined();
    expect(completed.pullRequest?.number).toBe(1);
    expect(completed.pullRequest?.verificationReceipt?.testsPassed).toBe(true);
    expect(completed.pullRequest?.verificationReceipt?.exitCode).toBe(0);
    expect(completed.pullRequest?.verificationReceipt?.receiptHash).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('QuantStoreService (QuantShield Publish Gate + 85/15 Split + Idempotency)', () => {
  it('rejects AGPL/GPL/SSPL/BSL/UNLICENSED listings, publishes valid Mini-Program & MCP Skill, and enforces 85/15 idempotent installs', async () => {
    const hub = new QuantGitHubEngine();
    hub.createRepo({
      owner: 'studio',
      name: 'quanty-git-skill',
      kind: 'CODE',
      license: 'Apache-2.0',
    });

    const settledPayloads: QuantPayPurchasePayload[] = [];
    const bridge: QuantPayPurchasePort = {
      async settleMarketplacePurchase(payload): Promise<QuantPayPurchaseSettlement> {
        settledPayloads.push(payload);
        return {
          purchaseId: payload.purchaseId,
          transactionId: `tx_test_${settledPayloads.length}`,
          channel: 'quantstore',
          priceCredits: payload.priceCredits,
          creatorProceeds: payload.creatorProceeds,
          platformFee: payload.platformFee,
          commissionRate: payload.commissionRate,
          settledAt: new Date().toISOString(),
          targetEndpoint: payload.targetEndpoint,
        };
      },
    };

    const store = new QuantStoreService({ gitHub: hub, purchaseBridge: bridge });

    // Hard-reject banned licenses via QuantShield
    for (const badLicense of ['AGPL-3.0', 'GPL-3.0-only', 'SSPL-1.0', 'BSL-1.1', 'UNLICENSED']) {
      try {
        store.publishListing({
          name: `Bad ${badLicense} App`,
          kind: 'MINI_PROGRAM',
          creatorId: 'creator_1',
          license: badLicense,
          priceCredits: 500,
          entrypoint: 'dist/app.js',
          manifest: { version: '1.0.0', runtime: 'quickjs' },
          quantCloudUrl: 'https://bad.cloud.quantrinity.in',
        });
        expect.unreachable(`Expected ${badLicense} to be rejected`);
      } catch (err) {
        expect(err).toBeInstanceOf(QuantStoreError);
        expect((err as QuantStoreError).statusCode).toBe(403);
        expect((err as QuantStoreError).code).toBe('QUANTSHIELD_LICENSE_REJECTED');
      }
    }

    // Reject unverified external deployment URL
    expect(() =>
      store.publishListing({
        name: 'Untrusted Host Mini',
        kind: 'MINI_PROGRAM',
        creatorId: 'creator_1',
        license: 'MIT',
        entrypoint: 'dist/app.js',
        manifest: { version: '1.0.0', runtime: 'quickjs' },
        quantCloudUrl: 'https://evil.example.com/app',
      }),
    ).toThrowError(QuantStoreError);

    // Valid MINI_PROGRAM publish (quant-chat QuickJS)
    const mini = store.publishListing({
      name: 'QuantSplit Expense Mini',
      kind: 'MINI_PROGRAM',
      creatorId: 'creator_alice',
      license: 'MIT',
      priceCredits: 1000,
      entrypoint: 'dist/mini-app.js',
      manifest: {
        version: '1.2.0',
        runtime: 'quickjs',
        permissions: ['quantpay:checkout', 'chat:share-card'],
      },
      quantCloudUrl: 'https://split-mini.cloud.quantrinity.in',
      tags: ['finance', 'wechat-mini'],
    });
    expect(mini.shieldReport.passed).toBe(true);
    expect(mini.listing.targetSurface).toBe('quant-chat');

    // Valid MCP_SKILL publish backed by real QuantGit repo ref
    const skill = store.publishListing({
      name: 'PR Reviewer MCP Skill',
      kind: 'MCP_SKILL',
      creatorId: 'creator_bob',
      license: 'Apache-2.0',
      priceCredits: 0,
      entrypoint: 'dist/skill.js',
      manifest: {
        version: '0.5.0',
        mcpTools: ['review_pr', 'summarize_diff'],
      },
      quantGitRepoRef: 'studio/quanty-git-skill',
    });
    expect(skill.listing.targetSurface).toBe('quant-ai');
    expect(skill.shieldReport.verifiedCommitSha).toMatch(/^[a-f0-9]{64}$/);

    // Paid install calculates exact 85% creator (850) / 15% platform (150) split
    const install1 = await store.installListing(mini.listing.id, {
      installId: 'inst_001',
      buyerId: 'buyer_charlie',
    });
    expect(install1.replayed).toBe(false);
    expect(install1.split.creatorProceeds).toBe(850);
    expect(install1.split.platformFee).toBe(150);
    expect(install1.split.creatorProceeds + install1.split.platformFee).toBe(1000);
    expect(install1.ledgerSettlement?.purchaseId).toBe('qstore:inst_001');
    expect(settledPayloads).toHaveLength(1);
    expect(store.getListing(mini.listing.id)?.installCount).toBe(1);

    // Exact idempotent replay by installId -> no double charge, no double installCount
    const replay = await store.installListing(mini.listing.id, {
      installId: 'inst_001',
      buyerId: 'buyer_charlie',
    });
    expect(replay.replayed).toBe(true);
    expect(replay.ledgerSettlement?.transactionId).toBe(install1.ledgerSettlement?.transactionId);
    expect(settledPayloads).toHaveLength(1);
    expect(store.getListing(mini.listing.id)?.installCount).toBe(1);

    // Exact integer conservation on odd price (e.g., 99 credits -> floor(14.85)=14 platform, 85 creator)
    const oddSplit = calculateRevenueSplit(99, 0.15);
    expect(oddSplit.platformFee).toBe(14);
    expect(oddSplit.creatorProceeds).toBe(85);
    expect(oddSplit.platformFee + oddSplit.creatorProceeds).toBe(99);
  });
});

describe('QuantDev Live HTTP + Fail-Closed MCP Server', () => {
  let instance: QuantDevServerInstance | null = null;

  afterEach(async () => {
    if (instance) {
      await instance.close();
      instance = null;
    }
  });

  it('serves all Git, HF LFS, Coding Agent, QuantStore, and MCP endpoints end-to-end with fail-closed 403 APPROVAL_REQUIRED on git_merge_pr', async () => {
    instance = createQuantDevServer();
    const { url } = await instance.listen(0, '127.0.0.1');

    // 1. Health check
    const healthRes = await fetch(`${url}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { status: string; service: string };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.service).toBe('quant-dev');

    // 2. Create CODE repo + commit + stale 409 check
    const repoRes = await fetch(`${url}/v1/repos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        owner: 'quantorg',
        name: 'web-app',
        kind: 'CODE',
        visibility: 'public',
        initialFiles: { 'src/index.ts': 'export const ok = true;\n' },
      }),
    });
    expect(repoRes.status).toBe(201);
    const { repo } = (await repoRes.json()) as { repo: { headSha: string; fullName: string } };
    expect(repo.fullName).toBe('quantorg/web-app');

    const commitRes = await fetch(`${url}/v1/repos/quantorg/web-app/commits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        branch: 'main',
        expectedHeadSha: repo.headSha,
        files: { 'src/index.ts': 'export const ok = "v2";\n' },
        message: 'Upgrade to v2',
      }),
    });
    expect(commitRes.status).toBe(201);

    const staleRes = await fetch(`${url}/v1/repos/quantorg/web-app/commits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        branch: 'main',
        expectedHeadSha: repo.headSha, // stale
        files: { 'src/index.ts': 'export const ok = "stale";\n' },
        message: 'Stale write',
      }),
    });
    expect(staleRes.status).toBe(409);
    const staleErr = (await staleRes.json()) as { error: { code: string } };
    expect(staleErr.error.code).toBe('STALE_HEAD_CONFLICT');

    const repoGetRes = await fetch(`${url}/v1/repos/quantorg/web-app`);
    expect(repoGetRes.status).toBe(200);
    const repoGetJson = (await repoGetRes.json()) as { files: Record<string, string> };
    expect(repoGetJson.files['src/index.ts']).toBe('export const ok = "v2";\n');

    // 3. Create MODEL repo + register HF LFS artifact + fetch HF model info
    const modelCreate = await fetch(`${url}/v1/repos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        owner: 'quantorg',
        name: 'deepseek-r1-quant',
        kind: 'MODEL',
        visibility: 'public',
        license: 'MIT',
      }),
    });
    expect(modelCreate.status).toBe(201);

    const lfsRes = await fetch(`${url}/v1/hf/models/quantorg/deepseek-r1-quant/lfs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filename: 'weights.safetensors',
        oid: `sha256:${VALID_SHA256_A}`,
        sizeBytes: 8_000_000_000,
        modelCard: { pipelineTag: 'text-generation', quantization: 'fp8' },
      }),
    });
    expect(lfsRes.status).toBe(201);

    const hfGetRes = await fetch(`${url}/v1/hf/models/quantorg/deepseek-r1-quant`);
    expect(hfGetRes.status).toBe(200);
    const hfJson = (await hfGetRes.json()) as {
      modelId: string;
      siblings: Array<{ rfilename: string }>;
      deploySpec: { servingEngine: string; runtime: string };
    };
    expect(hfJson.modelId).toBe('quantorg/deepseek-r1-quant');
    expect(hfJson.siblings[0]?.rfilename).toBe('weights.safetensors');
    expect(hfJson.deploySpec.servingEngine).toBe('vllm');

    // 4. OpenHands Coding Agent Run -> Blocked 422 without passing receipt -> Verified 200 creates PR #1
    const runRes = await fetch(`${url}/v1/agents/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        engine: 'openhands',
        mode: 'ISSUE_TO_PR',
        owner: 'quantorg',
        repoName: 'web-app',
        issueNumber: 7,
        prompt: 'Add health utility',
      }),
    });
    expect(runRes.status).toBe(201);
    const { run } = (await runRes.json()) as {
      run: { runId: string; routerConfig: { billingMode: string }; sandboxConfig: { runtime: string } };
    };
    expect(run.routerConfig.billingMode).toBe('byo-first-quant-fallback');
    expect(run.sandboxConfig.runtime).toBe('firecracker-microvm');

    const failCompleteRes = await fetch(`${url}/v1/agents/runs/${run.runId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        receipt: { testsPassed: false, exitCode: 1 },
        files: { 'src/health.ts': 'export const healthy = false;\n' },
      }),
    });
    expect(failCompleteRes.status).toBe(422);
    const failCompleteJson = (await failCompleteRes.json()) as { error: { code: string } };
    expect(failCompleteJson.error.code).toBe('RECEIPT_VERIFICATION_FAILED');

    const passCompleteRes = await fetch(`${url}/v1/agents/runs/${run.runId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        receipt: { testsPassed: true, typecheckPassed: true, exitCode: 0 },
        files: { 'src/health.ts': 'export const healthy = true;\n' },
      }),
    });
    expect(passCompleteRes.status).toBe(200);
    const passCompleteJson = (await passCompleteRes.json()) as {
      pullRequest: { number: number; status: string };
    };
    expect(passCompleteJson.pullRequest.number).toBe(1);
    expect(passCompleteJson.pullRequest.status).toBe('OPEN');

    // 5. QuantStore: AGPL rejected 403, valid Mini-Program published 201, listed 200, installed 201 (85/15) + idempotent replay 200
    const agplRes = await fetch(`${url}/v1/store/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Forbidden AGPL Mini',
        kind: 'MINI_PROGRAM',
        creatorId: 'dev_x',
        license: 'AGPL-3.0',
        priceCredits: 200,
        entrypoint: 'dist/app.js',
        manifest: { version: '1.0.0', runtime: 'quickjs' },
        quantCloudUrl: 'https://agpl.cloud.quantrinity.in',
      }),
    });
    expect(agplRes.status).toBe(403);
    expect(((await agplRes.json()) as { error: { code: string } }).error.code).toBe(
      'QUANTSHIELD_LICENSE_REJECTED',
    );

    const publishRes = await fetch(`${url}/v1/store/listings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'QuickPay Mini-App',
        kind: 'MINI_PROGRAM',
        creatorId: 'dev_creator',
        license: 'MIT',
        priceCredits: 400,
        entrypoint: 'dist/mini.js',
        manifest: { version: '1.0.0', runtime: 'quickjs' },
        quantCloudUrl: 'https://quickpay.cloud.quantrinity.in',
      }),
    });
    expect(publishRes.status).toBe(201);
    const { listing } = (await publishRes.json()) as { listing: { id: string } };

    const listRes = await fetch(`${url}/v1/store/listings?kind=MINI_PROGRAM`);
    expect(listRes.status).toBe(200);
    const { listings } = (await listRes.json()) as { listings: Array<{ id: string }> };
    expect(listings.some((l) => l.id === listing.id)).toBe(true);

    const installRes = await fetch(`${url}/v1/store/listings/${listing.id}/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ installId: 'http_inst_1', buyerId: 'buyer_u1' }),
    });
    expect(installRes.status).toBe(201);
    const { install } = (await installRes.json()) as {
      install: {
        replayed: boolean;
        split: { creatorProceeds: number; platformFee: number };
      };
    };
    expect(install.replayed).toBe(false);
    expect(install.split.creatorProceeds).toBe(340); // 85%
    expect(install.split.platformFee).toBe(60); // 15%

    const replayInstallRes = await fetch(`${url}/v1/store/listings/${listing.id}/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ installId: 'http_inst_1', buyerId: 'buyer_u1' }),
    });
    expect(replayInstallRes.status).toBe(200);
    const replayInstallJson = (await replayInstallRes.json()) as {
      install: { replayed: boolean };
    };
    expect(replayInstallJson.install.replayed).toBe(true);

    // 6. MCP Manifest & Invocation (read + write + destructive fail-closed 403 APPROVAL_REQUIRED)
    const mcpRes = await fetch(`${url}/mcp`);
    expect(mcpRes.status).toBe(200);
    const mcpManifest = (await mcpRes.json()) as {
      tools: Array<{ name: string; category: string; approvalRequired: boolean }>;
    };
    expect(mcpManifest.tools.map((t) => t.name)).toEqual([
      'git_search_repos',
      'git_dispatch_agent',
      'git_merge_pr',
    ]);
    expect(mcpManifest.tools[2]?.category).toBe('destructive');
    expect(mcpManifest.tools[2]?.approvalRequired).toBe(true);

    // Invoke read tool: git_search_repos
    const searchInvoke = await fetch(`${url}/mcp/invoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tool: 'git_search_repos',
        arguments: { query: 'deepseek', kind: 'MODEL' },
      }),
    });
    expect(searchInvoke.status).toBe(200);
    const searchData = (await searchInvoke.json()) as {
      ok: boolean;
      result: { total: number; repos: Array<{ fullName: string }> };
    };
    expect(searchData.ok).toBe(true);
    expect(searchData.result.total).toBe(1);
    expect(searchData.result.repos[0]?.fullName).toBe('quantorg/deepseek-r1-quant');

    // Invoke write tool: git_dispatch_agent
    const dispatchInvoke = await fetch(`${url}/mcp/invoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tool: 'git_dispatch_agent',
        arguments: {
          engine: 'opencode',
          mode: 'plan',
          owner: 'quantorg',
          repoName: 'web-app',
          prompt: 'Plan dark-mode obsidian theme migration',
        },
      }),
    });
    expect(dispatchInvoke.status).toBe(200);
    const dispatchData = (await dispatchInvoke.json()) as {
      ok: boolean;
      result: { run: { engine: string; mode: string } };
    };
    expect(dispatchData.ok).toBe(true);
    expect(dispatchData.result.run.engine).toBe('opencode');
    expect(dispatchData.result.run.mode).toBe('plan');

    // Invoke destructive tool: git_merge_pr WITHOUT approvalGrantId -> MUST FAIL CLOSED 403 APPROVAL_REQUIRED
    const blockedMerge = await fetch(`${url}/mcp/invoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tool: 'git_merge_pr',
        arguments: { owner: 'quantorg', repoName: 'web-app', prNumber: 1, strategy: 'SQUASH' },
      }),
    });
    expect(blockedMerge.status).toBe(403);
    const blockedJson = (await blockedMerge.json()) as {
      error: { code: string };
      approvalCard: { toolName: string; riskLevel: string };
    };
    expect(blockedJson.error.code).toBe('APPROVAL_REQUIRED');
    expect(blockedJson.approvalCard.toolName).toBe('git_merge_pr');
    expect(blockedJson.approvalCard.riskLevel).toBe('destructive');

    // Forged approvalGrantId -> STILL FAILS CLOSED 403 APPROVAL_REQUIRED
    const forgedMerge = await fetch(`${url}/mcp/invoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tool: 'git_merge_pr',
        approvalGrantId: 'apr_forged_not_issued',
        arguments: { owner: 'quantorg', repoName: 'web-app', prNumber: 1, strategy: 'SQUASH' },
      }),
    });
    expect(forgedMerge.status).toBe(403);
    expect(((await forgedMerge.json()) as { error: { code: string } }).error.code).toBe(
      'APPROVAL_REQUIRED',
    );

    // Issue real human approval grant -> git_merge_pr succeeds 200 and merges PR #1
    const grantRes = await fetch(`${url}/mcp/approvals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        toolName: 'git_merge_pr',
        approvedBy: 'founder@quantmail.in',
        repoFullName: 'quantorg/web-app',
        prNumber: 1,
      }),
    });
    expect(grantRes.status).toBe(201);
    const { grant } = (await grantRes.json()) as { grant: { approvalGrantId: string } };

    const approvedMerge = await fetch(`${url}/mcp/invoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tool: 'git_merge_pr',
        approvalGrantId: grant.approvalGrantId,
        arguments: { owner: 'quantorg', repoName: 'web-app', prNumber: 1, strategy: 'SQUASH' },
      }),
    });
    expect(approvedMerge.status).toBe(200);
    const approvedData = (await approvedMerge.json()) as {
      ok: boolean;
      result: { pullRequest: { status: string; mergeStrategy: string } };
    };
    expect(approvedData.ok).toBe(true);
    expect(approvedData.result.pullRequest.status).toBe('MERGED');
    expect(approvedData.result.pullRequest.mergeStrategy).toBe('SQUASH');

    // Replaying consumed grant MUST fail closed 403 APPROVAL_REQUIRED
    const replayGrantRes = await fetch(`${url}/mcp/invoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tool: 'git_merge_pr',
        approvalGrantId: grant.approvalGrantId,
        arguments: { owner: 'quantorg', repoName: 'web-app', prNumber: 1 },
      }),
    });
    expect(replayGrantRes.status).toBe(403);
    expect(((await replayGrantRes.json()) as { error: { code: string } }).error.code).toBe(
      'APPROVAL_REQUIRED',
    );

    // Also prove HTTP direct PR creation + merge route works cleanly
    const branchRes = await fetch(`${url}/v1/repos/quantorg/web-app/branches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ branch: 'chore/readme' }),
    });
    expect(branchRes.status).toBe(201);

    const branchCommitRes = await fetch(`${url}/v1/repos/quantorg/web-app/commits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        branch: 'chore/readme',
        files: { 'DOCS.md': '# QuantDev Docs\n' },
        message: 'Add DOCS.md',
      }),
    });
    expect(branchCommitRes.status).toBe(201);

    const prCreateRes = await fetch(`${url}/v1/repos/quantorg/web-app/pulls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Add docs',
        sourceBranch: 'chore/readme',
        targetBranch: 'main',
      }),
    });
    expect(prCreateRes.status).toBe(201);
    const { pullRequest } = (await prCreateRes.json()) as { pullRequest: { number: number } };

    const prMergeRes = await fetch(
      `${url}/v1/repos/quantorg/web-app/pulls/${pullRequest.number}/merge`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ strategy: 'MERGE', mergedBy: 'founder' }),
      },
    );
    expect(prMergeRes.status).toBe(200);
    const mergedJson = (await prMergeRes.json()) as {
      pullRequest: { status: string; mergeStrategy: string };
    };
    expect(mergedJson.pullRequest.status).toBe('MERGED');
    expect(mergedJson.pullRequest.mergeStrategy).toBe('MERGE');
  });
});
