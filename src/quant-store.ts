// ============================================================================
// QuantStore — Unified App Store, WeChat Mini-Program Store, MCP Skill Store,
//              & AI Model Marketplace with QuantShield Publish Gate
// ============================================================================
//
// Invariants:
//   1. QUANTSHIELD LICENSE GATE: Enforces QuantOS Permissive SPDX Allowlist.
//      Hard-rejects AGPL, GPL, SSPL, RSAL, BSL, BUSL, UNLICENSED, PROPRIETARY,
//      or missing/unknown licenses (403 QUANTSHIELD_LICENSE_REJECTED).
//   2. QUANTSHIELD MANIFEST & ORIGIN GATE: Validates entrypoint, semver manifest,
//      kind-specific capabilities (QuickJS for MINI_PROGRAM, MCP tools for
//      MCP_SKILL), and verified `quant-cloud` deployment URL or `quant-git` repo ref.
//   3. REVENUE SPLIT & QUANTPAY BRIDGE: Exact whole-credit 85% creator / 15%
//      platform split (`creatorProceeds + platformFee === priceCredits`) wired to
//      QuantPay `MarketplaceLedger`, strictly idempotent by `installId`.

import { randomUUID } from 'node:crypto';
import type { QuantGitHubEngine } from './git-hf-hub.js';

export type StoreListingKind = 'MINI_PROGRAM' | 'MCP_SKILL' | 'AI_MODEL' | 'APP_TEMPLATE';

export type QuantStoreErrorCode =
  | 'INVALID_LISTING'
  | 'QUANTSHIELD_LICENSE_REJECTED'
  | 'QUANTSHIELD_MANIFEST_REJECTED'
  | 'LISTING_NOT_FOUND'
  | 'INVALID_INSTALL_REQUEST'
  | 'SELF_PURCHASE_FORBIDDEN'
  | 'IDEMPOTENCY_CONFLICT'
  | 'INVALID_COMMISSION_RATE';

export class QuantStoreError extends Error {
  public readonly code: QuantStoreErrorCode;
  public readonly statusCode: number;
  public readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: QuantStoreErrorCode,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'QuantStoreError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details ? Object.freeze({ ...details }) : undefined;
  }
}

export const QUANTSTORE_ALLOWED_LICENSES: ReadonlySet<string> = new Set([
  'MIT',
  'APACHE-2.0',
  'BSD-2-CLAUSE',
  'BSD-3-CLAUSE',
  'ISC',
  'OFL-1.1',
  'MPL-2.0',
  'LGPL-2.1',
  'LGPL-2.1-ONLY',
  'LGPL-2.1-OR-LATER',
  'LGPL-3.0',
  'LGPL-3.0-ONLY',
  'LGPL-3.0-OR-LATER',
]);

const BANNED_LICENSE_PATTERNS: readonly RegExp[] = [
  /^AGPL(?:-|$)/i,
  /^GPL(?:-|$)/i,
  /^SSPL(?:-|$)/i,
  /^RSAL(?:-|$)/i,
  /^BSL(?:-|$)/i,
  /^BUSL(?:-|$)/i,
  /^UNLICENSED$/i,
  /^ELASTIC-2\.0$/i,
  /^CPAL(?:-|$)/i,
  /^EUPL(?:-|$)/i,
  /^PROPRIETARY$/i,
  /^SEE\s+LICENSE/i,
];

const VALID_LISTING_KINDS: ReadonlySet<string> = new Set<StoreListingKind>([
  'MINI_PROGRAM',
  'MCP_SKILL',
  'AI_MODEL',
  'APP_TEMPLATE',
]);

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const GIT_REF_RE = /^(?:(?:https:\/\/git\.quantrinity\.in\/|quant-git:\/\/))?([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})(?:@([a-zA-Z0-9._/-]+))?$/;

export const DEFAULT_PLATFORM_COMMISSION_RATE = 0.15; // 85% creator / 15% platform

export interface LicenseCheckResult {
  readonly allowed: boolean;
  readonly banned: boolean;
  readonly normalizedLicense: string;
  readonly reason: string;
}

export interface StoreListingManifest {
  readonly version: string;
  readonly runtime?: string;
  readonly permissions?: readonly string[];
  readonly mcpTools?: readonly string[];
  readonly mcpEndpoint?: string;
  readonly modelFormat?: 'safetensors' | 'gguf' | 'onnx' | 'parquet';
  readonly framework?: string;
  readonly minQuantOsVersion?: string;
}

export interface QuantShieldReport {
  readonly passed: boolean;
  readonly licenseCheck: LicenseCheckResult;
  readonly entrypointVerified: boolean;
  readonly manifestVerified: boolean;
  readonly originType: 'quant-cloud' | 'quant-git' | 'both';
  readonly verifiedCloudUrl?: string;
  readonly verifiedGitRepo?: string;
  readonly verifiedCommitSha?: string;
  readonly checkedAt: string;
}

export interface StoreListingRecord {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly kind: StoreListingKind;
  readonly targetSurface: 'quant-chat' | 'quant-ai' | 'quant-dev' | 'quant-cloud';
  readonly creatorId: string;
  readonly description: string;
  readonly license: string;
  readonly priceCredits: number;
  readonly commissionRate: number;
  readonly entrypoint: string;
  readonly manifest: StoreListingManifest;
  readonly quantCloudUrl?: string;
  readonly quantGitRepoRef?: string;
  readonly tags: readonly string[];
  readonly shieldReport: QuantShieldReport;
  readonly installCount: number;
  readonly publishedAt: string;
  readonly updatedAt: string;
}

export interface PublishListingInput {
  readonly name: string;
  readonly slug?: string;
  readonly kind: StoreListingKind;
  readonly creatorId: string;
  readonly description?: string;
  readonly license: string;
  readonly priceCredits?: number;
  readonly commissionRate?: number;
  readonly entrypoint: string;
  readonly manifest: StoreListingManifest;
  readonly quantCloudUrl?: string;
  readonly quantGitRepoRef?: string;
  readonly tags?: readonly string[];
}

export interface PublishListingResult {
  readonly listing: StoreListingRecord;
  readonly shieldReport: QuantShieldReport;
}

export interface RevenueSplit {
  readonly priceCredits: number;
  readonly commissionRate: number;
  readonly creatorShareRate: number;
  readonly creatorProceeds: number;
  readonly platformFee: number;
}

export interface QuantPayPurchasePayload {
  readonly purchaseId: string;
  readonly buyerId: string;
  readonly sellerId: string;
  readonly listingId: string;
  readonly channel: 'quantstore';
  readonly priceCredits: number;
  readonly commissionRate: number;
  readonly creatorProceeds: number;
  readonly platformFee: number;
  readonly targetEndpoint: string;
}

export interface QuantPayPurchaseSettlement {
  readonly purchaseId: string;
  readonly transactionId: string;
  readonly channel: 'quantstore';
  readonly priceCredits: number;
  readonly creatorProceeds: number;
  readonly platformFee: number;
  readonly commissionRate: number;
  readonly settledAt: string;
  readonly targetEndpoint: string;
}

export interface QuantPayPurchasePort {
  settleMarketplacePurchase(payload: QuantPayPurchasePayload): Promise<QuantPayPurchaseSettlement>;
}

export interface InstallListingInput {
  readonly installId: string;
  readonly buyerId: string;
  readonly targetWorkspaceId?: string;
}

export interface StoreInstallReceipt {
  readonly installId: string;
  readonly listingId: string;
  readonly listingName: string;
  readonly listingKind: StoreListingKind;
  readonly buyerId: string;
  readonly creatorId: string;
  readonly targetWorkspaceId?: string;
  readonly split: RevenueSplit;
  readonly ledgerSettlement: QuantPayPurchaseSettlement | null;
  readonly replayed: boolean;
  readonly installedAt: string;
}

export interface ListStoreListingsQuery {
  readonly kind?: StoreListingKind;
  readonly query?: string;
  readonly creatorId?: string;
  readonly maxPriceCredits?: number;
}

export interface QuantStoreServiceOptions {
  readonly gitHub?: QuantGitHubEngine;
  readonly quantPayEndpoint?: string;
  readonly defaultCommissionRate?: number;
  readonly purchaseBridge?: QuantPayPurchasePort;
  readonly now?: () => Date;
}

function tokenizeSpdx(expr: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push(ch);
      i += 1;
      continue;
    }
    const start = i;
    while (i < expr.length && !/[\s()]/.test(expr[i]!)) {
      i += 1;
    }
    tokens.push(expr.slice(start, i));
  }
  return tokens;
}

function evaluateSingleLicenseAtom(rawAtom: string): LicenseCheckResult {
  const atom = rawAtom.trim();
  if (!atom) {
    return {
      allowed: false,
      banned: true,
      normalizedLicense: '',
      reason: 'Empty license identifier (fail-closed)',
    };
  }
  for (const pat of BANNED_LICENSE_PATTERNS) {
    if (pat.test(atom)) {
      return {
        allowed: false,
        banned: true,
        normalizedLicense: atom.toUpperCase(),
        reason: `License "${atom}" is hard-banned by QuantShield License Firewall`,
      };
    }
  }
  const upper = atom.toUpperCase();
  if (QUANTSTORE_ALLOWED_LICENSES.has(upper)) {
    return {
      allowed: true,
      banned: false,
      normalizedLicense: upper,
      reason: `Allowed permissive SPDX license (${upper})`,
    };
  }
  return {
    allowed: false,
    banned: false,
    normalizedLicense: upper,
    reason: `License "${atom}" is not on the QuantShield permissive allowlist`,
  };
}

/**
 * Evaluate a single or compound SPDX license expression (supports OR, AND, WITH, parentheses).
 * Fails closed on missing, malformed, banned, or unknown licenses.
 */
export function evaluateStoreLicense(rawLicense: unknown): LicenseCheckResult {
  if (typeof rawLicense !== 'string' || rawLicense.trim().length === 0) {
    return {
      allowed: false,
      banned: true,
      normalizedLicense: '',
      reason: 'Missing SPDX license identifier (fail-closed)',
    };
  }
  const expr = rawLicense.trim();
  for (const pat of BANNED_LICENSE_PATTERNS) {
    if (pat.test(expr)) {
      return {
        allowed: false,
        banned: true,
        normalizedLicense: expr.toUpperCase(),
        reason: `License "${expr}" is hard-banned by QuantShield License Firewall`,
      };
    }
  }

  const tokens = tokenizeSpdx(expr);
  let pos = 0;

  const parseOr = (): LicenseCheckResult => {
    let left = parseAnd();
    while (pos < tokens.length && tokens[pos]!.toUpperCase() === 'OR') {
      pos += 1;
      const right = parseAnd();
      left = {
        allowed: left.allowed || right.allowed,
        banned: left.banned && right.banned,
        normalizedLicense: expr,
        reason: left.allowed
          ? left.reason
          : right.allowed
            ? right.reason
            : `${left.reason}; ${right.reason}`,
      };
    }
    return left;
  };

  const parseAnd = (): LicenseCheckResult => {
    let left = parsePrimary();
    while (pos < tokens.length && tokens[pos]!.toUpperCase() === 'AND') {
      pos += 1;
      const right = parsePrimary();
      left = {
        allowed: left.allowed && right.allowed,
        banned: left.banned || right.banned,
        normalizedLicense: expr,
        reason: !left.allowed ? left.reason : !right.allowed ? right.reason : left.reason,
      };
    }
    return left;
  };

  const parsePrimary = (): LicenseCheckResult => {
    if (pos >= tokens.length) {
      return {
        allowed: false,
        banned: false,
        normalizedLicense: expr,
        reason: `Malformed SPDX expression "${expr}"`,
      };
    }
    if (tokens[pos] === '(') {
      pos += 1;
      const inner = parseOr();
      if (tokens[pos] !== ')') {
        return {
          allowed: false,
          banned: false,
          normalizedLicense: expr,
          reason: `Unclosed parenthesis in SPDX expression "${expr}"`,
        };
      }
      pos += 1;
      return inner;
    }
    const base = tokens[pos]!;
    pos += 1;
    if (pos < tokens.length && tokens[pos]!.toUpperCase() === 'WITH') {
      pos += 1;
      if (pos >= tokens.length) {
        return {
          allowed: false,
          banned: false,
          normalizedLicense: expr,
          reason: `Incomplete WITH clause in SPDX expression "${expr}"`,
        };
      }
      pos += 1;
    }
    return evaluateSingleLicenseAtom(base);
  };

  const result = parseOr();
  if (pos < tokens.length) {
    return {
      allowed: false,
      banned: false,
      normalizedLicense: expr,
      reason: `Unexpected trailing token "${tokens[pos]}" in SPDX expression "${expr}"`,
    };
  }
  return result;
}

/**
 * Exact whole-credit revenue split matching QuantPay `MarketplaceLedger`.
 * Guarantee: `creatorProceeds + platformFee === priceCredits`.
 */
export function calculateRevenueSplit(
  priceCredits: number,
  commissionRate: number = DEFAULT_PLATFORM_COMMISSION_RATE,
): RevenueSplit {
  if (!Number.isInteger(priceCredits) || priceCredits < 0) {
    throw new QuantStoreError(
      'INVALID_LISTING',
      'priceCredits must be a non-negative whole integer',
      400,
    );
  }
  if (!Number.isFinite(commissionRate) || commissionRate < 0 || commissionRate >= 1) {
    throw new QuantStoreError(
      'INVALID_COMMISSION_RATE',
      'commissionRate must be a finite number in [0, 1)',
      400,
    );
  }
  const platformFee = Math.floor(priceCredits * commissionRate);
  const creatorProceeds = priceCredits - platformFee;
  return Object.freeze({
    priceCredits,
    commissionRate,
    creatorShareRate: Number((1 - commissionRate).toFixed(6)),
    creatorProceeds,
    platformFee,
  });
}

function isValidQuantCloudUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === 'https:') {
    return (
      host === 'cloud.quantrinity.in' ||
      host.endsWith('.cloud.quantrinity.in') ||
      host.endsWith('.quantrinity.app') ||
      host.endsWith('.quantrinity.in')
    );
  }
  // Allow local QuantCloud dev server only on loopback port 4100
  if (parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
    return parsed.port === '4100';
  }
  return false;
}

function isSafeEntrypoint(entrypoint: unknown): entrypoint is string {
  if (typeof entrypoint !== 'string') return false;
  const trimmed = entrypoint.trim();
  if (trimmed.length === 0 || trimmed.includes('\0') || trimmed.includes('..')) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('file:')) {
    return false;
  }
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    return isValidQuantCloudUrl(trimmed);
  }
  // Relative bundle/module path (e.g. dist/mini-app.js, src/mcp.js, model.safetensors)
  return /^[a-zA-Z0-9._/@-]+$/.test(trimmed) && !trimmed.startsWith('/');
}

function resolveTargetSurface(kind: StoreListingKind): StoreListingRecord['targetSurface'] {
  switch (kind) {
    case 'MINI_PROGRAM':
      return 'quant-chat';
    case 'MCP_SKILL':
      return 'quant-ai';
    case 'AI_MODEL':
      return 'quant-dev';
    case 'APP_TEMPLATE':
      return 'quant-cloud';
  }
}

class InMemoryQuantPayBridge implements QuantPayPurchasePort {
  private readonly now: () => Date;
  constructor(now: () => Date) {
    this.now = now;
  }
  async settleMarketplacePurchase(
    payload: QuantPayPurchasePayload,
  ): Promise<QuantPayPurchaseSettlement> {
    return Object.freeze({
      purchaseId: payload.purchaseId,
      transactionId: `qpay_tx_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
      channel: 'quantstore',
      priceCredits: payload.priceCredits,
      creatorProceeds: payload.creatorProceeds,
      platformFee: payload.platformFee,
      commissionRate: payload.commissionRate,
      settledAt: this.now().toISOString(),
      targetEndpoint: payload.targetEndpoint,
    });
  }
}

export class QuantStoreService {
  private readonly gitHub?: QuantGitHubEngine;
  private readonly quantPayEndpoint: string;
  private readonly defaultCommissionRate: number;
  private readonly purchaseBridge: QuantPayPurchasePort;
  private readonly now: () => Date;

  private readonly listings = new Map<string, StoreListingRecord>();
  private readonly installsById = new Map<string, StoreInstallReceipt>();

  constructor(options: QuantStoreServiceOptions = {}) {
    this.gitHub = options.gitHub;
    this.quantPayEndpoint = (
      options.quantPayEndpoint ??
      process.env.QUANT_PAY_URL ??
      'http://127.0.0.1:4002'
    ).replace(/\/+$/, '');
    this.defaultCommissionRate = options.defaultCommissionRate ?? DEFAULT_PLATFORM_COMMISSION_RATE;
    if (
      !Number.isFinite(this.defaultCommissionRate) ||
      this.defaultCommissionRate < 0 ||
      this.defaultCommissionRate >= 1
    ) {
      throw new QuantStoreError(
        'INVALID_COMMISSION_RATE',
        'defaultCommissionRate must be in [0, 1)',
        400,
      );
    }
    this.now = options.now ?? (() => new Date());
    this.purchaseBridge = options.purchaseBridge ?? new InMemoryQuantPayBridge(this.now);
  }

  /**
   * Publish a QuantStore listing through the built-in QuantShield Publish Gate:
   *   1. Enforces QuantOS Permissive SPDX License Allowlist (403 on AGPL/GPL/SSPL/BSL/UNLICENSED)
   *   2. Validates entrypoint & kind-specific manifest schema
   *   3. Requires verified `quant-cloud` deployment URL or `quant-git` repository reference
   */
  public publishListing(input: PublishListingInput): PublishListingResult {
    if (!input || typeof input.name !== 'string' || input.name.trim().length === 0) {
      throw new QuantStoreError('INVALID_LISTING', 'Listing name is required', 400);
    }
    if (!VALID_LISTING_KINDS.has(input.kind)) {
      throw new QuantStoreError(
        'INVALID_LISTING',
        `Invalid listing kind '${String(input.kind)}' (expected MINI_PROGRAM | MCP_SKILL | AI_MODEL | APP_TEMPLATE)`,
        400,
      );
    }
    if (typeof input.creatorId !== 'string' || input.creatorId.trim().length === 0) {
      throw new QuantStoreError('INVALID_LISTING', 'creatorId is required', 400);
    }

    const priceCredits = input.priceCredits ?? 0;
    const commissionRate = input.commissionRate ?? this.defaultCommissionRate;
    // Validate integer price & commission rate upfront
    calculateRevenueSplit(priceCredits, commissionRate);

    // 1. QUANTSHIELD SPDX LICENSE GATE (Fail-Closed 403)
    const licenseCheck = evaluateStoreLicense(input.license);
    if (!licenseCheck.allowed) {
      throw new QuantStoreError(
        'QUANTSHIELD_LICENSE_REJECTED',
        `QuantShield Publish Gate rejected listing '${input.name.trim()}': ${licenseCheck.reason}`,
        403,
        {
          listingName: input.name.trim(),
          license: input.license,
          licenseCheck,
        },
      );
    }

    // 2. ENTRYPOINT & MANIFEST GATE (Fail-Closed 400)
    if (!isSafeEntrypoint(input.entrypoint)) {
      throw new QuantStoreError(
        'QUANTSHIELD_MANIFEST_REJECTED',
        `Invalid or unsafe entrypoint '${String(input.entrypoint)}'`,
        400,
      );
    }

    const manifest = input.manifest;
    if (!manifest || typeof manifest !== 'object') {
      throw new QuantStoreError('QUANTSHIELD_MANIFEST_REJECTED', 'manifest object is required', 400);
    }
    if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version.trim())) {
      throw new QuantStoreError(
        'QUANTSHIELD_MANIFEST_REJECTED',
        `manifest.version must be valid semver (e.g. 1.0.0); received '${String(manifest.version)}'`,
        400,
      );
    }

    if (input.kind === 'MINI_PROGRAM') {
      const runtime = manifest.runtime ?? 'quickjs';
      if (runtime !== 'quickjs') {
        throw new QuantStoreError(
          'QUANTSHIELD_MANIFEST_REJECTED',
          `MINI_PROGRAM listings must target sandboxed runtime 'quickjs' for quant-chat; received '${runtime}'`,
          400,
        );
      }
    } else if (input.kind === 'MCP_SKILL') {
      const hasTools = Array.isArray(manifest.mcpTools) && manifest.mcpTools.length > 0;
      const hasEndpoint = typeof manifest.mcpEndpoint === 'string' && manifest.mcpEndpoint.trim().length > 0;
      if (!hasTools && !hasEndpoint) {
        throw new QuantStoreError(
          'QUANTSHIELD_MANIFEST_REJECTED',
          'MCP_SKILL manifest requires non-empty mcpTools array or mcpEndpoint',
          400,
        );
      }
    }

    // 3. VERIFIED QUANT-CLOUD DEPLOYMENT URL OR QUANT-GIT REPO REF GATE
    const rawCloudUrl = input.quantCloudUrl?.trim();
    const rawGitRef = input.quantGitRepoRef?.trim();
    if (!rawCloudUrl && !rawGitRef) {
      throw new QuantStoreError(
        'QUANTSHIELD_MANIFEST_REJECTED',
        'QuantShield requires a verified quantCloudUrl deployment or quantGitRepoRef source repository',
        400,
      );
    }

    let verifiedCloudUrl: string | undefined;
    if (rawCloudUrl) {
      if (!isValidQuantCloudUrl(rawCloudUrl)) {
        throw new QuantStoreError(
          'QUANTSHIELD_MANIFEST_REJECTED',
          `Unverified quantCloudUrl '${rawCloudUrl}': must be an HTTPS QuantCloud deployment URL (*.cloud.quantrinity.in / *.quantrinity.app)`,
          400,
        );
      }
      verifiedCloudUrl = rawCloudUrl;
    }

    let verifiedGitRepo: string | undefined;
    let verifiedCommitSha: string | undefined;
    if (rawGitRef) {
      const match = GIT_REF_RE.exec(rawGitRef);
      if (!match || !match[1] || !match[2]) {
        throw new QuantStoreError(
          'QUANTSHIELD_MANIFEST_REJECTED',
          `Invalid quantGitRepoRef '${rawGitRef}': expected 'owner/name[@ref]' or 'https://git.quantrinity.in/owner/name'`,
          400,
        );
      }
      const refOwner = match[1];
      const refName = match[2];
      const refBranchOrSha = match[3];
      verifiedGitRepo = `${refOwner}/${refName}`;

      if (this.gitHub) {
        const existingRepo = this.gitHub.getRepo(refOwner, refName);
        if (!existingRepo) {
          throw new QuantStoreError(
            'QUANTSHIELD_MANIFEST_REJECTED',
            `quantGitRepoRef '${verifiedGitRepo}' does not exist in QuantGit hub`,
            400,
          );
        }
        verifiedCommitSha = refBranchOrSha
          ? (existingRepo.branches[refBranchOrSha] ?? existingRepo.headSha)
          : existingRepo.headSha;
      }
    }

    const nowIso = this.now().toISOString();
    const shieldReport: QuantShieldReport = Object.freeze({
      passed: true,
      licenseCheck,
      entrypointVerified: true,
      manifestVerified: true,
      originType:
        verifiedCloudUrl && verifiedGitRepo
          ? 'both'
          : verifiedCloudUrl
            ? 'quant-cloud'
            : 'quant-git',
      ...(verifiedCloudUrl ? { verifiedCloudUrl } : {}),
      ...(verifiedGitRepo ? { verifiedGitRepo } : {}),
      ...(verifiedCommitSha ? { verifiedCommitSha } : {}),
      checkedAt: nowIso,
    });

    const id = `lst_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const slug =
      input.slug?.trim().toLowerCase() ||
      input.name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') ||
      id;

    const normalizedManifest: StoreListingManifest = Object.freeze({
      ...manifest,
      version: manifest.version.trim(),
      ...(input.kind === 'MINI_PROGRAM' ? { runtime: manifest.runtime ?? 'quickjs' } : {}),
      permissions: Object.freeze([...(manifest.permissions ?? [])]),
      ...(manifest.mcpTools ? { mcpTools: Object.freeze([...manifest.mcpTools]) } : {}),
    });

    const listing: StoreListingRecord = Object.freeze({
      id,
      slug,
      name: input.name.trim(),
      kind: input.kind,
      targetSurface: resolveTargetSurface(input.kind),
      creatorId: input.creatorId.trim(),
      description: (input.description ?? '').trim(),
      license: input.license.trim(),
      priceCredits,
      commissionRate,
      entrypoint: input.entrypoint.trim(),
      manifest: normalizedManifest,
      ...(verifiedCloudUrl ? { quantCloudUrl: verifiedCloudUrl } : {}),
      ...(verifiedGitRepo ? { quantGitRepoRef: verifiedGitRepo } : {}),
      tags: Object.freeze(
        Array.from(new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))),
      ),
      shieldReport,
      installCount: 0,
      publishedAt: nowIso,
      updatedAt: nowIso,
    });

    this.listings.set(id, listing);
    return Object.freeze({ listing, shieldReport });
  }

  public getListing(listingId: string): StoreListingRecord | undefined {
    return this.listings.get(listingId);
  }

  public listListings(filters: ListStoreListingsQuery = {}): readonly StoreListingRecord[] {
    const q = (filters.query ?? '').trim().toLowerCase();
    const out: StoreListingRecord[] = [];
    for (const listing of this.listings.values()) {
      if (filters.kind && listing.kind !== filters.kind) continue;
      if (filters.creatorId && listing.creatorId !== filters.creatorId) continue;
      if (
        filters.maxPriceCredits !== undefined &&
        listing.priceCredits > filters.maxPriceCredits
      ) {
        continue;
      }
      if (q.length > 0) {
        const haystack = [
          listing.name,
          listing.slug,
          listing.description,
          listing.kind,
          listing.creatorId,
          ...listing.tags,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      out.push(listing);
    }
    return Object.freeze(out);
  }

  /**
   * Install/purchase a QuantStore listing with exact 85/15 creator/platform split
   * bridged to QuantPay `MarketplaceLedger`, strictly idempotent by `installId`.
   */
  public async installListing(
    listingId: string,
    input: InstallListingInput,
  ): Promise<StoreInstallReceipt> {
    if (!input || typeof input.installId !== 'string' || input.installId.trim().length === 0) {
      throw new QuantStoreError('INVALID_INSTALL_REQUEST', 'installId is required for idempotency', 400);
    }
    if (typeof input.buyerId !== 'string' || input.buyerId.trim().length === 0) {
      throw new QuantStoreError('INVALID_INSTALL_REQUEST', 'buyerId is required', 400);
    }

    const installId = input.installId.trim();
    const buyerId = input.buyerId.trim();

    // Idempotent replay by installId
    const existingInstall = this.installsById.get(installId);
    if (existingInstall) {
      if (existingInstall.listingId !== listingId || existingInstall.buyerId !== buyerId) {
        throw new QuantStoreError(
          'IDEMPOTENCY_CONFLICT',
          `installId '${installId}' was already used for a different listing or buyer`,
          409,
        );
      }
      return Object.freeze({ ...existingInstall, replayed: true });
    }

    const listing = this.listings.get(listingId);
    if (!listing) {
      throw new QuantStoreError('LISTING_NOT_FOUND', `Store listing '${listingId}' not found`, 404);
    }

    if (listing.priceCredits > 0 && buyerId === listing.creatorId) {
      throw new QuantStoreError(
        'SELF_PURCHASE_FORBIDDEN',
        'Creator cannot purchase their own paid listing',
        400,
      );
    }

    const split = calculateRevenueSplit(listing.priceCredits, listing.commissionRate);
    let ledgerSettlement: QuantPayPurchaseSettlement | null = null;

    if (listing.priceCredits > 0) {
      const payload: QuantPayPurchasePayload = {
        purchaseId: `qstore:${installId}`,
        buyerId,
        sellerId: listing.creatorId,
        listingId: listing.id,
        channel: 'quantstore',
        priceCredits: split.priceCredits,
        commissionRate: split.commissionRate,
        creatorProceeds: split.creatorProceeds,
        platformFee: split.platformFee,
        targetEndpoint: `${this.quantPayEndpoint}/v1/marketplace/purchase`,
      };
      ledgerSettlement = await this.purchaseBridge.settleMarketplacePurchase(payload);
    }

    const nowIso = this.now().toISOString();
    const receipt: StoreInstallReceipt = Object.freeze({
      installId,
      listingId: listing.id,
      listingName: listing.name,
      listingKind: listing.kind,
      buyerId,
      creatorId: listing.creatorId,
      ...(input.targetWorkspaceId ? { targetWorkspaceId: input.targetWorkspaceId.trim() } : {}),
      split,
      ledgerSettlement,
      replayed: false,
      installedAt: nowIso,
    });

    this.installsById.set(installId, receipt);
    this.listings.set(
      listing.id,
      Object.freeze({
        ...listing,
        installCount: listing.installCount + 1,
        updatedAt: nowIso,
      }),
    );

    return receipt;
  }

  public getInstall(installId: string): StoreInstallReceipt | undefined {
    return this.installsById.get(installId);
  }

  public getStats(): { readonly listings: number; readonly installs: number } {
    return Object.freeze({
      listings: this.listings.size,
      installs: this.installsById.size,
    });
  }
}
