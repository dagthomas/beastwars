// UDP for server rooms: one WebRTC peer connection per client that asks for
// one (node-datachannel, on the main thread next to the sockets). All peer
// connections share one UDP port (ICE UDP mux), so the host publishes just
// that port. The client makes the offer over the WebSocket ('srtc'); the
// server answers with one host candidate: its public IP and the UDP port.
//
// Two negotiated data channels, the same as player-hosted rooms (client/rtc.js):
//   0 'r' reliable, ordered: unused for now (everything reliable stays on the WebSocket)
//   1 'u' unordered, maxRetransmits 0: v2 snapshots (TAG_SNAP) and relayed
//     voice (TAG_VOICE) down; client state (TAG_STATE) and voice up
// The WebSocket stays the session: the lobby, joins, events, chat and every
// JSON message. When the data channel isn't open (never asked, not yet,
// failed, closed) the same frames go over the WebSocket.

import { TAG_SNAP, TAG_STATE, TAG_VOICE } from '../shared/netcodec.js';

const RTC_CONNECT_MS = 10000;   // not open by then: give up (the client stays on the WebSocket)
const UNREL_HIGH = 64 * 1024;          // channel bytes waiting: drop instead (the next snapshot replaces it)
const UP_MAX_BYTES = 2048;             // one frame up (state ~35 B, voice <= 700 B)
const SDP_MAX = 8000;
const ICE_MAX = 32;                    // remote candidates per connection
// signalling rate: a bucket per client (messages), and offers on their own
const SIG_BURST = 40, SIG_RATE = 10;   // per second
const OFFER_BURST = 3, OFFER_RATE = 1 / 10;
// Peer connections are a scarce resource (max, default 256): only a client
// in a server room gets one (it carries nothing in the lobby), and one
// address can hold no more than PER_IP of them (a household or a LAN behind
// one NAT plays on; a script with many sockets doesn't use them all up)
const PER_IP = 6;

function spend(b, n, burst, rate, t = Date.now()) {
  b.v = Math.min(burst, b.v + ((t - b.t) / 1000) * rate);
  b.t = t;
  if (b.v < n) return false;
  b.v -= n;
  return true;
}

// the server's candidates, rewritten to the one address clients can reach
export function rewriteCandidate(cand, publicIp, port) {
  const s = String(cand).replace(/^a=/, '');
  const f = s.split(' ');
  // candidate:<foundation> <component> <transport> <priority> <address> <port> typ <type>
  if (f.length < 8 || f[2].toUpperCase() !== 'UDP' || f[7] !== 'host') return null;
  f[4] = publicIp;
  f[5] = String(port);
  return f.join(' ');
}

export class ServerRtc {
  // ndc: the node-datachannel module; send(client, obj): a JSON message over
  // the client's WebSocket; onBinary(client, u8): a frame from channel 1
  // inRoom(client): may it have one now (it's in a server room)
  constructor({ ndc, port, publicIp, max = 256, perIp = PER_IP, inRoom = () => true, send, onBinary, log = console.log }) {
    this.ndc = ndc;
    this.port = port;
    this.publicIp = publicIp;
    this.max = max;
    this.perIp = perIp ?? PER_IP;
    this.inRoom = inRoom;
    this.sendSig = send;
    this.onBinary = onBinary;
    this.log = log;
    this.conns = new Map(); // client id -> conn
    this.stats = { offers: 0, opened: 0, failed: 0, timeouts: 0, refused: 0, refusedIp: 0, refusedLobby: 0, rateLimited: 0, sent: 0, sentBytes: 0, got: 0, dropped: 0 };
  }

  // Loads node-datachannel and checks the port can be used. null when UDP is off
  // (no public IP, or the native module doesn't load on this platform).
  static async create({ port = 40000, publicIp, max, perIp, inRoom, send, onBinary, log = console.log }) {
    if (!publicIp) { log('UDP: off (BEASTWARS_PUBLIC_IP not set); clients stay on the WebSocket'); return null; }
    let ndc;
    try { ndc = (await import('node-datachannel')).default; } catch (e) { log(`UDP: off (node-datachannel didn't load: ${e.message})`); return null; }
    try { ndc.initLogger('Error', (level, msg) => log(`[rtc] ${level} ${msg}`)); } catch { /* older builds */ }
    const rtc = new ServerRtc({ ndc, port, publicIp, max, perIp, inRoom, send, onBinary, log });
    log(`UDP: listening on ${port}/udp (ICE mux), public address ${publicIp}:${port}, up to ${rtc.max} connections`);
    return rtc;
  }

  get size() { return this.conns.size; }

  // A signalling message from the client's WebSocket ({type:'srtc', d}).
  signal(client, d) {
    let conn = this.conns.get(client.id);
    const bucket = client.rtcSig || (client.rtcSig = { v: SIG_BURST, t: Date.now(), offers: { v: OFFER_BURST, t: Date.now() } });
    if (!spend(bucket, 1, SIG_BURST, SIG_RATE)) { this.stats.rateLimited++; return; }
    if (!d || typeof d !== 'object') return;
    switch (d.t) {
      case 'offer': {
        if (typeof d.sdp !== 'string' || d.sdp.length > SDP_MAX) return;
        if (!spend(bucket.offers, 1, OFFER_BURST, OFFER_RATE)) { this.stats.rateLimited++; this.sendSig(client, { t: 'fail', why: 'rate', n: d.n }); return; }
        if (conn) this.drop(client, null);
        if (!this.inRoom(client)) { this.stats.refusedLobby++; this.sendSig(client, { t: 'fail', why: 'lobby', n: d.n }); return; }
        if (this.conns.size >= this.max) { this.stats.refused++; this.sendSig(client, { t: 'fail', why: 'busy', n: d.n }); return; }
        if (this.fromIp(client.ip) >= this.perIp) { this.stats.refusedIp++; this.sendSig(client, { t: 'fail', why: 'busy', n: d.n }); return; }
        this.offer(client, d.sdp, Number.isInteger(d.n) ? d.n : null);
        return;
      }
      case 'ice': {
        if (!conn || !Array.isArray(d.c)) return;
        for (const c of d.c.slice(0, 16)) {
          if (conn.ice >= ICE_MAX) return;
          const cand = typeof c?.candidate === 'string' ? c.candidate : null;
          // (browsers hide their LAN address behind an mDNS name: the server
          // can't resolve it, and learns the address from the checks anyway)
          if (!cand || cand.length > 300 || /\.local\b/i.test(cand)) continue;
          conn.ice++;
          try { conn.pc.addRemoteCandidate(cand, typeof c.sdpMid === 'string' ? c.sdpMid : '0'); } catch { /* bad candidate */ }
        }
        return;
      }
      case 'close':
        if (conn) this.drop(client, null);
        return;
    }
  }

  // the peer connections held from this address
  fromIp(ip) {
    let n = 0;
    for (const conn of this.conns.values()) if (conn.ip === ip) n++;
    return n;
  }

  // n: the client's try number, echoed in everything about this connection
  offer(client, sdp, n) {
    this.stats.offers++;
    const { ndc } = this;
    let pc;
    try {
      pc = new ndc.PeerConnection(`c${client.id}`, {
        iceServers: [], portRangeBegin: this.port, portRangeEnd: this.port, enableIceUdpMux: true, maxMessageSize: 16384,
      });
    } catch (e) {
      this.stats.failed++;
      this.log(`UDP: peer connection failed: ${e.message}`);
      this.sendSig(client, { t: 'fail', why: 'error', n });
      return;
    }
    const conn = { n, ip: client.ip, pc, rel: null, unrel: null, open: false, chOpen: false, closed: false, ice: 0, sent: new Set(), timer: null };
    this.conns.set(client.id, conn);
    const live = () => this.conns.get(client.id) === conn && !conn.closed;
    pc.onLocalDescription((s, type) => {
      if (!live() || type !== 'answer') return;
      // (candidates come separately, rewritten: drop any in the SDP)
      const clean = s.split(/\r?\n/).filter((l) => l && !l.startsWith('a=candidate:') && !l.startsWith('a=end-of-candidates')).join('\r\n') + '\r\n';
      this.sendSig(client, { t: 'answer', n, sdp: clean });
    });
    pc.onLocalCandidate((cand, mid) => {
      if (!live()) return;
      const c = rewriteCandidate(cand, this.publicIp, this.port);
      // (every interface gives the same public address: send it once)
      if (!c || conn.sent.size) return;
      conn.sent.add(c);
      this.sendSig(client, { t: 'ice', n, c: [{ candidate: c, sdpMid: mid || '0' }] });
    });
    pc.onStateChange((state) => {
      if (!live()) return;
      // a blip: back on the WebSocket until ICE recovers (or fails)
      if (state === 'disconnected' && conn.chOpen) { conn.open = false; return; }
      if (state === 'connected' && conn.chOpen) { conn.open = true; return; }
      if (state === 'failed' || state === 'closed' || state === 'disconnected') {
        this.stats.failed++;
        this.drop(client, 'failed');
      }
    });
    try {
      pc.setRemoteDescription(sdp, 'offer');
      // (after the offer: created before it, they'd start an offer of our own)
      conn.rel = pc.createDataChannel('r', { negotiated: true, id: 0 });
      conn.unrel = pc.createDataChannel('u', { negotiated: true, id: 1, unordered: true, maxRetransmits: 0 });
    } catch (e) {
      this.stats.failed++;
      this.drop(client, 'error');
      return;
    }
    conn.unrel.onOpen(() => {
      if (!live()) return;
      conn.open = conn.chOpen = true;
      clearTimeout(conn.timer);
      this.stats.opened++;
    });
    conn.unrel.onClosed(() => { if (live()) this.drop(client, 'closed'); });
    conn.unrel.onMessage((m) => {
      if (!live() || typeof m === 'string') return;
      const u8 = m instanceof Uint8Array ? m : new Uint8Array(m);
      if (u8.length < 2 || u8.length > UP_MAX_BYTES || (u8[0] !== TAG_STATE && u8[0] !== TAG_VOICE)) return;
      this.stats.got++;
      this.onBinary(client, u8);
    });
    conn.rel.onMessage(() => {}); // (nothing rides it yet)
    conn.timer = setTimeout(() => {
      if (!live() || conn.open) return;
      this.stats.timeouts++;
      this.drop(client, 'timeout');
    }, RTC_CONNECT_MS);
    conn.timer.unref?.();
  }

  // A binary frame for this client: on channel 1 when that's open and the
  // frame is one that may be lost (a snapshot, relayed voice). true: it's
  // handled (sent, or dropped because the channel is backed up).
  sendUnreliable(client, d) {
    const conn = this.conns.get(client.id);
    if (!conn?.open || (d[0] !== TAG_SNAP && d[0] !== TAG_VOICE)) return false;
    try {
      if (conn.unrel.bufferedAmount() > UNREL_HIGH) { this.stats.dropped++; return true; }
      conn.unrel.sendMessageBinary(d);
      this.stats.sent++;
      this.stats.sentBytes += d.length;
      return true;
    } catch {
      this.drop(client, 'closed');
      return false;
    }
  }

  // why: told to the client ('failed', 'timeout', ...), or null to close quietly
  drop(client, why) {
    const conn = this.conns.get(client.id);
    if (!conn) return;
    this.conns.delete(client.id);
    conn.closed = true;
    clearTimeout(conn.timer);
    // (closing from inside one of its own callbacks: let that return first)
    setImmediate(() => { try { conn.rel?.close(); conn.unrel?.close(); conn.pc.close(); } catch { /* already */ } });
    if (why) this.sendSig(client, { t: 'fail', why, n: conn.n });
  }

  close() {
    for (const [, conn] of this.conns) {
      conn.closed = true;
      clearTimeout(conn.timer);
      try { conn.pc.close(); } catch { /* already */ }
    }
    this.conns.clear();
  }
}
