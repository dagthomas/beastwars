// WebSocket connection + server clock estimation, and protocol v2
// (shared/netcodec.js): binary delta snapshots in, binary state out. The
// room says which protocol it speaks in 'joined'; a v2 snapshot is decoded
// here into the same 'snap' message a v1 room sends as JSON, so the game
// code handles both.
//
// UDP (client/rtc.js ServerUdp): when the server's 'welcome' says udp: true
// and the player hasn't turned it off (Settings, or ?udp=0), the lobby Net
// opens a WebRTC data channel to the server while it's in a server room (the
// server has a limited number, and refuses one in the lobby; leaving the
// room closes it). Snapshots and relayed voice
// then come in on it, and the state and voice go out on it; everything else
// stays on the WebSocket, which is also the fallback whenever the channel
// isn't open.
import { PROTO, TAG_SNAP, SnapDecoder, encodeState, stateKey } from '/shared/netcodec.js';
import { ServerUdp } from './rtc.js';

const UDP_KILL = typeof location !== 'undefined' && new URLSearchParams(location.search).get('udp') === '0';
const STATE_KEEPALIVE_MS = 100; // an unchanged state (standing still) still goes out this often: it carries the ack

export class Net {
  constructor() {
    this.ws = null;
    this.handlers = new Map();
    this.offset = 0; // serverTime ≈ performance.now() + offset
    this.rtt = 0;
    this.bestRtt = Infinity;
    this.syncSamples = [];
    this.pingTimer = null;
    this.proto = 1;       // the room's protocol (its 'joined' says)
    this.dec = new SnapDecoder();
    this.stQ = 0;         // v2 state sequence
    this.stKey = '';      // the last state sent, minus its clock and ack
    this.stAt = -Infinity;
    this.udp = null;          // ServerUdp, while the server offers it and it's wanted
    this.serverUdp = false;   // the server's 'welcome' offered UDP
    this.udpWanted = !UDP_KILL;
    this.inRoom = false;      // (snapshots over UDP only between 'joined' and leaving)
  }

  connect() {
    return new Promise((resolve, reject) => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.binaryType = 'arraybuffer'; // (binary frames are relayed voice chat)
      this.ws = ws;
      ws.onopen = () => {
        this.pingTimer = setInterval(() => this.ping(), 1000);
        resolve();
      };
      ws.onerror = () => reject(new Error('connection failed'));
      ws.onclose = () => {
        clearInterval(this.pingTimer);
        this.udp?.close(false);
        this.udp = null;
        this.emit('close', {});
      };
      ws.onmessage = (e) => {
        const msg = this.receive(e.data);
        if (!msg) return;
        if (msg.type === 'srtc') { this.udp?.onSig(msg.d); return; }
        if (msg.type === 'welcome') { this.serverUdp = !!msg.udp; this.startUdp(); }
        this.emit(msg.type, msg);
      };
    });
  }

  // UDP on or off (Settings: "Fast connection (UDP)"; ?udp=0 keeps it off)
  setUdp(on) {
    this.udpWanted = !!on && !UDP_KILL;
    if (this.udpWanted) this.startUdp();
    else { this.udp?.close(); this.udp = null; }
  }
  startUdp() {
    if (!this.serverUdp || !this.udpWanted || !this.inRoom || this.udp || !this.connected || typeof RTCPeerConnection === 'undefined') return;
    this.udp = new ServerUdp(this);
    this.udp.start();
  }
  stopUdp() { this.udp?.close(); this.udp = null; }
  // A message from the server (or the solo worker): a binary frame goes to
  // onFrame, text is JSON; returns it, or null (binary or garbled). Pongs
  // feed the clock sync on the way.
  receive(data) {
    if (typeof data !== 'string') { this.onFrame(data); return null; }
    let msg;
    try { msg = JSON.parse(data); } catch { return null; }
    if (msg.type === 'pong') this.onPong(msg);
    return msg;
  }
  // a frame from the UDP channel: like one from the WebSocket (a snapshot only while in a room)
  onUdpFrame(data) {
    if (!this.inRoom && new Uint8Array(data, 0, 1)[0] === TAG_SNAP) return;
    this.onFrame(data);
  }
  // what carries the room's snapshots (the HUD's fps / ping line)
  get transport() { return this.udp?.open ? 'UDP' : this.ws ? 'TCP' : ''; }

  get connected() { return !!this.ws && this.ws.readyState === 1; }

  on(type, fn) { this.handlers.set(type, fn); }
  // fn lets go of `type` (if it still holds it), handing it back to `prev`
  off(type, fn, prev = null) {
    if (this.handlers.get(type) !== fn) return;
    if (prev) this.handlers.set(type, prev); else this.handlers.delete(type);
  }
  emit(type, msg) {
    if (type === 'joined') { this.setProto(msg.proto); this.inRoom = true; this.startUdp(); }
    else if (type === 'left') { this.inRoom = false; this.stopUdp(); }
    // while held (e.g. loading a map), queue game messages to replay later
    if (this.held && !['pong', 'close', 'error', 'rooms', 'welcome'].includes(type)) { this.queue.push([type, msg]); return; }
    const h = this.handlers.get(type);
    if (h) h(msg);
  }
  hold() { this.held = true; this.queue = []; }
  release() {
    this.held = false;
    const q = this.queue || [];
    this.queue = [];
    for (const [type, msg] of q) this.emit(type, msg);
  }

  // a new room: its protocol, and a fresh snapshot ring
  setProto(p) {
    this.proto = p === PROTO ? PROTO : 1;
    this.dec = new SnapDecoder();
    this.stKey = '';
    this.stAt = -Infinity;
  }

  // A binary frame from the room: a v2 snapshot (decoded against the
  // baseline it names, then handled like a JSON one) or relayed voice.
  onFrame(data) {
    const u8 = data instanceof Uint8Array ? data : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    // (rawBinary: a player-hosted room's relay owns this socket's binary frames, client/p2pnet.js)
    if (u8[0] === TAG_SNAP && !this.rawBinary) {
      const m = this.dec.decode(u8);
      if (m) this.emit('snap', m);
      return;
    }
    if (!this.held) this.onBinary?.(data instanceof ArrayBuffer || !ArrayBuffer.isView(data) ? data : data.buffer);
  }

  // What actually goes out for a message (every transport calls this):
  // hello asks for protocol v2; in a v2 room the state goes binary, with the
  // newest snapshot we have as its ack, and not at all when it's the same
  // as the last one (until the keep-alive). null: nothing more to send.
  outgoing(obj) {
    if (obj.type === 'hello') return { ...obj, proto: PROTO };
    if (obj.type !== 'st' || this.proto !== PROTO) return obj;
    const key = stateKey(obj);
    const t = performance.now();
    if (key === this.stKey && t - this.stAt < STATE_KEEPALIVE_MS) return null;
    this.stKey = key;
    this.stAt = t;
    this.sendBinary(encodeState({ ...obj, ack: this.dec.ack, q: ++this.stQ }));
    return null;
  }

  send(obj) {
    if (obj.type === 'leave') { this.inRoom = false; this.stopUdp(); }
    obj = this.outgoing(obj);
    if (obj && this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  // relayed voice (voice.js) and v2 state: dropped when the socket is backed
  // up rather than queueing stale data behind game messages
  sendBinary(buf) {
    // (rawBinary: a player-hosted room's relay, which only the WebSocket carries)
    if (this.udp?.open && !this.rawBinary) { this.udp.sendBinary(buf); return; }
    if (this.ws && this.ws.readyState === 1 && this.ws.bufferedAmount < 64 * 1024) this.ws.send(buf);
  }

  ping() { this.send({ type: 'ping', c: performance.now(), rtt: Math.round(this.rtt) }); }

  onPong(msg) {
    const nowT = performance.now();
    const rtt = nowT - msg.c;
    this.rtt = this.rtt ? this.rtt * 0.8 + rtt * 0.2 : rtt;
    if (!msg.s) return; // lobby pong has no clock
    // keep the offsets from the lowest-rtt samples: they are the most accurate
    const off = msg.s + rtt / 2 - nowT;
    this.syncSamples.push({ rtt, off });
    if (this.syncSamples.length > 12) this.syncSamples.shift();
    const best = [...this.syncSamples].sort((a, b) => a.rtt - b.rtt).slice(0, 4);
    const target = best.reduce((s, x) => s + x.off, 0) / best.length;
    // slew gently once synced to avoid time jumps
    if (!this.synced) { this.offset = target; this.synced = true; }
    else this.offset += (target - this.offset) * 0.2;
  }

  setServerTime(serverTime) {
    // initial guess on join, refined by pongs
    if (!this.synced) this.offset = serverTime - performance.now();
  }

  serverTime() { return performance.now() + this.offset; }
}
