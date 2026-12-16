---
name: gstack-improve
description: "Post-session retrospective using gstack-digest and a fresh read-only Auditor to surface evidence-backed, subtract-first harness improvements (proposal-only)."
---

# gstack Improve (Subtract-First Session Audit)

Turn concluded sessions—especially high-friction ones—into up to 5 concrete, evidence-backed improvements. Prioritize **removing** stale rules or wrappers that slowed work over adding new instructions.

## When to Run

- User asks for an audit or retrospective.
- Or suggest once at wrap-up **only** when `gstack-digest` flags real friction (`compactions >= 1`, `toolErrors >= 3`, or `>= 2` visual/review rounds).

## 1. Collect Deterministic Evidence First

1. Run `gstack-digest` (defaults to the latest completed T3C `transcript.jsonl`, skipping active in-progress sessions automatically; use `--list` to inspect recent transcripts, `<path>` for an explicit file, `--exclude <id>`, or `--include-active` for the live session):
   `gstack-digest --json`
2. If child delegate threads (`delegate_task` / `t3_thread_send`) drove part of the friction, inspect their compact activity via `t3_thread_read`.
3. Only read targeted `step_index` slices of `transcript.jsonl` / `transcript_full.jsonl` around `errorSteps`—never load multi-megabyte logs whole.

## 2. Fresh Read-Only Audit (`roles.auditor`)

Dispatch a **fresh** read-only `delegate_task` using **`roles.auditor`** from `~/.config/gstack/models.json` (`isolation: "shared"`) with the `gstack-digest` JSON + targeted snippets to audit four dimensions:
1. **Repo & environment friction:** Missing docs, flaky scripts, broken creds, silent tool errors.
2. **Token & latency hotspots:** Oversized reads, repeated full suites, unnecessary delegate roundtrips.
3. **Preventable errors (with hindsight):** Earliest avoidable cause of retries, failures, or derailments.
4. **Harness & instruction hygiene (subtract first):** Challenge weak/slowing rules in `~/.config/gstack/models.json`, plugin `AGENTS.md`/skills, or repo docs before proposing any additions. Prefer deterministic scripts/tests over prose warnings.

## 3. Strictly Proposal-Only Report

Do NOT modify `AGENTS.md`, skills, or repo files automatically. Report concisely:
- 1–2 sentence session summary (digest counts + audited scope)
- Findings grouped by the 4 dimensions (skip empty dimensions in 1 line)
- **Top improvements (max 5):** labeled `[Remove]`, `[Fix]`, or `[Add]`, naming exact target file, concrete change, and one lightweight verification check—then ask which to apply.
