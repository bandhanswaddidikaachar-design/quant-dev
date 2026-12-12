# Pattern Reference: `MoonshotAI/kimi-code` (MIT)

- **Upstream:** `MoonshotAI/kimi-code` (`MIT`, pinned harvest ref `23c7d2017382`)
- **Disposition:** `IDEA` — read-only permission-model & CLI UX pattern reference; do **not** fork runtime.
- **Adopted patterns for QuantCode:**
  - Explicit per-session permission tiers (`read-only` default → scoped `write` escalation).
  - Transparent token/cost accounting surfaced per turn and per tool loop.
  - Clean separation between read-only repo inspection and approval-gated patch application (`acpx` + `clawpatch`).
