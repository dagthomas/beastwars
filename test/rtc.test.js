// UDP for server rooms (server/rtc.js + client/rtc.js ServerUdp), end to end:
// a real server with UDP on loopback, and the browser client's ServerUdp
// driven by node-datachannel's RTCPeerConnection polyfill.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { RTCPeerConnection } from 'node-datachannel/polyfill';
import { startServer, clientIp } from '../server/app.js';
import { rewriteCandidate } from '../server/rtc.js';
import { ServerUdp } from '../client/rtc.js';
import { PROTO, TAG_SNAP, encodeState } from '../shared/netcodec.js';

globalThis.RTCPeerConnection = RTCPeerConnection;
// (node-datachannel's native threads keep the process alive, and its
// cleanup() can crash on Windows: once every test has reported, exit)
test.after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 1000); });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let nextPort = 47100 + Math.floor(Math.random() * 200) * 4;

async function boot({ threads = 0, publicIp = '127.0.0.1', max = 64, perIp } = {}) {
  const logs = [];
  const app = startServer({
    root: ROOT, port: 0, threads, caps: { duel: 4, arena: 4 }, loadMaps: false, log: (m) => logs.push(m),
    udp: { enabled: true, port: nextPort++, publicIp, max, perIp },
  });
  const port = await app.ready;
  return { app, port, logs };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

// a lobby client: the WebSocket, and (like client/net.js) a ServerUdp on it
function connect(port, { dropIce = false } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const c = {
      ws, inbox: [], sig: [], wsSnaps: 0, udpSnaps: 0, udpFrames: [], changes: [],
      connected: true,
      send: (o) => ws.send(JSON.stringify(o)),
      onUdpFrame(buf) { const u8 = new Uint8Array(buf); if (u8[0] === TAG_SNAP) c.udpSnaps++; c.udpFrames.push(u8); },
      onUdpChange(open) { c.changes.push(open); },
      startUdp() {
        c.udp = new ServerUdp(c);
        // (no way for the server to reach us: no candidates, trickled or in the offer)
        if (dropIce) {
          const sig = c.udp.sig.bind(c.udp);
          c.udp.sig = (d) => {
            if (d.t === 'offer') d = { ...d, sdp: d.sdp.split(/\r?\n/).filter((l) => !l.startsWith('a=candidate')).join('\r\n') };
            if (d.t !== 'ice') sig(d);
          };
        }
        c.udp.start();
        return c.udp;
      },
      wait(pred, ms = 5000) {
        return new Promise((res, rej) => {
          const t0 = Date.now();
          const check = () => {
            const i = c.inbox.findIndex(pred);
            if (i >= 0) { const m = c.inbox[i]; c.inbox.splice(0, i + 1); res(m); return; }
            if (Date.now() - t0 > ms) { rej(new Error('timed out; last: ' + JSON.stringify(c.inbox.slice(-3).map((m) => m.type)))); return; }
            setTimeout(check, 5);
          };
          check();
        });
      },
      close: () => new Promise((r) => { c.udp?.close(false); c.connected = false; ws.once('close', r); ws.close(); }),
    };
    ws.on('message', (d, isBinary) => {
      if (isBinary) { if (d[0] === TAG_SNAP) c.wsSnaps++; return; }
      const m = JSON.parse(d);
      if (m.type === 'srtc') { c.sig.push(m.d); c.udp?.onSig(m.d); return; }
      c.inbox.push(m);
    });
    ws.on('close', () => { c.connected = false; });
    ws.once('error', reject);
    ws.once('open', async () => {
      c.send({ type: 'hello', name: 'Udp', appearance: {}, proto: PROTO });
      c.welcome = await c.wait((m) => m.type === 'welcome');
      resolve(c);
    });
  });
}

const createRoom = (c, extra = {}) => c.send({ type: 'create', name: 'udp room', mode: 'ffa', bots: 2, warmup: false, private: true, ...extra });
const state = (q, o = [0, 0, 40], n = 1) => encodeState({ n, o, v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, lg: 0, w: 'mg', tp: 0, ct: 0, ack: 0, q });
const onlyRoom = (app) => [...app.host.values()][0];

test('a candidate is rewritten to the public address; non-host and TCP ones are dropped', () => {
  assert.equal(rewriteCandidate('a=candidate:3 1 UDP 2114977279 10.0.0.4 40123 typ host', '203.0.113.7', 40000), 'candidate:3 1 UDP 2114977279 203.0.113.7 40000 typ host');
  assert.equal(rewriteCandidate('candidate:1 1 TCP 2114977279 10.0.0.4 40123 typ host tcptype passive', '1.2.3.4', 40000), null);
  assert.equal(rewriteCandidate('candidate:1 1 UDP 1 5.6.7.8 40123 typ srflx raddr 0.0.0.0 rport 0', '1.2.3.4', 40000), null);
});

test('without a public IP the server offers no UDP', async () => {
  const { app, port, logs } = await boot({ publicIp: '' });
  try {
    const c = await connect(port);
    assert.equal(c.welcome.udp, false);
    assert.ok(logs.some((l) => /UDP: off/.test(l)));
    c.send({ type: 'srtc', d: { t: 'offer', sdp: 'v=0' } }); // (ignored)
    await sleep(100);
    assert.equal(c.sig.length, 0);
    await c.close();
  } finally { await app.close(); }
});

for (const threads of [0, 2]) {
  test(`${threads ? 'threaded' : 'main thread'}: the channel opens and snapshots come over it, not the WebSocket`, async () => {
    const { app, port, logs } = await boot({ threads });
    try {
      assert.ok(logs.some((l) => /UDP: listening on \d+\/udp/.test(l)));
      const c = await connect(port);
      assert.equal(c.welcome.udp, true);
      createRoom(c);
      await c.wait((m) => m.type === 'joined');
      const udp = c.startUdp();
      await until(() => udp.open, 5000, 'the data channel');
      assert.deepEqual(c.changes, [true]);
      assert.equal(app.rtc.size, 1);
      // the answer's candidate is the public address and the UDP port
      const ice = c.sig.find((d) => d.t === 'ice');
      assert.match(ice.c[0].candidate, new RegExp(`127\\.0\\.0\\.1 ${app.rtc.port} typ host`));
      const ws0 = c.wsSnaps; // (the room's first snapshots, before the channel opened)
      await until(() => c.udpSnaps >= 20, 5000, 'snapshots over UDP');
      assert.ok(c.wsSnaps - ws0 <= 1, 'no snapshot on the WebSocket once UDP is open');
      assert.ok(app.rtc.stats.sent >= 20);
      await c.close();
    } finally { await app.close(); }
  });
}

test('client state over the channel is applied; reordered and stale state is dropped', async () => {
  const { app, port } = await boot();
  try {
    const c = await connect(port);
    createRoom(c, { bots: 0 });
    const j = await c.wait((m) => m.type === 'joined');
    const udp = c.startUdp();
    await until(() => udp.open, 5000, 'the data channel');
    const p = onlyRoom(app).room.players.get(j.you);
    assert.ok(p, 'the player is in the room');
    // (the room ignores movement from the dead: wait for the spawn)
    await until(() => !p.dead, 5000, 'the spawn');
    udp.sendBinary(state(5, [100, 200, 40], p.spawnCount));
    await until(() => p.stQ === 5, 3000, 'state 5');
    const at = p.o.slice();
    // older than one already applied: dropped (as it would arrive out of order)
    udp.sendBinary(state(3, [900, 900, 40], p.spawnCount));
    udp.sendBinary(state(5, [700, 700, 40], p.spawnCount));
    await sleep(200);
    assert.equal(p.stQ, 5);
    assert.deepEqual(p.o, at);
    // a newer one goes through; the WebSocket and UDP share the sequence
    c.ws.send(state(7, [120, 200, 40], p.spawnCount));
    await until(() => p.stQ === 7, 3000, 'state 7 over the WebSocket');
    udp.sendBinary(state(6, [950, 950, 40], p.spawnCount));
    await sleep(150);
    assert.equal(p.stQ, 7);
    assert.ok(app.rtc.stats.got >= 3);
    await c.close();
  } finally { await app.close(); }
});

test('no offer: everything stays on the WebSocket', async () => {
  const { app, port } = await boot();
  try {
    const c = await connect(port);
    assert.equal(c.welcome.udp, true);
    createRoom(c);
    await c.wait((m) => m.type === 'joined');
    await until(() => c.wsSnaps >= 10, 5000, 'snapshots over the WebSocket');
    assert.equal(app.rtc.size, 0);
    await c.close();
  } finally { await app.close(); }
});

test('a channel that never opens times out on both sides; the WebSocket carries on', async () => {
  // an address nobody answers on, and no client candidates: ICE can't connect
  const { app, port } = await boot({ publicIp: '192.0.2.1' });
  try {
    const c = await connect(port, { dropIce: true });
    createRoom(c);
    await c.wait((m) => m.type === 'joined');
    const udp = c.startUdp();
    await until(() => udp.state === 'off', 8000, 'the client to give up');
    assert.equal(udp.stats.lastFail, 'timeout');
    assert.ok(udp.retryTimer, 'another try is scheduled');
    await until(() => app.rtc.size === 0, 3000, 'the server to drop it');
    const before = c.wsSnaps;
    await until(() => c.wsSnaps >= before + 10, 3000, 'snapshots over the WebSocket');
    assert.equal(c.udpSnaps, 0);
    await c.close();
  } finally { await app.close(); }
});

test('a channel lost mid-game: the snapshots go back to the WebSocket', async () => {
  const { app, port } = await boot();
  try {
    const c = await connect(port);
    createRoom(c);
    await c.wait((m) => m.type === 'joined');
    const udp = c.startUdp();
    await until(() => udp.open, 5000, 'the data channel');
    await until(() => c.udpSnaps >= 5, 5000, 'snapshots over UDP');
    const clientId = [...app.rtc.conns.keys()][0];
    app.rtc.drop({ id: clientId, send: (o) => app.wss.clients.forEach((w) => w.send(JSON.stringify(o))) }, 'closed');
    await until(() => !udp.open, 3000, 'the client to hear');
    assert.deepEqual(c.changes, [true, false]);
    const before = c.wsSnaps;
    await until(() => c.wsSnaps >= before + 10, 3000, 'snapshots over the WebSocket');
    await c.close();
  } finally { await app.close(); }
});

test('closing the WebSocket closes the peer connection', async () => {
  const { app, port } = await boot();
  try {
    const a = await connect(port), b = await connect(port);
    createRoom(a); createRoom(b);
    await a.wait((m) => m.type === 'joined'); await b.wait((m) => m.type === 'joined');
    const ua = a.startUdp(), ub = b.startUdp();
    await until(() => ua.open && ub.open, 5000, 'both channels');
    assert.equal(app.rtc.size, 2);
    a.connected = false;
    a.ws.close();
    ua.close(false);
    await until(() => app.rtc.size === 1, 3000, 'the server to drop it');
    await b.close();
    await until(() => app.rtc.size === 0, 3000, 'the server to drop the other');
  } finally { await app.close(); }
});

test('signalling is rate limited, and the connection cap holds', async () => {
  const { app, port } = await boot({ max: 1 });
  try {
    const c = await connect(port);
    createRoom(c);
    await c.wait((m) => m.type === 'joined');
    // a flood of offers: a few get answers, the rest 'rate'
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.createDataChannel('u', { negotiated: true, id: 1 });
    await pc.setLocalDescription(await pc.createOffer());
    for (let i = 1; i <= 10; i++) c.send({ type: 'srtc', d: { t: 'offer', n: i, sdp: pc.localDescription.sdp } });
    await sleep(500);
    const answers = c.sig.filter((d) => d.t === 'answer').length;
    const rated = c.sig.filter((d) => d.t === 'fail' && d.why === 'rate').length;
    // (3 offers get through, each replacing the one before: the replaced ones may not get to answer)
    assert.equal(rated, 7);
    assert.ok(answers >= 1 && answers <= 3, `answers: ${answers}`);
    assert.equal(app.rtc.size, 1, 'one connection per client');
    // a flood of candidates: cut off past the burst
    for (let i = 0; i < 100; i++) c.send({ type: 'srtc', d: { t: 'ice', c: [] } });
    await sleep(200);
    assert.ok(app.rtc.stats.rateLimited >= 7 + 50, `rate limited: ${app.rtc.stats.rateLimited}`);
    // the global cap: a second client is refused
    const d = await connect(port);
    createRoom(d);
    await d.wait((m) => m.type === 'joined');
    d.send({ type: 'srtc', d: { t: 'offer', n: 1, sdp: pc.localDescription.sdp } });
    await until(() => d.sig.some((s) => s.t === 'fail'), 2000, 'the refusal');
    assert.equal(d.sig.find((s) => s.t === 'fail').why, 'busy');
    pc.close();
    await c.close(); await d.close();
  } finally { await app.close(); }
});

test('no peer connection for a client in the lobby: refused until it is in a server room, and closed when it leaves', async () => {
  const { app, port } = await boot();
  try {
    const c = await connect(port);
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.createDataChannel('u', { negotiated: true, id: 1 });
    await pc.setLocalDescription(await pc.createOffer());
    c.send({ type: 'srtc', d: { t: 'offer', n: 1, sdp: pc.localDescription.sdp } });
    await until(() => c.sig.some((s) => s.t === 'fail'), 2000, 'the refusal');
    assert.equal(c.sig.find((s) => s.t === 'fail').why, 'lobby');
    assert.equal(app.rtc.size, 0);
    pc.close();
    createRoom(c);
    await c.wait((m) => m.type === 'joined');
    const udp = c.startUdp();
    await until(() => udp.open, 5000, 'the data channel');
    assert.equal(app.rtc.size, 1);
    c.send({ type: 'leave' });
    await c.wait((m) => m.type === 'left');
    await until(() => app.rtc.size === 0, 3000, 'the server to drop it on leave');
    await until(() => !udp.open, 3000, 'the client to hear');
    await c.close();
  } finally { await app.close(); }
});

test('peer connections per address are capped', async () => {
  const { app, port } = await boot({ perIp: 2 });
  try {
    const cs = [];
    for (let i = 0; i < 3; i++) {
      const c = await connect(port);
      createRoom(c);
      await c.wait((m) => m.type === 'joined');
      cs.push(c);
    }
    const [ua, ub] = [cs[0].startUdp(), cs[1].startUdp()];
    await until(() => ua.open && ub.open, 5000, 'two channels');
    cs[2].startUdp();
    await until(() => cs[2].sig.some((s) => s.t === 'fail'), 2000, 'the refusal');
    assert.equal(cs[2].sig.find((s) => s.t === 'fail').why, 'busy');
    assert.equal(app.rtc.size, 2);
    assert.ok(app.rtc.stats.refusedIp >= 1);
    for (const c of cs) await c.close();
  } finally { await app.close(); }
});

test('the per-address cap counts the client behind the proxy, not the proxy', () => {
  const req = (remoteAddress, xff) => ({ socket: { remoteAddress }, headers: xff ? { 'x-forwarded-for': xff } : {} });
  assert.equal(clientIp(req('203.0.113.9')), '203.0.113.9');
  assert.equal(clientIp(req('172.18.0.3', '198.51.100.7')), '198.51.100.7'); // (Caddy on the docker network)
  assert.equal(clientIp(req('::ffff:127.0.0.1', '6.6.6.6, 198.51.100.7')), '198.51.100.7'); // (what the client sent comes first)
  assert.equal(clientIp(req('203.0.113.9', '1.2.3.4')), '203.0.113.9'); // (no proxy: a header the client wrote counts for nothing)
});
