# gstack

Lean, zero-dependency cross-model orchestration plugin for **T3 Code** built around **One Lead**, typed `delegate_task` subagents routed via `~/.config/gstack/models.json`, native T3 Code worktrees (`isolation: "worktree"`), T3C-native visual annotation, and subtract-first session retrospectives.

## Architecture

- **One Lead, zero background daemons:** Runs interactively inside T3 Code using native `delegate_task`, `t3_thread_send`, `html_preview`, and `html_render`.
- **Single-source model config (`~/.config/gstack/models.json`):** Rules and skills are strictly role-based (`lead`, `investigator`, `uiArchitect`, `builder`, `visualCritic`, `reviewer`, `auditor`), reading every provider, model ID, option, and fallback rule from `~/.config/gstack/models.json`.
- **Native worktree isolation:** Parallel or isolated coding tracks run directly via `delegate_task` with `isolation: "worktree"`—no external wrapper daemons or filesystem shims.
- **Zero npm dependencies, native TypeScript:** Written in strict erasable TypeScript (`bin/*.ts`) executed natively on Node `>= 22.18` with zero build step.
- **T3 Code-only isolation:** `./install.sh` copies plugin files exclusively into your T3 Code provider profile (`$HOME/.t3/userdata/providers/*/config/plugins/gstack`), keeping global Antigravity App plugins untouched and avoiding symlink path-boundary issues.

## Four-Tier Execution Ladder

| Tier | Scope | Flow |
|---|---|---|
| **0 · Trivial** | 1-file edit, typo, small review fix, factual check | Handled directly in-thread |
| **1 · Standard Code** | Multi-file feature or bugfix | `Investigator` explores (if unclear) → `Builder` implements → `gstack-review` |
| **2 · UI Change** | Targeted styling, layout, or component tweak | `Builder` implements + screenshots → `Cold Visual Critic` checks PNGs → `gstack-review` → Doop or `gstack-annotate` |
| **3 · UI Redesign** | New surface or structural visual overhaul | `gstack-ux` → `UI Architect` mockup (Doop or `gstack-annotate`) → **user approval** → `Builder` + screenshots → `Cold Visual Critic` → `gstack-review` |

## Skills

| Skill | Purpose |
|---|---|
| `gstack-plan` | Grill-style interrogation to lock ambiguous requirements before coding |
| `gstack-ux` | Pre-pixel UX & microcopy critique (single decisive pattern, WCAG, light/dark tokens) |
| `gstack-ui` | Tier 2/3 visual build loop, screenshot capture routing, and Cold Visual Critic review |
| `gstack-review` | Fast-to-slow verification, quick deslop pass, and `models.json`-routed code review |
| `gstack-github` | Unified GitHub issues, PR shipping, privacy hygiene, and Issue & PR Artifacts |
| `gstack-improve` | Evidence-backed, subtract-first session audit via `gstack-digest` + read-only `Auditor` |
| `gstack-setup` | Probe live `orchestrator_capabilities` and verify `~/.config/gstack/models.json` |

## Zero-Dependency Tools

- **`gstack-annotate`** (`bin/gstack-annotate.ts`): Wraps 1+ local screenshots (PNG/JPG/WebP), HTML mockups, or `--compare <before> <after>` pairs (`--before-label` / `--after-label`) into a minimal T3C-token pan/zoom click-to-comment HTML page with separate per-side annotations and natural `1×` Markdown feedback export.
- **`gstack-digest`** (`bin/gstack-digest.ts`): Computes zero-LLM counts (steps, compactions, tool errors, delegate/retry counts, tokens, friction triggers) over T3 Code `transcript.jsonl` logs.

## Install

Requires Node `>= 22.18.0`.

```bash
git clone https://github.com/D-Rekk/gstack.git ~/Code/gstack
cd ~/Code/gstack
./install.sh
```

What `./install.sh` does (macOS & Linux):
1. Checks Node `>= 22.18.0` and syncs plugin files (`plugin.json`, `rules/`, `skills/`, `templates/`) into your T3 Code provider `plugins/gstack` folder(s). Re-run `./install.sh` after pulling plugin updates.
2. Links `gstack-annotate` and `gstack-digest` into `~/.local/bin/` (warning if missing from `$PATH`).
3. Seeds `~/.config/gstack/models.json` from the example `templates/models.json` starter roster if missing and validates its schema.

Because `templates/models.json` ships sample provider/model IDs, run `gstack-setup` in T3 Code after installing to probe your host's live `orchestrator_capabilities` and bind each role in `~/.config/gstack/models.json` to enabled models.

Useful flags:
- `./install.sh --check` — verify plugin install, isolation, CLI helpers, `$PATH`, and `models.json` schema.
- `./install.sh --uninstall` — remove installed plugin files and CLI symlinks cleanly while preserving `~/.config/gstack/models.json`.

## Test

```bash
node --test tests/*.test.ts
```
