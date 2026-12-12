# QuantGit Autonomous Work-Item Worker (`dsh-superagent-prototype` Pattern)

**Reference:** `deepseek-ai/dsh-superagent-prototype` (`MIT`, `8c32a9dc5d`), implemented as first-party TypeScript in `src/workitems/work-item-worker.ts` (SPEC §6.7, PLAN §4.3 F2).

## Lifecycle

`event (issue / PR / comment)` → `attention budget check` → `isolated session + workspace directory` → `plan` → `deterministic secret & code review` → `verify receipt` → `draft PR + thread reply` → **`AWAITING_HUMAN_APPROVAL`**

## Non-Negotiable Safety Rails

- Acts only when explicitly requested or permitted by repository policy (`ATTENTION_BUDGET_DENIED`).
- Never writes to `main`, `master`, `production`, or `release` (`DEFAULT_BRANCH_WRITE_FORBIDDEN`).
- Never force-pushes (`FORCE_PUSH_FORBIDDEN`) or bypasses hooks (`HOOK_BYPASS_FORBIDDEN`).
- Blocks PR draft creation if any secret appears in the diff (`SECRET_IN_DIFF_BLOCKED`).
- Never merges autonomously (`AUTO_MERGE_FORBIDDEN`); every merge requires explicit owner sign-off.
