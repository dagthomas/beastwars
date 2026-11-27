// Solo play: runs the authoritative game room (and its bots) inside a Web
// Worker in the player's own browser. It speaks the same message protocol
// as the WebSocket server, so the game client can't tell the difference.
//
// A player-hosted room runs here too (create with hosted: true). Remote
// players are room clients whose messages the host's main thread bridges
// to and from their WebRTC data channels (client/p2pnet.js), as objects:
//   in:  {k:'add', id, name, appearance, proto, watch}  {k:'msg', id, s}  {k:'bin', id, b}  {k:'drop', id}
//   out: {k:'to', id, s, u?}  {k:'to', id, b}  {k:'reject', id, message}  {k:'info', info}
// (strings and binary to/from the host's own game stay as in solo play)
//
// A bug in the room must not leave a frozen match behind: as on the server's
// room threads (server/room-worker.js), a throw out of the room's tick stops
// the room, is logged, and its players (the page's own, and a hosted room's
// remote ones) are told ('error', then 'left'): their games end cleanly and
// the worker takes the next match. A message, join or leave that throws is
// logged and dropped; the room plays on.
import { Room, setMapProvider } from '/shared/room.js';
import { splitSnap } from '/shared/p2p.js';
import { getMap } from '/shared/maps.js';
import { PROTO } from '/shared/netcodec.js';
import { loadClientMap } from '../mapload.js';

const maps = new Map(); // id -> map loaded for the room
setMapProvider((id) => maps.get(id) || getMap(id));

async function ensureMap(id) {
  if (maps.has(id)) return;
  maps.set(id, await loadClientMap(id));
}

const post = (obj) => postMessage(typeof obj === 'string' ? obj : JSON.stringify(obj));
const client = {
  id: 1, name: 'Beast', appearance: null, proto: 1,
  ws: { readyState: 1, send: (s) => postMessage(s) },
  send: (o) => post(o),
};
let room = null;

const STOPPED = 'The match stopped: an error in the game (details in the console)';

// a room call that may throw: logged and dropped (the room plays on)
function guard(what, fn) {
  try { return fn(); } catch (e) { console.error(`room ${room?.code ?? ''}: ${what} failed: ${e?.stack || e}`); return undefined; }
}

// The room threw out of its tick (Room.crash): it's stopped; everyone in it goes back
function roomFailed(r, err) {
  console.error(`room ${r.code} failed: ${err?.stack || err}`);
  if (room !== r) return;
  room = null;
  clearInterval(infoTimer);
  for (const [id, c] of [...peers]) {
    peers.delete(id);
    c.send({ type: 'error', message: STOPPED });
    c.send({ type: 'left', rooms: [] });
    c.ws.readyState = 3;
  }
  post({ type: 'error', message: STOPPED });
  post({ type: 'left', rooms: [] });
}

// ---- player-hosted rooms: remote players
const peers = new Map(); // room id -> client
let infoTimer = 0;

// the room -> a remote player: snapshots split into their reliable part
// (events, items, scores) and the unreliable rest
function toPeer(id, s) {
  if (typeof s !== 'string') { // relayed voice, a v2 snapshot: the unreliable channel
    const u8 = s instanceof Uint8Array ? s : new Uint8Array(s);
    postMessage({ k: 'to', id, b: u8.slice().buffer });
    return;
  }
  if (s.startsWith('{"type":"snap"')) {
    const snap = JSON.parse(s);
    // (v2: the players are in the binary snapshot; this is all must-arrive)
    if (!snap.p.length && !snap.me) { postMessage({ k: 'to', id, s }); return; }
    const { rel, unrel } = splitSnap(snap);
    if (rel) postMessage({ k: 'to', id, s: JSON.stringify(rel) });
    postMessage({ k: 'to', id, s: JSON.stringify(unrel), u: 1 });
    return;
  }
  postMessage({ k: 'to', id, s });
}

function onBridge(m) {
  const c = peers.get(m.id);
  switch (m.k) {
    case 'add': {
      if (!room || c) return;
      // (a watcher, spectate-only, doesn't take a slot)
      if (!m.watch && room.humans().length >= room.settings.maxPlayers) { postMessage({ k: 'reject', id: m.id, message: 'Room is full' }); return; }
      const pc = {
        id: m.id, name: String(m.name || 'Beast').slice(0, 16), appearance: m.appearance, lastQ: -1, proto: m.proto === PROTO ? PROTO : 1, watch: !!m.watch,
        ws: { readyState: 1, send: (s) => toPeer(m.id, s) },
        send: (o) => toPeer(m.id, JSON.stringify(o)),
      };
      peers.set(m.id, pc);
      guard('a join', () => { room.addPlayer(pc); room.syncBots(); }); // (bots make room for humans)
      postInfo();
      return;
    }
    case 'msg': {
      if (!c || !room) return;
      let msg;
      try { msg = JSON.parse(m.s); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'leave') { dropPeer(m.id); return; }
      // state rides the unreliable channel: ignore any that arrive out of order
      if (msg.type === 'st' && Number.isFinite(msg._q)) { if (msg._q <= c.lastQ) return; c.lastQ = msg._q; }
      guard(`'${msg.type}'`, () => room.onMessage(c, msg));
      if (msg.type === 'play') postInfo(); // a watcher joined the game: the lobby's counts change
      return;
    }
    case 'bin':
      if (c && room && m.b) guard('a binary frame', () => room.onBinary(c, new Uint8Array(m.b)));
      return;
    case 'drop':
      dropPeer(m.id);
      return;
  }
}

function dropPeer(id) {
  const c = peers.get(id);
  if (!c) return;
  peers.delete(id);
  c.ws.readyState = 3;
  if (room) { guard('a leave', () => { room.removePlayer(c); room?.syncBots(); }); postInfo(); }
}

// what the lobby lists for this room, as it changes
function postInfo() {
  if (!room) return;
  const s = room.settings;
  postMessage({ k: 'info', info: {
    name: s.name, map: s.map, mode: s.mode, fraglimit: s.fraglimit, timelimit: s.timelimit, private: !!s.private,
    weapons: s.weapons, loadout: s.loadout, powerups: s.powerups !== false, promode: !!s.promode, hitboxes: s.hitboxes, headshots: !!s.headshots, bots: room.bots.size, watchers: room.watchers().length,
  } });
}

self.onmessage = (e) => {
  // (async: a throw here would only be an unhandled rejection in the worker)
  return onMessage(e).catch((err) => console.error(`solo worker: a message failed: ${err?.stack || err}`));
};

async function onMessage(e) {
  if (e.data && typeof e.data === 'object' && !(e.data instanceof ArrayBuffer) && e.data.k) { onBridge(e.data); return; }
  // the host's own relayed voice, or its v2 state
  if (e.data instanceof ArrayBuffer) { if (room) guard('a binary frame', () => room.onBinary(client, new Uint8Array(e.data))); return; }
  let msg;
  try { msg = JSON.parse(e.data); } catch { return; }
  if (!msg || typeof msg.type !== 'string') return;
  if (room && msg.type !== 'leave' && !(msg.type === 'settings' && msg.map && !maps.has(msg.map))) {
    guard(`'${msg.type}'`, () => room.onMessage(client, msg));
    return;
  }
  switch (msg.type) {
    case 'hello':
      client.name = String(msg.name || 'Beast').slice(0, 16);
      client.appearance = msg.appearance;
      client.proto = msg.proto === PROTO ? PROTO : 1;
      break;
    case 'ping':
      post({ type: 'pong', c: msg.c, s: performance.now() }); // the room's clock, for sync
      break;
    case 'create': {
      try { await ensureMap(msg.map); } catch (err) { post({ type: 'error', message: `Could not load map: ${err.message}` }); return; }
      const hosted = !!msg.hosted;
      let r;
      try {
        r = new Room(hosted ? String(msg.code || 'HOST') : 'SOLO', {
          name: hosted ? String(msg.name || 'Hosted arena').slice(0, 24) : 'Solo', map: msg.map, fraglimit: msg.fraglimit ?? 20, timelimit: msg.timelimit ?? 10,
          maxPlayers: hosted ? Math.max(2, Math.min(16, Number(msg.maxPlayers) || 8)) : 16, private: hosted && !!msg.private, weapons: msg.weapons, loadout: msg.loadout, powerups: msg.powerups,
          bots: msg.bots ?? 5, botSkill: msg.botSkill ?? 1, warmup: msg.warmup, mode: msg.mode, capturelimit: msg.capturelimit, promode: !!msg.promode,
          hitboxes: msg.hitboxes, headshots: !!msg.headshots,
        }, () => { if (room === r) room = null; });
        room = r;
        r.onCrash = (err) => roomFailed(r, err);
        r.addPlayer(client);
        r.syncBots();
      } catch (err) {
        console.error(`solo worker: the room could not start: ${err?.stack || err}`);
        if (r) { r.closed = true; clearTimeout(r.timer); }
        room = null;
        post({ type: 'error', message: `Could not start the match: ${err?.message || err}` });
        return;
      }
      if (hosted) { clearInterval(infoTimer); infoTimer = setInterval(postInfo, 1000); postInfo(); }
      break;
    }
    case 'settings':
      // host changed to a map we haven't loaded yet
      try { await ensureMap(msg.map); } catch (err) { post({ type: 'error', message: err.message }); return; }
      if (room) guard("'settings'", () => room.onMessage(client, msg));
      break;
    case 'leave':
      if (room) guard('a leave', () => room.removePlayer(client));
      room = null;
      post({ type: 'left', rooms: [] });
      break;
  }
}

post({ type: 'welcome', id: 1, proto: PROTO, maps: [], rooms: [] });
