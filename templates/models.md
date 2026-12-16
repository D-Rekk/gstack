# gstack Machine Model Roster

Edit this machine-local file (`~/.config/gstack/models.md`) to customize providers, model IDs, or reasoning effort without touching plugin source. Run `gstack-setup` to refresh from live `orchestrator_capabilities`.

## Active Role Mapping

| Role | Provider Instance | Model | Options | Notes |
|---|---|---|---|---|
| **Lead** | `antigravity` | `gemini-pro-orchestrator-neon` | — | Runs in-thread as T3C coordinator |
| **Investigator** | `codex_cliproxy` | `gpt-6.2-sol` | — | Read-only research & architecture mapping |
| **UI Architect** | `codex_cliproxy` | `gpt-6.3-astra` | `reasoningEffort: "low"` | Doop mockups & inline T3C prototypes |
| **Builder (Code + UI)** | `antigravity` | `gemini-4-neon` | `reasoningEffort: "high"` | Implementation & test execution |
| **Cold Visual Critic** | `codex_cliproxy` | `gpt-6.2-sol` | `reasoningEffort: "low"` | Fresh child inspecting raw PNGs (max 2 rounds) |
| **Code Reviewer (Primary)** | `antigravity` | `claude-opus-5-5` | `reasoningEffort: "high"` | Fresh child reviewing final diff |
| **Code Reviewer (Fallback 1)** | `codex_cliproxy` | `gpt-6.2-sol` | `reasoningEffort: "medium"` | Apply anti-overbuilding skepticism rule |
| **Code Reviewer (Last Resort)** | `antigravity` | `gemini-4-neon` | `reasoningEffort: "high"` | Tag findings `[same-family fallback]` |

## Anti-Overbuilding Skepticism Rule

When `codex_cliproxy/gpt-6.2-sol` serves as code reviewer, Lead verifies each comment against actual files and task requirements before applying:
- **Accept:** Concrete logic bugs, security gaps, race conditions, missing cleanup, broken tests/contracts.
- **Discard:** Speculative helper extractions, unrequested configurability, wrapper classes, or redundant defensive checks for impossible inputs.
