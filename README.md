# quant-dev

> **Wave:** W1 · **Domains:** git.quantrinity.in, store.quantrinity.in

Independent Developer Empire: QuantGit (GitHub + Hugging Face + OpenCode + OpenHands wired to QuantRouter & QuantCloud) + QuantStore Marketplace

## Verified Permissive Open-Source Stack

| Upstream Repository | License | Integration Pattern |
| :--- | :---: | :---: |
| `OpenCSG/csghub` | `Apache-2.0` | `soft-fork` |
| `go-gitea/gitea` | `MIT` | `soft-fork` |
| `anomalyco/opencode` | `MIT` | `hard-ui-fork` |
| `OpenHands/OpenHands` | `MIT` | `soft-fork` |
| `cline/cline` | `Apache-2.0` | `pinned-crate` |
| `aaif-goose/goose` | `Apache-2.0` | `pinned-crate` |

## Architectural Laws
- **Isolated Database(s):** `quant_git`, `quant_store`
- **Event Spine Prefix:** `quant.dev.*`
- **Quanty MCP Endpoint:** `/mcp`
- **License Policy:** Strictly permissive (`MIT`, `Apache-2.0`, `BSD-2/3`, isolated `MPL-2.0`). Zero AGPL/GPL.
