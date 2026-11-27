// WebRTC data channels, for both kinds of rooms:
//   Channels / iceBatcher / addIce: a peer's two data channels and trickle
//     ICE, used by player-hosted rooms (client/p2pnet.js) and below
//   ServerUdp: UDP to a server room (server/rtc.js). The lobby Net
//     (client/net.js) opens it when the server's 'welcome' says udp: true.
// Channel 0 'r' is reliable and ordered; channel 1 'u' is unordered with no
// retransmits (the high-rate state: lost is better than late).
// (relative: the same file in the browser, /shared/p2p.js, and in Node for the tests)
import { chunkMessage, Reassembler, P2P_MAX } from '../shared/p2p.js';

const UNREL_HIGH = 64 * 1024;           // unreliable channel backed up: skip state (the next one replaces it)
const REL_LIMIT = 8 * 1024 * 1024;      // reliable channel this far behind: the player can't keep up

// one peer's data channels: sends a message string on the right channel,
// chunked when it's too big; collects the far side's chunks
export class Channels {
  constructor(pc) {
    this.pc = pc;
    this.rel = pc.createDataChannel('r', { negotiated: true, id: 0, ordered: true });
    this.unrel = pc.createDataChannel('u', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
    for (const ch of [this.rel, this.unrel]) ch.binaryType = 'arraybuffer';
    this.nextK = 1;
    this.asm = new Reassembler();
    this.stats = { relSent: 0, unrelSent: 0, relGot: 0, unrelGot: 0, skipped: 0 };
  }
  get open() { return this.rel.readyState === 'open' && this.unrel.readyState === 'open'; }
  // false when the reliable channel is hopelessly behind
  send(s, unreliable) {
    if (unreliable && s.length <= P2P_MAX / 3) {
      if (this.unrel.readyState !== 'open') return true;
      if (this.unrel.bufferedAmount > UNREL_HIGH) { this.stats.skipped++; return true; }
      try { this.unrel.send(s); this.stats.unrelSent++; } catch { /* closing */ }
      return true;
    }
    if (this.rel.readyState !== 'open') return true;
    if (this.rel.bufferedAmount > REL_LIMIT) return false;
    try {
      for (const part of chunkMessage(s, this.nextK++)) { this.rel.send(part); this.stats.relSent++; }
    } catch { return false; }
    return true;
  }
  sendBinary(buf) {
    if (this.unrel.readyState === 'open' && this.unrel.bufferedAmount < UNREL_HIGH) {
      try { this.unrel.send(buf); this.stats.unrelSent++; } catch { /* closing */ }
    } else this.stats.skipped++;
  }
  close() { try { this.rel.close(); this.unrel.close(); this.pc.close(); } catch { /* already */ } }
}

// trickle ICE in small batches through the lobby signalling
export function iceBatcher(pc, sendSig) {
  let out = [], timer = 0;
  const flush = () => { timer = 0; const c = out.splice(0, 16); if (c.length) sendSig({ t: 'ice', c }); if (out.length) timer = setTimeout(flush, 100); };
  pc.onicecandidate = (e) => { if (!e.candidate) return; out.push(e.candidate.toJSON()); if (!timer) timer = setTimeout(flush, 100); };
  return () => clearTimeout(timer);
}
export function addIce(pe, d) {
  if (!Array.isArray(d.c)) return;
  for (const c of d.c.slice(0, 32)) {
    if (pe.pc.remoteDescription) pe.pc.addIceCandidate(c).catch(() => {});
    else if (pe.iceIn.length < 64) pe.iceIn.push(c);
  }
}

// ================================================================ server UDP

const UDP_CONNECT_MS = 5000;                      // not open by then: stay on the WebSocket
const UDP_RETRY_MS = [15000, 30000, 60000, 120000, 300000]; // then give up for this session

// The lobby Net's data channel to the server. The server's snapshots and
// relayed voice come in on channel 1; the client's state and voice go out on
// it. Signalling rides the WebSocket ({type:'srtc', d}); the client offers.
// Anything wrong (no answer, not open in 5 s, closed, failed): back on the
// WebSocket without a word, and another try later.
export class ServerUdp {
  // net: the lobby Net (its WebSocket carries the signalling; onUdpFrame gets what comes in)
  constructor(net) {
    this.net = net;
    this.pc = null;
    this.ch = null;
    this.state = 'off';   // 'connecting' | 'open' | 'off' (waiting to retry) | 'closed'
    this.tries = 0;
    this.retryTimer = 0;
    this.stats = { tries: 0, opened: 0, fails: 0, got: 0, gotBytes: 0, lastFail: '' };
  }

  get open() { return this.state === 'open' && !this.blip && this.ch?.unrel.readyState === 'open'; }

  sig(d) { if (this.net.ws?.readyState === 1) this.net.ws.send(JSON.stringify({ type: 'srtc', d })); }

  start() {
    if (this.state === 'closed' || this.state === 'connecting' || this.state === 'open') return;
    clearTimeout(this.retryTimer);
    this.tries++;
    this.stats.tries++;
    let pc;
    try { pc = new RTCPeerConnection({ iceServers: [] }); } catch { this.fail('no webrtc', false); return; }
    this.pc = pc;
    this.ch = new Channels(pc);
    this.iceIn = [];
    this.blip = false;
    this.state = 'connecting';
    const live = () => this.pc === pc && this.state !== 'closed';
    this.stopIce = iceBatcher(pc, (d) => { if (live()) this.sig(d); });
    const opened = () => {
      if (!live() || this.state !== 'connecting' || !this.ch.open) return;
      this.state = 'open';
      this.tries = 0;
      this.stats.opened++;
      clearTimeout(this.timer);
      this.net.onUdpChange?.(true);
    };
    for (const ch of [this.ch.rel, this.ch.unrel]) {
      ch.onopen = opened;
      ch.onclose = () => { if (live()) this.fail('closed'); };
    }
    this.ch.unrel.onmessage = (e) => {
      if (!live() || typeof e.data === 'string') return;
      this.stats.got++;
      this.stats.gotBytes += e.data.byteLength;
      this.net.onUdpFrame(e.data);
    };
    pc.onconnectionstatechange = () => {
      if (!live()) return;
      const s = pc.connectionState;
      if (s === 'failed' || s === 'closed') this.fail(s);
      // (a blip: the WebSocket carries on until it recovers or fails)
      else if (s === 'disconnected') this.blip = true;
      else if (s === 'connected') this.blip = false;
    };
    this.timer = setTimeout(() => { if (live() && this.state === 'connecting') this.fail('timeout'); }, UDP_CONNECT_MS);
    (async () => {
      try {
        await pc.setLocalDescription(await pc.createOffer());
        if (live()) this.sig({ t: 'offer', n: this.stats.tries, sdp: pc.localDescription.sdp });
      } catch { if (live()) this.fail('offer'); }
    })();
  }

  async onSig(d) {
    const pc = this.pc;
    if (!d || typeof d !== 'object' || this.state === 'closed') return;
    // (what the server says about an earlier try)
    if (d.n != null && d.n !== this.stats.tries) return;
    if (d.t === 'fail') { if (pc && this.state !== 'off') this.fail(d.why || 'server', false); return; }
    if (!pc) return;
    try {
      if (d.t === 'answer' && typeof d.sdp === 'string' && pc.signalingState === 'have-local-offer') {
        await pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
        for (const c of this.iceIn.splice(0)) pc.addIceCandidate(c).catch(() => {});
      } else if (d.t === 'ice') addIce(this, d);
    } catch { if (this.pc === pc) this.fail('answer'); }
  }

  sendBinary(buf) { this.ch?.sendBinary(buf); }

  // back to the WebSocket; tell: the server still has its side open
  fail(why, tell = true) {
    if (this.state === 'closed' || this.state === 'off') return;
    const was = this.state;
    this.stats.fails++;
    this.stats.lastFail = String(why);
    this.teardown();
    if (tell) this.sig({ t: 'close' });
    this.state = 'off';
    if (was === 'open') this.net.onUdpChange?.(false);
    const wait = UDP_RETRY_MS[this.tries - 1];
    if (wait != null) this.retryTimer = setTimeout(() => { if (this.state === 'off' && this.net.connected) this.start(); }, wait);
  }

  teardown() {
    clearTimeout(this.timer);
    this.stopIce?.();
    this.ch?.close();
    this.pc = null;
    this.ch = null;
  }

  // for good (the player turned it off, or the WebSocket closed)
  close(tell = true) {
    if (this.state === 'closed') return;
    const was = this.state;
    clearTimeout(this.retryTimer);
    this.teardown();
    if (tell && (was === 'open' || was === 'connecting')) this.sig({ t: 'close' });
    this.state = 'closed';
    if (was === 'open') this.net.onUdpChange?.(false);
  }
}
