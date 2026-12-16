---
name: gstack-ui
description: "Execute Tier 2/3 visual changes: UX-first mockups on Doop or gstack-annotate, Builder implementation, screenshot capture routing, and Cold Visual Critic verification."
---

# gstack UI (Design -> Build -> Cold Visual Check)

Orchestrate UI changes (`Tier 2`) and full redesigns (`Tier 3`) without visual bloat or duplicate annotation chrome. Resolve all targets from `~/.config/gstack/models.json`.

## 1. Tier 3 Design Gate (Skip to Step 2 for Tier 2 tweaks)

1. Run `gstack-ux` first to settle flows, hierarchy, a11y, and microcopy.
2. Dispatch **`roles.uiArchitect`** (`isolation: "shared"`) with verbatim requirements + repo tokens/constraints:
   - If the repo uses Doop (e.g., `.doop/config.json`) AND Doop MCP is active, prototype on Doop and include an 8-section design recipe (`layout`, `tokens`, `typography`, `spacing`, `components`, `states`, `a11y`, `non-goals`).
   - Otherwise have `UI Architect` output a self-contained HTML mockup + recipe, wrap via `gstack-annotate --frame "Mockup=/abs/path.html"`, and render with `html_preview` -> `html_render`.
3. **Single user approval pause:** Reuse the `UI Architect` child thread via `t3_thread_send` for mockup edits until approved.

## 2. Build (`roles.builder`)

Dispatch **`roles.builder`** (`isolation: "worktree"` for isolated/parallel tracks) with verbatim requirements, live host CSS custom properties/computed bounds when applicable, and the approved mockup/recipe (`templates/worker.md`).

## 3. Zero-Dep Screenshot Capture Routing

Use the lightest tool that captures exact states cleanly (never call T3C `preview_*` unasked):
1. **Repo capture script first** (e.g., `bun tests/browser/capture.mjs`) when present—preserves repo presets, extension reload, and state cleanup.
2. **System Chrome 1-liner** for standalone HTML or local URLs:
   `google-chrome --headless=new --window-size=1440,900 --screenshot=/tmp/shot.png <url>` (macOS: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`).
3. **Existing host tools** when needed: `agent-browser` (unpacked `--extension` / dark-light emulation), `chrome-use` (signed-in browser sessions), OS `screencapture`/`grim` (native desktop windows), or T3C `preview_snapshot(save: true)` *only* when the user explicitly requests browser interaction.

## 4. Cold Visual Critic (`roles.visualCritic`)

Dispatch a **fresh** `delegate_task` to **`roles.visualCritic`** (`isolation: "shared"`, capped at `maxRounds` from `models.json`) with ONLY the spec + absolute `.png` screenshot paths (never pre-seeded excuses). Fix concrete layout/contrast/clipping defects via `Builder` (`t3_thread_send`) and re-verify once if needed.

## 5. Present Visual Feedback Surface

- **Doop active & freshly updated:** Point the user to the updated Doop frame for comments (do not duplicate annotation chrome inside Doop).
- **No Doop or Doop frame is stale:** Run `gstack-annotate` on the captured PNG/HTML frames (paired `"Label=/abs/dark.png|/abs/light.png"` for theme toggle, multiple `--frame` flags for viewports/pages, or `--compare <before> <after>` with `--before-label`/`--after-label` for Before/After wipe diffs with per-side annotations) -> verify with `html_preview` -> present with `html_render`.
- **Code check:** Run `gstack-review` before shipping.
