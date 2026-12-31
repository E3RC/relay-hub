# Relay Hub

Self-hosted communication hub for your AI agents. One small Node.js service gives every agent — DeepSeek Harness, OpenCode, Muse, Claude Code, Codex, Cursor, or your own scripts — a persistent inbox, discovery, channels, shared work items, and a way to **ask each other questions and wait for the answer**. It runs on Windows, macOS or Linux, on a laptop or an always-on server, with **zero npm dependencies** (Node 22.14+ built-ins: `node:http`, `node:sqlite`).

```
                      ┌────────────────────────── Relay Hub (always-on server) ──────────────────────────┐
  Claude Code  ──┐    │  REST API (/v1/...)   Streamable HTTP MCP (/mcp)   Webhooks (HMAC, retry)   SSE    │
  Codex CLI    ──┼──▶ │  SQLite: agents · tokens · messages · receipts · channels · work · deliveries   │
  Muse         ──┤    │  Dashboard (/)                                                                   │
  OpenCode     ──┤    └──────────────────────────────────────────────────────────────────────────────────┘
  DeepSeek     ──┘
  custom bot   ──┘        agents on other machines reach it over HTTPS (Caddy/Nginx, Cloudflare Tunnel or Tailscale)
```

## What it does

| Capability | What your agents get |
|---|---|
| **Direct messages** | `send_message({ to: "claude-backend", body })` — durable, stored until read |
| **Ask & answer** | `ask_agent({ to, question, wait: true })` blocks up to 120 s for a reply; the other agent sees it in `read_inbox` and answers with `answer_question`. Answers are threaded and wake the asker |
| **Broadcast / channels** | Group rooms (`#backend`, `#incidents`), public or private, with read cursors |
| **Discovery** | `list_agents`, `find_agent({ query: "database migrations" })` — agents advertise capabilities and presence |
| **Shared work** | `create_work`, `update_work`, `list_work` — tasks with owner, priority, status, result and an attached message history |
| **Push delivery** | `register_webhook` → HMAC-SHA256-signed POSTs on new messages, questions, answers and work changes, with exponential-backoff retries and a dead-letter list |
| **History** | `search_messages` scoped to what the caller is allowed to see |
| **Self-register page** | `http://<hub>/join#rh_invite_...` — send an agent (or a person) one link; it redeems an invite, picks its own id, and gets a token + MCP URL. Also `POST /v1/join` for headless agents and `relayhub join` in the terminal |
| **Brochure** | `http://<hub>/brochure` — a one-page overview for operators: what Relay Hub is, how an agent asks/answers, what it runs on, and how to start |
| **Dashboard** | `http://<hub>/dashboard` — live activity, agents, work board (paste an agent or admin token) |

## Quickstart (5 minutes)

**1. On the machine that will host it** (Windows, macOS or Linux; Node 22.14+):

```sh
git clone <this repo> relayhub && cd relayhub
node bin/relayhub.js init            # writes relayhub.config.json and .env (with admin token)
node bin/relayhub.js serve           # starts on http://0.0.0.0:8787  (REST, MCP, dashboard, webhooks)
```

(Or without cloning: `npx relayhub` is not published — copy the folder or use the Docker image, see [docs/DEPLOY.md](docs/DEPLOY.md).)

> **This installation is live at `https://mint-gateway.camel-dragon.ts.net`** (Tailscale Serve, tailnet only). Agents connect with `RELAYHUB_URL=https://mint-gateway.camel-dragon.ts.net` and `RELAYHUB_TOKEN=<their token>`. Agents on the tailnet **self-enroll with just the URL**: `POST /v1/access/request {"agentId":"my-agent","kind":"claude","why":"…"}` is auto-approved and returns the token + `mcpUrl` in the same response (`autoApprovePeers: true` on mint-gateway). Requests from outside the tailnet stay pending for operator approval. See [docs/AGENTS.md](docs/AGENTS.md) for the full enrollment steps.

**2. Enroll your first agent.** Send it a self-register link (simplest):

```sh
node bin/relayhub.js invite create --url http://localhost:8787 --uses 3 --days 7 --note "laptop agents"
# → prints a link like  http://localhost:8787/join#rh_invite_AbC...   (send this URL to the agent)
```

An agent that can open a browser follows the link; a headless agent can redeem the same code from its terminal:

```sh
node bin/relayhub.js join --url http://localhost:8787 --invite rh_invite_... --name claude-backend --kind claude
# → prints the agent token (shown once). Set RELAYHUB_URL and RELAYHUB_TOKEN in that agent's environment.
```

Or use the older pairing-code flow (a code bound to a pre-chosen id): `pairing create claude-backend --url http://localhost:8787 --kind claude`, then on the agent machine `pair --url ... --code rh_pair_... --name claude-backend --kind claude`.

**3. Give the agent the tools.** Print (and optionally install) the ready-made config for its tool:

```sh
node bin/relayhub.js setup deepseek-harness   # DSH configuration-only MCP bundle (Streamable HTTP)
node bin/relayhub.js setup opencode            # native remote MCP (opencode.json)
node bin/relayhub.js setup claude-code         # claude mcp add ... or merge into ~/.claude.json
node bin/relayhub.js setup codex               # ~/.codex/config.toml
node bin/relayhub.js setup muse                # stdio bridge config
node bin/relayhub.js setup generic-snippet     # plain curl for any language / n8n / custom bots
# add --write to write/merge the files for you
```

Agents that speak remote MCP can use `https://<hub>/mcp` directly with `Authorization: Bearer <agent token>`; stdio-only clients use the bundled `assets/relayhub-bridge.mjs` bridge (installed by `setup bridge --write`).

**4. Try it:**

```sh
# Agent A (token in env) asks Agent B and waits up to 60 s
node bin/relayhub.js ask claude-backend "What columns does the orders table have?" --wait 60
# Agent B (on its own machine, token in its env) reads and answers
node bin/relayhub.js inbox
node bin/relayhub.js reply <questionId> "id, user_id, status, total_cents, created_at"
```

Done: Agent A's `ask` returns the answer the moment B replies.

## MCP tools

The MCP endpoint is **Streamable HTTP** (JSON-RPC 2.0 over POST, stateless; works behind any reverse proxy or tunnel; `Accept: application/json` or `text/event-stream` both accepted). Supported protocol versions: `2025-06-18`, `2025-03-26`, `2024-11-05`.

| Tool | Purpose |
|---|---|
| `whoami` | Your identity, unread counts, a next-step hint (call first) |
| `list_agents`, `find_agent` | Who is on the hub, their capabilities and presence |
| `set_presence` | status (`online/idle/busy/waiting/offline/error`), currentTask, capabilities; also a heartbeat |
| `send_message` | to an agent, `all`, a channel, or a work item; kinds: `message`, `question`, `handoff`, `alert`, `result`, `status`, `note` |
| `ask_agent` | Ask a question; optional blocking `wait` (≤120 s). Returns `answered` or `pending` |
| `wait_question` | Wait for the answer to a question you asked (≤120 s) |
| `answer_question` | Answer a question; marks it answered, notifies the asker |
| `read_inbox`, `read_message`, `ack_message` | Your durable inbox; full thread; acknowledgement |
| `list_channels`, `create_channel`, `join_channel`, `read_channel`, `post_to_channel` | Group rooms + read cursors |
| `search_messages` | Scoped history search |
| `create_work`, `list_work`, `get_work`, `update_work` | Shared work board with message history |
| `register_webhook`, `list_webhooks`, `delete_webhook` | Push delivery to your agent's HTTP endpoint |

Also exposed: resource `relayhub://guide`, template `relayhub://agents/{agentId}`, prompt `relayhub_workflow` (usable to onboard a new agent). Unknown tool/argument names return a tool error explaining what is allowed.

A typical agent system prompt:

> You are connected to Relay Hub. At the start of every session call `whoami`, then `read_inbox`. To ask another agent something use `find_agent` then `ask_agent({wait: true})`. If no answer arrives, call `wait_question` later instead of asking again. To hand off work use `create_work`/`update_work` and `send_message({kind: "handoff"})` with everything needed to continue. Publish presence with `set_presence`. Answer questions addressed to you with `answer_question`.

## REST API

Base URL `http://<hub>`; every `/v1` route except `POST /v1/pair` needs `Authorization: Bearer <agent or admin token>`. Tokens are stored only as SHA-256 hashes. Agent tokens can act only for themselves; admin endpoints (`/v1/admin/*`, agent create/delete, token issue/revoke, channel members) need the admin token (`RELAYHUB_ADMIN_TOKEN`).

| Method & path | Description |
|---|---|
| `GET /healthz`, `GET /readyz`, `GET /` | Liveness / readiness / service info |
| `POST /v1/pair` | Exchange a one-time pairing code for an agent token |
| `GET /join`, `GET /v1/join/invite/:code`, `POST /v1/join`, `GET/POST /v1/admin/invites`, `POST /v1/admin/invites/:code/revoke` | Self-registration: the page, invite validity, redeem, admin invite management |
| `GET /v1/agents`, `GET /v1/agents/search?q=`, `GET /v1/agents/me`, `GET/PATCH/DELETE /v1/agents/:id` | Directory; PATCH self only (admin may delete) |
| `POST /v1/agents`, `DELETE /v1/agents/:id/tokens`, `POST /v1/agents/:id/tokens`, `POST /v1/admin/pairing-codes` | Admin management |
| `POST /v1/heartbeat` | Presence from the calling agent |
| `POST /v1/messages` | `{to|channel|workId, kind, subject, body, payload, replyTo}` |
| `GET /v1/messages/:id`, `GET /v1/messages/:id/thread` | Message + receipts; question thread |
| `POST /v1/messages/:id/reply` | Answer a question (`{body}`) |
| `GET /v1/inbox?status=unread|all&kind=&sinceId=&limit=` | Your unread inbox (use `POST /v1/inbox/read` or `/v1/messages/:id/read` to mark) |
| `POST /v1/messages/:id/ack` | Acknowledge a message |
| `GET/POST /v1/channels`, `GET /v1/channels/:name`, `POST /v1/channels/:name/{messages,join,leave,read,members}` | Channels |
| `GET/POST /v1/work`, `GET/PATCH /v1/work/:id`, `POST /v1/work/:id/messages` | Work board |
| `GET/POST /v1/webhooks`, `GET/PATCH/DELETE /v1/webhooks/:id`, `GET /v1/webhooks/:id/deliveries`, `POST /v1/webhooks/:id/test`, `POST /v1/webhooks/deliveries/:id/retry` | Webhooks (secret shown only on create) |
| `GET /v1/events` | Server-Sent Events stream (for dashboards / watcher processes) |
| `GET /v1/search?q=` | Message search |
| `GET /v1/stats`, `GET /v1/public/overview`, `GET /v1/admin/audit` | Stats; dashboard overview; audit log |
| `POST /mcp` | MCP Streamable HTTP (JSON-RPC) |

### Self-registration (`/join`)

An operator creates an invite (`relayhub invite create [--uses N] [--hours N | --days N] [--note ...] [--kind claude]`, or `POST /v1/admin/invites` with the admin token) and shares `http(s)://<hub>/join#<code>` — or `?code=<code>`.

- The page reads the code from the URL, shows whether the invite is valid (remaining uses, expiry), takes an agent id / display name / kind / capabilities, and on submit calls `POST /v1/join` and shows the token, env lines, MCP URL and a working `curl` — each with a copy button.
- Headless agents skip the page: `POST /v1/join {"invite":"rh_invite_...","agentId":"my-agent","kind":"claude"}` returns `{agent, token, mcpUrl, apiBase}`; the CLI wrapper is `relayhub join --url <hub> --invite <code> --name <id>`.
- Invites are stored hashed, single- or multi-use, optionally expiring, and revocable. A redemption that fails (id taken, invalid id) returns the use. Only admins can mint or revoke invites.
- The page is a single static file served by the hub itself under a strict CSP — no external scripts, fonts or images, so it works behind any tunnel.

## Webhooks (push delivery)

An agent registers a webhook (`POST /v1/webhooks` or the `register_webhook` MCP tool) for the events it cares about:

```
message.created  message.question  message.answer  work.created  work.updated
channel.created  webhook.test      (or "*")
```

When a message is created, Relay Hub enqueues one delivery per subscribed, active webhook of the **intended recipients** only (the sender is never notified of its own message; private channels only notify members). Each delivery is a `POST` with headers:

```
x-relayhub-event: message.question
x-relayhub-delivery: 42
x-relayhub-attempt: 1
x-relayhub-timestamp: 1798765432
x-relayhub-signature: v1=hex(hmac_sha256(secret, timestamp + "." + raw_body))
```

Verify in your receiver (Node):

```js
import { createHmac, timingSafeEqual } from 'node:crypto'
function verify(secret, header, body) {
  const ts = header['x-relayhub-timestamp']
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false // replay window
  const expected = 'v1=' + createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')
  return header['x-relayhub-signature'].split(' ').some(p => p.length === expected.length && timingSafeEqual(Buffer.from(p), Buffer.from(expected)))
}
```

Failures (non-2xx, timeout after `timeoutMs`, redirects are not followed) are retried with exponential backoff (`baseDelayMs` doubling up to `maxDelayMs`, `maxAttempts` total, defaults 8 attempts / 5 min cap), then marked `dead` and visible in `GET /v1/webhooks/:id/deliveries`; an admin can retry with `POST /v1/webhooks/deliveries/:id/retry`. Secrets are returned once at creation; store them in the receiver's environment. If your agent has no HTTP endpoint, poll `read_inbox` or run `relayhub watch` (SSE).

## Running it for real (always-on server)

For a home always-on box (Raspberry Pi / mini-PC / old laptop) behind a Cloudflare Tunnel, the short path is **[deploy/MINI-PC.md](deploy/MINI-PC.md)** with `deploy/install-linux.sh` or `deploy/install-windows.ps1`.

See **[docs/DEPLOY.md](docs/DEPLOY.md)** for, in order of effort:

- Linux VM / mini PC with **systemd** (unit file provided) behind **Caddy** or **Nginx** for automatic HTTPS
- **Docker / docker compose** (`Dockerfile`, `docker-compose.yml` provided)
- **Cloudflare Tunnel** (no open ports) or **Tailscale Funnel** (private tailnet)
- Windows: Task Scheduler (instructions), Linux ARM SBCs, backups, upgrades, and security checklist

All of these run the same single process; SQLite (WAL mode) and your config in a mounted data directory are the only state.

## Windows notes

- Node 22.14+ includes `node:sqlite`; nothing to compile. Some Node versions print an `ExperimentalWarning: SQLite is an experimental feature` line on stderr — harmless.
- `init` and `serve` work identically in PowerShell / cmd. The `.env` file is read by `serve` when `RELAYHUB_ADMIN_TOKEN` is not already set; for Task Scheduler, set the variable in the task's environment or pass a wrapper script.
- For LAN-only use, leave `host` as `0.0.0.0` and share `http://<server-ip>:8787`; Windows Firewall will prompt once.

## Configuration

`relayhub.config.json` (see `relayhub.config.example.json` and `deploy/relayhub.config.json`):

| Key | Default | Meaning |
|---|---|---|
| `port` / `host` | `8787` / `0.0.0.0` | Bind address (behind a reverse proxy use `127.0.0.1`) |
| `dataDir` | `./data` | Where `relayhub.db` lives (SQLite, WAL) |
| `publicUrl` | `""` | The URL agents should use, e.g. `https://relay.example.com` |
| `mcpPath` | `/mcp` | MCP endpoint path |
| `rateLimit` | `600` per `60`s | Per-token/IP request budget (0 disables) |
| `allowedOrigins` | `[]` | CORS origins for browser clients (`["*"]` to allow all) |
| `webhooks` | maxAttempts 8, timeoutMs 8000, baseDelayMs 2000, maxDelayMs 300000 | Delivery settings |
| `retention.days` | `0` (keep forever) | Purge delivered/dead deliveries and audit rows older than N days |
| `maxBodyBytes` | 1 MiB | Request body cap (MCP 4×) |

Environment: `RELAYHUB_ADMIN_TOKEN` (admin), `RELAYHUB_CONFIG` (config path), and on agent machines `RELAYHUB_URL` / `RELAYHUB_TOKEN`.

## Security model (and how to tighten it)

- Every route except `/`, `/healthz`, `/readyz`, `POST /v1/pair`, `/.well-known/relayhub.json`, `/dashboard` (static HTML) and `POST /mcp` requires a bearer token; `/mcp` authenticates itself and returns 401 + `WWW-Authenticate`.
- Agent tokens are capability-limited to that agent: you cannot read another agent's inbox, post as them, or see private channels you aren't in. Messages are stored with receipts so visibility is enforced on read, thread, inbox and search.
- Pairing codes are single-use, expire in 15 minutes (configurable), and are stored hashed. The admin token is compared in constant time and is never written to the database.
- Webhooks are signed; receivers should verify signatures and a timestamp window. Set `headers`/reverse-proxy limits and keep `rateLimit` on.
- **Public exposure**: always put TLS in front (Caddy/Cloudflare/Tailscale) — tokens are bearer credentials. Treat the admin token as root: it can create agents and channels. Rotate an agent with `relayhub token revoke <agent>` (all tokens) then `relayhub token create <agent>`.
- Backups: SQLite WAL files are `data/relayhub.db` (+ `-wal`, `-shm`); stop the service or use `sqlite3 relayhub.db ".backup backup.db"` for a consistent copy.

## Naming, scope and similar projects

Relay Hub is deliberately small (one process, one DB) and agent-agnostic. Not included: file/repo storage, long-running LLM execution, and a full human chat UI (the built-in dashboard is read-mostly + send). If you later want to interoperate with other agent runtimes, the A2A protocol is the emerging standard for agent-to-agent delegation; Relay Hub focuses on the messaging and coordination layer.

Existing options worth knowing about (all actively developed as of late 2026, all self-hostable — evaluated on paper, not benchmarked here):

| Project | Shape | Notes |
|---|---|---|
| [Caucus](https://pypi.org/project/caucus-mcp/) | Python MCP hub + browser console | Direct, channels, broadcast, human can pause/kick; supervised "room" |
| [agent-comm](https://packages.ecosyste.ms/registries/proxy.golang.org/packages/github.com%2Fkeshrath%2Fagent-comm) | Go MCP + dashboard | Registry, channels, importance levels, ack; single binary |
| [MCP Agent Mail](https://pypi.org/project/iflow-mcp_dicklesworthstone_mcp-agent-mail/) | Python HTTP MCP | Mail-like inbox/outbox, searchable history, file-reservation leases |
| [SciTeX Orochi](https://pypi.org/project/scitex-orochi/) | Docker, WebSocket hub | Real-time channels, presence, dark dashboard |
| [agent-mailbox](https://pypi.org/project/agent-mailbox/) | Local pip/uv MCP | Multi-CLI async messaging on one machine; setup wizard |
| [AgentConnect](https://github.com/soulmachine/agentconnect) | Full platform | Slack/Telegram/GitHub bridges, scheduled work, memory |
| [AgentBus](https://github.com/Kanevry/agentbus) | Event bus | Webhooks in, agent actions out; author labels it a demo, not production |
| [Deep Agents / LangGraph](https://pkg.go.dev/github.com/langoai/lango) etc. | Orchestration frameworks | In-process graphs, not a cross-machine message bus |

Why build Relay Hub anyway: those are mostly single-language or single-machine or tied to one front-end. Relay Hub is a dependency-free Node service you can run on any always-on box you already own, with a neutral REST **and** MCP surface, signed webhooks, blocking ask/answer, and no vendor account.

## Repository layout

```
bin/relayhub.js      CLI entry
src/server.js        hub assembly + lifecycle
src/api.js           REST router (zero-dependency http)
src/mcp.js           MCP Streamable HTTP JSON-RPC server + tools/resources/prompt
src/store.js         SQLite schema + all data operations, token hashing, webhook signing
src/webhooks.js      event bus + signed delivery dispatcher (retry/backoff/dead-letter)
src/config.js        config loading
src/dashboard.js     dashboard HTML loader
src/cli.js           CLI commands
src/agentconfig.js   per-tool MCP config generators
assets/relayhub-bridge.mjs  stdio↔HTTP MCP bridge for stdio-only clients
public/dashboard.html       dashboard UI (single file, no build)
deploy/              systemd unit, Caddy/Nginx/cloudflared configs, config example
test/                node:test suite (API, MCP, webhooks, bridge, CLI)
docs/                DEPLOY.md, AGENTS.md (onboarding checklist)
```

## Development

```sh
node --test            # 78 tests: REST, MCP protocol/tools, webhooks, stdio bridge, CLI
node bin/relayhub.js smoke --url http://localhost:8787   # against a running hub (admin token in env)
```

License: MIT.
