// Player-hosted (peer-to-peer) rooms: the match runs in the host's browser
// and players connect to it over WebRTC data channels. The server only
// lists the room, forwards the WebRTC signalling between the host and each
// joiner, and, when a data channel can't connect, relays that joiner's game
// traffic (capped per room). It never runs or checks the game itself.

import { MAP_LIST, knownMap } from '../shared/maps.js';
import { sanitizeWeaponSettings } from '../shared/game.js';
import { sanitizeMode } from '../shared/modes.js';
import { sanitizeHitboxes } from '../shared/hitbox.js';

export const SIG_MAX_BYTES = 8000;             // one signalling payload (SDP, ICE batch)
export const SIG_BURST = 60; const SIG_RATE = 20; // signalling messages per client: burst, then per second
const RELAY_RATE = 64 * 1024;           // relayed bytes per room per second (both directions)
export const RELAY_BURST = 192 * 1024;         // (a join's first messages are large)
export const RELAY_RESERVE = 48 * 1024;        // unreliable traffic can't eat into this last part
const INFO_BURST = 10, INFO_RATE = 2;   // listing updates from the host
export const HOST_LEFT = 'Host left, game over';
const RELAY_BIN_MAX = 1500;             // one relayed binary frame (voice, a v2 snapshot or state)

// token bucket: false when there's not enough left for `cost` (+ `keep`)
function spend(b, cost, burst, rate, keep = 0, t = Date.now()) {
  b.v = Math.min(burst, b.v + ((t - b.t) * rate) / 1000);
  b.t = t;
  if (b.v - cost < keep) return false;
  b.v -= cost;
  return true;
}
const bucket = (v) => ({ v, t: Date.now() });
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
const isObj = (d) => !!d && typeof d === 'object' && !Array.isArray(d);
const rawSend = (c, data) => { if (c.ws.readyState === 1) c.ws.send(data); };

class HostedRoom {
  constructor(code, host, info) {
    this.code = code;
    this.host = host;
    this.info = info;
    this.peers = new Map(); // joiner id -> client
    this.relay = bucket(RELAY_BURST);
    this.infoBucket = bucket(INFO_BURST);
    this.relayDropped = 0;
  }
  // watchers (spectate-only joiners) don't take a slot: those that joined to
  // watch, fewer any the host reports have since joined the game
  watchers() {
    let n = 0;
    for (const c of this.peers.values()) if (c.watch) n++;
    return Number.isFinite(this.info.watchers) ? Math.min(n, this.info.watchers) : n;
  }
  players() { return 1 + this.peers.size - this.watchers(); }
  full() { return this.players() >= this.info.maxPlayers; }
  summary() {
    return { ...this.info, code: this.code, players: this.players(), watchers: this.watchers(), p2p: true, host: this.host.name };
  }
  // relay budget: reliable messages may use it all, unreliable ones leave a reserve
  spendRelay(bytes, unreliable) {
    const ok = spend(this.relay, bytes, RELAY_BURST, RELAY_RATE, unreliable ? RELAY_RESERVE : 0);
    if (!ok) this.relayDropped++;
    return ok;
  }
}

// What the lobby shows for a hosted room: the create form's settings, cleaned
// (the host keeps it up to date with 'hostinfo' as settings change in game).
export function sanitizeHostInfo(msg, prev = {}, maps = MAP_LIST) {
  const num = (v, lo, hi, d) => (v == null ? d : Math.max(lo, Math.min(hi, Number(v) || 0)));
  const w = sanitizeWeaponSettings(msg.weapons ?? prev.weapons, msg.loadout ?? prev.loadout);
  const map = maps.some((m) => m.id === msg.map) || knownMap(msg.map) ? msg.map : prev.map ?? maps[0]?.id ?? null;
  return {
    name: clean(msg.name, 24) || prev.name || 'Hosted arena',
    map,
    mode: msg.mode != null ? sanitizeMode(msg.mode) : prev.mode ?? 'ffa',
    fraglimit: num(msg.fraglimit, 0, 100, prev.fraglimit ?? 20),
    timelimit: num(msg.timelimit, 0, 60, prev.timelimit ?? 10),
    maxPlayers: prev.maxPlayers ?? Math.max(2, Math.min(16, Number(msg.maxPlayers) || 8)), // fixed at creation
    private: msg.private != null ? !!msg.private : !!prev.private,
    weapons: w.weapons, loadout: w.loadout,
    powerups: msg.powerups != null ? msg.powerups !== false : prev.powerups ?? true,
    promode: msg.promode != null ? !!msg.promode : !!prev.promode,
    hitboxes: sanitizeHitboxes(msg.hitboxes ?? prev.hitboxes),
    headshots: msg.headshots != null ? !!msg.headshots : !!prev.headshots,
    bots: num(msg.bots, 0, 15, prev.bots ?? 0),
    ...(msg.watchers != null || prev.watchers != null ? { watchers: Math.floor(num(msg.watchers, 0, 64, prev.watchers ?? 0)) } : {}),
  };
}

// The hosted rooms and the server's side of their protocol. Clients are the
// lobby's: { id, name, appearance, ws, send(obj) }; a host gets `.hosting`,
// a joiner `.p2p` (their hosted room) and `.relayed` once it falls back.
//   deps.makeCode()          a free room code
//   deps.toLobby(client, m)  put a client back in the lobby, sending m plus the room list
//   deps.changed()           the room list changed
export class HostedRooms {
  constructor(deps) {
    this.deps = deps;
    this.rooms = new Map(); // code -> HostedRoom
  }

  has(code) { return this.rooms.has(code); }
  get(code) { return this.rooms.get(code); }
  values() { return this.rooms.values(); }

  // 'host': register the room; the host's browser runs the match
  create(host, msg) {
    const code = this.deps.makeCode();
    const info = sanitizeHostInfo({ ...msg, name: clean(msg.name, 24) || `${host.name}'s arena` });
    const hr = new HostedRoom(code, host, info);
    this.rooms.set(code, hr);
    host.hosting = hr;
    host.sig = bucket(SIG_BURST);
    host.send({ type: 'hosted', code, settings: info });
    this.deps.changed();
    return hr;
  }

  // 'join' for a hosted room: start a signalling session between the two
  join(client, hr) {
    if (!client.watch && hr.full()) { client.send({ type: 'error', message: 'Room is full' }); return false; }
    client.p2p = hr;
    client.relayed = false;
    client.sig = bucket(SIG_BURST);
    hr.peers.set(client.id, client);
    client.send({ type: 'p2p', code: hr.code, host: hr.host.name, peer: client.id, settings: hr.info });
    hr.host.send({ type: 'p2pjoin', peer: client.id, name: client.name, appearance: client.appearance, ...(client.proto > 1 ? { proto: client.proto } : {}), ...(client.watch ? { watch: 1 } : {}) });
    this.deps.changed();
    return true;
  }

  // a text message from a host or a joiner; true when handled here
  onMessage(client, msg) {
    if (client.hosting) return this.onHost(client, client.hosting, msg);
    if (client.p2p) return this.onJoiner(client, client.p2p, msg);
    return false;
  }

  onHost(host, hr, msg) {
    switch (msg.type) {
      case 'hostinfo':
        if (!spend(hr.infoBucket, 1, INFO_BURST, INFO_RATE)) return true;
        hr.info = sanitizeHostInfo(msg, hr.info);
        this.deps.changed();
        return true;
      case 'sig': {
        const peer = hr.peers.get(msg.peer);
        const d = this.checkSig(host, msg.d);
        if (peer && d) rawSend(peer, `{"type":"sig","d":${d}}`);
        return true;
      }
      case 'p2prelay': {
        const peer = hr.peers.get(msg.peer);
        if (!peer || !peer.relayed || msg.d == null) return true;
        const s = `{"type":"p2prelay","u":${msg.u ? 1 : 0},"d":${JSON.stringify(msg.d)}}`;
        if (hr.spendRelay(s.length, !!msg.u)) rawSend(peer, s);
        return true;
      }
      case 'kickpeer': { // the host turns a joiner away (e.g. the room filled up)
        const peer = hr.peers.get(msg.peer);
        if (peer) this.dropJoiner(peer, { type: 'p2pend', message: clean(msg.message, 80) || 'The host closed the connection' }, false);
        return true;
      }
      case 'leave': case 'unhost':
        this.end(hr, true);
        return true;
      case 'ping':
        host.send({ type: 'pong', c: msg.c, s: 0 });
        return true;
    }
    return true; // nothing else from a host
  }

  onJoiner(client, hr, msg) {
    switch (msg.type) {
      case 'sig': {
        const d = this.checkSig(client, msg.d);
        if (d) rawSend(hr.host, `{"type":"sig","peer":${client.id},"d":${d}}`);
        return true;
      }
      case 'p2pmode': // the data channel didn't connect: relay through here
        if (msg.relay && !client.relayed) {
          client.relayed = true;
          hr.host.send({ type: 'p2pmode', peer: client.id, relay: true });
        }
        return true;
      case 'p2prelay': {
        if (!client.relayed || msg.d == null) return true;
        const s = `{"type":"p2prelay","peer":${client.id},"u":${msg.u ? 1 : 0},"d":${JSON.stringify(msg.d)}}`;
        if (hr.spendRelay(s.length, !!msg.u)) rawSend(hr.host, s);
        return true;
      }
      case 'leave':
        this.dropJoiner(client, { type: 'left' }, true);
        return true;
      case 'ping':
        client.send({ type: 'pong', c: msg.c, s: 0 });
        return true;
    }
    return true;
  }

  // relayed binary (voice, v2 snapshots and state): joiner -> host as [peer id u32][frame], host -> joiner the reverse
  onBinary(client, data) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (client.p2p) {
      const hr = client.p2p;
      if (!client.relayed || u8.length > RELAY_BIN_MAX || !hr.spendRelay(u8.length + 4, true)) return false;
      const out = new Uint8Array(u8.length + 4);
      new DataView(out.buffer).setUint32(0, client.id, true);
      out.set(u8, 4);
      rawSend(hr.host, out);
      return true;
    }
    if (client.hosting) {
      if (u8.length < 5 || u8.length > RELAY_BIN_MAX + 4) return false;
      const id = new DataView(u8.buffer, u8.byteOffset, u8.length).getUint32(0, true);
      const peer = client.hosting.peers.get(id);
      if (!peer || !peer.relayed || !client.hosting.spendRelay(u8.length, true)) return false;
      rawSend(peer, u8.subarray(4));
      return true;
    }
    return false;
  }

  // a signalling payload: a plain object, size- and rate-capped; its JSON or null
  checkSig(client, d) {
    if (!isObj(d) || !spend(client.sig, 1, SIG_BURST, SIG_RATE)) return null;
    const s = JSON.stringify(d);
    return s.length > SIG_MAX_BYTES ? null : s;
  }

  // a joiner leaves (or is turned away): tell the host, back to the lobby
  dropJoiner(client, reply, tellHost, toLobby = true) {
    const hr = client.p2p;
    if (!hr) return;
    hr.peers.delete(client.id);
    client.p2p = null;
    client.relayed = false;
    if (tellHost) hr.host.send({ type: 'p2pleave', peer: client.id });
    if (toLobby) this.deps.toLobby(client, reply);
    this.deps.changed();
  }

  // the host left or its socket closed: the room is gone, its joiners are told
  end(hr, hostToLobby) {
    if (this.rooms.get(hr.code) !== hr) return;
    this.rooms.delete(hr.code);
    hr.host.hosting = null;
    for (const peer of hr.peers.values()) {
      peer.p2p = null;
      peer.relayed = false;
      this.deps.toLobby(peer, { type: 'p2pend', message: HOST_LEFT });
    }
    hr.peers.clear();
    if (hostToLobby) this.deps.toLobby(hr.host, { type: 'left' });
    this.deps.changed();
  }

  // a socket closed
  disconnect(client) {
    if (client.hosting) this.end(client.hosting, false);
    else if (client.p2p) this.dropJoiner(client, null, true, false);
  }
}
