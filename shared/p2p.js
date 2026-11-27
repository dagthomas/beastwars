// Player-hosted rooms (peer to peer): helpers shared by the host's bridge,
// the joiner's transport and the tests. Messages keep the WebSocket
// protocol's JSON format; these only split what doesn't fit a data channel
// message and pick which channel a message rides on.

// One data channel message (and one relayed message through the server,
// whose WebSocket takes at most 16 KB) stays under this many UTF-8 bytes.
export const P2P_MAX = 15000;
// the envelope around a chunk: {"type":"_ck","k":123456,"i":123,"n":123,"d":""}
const CK_OVERHEAD = 64;
const CK_MAX_PARTS = 512;           // 512 x ~15 KB: a message of up to ~7 MB
const CK_MAX_PENDING = 4 * 1024 * 1024;   // chars a reassembler holds at once
const CK_STALE_MS = 15000;
const CK_MAX_MESSAGES = 64;          // partial messages a reassembler holds at once (the oldest goes)

export function utf8Len(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; } // a surrogate pair
    else n += 3;
  }
  return n;
}

// A message string -> the strings to send: itself when it fits, otherwise
// '_ck' chunks that the far end's Reassembler puts back together. `k`
// identifies the message (unique per sender while chunks are in flight).
export function chunkMessage(s, k, max = P2P_MAX) {
  if (s.length <= max / 3 || utf8Len(s) <= max) return [s];
  const budget = max - CK_OVERHEAD;
  const parts = [];
  for (let i = 0; i < s.length;) {
    let len = Math.min(s.length - i, budget);
    // shrink until the escaped, UTF-8 encoded slice fits
    for (;;) {
      const enc = JSON.stringify(s.slice(i, i + len));
      const bytes = utf8Len(enc);
      if (bytes <= budget) break;
      len = Math.max(1, Math.floor(len * (budget / bytes) * 0.97));
    }
    parts.push(s.slice(i, i + len));
    i += len;
  }
  return parts.map((d, i) => `{"type":"_ck","k":${k},"i":${i},"n":${parts.length},"d":${JSON.stringify(d)}}`);
}

// Collects '_ck' chunks; returns the whole message string once the last one
// arrives. Bounded: bad counts, oversized totals and stale partials are dropped.
export class Reassembler {
  constructor() { this.parts = new Map(); this.pending = 0; }

  push(m, t = Date.now()) {
    const { k, i, n, d } = m || {};
    if (!Number.isInteger(k) || !Number.isInteger(n) || !Number.isInteger(i) || n < 1 || n > CK_MAX_PARTS || i < 0 || i >= n || typeof d !== 'string') return null;
    for (const [key, e] of this.parts) if (t - e.t > CK_STALE_MS) this.forget(key);
    let e = this.parts.get(k);
    if (!e) {
      if (this.parts.size >= CK_MAX_MESSAGES) this.forget(this.parts.keys().next().value);
      e = { n, got: 0, arr: new Array(n), t, size: 0 };
      this.parts.set(k, e);
    }
    if (e.n !== n || e.arr[i] != null) return null;
    if (this.pending + d.length > CK_MAX_PENDING) { this.forget(k); return null; }
    e.arr[i] = d;
    e.got++;
    e.size += d.length;
    this.pending += d.length;
    if (e.got < n) return null;
    this.forget(k);
    return e.arr.join('');
  }

  forget(k) {
    const e = this.parts.get(k);
    if (!e) return;
    this.pending -= e.size;
    this.parts.delete(k);
  }
}

// A snapshot splits in two: what's worth resending if lost (events, the
// item string, scores) goes on the reliable channel as a snapshot with no
// players; the rest (positions, own health and ammo) is replaced by the
// next snapshot 32 ms later, so it rides the unreliable channel.
export function splitSnap(snap) {
  const rel = { type: 'snap', t: snap.t, p: [] };
  let any = false;
  if (snap.ev && snap.ev.length) { rel.ev = snap.ev; any = true; }
  if (snap.it != null) { rel.it = snap.it; any = true; }
  if (snap.sc) { rel.sc = snap.sc; any = true; }
  const unrel = { ...snap };
  delete unrel.ev; delete unrel.it; delete unrel.sc;
  return { rel: any ? rel : null, unrel };
}

// The reliable channel carries everything except the high-rate state:
// the client's 'st' and the room's (player part of) 'snap'.
export const isUnreliableType = (type) => type === 'st' || type === 'snap';
