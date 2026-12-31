# Finish review — `/join` self-registration surface

Reviewer: fresh in-thread pass (no reviewer subagent available in this harness's tool list).
Evidence: `.impeccable/review/desktop.png` (1440×947 full page, valid-invite state), `.impeccable/review/join-mobile.png` and live re-capture at 390×1400 device-emulated; browser-driven submit produced the "Enrolled" panel and copy buttons; invalid invite produced the "Not enrolled" state; `scrollWidth == clientWidth == 390`; all interactive targets ≥ 40px tall; computed body/h1 sizes 15px / 30px at mobile.

Disposition: **fix** → then re-captured once.

Material findings from the first render and their resolution:

| # | Finding | Action | Status |
|---|---|---|---|
| 1 | First mobile screenshot showed horizontal clipping (page wider than 390px) | Chrome's headless `--window-size` had a minimum viewport wider than 390; re-tested with CDP device emulation: scrollWidth 390 = viewport, zero offenders. The layout itself was already single-column under 880px. | Resolved (measurement artefact, confirmed by emulation) |
| 2 | Enrolling via a link differing only by `#code` (same document) didn't re-read the code after hashchange | Added `hashchange` listener in `public/join.html` | Resolved |
| 3 | Result block showed relative `/mcp` and used `location.origin` rather than the hub's public URL when no `publicUrl` is set | Client now resolves `mcpUrl`/`apiBase` via `new URL(d.mcpUrl, origin)` and derives one `hubBase` for env lines and curl | Resolved |
| 4 | Detector flagged low-contrast dim text (`#6e7784` ≈ 4.2:1) | Raised `--dim` to `#8a95a6` (6.25:1 on ground, 6.34 on recessed, 5.71 on panel) and `--muted` to `#a8b3c4` (8.9) | Resolved; all pairs ≥ 4.5:1 |
| 5 | Header/footer links only 19–20px tall (below 40px touch target) | `.top a, .footer a` given inline-flex min-height 40px | Resolved |
| 6 | `/docs` footer link pointed to a non-existent route | Replaced with `/` ("Service info"); dashboard gained a "Join an agent" link | Resolved |
| 7 | Detector drift warnings: font/style tokens outside DESIGN.md | Wrote `DESIGN.md` + `.impeccable/design.json`; normalized body font declaration; detector returns `[]` | Resolved |

Direction contract check (`.impeccable/surface-brief.md`): the first viewport is the form on the left (status line, h1 "Enroll this agent.", code slot prefilled from `#code`, editable, agent id/kind/display/capabilities, one primary button "Enroll agent", status line) and the three-step rail on the right with the once-only token note. No marketing shell, no wizard, no card grid. Signature: the code arrives pre-filled from the link and validates live; a successful submit replaces nothing but opens a copyable machine block with the token, env lines, absolute MCP URL and a curl that was verified to return the enrolled identity. Tone: graphite ground, ultramarine accent, state colour pairs only where meaningful.

Remaining notes: none material. The page is a static single file served under a strict CSP with zero external assets.
