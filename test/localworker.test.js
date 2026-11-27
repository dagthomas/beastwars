// The solo / player-hosted room's Web Worker (client/local/worker.js): a
// room that throws stops alone and says so (the page goes back cleanly), a
// message that throws is dropped and the room plays on. The worker runs here
// in the test's own thread: its browser-style imports ('/shared/...', the
// client's map loader) are mapped to the files, postMessage is caught.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { Room } from '../shared/room.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const MAPLOAD = 'data:text/javascript,' + encodeURIComponent(`import { getMap } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'shared/maps.js')).href)}; export async function loadClientMap(id) { return getMap(id); }`);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('/shared/')) return next(pathToFileURL(path.join(ROOT, spec)).href, ctx);
    if (spec === '../mapload.js' && ctx.parentURL?.includes('/client/local/')) return { url: MAPLOAD, shortCircuit: true };
    return next(spec, ctx);
  },
});

const out = [];
globalThis.self = globalThis;
globalThis.postMessage = (m) => out.push(typeof m === 'string' ? JSON.parse(m) : m);
await import('../client/local/worker.js');
const send = (o) => self.onmessage({ data: JSON.stringify(o) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms = 3000, what = 'it') {
  const t0 = Date.now();
  while (!pred()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`); await sleep(5); }
}
const quiet = (fn) => async () => { const e = console.error; const logs = []; console.error = (...a) => logs.push(a.join(' ')); try { await fn(logs); } finally { console.error = e; } };

test('a message that throws is logged and dropped; the room plays on', quiet(async (logs) => {
  out.length = 0;
  send({ type: 'hello', name: 'Solo', appearance: {} });
  await send({ type: 'create', map: 'savanna', bots: 1, warmup: false });
  await until(() => out.some((m) => m.type === 'joined'), 3000, 'the join');
  const onMessage = Room.prototype.onMessage;
  Room.prototype.onMessage = function (c, msg) { if (msg.type === 'boom') throw new Error('kaboom'); return onMessage.call(this, c, msg); };
  try {
    assert.doesNotThrow(() => send({ type: 'boom' }));
  } finally { Room.prototype.onMessage = onMessage; }
  assert.ok(logs.some((l) => /kaboom/.test(l)), 'logged');
  out.length = 0;
  await until(() => out.some((m) => m.type === 'snap' || m.type === 'ev'), 2000, 'snapshots after it');
  assert.ok(!out.some((m) => m.type === 'left'));
  send({ type: 'leave' });
}));

test('a room whose tick throws stops, the page is told (an error, then left), and a new match can start', quiet(async (logs) => {
  out.length = 0;
  await send({ type: 'create', map: 'savanna', bots: 1, warmup: false });
  await until(() => out.some((m) => m.type === 'joined'), 3000, 'the join');
  const tick = Room.prototype.tick;
  Room.prototype.tick = function () { throw new Error('tick bug'); };
  try {
    await until(() => out.some((m) => m.type === 'left'), 2000, "'left'");
  } finally { Room.prototype.tick = tick; }
  const err = out.find((m) => m.type === 'error');
  assert.ok(err && /stopped/i.test(err.message), JSON.stringify(err));
  assert.ok(out.indexOf(err) < out.findIndex((m) => m.type === 'left'), 'the error first');
  assert.ok(logs.some((l) => /tick bug/.test(l)), 'logged with its stack');
  // the worker takes the next match
  out.length = 0;
  await send({ type: 'create', map: 'savanna', bots: 0, warmup: false });
  await until(() => out.some((m) => m.type === 'joined'), 3000, 'a new join');
  send({ type: 'leave' });
}));

test('player-hosted: the remote players are told too when the room stops', quiet(async () => {
  out.length = 0;
  await send({ type: 'create', map: 'savanna', bots: 0, warmup: false, hosted: true, code: 'ABCD' });
  await until(() => out.some((m) => m.type === 'joined'), 3000, 'the join');
  self.onmessage({ data: { k: 'add', id: 7, name: 'Peer', appearance: {}, proto: 1 } });
  const tick = Room.prototype.tick;
  Room.prototype.tick = function () { throw new Error('tick bug'); };
  try {
    await until(() => out.some((m) => m.type === 'left'), 2000, "the host's 'left'");
  } finally { Room.prototype.tick = tick; }
  const toPeer = out.filter((m) => m.k === 'to' && m.id === 7 && m.s).map((m) => JSON.parse(m.s));
  assert.ok(toPeer.some((m) => m.type === 'error'), 'the peer got the error');
  assert.ok(toPeer.some((m) => m.type === 'left'), "and 'left'");
}));

test.after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 100));
