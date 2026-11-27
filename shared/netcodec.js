// Protocol v2: binary snapshots and client state (server, room threads,
// browser-run rooms, clients and P2P all use this file).
//
// Frames start with a tag byte (1 is relayed voice, see shared/room.js):
//
//   TAG_SNAP (server -> client), one per snapshot, sized for one datagram:
//     u8 tag, uv seq, uv seq - baseline seq (0: no baseline, a full
//     snapshot), uv server time (ms), u8 flags (1: me block, 2: ext block),
//     [me block], [uv ext length + ext bytes: reserved, skipped by decoders
//     (e.g. events riding along redundantly until acked)],
//     uv entity records, then per record, in id order:
//       uv id - previous record's id, uv field mask (0: removed), fields
//   TAG_STATE (client -> server): the player's own state ('st'), with the
//     newest snapshot seq the client has (its ack) and a sequence number of
//     its own (so a room can drop reordered state).
//
// uv: unsigned LEB128 varint; sv: zigzag varint. Every snapshot field is
// sent as the difference from the baseline (0 for an entity the baseline
// doesn't have), and only when it changed. The baseline is the last
// snapshot the client acknowledged, not the last one sent, so a lost or
// reordered snapshot costs nothing but its own update: the server keeps a
// ring of what it sent each client, the client a ring of what it decoded,
// and the snapshot names the seq it's a delta against. An entity missing
// from a delta keeps its baseline state (it didn't change, or didn't fit);
// only a mask of 0 removes it.
//
// Quantization: positions 1/8 unit, velocity whole units (int16 range),
// angles 360/65536 degrees, the state's sample time whole ms.

import { WEAPON_ORDER, POWERUPS } from './game.js';

export const PROTO = 2;
export const TAG_VOICE = 1, TAG_SNAP = 2, TAG_STATE = 3;
const SNAP_BUDGET = 1150; // bytes: one datagram (under a typical path MTU, less DTLS / SCTP headers)
export const RING = 32;          // snapshots kept each side for baselines (~1 s)

const PW_KEYS = Object.keys(POWERUPS);
const NW = WEAPON_ORDER.length;
const W_INDEX = Object.fromEntries(WEAPON_ORDER.map((w, i) => [w, i]));

// ------------------------------------------------------------ bytes

class Writer {
  constructor(size = 2048) { this.b = new Uint8Array(size); this.o = 0; }
  reset() { this.o = 0; return this; }
  ensure(n) {
    if (this.o + n <= this.b.length) return;
    const nb = new Uint8Array(Math.max(this.b.length * 2, this.o + n));
    nb.set(this.b.subarray(0, this.o));
    this.b = nb;
  }
  u8(v) { this.ensure(1); this.b[this.o++] = v & 255; }
  u16(v) { this.ensure(2); this.b[this.o++] = v & 255; this.b[this.o++] = (v >> 8) & 255; }
  uv(v) {
    this.ensure(8);
    while (v >= 128) { this.b[this.o++] = (v % 128) | 128; v = Math.floor(v / 128); }
    this.b[this.o++] = v;
  }
  sv(v) { this.uv(v < 0 ? -2 * v - 1 : 2 * v); }
  bytes(src, start, end) { this.ensure(end - start); this.b.set(src.subarray(start, end), this.o); this.o += end - start; }
  take() { return this.b.slice(0, this.o); }
}

class Reader {
  constructor(u8) { this.b = u8; this.o = 0; }
  u8() { if (this.o >= this.b.length) throw new RangeError('short frame'); return this.b[this.o++]; }
  u16() { return this.u8() | (this.u8() << 8); }
  uv() {
    let v = 0, m = 1, x;
    do {
      x = this.u8();
      v += (x & 127) * m;
      m *= 128;
      if (m > 2 ** 56) throw new RangeError('bad varint');
    } while (x & 128);
    return v;
  }
  sv() { const u = this.uv(); return u % 2 ? -(u + 1) / 2 : u / 2; }
  skip(n) { if (this.o + n > this.b.length) throw new RangeError('short frame'); this.o += n; }
}
const uvLen = (v) => { let n = 1; while (v >= 128) { v = Math.floor(v / 128); n++; } return n; };

// ------------------------------------------------------------ quantization

const qPos = (v) => Math.round(v * 8) + 0; // (+ 0: no -0)
const qVel = (v) => Math.max(-32767, Math.min(32767, Math.round(v))) + 0;
const qAng = (deg) => { const u = Math.round((deg * 65536) / 360) % 65536; return u < 0 ? u + 65536 : u + 0; };
const dPos = (q) => q / 8;
const dAng = (u) => { const d = (u * 360) / 65536; return d > 180 ? d - 360 : d; };
// the short way round between two quantized angles
const angDiff = (a, b) => { let d = (a - b) % 65536; if (d >= 32768) d -= 65536; else if (d < -32768) d += 65536; return d; };
const angAdd = (b, d) => { const u = (b + d) % 65536; return u < 0 ? u + 65536 : u; };

// ------------------------------------------------------------ entity state

// A player as others see it, quantized (a Float64Array, never mutated once built)
const E_OX = 0, E_OY = 1, E_OZ = 2, E_VX = 3, E_VY = 4, E_VZ = 5, E_P = 6, E_Y = 7, E_ST = 8,
  E_BITS = 9, E_W = 10, E_PW = 11, E_FZ = 12, E_N = 13, E_TP = 14;
const NE = 15;
const M_O = 1, M_V = 2, M_A = 4, M_ST = 8, M_BITS = 16, M_W = 32, M_PW = 64, M_FZ = 128, M_N = 256, M_TP = 512;
const ZERO_E = new Float64Array(NE);

// e: { o, v, a, st (ms the state was sampled), fl, gr, lg, d, bo, w, pw, fz, n, tp }
export function quantizeEntity(e) {
  const q = new Float64Array(NE);
  q[E_OX] = qPos(e.o[0]); q[E_OY] = qPos(e.o[1]); q[E_OZ] = qPos(e.o[2]);
  q[E_VX] = qVel(e.v[0]); q[E_VY] = qVel(e.v[1]); q[E_VZ] = qVel(e.v[2]);
  q[E_P] = qAng(e.a[0]); q[E_Y] = qAng(e.a[1]);
  q[E_ST] = Math.max(0, Math.round(e.st));
  q[E_BITS] = (e.fl & 1) | (e.gr ? 2 : 0) | (e.lg ? 4 : 0) | (e.d ? 8 : 0) | ((e.bo & 3) << 4);
  q[E_W] = e.w != null && W_INDEX[e.w] != null ? W_INDEX[e.w] + 1 : 0;
  q[E_PW] = e.pw & 255;
  q[E_FZ] = Math.max(0, Math.min(255, e.fz | 0));
  q[E_N] = Math.max(0, e.n | 0);
  q[E_TP] = Math.max(0, e.tp | 0);
  return q;
}

function entityMask(q, b) {
  let m = 0;
  if (q[E_OX] !== b[E_OX] || q[E_OY] !== b[E_OY] || q[E_OZ] !== b[E_OZ]) m |= M_O;
  if (q[E_VX] !== b[E_VX] || q[E_VY] !== b[E_VY] || q[E_VZ] !== b[E_VZ]) m |= M_V;
  if (q[E_P] !== b[E_P] || q[E_Y] !== b[E_Y]) m |= M_A;
  if (q[E_ST] !== b[E_ST]) m |= M_ST;
  if (q[E_BITS] !== b[E_BITS]) m |= M_BITS;
  if (q[E_W] !== b[E_W]) m |= M_W;
  if (q[E_PW] !== b[E_PW]) m |= M_PW;
  if (q[E_FZ] !== b[E_FZ]) m |= M_FZ;
  if (q[E_N] !== b[E_N]) m |= M_N;
  if (q[E_TP] !== b[E_TP]) m |= M_TP;
  return m;
}

// t: the snapshot's time (the sample time goes as its age)
function writeEntity(w, q, b, mask, t) {
  w.uv(mask);
  if (mask & M_O) { w.sv(q[E_OX] - b[E_OX]); w.sv(q[E_OY] - b[E_OY]); w.sv(q[E_OZ] - b[E_OZ]); }
  if (mask & M_V) { w.sv(q[E_VX] - b[E_VX]); w.sv(q[E_VY] - b[E_VY]); w.sv(q[E_VZ] - b[E_VZ]); }
  if (mask & M_A) { w.sv(angDiff(q[E_P], b[E_P])); w.sv(angDiff(q[E_Y], b[E_Y])); }
  if (mask & M_ST) w.sv(t - q[E_ST]);
  if (mask & M_BITS) w.u8(q[E_BITS]);
  if (mask & M_W) w.u8(q[E_W]);
  if (mask & M_PW) w.u8(q[E_PW]);
  if (mask & M_FZ) w.u8(q[E_FZ]);
  if (mask & M_N) w.uv(q[E_N]);
  if (mask & M_TP) w.uv(q[E_TP]);
}

function readEntity(r, b, mask, t) {
  const q = new Float64Array(b);
  if (mask & M_O) { q[E_OX] = b[E_OX] + r.sv(); q[E_OY] = b[E_OY] + r.sv(); q[E_OZ] = b[E_OZ] + r.sv(); }
  if (mask & M_V) { q[E_VX] = b[E_VX] + r.sv(); q[E_VY] = b[E_VY] + r.sv(); q[E_VZ] = b[E_VZ] + r.sv(); }
  if (mask & M_A) { q[E_P] = angAdd(b[E_P], r.sv()); q[E_Y] = angAdd(b[E_Y], r.sv()); }
  if (mask & M_ST) q[E_ST] = t - r.sv();
  if (mask & M_BITS) q[E_BITS] = r.u8();
  if (mask & M_W) q[E_W] = r.u8();
  if (mask & M_PW) q[E_PW] = r.u8();
  if (mask & M_FZ) q[E_FZ] = r.u8();
  if (mask & M_N) q[E_N] = r.uv();
  if (mask & M_TP) q[E_TP] = r.uv();
  return q;
}

// a decoded entity in the shape of a v1 snapshot's players (client/game.js)
export function entityObject(id, q, t) {
  const bits = q[E_BITS];
  const e = {
    i: id, o: [dPos(q[E_OX]), dPos(q[E_OY]), dPos(q[E_OZ])], v: [q[E_VX], q[E_VY], q[E_VZ]], a: [dAng(q[E_P]), dAng(q[E_Y])],
    fl: bits & 1, gr: (bits >> 1) & 1, w: q[E_W] ? WEAPON_ORDER[q[E_W] - 1] : null, lg: (bits >> 2) & 1, d: (bits >> 3) & 1,
    n: q[E_N], tp: q[E_TP], ag: Math.max(0, t - q[E_ST]), pw: q[E_PW],
  };
  if (q[E_FZ]) e.fz = q[E_FZ];
  if (bits & 48) e.bo = (bits >> 4) & 3;
  return e;
}

// ------------------------------------------------------------ the client's own block ('me')

// hp, armor, armor class, owned weapons (bits), dead, frozen (Freeze Tag,
// 1..101), ammo per weapon, then each powerup's end time (server ms, 0: none)
const ME_HP = 0, ME_AR = 1, ME_AC = 2, ME_WS = 3, ME_D = 4, ME_FZ = 5, ME_AM = 6, ME_PU = ME_AM + NW;
const NM = ME_PU + PW_KEYS.length;
const MM_HP = 1, MM_AR = 2, MM_AC = 4, MM_WS = 8, MM_D = 16, MM_FZ = 32, MM_AM = 64, MM_PU = 128;
const ZERO_M = new Float64Array(NM);

// m: { hp, ar, ac, am: {w: n}, ws: [w...], d, fz, pu: {k: ms left} }, t: the snapshot's time
export function quantizeMe(m, t) {
  const q = new Float64Array(NM);
  q[ME_HP] = Math.round(m.hp) || 0; q[ME_AR] = Math.round(m.ar) || 0; q[ME_AC] = m.ac | 0;
  let ws = 0;
  for (const w of m.ws || []) if (W_INDEX[w] != null) ws |= 1 << W_INDEX[w];
  q[ME_WS] = ws;
  q[ME_D] = m.d ? 1 : 0;
  q[ME_FZ] = Math.max(0, Math.min(255, m.fz | 0));
  for (let i = 0; i < NW; i++) q[ME_AM + i] = Math.max(0, Math.round(m.am?.[WEAPON_ORDER[i]] || 0));
  for (let i = 0; i < PW_KEYS.length; i++) {
    const left = m.pu?.[PW_KEYS[i]];
    q[ME_PU + i] = left > 0 ? t + Math.max(1, Math.round(left)) : 0;
  }
  return q;
}

function writeMe(w, q, b, t) {
  let mask = 0, am = 0, pu = 0;
  if (q[ME_HP] !== b[ME_HP]) mask |= MM_HP;
  if (q[ME_AR] !== b[ME_AR]) mask |= MM_AR;
  if (q[ME_AC] !== b[ME_AC]) mask |= MM_AC;
  if (q[ME_WS] !== b[ME_WS]) mask |= MM_WS;
  if (q[ME_D] !== b[ME_D]) mask |= MM_D;
  if (q[ME_FZ] !== b[ME_FZ]) mask |= MM_FZ;
  for (let i = 0; i < NW; i++) if (q[ME_AM + i] !== b[ME_AM + i]) am |= 1 << i;
  for (let i = 0; i < PW_KEYS.length; i++) if (q[ME_PU + i] !== b[ME_PU + i]) pu |= 1 << i;
  if (am) mask |= MM_AM;
  if (pu) mask |= MM_PU;
  w.uv(mask);
  if (mask & MM_HP) w.sv(q[ME_HP] - b[ME_HP]);
  if (mask & MM_AR) w.sv(q[ME_AR] - b[ME_AR]);
  if (mask & MM_AC) w.u8(q[ME_AC]);
  if (mask & MM_WS) w.uv(q[ME_WS]);
  if (mask & MM_D) w.u8(q[ME_D]);
  if (mask & MM_FZ) w.u8(q[ME_FZ]);
  if (am) { w.uv(am); for (let i = 0; i < NW; i++) if (am & (1 << i)) w.sv(q[ME_AM + i] - b[ME_AM + i]); }
  if (pu) { w.uv(pu); for (let i = 0; i < PW_KEYS.length; i++) if (pu & (1 << i)) w.uv(q[ME_PU + i] ? q[ME_PU + i] - t : 0); }
}

function readMe(r, b, t) {
  const q = new Float64Array(b);
  const mask = r.uv();
  if (mask & MM_HP) q[ME_HP] = b[ME_HP] + r.sv();
  if (mask & MM_AR) q[ME_AR] = b[ME_AR] + r.sv();
  if (mask & MM_AC) q[ME_AC] = r.u8();
  if (mask & MM_WS) q[ME_WS] = r.uv();
  if (mask & MM_D) q[ME_D] = r.u8();
  if (mask & MM_FZ) q[ME_FZ] = r.u8();
  if (mask & MM_AM) { const am = r.uv(); for (let i = 0; i < NW; i++) if (am & (1 << i)) q[ME_AM + i] = b[ME_AM + i] + r.sv(); }
  if (mask & MM_PU) { const pu = r.uv(); for (let i = 0; i < PW_KEYS.length; i++) if (pu & (1 << i)) { const d = r.uv(); q[ME_PU + i] = d ? t + d : 0; } }
  return q;
}

// the v1 'me' block (client/game.js reconcileMe), plus fz
export function meObject(q, t) {
  const am = {}, ws = [], pu = {};
  for (let i = 0; i < NW; i++) {
    am[WEAPON_ORDER[i]] = q[ME_AM + i];
    if (q[ME_WS] & (1 << i)) ws.push(WEAPON_ORDER[i]);
  }
  for (let i = 0; i < PW_KEYS.length; i++) if (q[ME_PU + i] > t) pu[PW_KEYS[i]] = q[ME_PU + i] - t;
  return { hp: q[ME_HP], ar: q[ME_AR], ac: q[ME_AC], am, ws, d: q[ME_D], pu, fz: q[ME_FZ] };
}

// ------------------------------------------------------------ server: per-client encoder

const EMPTY = { ids: [], qs: [] };

// One per v2 client: the ring of what it was sent, its ack, and how long
// each entity has waited when a snapshot overflowed its budget.
export class SnapEncoder {
  constructor() {
    this.seq = 0;
    this.ack = 0;
    this.ring = new Array(RING);
    this.waited = new Map(); // id -> snapshots an update to it didn't fit
    this.body = new Writer(4096);
    this.out = new Writer(2048);
    this.r = { id: [], start: [], len: [], pri: [], q: [], b: [], take: [] }; // records, reused
    this.stats = { full: 0, delta: 0, truncated: 0 };
  }

  // the client has everything up to seq (reordered, stale or impossible acks are ignored)
  onAck(seq) {
    if (Number.isInteger(seq) && seq > this.ack && seq <= this.seq) this.ack = seq;
  }

  // the snapshot acked last, while it's still in the ring (else: a full snapshot)
  baseline() {
    if (!this.ack || this.seq + 1 - this.ack >= RING) return null;
    const e = this.ring[this.ack % RING];
    return e && e.seq === this.ack ? e : null;
  }

  // when snapshot seq went out (for the slow-ack check), or -1
  sentAt(seq) { const e = this.ring[seq % RING]; return e && e.seq === seq ? e.t : -1; }

  // t: server time; ents: [{ id, q, pri }] sorted by id; me: quantizeMe(...) or null.
  // Returns the frame. Everything that doesn't fit `budget` keeps its
  // baseline state on the client and waits (with rising priority) for the next one.
  encode(t, ents, me, budget = SNAP_BUDGET) {
    const seq = ++this.seq;
    const base = this.baseline();
    const bl = base || EMPTY;
    const out = this.out.reset(), body = this.body.reset();
    out.u8(TAG_SNAP); out.uv(seq); out.uv(base ? seq - base.seq : 0); out.uv(t);
    out.u8(me ? 1 : 0);
    if (me) writeMe(out, me, base?.me || ZERO_M, t);

    // Walk the entities and the baseline together (both sorted by id) into
    // records (parallel arrays, reused): start >= 0 a changed or new entity
    // (its fields at body[start, start + len)), -1 a removal, -2 unchanged.
    const R = this.r;
    const bIds = bl.ids, bQs = bl.qs;
    let n = 0, j = 0, size = out.o + 3, records = 0;
    for (let i = 0; i < ents.length; i++) {
      const e = ents[i], id = e.id, q = e.q;
      while (j < bIds.length && bIds[j] < id) {
        R.id[n] = bIds[j]; R.start[n] = -1; R.len[n] = 1; R.pri[n] = Infinity; R.q[n] = null; R.b[n] = bQs[j]; n++;
        size += 1 + uvLen(bIds[j]); records++; j++;
      }
      const b = j < bIds.length && bIds[j] === id ? bQs[j++] : null;
      const mask = b ? entityMask(q, b) : entityMask(q, ZERO_E) | M_O;
      R.id[n] = id; R.q[n] = q; R.b[n] = b;
      if (!mask) { R.start[n] = -2; n++; continue; } // unchanged: the client has it
      const start = body.o;
      writeEntity(body, q, b || ZERO_E, mask, t);
      R.start[n] = start; R.len[n] = body.o - start;
      R.pri[n] = e.pri + (this.waited.size ? (this.waited.get(id) || 0) * 4 : 0);
      size += R.len[n] + uvLen(id); records++; n++;
    }
    for (; j < bIds.length; j++) {
      R.id[n] = bIds[j]; R.start[n] = -1; R.len[n] = 1; R.pri[n] = Infinity; R.q[n] = null; R.b[n] = bQs[j]; n++;
      size += 1 + uvLen(bIds[j]); records++;
    }

    // over budget: removals first, then by priority; the rest keeps its baseline state
    const take = R.take;
    for (let i = 0; i < n; i++) take[i] = R.start[i] !== -2;
    if (size > budget) {
      this.stats.truncated++;
      const order = [];
      for (let i = 0; i < n; i++) if (take[i]) order.push(i);
      order.sort((x, y) => R.pri[y] - R.pri[x]);
      let room = budget - out.o - 3;
      records = 0;
      for (const i of order) {
        const cost = R.len[i] + uvLen(R.id[i]);
        if (cost <= room) { room -= cost; records++; continue; }
        take[i] = false;
        if (R.start[i] >= 0) this.waited.set(R.id[i], (this.waited.get(R.id[i]) || 0) + 1);
      }
    }

    // the records, and what the client will have for this seq (the next baselines)
    out.uv(records);
    const ids = [], qs = [];
    let prev = 0;
    for (let i = 0; i < n; i++) {
      const id = R.id[i], st = R.start[i];
      if (st === -2) { ids.push(id); qs.push(R.b[i]); continue; }
      if (!take[i]) { if (R.b[i]) { ids.push(id); qs.push(R.b[i]); } continue; } // (a new entity simply isn't there yet)
      out.uv(id - prev);
      prev = id;
      if (this.waited.size) this.waited.delete(id);
      if (st === -1) { out.u8(0); continue; }
      out.bytes(body.b, st, st + R.len[i]);
      ids.push(id); qs.push(R.q[i]);
    }
    for (let i = 0; i < n; i++) { R.q[i] = null; R.b[i] = null; } // (don't hold on to old states)
    this.ring[seq % RING] = { seq, t, ids, qs, me };
    if (base) this.stats.delta++; else this.stats.full++;
    return out.take();
  }
}

// ------------------------------------------------------------ client: decoder

// One per connection. decode() returns a v1-shaped snapshot message
// ({ type: 'snap', t, seq, p, me, vis }), or null for a frame it can't use:
// its baseline is gone, it's older than one already shown, or it's broken.
// `ack` is the newest snapshot decoded, for the client's 'st'.
export class SnapDecoder {
  constructor() {
    this.ring = new Array(RING);
    this.ack = 0;
    this.stats = { ok: 0, stale: 0, noBase: 0, bad: 0 };
  }

  decode(u8) {
    let snap;
    try { snap = this.read(u8); } catch { this.stats.bad++; return null; }
    if (!snap) return null;
    const slot = this.ring[snap.seq % RING];
    if (!slot || slot.seq < snap.seq) this.ring[snap.seq % RING] = snap;
    if (snap.seq <= this.ack) { this.stats.stale++; return null; } // (kept: a later delta may be based on it)
    this.ack = snap.seq;
    this.stats.ok++;
    const t = snap.t;
    const p = new Array(snap.ids.length);
    for (let i = 0; i < p.length; i++) p[i] = entityObject(snap.ids[i], snap.qs[i], t);
    // vis: p is every player this client is sent (the others are culled)
    return { type: 'snap', t, seq: snap.seq, p, me: snap.me ? meObject(snap.me, t) : undefined, vis: true };
  }

  read(u8) {
    const r = new Reader(u8);
    if (r.u8() !== TAG_SNAP) return null;
    const seq = r.uv(), back = r.uv(), t = r.uv(), flags = r.u8();
    if (!seq) return null;
    const old = this.ring[seq % RING];
    if (old && old.seq === seq) { this.stats.stale++; return null; } // a duplicate
    let base = null;
    if (back) {
      base = this.ring[(seq - back) % RING];
      if (back >= RING || !base || base.seq !== seq - back) { this.stats.noBase++; return null; }
    }
    const me = flags & 1 ? readMe(r, base?.me || ZERO_M, t) : null;
    if (flags & 2) r.skip(r.uv()); // reserved extension block
    const n = r.uv();
    const bl = base || EMPTY;
    const ids = [], qs = [];
    let j = 0, id = 0;
    for (let k = 0; k < n; k++) {
      id += r.uv();
      while (j < bl.ids.length && bl.ids[j] < id) { ids.push(bl.ids[j]); qs.push(bl.qs[j]); j++; }
      const b = j < bl.ids.length && bl.ids[j] === id ? bl.qs[j++] : null;
      const mask = r.uv();
      if (!mask) continue; // removed
      ids.push(id);
      qs.push(readEntity(r, b || ZERO_E, mask, t));
    }
    for (; j < bl.ids.length; j++) { ids.push(bl.ids[j]); qs.push(bl.qs[j]); }
    if (r.o !== u8.length) throw new RangeError('trailing bytes');
    return { seq, t, ids, qs, me: me || base?.me || null };
  }
}

// ------------------------------------------------------------ client state ('st')

// st: the v1 'st' fields plus ack (newest snapshot seq) and q (the client's
// own sequence number). Returns the frame.
const stw = new Writer(64);
export function encodeState(st) {
  const w = stw.reset();
  w.u8(TAG_STATE);
  w.uv(Math.max(0, st.q | 0));
  w.uv(Math.max(0, st.ack | 0));
  w.uv(Math.max(0, st.n | 0));
  w.sv(qPos(st.o[0])); w.sv(qPos(st.o[1])); w.sv(qPos(st.o[2]));
  w.sv(qVel(st.v[0])); w.sv(qVel(st.v[1])); w.sv(qVel(st.v[2]));
  w.u16(qAng(st.a[0])); w.u16(qAng(st.a[1]));
  w.u8((st.fl & 1) | (st.gr ? 2 : 0) | (st.lg ? 4 : 0));
  w.u8(st.w != null && W_INDEX[st.w] != null ? W_INDEX[st.w] + 1 : 0);
  w.uv(Math.max(0, st.tp | 0));
  w.sv(Math.round(Number(st.ct) || 0));
  return w.take();
}

// -> the v1 'st' message (plus ack and _q), or null when it's malformed
export function decodeState(u8) {
  try {
    const r = new Reader(u8);
    if (r.u8() !== TAG_STATE) return null;
    const q = r.uv(), ack = r.uv(), n = r.uv();
    const o = [dPos(r.sv()), dPos(r.sv()), dPos(r.sv())];
    const v = [r.sv(), r.sv(), r.sv()];
    const a = [dAng(r.u16()), dAng(r.u16())];
    const bits = r.u8(), wi = r.u8();
    const tp = r.uv(), ct = r.sv();
    if (r.o !== u8.length) return null;
    return { type: 'st', n, o, v, a, fl: bits & 1, gr: (bits >> 1) & 1, lg: (bits >> 2) & 1, w: wi ? WEAPON_ORDER[wi - 1] ?? null : null, tp, ct, ack, _q: q };
  } catch {
    return null;
  }
}

// the part of an encoded state that says whether anything changed (all but q, ack and ct)
export function stateKey(st) {
  return `${st.n}|${qPos(st.o[0])},${qPos(st.o[1])},${qPos(st.o[2])}|${qVel(st.v[0])},${qVel(st.v[1])},${qVel(st.v[2])}|${qAng(st.a[0])},${qAng(st.a[1])}|${st.fl & 1}${st.gr ? 1 : 0}${st.lg ? 1 : 0}|${st.w}|${st.tp | 0}`;
}
