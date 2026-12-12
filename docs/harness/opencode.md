# QuantCode Harness Revalidation (`anomalyco/opencode`, MIT)

**Owner:** `quant-dev` (Phase 3 Wave 3A — Agent E1, SPEC §6.1–§6.2, PLAN §4.2)

## Hard Rules

1. **Single production harness:** `SingleHarnessRegistry` enforces exactly one live coding runtime (`anomalyco/opencode` pinned behind `AgentHarness`). Kilo, Cline, and OpenHands remain benchmark/pattern references only, never a second live runtime.
2. **Single AI egress (`/v1`):** `OpenCodeHarnessAdapter` rejects any `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, or raw `sk-*` credential in env and allows only `https://ai.quantrinity.in/v1` (or the local offline replay stub `http://127.0.0.1:8787/v1`).
3. **Real process cancellation:** `cancel(runId)` tracks spawned child processes and issues `SIGKILL`, proved by the long-running process test in `tests/harness/opencode-adapter.test.ts`.
4. **Revalidation before migration:** `revalidateHarnesses()` executes the 5 required benchmark tasks (`repo-qa`, `refactor`, `fix-test`, `dep-bump`, `review-reply`) against both baseline and candidate runtimes, recommending migration only on zero safety regressions and a measured win.
