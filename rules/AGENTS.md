# gstack Orchestration Rules

Check `~/.config/gstack/models.md` at session start when present for machine-local model overrides; otherwise use the defaults below.

## Roles & Defaults

- **Lead:** `antigravity/gemini-pro-orchestrator-neon` (in-thread coordinator)
- **Investigator:** `codex_cliproxy/gpt-6.2-sol`
- **UI Architect:** `codex_cliproxy/gpt-6.3-astra` (`reasoningEffort: "low"`)
- **Builder (Code + UI):** `antigravity/gemini-4-neon` (`reasoningEffort: "high"`)
- **Cold Visual Critic:** `codex_cliproxy/gpt-6.2-sol` (`reasoningEffort: "low"`, fresh child, max 2 rounds)
- **Code Reviewer:** `antigravity/claude-opus-5-5` (`reasoningEffort: "high"`) -> fallback `codex_cliproxy/gpt-6.2-sol` -> last resort `antigravity/gemini-4-neon` (tagged `[same-family fallback]`)

Check `orchestrator_capabilities` once per thread before your first `delegate_task`.

## Four-Tier Ladder

- **Tier 0 (Trivial):** 1-file edit, typo, small review fix, factual question -> handle directly in-thread.
- **Tier 1 (Standard Code):** Ambiguous multi-file change -> Sol investigates -> Neon builds -> `gstack-review`.
- **Tier 2 (UI Change):** Targeted layout/style update -> Neon builds + captures screenshots -> Cold Sol checks PNGs -> `gstack-review` -> Doop or `gstack-annotate`.
- **Tier 3 (UI Redesign):** New surface or major overhaul -> `gstack-ux` -> Astra mockup -> **pause for user approval** -> Neon builds + captures screenshots -> Cold Sol -> `gstack-review`.

## Delegation & Thread Rules

- **Worktree isolation:** Use `isolation: "worktree"` on `delegate_task` for parallel or isolated feature tracks; keep `isolation: "shared"` for read-only investigation, Doop design, and reviews.
- **Reuse vs. cold review:** Reuse existing worker threads (`t3_thread_send`) when iterating on the same task, Doop canvas, or branch. Spawn a fresh `delegate_task` only for independent/cold reviews and re-checks.
- **Thread references:** Always cite delegated threads by their verbatim `link`.
- **Anti-overbuilding skepticism:** When Sol 6.2 reviews code, verify every finding against actual code and stated requirements—accept concrete bugs, security flaws, and broken invariants; discard speculative abstractions, extra wrappers, and unrequested defensive bloat.

## Visuals & Human Gates

- **Annotation routing:** Use native Doop comments only when the repo configures Doop (e.g., `.doop/config.json`) AND the frame is freshly updated for the current iteration. Otherwise wrap screenshots or HTML via `gstack-annotate` and render with `html_preview` -> `html_render`.
- **Human gates:** Pause only for Tier 3 UI mockup approval and before irreversible external actions (push, PR creation/merge, issue filing, or destructive deletes).
- **Skill hygiene:** Use `gstack-plan`, `gstack-ux`, `gstack-ui`, `gstack-review`, `gstack-github`, `gstack-improve`, and `gstack-setup` for their matching workflows. Suggest `gstack-improve` after a session only when real friction tripped (`compactions >= 1`, `>= 2` review/visual rounds, or repeated tool failures).
