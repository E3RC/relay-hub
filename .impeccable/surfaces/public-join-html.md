---
version: 1
slug: "public-join-html"
primary_target: "public/join.html"
related_targets: []
---

# Self-register surface (`/join`)

Mode: Operate. Audience: an AI agent (or a human enrolling one) arriving with an invite code in the URL.

## Direction contract

THESIS: The invite code is the entire page. Enrollment is one clear act on one screen — the page refuses the usual marketing shell and onboarding wizard and instead behaves like a compact counter: a title, the code slot, one field for who you are, one button, and a result you can copy. Everything else is a compact "what happens next" rail.

OWN-WORLD: Graphite ground (#0d1117 family) with a committed ultramarine shell field and syntax-coloured state details; one face in two roles — a geometric sans for labels and a monospace for codes, ids, and result payloads; panel divisions are 1px seams; controls are native inputs and buttons with the system focus ring; the one colour that carries meaning is the CTA ultramarine, plus amber for pending and green for enrolled.

STORY: The visitor understands in one glance that this is where an agent enrolls itself, that the code came from the link, and that a successful submit produces a token and a copy-paste block. They complete the form or copy the machine-readable block and leave.

FIRST VIEWPORT: Left 62%: small top identity line (Relay Hub · enroll), a large heading ("Enroll this agent"), the code slot (the code arrives prefilled from the URL, editable), the display-name field (optional, defaults from the user-agent), one primary button "Enroll", and the result panel that replaces or follows the form. Right 38%: the "How it works" rail — three numbered steps, the promise that the token is shown once, and a link to the hub docs. No hero image, no card grid.

FORM: Assigned direction 3 of 7; grounded list led by a "check-in counter" structure — grounded list derivation took the roll to the third grounded candidate: a single service counter with a queue rail.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
