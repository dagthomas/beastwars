// A room thread (server/rooms.js starts a few): runs server-hosted Rooms
// (shared/room.js) off the main thread. The main thread keeps the sockets;
// it sends this thread each client's messages as they came in (JSON text,
// or binary frames: v2 state, voice) and gets back what the rooms send, already as the
// strings / bytes the sockets send, tagged with room code and client id.
// Both directions are batched: everything from one turn of the event loop
// (e.g. every room tick that ran) goes in one postMessage.

import { parentPort, workerData } from 'node:worker_threads';
import v8 from 'node:v8';
import { Room, setMapProvider } from '../shared/room.js';
import { getMap as getBuiltinMap, MAP_LIST } from '../shared/maps.js';
import { MapStore } from './mapstore.js';
import { instrumentRoom, takeTickStats, threadCpu } from './roomstats.js';
import { poolOf, poolRefusal } from './pools.js';

const rooms = new Map(); // code -> Room
const store = new MapStore({
  keep: Number(process.env.BEASTWARS_WORKER_MAPS ?? 3),
  inUse: (name) => { for (const r of rooms.values()) if (r.map?.bsp === name) return true; return false; },
});
setMapProvider((id) => store.get(id) || getBuiltinMap(id));
const builtinCount = MAP_LIST.length;

// pool counts / caps from the main thread (for the mode guard)
let pools = { counts: { duel: 0, arena: 0 }, caps: { duel: Infinity, arena: Infinity } };

// ------------------------------------------------------------ output

let out = [];          // code, client id, data (string | Uint8Array), ...
const dirty = new Set(); // rooms whose lobby summary may have changed
const closed = [];
const lastSummary = new Map(); // code -> JSON
let flushQueued = false;
function queueFlush() {
  if (flushQueued) return;
  flushQueued = true;
  setImmediate(flush);
}
function flush() {
  flushQueued = false;
  const summaries = [];
  for (const code of dirty) {
    const r = rooms.get(code);
    if (!r) continue;
    const s = r.summary();
    s.private = !!r.settings.private;
    const j = JSON.stringify(s);
    if (lastSummary.get(code) !== j) { lastSummary.set(code, j); summaries.push(s); }
  }
  dirty.clear();
  if (!out.length && !summaries.length && !closed.length) return;
  parentPort.postMessage({ t: 'out', b: out, s: summaries, closed: closed.splice(0) });
  out = [];
}
// votes and the like change settings from inside a tick: re-check every room now and then
setInterval(() => { for (const code of rooms.keys()) dirty.add(code); queueFlush(); }, 500).unref();

// what a room sees as a client: sends go into the output batch
function makeClient(code, c) {
  const ws = {
    readyState: 1,
    send(data) {
      if (ws.readyState !== 1) return;
      out.push(code, c.id, data);
      queueFlush();
    },
  };
  return { id: c.id, code, name: c.name, appearance: c.appearance, proto: c.proto, watch: !!c.watch, ws, send(obj) { ws.send(JSON.stringify(obj)); } };
}
const clients = new Map(); // client id -> worker-side client

// ------------------------------------------------------------ maps

const mapWaits = new Map(); // map id -> [resolve]
function requestMap(id) {
  return new Promise((resolve) => {
    if (!mapWaits.has(id)) { mapWaits.set(id, []); parentPort.postMessage({ t: 'mapReq', id }); }
    mapWaits.get(id).push(resolve);
  });
}

// ------------------------------------------------------------ rooms

// A room threw (its tick, or while being made): it's gone, its players are
// sent back to the lobby by the main thread, every other room plays on.
function failRoom(code, err) {
  console.error(`room ${code} failed: ${err?.stack || err}`);
  const room = rooms.get(code);
  if (room) { room.closed = true; clearTimeout(room.timer); }
  rooms.delete(code);
  lastSummary.delete(code);
  dirty.delete(code);
  for (const [id, c] of clients) if (c.code === code) { c.ws.readyState = 3; clients.delete(id); }
  parentPort.postMessage({ t: 'roomFailed', code });
  store.trim();
}

function createRoom(code, settings, payload) {
  if (payload) store.add(payload);
  const room = instrumentRoom(new Room(code, settings, () => {
    rooms.delete(code);
    lastSummary.delete(code);
    closed.push(code);
    queueFlush();
    store.trim();
  }));
  room.onCrash = (err) => failRoom(code, err);
  room.modeGuard = (from, to) => {
    const refusal = poolRefusal(pools, from, to);
    if (!refusal) {
      // count the move here at once (the main thread's counts follow)
      const a = poolOf(from), b = poolOf(to);
      if (a !== b) { pools.counts[a]--; pools.counts[b]++; }
    }
    return refusal;
  };
  // a map this thread doesn't have yet: fetch it from the main thread, then switch
  const restart = room.restart;
  room.restart = function (mapId) {
    if (!String(mapId).startsWith('bsp:') || store.has(mapId)) return restart.call(this, mapId);
    requestMap(mapId).then(() => {
      if (rooms.get(code) !== room) return;
      try { restart.call(room, mapId); } catch (e) { failRoom(code, e); return; }
      dirty.add(code); queueFlush();
    });
  };
  rooms.set(code, room);
  dirty.add(code);
}

function handleOp(op) {
  switch (op[0]) {
    case 'm': { // [m, code, client id, data]
      const room = rooms.get(op[1]), c = clients.get(op[2]);
      if (!room || !c) return;
      const data = op[3];
      if (typeof data !== 'string') { room.onBinary(c, data); return; }
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      room.onMessage(c, msg);
      if (msg.type === 'settings' || msg.type === 'callvote' || msg.type === 'vote' || msg.type === 'play') dirty.add(op[1]);
      return;
    }
    case 'c': // [c, code, settings, map payload]
      createRoom(op[1], op[2], op[3]);
      return;
    case 'j': { // [j, code, {id, name, appearance, proto, watch}]
      const room = rooms.get(op[1]);
      if (!room) { parentPort.postMessage({ t: 'joinFailed', code: op[1], id: op[2].id }); return; }
      const c = makeClient(op[1], op[2]);
      clients.set(c.id, c);
      room.addPlayer(c);
      room.syncBots(); // bots make room for humans / fill up to the bot count
      dirty.add(op[1]);
      return;
    }
    case 'l': { // [l, code, client id]
      const c = clients.get(op[2]);
      if (!c) return;
      clients.delete(op[2]);
      c.ws.readyState = 3;
      const room = rooms.get(op[1]);
      if (room) { room.removePlayer(c); dirty.add(op[1]); }
      return;
    }
  }
}

let prevElu = performance.eventLoopUtilization();
parentPort.on('message', (m) => {
  switch (m.t) {
    case 'ops':
      for (const op of m.ops) {
        // (a throw handling one op stays with its room: a room that couldn't
        // be made is gone; a message that threw is dropped)
        try { handleOp(op); } catch (e) {
          if (op[0] === 'c') failRoom(op[1], e);
          else console.error(`room ${op[1]}: '${op[0]}' failed: ${e?.stack || e}`);
        }
      }
      queueFlush();
      break;
    case 'pools':
      pools = { counts: { ...m.counts }, caps: { ...m.caps } };
      break;
    case 'maplist':
      // the Q3 maps (for map votes); built-in ones are already there
      MAP_LIST.length = builtinCount;
      MAP_LIST.push(...m.list.filter((x) => x.bsp));
      break;
    case 'map': {
      if (m.payload) store.add(m.payload);
      const waits = mapWaits.get(m.id) || [];
      mapWaits.delete(m.id);
      for (const w of waits) w();
      break;
    }
    case 'stats': {
      const elu = performance.eventLoopUtilization(prevElu);
      prevElu = performance.eventLoopUtilization();
      parentPort.postMessage({
        t: 'stats', req: m.req,
        rooms: [...rooms.values()].map(takeTickStats),
        elu: elu.utilization, cpuMs: threadCpu(), heapMB: Math.round(v8.getHeapStatistics().used_heap_size / 1e5) / 10,
        packs: [...store.packs.keys()], lastBuildMs: Math.round(store.buildMs),
      });
      break;
    }
  }
});

parentPort.postMessage({ t: 'ready', id: workerData?.id });
