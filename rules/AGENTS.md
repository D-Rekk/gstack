# gstack Orchestration Rules

Read `~/.config/gstack/models.json` (falling back to this plugin's `templates/models.json` if absent) before your first `delegate_task`, and call `orchestrator_capabilities` once per thread.

## Role Routing

Map every delegated role from `roles.<role>` directly to `delegate_task` `target: { providerInstanceId, model, options }`:
- **`lead`** — In-thread T3 Code coordinator
- **`investigator`** — Read-only research & codebase mapping (`isolation: "shared"`)
- **`uiArchitect`** — UI mockups & design recipes (`isolation: "shared"`)
- **`builder`** — Code and UI implementation (`isolation: "worktree"` for parallel/isolated tracks)
- **`visualCritic`** — Fresh cold visual reviewer reading PNG screenshots (capped at `maxRounds`, `isolation: "shared"`)
- **`reviewer`** — Ordered fallback array (`[primary, fallback1, lastResort]`) checking final diffs; honor any `notes` or `tag` on the active entry
- **`auditor`** — Fresh read-only session retrospective auditor (`isolation: "shared"`)

## Four-Tier Ladder

- **Tier 0 (Trivial):** 1-file edit, typo, small review fix, factual question -> handle directly in-thread.
- **Tier 1 (Standard Code):** Ambiguous multi-file change -> `investigator` explores -> `builder` implements -> `gstack-review`.
- **Tier 2 (UI Change):** Targeted layout/style update -> `builder` implements + captures screenshots -> `visualCritic` checks PNGs -> `gstack-review` -> Doop or `gstack-annotate`.
- **Tier 3 (UI Redesign):** New surface or major overhaul -> `gstack-ux` -> `uiArchitect` mockup -> **pause for user approval** -> `builder` implements + captures screenshots -> `visualCritic` -> `gstack-review`.

## Delegation, Skepticism & Gates

- **Reuse vs. cold review:** Reuse existing worker threads (`t3_thread_send`) when iterating on the same task, Doop canvas, or branch. Spawn a **fresh** `delegate_task` only for independent/cold reviews (`visualCritic`, `reviewer`, `auditor`) and re-checks.
- **Thread references:** Always cite delegated threads by their verbatim `link`.
- **Reviewer notes & anti-overbuilding skepticism:** Apply any `notes` on the selected `reviewer` entry—verify every finding against actual files and requirements, accepting concrete bugs/security flaws/broken invariants while discarding speculative abstractions and unrequested bloat. Include any `tag` verbatim in output if a fallback entry is used.
- **Annotation routing:** Use native Doop comments only when the repo configures Doop (e.g., `.doop/config.json`) AND the frame is freshly updated for the current iteration. Otherwise wrap screenshots or HTML via `gstack-annotate` and render with `html_preview` -> `html_render`.
- **Human gates:** Pause only for Tier 3 UI mockup approval and before irreversible external actions (push, PR creation/merge, issue filing, or destructive deletes).
- **Skill hygiene:** Use `gstack-plan`, `gstack-ux`, `gstack-ui`, `gstack-review`, `gstack-github`, `gstack-improve`, and `gstack-setup` for matching workflows. Suggest `gstack-improve` after a session only when real friction tripped (`compactions >= 1`, `>= 2` review/visual rounds, or repeated tool failures).
