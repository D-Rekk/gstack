# gstack

Lean, zero-dependency cross-model orchestration plugin for **T3 Code** built around **One Lead** (`gemini-pro-orchestrator-neon`), typed `delegate_task` subagents, native T3 Code worktrees (`isolation: "worktree"`), T3C-native visual annotation, and subtract-first session retrospectives.

## Architecture

- **One Lead, zero background daemons:** Runs interactively inside T3 Code using native `delegate_task`, `t3_thread_send`, `html_preview`, and `html_render`.
- **Native worktree isolation:** Parallel or isolated coding tracks run directly via `delegate_task` with `isolation: "worktree"`—no external wrapper daemons or filesystem shims.
- **Zero npm dependencies:** Built purely on Node 22+ / Bun ESM and Bash.
- **T3 Code-only isolation:** `./install.sh` links the plugin exclusively into your T3 Code Antigravity provider profile (`$HOME/.t3/userdata/providers/antigravity/*/config/plugins/gstack`), keeping global Antigravity App plugins untouched.

## Four-Tier Execution Ladder

| Tier | Scope | Flow |
|---|---|---|
| **0 · Trivial** | 1-file edit, typo, small review fix, factual check | Handled directly in-thread |
| **1 · Standard Code** | Multi-file feature or bugfix | Sol investigates (if unclear) → Neon builds → `gstack-review` |
| **2 · UI Change** | Targeted styling, layout, or component tweak | Neon builds + screenshots → Cold Sol checks PNGs (max 2 rounds) → `gstack-review` → Doop or `gstack-annotate` |
| **3 · UI Redesign** | New surface or structural visual overhaul | `gstack-ux` → Astra mockup (Doop or `gstack-annotate`) → **user approval** → Neon + screenshots → Cold Sol → `gstack-review` |

## Skills

| Skill | Purpose |
|---|---|
| `gstack-plan` | Grill-style interrogation to lock ambiguous requirements before coding |
| `gstack-ux` | Pre-pixel UX & microcopy critique (single decisive pattern, WCAG, light/dark tokens) |
| `gstack-ui` | Tier 2/3 visual build loop, screenshot capture routing, and Cold Sol visual review |
| `gstack-review` | Fast-to-slow verification, quick deslop pass, and Opus → Sol cross-model code review |
| `gstack-github` | Unified GitHub issues, PR shipping, privacy hygiene, and Issue & PR Artifacts |
| `gstack-improve` | Evidence-backed, subtract-first session audit via `gstack-digest` + read-only Sol |
| `gstack-setup` | Probe live `orchestrator_capabilities` and seed `$HOME/.config/gstack/models.md` |

## Zero-Dependency Tools

- **`gstack-annotate`** (`bin/gstack-annotate.mjs`): Wraps 1+ local screenshots (PNG/JPG/WebP) or HTML mockups into Astra's minimal T3C-token pan/zoom click-to-comment HTML page with natural `1×` Markdown feedback export.
- **`gstack-digest`** (`bin/gstack-digest.mjs`): Computes zero-LLM counts (steps, compactions, tool errors, delegates, tokens, friction triggers) over T3 Code `transcript.jsonl` logs.

## Install

```bash
git clone https://github.com/D-Rekk/gstack.git ~/Code/gstack
cd ~/Code/gstack
./install.sh
```

What `./install.sh` does (macOS & Linux):
1. Symlinks this directory into your T3 Code Antigravity provider `plugins/gstack` folder(s).
2. Links `gstack-annotate` and `gstack-digest` into `~/.local/bin/`.
3. Seeds `~/.config/gstack/models.md` from `templates/models.md` if missing (existing overrides are preserved).

Run `./install.sh --uninstall` to remove symlinks cleanly (preserving your local `~/.config/gstack/models.md`).

## Test

```bash
node --test tests/smoke.test.mjs
```
