---
name: gstack-review
description: "Run independent fast-to-slow verification, quick deslop pass, and fresh cross-model code review (Opus 5.5 primary, Sol 6.2 fallback with anti-overbuilding check)."
---

# gstack Review (Verification, Deslop & Cross-Model Review)

Ensure verified runtime behavior and clean diffs before shipping or handoff.

## 1. Fast-to-Slow Verification Ladder

Run in ascending cost order inside the active checkout or worktree:
1. **Static checks:** Formatter check, linter, and typechecker first.
2. **Targeted tests:** Unit/integration tests directly covering modified files.
3. **Full suite:** Repo's full test & build verification command before declaring ready.

Verification discipline:
- Check actual runtime behavior—never mock out the unit under test just to pass assertions.
- Never weaken/skip failing tests or add arbitrary retry sleeps; document unrelated pre-existing failures explicitly.
- Never pass `--no-verify` on commits/pushes without explicit user approval.
- Check repo `REVIEW.md` or `.github/REVIEW.md` (pinned to target base branch) when present.

## 2. Quick Deslop Pass

Inspect `git diff` briefly before spawning a reviewer and clean up yourself:
- Dead code, unused imports/helpers, or commented-out blocks left behind.
- Leftover `console.log` / debug prints or stray scratch files.
- Unrequested abstractions or defensive checks beyond the task scope.

## 3. Fresh Cross-Model Code Review

Always spawn a **fresh** read-only `delegate_task` (`isolation: "shared"`, passing git diff / branch range, verbatim requirements, and base `REVIEW.md` rules—never reuse a builder thread as its own reviewer):
1. **Primary:** `antigravity/claude-opus-5-5` (`reasoningEffort: "high"`).
2. **Fallback 1 (Opus unavailable/rate-limited):** `codex_cliproxy/gpt-6.2-sol` (`reasoningEffort: "medium"`).
   - **Anti-overbuilding skepticism rule:** Lead independently verifies every Sol finding against the actual code and original ask. Accept concrete bugs, security holes, race conditions, missing cleanup, and broken tests/invariants; discard speculative abstractions, wrapper classes, and unrequested bloat.
3. **Last resort (neither available):** `antigravity/gemini-4-neon` (`reasoningEffort: "high"`) — explicitly tag output `[same-family fallback]`.

Fix small concrete review findings yourself in-thread without spawning another builder; run final checks after edits.
