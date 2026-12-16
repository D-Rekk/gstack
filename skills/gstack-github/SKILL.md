---
name: gstack-github
description: "Draft and file GitHub issues, prepare atomic PRs, check preflight, and attach native GitHub Issue Artifacts and PR Artifacts (2026-12-15 public preview)."
---

# gstack GitHub (Issues, PRs & Native Artifacts)

Single workflow for grounded GitHub issues, clean PR shipping, privacy hygiene, and native GitHub Issue/PR Artifacts.

## Shared Hygiene & Gates

- Resolve target repo (`gh repo view --json nameWithOwner -q .nameWithOwner`) when `--repo` is not explicit.
- **Privacy hygiene:** Cite repo-relative `file:line` paths (`src/foo.ts:12`) or `~/...` paths—never leak local machine usernames (`/Users/<user>/...`, `/home/<user>/...`) or tokens/secrets into issue bodies, PR bodies, or attached artifacts.
- **Confirmation gate:** Always show the drafted issue/PR plan (or destructive branch/merge action) and obtain explicit user approval before mutating GitHub.

## Part A · Issues

1. **Duplicate scan:** Run `gh issue list --repo <owner/repo> --state all --limit 50` plus a keyword `--search` before drafting.
2. **Ground cleanly:** Follow `.github/ISSUE_TEMPLATE/`, `AGENTS.md`, and `GLOSSARY.md`. Keep observed facts separate from unknowns.
3. **Two-step create & Issue Artifacts:**
   - Write the approved body to a temporary Markdown file (`mktemp`), run `gh issue create --body-file <tmp>`, then remove `<tmp>`.
   - Attach bulky logs, plans, repro scripts, or standalone HTML mockups via `gh issue artifact create <N> "<path>#<Name>"` (no parentheses `(...)` in artifact names) rather than huge inline `<details>` blocks; verify with `gh issue artifact list <N>`.
   - Wire `addSubIssue` / `addBlockedBy` GraphQL edges only for true technical dependencies.

## Part B · PRs & Shipping

1. **Preflight & atomic commits:** Verify `gstack-review` checks pass. Commit atomically using `type(scope): subject` (zero AI attribution trailers).
2. **PR body:** Lead with the concise problem statement, then `### Evidence` (exact commands + outcomes; before/after table for UI changes). Push branch and create PR (`gh pr create`) after user confirmation.
3. **Pull Request Artifacts (`2026-12-15` public preview):** Attach commit-bound interactive HTML (e.g., `gstack-annotate --inline` portable feedback bundles), before/after comparisons, performance tables, or review digests directly to the PR's **Artifacts tab** rather than burying walls of markup in PR comments:
   - Check available client first (`gh pr artifact --help` / `gh pr-artifact --help` / GitHub MCP v2.3.0+ tools), then publish via whichever is installed:
     - `gh-pr-artifact`: `gh pr-artifact publish ...`
     - REST API: `gh api -X PUT /repos/{owner}/{repo}/pulls/{pr}/artifacts/{name}` (commit-bound Markdown or HTML)
   - If PR Artifacts preview is disabled or rejected (`404`/`403`) on the repo/org, fall back gracefully to standard PR Markdown `### Evidence` tables and note the fallback once.
4. **Post-merge cleanup:** Confirm CI/checks, merge cleanly (rebase-and-merge when repo conventions specify), sync local default branch, and prune merged branch/worktree.
