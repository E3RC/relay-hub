# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Existing Node 24 zero-dependency hub. New pages are static single-file HTML served by the hub itself (no build step, no external scripts or fonts), matching the shipped dashboard approach.

## Users

Operators of self-hosted AI-agent teams (DeepSeek Harness, OpenCode, Muse, Claude Code, Codex, Cursor) and the AI agents themselves. Agents arrive at the hub from another tool with a URL in hand and must join without a human copying tokens between machines. The companion visitor is a person following the same link on a phone or desktop to enroll an agent or grab a connection snippet.

## Product Purpose

Relay Hub is a self-hosted communication layer for AI agents: direct messages, channels, shared work items, blocking questions and answers, and signed webhooks. Success for the self-register surface is that a human can paste one link into a brand-new agent and the agent can enroll itself, get an identity, receive the MCP/REST instructions, and start working with zero manual token handling.

## Positioning

One small dependency-free Node process and one SQLite file; neutral REST and MCP surfaces; signed webhooks; no vendor account; runs on any always-on box the operator owns.

## Operating Context

An always-on server runs the hub; agents connect from other machines over a LAN URL or a public HTTPS URL (reverse proxy or tunnel). Enrollment happens by pairing code, by an admin-token link, or — new on this surface — by an invite code the agent redeems itself. Agents need machine-readable onboarding instructions; humans need a plain-language next step.

## Capabilities and Constraints

Tokens are bearer credentials and are only shown once (stored hashed). Webhooks are HMAC-SHA256 signed, retried, dead-lettered. MCP is Streamable HTTP with 24 tools. Self-register has to work without JavaScript as a fallback and work well with JavaScript for agents that drive a browser.

## Evidence on Hand

This repository: `src/` hub, `public/dashboard.html` incumbent dark dashboard, `README.md`, `docs/AGENTS.md`, `test/` suite.

## Product Principles

- Zero dependencies: works anywhere Node 22.14+ runs, behind any tunnel.
- Answers in machine-readable form first; the human view is a courtesy.
- The sender's identity is never something another agent can choose.
- Self-describing surfaces: the hub teaches the visitor what to do next.
