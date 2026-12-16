---
name: gstack-setup
description: "Probe live T3 Code orchestrator capabilities, configure ~/.config/gstack/models.md, and verify gstack plugin isolation and CLI helpers."
---

# gstack Setup

Configure or refresh machine-local `gstack` settings for the current host.

## Steps

1. Call `orchestrator_capabilities` to inspect all live `providerInstanceId` values, enabled models, and `canRunChildTask` flags.
2. Check `~/.config/gstack/models.md` (creating its parent dir if needed):
   - Keep working defaults when enabled (`antigravity/gemini-pro-orchestrator-neon`, `codex_cliproxy/gpt-6.2-sol`, `codex_cliproxy/gpt-6.3-astra`, `antigravity/gemini-4-neon`, `antigravity/claude-opus-5-5`).
   - If a primary model/provider is disabled on this machine, map the fallback cleanly or report the missing provider explicitly rather than guessing silently.
3. Verify local tooling & isolation:
   - T3 Code plugin symlink exists at `$HOME/.t3/userdata/providers/antigravity/*/config/plugins/gstack` (and does NOT pollute `$HOME/.gemini/config/plugins/`).
   - `gstack-annotate --help` and `gstack-digest --help` run cleanly.
4. Summarize the verified active roster, Doop MCP status (if configured), and any unavailable models.
