// Server-hosted rooms, as the lobby (server/app.js) sees them: a proxy per
// room with its lobby summary, and where the room actually runs.
//
// threads > 0: a pool of worker threads (server/room-worker.js), each
// running several rooms; a new room goes to the least loaded one. The main
// thread keeps every socket: it relays a client's messages to its room's
// thread and sends what comes back straight out. threads = 0: the rooms run
// here on the main thread, as before (BEASTWARS_ROOM_THREADS=0).

import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { Room } from '../shared/room.js';
import { POOLS, poolOf, poolRefusal } from './pools.js';
import { mapPayload } from './mapstore.js';
import { instrumentRoom, takeTickStats, threadCpu } from './roomstats.js';
import { TAG_SNAP } from '../shared/netcodec.js';
import { RelayLimiter } from './relaylimit.js';

const SNAP_DROP_BUFFERED = 64 * 1024; // socket bytes waiting: skip binary snapshots

export function defaultThreads(env = process.env) {
  if (env.BEASTWARS_ROOM_THREADS != null && env.BEASTWARS_ROOM_THREADS !== '') return Math.max(0, Math.floor(Number(env.BEASTWARS_ROOM_THREADS) || 0));
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(cores - 2, 6));
}

// What a room on this thread sees as the client: its binary frames may go over UDP (server/rtc.js)
function roomFace(client) {
  if (!client.udp) return client;
  const ws = {
    get readyState() { return client.ws.readyState; },
    get bufferedAmount() { return client.ws.bufferedAmount; },
    send(d) { if (typeof d !== 'string' && client.udp(d)) return; if (client.ws.readyState === 1) client.ws.send(d); },
  };
  return { id: client.id, name: client.name, appearance: client.appearance, proto: client.proto, watch: !!client.watch, ws, send(obj) { client.send(obj); } };
}

const summaryOf = (room) => ({ ...room.summary(), private: !!room.settings.private });

export class RoomHost {
  // mapFor(id): the map object the main thread's library has for id
  constructor({ threads = 0, caps, mapFor, onChanged = () => {}, onClosed = () => {}, onJoinFailed = () => {}, log = console.log }) {
    this.threads = threads;
    this.caps = caps;
    this.mapFor = mapFor;
    this.onChanged = onChanged;
    this.onClosed = onClosed;
    this.onJoinFailed = onJoinFailed;
    this.log = log;
    this.proxies = new Map(); // code -> proxy
    this.members = new Map(); // client id -> client, while in a threaded room
    this.workers = [];
    this.mapList = null;
    this.statsReq = 0;
    this.statsWaits = new Map();
    this.closing = false;
    this.droppedSnaps = 0;
    this.relayDropped = 0; // frames from clients past the relay limits (server/relaylimit.js)
    for (let i = 0; i < threads; i++) this.spawn(i);
    if (threads) this.log(`Room threads: ${threads} worker${threads > 1 ? 's' : ''} (caps: ${caps.arena} FFA/team + ${caps.duel} 1v1 arenas)`);
    else this.log(`Room threads: off, rooms run on the main thread (caps: ${caps.arena} FFA/team + ${caps.duel} 1v1 arenas)`);
    // local rooms: votes and the like change settings from inside a tick
    this.poll = threads ? null : setInterval(() => { for (const p of this.proxies.values()) this.refresh(p); }, 500);
    this.poll?.unref();
  }

  get size() { return this.proxies.size; }
  has(code) { return this.proxies.has(code); }
  get(code) { return this.proxies.get(code); }
  values() { return this.proxies.values(); }

  counts() {
    const c = { duel: 0, arena: 0 };
    for (const p of this.proxies.values()) c[poolOf(p.room ? p.room.settings.mode : p.summary.mode)]++;
    return c;
  }
  pools() {
    const counts = this.counts();
    return Object.fromEntries(POOLS.map((k) => [k, { rooms: counts[k], max: this.caps[k] }]));
  }

  // ------------------------------------------------------------ workers

  spawn(i) {
    const w = new Worker(new URL('./room-worker.js', import.meta.url), { workerData: { id: i } });
    const entry = { id: i, w, ops: [], queued: false, codes: new Set() };
    this.workers[i] = entry;
    w.on('message', (m) => this.fromWorker(entry, m));
    w.on('error', (e) => this.log(`room worker ${i} failed: ${e.stack || e.message}`));
    w.on('exit', (code) => {
      if (this.closing) return;
      this.log(`room worker ${i} exited (${code}); its rooms are gone, restarting it`);
      for (const c of [...entry.codes]) {
        const p = this.proxies.get(c);
        if (p) this.dropRoom(p);
      }
      this.spawn(i);
      this.pushPools();
    });
    if (this.mapList) w.postMessage({ t: 'maplist', list: this.mapList });
    w.postMessage({ t: 'pools', counts: this.counts(), caps: this.caps });
    return entry;
  }

  op(entry, op) {
    entry.ops.push(op);
    if (entry.queued) return;
    entry.queued = true;
    setImmediate(() => {
      entry.queued = false;
      const ops = entry.ops;
      entry.ops = [];
      if (ops.length) entry.w.postMessage({ t: 'ops', ops });
    });
  }

  fromWorker(entry, m) {
    switch (m.t) {
      case 'out': {
        const b = m.b;
        for (let i = 0; i < b.length; i += 3) {
          const cl = this.members.get(b[i + 1]);
          // (a client that already left this room gets nothing more from it)
          if (!cl || cl.room?.code !== b[i] || cl.ws.readyState !== 1) continue;
          const d = b[i + 2];
          // (snapshots and relayed voice go over UDP when the client has it: server/rtc.js)
          if (typeof d !== 'string' && cl.udp?.(d)) continue;
          // a binary snapshot to a backed-up socket is dropped: the next one is
          // a delta against what the client acknowledged, so nothing is lost
          if (typeof d !== 'string' && d[0] === TAG_SNAP && cl.ws.bufferedAmount > SNAP_DROP_BUFFERED) { this.droppedSnaps++; continue; }
          cl.ws.send(d);
        }
        let poolsChanged = false;
        for (const s of m.s) {
          const p = this.proxies.get(s.code);
          if (!p) continue;
          if (poolOf(s.mode) !== poolOf(p.summary.mode)) poolsChanged = true;
          p.summary = s;
          this.onChanged(p);
        }
        for (const code of m.closed) {
          const p = this.proxies.get(code);
          if (!p) continue;
          this.proxies.delete(code);
          entry.codes.delete(code);
          poolsChanged = true;
          this.onClosed(p);
        }
        if (poolsChanged) this.pushPools();
        break;
      }
      case 'mapReq': {
        let payload = null;
        try { payload = mapPayload(this.mapFor(m.id)); } catch (e) { this.log(`map ${m.id} for a room thread: ${e.message}`); }
        entry.w.postMessage({ t: 'map', id: m.id, payload });
        break;
      }
      case 'roomFailed': { // a room threw: it's gone, the thread's other rooms play on
        const p = this.proxies.get(m.code);
        if (p) { this.dropRoom(p); this.pushPools(); }
        break;
      }
      case 'joinFailed': {
        const cl = this.members.get(m.id);
        if (cl && cl.room?.code === m.code) { this.members.delete(m.id); this.onJoinFailed(cl, 'Room not found'); }
        break;
      }
      case 'stats': {
        const done = this.statsWaits.get(m.req);
        if (done) done(entry, m);
        break;
      }
      case 'ready':
        this.log(`room worker ${m.id} ready`);
        break;
    }
  }

  // A room that failed (it threw, or its thread died): gone from the list,
  // its players back in the lobby
  dropRoom(p, why = 'The arena closed (server error)') {
    if (this.proxies.get(p.code) !== p) return;
    this.proxies.delete(p.code);
    p.worker?.codes.delete(p.code);
    for (const cl of [...this.members.values()]) if (cl.room === p) { this.members.delete(cl.id); this.onJoinFailed(cl, why); }
    this.onClosed(p);
  }

  // a room on this thread threw out of a message, a join or a leave: the
  // message is dropped (the room plays on), and it's logged
  guard(p, what, fn) {
    try { fn(); } catch (e) { this.log(`room ${p.code}: ${what} failed: ${e?.stack || e}`); }
  }

  pushPools() {
    if (!this.threads) return;
    const msg = { t: 'pools', counts: this.counts(), caps: this.caps };
    for (const e of this.workers) e.w.postMessage(msg);
  }

  // the Q3 maps (for map votes inside rooms)
  setMapList(list) {
    this.mapList = list.filter((m) => m.bsp);
    for (const e of this.workers) e.w.postMessage({ t: 'maplist', list: this.mapList });
  }

  leastLoaded() {
    let best = null, bestLoad = Infinity;
    for (const e of this.workers) {
      let load = 0;
      for (const c of e.codes) { const s = this.proxies.get(c)?.summary; load += 2 + (s ? s.players + s.bots : 0); }
      if (load < bestLoad) { best = e; bestLoad = load; }
    }
    return best;
  }

  // ------------------------------------------------------------ rooms

  // settings are sanitized by the caller, and the pool cap checked
  create(code, settings) {
    if (!this.threads) {
      const room = instrumentRoom(new Room(code, settings, () => {
        this.proxies.delete(code);
        this.onClosed(p);
      }));
      room.modeGuard = (from, to) => poolRefusal({ counts: this.counts(), caps: this.caps }, from, to);
      const p = { code, room, summary: summaryOf(room), last: '' };
      room.onCrash = (err) => { this.log(`room ${code} failed: ${err?.stack || err}`); this.dropRoom(p); };
      p.last = JSON.stringify(p.summary);
      this.proxies.set(code, p);
      return p;
    }
    const entry = this.leastLoaded();
    const payload = mapPayload(this.mapFor(settings.map));
    const p = {
      code, worker: entry,
      // (until the thread reports: players come in with join)
      summary: {
        code, name: settings.name, map: payload?.map.id ?? settings.map, players: 0, bots: settings.bots | 0, maxPlayers: settings.maxPlayers, watchers: 0,
        fraglimit: settings.fraglimit, timelimit: settings.timelimit, mode: settings.mode, private: !!settings.private,
        weapons: settings.weapons, loadout: settings.loadout, powerups: settings.powerups !== false, promode: !!settings.promode,
        hitboxes: settings.hitboxes, headshots: !!settings.headshots,
      },
    };
    entry.codes.add(code);
    this.proxies.set(code, p);
    this.op(entry, ['c', code, settings, payload]);
    this.pushPools();
    return p;
  }

  isPrivate(p) { return p.room ? !!p.room.settings.private : !!p.summary.private; }
  humans(p) { return p.room ? p.room.humans().length : p.summary.players; }
  maxPlayers(p) { return p.room ? p.room.settings.maxPlayers : p.summary.maxPlayers; }
  summary(p) { return p.room ? p.room.summary() : p.summary; }

  refresh(p) {
    if (!p.room || !this.proxies.has(p.code)) return;
    const s = summaryOf(p.room), j = JSON.stringify(s);
    if (j === p.last) return;
    p.last = j;
    p.summary = s;
    this.onChanged(p);
  }

  join(client, p) {
    client.room = p;
    this.members.set(client.id, client);
    if (p.room) {
      this.guard(p, 'join', () => {
        p.room.addPlayer(roomFace(client));
        p.room.syncBots(); // bots make room for humans / fill up to the bot count
      });
      this.refresh(p);
      return;
    }
    // (the thread's count follows)
    if (client.watch) p.summary.watchers = (p.summary.watchers | 0) + 1;
    else p.summary.players++;
    this.op(p.worker, ['j', p.code, { id: client.id, name: client.name, appearance: client.appearance, proto: client.proto, watch: !!client.watch }]);
  }

  // text: the frame as it came in; msg: it parsed
  message(client, p, msg, text) {
    if (p.room) {
      this.guard(p, `'${msg.type}'`, () => p.room.onMessage(client, msg));
      if (msg.type === 'settings' || msg.type === 'callvote' || msg.type === 'vote' || msg.type === 'play') this.refresh(p);
      return;
    }
    // (the room's own limits, and a cap on all frames, before the copy to its thread)
    if (!(client.relay ??= new RelayLimiter()).text(text)) { this.relayDropped++; return; }
    this.op(p.worker, ['m', p.code, client.id, text]);
  }

  // a binary frame (a v2 client's state, or relayed voice)
  binary(client, p, data) {
    if (p.room) { this.guard(p, 'a binary frame', () => p.room.onBinary(client, data)); return; }
    if (!(client.relay ??= new RelayLimiter()).binary(data)) { this.relayDropped++; return; }
    // a copy of just these bytes (ws may hand out a view of a bigger buffer)
    this.op(p.worker, ['m', p.code, client.id, new Uint8Array(data)]);
  }

  leave(client, p) {
    client.room = null;
    this.members.delete(client.id);
    if (p.room) {
      this.guard(p, 'leave', () => p.room.removePlayer(client));
      this.refresh(p);
      return;
    }
    // (a watcher who asked to play is counted as a player by now: the thread's next summary fixes any slip)
    if (client.watch) p.summary.watchers = Math.max(0, (p.summary.watchers | 0) - 1);
    else p.summary.players = Math.max(0, p.summary.players - 1);
    this.op(p.worker, ['l', p.code, client.id]);
  }

  // ------------------------------------------------------------ debug stats

  async stats() {
    const mem = process.memoryUsage();
    const base = { threads: this.threads, pools: this.pools(), rssMB: Math.round(mem.rss / 1e6), heapMB: Math.round(mem.heapUsed / 1e6), mainCpuMs: threadCpu(), droppedSnaps: this.droppedSnaps, relayDropped: this.relayDropped };
    if (!this.threads) return { ...base, workers: [{ id: 'main', rooms: [...this.proxies.values()].map((p) => takeTickStats(p.room)) }] };
    const req = ++this.statsReq;
    const got = [];
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      this.statsWaits.set(req, (entry, m) => {
        got.push({ id: entry.id, ...m, t: undefined, req: undefined });
        if (got.length === this.workers.length) { clearTimeout(timer); resolve(); }
      });
      for (const e of this.workers) e.w.postMessage({ t: 'stats', req });
    });
    this.statsWaits.delete(req);
    return { ...base, workers: got.sort((a, b) => a.id - b.id) };
  }

  async close() {
    this.closing = true;
    if (this.poll) clearInterval(this.poll);
    for (const p of this.proxies.values()) if (p.room) { p.room.closed = true; clearTimeout(p.room.timer); }
    await Promise.all(this.workers.map((e) => e.w.terminate()));
  }
}
