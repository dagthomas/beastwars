// HTTP static server + WebSocket lobby on one port (server/index.js starts
// it; tests start their own on a spare port). Server-hosted rooms run on
// room threads (server/rooms.js); player-hosted ones in the host's browser
// (server/hosted.js).

import http from 'node:http';
import path from 'node:path';
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks';
import { WebSocketServer } from 'ws';
import { setMapProvider, BOT_ID_BASE } from '../shared/room.js';
import { sanitizeAppearance } from '../shared/appearance.js';
import { MAP_LIST, knownMap } from '../shared/maps.js';
import { sanitizeWeaponSettings, sanitizePowerups } from '../shared/game.js';
import { sanitizeHitboxes } from '../shared/hitbox.js';
import { sanitizeMode } from '../shared/modes.js';
import { loadMapLibrary, packBinary, getAnyMap } from './maplibrary.js';
import { PROTO, TAG_STATE, TAG_VOICE } from '../shared/netcodec.js';
import { HostedRooms } from './hosted.js';
import { RoomHost, defaultThreads } from './rooms.js';
import { poolCaps, poolOf, fullText, POOL_NAMES } from './pools.js';
import { ServerRtc } from './rtc.js';
import { staticFiles } from './static.js';
import { moduleGraph, withPreloads } from './preload.js';

// UDP (WebRTC data channels, server/rtc.js) for server rooms: BEASTWARS_UDP=1,
// on BEASTWARS_UDP_PORT (one port for every client), reachable at BEASTWARS_PUBLIC_IP
function udpConfig(env = process.env) {
  return {
    enabled: env.BEASTWARS_UDP === '1',
    port: Number(env.BEASTWARS_UDP_PORT) || 40000,
    publicIp: env.BEASTWARS_PUBLIC_IP || '',
    max: Number(env.BEASTWARS_UDP_MAX) || 256,
    perIp: Number(env.BEASTWARS_UDP_PER_IP) || undefined, // (server/rtc.js PER_IP)
  };
}

const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
// a proxy's address (Caddy on the docker network, Traefik): loopback or private
const isPrivate = (a) => isLoopback(a) || /^(::ffff:)?(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a) || /^f[cd][0-9a-f]{2}:/i.test(a);
// The client's address. Behind the proxy every socket comes from it: then
// the address it appended to X-Forwarded-For (the last one; earlier ones are
// whatever the client sent)
export function clientIp(req) {
  const remote = req.socket.remoteAddress || '';
  const xff = req.headers['x-forwarded-for'];
  if (!xff || !isPrivate(remote)) return remote;
  const last = String(xff).split(',').pop().trim();
  return last || remote;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
};

export function startServer({
  root, port = 3000, threads = defaultThreads(), caps = poolCaps(), loadMaps = true,
  stats = process.env.BEASTWARS_STATS === '1', log = console.log, udp = udpConfig(),
  firstClientId = 1, // (tests start near the end of the id range)
  // minified scripts and styles: in production (BEASTWARS_MINIFY=0 turns it off)
  minify = process.env.BEASTWARS_MINIFY ? process.env.BEASTWARS_MINIFY === '1' : process.env.NODE_ENV === 'production',
} = {}) {
  // Quake 3 maps dropped into ./maps (as .pk3) become playable arenas
  setMapProvider(getAnyMap);
  const MOUNTS = [
    ['/vendor/three/', path.join(root, 'node_modules/three/build')],
    ['/vendor/three-addons/', path.join(root, 'node_modules/three/examples/jsm')],
    ['/vendor/fonts/', path.join(root, 'node_modules/@fontsource')],
    ['/shared/', path.join(root, 'shared')],
    ['/', path.join(root, 'client')],
  ];

  // the page lists main.js's whole import graph as modulepreloads (resolved
  // with the page's own import map), so it downloads in one round trip
  const page = path.join(root, 'client', 'index.html');
  const preloads = (file, body) => {
    if (file !== page) return body;
    const html = body.toString('utf8');
    let imports = {};
    try { imports = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports; } catch { /* no import map */ }
    return Buffer.from(withPreloads(html, moduleGraph(MOUNTS, imports, '/main.js')));
  };
  const serveStatic = staticFiles({ minify, transform: preloads });
  // (from three's build folder only the two files the client loads)
  if (minify) serveStatic.warm([path.join(root, 'client'), path.join(root, 'shared'), path.join(root, 'node_modules/three/build/three.core.js'), path.join(root, 'node_modules/three/build/three.module.js')]);

  // main-thread event loop lag (debug stats)
  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
  // main-thread garbage collection (debug stats): pauses since the last read
  const gc = { n: 0, ms: 0, max: 0 };
  const gcObs = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) { gc.n++; gc.ms += e.duration; gc.max = Math.max(gc.max, e.duration); }
  });
  try { gcObs.observe({ entryTypes: ['gc'] }); } catch { /* no gc entries here */ }

  const server = http.createServer((req, res) => {
    let url;
    try { url = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    if (url === '/') url = '/index.html';
    // debug stats (tick timing per room, threads' CPU, memory): with
    // BEASTWARS_STATS=1, or from inside the box (e.g. docker exec ... wget)
    if (url === '/debug/stats' && (stats || isLoopback(req.socket.remoteAddress))) {
      host.stats().then((s) => {
        // (the histogram's samples include its 10 ms resolution: the lag is what's over it)
        const ms = (v) => Math.max(0, Math.round((v - 10e6) / 1e4) / 100);
        s.mainLoopDelay = { p50: ms(loopDelay.percentile(50)), p99: ms(loopDelay.percentile(99)), max: ms(loopDelay.max), mean: ms(loopDelay.mean) };
        loopDelay.reset();
        s.mainGc = { count: gc.n, ms: Math.round(gc.ms * 10) / 10, max: Math.round(gc.max * 10) / 10 };
        gc.n = 0; gc.ms = 0; gc.max = 0;
        s.cpu = process.cpuUsage();
        s.clients = wss.clients.size;
        if (rtc) s.udp = { conns: rtc.size, ...rtc.stats };
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(s));
      });
      return;
    }
    const bsp = url.match(/^\/bspdata\/([a-z0-9_.-]+)\.bwm$/i);
    if (bsp) {
      const bin = packBinary(bsp[1].toLowerCase());
      if (!bin) { res.writeHead(404).end('no such map'); return; }
      // revalidated with an ETag, so a map is only downloaded once per version
      const common = { ETag: bin.etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding', 'Cross-Origin-Resource-Policy': 'same-origin' };
      if (req.headers['if-none-match'] === bin.etag) { res.writeHead(304, common).end(); return; }
      const useBr = bin.br && /\bbr\b/.test(req.headers['accept-encoding'] || '');
      const data = useBr ? bin.br : bin.gzip;
      res.writeHead(200, {
        ...common, 'Content-Type': 'application/octet-stream', 'Content-Encoding': useBr ? 'br' : 'gzip', 'Content-Length': data.length,
      });
      res.end(data);
      return;
    }
    for (const [prefix, dir] of MOUNTS) {
      if (!url.startsWith(prefix)) continue;
      const file = path.resolve(dir, '.' + url.slice(prefix.length - 1));
      if (!file.startsWith(dir + path.sep)) break; // path traversal guard
      serveStatic(req, res, file, {
        'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/',
        // cross-origin isolation enables SharedArrayBuffer/Atomics.wait for the frame timer
        'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
      });
      return;
    }
    res.writeHead(404).end('not found');
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

  const lobby = new Set(); // clients not in a room
  // Connection ids: 1 .. BOT_ID_BASE - 1, so a player never shares an id with
  // a bot (bots count up from BOT_ID_BASE); past the end they wrap round,
  // skipping ids still connected
  const liveIds = new Set();
  let nextId = Math.max(1, Math.min(BOT_ID_BASE - 1, firstClientId | 0));
  function newClientId() {
    for (;;) {
      const id = nextId;
      nextId = nextId >= BOT_ID_BASE - 1 ? 1 : nextId + 1;
      if (!liveIds.has(id)) { liveIds.add(id); return id; }
    }
  }
  // UDP for server rooms (null: off, everyone on the WebSocket)
  let rtc = null;
  const rtcReady = !udp?.enabled ? Promise.resolve() : ServerRtc.create({
    ...udp, log,
    send: (client, d) => client.send({ type: 'srtc', d }),
    inRoom: (client) => !!client.room, // (a server room: a player-hosted one is the host's business)
    // (state and voice up, into the same path as the WebSocket's binary frames)
    onBinary: (client, u8) => { if (client.room && (u8[0] === TAG_STATE || u8[0] === TAG_VOICE)) host.binary(client, client.room, u8); },
  }).then((r) => { rtc = r; }, (e) => { log(`UDP: off (${e.message})`); });
  const host = new RoomHost({
    threads, caps, mapFor: getAnyMap, log,
    onChanged: () => broadcastRooms(),
    onClosed: () => broadcastRooms(),
    // the room was gone by the time the join reached it (or it failed under its players)
    onJoinFailed(client, message) {
      client.room = null;
      rtc?.drop(client, 'left');
      lobby.add(client);
      client.send({ type: 'error', message });
      client.send({ type: 'left', rooms: roomList(client), total: openCount(), ...serverRoomsInfo() });
    },
  });
  // player-hosted rooms: listed here, played in the host's browser
  const hosted = new HostedRooms({
    makeCode: () => makeCode(),
    toLobby(client, reply) {
      lobby.add(client);
      if (reply) client.send({ ...reply, rooms: roomList(client), total: openCount() });
    },
    changed: () => broadcastRooms(),
  });

  if (loadMaps) {
    loadMapLibrary(root).then(() => {
      host.setMapList(MAP_LIST);
      log(`Map library ready: ${MAP_LIST.length} maps`);
    });
  }

  function makeCode() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    for (;;) {
      let c = '';
      for (let i = 0; i < 4; i++) c += A[Math.floor(Math.random() * A.length)];
      if (!host.has(c) && !hosted.has(c)) return c;
    }
  }

  // a frag / time limit: 0 is none (not the default), missing is the default
  const limit = (v, max, def) => (v == null || v === '' ? def : Math.max(0, Math.min(max, Math.floor(Number(v)) || 0)));
  const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

  // The lobby shows at most 5 open arenas: rooms with space first, in a
  // random order that's fixed per player (so the list doesn't jump around
  // and players spread over the arenas). Private rooms are join-by-code.
  const LIST_MAX = 5;
  // Arenas on our own server are limited per pool (server/pools.js): 1v1
  // and the rest (FFA / team). Past that, new arenas are player-hosted
  // (peer-to-peer). Private server rooms count too. serverRooms /
  // serverMax are the totals (older clients read those), serverPools has
  // each pool's { rooms, max }.
  const serverRoomsInfo = () => {
    const pools = host.pools();
    return { serverRooms: host.size, serverMax: caps.duel + caps.arena, serverPools: pools };
  };
  function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
  // (player-hosted rooms are listed alongside, marked p2p with the host's name)
  function roomList(client) {
    const open = [...host.values()].filter((p) => !host.isPrivate(p)).map((p) => host.summary(p))
      .concat([...hosted.values()].filter((h) => !h.info.private).map((h) => h.summary()));
    const seed = client?.seed ?? 0;
    const full = (r) => (r.players >= r.maxPlayers ? 1 : 0);
    open.sort((a, b) => full(a) - full(b) || hashStr(a.code + seed) - hashStr(b.code + seed));
    return open.slice(0, LIST_MAX).map(({ private: _p, ...r }) => r);
  }
  function openCount() {
    let n = 0;
    for (const p of host.values()) if (!host.isPrivate(p)) n++;
    for (const h of hosted.values()) if (!h.info.private) n++;
    return n;
  }
  // (coalesced: many rooms can change in one turn of the event loop)
  let broadcastQueued = false;
  function broadcastRooms() {
    if (broadcastQueued) return;
    broadcastQueued = true;
    setImmediate(() => {
      broadcastQueued = false;
      const total = openCount(), info = serverRoomsInfo();
      for (const c of lobby) if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ type: 'rooms', rooms: roomList(c), total, ...info }));
    });
  }

  wss.on('connection', (ws, req) => {
    // no Nagle batching: small game packets leave immediately
    req.socket.setNoDelay(true);
    const client = {
      id: newClientId(), ip: clientIp(req), ws, name: 'Beast', appearance: sanitizeAppearance(null), room: null, seed: Math.random().toString(36).slice(2),
      proto: 1, // 2 once the client asks for binary delta snapshots (shared/netcodec.js)
      send(obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); },
      // a binary frame from the room: true when it went over UDP instead (server/rtc.js)
      udp(d) { return !!rtc && rtc.sendUnreliable(client, d); },
    };
    lobby.add(client);
    client.send({ type: 'welcome', id: client.id, proto: PROTO, udp: !!rtc, maps: MAP_LIST, rooms: roomList(client), total: openCount(), ...serverRoomsInfo() });

    ws.on('message', (data, isBinary) => {
      // binary frames are a v2 client's state (shared/netcodec.js) or
      // relayed voice (voice chat's fallback when WebRTC can't connect two
      // players); the room checks them
      if (isBinary) {
        if (client.room) host.binary(client, client.room, data);
        else hosted.onBinary(client, data); // (a player-hosted room's relay)
        return;
      }
      const text = data.toString();
      // UDP signalling (server/rtc.js), in the lobby and in rooms alike
      if (text.startsWith('{"type":"srtc"')) {
        if (!rtc) return;
        let msg;
        try { msg = JSON.parse(text); } catch { return; }
        rtc.signal(client, msg?.d);
        return;
      }
      // in a room on a thread: straight through, the thread parses it
      // (only 'leave' is the lobby's own business)
      if (client.room?.worker && !text.includes('leave')) { host.message(client, client.room, null, text); return; }
      let msg;
      try { msg = JSON.parse(text); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;

      if (client.room) {
        if (msg.type === 'leave') { leaveRoom(client); return; }
        host.message(client, client.room, msg, text);
        return;
      }
      // hosting a room, or joined to one: signalling and the relay fallback
      if (hosted.onMessage(client, msg)) return;

      switch (msg.type) {
        case 'hello':
          client.name = clean(msg.name, 16) || 'Beast';
          client.appearance = sanitizeAppearance(msg.appearance);
          client.proto = msg.proto === PROTO ? PROTO : 1;
          break;
        case 'list':
          client.send({ type: 'rooms', rooms: roomList(client), total: openCount(), ...serverRoomsInfo() });
          break;
        case 'create': {
          const mode = sanitizeMode(msg.mode);
          const pool = poolOf(mode);
          if (host.counts()[pool] >= caps[pool]) {
            client.send({ type: 'error', code: 'servers_full', pool, message: `${fullText(pool, caps)}: host it on your computer (peer-to-peer) instead`, ...serverRoomsInfo() });
            break;
          }
          const map = knownMap(msg.map) ? msg.map : MAP_LIST[0]?.id;
          if (!map) {
            client.send({ type: 'error', code: 'no_maps', message: 'This server has no maps' });
            break;
          }
          client.watch = false;
          const code = makeCode();
          const p = host.create(code, {
            name: clean(msg.name, 24) || `${client.name}'s arena`,
            map,
            fraglimit: limit(msg.fraglimit, 100, 20),
            timelimit: limit(msg.timelimit, 60, 10),
            maxPlayers: Math.max(2, Math.min(16, Number(msg.maxPlayers) || 8)),
            private: !!msg.private,
            ...sanitizeWeaponSettings(msg.weapons, msg.loadout),
            powerups: sanitizePowerups(msg.powerups),
            bots: Math.max(0, Math.min(15, Number(msg.bots) || 0)),
            warmup: msg.warmup !== false,
            mode,
            promode: !!msg.promode,
            hitboxes: sanitizeHitboxes(msg.hitboxes),
            headshots: !!msg.headshots,
            capturelimit: msg.capturelimit,
            botSkill: Math.max(0, Math.min(3, Number(msg.botSkill ?? 1) || 0)),
          });
          joinRoom(client, p);
          break;
        }
        case 'host': // a player-hosted room: the match runs in this player's browser
          lobby.delete(client);
          hosted.create(client, msg);
          break;
        case 'join': {
          const code = String(msg.code || '').toUpperCase();
          // watch: spectate only (doesn't take a slot, so a full room can be watched;
          // a private room still needs its code, as for playing)
          client.watch = !!msg.watch;
          const hr = hosted.get(code);
          if (hr) { if (hosted.join(client, hr)) lobby.delete(client); break; }
          const p = host.get(code);
          if (!p) { client.send({ type: 'error', message: 'Room not found' }); break; }
          if (!client.watch && host.humans(p) >= host.maxPlayers(p)) { client.send({ type: 'error', message: 'Room is full' }); break; }
          joinRoom(client, p);
          break;
        }
        case 'ping':
          client.send({ type: 'pong', c: msg.c, s: 0 });
          break;
      }
    });

    ws.on('close', () => {
      liveIds.delete(client.id);
      rtc?.drop(client, null);
      lobby.delete(client);
      if (client.room) leaveRoom(client, true);
      hosted.disconnect(client);
    });
  });

  function joinRoom(client, p) {
    lobby.delete(client);
    host.join(client, p);
    broadcastRooms();
  }

  function leaveRoom(client, disconnected = false) {
    host.leave(client, client.room);
    rtc?.drop(client, disconnected ? null : 'left'); // (UDP is for a room: back in the lobby, none)
    if (!disconnected) {
      lobby.add(client);
      client.send({ type: 'left', rooms: roomList(client), total: openCount(), ...serverRoomsInfo() });
    }
    broadcastRooms();
  }

  const ready = new Promise((resolve) => server.listen(port, () => resolve(server.address().port))).then(async (p) => { await rtcReady; return p; });
  return {
    server, wss, host, ready, POOL_NAMES,
    get rtc() { return rtc; },
    async close() {
      for (const c of wss.clients) c.terminate();
      wss.close();
      await new Promise((r) => server.close(r));
      loopDelay.disable();
      gcObs.disconnect();
      await host.close();
      rtc?.close();
    },
  };
}
