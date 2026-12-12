export interface DiffFileInput {
  readonly file: string;
  readonly addedLines: readonly { readonly line: number; readonly content: string }[];
}

export interface ReviewComment {
  readonly file: string;
  readonly line: number;
  readonly ruleId: string;
  readonly severity: 'P0' | 'P1' | 'P2';
  readonly confidence: number;
  readonly advisory: boolean;
  readonly message: string;
}

export interface PullRequestReviewResult {
  readonly blocked: boolean;
  readonly comments: readonly ReviewComment[];
  readonly summary: {
    readonly total: number;
    readonly blocking: number;
    readonly advisory: number;
  };
}

interface DeterministicRule {
  readonly ruleId: string;
  readonly severity: 'P0' | 'P1' | 'P2';
  readonly confidence: number;
  readonly pattern: RegExp;
  readonly message: string;
}

const SECRET_REDACTION_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /\bghp_[A-Za-z0-9_]{36,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/gi,
];

const DETERMINISTIC_RULES: readonly DeterministicRule[] = [
  {
    ruleId: 'OCR_SQLI_INTERPOLATION',
    severity: 'P0',
    confidence: 0.95,
    pattern: /\b(?:query|execute|raw)\s*\(\s*`[^`]*(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{/i,
    message: 'SQL query uses template-literal interpolation; use parameterized bindings instead.',
  },
  {
    ruleId: 'OCR_XSS_UNSAFE_HTML',
    severity: 'P0',
    confidence: 0.92,
    pattern: /\b(?:dangerouslySetInnerHTML|\.innerHTML\s*=)/,
    message: 'Unescaped HTML sink detected; sanitize or render via safe text bindings.',
  },
  {
    ruleId: 'OCR_SECRET_LITERAL',
    severity: 'P0',
    confidence: 0.98,
    pattern: /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9_]{36,}|github_pat_[A-Za-z0-9_]{22,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b|-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
    message: 'Potential hardcoded credential detected in diff (value redacted).',
  },
  {
    ruleId: 'OCR_NPE_NON_NULL_ASSERT',
    severity: 'P1',
    confidence: 0.8,
    pattern: /\b(?:req|user|session|payload)\.body!\.|\bJSON\.parse\([^)]+\)!\./,
    message: 'Non-null assertion on untrusted input risks runtime NullPointer/TypeError.',
  },
  {
    ruleId: 'OCR_THREAD_SHARED_MUTABLE_GLOBAL',
    severity: 'P1',
    confidence: 0.72,
    pattern: /\bglobalThis\.[A-Za-z0-9_]+\s*=/,
    message: 'Mutation of shared globalThis state across concurrent requests risks cross-tenant race conditions.',
  },
];

export function redactSecretsInComment(text: string): string {
  let out = text;
  for (const pat of SECRET_REDACTION_PATTERNS) {
    out = out.replace(pat, '[REDACTED_SECRET]');
  }
  return out;
}

export interface LlmReviewSuggestion {
  readonly file: string;
  readonly line: number;
  readonly ruleId: string;
  readonly severity: 'P0' | 'P1' | 'P2';
  readonly confidence: number;
  readonly message: string;
}

export interface ReviewPipelineOptions {
  readonly advisoryThreshold?: number; // default 0.75
  readonly llmReviewer?: (files: readonly DiffFileInput[]) => Promise<readonly LlmReviewSuggestion[]>;
}

/**
 * First-party `alibaba/open-code-review` (Apache-2.0) pipeline (SPEC §6.6, PLAN §4.2 E3):
 * Deterministic rules run first, optional structured `/v1` LLM pass second.
 * Low-confidence findings are advisory; high-confidence P0/P1 findings block merge.
 * Secrets are always redacted before any comment is emitted.
 */
export async function runPullRequestReview(
  files: readonly DiffFileInput[],
  options: ReviewPipelineOptions = {},
): Promise<PullRequestReviewResult> {
  const advisoryThreshold = options.advisoryThreshold ?? 0.75;
  const comments: ReviewComment[] = [];

  for (const diff of files) {
    for (const entry of diff.addedLines) {
      for (const rule of DETERMINISTIC_RULES) {
        if (rule.pattern.test(entry.content)) {
          const advisory = rule.confidence < advisoryThreshold || rule.severity === 'P2';
          comments.push({
            file: diff.file,
            line: entry.line,
            ruleId: rule.ruleId,
            severity: rule.severity,
            confidence: rule.confidence,
            advisory,
            message: redactSecretsInComment(rule.message),
          });
        }
      }
    }
  }

  if (options.llmReviewer) {
    const llmFindings = await options.llmReviewer(files);
    for (const f of llmFindings) {
      const advisory = f.confidence < advisoryThreshold || f.severity === 'P2';
      comments.push({
        file: f.file,
        line: f.line,
        ruleId: f.ruleId,
        severity: f.severity,
        confidence: f.confidence,
        advisory,
        message: redactSecretsInComment(f.message),
      });
    }
  }

  comments.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.ruleId.localeCompare(b.ruleId));

  const blocking = comments.filter((c) => !c.advisory && (c.severity === 'P0' || c.severity === 'P1')).length;
  return {
    blocked: blocking > 0,
    comments,
    summary: {
      total: comments.length,
      blocking,
      advisory: comments.length - blocking,
    },
  };
}
