import { describe, expect, it } from 'vitest';
import { runPullRequestReview } from '../../src/review/open-code-review.js';

describe('Phase 3 E3 — open-code-review PR Pipeline', () => {
  it('blocks merge on deterministic SQLi/XSS/secret findings and never emits raw secrets in comments', async () => {
    const fakeSecret = 'sk-DUMMY_FIXTURE_SECRET_1234567890';
    const result = await runPullRequestReview(
      [
        {
          file: 'src/api/users.ts',
          addedLines: [
            { line: 10, content: 'const res = await db.query(`SELECT * FROM users WHERE id = ${id}`);' },
            { line: 22, content: 'element.innerHTML = userBio;' },
            { line: 35, content: `const key = "${fakeSecret}";` },
          ],
        },
      ],
      {
        llmReviewer: async () => [
          {
            file: 'src/api/users.ts',
            line: 50,
            ruleId: 'LLM_STYLE_SUGGESTION',
            severity: 'P1',
            confidence: 0.55, // below 0.75 threshold -> advisory only
            message: `Consider checking token ${fakeSecret} handling`,
          },
        ],
      },
    );

    expect(result.blocked).toBe(true);
    expect(result.summary.blocking).toBe(3);
    expect(result.summary.advisory).toBe(1);
    const serialized = JSON.stringify(result.comments);
    expect(serialized).not.toContain(fakeSecret);
    expect(serialized).toContain('[REDACTED_SECRET]');
  });

  it('passes cleanly on safe parameterized PR diff', async () => {
    const result = await runPullRequestReview([
      {
        file: 'src/api/safe.ts',
        addedLines: [
          { line: 5, content: 'const rows = await db.query("SELECT id FROM items WHERE tenant_id = $1", [tenantId]);' },
          { line: 6, content: 'return rows.map((r) => r.id);' },
        ],
      },
    ]);
    expect(result.blocked).toBe(false);
    expect(result.comments).toHaveLength(0);
  });
});
