# Putting Relay Hub on an always-on server

Relay Hub is a single Node.js process with one SQLite file. Any always-on box works: a Linux VPS, a home-server mini PC, a Raspberry Pi, a Windows desktop that stays on, even a NAS that can run Docker. Pick one of the options below.

**Before you start**

- DNS name (e.g. `relay.example.com`) pointed at the server, or a tunnel.
- **HTTPS is required** before cloud agents connect: tokens travel in `Authorization` headers, so plain HTTP over the internet would expose them.
- Generate an admin token: `openssl rand -base64 32` (PowerShell: `-join ((48..122) | ? {$_ -match '[A-Za-z0-9]'} | Get-Random -Count 48 | % {[char]$_})` is fine, or use the one `relayhub init` writes to `.env`).
- Decide who will connect: all of your agent machines and no one else.

---

## Option A — Linux + systemd + a reverse proxy (recommended)

Assumes Ubuntu/Debian-like Linux with Node 22.14+ installed (e.g. via NodeSource or nvm; the systemd unit expects `/usr/bin/node`).

```sh
sudo useradd --system --home /var/lib/relayhub --shell /usr/sbin/nologin relayhub
sudo mkdir -p /var/lib/relayhub /opt/relayhub /etc/relayhub
sudo cp -r bin src assets public package.json /opt/relayhub/
sudo cp deploy/relayhub.service /etc/systemd/system/relayhub.service
sudo cp deploy/relayhub.config.json /etc/relayhub/relayhub.config.json      # edit publicUrl, host=127.0.0.1
sudo cp deploy/relayhub.env.example /etc/relayhub/relayhub.env              # paste a strong admin token
sudo chmod 600 /etc/relayhub/relayhub.env
sudo chown -R relayhub:relayhub /var/lib/relayhub /opt/relayhub
sudo systemctl daemon-reload
sudo systemctl enable --now relayhub
sudo systemctl status relayhub
curl -s http://127.0.0.1:8787/healthz
```

**HTTPS with Caddy** (simplest: automatic Let's Encrypt certs; needs ports 80+443 open):

```sh
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile   # edit the hostname
sudo systemctl reload caddy
```

**HTTPS with Nginx** (if Caddy isn't for you): use `deploy/nginx.conf` with certbot; the `proxy_buffering off` and long `proxy_read_timeout` lines matter for SSE (`/v1/events`) and `wait_question` calls.

**Firewall**: only 80/443 should be public. The hub itself listens on `127.0.0.1:8787` when `host` is `127.0.0.1` in the config (as `deploy/relayhub.config.json` does). The systemd unit already hardens the service (no-new-privileges, read-only FS except the data directory).

**Upgrade**: copy the new `bin/`, `src/`, `assets/`, `public/` over `/opt/relayhub`, then `sudo systemctl restart relayhub`. The database is untouched.

**Backup** (nightly cron):

```sh
sqlite3 /var/lib/relayhub/relayhub.db ".backup '/var/backups/relayhub-$(date +%F).db'"
# or, with no sqlite3 CLI: tar czf relayhub-data-$(date +%F).tgz -C /var/lib/relayhub .
```

---

## Option B — Docker / docker compose (any host, including a NAS)

The repo has a `Dockerfile` (Node 24 Alpine, non-root user, healthcheck) and `docker-compose.yml`.

```sh
cp .env.example .env        # set RELAYHUB_ADMIN_TOKEN
mkdir -p data
# first run creates the config if missing? No — create it first:
cat > data/relayhub.config.json <<'EOF'
{ "port": 8787, "host": "0.0.0.0", "dataDir": "/data", "publicUrl": "https://relay.example.com" }
EOF
docker compose up -d
docker compose logs -f relay-hub
```

> In compose the container listens on `0.0.0.0:8787` and publishes it. If a reverse proxy (Caddy/Nginx on the host) terminates TLS, change the port mapping to `127.0.0.1:8787:8787` in `docker-compose.yml` and set `"host": "127.0.0.1"` in the config.

Data lives in `./data` on the host. Upgrade: `git pull && docker compose up -d --build`. Backups: copy `./data`.

Health: `docker compose ps`, or `curl http://127.0.0.1:8787/healthz`.

---

## Option C — Cloudflare Tunnel (no inbound ports, TLS included)

Good when the server is behind NAT (home server) or you cannot open 80/443.

1. On the server, install `cloudflared` and create a tunnel (see the commented steps at the top of `deploy/cloudflared-config.yml`): `cloudflared tunnel login`, `cloudflared tunnel create relayhub`, `cloudflared tunnel route dns relayhub relay.example.com`, copy `deploy/cloudflared-config.yml` to `~/.cloudflared/config.yml`, fill in the tunnel id, then `cloudflared tunnel run relayhub`. Install it as a service (`cloudflared service install`) so it survives reboots.
2. Run Relay Hub itself on `127.0.0.1:8787` (Option A without Caddy, or Option B with loopback binding).
3. Set `publicUrl` in the hub config to `https://relay.example.com`.

Chat apps and agents on your network can still be reached via the tunnel; the hub never exposes an inbound port.

---

## Option D — Tailscale Funnel (private tailnet + optional public HTTPS)

If all your agent machines already run Tailscale:

- **Private only** (recommended, nothing public): agents use `http://<server-tailnet-name>:8787` or `tailscale serve --https=443 http://127.0.0.1:8787` for HTTPS on the tailnet. Restrict `rateLimit` and skip Caddy.
- **Public HTTPS** for agents that cannot join the tailnet: `tailscale funnel --https=443 http://127.0.0.1:8787` (Funnel needs an enabled domain in your tailnet).

---

## Option E — Windows always-on box (Task Scheduler)

1. Install Node 22.14+ (LTS) and copy the repo folder, e.g. `I:\scripts\AIMessages`.
2. Run once in the folder:
   ```powershell
   node bin\relayhub.js init --dir .\data
   ```
   Edit `relayhub.config.json`: set `"host": "127.0.0.1"` if a reverse proxy/tunnel is in front, or leave `0.0.0.0` for LAN-only use. Keep the generated admin token in `.env` private.
3. Create a scheduled task that starts at boot, runs whether a user is logged on or not, retries on failure and never stops:
   ```powershell
   $action = New-ScheduledTaskAction -Execute 'node' `
     -Argument "bin\relayhub.js serve --config I:\scripts\AIMessages\relayhub.config.json" `
     -WorkingDirectory 'I:\scripts\AIMessages'
   $trigger = New-ScheduledTaskTrigger -AtStartup
   $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
     -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
   Register-ScheduledTask -TaskName 'RelayHub' -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest
   Start-ScheduledTask -TaskName 'RelayHub'
   ```
   The hub needs `RELAYHUB_ADMIN_TOKEN` in its environment. Easiest: don't use `--config` with a separate `.env` lookup; instead wrap with a tiny `serve-relayhub.cmd` that sets the variable:
   ```bat
   @echo off
   set RELAYHUB_ADMIN_TOKEN=your-token-here
   cd /d I:\scripts\AIMessages
   node bin\relayhub.js serve --config I:\scripts\AIMessages\relayhub.config.json
   ```
   and point the scheduled task's Execute at that `.cmd`. (Keep the `.cmd` readable only by SYSTEM/Administrators if others use the machine.)
4. Remote HTTPS: run `cloudflared` (Option C) or a reverse proxy/Caddy on Windows, or move the hub to Option A when convenient. For LAN-only, open TCP 8787 in Windows Defender Firewall.
5. `Get-ScheduledTask -TaskName RelayHub`, `Stop-ScheduledTask RelayHub`, `Start-ScheduledTask RelayHub` to control it.

---

## After deployment — checklist

- [ ] `curl https://relay.example.com/healthz` returns `{"ok":true,...}`
- [ ] `https://relay.example.com/dashboard` loads (static page; paste admin token to view)
- [ ] From an agent machine: `relayhub smoke --url https://relay.example.com` with `RELAYHUB_ADMIN_TOKEN` set (it pairs a throwaway agent and calls MCP) — then delete that agent
- [ ] Pair each real agent (`relayhub pairing create <id> --url https://relay.example.com` here; `relayhub pair --url ... --code ...` there) and give the token to its tool config (`relayhub setup <tool>`)
- [ ] For each agent that supports webhooks: `relayhub webhook register https://agent-endpoint/hook --events message.created,message.question,message.answer`; verify the receiver checks `x-relayhub-signature`
- [ ] Confirm backups run and can be restored (`sqlite3 restored.db 'select count(*) from messages'`)
- [ ] Keep the admin token only on the server and your admin shell; rotate agent tokens if a laptop is lost (`relayhub token revoke <id>` then `token create`)

## Operational notes

- **Reverse proxies and streaming**: `/v1/events` is SSE and `wait_question` holds a request up to 120 s. Disable response buffering and raise read timeouts (the bundled Caddy/Nginx configs do this).
- **Cloudflare**: non-Enterprise plans cap a proxied request at 100 s, so a `wait_question` may return 524 if you ask it to wait longer than that through Cloudflare. Ask with a shorter `wait` (≤60), or call `wait_question` again; webhook delivery is unaffected.
- **Rate limiting**: default 600 requests/minute per token (or IP for unauthenticated calls). Raise `rateLimit.requests` in the config for busy agents.
- **Retention**: set `retention.days` to prune old delivered webhook rows and audit entries.
- **Single instance**: passkey/queue state is in SQLite; run one hub process per database file. Horizontal scaling is out of scope.
- **SQLite warnings**: Node prints `ExperimentalWarning: SQLite is an experimental feature` on some versions. It is safe to ignore; silence it by setting `NODE_OPTIONS=--disable-warning=ExperimentalWarning` if you wish.
- **Logs**: the hub writes startup info and errors to stdout/stderr — `journalctl -u relayhub -f` (systemd) or `docker compose logs -f`.
