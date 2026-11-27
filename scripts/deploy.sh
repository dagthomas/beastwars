#!/usr/bin/env bash
# Deploy Beastwars to the game server as a Docker container (docs/hosting.md).
#   scripts/deploy.sh            # code only
#   scripts/deploy.sh --maps     # also upload maps/*.pk3 and maps/layouts/*.map
#   MAX_ROOMS=30 MAX_ROOMS_DUEL=30 scripts/deploy.sh   # server arena caps (default 20 + 20)
#   UDP=0 scripts/deploy.sh      # no UDP (everyone on the WebSocket)
# Env: HOST, KEY, DOMAIN (see below), UDP_PORT (40000), PUBLIC_IP (HOST's address),
# PROXY: caddy (default: a host set up by scripts/server-setup.sh, Caddy on
# the docker network "web") or traefik (a Coolify host: PROXY=traefik).
# UDP (WebRTC data channels for server rooms) is published straight from the
# container on UDP_PORT, outside the proxy; the host firewall must allow it.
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
PROXY="${PROXY:-caddy}"
SSH="ssh -i $KEY -o BatchMode=yes $HOST"
UDP_PORT="${UDP_PORT:-40000}"
if [[ "${UDP:-1}" == "1" ]]; then
  PUBLIC_IP="${PUBLIC_IP:-${HOST#*@}}"
  # (a host name: the address it resolves to)
  if ! [[ "$PUBLIC_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then PUBLIC_IP="$(getent ahostsv4 "$PUBLIC_IP" 2>/dev/null | awk 'NR==1{print $1}')"; fi
  UDP_ARGS="-p $UDP_PORT:$UDP_PORT/udp -e BEASTWARS_UDP=1 -e BEASTWARS_UDP_PORT=$UDP_PORT -e BEASTWARS_PUBLIC_IP=$PUBLIC_IP"
  echo "==> UDP on $PUBLIC_IP:$UDP_PORT"
else
  UDP_ARGS=""
fi
if [[ "$PROXY" == "traefik" ]]; then
  NET_ARGS="--network coolify \
  -l traefik.enable=true -l traefik.docker.network=coolify \
  -l 'traefik.http.middlewares.beastwars-redirect.redirectscheme.scheme=https' \
  -l 'traefik.http.routers.beastwars-http.entrypoints=http' \
  -l 'traefik.http.routers.beastwars-http.rule=Host(\`$DOMAIN\`)' \
  -l 'traefik.http.routers.beastwars-http.middlewares=beastwars-redirect' \
  -l 'traefik.http.routers.beastwars-https.entrypoints=https' \
  -l 'traefik.http.routers.beastwars-https.rule=Host(\`$DOMAIN\`)' \
  -l 'traefik.http.routers.beastwars-https.tls=true' \
  -l 'traefik.http.routers.beastwars-https.tls.certresolver=letsencrypt' \
  -l 'traefik.http.services.beastwars.loadbalancer.server.port=3000'"
  CAPS_DEFAULT=2 # (assumes a small shared host)
else
  # (Caddy proxies $DOMAIN to beastwars:3000; 4 fast cores: the main thread
  # and 3 room threads, a full room ~2% of a core: docs/hosting.md)
  NET_ARGS="--network web -e BEASTWARS_ROOM_THREADS=${ROOM_THREADS:-3}"
  CAPS_DEFAULT=20
fi
cd "$(dirname "$0")/.."

# The service worker's cache name from what it serves (client/ and shared/),
# stamped into the uploaded copy: any client change gets a fresh cache
STAMP="$(find client shared -type f -print0 | LC_ALL=C sort -z | xargs -0 sha1sum | sha1sum | cut -c1-10)"
echo "==> uploading source (cache beastwars-$STAMP)"
tar --exclude=node_modules --exclude=.git --exclude=.claude --exclude=maps --exclude=cache -czf - . | $SSH "mkdir -p /opt/beastwars/src /opt/beastwars/maps /opt/beastwars/cache && chown 1000:1000 /opt/beastwars/cache && find /opt/beastwars/src -mindepth 1 -delete && tar -xzf - -C /opt/beastwars/src && \
sed -i \"s/^const CACHE = .*/const CACHE = 'beastwars-$STAMP';/\" /opt/beastwars/src/client/sw.js && grep -q \"beastwars-$STAMP\" /opt/beastwars/src/client/sw.js"
if [[ "${1:-}" == "--maps" ]]; then
  echo "==> uploading maps"
  scp -i "$KEY" -o BatchMode=yes -q maps/*.pk3 "$HOST:/opt/beastwars/maps/"
  if compgen -G "maps/layouts/*.map" >/dev/null; then
    $SSH "mkdir -p /opt/beastwars/maps/layouts"
    scp -i "$KEY" -o BatchMode=yes -q maps/layouts/*.map "$HOST:/opt/beastwars/maps/layouts/"
  fi
fi

echo "==> building and restarting"
$SSH "cd /opt/beastwars/src && docker build -q -t beastwars:latest . && (docker rm -f beastwars >/dev/null 2>&1 || true) && \
docker run -d --name beastwars --restart unless-stopped $NET_ARGS \
  -e BEASTWARS_MAX_ROOMS=${MAX_ROOMS:-$CAPS_DEFAULT} -e BEASTWARS_MAX_ROOMS_DUEL=${MAX_ROOMS_DUEL:-$CAPS_DEFAULT} $UDP_ARGS \
  -v /opt/beastwars/maps:/app/maps:ro -v /opt/beastwars/cache:/app/cache \
  beastwars:latest >/dev/null && docker image prune -f >/dev/null"

echo "==> waiting for https://$DOMAIN"
for i in $(seq 1 30); do
  if curl -fs -o /dev/null "https://$DOMAIN/"; then echo "live: https://$DOMAIN"; exit 0; fi
  sleep 2
done
echo "not responding yet (DNS not pointing here yet?); check: $SSH docker logs beastwars" >&2
exit 1
