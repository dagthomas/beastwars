#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 host for Beastwars (see docs/hosting.md):
# Docker, a firewall, unattended security updates and Caddy in front (HTTPS
# from Let's Encrypt, WebSockets), all on the docker network "web" that
# scripts/deploy.sh starts the game container on. Safe to run again.
#   scripts/server-setup.sh
# Env: HOST, KEY, DOMAIN (see below), UDP_PORT (40000)
set -euo pipefail
# Where to deploy comes from the environment or from a file of NAME=value
# lines kept outside the repo ($BEASTWARS_DEPLOY_ENV, default
# ~/.config/beastwars/deploy.env; the environment wins): HOST (user@address),
# DOMAIN, and KEY (the ssh key, default ~/.ssh/id_ed25519).
CONF="${BEASTWARS_DEPLOY_ENV:-$HOME/.config/beastwars/deploy.env}"
if [[ -f "$CONF" ]]; then
  while IFS='=' read -r k v; do
    v="${v%$''}"
    if [[ "$k" =~ ^[A-Z_]+$ && -z "${!k:-}" ]]; then export "$k=$v"; fi
  done < "$CONF"
fi
: "${HOST:?set HOST=user@server (or put it in $CONF)}"
: "${DOMAIN:?set DOMAIN=host name of the site (or put it in $CONF)}"
KEY="${KEY:-$HOME/.ssh/id_ed25519}"
UDP_PORT="${UDP_PORT:-40000}"
SSH="ssh -i $KEY -o BatchMode=yes $HOST"

$SSH "DOMAIN=$DOMAIN UDP_PORT=$UDP_PORT bash -s" <<'REMOTE'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
echo "==> packages"
apt-get update -qq
apt-get install -y -qq curl ca-certificates ufw unattended-upgrades >/dev/null
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh >/tmp/docker-install.log 2>&1

echo "==> firewall (ssh, web, the game's UDP)"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
for r in 22/tcp 80/tcp 443/tcp 443/udp "$UDP_PORT/udp"; do ufw allow "$r" >/dev/null; done
ufw --force enable >/dev/null

echo "==> caddy for $DOMAIN"
docker network inspect web >/dev/null 2>&1 || docker network create web >/dev/null
mkdir -p /opt/caddy /opt/beastwars/maps /opt/beastwars/cache
chown 1000:1000 /opt/beastwars/cache
cat > /opt/caddy/Caddyfile <<EOF
$DOMAIN {
	reverse_proxy beastwars:3000
}
EOF
if docker inspect caddy >/dev/null 2>&1; then
  docker exec caddy caddy reload --config /etc/caddy/Caddyfile
else
  docker run -d --name caddy --restart unless-stopped --network web \
    -p 80:80 -p 443:443 -p 443:443/udp \
    -v /opt/caddy/Caddyfile:/etc/caddy/Caddyfile:ro -v caddy_data:/data -v caddy_config:/config \
    caddy:2 >/dev/null
fi
echo "==> done: $(docker --version)"
REMOTE
