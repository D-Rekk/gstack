---
name: gstack-ux
description: "Critique interaction patterns, information hierarchy, responsive behavior, accessibility, and native microcopy before UI mockups or code."
---

# gstack UX (Pre-Pixel Critique & Copy)

Run before Tier 3 UI mockups (or standalone for pure UX/copy passes) so one coherent interaction model settles before pixels or CSS are written.

## Review Criteria

- **Single decisive pattern:** Never leave two overlapping mechanisms (e.g., an inline action plus a redundant fallback modal) when one idiomatic pattern works. Pick one winner and state what to drop and why.
- **Visual hierarchy & legibility:** Clear focal point, restrained grouping, spacing rhythm, and `>= 12px` body/UI control legibility floor.
- **Responsive bounds:** Check standard (`1440×900`), wide (`2800×900`), and compact/popup target widths for overflow, clipping, truncation, and pointer targets.
- **Accessibility:** WCAG contrast (`4.5:1` text, `3:1` UI components), full keyboard navigation and visible focus rings, ARIA roles/labels, `forced-colors`, and `prefers-reduced-motion`.
- **Light/dark token states:** Keep hover, active, disabled, focus, and semantic status tokens distinct across light and dark appearances.

## Native Microcopy Grounding

- Check repo `GLOSSARY.md` / `AGENTS.md` and live host-platform terminology before writing copy.
- Use active, concise verb-noun labels (`"Save"`, `"Copy feedback"`, `"Retry"`) and calm error/unavailable states explaining what is unavailable and what the user can do next.

## Output Format

- **Decisive Recommendation** — single chosen pattern + what is dropped.
- **Observed Constraints** — concrete DOM, viewport, contrast, or a11y constraints found in the repo.
- **Concrete Redlines** — up to 5 specific changes before `UI Architect` / `Builder` start.
- **Microcopy Spec** (when copy changes): `Surface | Exact Copy | Action Label | A11y / aria-label | Rationale`
