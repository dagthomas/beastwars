// Watchers: clients that join a room spectate-only ("Watch" in the arena
// list, ?room=CODE&watch=1). They take no slot, never join a team or a duel
// queue, never host, and stay spectators until they ask to play.
import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Room } from '../shared/room.js';
import { startServer } from '../server/app.js';
import { HostedRooms, sanitizeHostInfo } from '../server/hosted.js';

function watchRoom(mode, extra = {}) {
  const room = new Room('WTCH', { name: 'w', map: 'savanna', fraglimit: 10, timelimit: 10, maxPlayers: 8, warmup: false, mode, ...extra }, () => {});
  clearInterval(room.timer);
  const add = (id, watch) => {
    const inbox = [];
    const c = { id, name: (watch ? 'w' : 'p') + id, appearance: {}, watch, ws: { readyState: 1, send: (s) => inbox.push(JSON.parse(s)) }, send: (o) => inbox.push(o) };
    room.addPlayer(c);
    return { c, p: room.players.get(id), inbox };
  };
  return { room, mk: (id) => add(id, false), watcher: (id) => add(id, true) };
}

test('watchers: spectate only, no slot, no host, no pickups or damage', () => {
  const { room, mk, watcher } = watchRoom('ffa', { maxPlayers: 2, bots: 1 });
  const w = watcher(9);
  assert.equal(w.p.team, 'spectator');
  assert.ok(w.p.dead, 'never in the arena');
  assert.equal(room.ownerId, null, 'a watcher does not become the host');
  assert.equal(room.humans().length, 0);
  room.syncBots();
  assert.equal(room.bots.size, 1, 'the watcher leaves the bot its slot');
  assert.ok(w.inbox.find((m) => m.type === 'joined').players.find((q) => q.id === 9).wa, 'clients learn who watches');
  const a = mk(1).p;
  assert.equal(room.ownerId, 1, 'the first player hosts');
  mk(2);
  watcher(10);
  assert.equal(room.humans().length, 2, 'watchers do not count toward max players');
  assert.equal(room.summary().players, 2);
  assert.equal(room.summary().watchers, 2);
  // what a player does, a watcher can't
  w.p.weapons.add('rg'); w.p.ammo.rg = 10;
  room.onMessage(w.c, { type: 'respawn' });
  room.onMessage(w.c, { type: 'fire', w: 'rg', a: [0, 0], o: a.o });
  room.onMessage(w.c, { type: 'fall', kind: 'far' });
  room.onMessage(w.c, { type: 'callvote', what: 'restart' });
  room.onMessage(w.c, { type: 'timeout' });
  assert.ok(w.p.dead);
  assert.equal(room.vote, null);
  assert.equal(room.pause, null);
  const hp = w.p.health;
  room.damage(w.p, a, 100, [1, 0, 0], 'rg');
  assert.equal(w.p.health, hp, 'no damage');
  // floating over an item picks nothing up
  for (const q of room.players.values()) if (q !== w.p) q.o = [99999, 99999, 99999];
  const it = room.items.find((i) => i.available);
  w.p.o = [...it.origin];
  room.tick();
  assert.ok(it.available, 'the item stays');
  // the host leaves: the next player hosts, never a watcher
  room.removePlayer(room.players.get(1).client);
  assert.equal(room.ownerId, 2);
  room.removePlayer(room.players.get(2).client);
  assert.equal(room.ownerId, null);
  assert.ok(room.players.has(9), 'watchers keep the room open');
});

test('watchers: not queued for a duel, and stay spectators through match and round restarts', () => {
  const { room, mk, watcher } = watchRoom('tourney', { warmup: true });
  const a = mk(1).p, w = watcher(5).p, b = mk(2).p;
  assert.equal(w.team, 'spectator');
  assert.equal(a.team, 'free'); assert.equal(b.team, 'free');
  room.onMessage(a.client, { type: 'ready' });
  room.onMessage(b.client, { type: 'ready' });
  assert.equal(room.phase, 'countdown', 'watchers are not waited for');
  room.startMatch();
  assert.equal(w.team, 'spectator');
  const c = mk(3).p;
  assert.equal(c.team, 'spectator');
  assert.deepEqual(room.teamsInfo().queue, [3], 'only the challenger is in line');
  assert.deepEqual(room.teamsInfo().watchers, [5]);
  // match over (back to warmup: everyone plays again... except the watcher)
  a.frags = 10; room.checkLimits();
  room.intermissionUntil = 1; room.tick();
  assert.equal(room.phase, 'warmup');
  assert.equal(w.team, 'spectator');
  assert.ok(w.dead);
  // again without warmup: the loser rotates out, the challenger comes in
  room.settings.warmup = false;
  room.startMatch();
  assert.equal(w.team, 'spectator');
  const fighters = [a, b, c].filter((p) => p.team === 'free');
  assert.equal(fighters.length, 2);
  fighters[0].frags = 10; room.checkLimits();
  room.intermissionUntil = 1; room.tick();
  assert.equal(w.team, 'spectator');
  assert.equal([a, b, c].filter((p) => p.team === 'free').length, 2);
  // a fighter leaves mid match (a forfeit): after the intermission the
  // queue's next steps in, not the watcher
  room.removePlayer([a, b, c].find((p) => p.team === 'free').client);
  assert.equal(w.team, 'spectator');
  room.intermissionUntil = 1; room.tick();
  assert.equal(w.team, 'spectator');
  assert.equal([a, b, c].filter((p) => p.team === 'free' && room.players.has(p.id)).length, 2);
  // Rocket Arena rounds: not a fighter
  room.applySettings({ mode: 'ra' });
  assert.equal(w.team, 'spectator');
  room.phase = 'warmup'; room.startMatch();
  assert.ok(room.round.n >= 1);
  assert.equal(w.team, 'spectator');
  assert.ok(w.dead, 'not spawned into the round');
  // team modes: on no team, and can't pick one
  room.applySettings({ mode: 'tdm' });
  assert.equal(w.team, 'spectator', 'not put on a team');
  room.onMessage(w.client, { type: 'team', team: 'red' });
  assert.equal(w.team, 'spectator');
});

test('watchers: "play" joins the game when there is a free slot', () => {
  const { room, mk, watcher } = watchRoom('tdm', { maxPlayers: 2 });
  mk(1); mk(2);
  const w = watcher(7);
  room.onMessage(w.c, { type: 'play' });
  assert.ok(w.p.watch, 'full: still watching');
  room.removePlayer(room.players.get(2).client);
  room.onMessage(w.c, { type: 'play' });
  assert.ok(!w.p.watch);
  assert.ok(['red', 'blue'].includes(w.p.team));
  assert.ok(!w.p.dead, 'spawned');
  assert.equal(room.summary().players, 2);
  assert.equal(room.summary().watchers, 0);
});

test('player-hosted rooms: watchers take no slot in the lobby count', () => {
  const sent = [];
  const mkClient = (id, extra = {}) => ({ id, name: 'c' + id, appearance: {}, ws: { readyState: 1, send: (d) => sent.push([id, d]) }, send: (o) => sent.push([id, o]), ...extra });
  const hosted = new HostedRooms({ makeCode: () => 'PEER', toLobby() {}, changed() {} });
  const host = mkClient(1);
  const hr = hosted.create(host, { name: 'h', maxPlayers: 2 });
  assert.ok(hosted.join(mkClient(2), hr));
  assert.ok(hr.full());
  const w = mkClient(3, { watch: true });
  assert.ok(hosted.join(w, hr), 'a full room can still be watched');
  assert.ok(sent.some(([id, m]) => id === 1 && m.type === 'p2pjoin' && m.peer === 3 && m.watch === 1), 'the host hears it is a watcher');
  assert.equal(hr.summary().players, 2);
  assert.equal(hr.summary().watchers, 1);
  // the host reports the watcher joined the game
  hr.info = sanitizeHostInfo({ watchers: 0 }, hr.info);
  assert.equal(hr.summary().watchers, 0);
  assert.equal(hr.summary().players, 3);
});

// ------------------------------------------------------------ end to end

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function connect(port, name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const c = {
      ws, inbox: [],
      send: (o) => ws.send(JSON.stringify(o)),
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
    ws.on('message', (d, isBinary) => { if (!isBinary) c.inbox.push(JSON.parse(d)); });
    ws.once('error', reject);
    ws.once('open', async () => {
      c.send({ type: 'hello', name, appearance: {} });
      await c.wait((m) => m.type === 'welcome');
      resolve(c);
    });
  });
}

for (const threads of [0, 2]) {
  const label = threads ? `threaded (${threads})` : 'main thread';
  test(`${label}: watching a full room, private rooms by code, lobby counts`, async () => {
    const app = startServer({ root: ROOT, port: 0, threads, caps: { duel: 5, arena: 5 }, loadMaps: false, log: () => {} });
    const port = await app.ready;
    try {
      const a = await connect(port, 'Alpha'), b = await connect(port, 'Bravo'), w = await connect(port, 'Watcher'), lobby = await connect(port, 'Lobby');
      a.send({ type: 'create', name: 'duel', mode: 'tourney', bots: 0, warmup: false, maxPlayers: 2 });
      const ja = await a.wait((m) => m.type === 'joined');
      b.send({ type: 'join', code: ja.code });
      await b.wait((m) => m.type === 'joined');
      // full for players...
      lobby.send({ type: 'join', code: ja.code });
      assert.match((await lobby.wait((m) => m.type === 'error')).message, /full/);
      // ...but not for a watcher
      w.send({ type: 'join', code: ja.code, watch: true });
      const jw = await w.wait((m) => m.type === 'joined');
      assert.equal(jw.players.find((p) => p.id === jw.you).team, 'spectator');
      assert.deepEqual(jw.queue, [], 'not in the duel queue');
      assert.ok(jw.watchers.includes(jw.you));
      assert.notEqual(jw.owner, jw.you);
      // the lobby lists 2/2 players and a watcher
      lobby.send({ type: 'list' });
      const listed = await lobby.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.code === ja.code && r.watchers === 1));
      assert.equal(listed.rooms.find((r) => r.code === ja.code).players, 2);
      // a watcher can't take a fighter's place: 'play' on a full room is refused
      w.send({ type: 'play' });
      await w.wait((m) => m.type === 'chat' && /full/.test(m.text));
      // a fighter leaves: the watcher stays a watcher (not queued in)
      b.send({ type: 'leave' });
      const t = await w.wait((m) => m.type === 'teams' && m.teams.length === 2);
      assert.deepEqual(t.queue, []);
      assert.equal(t.teams.find(([id]) => id === jw.you)[1], 'spectator');
      // now there's a slot: play
      w.send({ type: 'play' });
      const t2 = await w.wait((m) => m.type === 'teams' && !m.watchers.length);
      assert.equal(t2.teams.find(([id]) => id === jw.you)[1], 'free');
      // private rooms: watchable by code only
      b.send({ type: 'create', name: 'secret', mode: 'ffa', bots: 0, warmup: false, private: true });
      const jb = await b.wait((m) => m.type === 'joined');
      lobby.send({ type: 'list' });
      const l2 = await lobby.wait((m) => m.type === 'rooms');
      assert.ok(!l2.rooms.some((r) => r.code === jb.code));
      lobby.send({ type: 'join', code: jb.code, watch: true });
      const jl = await lobby.wait((m) => m.type === 'joined');
      assert.equal(jl.code, jb.code);
      await Promise.all([a.close(), b.close(), w.close(), lobby.close()]);
    } finally { await app.close(); }
  });
}
