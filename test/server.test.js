// The lobby server end to end over WebSockets: per-pool arena caps (1v1 vs
// FFA / team), the mode guard, and rooms on worker threads (lifecycle,
// message round trips, relayed voice). Built-in test maps only (no Q3
// map library).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startServer } from '../server/app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function boot(threads, caps = { duel: 10, arena: 5 }) {
  const app = startServer({ root: ROOT, port: 0, threads, caps, loadMaps: false, log: () => {} });
  const port = await app.ready;
  return { app, port };
}

function connect(port, name = 'Tester') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const c = {
      ws, inbox: [], bin: [],
      send: (o) => ws.send(JSON.stringify(o)),
      // wait for a message matching pred (from those not yet taken)
      wait(pred, ms = 4000) {
        return new Promise((res, rej) => {
          const t0 = Date.now();
          const check = () => {
            const i = c.inbox.findIndex(pred);
            if (i >= 0) { const m = c.inbox[i]; c.inbox.splice(0, i + 1); res(m); return; }
            if (Date.now() - t0 > ms) { rej(new Error('timed out waiting; last: ' + JSON.stringify(c.inbox.slice(-3).map((m) => m.type)))); return; }
            setTimeout(check, 5);
          };
          check();
        });
      },
      close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
    };
    ws.on('message', (d, isBinary) => { if (isBinary) c.bin.push(new Uint8Array(d)); else c.inbox.push(JSON.parse(d)); });
    ws.once('error', reject);
    ws.once('open', async () => {
      c.send({ type: 'hello', name, appearance: {} });
      c.welcome = await c.wait((m) => m.type === 'welcome');
      resolve(c);
    });
  });
}

const create = (c, mode, extra = {}) => c.send({ type: 'create', name: `${mode} room`, mode, bots: 0, warmup: false, ...extra });

for (const threads of [0, 2]) {
  const label = threads ? `threaded (${threads})` : 'main thread';

  test(`${label}: 1v1 and FFA/team arenas have their own caps`, async () => {
    const { app, port } = await boot(threads, { duel: 1, arena: 1 });
    try {
      const a = await connect(port), b = await connect(port), c = await connect(port);
      assert.deepEqual(a.welcome.serverPools, { duel: { rooms: 0, max: 1 }, arena: { rooms: 0, max: 1 } });
      assert.equal(a.welcome.serverMax, 2);
      create(a, 'tdm');
      await a.wait((m) => m.type === 'joined');
      create(b, 'ffa'); // the FFA / team pool is full
      const err = await b.wait((m) => m.type === 'error');
      assert.equal(err.code, 'servers_full');
      assert.equal(err.pool, 'arena');
      assert.match(err.message, /FFA \/ team/);
      assert.deepEqual(err.serverPools.arena, { rooms: 1, max: 1 });
      create(b, 'tourney'); // but 1v1 has room
      const j = await b.wait((m) => m.type === 'joined');
      assert.equal(j.settings.mode, 'tourney');
      create(c, 'tourney');
      const err2 = await c.wait((m) => m.type === 'error');
      assert.equal(err2.pool, 'duel');
      assert.match(err2.message, /1v1/);
      // private rooms count too: a leaves, c makes a private one, the pool is full again
      a.send({ type: 'leave' });
      // (a room thread closes it a moment later: the lobby hears)
      await a.wait((m) => (m.type === 'left' || m.type === 'rooms') && m.serverPools.arena.rooms === 0);
      create(c, 'ctf', { private: true });
      await c.wait((m) => m.type === 'joined');
      c.inbox.length = 0;
      c.send({ type: 'leave' });
      const left = await c.wait((m) => m.type === 'left');
      assert.equal(left.serverPools.duel.rooms, 1);
      create(a, 'ca', { private: true });
      await a.wait((m) => m.type === 'joined');
      create(c, 'ffa');
      assert.equal((await c.wait((m) => m.type === 'error')).pool, 'arena');
      await Promise.all([a.close(), b.close(), c.close()]);
    } finally { await app.close(); }
  });

  test(`${label}: switching a room's mode respects the target pool's cap`, async () => {
    const { app, port } = await boot(threads, { duel: 1, arena: 2 });
    try {
      const a = await connect(port), b = await connect(port);
      create(a, 'tourney');
      await a.wait((m) => m.type === 'joined');
      create(b, 'ffa');
      await b.wait((m) => m.type === 'joined');
      b.inbox.length = 0;
      b.send({ type: 'settings', mode: 'tourney' }); // 1v1 is full
      const refusal = await b.wait((m) => m.type === 'chat' && /full/.test(m.text));
      assert.match(refusal.text, /1v1/);
      // a vote (the host's own vote passes at once) is refused the same way
      b.send({ type: 'callvote', what: 'mode', value: 'tourney' });
      await b.wait((m) => m.type === 'chat' && /full/.test(m.text));
      // a mode in the same pool is fine
      b.send({ type: 'settings', mode: 'tdm' });
      const r = await b.wait((m) => m.type === 'restart');
      assert.equal(r.settings.mode, 'tdm');
      // the 1v1 room closes: now it may switch
      a.send({ type: 'leave' });
      await a.wait((m) => (m.type === 'left' || m.type === 'rooms') && m.serverPools.duel.rooms === 0);
      await new Promise((res) => setTimeout(res, 50)); // (the threads hear of the new counts)
      b.send({ type: 'settings', mode: 'tourney' });
      const r2 = await b.wait((m) => m.type === 'restart');
      assert.equal(r2.settings.mode, 'tourney');
      // and the room now counts as 1v1: the lobby sees it
      a.send({ type: 'list' });
      const list = await a.wait((m) => m.type === 'rooms' && m.serverPools.duel.rooms === 1);
      assert.equal(list.serverPools.arena.rooms, 0);
      await Promise.all([a.close(), b.close()]);
    } finally { await app.close(); }
  });
}

test('threaded rooms: create, join, messages both ways, snapshots, close updates the lobby', async () => {
  const { app, port } = await boot(2);
  try {
    const a = await connect(port, 'Alpha'), b = await connect(port, 'Bravo'), lobby = await connect(port, 'Watcher');
    create(a, 'ffa', { bots: 2, maxPlayers: 4 });
    const ja = await a.wait((m) => m.type === 'joined');
    assert.equal(ja.code.length, 4);
    // the lobby sees it, with its bots
    const seen = await lobby.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.code === ja.code && r.bots === 2));
    assert.equal(seen.serverPools.arena.rooms, 1);
    assert.equal(app.host.get(ja.code).worker != null, true);
    b.send({ type: 'join', code: ja.code });
    const jb = await b.wait((m) => m.type === 'joined');
    assert.equal(jb.code, ja.code);
    assert.ok(jb.players.some((p) => p.name === 'Alpha'));
    await a.wait((m) => m.type === 'player_join' && m.player.name === 'Bravo');
    await lobby.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.code === ja.code && r.players === 2));
    // a message round trip through the room's thread
    b.send({ type: 'chat', text: 'hello there' });
    const chat = await a.wait((m) => m.type === 'chat' && m.text === 'hello there');
    assert.equal(chat.from, jb.you);
    a.send({ type: 'ping', c: 42, rtt: 5 });
    const pong = await a.wait((m) => m.type === 'pong' && m.c === 42);
    assert.ok(pong.s > 0); // (the room's clock, not the lobby's 0)
    // snapshots flow at ~31 Hz, each with this player's own state
    a.inbox.length = 0;
    await new Promise((r) => setTimeout(r, 500));
    const snaps = a.inbox.filter((m) => m.type === 'snap');
    assert.ok(snaps.length >= 8, `${snaps.length} snaps in 0.5 s`);
    assert.ok(snaps.every((s) => s.me && Array.isArray(s.p) && s.p.length === 4));
    // a leaves: b stays; then b disconnects and the room closes
    a.send({ type: 'leave' });
    await a.wait((m) => m.type === 'left');
    await b.wait((m) => m.type === 'player_leave' && m.id === ja.you);
    await b.close();
    await lobby.wait((m) => m.type === 'rooms' && !m.rooms.some((r) => r.code === ja.code) && m.serverPools.arena.rooms === 0);
    assert.equal(app.host.size, 0);
    // a join to a closed room is turned away
    a.send({ type: 'join', code: ja.code });
    assert.equal((await a.wait((m) => m.type === 'error')).message, 'Room not found');
    await Promise.all([a.close(), lobby.close()]);
  } finally { await app.close(); }
});

test('threaded rooms: relayed voice frames go through the worker', async () => {
  const { app, port } = await boot(2);
  try {
    const a = await connect(port, 'Speaker'), b = await connect(port, 'Listener');
    create(a, 'ffa');
    const ja = await a.wait((m) => m.type === 'joined');
    b.send({ type: 'join', code: ja.code });
    const jb = await b.wait((m) => m.type === 'joined');
    a.send({ type: 'voice', on: true });
    b.send({ type: 'voice', on: true });
    await b.wait((m) => m.type === 'voice' && m.id === ja.you);
    b.send({ type: 'vrq', id: ja.you, on: true }); // b wants a's voice through the server
    await a.wait((m) => m.type === 'vrq' && m.from === jb.you && m.on);
    // [1][codec][seq u16][payload] in, [1][speaker u32][codec][seq][payload] out
    const frame = new Uint8Array([1, 2, 7, 0, 10, 20, 30, 40, 50]);
    a.ws.send(frame);
    const t0 = Date.now();
    while (!b.bin.length && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 5));
    assert.equal(b.bin.length, 1);
    const got = b.bin[0];
    assert.equal(got[0], 1);
    assert.equal(new DataView(got.buffer, got.byteOffset).getUint32(1, true), ja.you);
    assert.deepEqual([...got.subarray(5)], [2, 7, 0, 10, 20, 30, 40, 50]);
    assert.equal(a.bin.length, 0); // (not back to the speaker)
    await Promise.all([a.close(), b.close()]);
  } finally { await app.close(); }
});
