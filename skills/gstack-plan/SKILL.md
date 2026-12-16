---
name: gstack-plan
description: "Interrogate ambiguous requirements, explore trade-offs, and lock a crisp task breakdown before coding via branch-by-branch questioning."
---

# gstack Plan (Requirements Interrogation)

Use when requirements are ambiguous, underspecified, or involve non-trivial architectural/product decisions before dispatching builders.

## Workflow

1. **Inspect codebase facts first:** Never ask the user about things answerable from repo files (`AGENTS.md`, `GLOSSARY.md`, schemas, existing tests, `git log`). Run quick targeted lookups—or dispatch `roles.investigator` from `~/.config/gstack/models.json` (`isolation: "shared"`) for broad read-only exploration—before questioning.
2. **Walk the decision tree branch by branch:** Resolve dependencies between questions in logical order rather than dumping a laundry list.
3. **Phrase questions for `"yes"` confirmation:** Format each question with a concrete recommendation so `"yes"` or a short number accepts cleanly:
   - `❓ **Q# — <Topic>:** <Concise question?>`
   - `➡️ <Recommended default and brief rationale>`
4. **Visualize non-obvious trade-offs when helpful:** Use `html_preview` -> `html_render` (clean HTML, zero `vh` units, T3C `:root` tokens) instead of vague prose when a UI flow or comparison is unclear.
5. **Stop once shared understanding is locked:** Summarize agreed scope, non-goals, tier (`Tier 0–3`), worktree strategy, and ordered execution steps—then execute (or hand into build).
