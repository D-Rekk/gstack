---
name: gstack-setup
description: "Probe live T3 Code orchestrator capabilities, configure ~/.config/gstack/models.json, and verify gstack plugin isolation and CLI helpers."
---

# gstack Setup

Configure or refresh machine-local `gstack` settings for the current host.

## Steps

1. Call `orchestrator_capabilities` to inspect all live `providerInstanceId` values, enabled models, and `canRunChildTask` flags.
2. Inspect `~/.config/gstack/models.json` (seeding it from the plugin's `templates/models.json` if missing):
   - Verify every configured `roles.<role>` entry (`lead`, `investigator`, `uiArchitect`, `builder`, `visualCritic`, `reviewer[]`, `auditor`) points to an enabled `providerInstanceId` and `model`.
   - If an entry is disabled or missing on this host, propose updated `models.json` bindings from live `orchestrator_capabilities` and confirm before editing rather than guessing silently.
3. Verify local tooling & isolation:
   - T3 Code plugin symlink exists at `$HOME/.t3/userdata/providers/*/config/plugins/gstack` (and does NOT pollute `$HOME/.gemini/config/plugins/`).
   - `gstack-annotate --help` and `gstack-digest --help` run cleanly.
4. Summarize the verified active role bindings from `~/.config/gstack/models.json`, Doop MCP status (if configured), and any unavailable entries.
