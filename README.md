# Beastwars

A browser arena shooter: low-poly anthropomorphic animals fight to the death
with all nine Quake 3 weapons. Movement is a faithful port of Quake 3's
`bg_pmove.c` / `bg_slidemove.c`, so strafe-jumping, circle-jumping,
rocket-jumping, and the 125 fps jump all work like they do in Q3. You can also
play real Quake 3 maps: drop a `.pk3` into `maps/` and it becomes a
Beastwars arena.

## Run

```sh
npm install
npm start          # http://localhost:3000
npm test           # physics + server combat tests
```

One player creates an arena and gets a 4-letter room code. When creating it,
the host picks the name, map, frag and time limits, max players, whether the
room is private, **which weapons exist**, and **what players spawn with**. Others
join from the arena list, by entering the code, or by opening
`http://<host>:3000/?room=CODE`. Friends on your LAN connect with your
machine's IP address. From the pause menu (Esc), the host can change the map,
limits, and weapon rules, and restart the match. If the host leaves, host
passes to the next player.

## Deploying

Live at **https://beastwars.dagthom.as**. It runs as one Docker container
(`Dockerfile`, `node:22-alpine`) on a small VPS (4 vCPU / 8 GB, Ubuntu
24.04), with Caddy in front for HTTPS (Let's Encrypt) and WebSockets.
`scripts/server-setup.sh` sets a fresh box up; `scripts/deploy.sh` builds and
runs the game on it. What the server needs, the numbers behind it and how to
manage it: [docs/hosting.md](docs/hosting.md). (`PROXY=traefik` in
`deploy.sh` targets a Coolify host instead.)

### What you need

- SSH access to your server as root. Say where it is with `HOST=root@<address>`,
  `DOMAIN=<host name>` and `KEY=<ssh key>` (default `~/.ssh/id_ed25519`), in
  the environment or as lines in `~/.config/beastwars/deploy.env` (outside
  the repo, so server details stay out of git).
- `bash`, `ssh`, `scp`, `tar` and `curl`. On Windows, run it from Git Bash.
- Nothing else locally: the image is built on the VPS.

### Deploy

```sh
npm test                   # don't deploy on red
scripts/deploy.sh          # upload code, rebuild the image, restart the container
scripts/deploy.sh --maps   # also upload maps/*.pk3 (after adding or changing maps)
UDP=0 scripts/deploy.sh    # without UDP (everyone on the WebSocket)
MAX_ROOMS=30 MAX_ROOMS_DUEL=30 scripts/deploy.sh   # server arena caps (default 20 + 20)
```

What `deploy.sh` does:

1. Tars the repo (without `node_modules`, `.git`, `.claude`, `maps`, `cache`) and
   unpacks it into `/opt/beastwars/src` on the server, replacing what was there.
2. With `--maps`: copies `maps/*.pk3` and `maps/layouts/*.map` to `/opt/beastwars/maps` (pk3s aren't in
   git; they live only in your local `maps/` and on the server, which also
   keeps disabled packs in `/opt/beastwars/maps-off` and `retired`).
3. Builds `beastwars:latest`, removes the old `beastwars` container and starts a
   new one on the `web` network (where Caddy finds it as `beastwars:3000`), with:
   - `/opt/beastwars/maps` → `/app/maps` (read-only)
   - `/opt/beastwars/cache` → `/app/cache` (converted maps; survives restarts)
   - `40000/udp` published straight from the container
   - the environment below (Traefik labels instead with `PROXY=traefik`)
4. Prunes old images and waits until `https://$DOMAIN/` answers.

The site answers within seconds, but the **map library** loads in the
background. When the converter code changed (`server/bsp.js`, `maplib.js`,
`images.js`, `pk3.js`, `vis.js`, `shared/game.js`, `shared/q3wave.js`), every
map is reconverted, which takes a minute or so on the server. Until then, no
maps are listed. Old conversions are deleted at startup
(`Map cache: removed N stale file(s)`).

### Before deploying

- No service worker cache bump needed: `deploy.sh` stamps `client/sw.js` on
  the server with a hash of `client/` and `shared/` (`beastwars-<hash>`, it
  prints it). Add any new client file solo play needs to its `PRECACHE` list
  (`test/precache.test.js` checks it).
- Other sessions may leave work in progress in the tree: deploy from a clean
  copy of HEAD (`git archive HEAD | tar -x -C <dir>`, then run
  `scripts/deploy.sh` there).
- New maps: put the pk3 in `maps/`, add its credits to
  `server/map-credits.json` (and its readme to `client/credits/`), and deploy
  with `--maps`.

### After deploying: check it

```sh
SSH="ssh -i $KEY $HOST"
$SSH 'docker logs beastwars 2>&1 | grep "library ready"'   # "Map library ready: N maps"
$SSH 'docker logs beastwars 2>&1 | grep -i error'
curl -s https://$DOMAIN/sw.js | grep -o "beastwars-[0-9a-z]*"   # the hash deploy.sh printed
$SSH 'docker ps --filter name=beastwars'                  # Up, and no restarts
$SSH 'docker exec beastwars wget -qO- localhost:3000/debug/stats'   # room timing, UDP, memory
```

Disk use on the server is about 30 MB of code, ~200 MB of map packs
(116 MB live), ~90 MB of map cache and a ~400 MB image.

### Logs, restarts, rollback

```sh
$SSH 'docker logs -f --tail 100 beastwars'   # follow the log
$SSH 'docker restart beastwars'              # restart without rebuilding
```

There's no image history to roll back to: check out the last good commit
and deploy again (`git checkout <sha> && scripts/deploy.sh`, then
`git checkout master`).

### UDP

UDP goes around the proxy: `deploy.sh` publishes
`40000/udp` straight from the container (`-p 40000:40000/udp`) with
`BEASTWARS_UDP=1`, `BEASTWARS_UDP_PORT` and `BEASTWARS_PUBLIC_IP` (the
address in `HOST`, or `PUBLIC_IP=`; `UDP_PORT=` for another port). The
host's firewall has to let it in (`server-setup.sh` opens it in ufw; open it
in your provider's firewall too if it has one). The server logs
`UDP: listening on 40000/udp ...` at start; `ss -ulnp` on the host shows
the port. The native WebRTC library (`node-datachannel`) comes as a
prebuilt binary for `node:22-alpine` (musl), so `npm ci` needs no compiler.

### First-time setup on a new server

1. A fresh Ubuntu 24.04 with your SSH key for root.
2. `HOST=root@<ip> KEY=<key> DOMAIN=<domain> scripts/server-setup.sh`: Docker,
   ufw (22, 80, 443, 40000/udp), unattended upgrades, Caddy for the domain.
3. A DNS A record for the domain pointing at the server (and no AAAA record
   unless the server has IPv6). Caddy gets the certificate once it resolves.
4. `HOST=root@<ip> DOMAIN=<domain> KEY=<key> scripts/deploy.sh --maps` (or copy
   `/opt/beastwars/{maps,maps-off,retired,cache}` over from the old server).

### Server environment

Server-hosted arenas run on **room threads** (Node `worker_threads`, see
below) and are capped per pool; past a cap, new arenas of that kind are
hosted peer-to-peer. Private rooms count toward the caps. (`deploy.sh` sets
the caps to 20 + 20 (and 3 room threads) unless you pass `MAX_ROOMS` / `MAX_ROOMS_DUEL`; 2 + 2 on
a `PROXY=traefik` host.) Environment:

| Variable | Default | |
|---|---|---|
| `BEASTWARS_ROOM_THREADS` | `min(cores - 2, 6)`, at least 1 | room threads; `0` runs rooms on the main thread (the old single-thread server) |
| `BEASTWARS_MAX_ROOMS` | `5` | FFA / team arenas (every mode but 1v1: FFA, TDM, CTF, RA, CA, Freeze Tag) |
| `BEASTWARS_MAX_ROOMS_DUEL` | `10` | 1v1 (`tourney`) arenas |
| `BEASTWARS_WORKER_MAPS` | `3` | idle Q3 map packs a room thread keeps loaded (on top of the ones it's playing) |
| `BEASTWARS_UDP` | off | `1` offers UDP (WebRTC data channels, see Networking) to clients in server rooms |
| `BEASTWARS_UDP_PORT` | `40000` | the one UDP port every client's data channel uses (ICE UDP mux); publish it from the container |
| `BEASTWARS_PUBLIC_IP` | none | the address clients reach that port on (the server's candidate). Unset: no UDP, and `welcome` says `udp: false` |
| `BEASTWARS_UDP_MAX` | `256` | UDP connections at once; past that, clients stay on the WebSocket |
| `BEASTWARS_MAPS` | none | extra folders to read Q3 `.pk3` map packs from, besides `maps/` (`;`-separated on Windows, `:` elsewhere) |
| `BEASTWARS_CACHE` | `cache/maps` | where converted maps are cached (a volume in production) |
| `BEASTWARS_STATS` | off | `1` serves `/debug/stats` to anyone; it's always served to loopback (`docker exec beastwars wget -qO- localhost:3000/debug/stats`) |

`/debug/stats` has each room's tick timing since the last read (interval
p50 / p99 / max and ticks over 20 ms, tick durations, the snapshot part of
the tick, and its protocol v2 snapshots: sent, bytes, players in them, full
ones, skipped at half rate), UDP (`udp`: connections, offers, opened,
failed, timeouts, refused, rate-limited, frames and bytes sent, frames
received, dropped), each thread's CPU and event-loop use, the main
thread's event-loop lag and garbage collection (`mainGc`: count and pause
ms), and memory. Each read starts a new window.

## Solo vs bots (offline)

**Solo vs bots** on the Play tab runs the whole match on your own machine.
The game-room code that runs on the server (the same Q3 rules and the bots)
runs inside a Web Worker instead. The client talks to it over `postMessage`
rather than a WebSocket, so the rest of the game code doesn't change. A
service worker caches the game, so after your first visit solo play works
with no connection.

Bots (`shared/bots.js`) move with the same Q3 pmove as players. They send the
same messages a real player's game sends, so every rule (ammo, damage,
pickups, lag compensation) applies to them unchanged. What they do:

- roam to the items they need
- circle-strafe and bunny-hop, and use jump pads and teleporters
- pick weapons by range
- lead their shots with projectiles and aim rockets at feet

Easy, Normal, Hard, and Nightmare set their aim error, reaction time, and
turn speed. The host of an online arena can add bots too. Bots leave to make
room when humans join a full arena. Behind the main menu, a live bot fight
plays as the background (attract mode).

## Movement and frame rate

The local player's movement runs client-side with the shared pmove code in a
Q3-style `Com_Frame` loop capped by **com_maxfps**. Each frame is a whole number
of milliseconds, and velocity is snapped to integers at the end of each frame
(`trap_SnapVector`). That rounding makes Q3 physics depend on frame rate:

| com_maxfps | frame | jump apex | highest ledge you can climb |
|-----------:|------:|----------:|----------------------------:|
| 60         | 16 ms | 44.9      | 62                          |
| 125        | 8 ms  | 48.5      | 66                          |
| 333        | 3 ms  | 54.6      | 72                          |

(`test/pmove.test.js` measures these values.) A **64-unit ledge** can only
be jumped onto at 125 fps or higher. The HUD shows your real pmove fps, and it turns green at 125 or more.

Frame timing runs in a Web Worker (`client/ticker.worker.js`). The worker sleeps
with `Atomics.wait` (the server sends COOP/COEP headers for this), measures how
far the OS oversleeps, and busy-waits for the rest. That keeps frames at
exactly 8 ms even on Windows, where the OS timer ticks at 15.6 ms.

There is one deliberate deviation from Q3. Sometimes a fall ends inside the
ground epsilon without the slide move touching the floor. The landing frame
then clips the downward velocity. In Q3's float32 math this case is rare, but
in exact 8 ms steps `PM_WalkMove`'s slope normalization can turn it into an
endless bounce.

**Strafe-jumping:** hold forward and a strafe key, and turn the mouse smoothly
toward the strafe side. Press jump again on every landing, because vanilla Q3
doesn't re-jump while jump is held. Right mouse button is also bound to jump.
You can turn on "auto-hop" in the settings.

## Weapons (Q3 values, slots 1–9)

| # | Weapon | Notes |
|---|--------|-------|
| 1 | Gauntlet | A chainsaw that idles while it's out and revs while you hold fire (Q3 gauntlet rules: 50 damage per hit at 32 units, every 400 ms, no ammo, only connects on contact) |
| 2 | Machinegun | 7 damage (5 in Team Deathmatch, Q3's `MACHINEGUN_TEAM_DAMAGE`), 100 ms, 200 spread. You spawn with it and 100 bullets; it isn't dropped on death |
| 3 | Shotgun | 11 pellets × 10 damage, 1000 ms |
| 4 | Grenade Launcher | 700 u/s with gravity, 800 ms. Bounces and loses 35% speed per bounce. 2.5 s fuse, 100 splash damage over 150 units |
| 5 | Rocket Launcher | 900 u/s, 100 direct damage, 100 splash damage over 120 units, 800 ms |
| 6 | Lightning Gun | 768 range, 8 damage every 50 ms |
| 7 | Railgun | 100 damage, pierces up to 4 players, 1500 ms, spiral trail |
| 8 | Plasma Gun | 2000 u/s, 20 damage + 15 splash over 20 units, 100 ms. Plasma-climbing works |
| 9 | BFG10K | Hold fire to charge (up to 1 s; a tap under 0.3 s fizzles), let go to launch a big slow ball (650 u/s). In flight it zaps the 4 nearest enemies in sight within 380 units with lightning (6 damage every 100 ms), then bursts: 150 direct + 150 splash over 300 units. The charge scales damage and size (50–100%). 700 ms cooldown. Off by default |

Knockback is 1000 × damage / 200, and self-damage is halved, so rocket, grenade,
and plasma jumps all work. Your own missiles are predicted locally, so the
knockback has no network delay. Health (5/25/50/mega), armor (shard, yellow,
red; absorbs 66%) and ammo respawn on Q3's timers. A taken item leaves a
**wireframe ghost** with a ring on the floor. The ring fills in and pulses
faster as the respawn gets close, so you can decide whether to wait for it.

**Hitboxes.** By default, shots hit a capsule body inside the Q3 box
(`shared/hitbox.js`). It has seven capsules: head, chest, pelvis, two legs
and two arms. The head and arms follow your aim, the legs swing as you run
and tuck up in the air, and crouching folds the body down. Every beast has
the same body; species and proportions are only cosmetic. Hitscan weapons,
the gauntlet and missile direct hits test the capsules, and lag compensation
rewinds the whole pose. Splash damage, movement, pickups and telefrags still
use the box. The host can pick **Classic (Q3 box)** hitboxes instead, and can
turn on a **headshot bonus** (×1.5 for machinegun, shotgun, lightning and
rail hits on the head). **Show hitboxes** in the settings draws the capsules
as wireframes.

## Powerups (Q3 rules)

Each powerup lasts 30 s (Flight: 60 s) and respawns 120 s after pickup. Its first appearance
comes 30–60 s into the match. Picking up one you already have adds 30 s.

| Powerup | Effect |
|---------|--------|
| Quad Damage | ×3 damage, and ×3 knockback, so quad rocket jumps work |
| Battle Suit | No damage from splash or hazards; you still get knocked back |
| Haste | ×1.3 run speed and fire rate |
| Invisibility | Your body disappears; others see only a faint shimmer |
| Regeneration | +15 health/s up to 100 (capped at 110), then +5/s up to 200 |
| Flight | Q3 `PM_FlyMove`: jump rises, crouch sinks, no gravity. Like in Q3, `SnapVector` leaves a slow ~20 u/s drift |

Players carrying a powerup glow with a pulsing shell in its color. Invisible
players are just a faint shimmer. Haste leaves dust at your feet and flight
leaves sparks. Your own view gets a colored vignette, a glowing weapon, HUD
countdown timers, and warning beeps in the last 3 seconds. Pickups spin inside
a pulsing halo, with orbiting sparks, a light beam, and a ground ring. The host
can turn powerups on or off.

## Game modes

| Mode | Rules |
|------|-------|
| Free For All | Q3 deathmatch |
| Team Deathmatch | Red vs Blue, no friendly fire (knockback only), team frags are the score |
| Capture the Flag | Q3 CTF scoring (capture 5, recovery 1, carrier frag 2), dropped flags return in 30 s |
| Tourney (1v1) | Two fight, the rest queue; the loser goes to the back. Leaving mid-match forfeits |
| Rocket Arena | Rounds, last one standing, all weapons, 100/100, no pickups, no self damage; the winner stays |
| Clan Arena (CPMA) | Team rounds, no respawns, all weapons, 100 health + 150 armor, no pickups, no self or team damage |
| Freeze Tag (CPMA) | Team rounds on the normal map. The fallen freeze in an ice block where they died; a teammate standing next to them for 3 s thaws them (a point per second of thawing). Left alone, a thaw melts back; after 120 s you thaw by yourself. Pits and lava don't freeze you. Freeze the whole enemy team to win the round |

In round modes the winner is decided 1 s after the round is settled (CPMA's
Duel Arena rule), so a rocket already on its way can still make it a draw, and
during a round's countdown your shots only hurt yourself.

**ProMode** (a room option, like CPMA's CPM ruleset):

- CPM movement: air control when you hold only forward or back, fast turning
  when you hold only a strafe key, harder braking in the air, snappier ground
  acceleration (15) and friction (8), ramp jumps (running up a slope keeps its
  climb) and double jumps (+100 on a jump within 400 ms of the last one: stairs,
  crates)
- CPM armor: green (50, takes 50% of damage, cap 100), yellow (100, 66%, cap
  150) and red (150, 75%, cap 200). Picking up the class you wear adds 50;
  armor never decays. The HUD's armor bar shows the class color
- items: the first pickup of a weapon always gives its full ammo (rockets then
  the launcher is the same as the launcher then rockets), the mega health comes
  back 20 s after its bonus runs out, and weapons respawn per mode (FFA 5 s,
  CTF 10 s, 1v1 and Freeze Tag 15 s, TDM 30 s); health and ammo 30 s

**Telefrags** (Q3's `G_KillBox`): coming out of a teleporter onto someone,
or spawning onto them, gibs them and the frag is yours (teammates too). Spawns
skip occupied spawn points when any other is free.

**Match commands** (type them in chat): `/callvote map|mode|fraglimit|timelimit|capturelimit|promode|bots|restart <value>`
(or `/cv`); vote with F5 / F6 or `/vote yes|no`. A majority of the humans
decides, the host's own call or vote settles it at once, map votes open 30 s
after a map loads. `/timeout` stops the match for up to 60 s (two per player
per match; every clock stops), `/timein` resumes. `/forfeit` gives a 1v1 to
your opponent. `/ready`, `/team red|blue`, `/loc`.

**Team chat** (Y) goes to your team only, with your location in front. Chat
tokens: `#L` your location (named after the nearest big item in sight: RA, MH,
RL...), `#H` health, `#A` armor, `#W` weapon and ammo, `#D` who last hit you,
`#T` who you last hit, `#C` where you died, `#U` your powerups, `#I` the item
you're looking at.

**Stats**: the scoreboard shows damage dealt / taken and accuracy for everyone,
and your own accuracy per weapon (dimmed until it qualifies, with CPMA's
minimum shot counts) and your big pickups (RA, YA, GA, MH, Quad). Hits make the
crosshair pulse and the hit marker grow with the damage (the same 25-damage
bands as the hit tones); a kill flashes it white.

## Quake 3 maps

Put any Quake 3 `.pk3` in `maps/`, or point `BEASTWARS_MAPS` at a folder of
pk3s, and restart the server. For every BSP (IBSP v46), the server:

- **keeps the gameplay geometry**: the exact brush collision (planes and
  bevels), curved patches (tessellated into collision facets), jump pads (aimed
  exactly as in Q3), teleporters, and `trigger_hurt` pits
- **replaces the look with Beastwars' style**: it drops the textures and flat-shades
  every triangle with its texture's average color times the map's baked lightmap
- **splits Rocket Arena maps into arenas**: each `arena` key becomes its own
  map entry, named from the map, e.g. *Eat The Rocket*, *Station 27*
- **makes it glow**: surfaces that emit light (`q3map_surfacelight` shaders,
  light/lamp/flame textures, lava) are drawn unlit and over-bright, with a soft
  halo sprite per lamp. Lamps follow their shader's real `rgbGen wave`
  (sin, triangle, square strobes, sawtooths, noise flicker) or `animMap`
  frames: glow, halo and light shaft together; lamps whose shader has no wave
  stay steady. Energy strips and banners get their additive stage as a
  pulsing overlay in its colour. Jump pads whose glow images are the base
  game's get a soft ring round the pad's texture centre instead, breathing
  with its `tcMod stretch` and pulsing gently (a square-wave strobe becomes a
  sine) in the colour of a nearby coloured light, else amber. `tcMod scroll/rotate/stretch/turb`
  move the surface pattern (conveyors, fans). Nothing animates that its shader
  doesn't specify. "Reduce flashing" turns strobes and flicker into steady
  light. A lamp drawn as a base texture with a glow layer (a strip light in a
  metal housing) glows only where its glow image is lit: the housing stays an
  ordinary lit surface. Light beams and other add-blended effects (Q3's
  `sfx/beam`, spotlamp cones, energy sheets) are drawn see-through and
  additive, fading as their texture does; without the texture, a beam is
  bright at its lamp and fades along its length, with soft sides and faint
  drifting streaks, dissolving where you see it edge-on or stand inside it.
  Flares (`deformVertexes autosprite` glow quads) become soft glows that face
  you. Lamps whose texture is the base game's (`base_light`, `gothic_light`,
  lamp models) are drawn as procedural light fixtures fitted to the lamp's
  texture repeats: a lit metal housing with a bevelled rim and screws round a
  glowing lens, picked by the texture's name: a prismatic grid panel
  (`ceil*`), fluorescent tubes (`lt2_*`, strips, long lamps), a round lens
  in a bezel (`proto_light`, spot lamps), glass behind an iron grille (gothic
  lights) or a honeycomb diffuser. A spotlamp's body is metal; only its lens
  glows. A bloom
  pass makes them glow; explosions, plasma, rails and the BFG get the same
  glow. You can turn bloom off in settings. Teleporters become portals drawn with a pixel-filtered paint-swirl shader. The map's own translucent portal
  surfaces keep their real shapes, whether flat membranes, floor pads, or Q3's
  standing cylinder teleporters, and get re-drawn with the swirl. Teleporters
  without such a surface get a generated oval fitted to the doorway, facing
  the right way even when it's set into a wall or built diagonally into a
  corner. Jump pads get a glowing ring, rising pulses,
  and an arrow showing where they throw you.
- **surfaces get procedural, animated materials**, picked from each
  shader's name and contents flags. Lava flows with glowing cracks, acid
  bubbles, and water ripples with caustics. Metal gets panels and rivets, and
  bricks, tiles, stone, wood, grates, sand, snow, and ice all get their own
  patterns. The patterns are computed on the GPU in world space.
- **lamps glow in the colour of their light**. A lamp takes the `_color` of
  the map's own light entity next to it; a shader that casts light
  (`q3map_surfacelight`) is drawn in the colour q3map lights with
  (`q3map_lightRGB`, else its `q3map_lightimage`). Jump pads that carry a
  surface light stay lit floors. Other plain white lamps get amber/yellow/orange tones,
  and each lamp shines a soft, world-fixed light shaft. The shafts fade with
  viewing angle and have drifting dust. Outdoor maps get slanting sun shafts
  instead.
- **fog volumes** (Q3 `fogparms` brushes) are raymarched with drifting
  noise, thicker toward the bottom, and lit by nearby lamps.
- **places items**: it uses the map's own item layout when it has one. Otherwise
  (for example, RA3 maps with no items) it generates one. It finds walkable floor
  that the arena's spawns can see, spreads items out, and puts power items
  (RL, red armor, mega health) farthest from spawns. It then leaves out weapons
  the host disabled.
- **adds CPMA's alternative layouts**: `.map` entity files in `maps/layouts/`
  (not in the repo: they are CPMA's) become extra map entries, e.g. *CPM13 (cpm13a layout)*,
  with their own items, spawns and flags. `node scripts/import-cpma-layouts.js
  <z-cpma-pak153.pk3>` copies the ones for the maps you host (`--all` for
  every one). In solo play these fall back to the map's own layout.

The browser downloads a compact gzipped version of the map (about 3 MB for a
23 MB BSP). Put `pak0.pk3` in `maps/` too if you want base-game textures to
drive the colors. Otherwise, missing textures get a color based on the
texture's name (and lamps, beams and jump pads the procedural stand-ins above). Moving map objects (doors, platforms) don't move: rotating and
bobbing geometry is drawn in place without collision, and doors are removed.

## Beasts: customization & animation

In the main menu, pick a preset beast (fox, wolf, bear, rabbit, tiger, boar,
frog, panda, croc, owl, stag, fish, koi, hawk, falcon) or mix parts yourself:
head, ears/horns/antlers/fins/crest, body, legs (talons too), tail (a feather
fan, a fish tail...), fur pattern, eyes, face paint, and fur, belly, and accent
colors, with suggested colour schemes per species. Proportion sliders stretch
the legs against the body, and size the head, feet, arms, neck, tail, ears and
fins, and the body's width, as far as you like; the total height stays within
fixed limits and the hitbox never changes. Fur and faces are painted into
canvas textures. Furry beasts wear clumped shell fur (groomed locks, not
velvet) with tuft cards for manes, cheek ruffs and humps; fish have glossy
iridescent scales and translucent fins; birds have feathered wing-arms, crests
and tail fans (`client/render/coats.js`, `client/render/cards.js`). The beasts animate
running, backpedaling, strafe lean, crouching, jumping (knee tuck), falling,
landing squash, hurt flinches, and violent deaths. On death they are either
knocked flying and tumble with flailing limbs, crumple at the knees, or spin
and topple. When gibbed, they burst into their actual body parts (head, limbs,
and tail), which bounce around the arena leaving blood trails.

## Settings

"Settings & controls" (main menu, or Esc in game) has com_maxfps, sensitivity
(Q3 scale, `m_yaw 0.022`), FOV (Q3-style 4:3 horizontal), volume, invert,
auto-hop, and HUD toggles. **Reduce flashing** (for photosensitive players, on by
default when the system asks for reduced motion) stops strobing and flickering
lamps, drops rapid muzzle/crackle flashes, softens explosion flashes and the
damage flash, and stops every blinking HUD element. Every action can be rebound, two binds each, to a
key, a mouse button, or the scroll wheel. Settings and your beast are saved in
`localStorage`.

**Environmental audio** (on by default; `client/audio-env.js`): a few times a
second 12 rays from your ear (a horizontal ring, straight up, three diagonals)
measure the space and crossfade three generated reverbs (small room, hall,
outdoors), with a flutter echo between a corridor's walls. A sound behind a
wall (a trace from your ear, plus a reverse and two offset traces for how thick
the wall is and whether sound gets around it) comes through lowpassed and
quieter, with more of it in the reverb; loops, map speakers and voice chat
follow it too. Off: one arena reverb, no occlusion.

Default controls: WASD to move, Space or right mouse to jump, Ctrl to
crouch, left mouse to fire, wheel to cycle weapons, R for the last weapon, Tab
for scores, T or Enter to chat, Y for team chat, V to talk. Weapons sit on
letter keys next to WASD, with the number keys as second binds: 1 gauntlet,
G (2) machinegun, X (3) shotgun, Z (4) grenade launcher, E (5) rocket
launcher, F (6) lightning gun, Q (7) railgun, C (8) plasma gun, 9 BFG.

## Networking

The room (`shared/room.js`) is authoritative for health, armor, ammo, items,
missiles, hitscan, and scoring. It runs on the Node server, or in a Web Worker
for solo play. Shots are checked against where the shooter saw the other
players, rewinding their positions by up to 300 ms (lag compensation).

Clients simulate their own movement and missiles locally, so input has zero
added latency, and report their state at about 66 Hz. The server ticks at
about 62 Hz, sends events every tick, and sends snapshots at about 31 Hz.
Clients draw other players 50 ms in the past, with interpolation, and with
extrapolation to cover short gaps. Sockets use `TCP_NODELAY`.

### Protocol v2 (binary delta snapshots)

The server advertises `proto: 2` in `welcome`, a client asks for it in
`hello`, and the room says which one a client gets in `joined` (older
clients keep the JSON protocol 1). In v2 (`shared/netcodec.js`):

- **Snapshots are binary** and quantized: positions to 1/8 unit, velocities
  to whole units, angles to 360/65536 degrees, flags in bits. Each carries a
  sequence number and the server time; the client's own block (health,
  armor, ammo, weapons, powerup timers) rides in it too.
- **Deltas against the last acknowledged snapshot** (Quake 3 style). The
  client's state message carries the newest snapshot it has; the server
  keeps a ring of the last 32 snapshots it sent each client and sends only
  the fields that changed since the acknowledged one, naming it. The client
  keeps its own ring, so a lost or reordered snapshot costs only its own
  update. No acknowledgement, or one older than the ring: a full snapshot.
- **Culling** (`shared/interest.js`): a player isn't sent to a client whose
  PVS (the map's visibility rows the renderer uses) can't see them, unless
  they're within earshot (1200 units, 1600 for two voice-chat users), a
  teammate, carrying a flag, or the client is spectating, or it's the
  intermission. That also keeps wallhack data off the wire. The client
  hides a culled player until they're back.
- **One datagram**: a snapshot over 1150 bytes sends the most important
  players first (near, in sight, teammates) and the rest over the next
  ones, oldest first.
- **Must-arrive data** (events, items, scores, flags, team scores) goes as
  JSON on the socket, only when there is some; chat, joins, settings, votes
  and signalling are unchanged.
- **State up** is binary (about 35 bytes), and an unchanged state (standing
  still) is only repeated every 100 ms.
- **Adaptive rate**: a client whose socket is backed up or whose
  acknowledgements lag gets every other snapshot for 2 s; the main thread
  also drops binary snapshots to a backed-up socket (the next delta still
  works). The snapshot and state frames can be lost or reordered as they
  are, so they ride UDP when there is some (below).

In an 8-player room a client gets about 4-5 KB/s and sends about 2 KB/s
(protocol 1: about 30-40 KB/s and 7 KB/s); in a 16-player room about 10 KB/s
(protocol 1: about 57 KB/s). Player-hosted rooms (binary frames on the
data channels and the relay) and solo play use v2 too.

### Room threads

The main thread (`server/app.js`) keeps the HTTP server, every WebSocket, the
lobby, the map library and player-hosted signalling. Server rooms run on a
pool of worker threads (`server/rooms.js`, `server/room-worker.js`), several
per thread; a new room goes to the least loaded thread. The main thread
passes each client's frames to its room's thread as they came in (text
unparsed, voice as bytes) and sends the thread's output straight to the
sockets: the strings the room built, tagged with room code and client id.
Both directions are batched per turn of the event loop, so output from a
tick reaches the sockets in the same tick. Threads report room summaries
(players, mode, map, privacy) and closures back for the lobby list.

The map library itself loads on a short-lived thread
(`server/maplib-worker.js` runs `server/maplib.js`); the main thread keeps
only each map's JSON, the browsers' compressed binaries, and each pack's
brush table and PVS as typed arrays (`server/maplibrary.js`), so its heap is
~15 MB instead of ~400 MB of brush objects for every GC to walk.
A thread gets a Q3 map from the main thread: the arena's JSON (spawns,
items, movers...) and its pack's brush table and PVS in a `SharedArrayBuffer`, made
once per pack and posted without copying. The thread rebuilds the brushes and
collision BVH once per pack (up to ~70 ms for the biggest RA3 packs, blocking
that thread's other rooms once) and keeps a small LRU of packs. A map vote
for a pack the thread lacks fetches it first. Each thread builds its own bot
nav graph per map (one 3 ms slice per room tick). The mode guard (1v1 vs
FFA / team caps) runs inside the room, so host settings and votes both
respect it. `BEASTWARS_ROOM_THREADS=0` runs everything on the main thread.

Measured locally (Ryzen 9800X3D, `node:22-alpine` in Docker, 5 TDM arenas
with 1 scripted human + 7 bots on cpm4a plus 10 1v1 rooms with 2 scripted
humans, 60 s): tick interval p99 17-18 ms with 6 threads, 31 of 56k ticks
over 20 ms, main-thread lag p99 ~1 ms, about 0.5 core in all; RSS about
1.3 GB, against 1.0 GB single-threaded (each thread holds ~40 MB of heap
plus its map packs). The VPS runs this code ~10x slower per core and its
timers alone jitter (an idle 16 ms `setInterval` has p99 35-45 ms there), so
don't read the local numbers as VPS capacity.

### UDP (server rooms)

WebSockets run over TCP, so a lost packet delays the packets after it
("head-of-line blocking"); on bad Wi-Fi that shows up as short stalls. So
server rooms also speak UDP: a WebRTC data channel between the browser and
the server (`server/rtc.js`, with `node-datachannel` on the main thread next
to the sockets; `client/rtc.js` `ServerUdp` in the browser).

- **Signalling** rides the WebSocket as `srtc` messages. `welcome` says
  `udp: true` when the server offers it. The client makes the offer (right
  after `welcome`, still in the lobby), the server answers with a single
  candidate, its public address and the UDP port. Every client shares that
  one port (ICE UDP mux), so the host publishes one UDP port.
- **Channels** are the same pair player-hosted rooms use (negotiated, no
  in-band setup): 0, reliable and ordered, unused for now, and 1, unordered
  with no retransmits. Channel 1 carries binary snapshots (tag 2) and
  relayed voice (tag 1) down, and the client's state (tag 3) and voice up.
  State from the channel goes into the room exactly like state from the
  socket, so the room's sequence check (an older state than one applied is
  dropped) covers both paths. **Everything else stays on the WebSocket**:
  the lobby, `joined`, events, items, scores, chat, votes, pings.
- **Fallback**: the WebSocket is the session. Not open within 5 s (the
  server gives up after 10 s), closed, or failed: the frames go over the
  socket again, silently, and the client tries again after 15 s, 30 s, 1,
  2 and 5 min. During an ICE blip both sides use the socket until it
  recovers. The server closes the connection when the socket closes.
- **Limits**: one connection per client (a new offer replaces the old one),
  `BEASTWARS_UDP_MAX` in all, a 10 s connect timeout, signalling rate
  limited per client (40 messages burst, 10/s; offers 3 burst, one per 10 s),
  SDP and candidate sizes capped, frames up at most 2 KB.
- **Switches**: Settings, "Fast connection (UDP)" (on by default), and
  `?udp=0` in the URL turn it off. The FPS & ping line shows what carries
  the snapshots: `UDP` or `TCP` (`P2P` / `relay` in player-hosted rooms).

Measured locally (`node:22-alpine` server and a scripted client in two
Docker containers, `tc netem` on both directions: 20 ms +-5 ms each way and
Gilbert-Elliott burst loss, mean burst ~2 packets; one UDP and one
WebSocket player side by side in the same room with 6 bots, 60 s each).
Snapshot age is the arrival delay over the fastest one seen:

| Link | Transport | Age p50 | Age p99 | Age max | Gaps > 100 ms | Snapshots lost |
|---|---|---|---|---|---|---|
| +40 ms RTT, jitter | UDP | 21 ms | 37 ms | 88 ms | 1 | 1 |
| | TCP | 17 ms | 32 ms | 94 ms | 2 | 0 |
| + 1.8% loss | UDP | 20 ms | 33 ms | 44 ms | 1 | 36 (2%) |
| | TCP | 18 ms | 92 ms | 338 ms | 19 | 0 |
| + 4.6% loss | UDP | 16 ms | 33 ms | 95 ms | 5 | 75 (4%) |
| | TCP | 20 ms | 122 ms | 344 ms | 46 | 0 |

Over UDP a lost snapshot is simply skipped (the next delta still decodes,
and the client extrapolates across the ~32 ms hole); over TCP it arrives
late and holds up the ones behind it, which is what the tail and the stalls
show.

### Player-hosted rooms (peer to peer)

When you create an arena, **Host** picks where it runs: on the server
(recommended), or on **your computer**. A player-hosted room runs the same
room code as solo play, in a Web Worker in the host's browser. Other players
connect straight to the host over WebRTC data channels (public STUN), with
two channels per player: a reliable ordered one for events, chat and
settings, and an unreliable one (`maxRetransmits: 0`) for the high-rate state
(the players' `st` and the positions in `snap`). The messages are the same as
over the WebSocket; anything over about 15 KB (the `joined` message) is sent
in chunks. The server lists the room (marked P2P, with the host's name) and
forwards the WebRTC signalling. It doesn't run the game.

If a player's data channel doesn't open within 10 s (strict NAT), the server
relays that player's traffic (`p2prelay`), capped at 64 KB/s per room, with
snapshots at half rate. The player is told the connection is relayed. Voice
chat works as in server rooms: it's signalled through the host's room, and
its relay frames ride the data channel. The trade-offs: it's the host's game
(the host could cheat), and when the host leaves or closes the tab, the game
ends for everyone ("Host left, game over"). There's no host migration. It's
good for playing with friends and on a LAN. `?p2prelay=1` forces the relay
(for testing).

## Voice chat

Proximity voice (`client/voice.js`), off by default: turn it on under
Settings > Voice chat, then hold **V** in an online match to talk (or pick
voice activation). Your voice comes from your beast's head: full volume within
200 units, fading to silence at 1500, quieter and muffled through walls. The
settings pick the microphone, test it with a level meter, set mic volume,
noise suppression and echo cancellation, and let you hear only teammates.
Mute players from the pause menu (for this browser session).

Audio goes peer to peer over WebRTC (Opus, public STUN), signalled through the
game socket, and only to players in hearing range (everyone in rooms of up to
5). When two players can't connect, or one picks "Hide my IP", that pair's
voice goes through the server as binary WebSocket frames (WebCodecs Opus,
about 3 KB/s; 8 kHz mu-law without WebCodecs, about 8 KB/s), capped per
player. The mic opens only when you first talk (or test it), sends nothing
while you're silent, and closes when you leave the match. The dead are heard
at their body for 5 s; spectators talk only among themselves. Solo play has
no voice chat.

## Layout

```
shared/   pmove.js (Q3 movement), collision.js (brush traces + BVH), game.js (weapons, items,
          missiles), maps.js (the map list), appearance.js (character parts),
          room.js (authoritative game room), bots.js (bot AI), netcodec.js (protocol v2),
          interest.js (snapshot culling)
server/   index.js (entry), app.js (static + WebSocket lobby), rooms.js / room-worker.js (room threads),
          mapstore.js (maps for room threads), pools.js (arena caps), roomstats.js (tick timing),
          pk3.js / bsp.js / images.js / maplib.js (Quake 3 map import + item placement, run on
          maplib-worker.js), maplibrary.js (the main thread's lean view of it)
client/   game.js (frame loop, prediction, interpolation), mapload.js, render/ (models, world,
          effects, materials, weapons), models/ (glb parts, guns, pickups), audio.js + sounds/, hud.js, ui/icons.js, input.js,
          settings.js, voice.js (voice chat), main.js (menus), menubots.js (attract mode), local/worker.js +
          localnet.js (solo play), sw.js (offline cache)
```

Assets: the beasts are built in code on a procedural rig, wearing parts and
gear from a hand-modelled Blender library (`client/models/beastparts.glb`,
`beastbody.glb`; made with `tools/beastparts/`, packed with meshopt by
`tools/beastparts/pack.mjs`). The Gauntlet's chainsaw and the BFG are modelled
(`guns.glb`); the other guns, the rockets and grenades and the armor and health
pickups are Meshy AI models (`client/models/item_*.glb`, `?meshyguns=0` for the
modelled guns). Weapon, animal, announcer and music sounds are recordings in
`client/sounds/`; the rest of the audio is synthesized. Map surfaces are still
procedural. Imported Q3 maps belong to their authors. `maps/*.pk3` is
gitignored.

## Licence

The code is free software under the GNU General Public License, version 2 or
later ([LICENSE](LICENSE)). It has to be: the movement, collision, bots,
movers and game rules are ports of the
[Quake III Arena source code](https://github.com/id-Software/Quake-III-Arena)
(id Software, GPL). [NOTICE.md](NOTICE.md) lists what comes from where, the
libraries, and the terms for the art and sound, which are not under the GPL.
Beastwars is not affiliated with id Software.
