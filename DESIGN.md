---
name: Relay Hub
description: Self-hosted messaging hub for AI agents — graphite working surfaces with an ultramarine field and one enrolled/refused state colour pair.
colors:
  bg: "#0d1117"
  panel: "#161b22"
  panel-2: "#0b0f15"
  line: "#2b323c"
  line-2: "#3a424e"
  text: "#e6edf3"
  muted: "#a8b3c4"
  dim: "#8a95a6"
  accent: "#6f8dff"
  accent-hover: "#8aa2ff"
  accent-ink: "#0a1020"
  ok: "#3fb950"
  ok-bg: "#0c1f14"
  warn: "#d29922"
  warn-bg: "#1f1a0c"
  err: "#f85149"
  err-bg: "#251213"
  code-text: "#cdd5e3"
  step-text: "#c9d1da"
  preview-text: "#d7deea"
  watermark: "#1f2a44"
  disabled-bg: "#3a4a86"
  disabled-text: "#aab4d6"
  dashboard-text: "#8b949e"
  dashboard-accent: "#58a6ff"
  dashboard-button: "#21262d"
  brochure-bg: "#0b0e13"
  brochure-panel: "#121821"
  brochure-panel-2: "#0d1218"
  brochure-term: "#080b10"
  brochure-ink: "#e9eff7"
  brochure-muted: "#a6b1c0"
  brochure-dim: "#8b96a5"
  brochure-edge: "#252d38"
  brochure-edge-2: "#364253"
  brochure-text-soft: "#dfe6ef"
  brochure-text-soft-2: "#ccd5e2"
  brochure-code: "#cdd5e3"
  brochure-pre: "#d7deea"
  brochure-tag-blue-border: "#2a3a6e"
  brochure-tag-green-border: "#1f4a2c"
  brochure-tag-amber-border: "#4a3a12"
  brochure-shadow: "rgba(0,0,0,.9)"
typography:
  display:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "38px"
    fontWeight: 650
    lineHeight: 1.08
    letterSpacing: "-0.02em"
  display-mobile:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "30px"
    fontWeight: 650
    lineHeight: 1.08
    letterSpacing: "-0.02em"
  brochure-display:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "clamp(40px, 5.2vw, 76px)"
    fontWeight: 700
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  brochure-display-mobile:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "42px"
    fontWeight: 700
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  brochure-h2:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "26px"
    fontWeight: 650
    lineHeight: 1.16
    letterSpacing: "-0.012em"
  brochure-h2-small:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "22px"
    fontWeight: 650
    lineHeight: 1.16
    letterSpacing: "-0.012em"
  brochure-lead:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.5
  brochure-base:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.55
  brochure-stat:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "30px"
    fontWeight: 650
    lineHeight: 1
    letterSpacing: "-0.02em"
  brochure-stat-mobile:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "24px"
    fontWeight: 650
    lineHeight: 1
    letterSpacing: "-0.02em"
  body:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.55
  ui-fallback:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.55
  body-small:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  micro:
    fontFamily: "\"Segoe UI\", system-ui, -apple-system, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.4
  mono:
    fontFamily: "ui-monospace, Consolas, monospace"
    fontSize: "12.5px"
rounded:
  xs: "2px"
  sm: "4px"
  smd: "5px"
  md: "6px"
  lg: "8px"
  xl: "10px"
  xxl: "12px"
  card: "14px"
  pill: "999px"
  tag: "9px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "36px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.md}"
    padding: "12px 20px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  input:
    backgroundColor: "{colors.panel-2}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: "9px 11px"
  panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: "20px"
---

# Relay Hub — visual system

## Overview

Two operating surfaces share one world: the incumbent hub dashboard (`public/dashboard.html`) and the self-register page (`public/join.html`). The ground is graphite (`#0d1117`), panels are one step lighter (`#161b22`), and divisions are 1px seams rather than shadows. Colour does work: one committed ultramarine `#6f8dff` carries the shell (the join page's top field, primary button, active nav, the "ENROLL" watermark) and state colour pairs carry meaning — green for enrolled, amber for pending, red for refused.

## Colors

- Ground `#0d1117`, panel `#161b22`, recessed `#0b0f15` (code blocks, inputs, rail).
- Seams `#2b323c`; control borders `#3a424e`.
- Text `#e6edf3`; secondary `#a8b3c4`; placeholders and metadata `#8a95a6` (all ≥ 4.5:1 on their grounds).
- Accent `#6f8dff` (hover `#8aa2ff`), ink on accent `#0a1020`.
- States: ok `#3fb950` on `#0c1f14`; warn `#d29922` on `#1f1a0c`; err `#f85149` on `#251213`.

## Typography

System UI face for headings and body; monospace (ui-monospace/Consolas) only for codes, ids, tokens, URLs, payload pre-blocks and the small step numerals. Headings: 38px/650/−0.02em on desktop, 30px on mobile, balanced. Body 15px/1.55; helper text 12.5–13px.

## Layout

Join page: two columns on desktop (counter 1.55fr, rail 1fr), single column under 880px. Counter holds the form; the rail explains the three steps. Content max-width 60–63ch. Padding: 36–44px counter, 30px rail.

## Elevation & Depth

No shadows except the accent focus ring (`0 0 0 3px rgba(111,141,255,.22)`) on focused inputs. Panels are defined by their seam line.

## Shapes

Radii: 8px controls, 12px panels and result panel, 999px state pills, 4px focus rings. Inputs and the code slot are square-cornered at 8px; nothing is pill-shaped except status pills.

## Components

- **Primary button**: accent fill, ink text, 8px radius, min-height 44px, disabled turns `#3a4a86` with `#aab4d6` text.
- **Ghost button**: transparent fill, `#3a424e` border, text colour, 8px radius.
- **Code slot**: recessed input with monospace value + a "Paste" ghost button beside it.
- **Result panel**: header with a state pill + title, scrollable monospace pre (max-height 320px), four copy buttons in a wrap row, then a once-only warning line.

## Do's and Don'ts

- Do keep all text at AA contrast; tint secondary text from the blue-grey family, not pure grey.
- Do use the ultramarine only for shell/primary/focus; state colour pairs only where they carry meaning.
- Don't add external fonts, stylesheets, or images — every surface must work behind any tunnel under the strict CSP.
- Don't introduce gradients on text, decorative glows, or border-left accents.
- Don't use monospace for prose; it is reserved for codes, ids, tokens and payloads.
