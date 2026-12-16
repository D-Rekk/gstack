---
name: gstack-setup
description: "Probe live T3 Code orchestrator capabilities, configure ~/.config/gstack/models.json, and verify gstack plugin isolation and CLI helpers."
---

# gstack Setup

Configure or refresh machine-local `gstack` settings for the current host.

## Steps

1. Call `orchestrator_capabilities` to inspect all live `providerInstanceId` values, enabled models, and `canRunChildTask` flags.
2. Inspect `~/.config/gstack/models.json` (seeding it from the plugin's `templates/models.json` if missing):
   - Verify every configured `roles.<role>` entry (`lead`, `investigator`, `uiArchitect`, `builder`, `visualCritic`, `reviewer[]`, `auditor`) points to an enabled `providerInstanceId` and `model`, and that every key/value in `options` matches that provider's live `orchestrator_capabilities` schema (e.g., `thought_level` vs `reasoningEffort` vs `effort`).
   - If an entry is disabled or missing on this host, propose updated `models.json` bindings from live `orchestrator_capabilities` and confirm before editing rather than guessing silently.
3. Verify local tooling & isolation:
   - T3 Code plugin directory exists as a synced non-symlinked install at `$HOME/.t3/userdata/providers/*/config/plugins/gstack/plugin.json` (so `read_file` stays inside the T3C config boundary and `$HOME/.gemini/config/plugins/` remains untouched).
   - `gstack-annotate --help` and `gstack-digest --help` run cleanly.
4. Summarize the verified active role bindings from `~/.config/gstack/models.json`, Doop MCP status (if configured), and any unavailable entries.
