// Player-hosted rooms (peer to peer). Same interface as Net, so the game
// code doesn't know where the room runs.
//
// HostNet: the host's browser runs the room in the solo Web Worker. The
// host's own game talks to it over postMessage; each remote player is a
// room client whose messages this main thread bridges to and from their two
// WebRTC data channels:
//   'r' reliable, ordered: everything else (events, chat, joined, restart,
//       settings, voice signalling), '_ck' chunks for anything over ~15 KB
//   'u' unreliable, unordered (maxRetransmits 0): the joiner's 'st' and the
//       player part of the room's 'snap' (binary in protocol v2, see
//       shared/netcodec.js: deltas against what the joiner acknowledged, so a
//       lost one costs nothing), plus relayed voice (binary)
// The main server's WebSocket carries the lobby and the WebRTC signalling
// ('sig'), and, when a data channel doesn't connect within 10 s, relays that
// player's messages ('p2prelay', capped per room by the server).
//
// JoinNet: a joiner's side: one peer connection to the host.
import { Net } from './net.js';
import { ICE_SERVERS } from './voice.js';
import { chunkMessage, Reassembler, isUnreliableType } from '/shared/p2p.js';
import { Channels, iceBatcher, addIce } from './rtc.js';
import { TAG_SNAP } from '/shared/netcodec.js';

const CONNECT_TIMEOUT = 10000;           // data channels not open by then: relay through the server
const RELAY_SNAP_EVERY = 2;             // relayed players get every other snapshot (the relay is capped)
const DEBUG_RELAY = typeof location !== 'undefined' && new URLSearchParams(location.search).get('p2prelay') === '1';

const typeOf = (s) => { const m = /^\{"type":"([a-z_0-9]+)"/.exec(s); return m ? m[1] : ''; };

// a received message string -> the message (chunks collected first)
function decode(asm, s) {
  let msg;
  try { msg = JSON.parse(s); } catch { return null; }
  if (msg && msg.type === '_ck') {
    const whole = asm.push(msg);
    if (whole == null) return null;
    try { msg = JSON.parse(whole); } catch { return null; }
    return { msg, s: whole };
  }
  return msg && typeof msg.type === 'string' ? { msg, s } : null;
}

// ======================================================================= host

export class HostNet extends Net {
  // lobby: the main server's Net (already connected); me: { name, appearance }
  constructor(lobby, me) {
    super();
    this.lobby = lobby;
    this.me = me;
    this.hosted = true;
    this.peers = new Map(); // server peer id -> peer
    this.byRoomId = new Map(); // room id -> peer
    this.nextRoomId = 2; // (the host is 1 in the room)
    this.onNotice = null; // (text) for the host's HUD
    this.lastInfo = '';
  }

  // register with the lobby, then start the room in the worker
  start(create) {
    return new Promise((resolve, reject) => {
      const L = this.lobby;
      L.on('hosted', (m) => {
        this.code = m.code;
        try {
          this.worker = new Worker(new URL('./local/worker.js', import.meta.url), { type: 'module' });
        } catch (e) { reject(e); return; }
        this.worker.onerror = (e) => this.emit('error', { message: `Hosting failed: ${e.message || 'worker error'}` });
        this.worker.onmessage = (e) => this.fromWorker(e.data);
        this.pingTimer = setInterval(() => this.ping(), 1000);
        this.post(this.outgoing({ type: 'hello', name: this.me.name, appearance: this.me.appearance }));
        this.post({ ...create, type: 'create', hosted: true, code: m.code, name: m.settings?.name ?? create.name });
        resolve(m.code);
      });
      L.on('p2pjoin', (m) => this.onJoin(m));
      L.on('sig', (m) => this.onSig(m.peer, m.d));
      L.on('p2pmode', (m) => { const pe = this.peers.get(m.peer); if (pe && m.relay) this.useRelay(pe); });
      L.on('p2pleave', (m) => this.dropPeer(m.peer));
      L.on('p2prelay', (m) => this.onRelay(m));
      L.onBinary = (b) => this.onRelayBinary(b);
      L.rawBinary = true;
      L.send({ ...create, type: 'host' });
    });
  }

  post(obj) { this.worker?.postMessage(JSON.stringify(obj)); }

  // the host's own game -> the room
  send(obj) {
    if (obj.type === 'leave') { this.close(); return; }
    obj = this.outgoing(obj);
    if (obj) this.post(obj);
  }
  sendBinary(buf) { this.worker?.postMessage(buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)); }

  // the room -> the host's game, or a remote player
  fromWorker(d) {
    if (typeof d === 'string') {
      let msg;
      try { msg = JSON.parse(d); } catch { return; }
      if (msg.type === 'pong') this.onPong(msg);
      this.emit(msg.type, msg);
      return;
    }
    if (d instanceof ArrayBuffer || ArrayBuffer.isView(d)) { this.onFrame(d); return; }
    switch (d?.k) {
      case 'to': {
        const pe = this.byRoomId.get(d.id);
        if (!pe) return;
        if (d.b) this.peerBinary(pe, d.b);
        else this.peerSend(pe, d.s, !!d.u);
        return;
      }
      case 'reject': {
        const pe = this.byRoomId.get(d.id);
        if (pe) { this.lobby.send({ type: 'kickpeer', peer: pe.id, message: d.message }); this.dropPeer(pe.id); }
        return;
      }
      case 'info': {
        const s = JSON.stringify(d.info);
        if (s !== this.lastInfo) { this.lastInfo = s; this.lobby.send({ type: 'hostinfo', ...d.info }); }
        return;
      }
    }
  }

  peerSend(pe, s, unreliable) {
    if (pe.mode === 'relay') {
      if (unreliable && typeOf(s) === 'snap' && (++pe.snapN % RELAY_SNAP_EVERY)) return;
      for (const part of chunkMessage(s, pe.nextK++)) this.lobby.ws?.readyState === 1 && this.lobby.ws.send(`{"type":"p2prelay","peer":${pe.id},"u":${unreliable ? 1 : 0},"d":${part}}`);
      return;
    }
    if (pe.mode !== 'dc') return; // (not connected yet: nothing is sent before 'joined')
    if (!pe.ch.send(s, unreliable)) {
      this.notice(`${pe.name}'s connection can't keep up: dropped`);
      this.lobby.send({ type: 'kickpeer', peer: pe.id, message: 'Your connection to the host is too slow' });
      this.dropPeer(pe.id);
    }
  }
  peerBinary(pe, buf) {
    if (pe.mode === 'dc') pe.ch.sendBinary(buf);
    else if (pe.mode === 'relay') {
      if (new Uint8Array(buf, 0, 1)[0] === TAG_SNAP && (++pe.snapN % RELAY_SNAP_EVERY)) return; // (the relay is capped)
      const u8 = new Uint8Array(buf);
      const out = new Uint8Array(u8.length + 4);
      new DataView(out.buffer).setUint32(0, pe.id, true);
      out.set(u8, 4);
      this.lobby.sendBinary(out.buffer);
    }
  }

  notice(text) { this.onNotice?.(text); }

  // a player wants in: answer their offer; they join the room once connected
  onJoin(m) {
    if (this.peers.has(m.peer) || !this.worker) return;
    const pe = {
      id: m.peer, roomId: this.nextRoomId++, name: String(m.name || 'Beast'), appearance: m.appearance, proto: m.proto, watch: !!m.watch,
      mode: 'connecting', pc: null, ch: null, iceIn: [], nextK: 1, snapN: 0, asm: new Reassembler(), added: false,
    };
    this.peers.set(pe.id, pe);
    this.byRoomId.set(pe.roomId, pe);
    if (DEBUG_RELAY || typeof RTCPeerConnection === 'undefined') return; // the joiner will ask for the relay
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pe.pc = pc;
    pe.ch = new Channels(pc);
    pe.stopIce = iceBatcher(pc, (d) => this.lobby.send({ type: 'sig', peer: pe.id, d }));
    const opened = () => {
      if (pe.mode === 'connecting' && pe.ch.open) { pe.mode = 'dc'; this.addToRoom(pe); }
    };
    for (const ch of [pe.ch.rel, pe.ch.unrel]) {
      ch.onopen = opened;
      ch.onmessage = (e) => this.fromPeer(pe, e.data, pe.ch.asm);
      ch.onclose = () => { if (pe.mode === 'dc' && this.peers.get(pe.id) === pe) pe.mode = 'lost'; }; // (it asks for the relay, or leaves)
    }
  }

  async onSig(peerId, d) {
    const pe = this.peers.get(peerId);
    if (!pe?.pc || !d || typeof d !== 'object') return;
    try {
      if (d.t === 'offer' && typeof d.sdp === 'string' && !pe.pc.remoteDescription) {
        await pe.pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
        await pe.pc.setLocalDescription(await pe.pc.createAnswer());
        this.lobby.send({ type: 'sig', peer: pe.id, d: { t: 'answer', sdp: pe.pc.localDescription.sdp } });
        for (const c of pe.iceIn.splice(0)) pe.pc.addIceCandidate(c).catch(() => {});
      } else if (d.t === 'ice') addIce(pe, d);
    } catch { /* the joiner falls back to the relay */ }
  }

  // the data channel didn't connect (or broke): this player's traffic goes through the server
  useRelay(pe) {
    if (pe.mode === 'relay') return;
    pe.mode = 'relay';
    pe.stopIce?.();
    pe.ch?.close();
    this.notice(`${pe.name} couldn't connect directly: relayed through the server`);
    this.addToRoom(pe);
  }

  onRelay(m) {
    const pe = this.peers.get(m.peer);
    if (!pe || pe.mode !== 'relay' || m.d == null) return;
    this.fromPeer(pe, typeof m.d === 'string' ? m.d : JSON.stringify(m.d), pe.asm);
  }
  onRelayBinary(b) {
    const u8 = new Uint8Array(b);
    if (u8.length < 5) return;
    const pe = this.peers.get(new DataView(u8.buffer, u8.byteOffset, u8.length).getUint32(0, true));
    if (pe?.mode === 'relay' && pe.added) this.worker?.postMessage({ k: 'bin', id: pe.roomId, b: u8.slice(4).buffer });
  }

  // a remote player's message -> the room
  fromPeer(pe, data, asm) {
    if (!pe.added || !this.worker) return;
    if (typeof data !== 'string') { this.worker.postMessage({ k: 'bin', id: pe.roomId, b: data }); return; }
    let s = data;
    if (s.startsWith('{"type":"_ck"')) {
      let m;
      try { m = JSON.parse(s); } catch { return; }
      s = asm.push(m);
      if (s == null) return;
    }
    this.worker.postMessage({ k: 'msg', id: pe.roomId, s });
  }

  addToRoom(pe) {
    if (pe.added) return;
    pe.added = true;
    this.worker?.postMessage({ k: 'add', id: pe.roomId, name: pe.name, appearance: pe.appearance, proto: pe.proto, watch: pe.watch });
  }

  dropPeer(peerId) {
    const pe = this.peers.get(peerId);
    if (!pe) return;
    this.peers.delete(peerId);
    this.byRoomId.delete(pe.roomId);
    pe.stopIce?.();
    pe.ch?.close();
    if (pe.added) this.worker?.postMessage({ k: 'drop', id: pe.roomId });
  }

  // the host leaves: the room ends for everyone
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pingTimer);
    for (const id of [...this.peers.keys()]) this.dropPeer(id);
    this.worker?.terminate();
    this.worker = null;
    const L = this.lobby;
    for (const t of ['hosted', 'p2pjoin', 'sig', 'p2pmode', 'p2pleave', 'p2prelay']) L.on(t, () => {});
    L.onBinary = null;
    L.rawBinary = false;
    L.send({ type: 'unhost' });
  }
}

// ====================================================================== joiner

export class JoinNet extends Net {
  // lobby: the main server's Net; info: the server's 'p2p' message
  constructor(lobby, info) {
    super();
    this.lobby = lobby;
    this.info = info;
    this.hosted = true;
    this.mode = 'connecting';
    this.q = 0;
    this.lastSnapT = -Infinity;
    this.asm = new Reassembler();
    this.nextK = 1;
    this.onEnd = null;    // (message) the host left / turned us away
    this.onStatus = null; // (text) connection progress for the menu / HUD
    this.stats = { staleSnaps: 0 };
  }

  start() {
    const L = this.lobby;
    L.on('sig', (m) => this.onSig(m.d));
    L.on('p2prelay', (m) => { if (this.mode === 'relay' && m.d != null) this.onText(typeof m.d === 'string' ? m.d : JSON.stringify(m.d)); });
    L.on('p2pend', (m) => this.end(m.message || 'Host left, game over'));
    L.onBinary = (b) => { if (this.mode === 'relay') this.onFrame(b); };
    L.rawBinary = true;
    this.pingTimer = setInterval(() => this.ping(), 1000);
    if (DEBUG_RELAY || typeof RTCPeerConnection === 'undefined') { this.useRelay(); return; }
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc = pc;
    this.ch = new Channels(pc);
    this.iceIn = [];
    this.stopIce = iceBatcher(pc, (d) => this.sig(d));
    for (const ch of [this.ch.rel, this.ch.unrel]) {
      ch.onopen = () => { if (this.mode === 'connecting' && this.ch.open) { this.mode = 'dc'; clearTimeout(this.timer); this.onStatus?.('Connected to the host'); } };
      ch.onmessage = (e) => { if (typeof e.data === 'string') this.onText(e.data, ch === this.ch.unrel); else this.onFrame(e.data); };
      ch.onclose = () => { if (this.mode === 'dc' && !this.closed) this.useRelay(); }; // lost mid-game: the server carries on
    }
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' && this.mode !== 'relay' && !this.closed) this.useRelay(); };
    this.timer = setTimeout(() => { if (this.mode === 'connecting') this.useRelay(); }, CONNECT_TIMEOUT);
    this.onStatus?.(`Connecting to ${this.info.host}…`);
    (async () => {
      try {
        await pc.setLocalDescription(await pc.createOffer());
        this.sig({ t: 'offer', sdp: pc.localDescription.sdp });
      } catch { this.useRelay(); }
    })();
  }

  sig(d) { this.lobby.send({ type: 'sig', d }); }

  async onSig(d) {
    if (!this.pc || !d || typeof d !== 'object') return;
    try {
      if (d.t === 'answer' && typeof d.sdp === 'string' && this.pc.signalingState === 'have-local-offer') {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
        for (const c of this.iceIn.splice(0)) this.pc.addIceCandidate(c).catch(() => {});
      } else if (d.t === 'ice') addIce(this, d);
    } catch { this.useRelay(); }
  }

  useRelay() {
    if (this.mode === 'relay' || this.closed) return;
    this.mode = 'relay';
    this.relayed = true;
    clearTimeout(this.timer);
    this.stopIce?.();
    this.ch?.close();
    this.lobby.send({ type: 'p2pmode', relay: true });
    this.onStatus?.('Relayed through the server (no direct connection to the host)');
  }

  onText(s, unreliable = false) {
    const r = decode(this.asm, s);
    if (!r) return;
    const msg = r.msg;
    // the unreliable channel can reorder: a snapshot older than the last one is stale
    if (msg.type === 'snap' && msg.p?.length) {
      if (msg.t < this.lastSnapT) { this.stats.staleSnaps++; return; }
      this.lastSnapT = msg.t;
    }
    if (unreliable) this.stats.unrelGot = (this.stats.unrelGot || 0) + 1;
    if (msg.type === 'pong') this.onPong(msg);
    this.emit(msg.type, msg);
  }

  get connected() { return !this.closed && (this.mode === 'dc' || this.mode === 'relay'); }
  get transport() { return this.mode === 'dc' ? 'P2P' : this.mode === 'relay' ? 'relay' : ''; }

  send(obj) {
    if (this.closed) return;
    obj = this.outgoing(obj);
    if (!obj) return;
    if (obj.type === 'st') obj = { ...obj, _q: ++this.q }; // (the host drops reordered state)
    const s = JSON.stringify(obj);
    const unreliable = isUnreliableType(obj.type);
    if (this.mode === 'dc') this.ch.send(s, unreliable);
    else if (this.mode === 'relay' && this.lobby.ws?.readyState === 1) {
      for (const part of chunkMessage(s, this.nextK++)) this.lobby.ws.send(`{"type":"p2prelay","u":${unreliable ? 1 : 0},"d":${part}}`);
    }
    if (obj.type === 'leave') this.close();
  }

  sendBinary(buf) {
    if (this.mode === 'dc') this.ch.sendBinary(buf);
    else if (this.mode === 'relay') this.lobby.sendBinary(buf);
  }

  end(message) {
    if (this.closed) return;
    this.close(false);
    this.onEnd?.(message);
  }

  close(tellServer = true) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pingTimer);
    clearTimeout(this.timer);
    this.stopIce?.();
    this.ch?.close();
    const L = this.lobby;
    for (const t of ['sig', 'p2prelay', 'p2pend']) L.on(t, () => {});
    L.onBinary = null;
    L.rawBinary = false;
    if (tellServer) L.send({ type: 'leave' });
  }
}
