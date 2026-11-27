# Hosting

Beastwars runs as one Docker container behind Caddy on a single VPS. This
page says what kind of server it needs, how one is set up and how to look
after it. The deploy commands themselves are in the README (Deploying).

Which server you deploy to is not in the repo. `scripts/server-setup.sh` and
`scripts/deploy.sh` read it from the environment, or from
`~/.config/beastwars/deploy.env`:

```sh
HOST=root@<server address>
DOMAIN=<the site's host name>
KEY=<path to the ssh key>      # default ~/.ssh/id_ed25519
```

## What the server needs

Everything that matters for the game is single-threaded: each room's 62 Hz
tick runs on one room thread, and the main thread carries every player's
socket. So per-core speed is what counts, then steady timing, then core count.

The same single-core JavaScript benchmark (float maths and object churn, like
a tick):

| | ms |
|---|---|
| A desktop dev PC | ~295 |
| A busy shared VPS (EPYC @ 2.0 GHz) | ~2,500 |
| A VPS on a Ryzen 9 7950X3D | ~570 |

A full 8-player room on the last one (bots, cpm22), 4 vCPU / 8 GB: tick
interval p50 16.1 ms, p99 17.0 ms (one tick in 2,425 over 20 ms), tick work
p50 0.31 ms, main thread lag p99 1.2 ms. That's about 2% of a core per room,
so the caps are 20 + 20 rooms on 3 room threads (the default, cores - 2,
would be 2). On the slow shared host the caps were 2 + 2.

Memory: ~250 MB for the server plus up to ~60 MB per active room. Disk: ~1 GB
for the game (image, map packs, cache) on top of the OS.

## How it's set up

`scripts/server-setup.sh` (for a fresh Ubuntu 24.04; safe to run again) installs:

- **Docker** (get.docker.com) and **unattended-upgrades** (security updates).
- **ufw**: incoming 22/tcp, 80/tcp, 443/tcp, 443/udp (HTTP/3) and
  40000/udp (the game's WebRTC data channels); everything else closed.
- **Caddy** (`caddy:2` container, `--restart unless-stopped`) on the docker
  network `web`, ports 80 and 443. `/opt/caddy/Caddyfile` proxies the
  domain to `beastwars:3000` (WebSockets included) and gets and renews the
  Let's Encrypt certificate by itself (state in the `caddy_data` volume).

Use a key made for this server only, and turn password login off.

`scripts/deploy.sh` runs the game container `beastwars` on the `web` network:

| Path on the server | |
|---|---|
| `/opt/beastwars/src` | the uploaded source the image is built from |
| `/opt/beastwars/maps` | live Q3 map packs (mounted read-only), and `layouts/` |
| `/opt/beastwars/cache` | converted maps (owned by uid 1000; rebuilt when the converter changes) |
| `/opt/caddy/Caddyfile` | the proxy config |

Environment it sets: `BEASTWARS_MAX_ROOMS=20`, `BEASTWARS_MAX_ROOMS_DUEL=20`,
`BEASTWARS_ROOM_THREADS=3`, `BEASTWARS_UDP=1`, `BEASTWARS_UDP_PORT=40000`,
`BEASTWARS_PUBLIC_IP=<the server's address>`.

## DNS

One A record for the domain, pointing at the server (and an AAAA only if the
server has IPv6). Caddy gets its certificate once the record points there, so
moving to another server is: set it up, deploy, change the record.

## Looking after it

```sh
SSH="ssh -i $KEY $HOST"
$SSH 'docker ps'                                      # beastwars and caddy: Up
$SSH 'docker logs --tail 50 beastwars'                # "Map library ready: N maps"
$SSH 'docker logs --tail 50 caddy'                    # certificate / proxy errors
$SSH 'docker exec beastwars wget -qO- localhost:3000/debug/stats'   # rooms, tick timing, UDP
$SSH 'ufw status'
```

- Reboots: both containers come back by themselves (`unless-stopped`).
- A rebuilt server (wiped disk): run `server-setup.sh`, then `deploy.sh --maps`.

## Scaling later

One fast box holds many rooms, and player-hosted rooms take load off it
entirely. If it's ever not enough, the next step is regions rather than more
of the same: a lobby that knows several game servers, a room code that names
its server, and clients connecting straight to that server's WebSocket and
UDP port. A plain load balancer doesn't fit, because a room lives in one
process and all its players must reach that process.
