// Protocol v2 (shared/netcodec.js, shared/interest.js): the binary codec,
// deltas against the acknowledged baseline under loss and reordering, the
// full-snapshot fallback, culling, budget truncation, and v1 / v2
// negotiation with a real server.
import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import {
  PROTO, TAG_SNAP, RING, SnapEncoder, SnapDecoder, quantizeEntity, quantizeMe, entityObject, meObject,
  encodeState, decodeState,
} from '../shared/netcodec.js';
import { ServerPvs, interestFor, HEAR_DIST, KEEP_MS } from '../shared/interest.js';
import { Room } from '../shared/room.js';
import { startServer } from '../server/app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// a small deterministic PRNG
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const angErr = (a, b) => { let d = (a - b) % 360; if (d > 180) d -= 360; if (d < -180) d += 360; return Math.abs(d); };

function randomEntity(r, t) {
  return {
    o: [(r() - 0.5) * 16000, (r() - 0.5) * 16000, (r() - 0.5) * 4000], v: [(r() - 0.5) * 1400, (r() - 0.5) * 1400, (r() - 0.5) * 1800],
    a: [(r() - 0.5) * 178, r() * 720 - 360], st: t - Math.floor(r() * 200), fl: r() < 0.3 ? 1 : 0, gr: r() < 0.5, lg: r() < 0.2, d: r() < 0.1,
    bo: Math.floor(r() * 4), w: ['gt', 'mg', 'rl', 'rg', null][Math.floor(r() * 5)], pw: Math.floor(r() * 64), fz: r() < 0.2 ? 1 + Math.floor(r() * 100) : 0,
    n: Math.floor(r() * 50), tp: Math.floor(r() * 9),
  };
}

test('codec: entity, me and state round trips stay within the quantization bounds', () => {
  const r = rng(1);
  const t = 123456789;
  for (let k = 0; k < 300; k++) {
    const src = randomEntity(r, t);
    const enc = new SnapEncoder(), dec = new SnapDecoder();
    const q = quantizeEntity(src);
    const me = quantizeMe({ hp: 150 - Math.floor(r() * 300), ar: Math.floor(r() * 200), ac: 2, am: { mg: 100, rl: 7, bfg: 0 }, ws: ['gt', 'mg', 'rl'], d: 0, fz: 0, pu: { quad: 12345, haste: 800 } }, t);
    const frame = enc.encode(t, [{ id: 7, q, pri: 1 }], me);
    assert.equal(frame[0], TAG_SNAP);
    const m = dec.decode(frame);
    assert.ok(m, 'decoded');
    const e = m.p[0];
    assert.equal(e.i, 7);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(e.o[i] - src.o[i]) <= 1 / 16 + 1e-9, `position within 1/16: ${e.o[i]} vs ${src.o[i]}`);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(e.v[i] - src.v[i]) <= 0.5 + 1e-9, 'velocity within 0.5');
    for (let i = 0; i < 2; i++) assert.ok(angErr(e.a[i], src.a[i]) <= 360 / 65536 / 2 + 1e-9, `angle within half a step: ${e.a[i]} vs ${src.a[i]}`);
    assert.equal(m.t - e.ag, src.st, 'sample time exact');
    assert.equal(e.fl, src.fl); assert.equal(e.gr, src.gr ? 1 : 0); assert.equal(e.lg, src.lg ? 1 : 0); assert.equal(e.d, src.d ? 1 : 0);
    assert.equal(e.bo | 0, src.bo); assert.equal(e.w, src.w); assert.equal(e.pw, src.pw); assert.equal(e.fz | 0, src.fz);
    assert.equal(e.n, src.n); assert.equal(e.tp, src.tp);
    assert.deepEqual(m.me.ws, ['gt', 'mg', 'rl']);
    assert.equal(m.me.am.rl, 7); assert.equal(m.me.am.sg, 0);
    assert.deepEqual(m.me.pu, { quad: 12345, haste: 800 });
    assert.equal(m.me.ar, meObject(me, t).ar);
  }
  // client state
  for (let k = 0; k < 300; k++) {
    const src = { ...randomEntity(r, t), a: [(r() - 0.5) * 178, (r() - 0.5) * 358], w: 'rl', ct: t + Math.floor(r() * 1000), ack: Math.floor(r() * 1e6), q: k + 1 };
    const s = decodeState(encodeState(src));
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(s.o[i] - src.o[i]) <= 1 / 16 + 1e-9);
    for (let i = 0; i < 2; i++) assert.ok(angErr(s.a[i], src.a[i]) <= 360 / 65536 / 2 + 1e-9);
    assert.equal(s.w, 'rl'); assert.equal(s.ct, src.ct); assert.equal(s.ack, src.ack); assert.equal(s._q, k + 1); assert.equal(s.tp, src.tp); assert.equal(s.n, src.n);
  }
  assert.equal(decodeState(new Uint8Array([3, 1])), null, 'a short frame is rejected');
});

test('codec: an unchanged entity costs nothing in a delta, and a snapshot is far smaller than JSON', () => {
  const t = 1000;
  const enc = new SnapEncoder(), dec = new SnapDecoder();
  const ents = [];
  for (let i = 0; i < 16; i++) ents.push({ id: 1000000 + i, q: quantizeEntity({ o: [i * 100, 50, 24], v: [320, 0, 0], a: [0, 90], st: t, n: 1, w: 'mg', gr: 1 }), pri: 1 });
  const full = enc.encode(t, ents, null);
  assert.ok(dec.decode(full));
  enc.onAck(dec.ack);
  const delta = enc.encode(t + 32, ents, null);
  assert.ok(delta.length < 12, `unchanged delta is tiny: ${delta.length} bytes`);
  const m = dec.decode(delta);
  assert.equal(m.p.length, 16, 'unchanged entities are still there');
  const json = JSON.stringify({ type: 'snap', t, p: ents.map((e) => entityObject(e.id, e.q, t)) });
  assert.ok(full.length * 4 < json.length, `full binary ${full.length} B vs JSON ${json.length} B`);
});

// the fuzz: server and client over a lossy, reordering link, acks lossy too
test('delta vs the acked baseline: under random loss and reordering the client always rebuilds the server\'s state', () => {
  for (const seed of [2, 3, 4, 5]) {
    const r = rng(seed);
    const enc = new SnapEncoder(), dec = new SnapDecoder();
    const live = new Map(); // id -> raw entity
    let t = 50000, nextId = 1;
    const down = [], up = []; // [deliverAt, payload]
    const sent = new Map(); // seq -> Map id -> q (what the server meant the client to have)
    let decoded = 0, full = 0;
    for (let step = 0; step < 1500; step++) {
      t += 32;
      // the world changes: joins, leaves, moves, respawns
      if (r() < 0.05 || live.size < 2) live.set(nextId++, randomEntity(r, t));
      if (r() < 0.03 && live.size > 2) live.delete([...live.keys()][Math.floor(r() * live.size)]);
      for (const e of live.values()) {
        if (r() < 0.7) { e.o = e.o.map((x) => x + (r() - 0.5) * 30); e.v = e.v.map((x) => x + (r() - 0.5) * 50); e.a = [e.a[0] + (r() - 0.5) * 10, e.a[1] + (r() - 0.5) * 40]; e.st = t - Math.floor(r() * 40); }
        if (r() < 0.05) { e.n++; e.d = !e.d; e.w = ['gt', 'mg', 'rl', null][Math.floor(r() * 4)]; }
      }
      const ents = [...live.entries()].sort((a, b) => a[0] - b[0]).map(([id, e]) => ({ id, q: quantizeEntity(e), pri: r() }));
      const me = quantizeMe({ hp: 100 - (step % 50), ar: step % 7, ac: 1, am: { mg: step % 200 }, ws: ['mg'], d: 0, pu: step % 100 < 30 ? { quad: 3000 - (step % 100) * 32 } : {} }, t);
      const frame = enc.encode(t, ents, me, 1 << 20); // (no truncation here: every change fits)
      if (frame[2] === 0) full++;
      sent.set(enc.seq, { t, ents: new Map(ents.map((e) => [e.id, e.q])), me });
      // 20% lost, the rest delayed 0-150 ms (so reordered)
      if (r() > 0.2) down.push([t + Math.floor(r() * 150), frame]);
      // deliveries due
      down.sort((a, b) => a[0] - b[0]);
      while (down.length && down[0][0] <= t) {
        const f = down.shift()[1];
        const m = dec.decode(f);
        if (!m) continue;
        decoded++;
        const want = sent.get(m.seq);
        assert.equal(m.p.length, want.ents.size, `seed ${seed} seq ${m.seq}: entity count`);
        for (const e of m.p) {
          const q = want.ents.get(e.i);
          assert.ok(q, `seed ${seed}: entity ${e.i} exists on the server`);
          assert.deepEqual(e, entityObject(e.i, q, m.t), `seed ${seed} seq ${m.seq}: entity ${e.i}`);
        }
        assert.deepEqual(m.me, meObject(want.me, m.t), `seed ${seed}: me block`);
        // the client acks what it has: 30% of acks lost, delayed 0-100 ms
        if (r() > 0.3) up.push([t + Math.floor(r() * 100), dec.ack]);
      }
      up.sort((a, b) => a[0] - b[0]);
      while (up.length && up[0][0] <= t) enc.onAck(up.shift()[1]);
    }
    assert.ok(decoded > 700, `seed ${seed}: most snapshots decoded (${decoded})`);
    assert.ok(enc.stats.delta > enc.stats.full * 5, `seed ${seed}: mostly deltas (${enc.stats.delta} deltas, ${enc.stats.full} full)`);
  }
});

test('full snapshot fallback: no ack, a baseline too old, and a client missing the baseline', () => {
  const t = 1000;
  const q = quantizeEntity({ o: [1, 2, 3], v: [0, 0, 0], a: [0, 0], st: t, n: 1 });
  const enc = new SnapEncoder(), dec = new SnapDecoder();
  // no ack yet: every snapshot is full
  for (let i = 0; i < 3; i++) assert.equal(enc.encode(t + i, [{ id: 1, q, pri: 1 }], null)[2], 0, 'full while nothing is acked');
  const f = enc.encode(t + 3, [{ id: 1, q, pri: 1 }], null);
  assert.ok(dec.decode(f));
  enc.onAck(dec.ack);
  assert.notEqual(enc.encode(t + 4, [{ id: 1, q, pri: 1 }], null)[2], 0, 'a delta once acked');
  // acks stop: once the acked snapshot leaves the ring, back to full
  let last;
  for (let i = 0; i < RING; i++) last = enc.encode(t + 5 + i, [{ id: 1, q, pri: 1 }], null);
  assert.equal(last[2], 0, 'full when the baseline is too old');
  // an impossible or stale ack is ignored
  const ack = enc.ack;
  enc.onAck(enc.seq + 5); enc.onAck(ack - 1);
  assert.equal(enc.ack, ack);
  // a client that never got the baseline can't decode the delta, and doesn't ack it
  const enc2 = new SnapEncoder(), fresh = new SnapDecoder(), other = new SnapDecoder();
  other.decode(enc2.encode(t, [{ id: 1, q, pri: 1 }], null));
  enc2.onAck(1);
  const delta = enc2.encode(t + 32, [{ id: 1, q, pri: 1 }], null);
  assert.equal(fresh.decode(delta), null);
  assert.equal(fresh.stats.noBase, 1);
  assert.equal(fresh.ack, 0);
  // garbage doesn't throw
  assert.equal(fresh.decode(new Uint8Array([TAG_SNAP, 255, 255])), null);
});

test('truncation: a snapshot stays within its budget and the rest rotate in over the next ones', () => {
  const enc = new SnapEncoder(), dec = new SnapDecoder();
  const BUDGET = 200;
  const N = 24;
  let t = 5000;
  const lastSeen = new Map(); // id -> seq its current state arrived
  const moved = (k) => Array.from({ length: N }, (_, i) => ({ id: i + 1, q: quantizeEntity({ o: [i * 1000 + k * 17, -i * 700, 40 + k], v: [k, -k, 0], a: [0, k * 3], st: t, n: 1, w: 'mg' }), pri: i === 0 ? 100 : 1 }));
  let truncated = 0;
  // every entity changes every snapshot; only a few fit
  for (let k = 0; k < 40; k++) {
    t += 32;
    const ents = moved(k);
    const f = enc.encode(t, ents, null, BUDGET);
    assert.ok(f.length <= BUDGET, `frame ${f.length} B within ${BUDGET}`);
    const m = dec.decode(f);
    assert.ok(m);
    enc.onAck(dec.ack);
    for (const e of m.p) if (m.t - e.ag === t) lastSeen.set(e.i, k);
    if (m.p.length < N || [...lastSeen.values()].some((v) => v !== k)) truncated++;
  }
  assert.ok(enc.stats.truncated > 30, 'most snapshots were over budget');
  // everyone got fresh updates recently, and the top priority one every time
  for (let i = 1; i <= N; i++) assert.ok(lastSeen.has(i) && 39 - lastSeen.get(i) <= N, `entity ${i} updated recently (last at ${lastSeen.get(i)})`);
  assert.equal(lastSeen.get(1), 39, 'the highest priority entity is always in');
  // what was left out keeps its old state instead of disappearing
  const m = dec.ring[dec.ack % RING];
  assert.equal(m.ids.length, N);
});

// a PVS with two clusters split at x = 0, each seeing only its own chunk
function testPvs() {
  const row = (b) => Buffer.from([b]).toString('base64');
  const clusterRow = Buffer.from(new Uint16Array([0, 1]).buffer).toString('base64');
  return new ServerPvs(
    { cell: 640, chunks: [[0, 3, 0, 0, 0], [3, 3, -4, 0, 0]], rows: [row(1), row(2)], clusterRow },
    { nodePlanes: new Float32Array([1, 0, 0, 0]), nodeChildren: new Int32Array([-1, -2]), leafCluster: new Int16Array([0, 1]) },
  );
}

test('culling: a hidden enemy is left out; teammates, flag carriers, the audible and spectators are kept', () => {
  const pvs = testPvs();
  assert.equal(pvs.clusterAt([100, 0, 0]), 0);
  assert.equal(pvs.clusterAt([-100, 0, 0]), 1);
  const me = { id: 1, o: [100, 50, 20], team: 'red' };
  const hidden = { id: 2, o: [-2300, 50, 20], team: 'blue' };
  const mate = { id: 3, o: [-2300, 90, 20], team: 'red' };
  const carrier = { id: 4, o: [-2400, 90, 20], team: 'blue', carrying: 'red' };
  const nearHidden = { id: 5, o: [-500, 50, 20], team: 'blue' }; // behind the "wall" but within earshot
  const inSight = { id: 6, o: [600, 50, 20], team: 'blue' };
  const players = [me, hidden, mate, carrier, nearHidden, inSight];
  const qs = new Map(players.map((p) => [p.id, quantizeEntity({ o: p.o, v: [0, 0, 0], a: [0, 0], st: 0 })]));
  const ids = (ctx, viewer = me) => interestFor(viewer, players, qs, ctx, []).map((e) => e.id);
  assert.ok(Math.hypot(-2300 - 100, 0) > HEAR_DIST);
  assert.deepEqual(ids({ pvs, teams: true, t: 0 }), [3, 4, 5, 6]);
  // no teams: the teammate is just another hidden enemy
  me.netSeen = null;
  assert.deepEqual(ids({ pvs, teams: false, t: 0 }), [4, 5, 6]);
  // hysteresis: someone who was of interest stays in for KEEP_MS
  hidden.o = [300, 50, 20];
  assert.ok(ids({ pvs, teams: false, t: 1000 }).includes(2));
  hidden.o = [-2300, 50, 20];
  assert.ok(ids({ pvs, teams: false, t: 1000 + KEEP_MS - 10 }).includes(2), 'kept for a moment');
  assert.ok(!ids({ pvs, teams: false, t: 1000 + KEEP_MS + 10 }).includes(2), 'then culled');
  // the intermission and spectators see everyone; no PVS, everyone
  assert.deepEqual(ids({ pvs, teams: false, all: true, t: 5000 }), [2, 3, 4, 5, 6]);
  assert.deepEqual(ids({ pvs, teams: false, t: 5000 }, { ...me, team: 'spectator', netSeen: null }), [2, 3, 4, 5, 6]);
  assert.deepEqual(ids({ pvs: null, teams: false, t: 5000 }, { ...me, netSeen: null }), [2, 3, 4, 5, 6]);
  // nearer and visible first
  const pri = interestFor({ ...me, netSeen: null }, players, qs, { pvs, teams: false, t: 0 }, []);
  const byId = new Map(pri.map((e) => [e.id, e.pri]));
  assert.ok(byId.get(6) > byId.get(5), 'in sight ranks above hidden-but-audible');
});

test('room: a v2 client gets binary snapshots culled by the PVS, and its binary state moves it', () => {
  const room = new Room('NET2', { name: 'n', map: 'savanna', bots: 0, maxPlayers: 8, warmup: false, mode: 'ffa' }, () => {});
  clearInterval(room.timer);
  room.pvs = testPvs();
  const mk = (id, proto) => {
    const c = { id, name: `p${id}`, appearance: {}, proto, frames: [], json: [], ws: { readyState: 1, send(d) { if (typeof d === 'string') c.json.push(JSON.parse(d)); else c.frames.push(d); } } };
    c.send = (o) => c.ws.send(JSON.stringify(o));
    return c;
  };
  const a = mk(1, PROTO), b = mk(2, PROTO), old = mk(3, undefined);
  for (const c of [a, b, old]) room.addPlayer(c);
  assert.equal(a.json.find((m) => m.type === 'joined').proto, 2);
  assert.equal(old.json.find((m) => m.type === 'joined').proto, 1);
  const P = (c) => room.players.get(c.id);
  P(a).o = [100, 0, 0]; P(b).o = [-2500, 0, 0]; P(old).o = [120, 30, 0];
  const dec = new SnapDecoder();
  const snap = () => { a.frames.length = 0; room.sendSnapshots(Math.floor(performance.now())); return dec.decode(a.frames[0]); };
  let m = snap();
  assert.deepEqual(m.p.map((e) => e.i).sort(), [3], 'the hidden player is left out');
  assert.ok(m.me && m.me.hp > 0, 'own block present');
  assert.ok(old.json.some((j) => j.type === 'snap' && j.p.length === 3), 'a v1 client still gets JSON with everyone');
  // b comes into view (its binary state, as the client sends it)
  const st = { n: P(b).spawnCount, o: [300, 10, 0], v: [0, 0, 0], a: [0, 90], fl: 0, gr: 1, lg: 0, w: 'mg', tp: 0, ct: Math.floor(performance.now()), ack: dec.ack, q: 1 };
  room.onBinary(b, encodeState(st));
  assert.deepEqual(P(b).o, [300, 10, 0]);
  m = snap();
  assert.deepEqual(m.p.map((e) => e.i).sort(), [2, 3], 'visible now');
  assert.deepEqual(m.p.find((e) => e.i === 2).o, [300, 10, 0]);
  // a reordered (older) state is dropped, its ack still counts
  room.onBinary(b, encodeState({ ...st, o: [999, 0, 0], q: 1 }));
  assert.deepEqual(P(b).o, [300, 10, 0]);
  // a's ack moves its baseline: the next snapshot is a delta
  room.onBinary(a, encodeState({ ...st, n: P(a).spawnCount, o: [100, 0, 0], ack: dec.ack, q: 1 }));
  a.frames.length = 0;
  room.sendSnapshots(Math.floor(performance.now()));
  assert.notEqual(a.frames[0][2], 0, 'a delta against the acked snapshot');
});

// ------------------------------------------------------------ negotiation over a real server

function connect(port, proto) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const c = {
      ws, inbox: [], bin: [],
      send: (o) => ws.send(JSON.stringify(o)),
      wait(pred, ms = 4000) {
        return new Promise((res, rej) => {
          const t0 = Date.now();
          const check = () => {
            const i = c.inbox.findIndex(pred);
            if (i >= 0) { const m = c.inbox[i]; c.inbox.splice(0, i + 1); res(m); return; }
            if (Date.now() - t0 > ms) { rej(new Error('timed out')); return; }
            setTimeout(check, 5);
          };
          check();
        });
      },
    };
    ws.on('message', (d, isBinary) => { if (isBinary) c.bin.push(new Uint8Array(d)); else c.inbox.push(JSON.parse(d)); });
    ws.once('error', reject);
    ws.once('open', async () => {
      c.send({ type: 'hello', name: `proto${proto || 1}`, appearance: {}, ...(proto ? { proto } : {}) });
      c.welcome = await c.wait((m) => m.type === 'welcome');
      resolve(c);
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms = 8000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await sleep(25);
  }
}

for (const threads of [0, 2]) {
  test(`negotiation (${threads ? 'room threads' : 'main thread'}): v2 clients get binary delta snapshots, v1 clients JSON, in one room`, async () => {
    const app = startServer({ root: ROOT, port: 0, threads, caps: { duel: 5, arena: 5 }, loadMaps: false, log: () => {} });
    const port = await app.ready;
    try {
      const v2 = await connect(port, PROTO), v1 = await connect(port, 0);
      assert.equal(v2.welcome.proto, PROTO, 'the server advertises v2');
      v2.send({ type: 'create', name: 'mixed', mode: 'ffa', map: 'savanna', bots: 1, warmup: false });
      const j2 = await v2.wait((m) => m.type === 'joined');
      assert.equal(j2.proto, PROTO);
      v1.send({ type: 'join', code: j2.code });
      const j1 = await v1.wait((m) => m.type === 'joined');
      assert.equal(j1.proto, 1);
      // v1: JSON snapshots with every player
      const v1snaps = () => v1.inbox.filter((m) => m.type === 'snap' && m.p.length);
      await until(() => v1snaps().length > 3 && v1snaps().pop().p.length === 3);
      // v2: binary, decodable (the two others and its own block); no JSON players
      const dec = new SnapDecoder();
      let got = null;
      await until(() => { for (const f of v2.bin.splice(0)) if (f[0] === TAG_SNAP) got = dec.decode(f) || got; return got && got.p.length === 2 && got.me; });
      assert.ok(!v2.inbox.some((m) => m.type === 'snap' && m.p.length), 'no JSON players for v2');
      // the v2 client moves by binary state; the v1 client sees it
      const spawn = v2.inbox.filter((m) => m.type === 'spawn' && m.id === j2.you).pop() || { n: 1 };
      let q = 0;
      await until(() => {
        v2.ws.send(encodeState({ n: spawn.n, o: [111, 222, 40], v: [0, 0, 0], a: [0, 45], fl: 0, gr: 1, lg: 0, w: 'mg', tp: 0, ct: 0, ack: dec.ack, q: ++q }));
        const e = v1snaps().pop()?.p.find((x) => x.i === j2.you);
        return e && e.o[0] === 111 && e.o[1] === 222 && e.o[2] === 40;
      });
      // acked: deltas
      await until(() => v2.bin.some((f) => f[0] === TAG_SNAP && f[2] !== 0));
      v1.ws.close(); v2.ws.close();
    } finally {
      await app.close();
    }
  });
}
