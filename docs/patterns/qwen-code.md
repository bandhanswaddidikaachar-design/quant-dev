# Pattern Reference: `QwenLM/qwen-code` (Apache-2.0)

- **Upstream:** `QwenLM/qwen-code` (`Apache-2.0`, pinned harvest ref `2252cd31147c`)
- **Disposition:** `IDEA` — read-only terminal UX & tool-loop pattern reference; do **not** fork runtime (single production harness rule, SPEC §6.1).
- **Adopted UX patterns for QuantCode:**
  - Compact structured tool-call progress cards with clear read vs write visual distinction.
  - Predictable streaming turn loop with deterministic context-budget visibility.
  - Explicit user confirmation prompt before mutating files or running side-effecting tools.
