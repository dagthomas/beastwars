// The lobby server against what a client may send: create settings, odd
// messages, a room's thread surviving them.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startServer } from '../server/app.js';
import { BOT_ID_BASE } from '../shared/room.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function boot(threads, extra = {}) {
  const app = startServer({ root: ROOT, port: 0, threads, caps: { duel: 10, arena: 10 }, loadMaps: false, log: () => {}, ...extra });
  const port = await app.ready;
  return { app, port };
}

function connect(port, name = 'Tester') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const c = {
      ws, inbox: [],
      send: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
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
    };
    ws.on('message', (d, isBinary) => { if (!isBinary) c.inbox.push(JSON.parse(d)); });
    ws.once('error', reject);
    ws.once('open', async () => {
      c.send({ type: 'hello', name, appearance: {} });
      c.welcome = await c.wait((m) => m.type === 'welcome');
      resolve(c);
    });
  });
}

for (const threads of [0, 1]) {
  const label = threads ? 'threaded' : 'main thread';

  test(`${label}: a room created with no frag or time limit (0) keeps 0, as the form and player-hosted rooms do`, async () => {
    const { app, port } = await boot(threads);
    try {
      const a = await connect(port);
      a.send({ type: 'create', name: 'x', mode: 'ffa', bots: 0, warmup: false, fraglimit: 0, timelimit: 0 });
      const j = await a.wait((m) => m.type === 'joined');
      assert.equal(j.settings.fraglimit, 0);
      assert.equal(j.settings.timelimit, 0);
      const b = await connect(port);
      b.send({ type: 'create', name: 'y', mode: 'ffa', bots: 0, warmup: false });
      const k = await b.wait((m) => m.type === 'joined');
      assert.equal(k.settings.fraglimit, 20, 'defaults when not given');
      assert.equal(k.settings.timelimit, 10);
    } finally { await app.close(); }
  });
}

// a client's ping comes back from the room itself (s: the room's clock) while it's alive
async function roomAlive(c) {
  c.send({ type: 'ping', c: 7, rtt: 1 });
  const m = await c.wait((x) => x.type === 'pong' && x.c === 7);
  return m.s > 0;
}

test('main thread: a room whose tick throws closes alone: its players go back to the lobby, other rooms and the server play on', async () => {
  const { app, port } = await boot(0);
  const logs = [];
  try {
    const a = await connect(port, 'A'), b = await connect(port, 'B');
    a.send({ type: 'create', name: 'bad', mode: 'ffa', bots: 0, warmup: false });
    const ja = await a.wait((m) => m.type === 'joined');
    b.send({ type: 'create', name: 'good', mode: 'ffa', bots: 0, warmup: false });
    await b.wait((m) => m.type === 'joined');
    const bad = app.host.get(ja.code);
    app.host.log = (s) => logs.push(s);
    bad.room.tickPlay = () => { throw new Error('boom'); };
    const err = await a.wait((m) => m.type === 'error');
    assert.match(err.message, /server error/);
    await a.wait((m) => m.type === 'left');
    assert.equal(app.host.has(ja.code), false, 'gone from the list');
    assert.ok(logs.some((l) => /boom/.test(l)), 'logged');
    assert.ok(await roomAlive(b), 'the other room plays on');
    // a message that throws is dropped, the room stays
    const good = [...app.host.values()][0];
    const orig = good.room.onMessage;
    good.room.onMessage = function (c, m) { if (m.type === 'chat') throw new Error('bad chat'); return orig.call(this, c, m); };
    b.send({ type: 'chat', text: 'hi' });
    assert.ok(await roomAlive(b));
  } finally { await app.close(); }
});

test('threaded: a room that throws on its thread does not take the thread\'s other rooms with it', async () => {
  const { app, port } = await boot(1);
  try {
    const a = await connect(port, 'A');
    a.send({ type: 'create', name: 'good', mode: 'ffa', bots: 0, warmup: false });
    await a.wait((m) => m.type === 'joined');
    // a room the thread can't make (its map is nowhere): it throws there
    const origErr = console.error;
    try {
      console.error = () => {};
      app.host.create('ZZZZ', { name: 'bad', map: 'no-such-map', fraglimit: 0, timelimit: 0, maxPlayers: 8, mode: 'ffa' });
      for (let i = 0; i < 100 && app.host.has('ZZZZ'); i++) await new Promise((r) => setTimeout(r, 10));
    } finally { console.error = origErr; }
    assert.equal(app.host.has('ZZZZ'), false, 'the failed room is gone from the list');
    assert.ok(!a.inbox.some((m) => m.type === 'error'), 'the good room was not closed');
    assert.ok(await roomAlive(a), 'and it still plays');
  } finally { await app.close(); }
});

test('connection ids never reach the bots\' id range:they wrap below it, skipping ids still connected', async () => {
  const { app, port } = await boot(0, { firstClientId: BOT_ID_BASE - 2 });
  try {
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push((await connect(port)).welcome.id);
    for (const id of ids) assert.ok(id >= 1 && id < BOT_ID_BASE, `id ${id}`);
    assert.equal(new Set(ids).size, ids.length, 'all different');
    // a room with bots: no player shares an id with a bot
    const c = await connect(port);
    c.send({ type: 'create', name: 'b', mode: 'ffa', bots: 3, warmup: false });
    const j = await c.wait((m) => m.type === 'joined');
    const room = app.host.get(j.code).room;
    assert.equal(room.players.size, 4, 'the player and three bots, none overwriting another');
  } finally { await app.close(); }
});

test('threaded: a client flooding its room is cut on the main thread, before the copy to the room\'s thread', async () => {
  const { app, port } = await boot(1);
  try {
    const a = await connect(port);
    a.send({ type: 'create', name: 'flood', mode: 'ffa', bots: 0, warmup: false });
    await a.wait((m) => m.type === 'joined');
    for (let i = 0; i < 200; i++) a.send({ type: 'chat', text: 'spam ' + i });
    const chats = [];
    await new Promise((r) => setTimeout(r, 300));
    for (const m of a.inbox) if (m.type === 'chat' && m.from != null) chats.push(m);
    assert.ok(chats.length >= 1 && chats.length <= 12, `${chats.length} chats got through`);
    assert.ok(app.host.relayDropped >= 180, `${app.host.relayDropped} dropped on the main thread`);
  } finally { await app.close(); }
});
