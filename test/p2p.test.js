// Player-hosted rooms: the message chunking helper, the snapshot split, and
// the server's side (listing, signalling forwarding and its caps, the relay
// cap, cleanup when the host goes).
import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkMessage, Reassembler, P2P_MAX, utf8Len, splitSnap, isUnreliableType } from '../shared/p2p.js';
import { HostedRooms, SIG_MAX_BYTES, SIG_BURST, RELAY_BURST, RELAY_RESERVE, HOST_LEFT } from '../server/hosted.js';

// ------------------------------------------------------------ chunking

test('small messages go out whole', () => {
  const s = JSON.stringify({ type: 'chat', text: 'hi' });
  assert.deepEqual(chunkMessage(s, 1), [s]);
});

test('big messages are chunked under the limit and reassemble exactly', () => {
  // a 'joined'-like message: ASCII, quotes, multi-byte text and emoji (surrogate pairs)
  const items = Array.from({ length: 3000 }, (_, i) => ({ id: i, kind: 'health_mega', o: [i * 1.5, -i, 32], name: 'Ærø "quoted" 🦊 ' + i }));
  const s = JSON.stringify({ type: 'joined', mapItems: items });
  const parts = chunkMessage(s, 7);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(utf8Len(p) <= P2P_MAX, `part of ${utf8Len(p)} bytes`);
  const asm = new Reassembler();
  // arrival order doesn't matter
  const order = parts.map((p, i) => i).reverse();
  let whole = null;
  for (const i of order) { const r = asm.push(JSON.parse(parts[i])); if (r != null) whole = r; }
  assert.equal(whole, s);
  assert.deepEqual(JSON.parse(whole), JSON.parse(s));
  assert.equal(asm.parts.size, 0);
  assert.equal(asm.pending, 0);
});

test('utf8Len counts bytes like TextEncoder', () => {
  for (const s of ['abc', 'Ærø', '🦊x', '"\\n', '中文']) assert.equal(utf8Len(s), new TextEncoder().encode(s).length);
});

test('the reassembler rejects bad chunks and forgets stale ones', () => {
  const asm = new Reassembler();
  assert.equal(asm.push({ k: 1, i: 5, n: 2, d: 'x' }), null);       // index out of range
  assert.equal(asm.push({ k: 1, i: 0, n: 100000, d: 'x' }), null);  // too many parts
  assert.equal(asm.push({ k: 1, i: 0, n: 2, d: 5 }), null);         // not a string
  assert.equal(asm.parts.size, 0);
  assert.equal(asm.push({ k: 2, i: 0, n: 2, d: 'ab' }, 0), null);
  assert.equal(asm.push({ k: 2, i: 0, n: 2, d: 'ab' }, 0), null);   // duplicate: ignored
  assert.equal(asm.pending, 2);
  asm.push({ k: 3, i: 0, n: 2, d: 'x' }, 60000);                    // much later: k 2 is stale
  assert.ok(!asm.parts.has(2));
  assert.equal(asm.push({ k: 3, i: 1, n: 2, d: 'y' }, 60001), 'xy');
});

// ------------------------------------------------------------ channels

test('snapshots split into a reliable part (events, items, scores) and unreliable state', () => {
  const snap = { type: 'snap', t: 100, p: [{ i: 1, o: [0, 0, 0] }], ev: [{ type: 'frag' }], it: '0101', sc: [[1, 2, 3]], me: { hp: 100 }, fl: { red: 1 } };
  const { rel, unrel } = splitSnap(snap);
  assert.deepEqual(rel, { type: 'snap', t: 100, p: [], ev: [{ type: 'frag' }], it: '0101', sc: [[1, 2, 3]] });
  assert.deepEqual(unrel, { type: 'snap', t: 100, p: snap.p, me: { hp: 100 }, fl: { red: 1 } });
  // nothing worth resending: no reliable part
  assert.equal(splitSnap({ type: 'snap', t: 1, p: [], ev: [] }).rel, null);
  assert.ok(isUnreliableType('st') && isUnreliableType('snap') && !isUnreliableType('chat') && !isUnreliableType('joined'));
});

// ------------------------------------------------------------ lobby

function setup() {
  const lobby = new Set();
  let changes = 0, codeN = 0;
  const hosted = new HostedRooms({
    makeCode: () => `C${String(codeN++).padStart(3, '0')}`,
    toLobby: (c, reply) => { lobby.add(c); if (reply) c.send({ ...reply, rooms: [] }); },
    changed: () => { changes++; },
  });
  let nextId = 1;
  const mk = (name) => {
    const inbox = [], raw = [];
    const c = {
      id: nextId++, name, appearance: { species: 'fox' }, inbox, raw,
      ws: { readyState: 1, send: (s) => { if (typeof s === 'string') inbox.push(JSON.parse(s)); else raw.push(s); } },
      send: (o) => inbox.push(o),
      of: (type) => inbox.filter((m) => m.type === type),
    };
    return c;
  };
  return { hosted, lobby, mk, changes: () => changes };
}

test('a hosted room is listed as p2p with the host name, and updates from hostinfo', () => {
  const { hosted, mk } = setup();
  const host = mk('Alfa');
  const hr = hosted.create(host, { name: 'Friday <b>frags</b>', map: 'savanna', mode: 'tdm', maxPlayers: 4, fraglimit: 999 });
  assert.equal(host.of('hosted')[0].code, hr.code);
  const s = hr.summary();
  assert.equal(s.p2p, true);
  assert.equal(s.host, 'Alfa');
  assert.equal(s.name, 'Friday bfrags/b'); // markup stripped
  assert.equal(s.mode, 'tdm');
  assert.equal(s.fraglimit, 100);        // clamped
  assert.equal(s.players, 1);
  assert.equal(s.maxPlayers, 4);
  hosted.onMessage(host, { type: 'hostinfo', map: 'nope', mode: 'ctf', private: true, maxPlayers: 16, bots: 3 });
  assert.equal(hr.info.mode, 'ctf');
  assert.equal(hr.info.map, 'savanna');  // unknown map: kept
  assert.equal(hr.info.private, true);
  assert.equal(hr.info.maxPlayers, 4);   // fixed at creation
  assert.equal(hr.info.bots, 3);
});

test('join starts a signalling session; full rooms turn joiners away', () => {
  const { hosted, mk } = setup();
  const host = mk('Alfa');
  const hr = hosted.create(host, { map: 'savanna', maxPlayers: 2 });
  const b = mk('Bravo'), c = mk('Charlie');
  assert.ok(hosted.join(b, hr));
  assert.deepEqual(b.of('p2p')[0], { type: 'p2p', code: hr.code, host: 'Alfa', peer: b.id, settings: hr.info });
  assert.deepEqual(host.of('p2pjoin')[0], { type: 'p2pjoin', peer: b.id, name: 'Bravo', appearance: { species: 'fox' } });
  assert.equal(hr.summary().players, 2);
  assert.ok(!hosted.join(c, hr));
  assert.equal(c.of('error')[0].message, 'Room is full');
  assert.equal(c.p2p, undefined);
});

test('signalling is forwarded only between the host and its own joiners, size- and rate-capped', () => {
  const { hosted, mk } = setup();
  const host = mk('Alfa'), other = mk('Other');
  const hr = hosted.create(host, { map: 'savanna' });
  const hr2 = hosted.create(other, { map: 'savanna' });
  const b = mk('Bravo'), x = mk('Xray');
  hosted.join(b, hr);
  hosted.join(x, hr2);
  hosted.onMessage(b, { type: 'sig', d: { t: 'offer', sdp: 'v=0' } });
  assert.deepEqual(host.of('sig').at(-1), { type: 'sig', peer: b.id, d: { t: 'offer', sdp: 'v=0' } });
  hosted.onMessage(host, { type: 'sig', peer: b.id, d: { t: 'answer', sdp: 'v=0' } });
  assert.deepEqual(b.of('sig').at(-1), { type: 'sig', d: { t: 'answer', sdp: 'v=0' } });
  // a host can't signal another room's joiner
  hosted.onMessage(host, { type: 'sig', peer: x.id, d: { t: 'answer' } });
  assert.equal(x.of('sig').length, 0);
  // not an object / too big: dropped
  const n = host.of('sig').length;
  hosted.onMessage(b, { type: 'sig', d: 'string' });
  hosted.onMessage(b, { type: 'sig', d: [1, 2] });
  hosted.onMessage(b, { type: 'sig', d: { t: 'offer', sdp: 'x'.repeat(SIG_MAX_BYTES) } });
  assert.equal(host.of('sig').length, n);
  // rate: a burst, then nothing
  for (let i = 0; i < SIG_BURST * 2; i++) hosted.onMessage(b, { type: 'sig', d: { t: 'ice', c: [] } });
  assert.ok(host.of('sig').length - n <= SIG_BURST, `${host.of('sig').length - n} forwarded`);
  assert.ok(host.of('sig').length - n >= SIG_BURST - 5);
});

test('the relay only carries a joiner that asked for it, and is capped per room', () => {
  const { hosted, mk } = setup();
  const host = mk('Alfa');
  const hr = hosted.create(host, { map: 'savanna' });
  const b = mk('Bravo');
  hosted.join(b, hr);
  hosted.onMessage(b, { type: 'p2prelay', u: 0, d: { type: 'chat', text: 'hi' } });
  assert.equal(host.of('p2prelay').length, 0); // not relayed yet
  hosted.onMessage(b, { type: 'p2pmode', relay: true });
  assert.deepEqual(host.of('p2pmode')[0], { type: 'p2pmode', peer: b.id, relay: true });
  hosted.onMessage(b, { type: 'p2prelay', u: 0, d: { type: 'chat', text: 'hi' } });
  assert.deepEqual(host.of('p2prelay')[0], { type: 'p2prelay', peer: b.id, u: 0, d: { type: 'chat', text: 'hi' } });
  hosted.onMessage(host, { type: 'p2prelay', peer: b.id, u: 1, d: { type: 'snap', t: 1, p: [] } });
  assert.deepEqual(b.of('p2prelay')[0], { type: 'p2prelay', u: 1, d: { type: 'snap', t: 1, p: [] } });
  // flood: unreliable traffic stops while the reserve is left for reliable messages
  const big = { type: 'snap', t: 2, p: [], pad: 'x'.repeat(10000) };
  let sent = 0;
  for (let i = 0; i < 100; i++) { const before = b.of('p2prelay').length; hosted.onMessage(host, { type: 'p2prelay', peer: b.id, u: 1, d: big }); sent += b.of('p2prelay').length - before; }
  assert.ok(sent * 10000 <= RELAY_BURST - RELAY_RESERVE + 20000, `${sent} unreliable sent`);
  const rel = b.of('p2prelay').length;
  hosted.onMessage(host, { type: 'p2prelay', peer: b.id, u: 0, d: { type: 'chat', text: 'still here' } });
  assert.equal(b.of('p2prelay').length, rel + 1);
  assert.ok(hr.relayDropped > 0);
  // relayed voice: binary frames tagged with the joiner id on the way to the host
  hosted.onBinary(b, new Uint8Array([1, 0, 1, 0, 9]));
  const f = host.raw.at(-1);
  assert.equal(new DataView(f.buffer, f.byteOffset).getUint32(0, true), b.id);
  assert.deepEqual([...f.subarray(4)], [1, 0, 1, 0, 9]);
});

test('the host leaving ends the room: joiners are told and go back to the lobby', () => {
  const { hosted, lobby, mk } = setup();
  const host = mk('Alfa');
  const hr = hosted.create(host, { map: 'savanna' });
  const b = mk('Bravo'), c = mk('Charlie');
  hosted.join(b, hr); hosted.join(c, hr);
  hosted.onMessage(host, { type: 'unhost' });
  assert.ok(!hosted.has(hr.code));
  for (const j of [b, c]) {
    assert.equal(j.of('p2pend')[0].message, HOST_LEFT);
    assert.equal(j.p2p, null);
    assert.ok(lobby.has(j));
  }
  assert.ok(lobby.has(host));
  assert.equal(host.of('left').length, 1);
  assert.equal(host.hosting, null);
  // the host's socket closing does the same (without replying to the host)
  const host2 = mk('Delta');
  const hr2 = hosted.create(host2, { map: 'savanna' });
  const e = mk('Echo');
  hosted.join(e, hr2);
  hosted.disconnect(host2);
  assert.ok(!hosted.has(hr2.code));
  assert.equal(e.of('p2pend').length, 1);
  assert.equal(host2.of('left').length, 0);
});

test('a joiner leaving (or disconnecting) frees its slot and tells the host', () => {
  const { hosted, lobby, mk } = setup();
  const host = mk('Alfa');
  const hr = hosted.create(host, { map: 'savanna', maxPlayers: 3 });
  const b = mk('Bravo'), c = mk('Charlie');
  hosted.join(b, hr); hosted.join(c, hr);
  assert.equal(hr.summary().players, 3);
  hosted.onMessage(b, { type: 'leave' });
  assert.equal(b.of('left').length, 1);
  assert.ok(lobby.has(b));
  hosted.disconnect(c);
  assert.ok(!lobby.has(c));
  assert.deepEqual(host.of('p2pleave').map((m) => m.peer), [b.id, c.id]);
  assert.equal(hr.summary().players, 1);
  // the host turns a joiner away
  const d = mk('Delta');
  hosted.join(d, hr);
  hosted.onMessage(host, { type: 'kickpeer', peer: d.id, message: 'Room is full' });
  assert.equal(d.of('p2pend')[0].message, 'Room is full');
  assert.equal(hr.peers.size, 0);
});

test('Reassembler: a flood of partial messages (empty chunks, every one a new k) is capped', () => {
  const asm = new Reassembler();
  for (let k = 0; k < 5000; k++) asm.push({ k, i: 0, n: 512, d: '' }, 1000);
  assert.ok(asm.parts.size <= 64, `partials held: ${asm.parts.size}`);
  // a real message still gets through
  const parts = chunkMessage('x'.repeat(40000), 99999).map((s) => JSON.parse(s));
  let out = null;
  for (const m of parts) out = asm.push(m, 1000) ?? out;
  assert.equal(out, 'x'.repeat(40000));
});
