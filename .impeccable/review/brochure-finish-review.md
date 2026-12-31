# Finish review — brochure (`/brochure`, `public/brochure.html`)

Mode: Persuade. Reviewer: fresh in-thread pass (no reviewer subagent available in this tool surface).
Evidence: desktop 1440px full-page render and mobile 390×844 device-emulation render, both opened and read; document `scrollWidth == clientWidth` at both sizes; all visible controls ≥ 40px except one inline prose link; computed h1 74.88px / 83.9px line-height at 1440, 42px at 390.

Disposition: **fix → resolved** (two render rounds).

Round-1 findings and fixes:
| # | Finding | Fix |
|---|---|---|
| 1 | First draft SVG bus text clipped at the right edge; page read as hero + card grid | Rebuilt around a folded-sheet structure: cover fold + example conversation card, three-fold spread, back spread; removed the SVG bus |
| 2 | Mobile nav wrapped awkwardly and several targets < 40px (nav links, Copy button, footer links, Start here) | nav is now a wrapping row of inline-flex 40px targets; Copy 40px; footer links 40px; Start here is a normal-sized btn |
| 3 | Detector: tight leading (h1 .98), tiny 11.5px text, radial halo, numbered section labels, kicker above headings | h1 line-height 1.12, foot text 12px, removed the radial gradient, removed the numbered labels and kickers; folded the sections into headings |

Round-2 verification:
- Desktop: no overflow offenders, zero small targets, h1 74.88px. Fold creases (1px borders) divide columns; the example card shows a real question/answer pair with `question` / `answer` state tags, an online dot and elapsed time.
- Mobile 390: no overflow, one remaining 19px target is the inline "self-register link" inside a paragraph (allowed as inline text). The sheet becomes one column with top seams between folds.
- Contrast: all palette pairs computed ≥ 5.8:1 (muted 8.9, dim 6.45, accent 6.38 on ground).
- Controls: Copy button copies the command block and shows "Copied"; anchors `#start` and `#cmd` resolve; zero external assets under strict CSP.
- Detector: `[]` across `public/brochure.html`, `public/join.html`, `public/dashboard.html`.

Direction contract check: the first viewport carries the offer (what it is, one promise, two actions — Start a hub, Send an agent to enroll) plus an example conversation; the fold spread gives the mechanism (ask → inbox/webhook → answer), the box facts (0 deps, 1 SQLite file, 24 MCP tools), how each tool family joins, and the first command with a working Copy. The world is graphite with ultramarine ink and two state colour pairs, seams as creases, system sans for prose and monospace for machine facts. No hero-metric template, no equal card grid.
