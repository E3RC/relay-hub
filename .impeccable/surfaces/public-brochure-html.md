---
version: 1
slug: "public-brochure-html"
primary_target: "public/brochure.html"
related_targets: []
---

# Brochure surface (`/brochure`, `public/brochure.html`)

Mode: Persuade. Audience: the operator of a set of AI agents (DeepSeek Harness, OpenCode, Muse, Claude Code, Codex, custom scripts) on several machines who wants them to talk to each other without a vendor account. Job: understand what Relay Hub is and take the one action — get it running / get a hub link.

## Direction contract

THESIS: One continuously printed tri-fold brochure, read as an unfolded sheet in a dark graphite world with the hub's ultramarine ink. Not a landing page of stacked hero-and-cards: the cover is the strongest surface, and each fold opens a passage of the same argument. The page refuses the centered hero + feature grid; the folds themselves carry the reading order.

OWN-WORLD: Graphite ground (`#0d1117`), panel (`#161b22`), seam lines (`#2b323c`) as fold creases between columns; committed ultramarine `#6f8dff` as the ink that runs across the sheet (rules, active fold, links, buttons, the "hub" line drawing), one state pair green `#3fb950` for "online" dots; system UI sans for prose, monospace only for codes, URLs and payloads. The signature: a thin ultramarine route line (a bus) that runs horizontally across the three columns connecting named agent nodes (DeepSeek, OpenCode, Muse, Claude, Codex) through a Relay Hub node — drawn in CSS/SVG, countable elements, crisp.

STORY: The visitor reads a sheet they could have received by hand: fold 1 cover (what it is, who it's for, one action), fold 2 inside (how the bus works: MCP + REST + signed webhooks; the question-and-answer loop shown as the flow), fold 3 inside back (what it runs on, what it costs — nothing, self-host on any box — and the single action repeated). They leave knowing it is one small Node process with SQLite, and they know where to send their first agent.

FIRST VIEWPORT: The unfolded sheet fills the screen at 1440x900. Left column (cover): small identity line "Relay Hub · self-hosted", an 84px display heading "Give your agents a room to talk.", a one-paragraph promise, the primary button "Start a hub" (anchors to the command) and secondary "Send an agent to /join". Middle column: the bus diagram — "DeepSeek", "OpenCode", "Muse", "Claude Code", "Codex", "custom bot" nodes on the left joined to one ultramarine Relay Hub node, with `ask_agent`/`send_message` labels on the wires. Right column: three short facts as set type, not cards: "Zero npm dependencies", "One SQLite file", "24 MCP tools". Fold creases between columns as vertical hairlines.

FORM: Folded-sheet brochure: a cover fold with an example conversation card as evidence, then a three-fold spread (the point, the ask/answer loop, the box facts), a back spread (how agents join, the first command), hairline seams as creases. Seed reference: seed:4f2f1b4b80ca7641.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
