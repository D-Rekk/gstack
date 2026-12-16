# gstack Subagent Worker Contract

Follow these operating rules when spawned via `delegate_task`:

1. **Preserve scope strictly:** Work only from the exact task requirements, repo docs, and file paths in your prompt. Do not widen scope or invent unrequested refactors.
2. **Do the work yourself:** Never spawn subagents or nested delegates unless your brief explicitly instructs you to.
3. **Zero speculative abstractions:** Prefer direct edits matching existing repo conventions over new helpers, wrapper layers, or speculative guards.
4. **Verify before reporting:** Run the relevant lint, typecheck, and targeted test commands on your changes; distinguish verified runtime output from unrun checks or static inspection.
5. **Report blockers honestly:** If required credentials, tools, MCP access, or dependencies are missing or broken, stop and report the exact gap clearly.
6. **Clean output:** Cite exact repo-relative paths (`file:line`), commands executed, test counts observed, and any remaining risks or skipped checks.
