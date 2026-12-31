#!/usr/bin/env sh
# Relay Hub installer for an always-on Linux box (Raspberry Pi, mini-PC, old laptop).
# Run as root from the repository folder:   sudo sh deploy/install-linux.sh
# Optional: PUBLIC_URL=https://relay.example.com sudo -E sh deploy/install-linux.sh
set -eu

SRC=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
APP=/opt/relayhub
ETC=/etc/relayhub
DATA=/var/lib/relayhub

[ "$(id -u)" = "0" ] || { echo "Run with sudo: sudo sh deploy/install-linux.sh" >&2; exit 1; }

NODE=$(command -v node || true)
if [ -z "$NODE" ]; then
  echo "Node.js 22.14+ is required but 'node' is not on PATH." >&2
  echo "Install Node first (for example):  sudo apt-get update && sudo apt-get install -y nodejs" >&2
  exit 1
fi
NODE_MAJOR=$("$NODE" -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Node 22.14+ is required; found $("$NODE" --version)." >&2
  exit 1
fi
if [ "$NODE" != "/usr/bin/node" ]; then
  # The unit file runs /usr/bin/node; link it if Node came from another path (nvm etc.).
  ln -sf "$NODE" /usr/bin/node
fi

id relayhub >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin relayhub

mkdir -p "$APP" "$ETC" "$DATA"
cp -r "$SRC/bin" "$SRC/src" "$SRC/assets" "$SRC/public" "$SRC/package.json" "$APP/"
cp "$SRC/deploy/relayhub.service" /etc/systemd/system/relayhub.service

if [ ! -f "$ETC/relayhub.env" ]; then
  TOKEN=$("$NODE" -e "console.log(require('crypto').randomBytes(32).toString('base64url'))")
  cat > "$ETC/relayhub.env" <<EOF
RELAYHUB_ADMIN_TOKEN=$TOKEN
RELAYHUB_CONFIG=$ETC/relayhub.config.json
EOF
  chmod 600 "$ETC/relayhub.env"
  echo "Created a new admin token in $ETC/relayhub.env"
fi

if [ ! -f "$ETC/relayhub.config.json" ]; then
  cat > "$ETC/relayhub.config.json" <<EOF
{
  "port": 8787,
  "host": "127.0.0.1",
  "dataDir": "$DATA",
  "publicUrl": "${PUBLIC_URL:-}",
  "mcpPath": "/mcp"
}
EOF
  echo "Wrote $ETC/relayhub.config.json"
fi

chown -R relayhub:relayhub "$DATA" "$APP"
chmod -R u+rwX,go-w "$DATA"
command -v systemctl >/dev/null 2>&1 && systemctl daemon-reload || true
if command -v systemctl >/dev/null 2>&1; then
  systemctl enable --now relayhub
  sleep 1
  systemctl --no-pager --full status relayhub || true
else
  echo "systemctl not found (container?) — start with: $NODE $APP/bin/relayhub.js serve --config $ETC/relayhub.config.json" >&2
fi

echo
echo "Local check:  curl -s http://127.0.0.1:8787/healthz"
echo "Cloudflare Tunnel next (once):"
echo "  cloudflared tunnel login"
echo "  cloudflared tunnel create relayhub"
echo "  cloudflared tunnel route dns relayhub relay.example.com   # use your hostname"
echo "  copy deploy/cloudflared-config.yml to ~/.cloudflared/config.yml and fill the tunnel id"
echo "  sudo cloudflared service install"
echo "Then put your public https:// hostname in $ETC/relayhub.config.json (publicUrl) and restart relayhub."
