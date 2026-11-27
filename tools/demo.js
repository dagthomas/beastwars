// Demos and timedemos, the Quake 3 way (code/client/cl_main.c, cl_cgame.c).
//
//   node tools/demo.js record out.json [--seconds 60] [--bots 7] [--map id]
//   (tools/demos: 60 s of 7 bots on Aerowalk, cpm22)
//   node tools/demo.js timedemo demo.json [--step 16.667] [--size 1920x1080]
//                     [--throttle 4] [--shot out.png] [--follow 0] [--profile out.cpuprofile]
//                     [--settings '{"lights":"low"}'] (game settings for the run)
//
// record: Q3's CL_WriteDemoMessage. A scripted client creates a bot match
// and a second one joins it to watch; everything the server sends the
// watcher (text and binary snapshots) is written down with the time it
// arrived. (The first client just stands there: a room needs a human.)
//
// timedemo: Q3's timedemo 1 (CL_SetCGameTime). The real client plays the
// demo back through a stand-in WebSocket, but its clock no longer follows
// the wall: every frame advances it by exactly --step ms (Q3: 50), delivers
// the messages that were due by then and runs the page's frame callbacks,
// as fast as the machine can. Math.random is seeded, so every run draws the
// same frames on any machine; only how long they take differs. The client
// follows player --follow (by id order) and the stats cover the frames
// after it starts: frames, seconds, fps (CL_DemoCompleted) and per-frame
// percentiles. Needs the full Chromium build (hardware GPU), as perf.js.
import fs from 'node:fs';
import { assertGpu, gotoRetry, launchGpu, options, startProfiler, startServer, throttleCpu } from './gpubrowser.js';

const [cmd, file, ...rest] = process.argv.slice(2);
const opt = options({ settings: '', seconds: 60, bots: 7, map: '', step: 1000 / 60, size: '1920x1080', throttle: 1, shot: '', follow: 0, profile: '' }, rest);
const PORT = Number(process.env.PORT) || 3127;
if (!['record', 'timedemo'].includes(cmd) || !file) {
  console.log('usage: node tools/demo.js record out.json | timedemo demo.json (see the top of tools/demo.js)');
  process.exit(1);
}

const server = startServer(PORT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  if (cmd === 'record') await record();
  else await timedemo();
} finally {
  server.kill();
}

// ------------------------------------------------------------ record
async function record() {
  const { default: WebSocket } = await import('ws');
  const { PROTO } = await import('../shared/netcodec.js');
  const open = async () => {
    for (let i = 0; ; i++) {
      try {
        const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
        await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
        return ws;
      } catch (e) {
        if (i > 80) throw e;
        await sleep(250);
      }
    }
  };
  // the host: creates the room, then stands there. (A Quake 3 map is only
  // accepted once the server's map library is loaded: until then the room
  // comes up on the fallback arena, so try again.)
  let host, code;
  for (let tries = 0; ; tries++) {
    host = await open();
    host.send(JSON.stringify({ type: 'hello', name: 'DemoHost' }));
    const joined = await new Promise((res) => {
      host.on('message', (d, bin) => { if (!bin) { const m = JSON.parse(String(d)); if (m.type === 'joined') res(m); } });
      host.send(JSON.stringify({ type: 'create', name: 'demo', bots: Number(opt.bots), warmup: false, ...(opt.map ? { map: opt.map } : {}) }));
    });
    code = joined.code;
    if (!opt.map || joined.settings?.map === opt.map) break;
    host.close();
    if (tries > 60) throw new Error(`map ${opt.map} not accepted (got ${joined.settings?.map})`);
    await sleep(2000);
  }
  // the recorder: watches, and writes down everything that arrives
  const t0 = performance.now();
  const now = () => performance.now() - t0;
  const msgs = [];
  let best = null; // the server clock: offset from the lowest-rtt pong
  const ws = await open();
  ws.on('message', (d, bin) => {
    const t = +now().toFixed(2);
    if (bin) { msgs.push([t, 1, Buffer.from(d).toString('base64')]); return; }
    const s = String(d);
    msgs.push([t, 0, s]);
    const m = JSON.parse(s);
    if (m.type === 'pong' && m.s) {
      const rtt = t - m.c;
      if (!best || rtt < best.rtt) best = { rtt, offset: m.s + rtt / 2 - t };
    }
  });
  ws.send(JSON.stringify({ type: 'hello', name: 'DemoCam', proto: PROTO }));
  ws.send(JSON.stringify({ type: 'join', code, watch: true }));
  const ping = setInterval(() => ws.send(JSON.stringify({ type: 'ping', c: now() })), 500);
  await sleep(Number(opt.seconds) * 1000);
  clearInterval(ping);
  ws.close();
  host.close();
  fs.writeFileSync(file, JSON.stringify({ version: 1, recorded: new Date().toISOString(), seconds: Number(opt.seconds), bots: Number(opt.bots), offset: best?.offset ?? null, msgs }));
  console.log(`recorded ${msgs.length} messages, ${opt.seconds} s, room ${code} -> ${file}`);
}

// ------------------------------------------------------------ timedemo
async function timedemo() {
  const demo = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [W, H] = String(opt.size).split('x').map(Number);
  const browser = await launchGpu(['--disable-gpu-vsync', '--disable-frame-rate-limit']);
  try {
    const context = await browser.newContext({ viewport: { width: W, height: H } });
    await context.addInitScript(pageSide, { msgs: demo.msgs, settings: opt.settings ? JSON.parse(opt.settings) : {} });
    const page = await context.newPage();
    const errors = [];
    if (process.env.DEMO_VERBOSE) { page.on('console', (m) => console.error('[page]', m.type(), m.text().slice(0, 400))); page.on('pageerror', (e) => console.error('[pageerror]', String(e), e.stack?.slice(0, 800))); }
    if (process.env.DEMO_LOG) page.on('console', (m) => { if (m.text().startsWith(process.env.DEMO_LOG)) errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push((e.stack || e.message).split('\n').slice(0, 3).join(' | ')));
    await gotoRetry(page, `http://127.0.0.1:${PORT}/?udp=0`, { waitUntil: 'load', tries: 80 });
    const gpu = await assertGpu(page);
    // the demo's 'joined' starts the match like a watch link would; then
    // the match loads (map, warm-up) with the demo clock held at 'joined'
    // (a page that failed to load never starts: give up on its first error)
    await Promise.race([
      page.waitForFunction(() => window.__game?.running, null, { timeout: 300000 }),
      new Promise((_, rej) => page.once('pageerror', (e) => rej(new Error('page error before the match: ' + (e.stack || e))))),
    ]);
    await page.waitForTimeout(500);
    const cdp = await context.newCDPSession(page);
    await throttleCpu(cdp, opt.throttle);
    if (opt.profile) await startProfiler(cdp, 100);
    const { shot, ...stats } = await page.evaluate(([step, follow, split]) => window.__demo.run(step, follow, split), [Number(opt.step), Number(opt.follow), !!process.env.DEMO_SPLIT]);
    // DEMO_EVAL=file.js: an expression run in the page after the demo (the
    // game is window.__game, demo time stands still); its result printed
    // (inside --profile's recording)
    if (process.env.DEMO_EVAL) console.log('eval:', JSON.stringify(await page.evaluate(fs.readFileSync(process.env.DEMO_EVAL, 'utf8')), null, 1));
    if (opt.profile) fs.writeFileSync(opt.profile, JSON.stringify((await cdp.send('Profiler.stop')).profile));
    if (opt.shot) fs.writeFileSync(opt.shot, Buffer.from(shot.split(',')[1], 'base64'));
    console.log(`${stats.frames} frames, ${stats.seconds} seconds: ${stats.fps} fps`);
    console.log(JSON.stringify({ gpu, throttle: Number(opt.throttle), step: Number(opt.step), ...stats, errors }, null, 1));
  } finally {
    await browser.close();
  }
}

// Runs in the page before anything else: the stand-in WebSocket, the demo
// clock and the frame driver.
function pageSide({ msgs, settings }) {
  Element.prototype.requestPointerLock = function () { return Promise.resolve(); };
  Document.prototype.exitPointerLock = function () {};
  // straight to the menu
  try {
    const s = JSON.parse(localStorage.getItem('beastwars.settings.v1') || '{}');
    Object.assign(s, { skipIntro: true, seenIntro: true, gfxOffered: true, renderCap: 0, bgFps: 0 }, settings);
    localStorage.setItem('beastwars.settings.v1', JSON.stringify(s));
  } catch { /* storage off */ }

  // the same random numbers every run (mulberry32; reseeded as the run starts)
  const SEED = 0x9e3779b9;
  let seed = SEED;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // The clock: real time until the run; demo time during it, which only
  // moves when a frame is stepped; after it, demo time running on in real
  // time (never backwards)
  const realNow = performance.now.bind(performance);
  const D = { stepping: false, demoMs: 0, base: 0, endReal: 0, joinedT: 0, joinedReal: 0, sockets: [], cursor: 0, rafs: [], rafId: 0, ran: 0 };
  performance.now = () => (D.stepping ? D.base + D.demoMs : D.endReal ? D.base + D.demoMs + realNow() - D.endReal : realNow());
  const joinedAt = msgs.findIndex(([, bin, s]) => !bin && s.includes('"type":"joined"'));
  D.joinedT = joinedAt >= 0 ? msgs[joinedAt][0] : 0;

  // The page's frames: requestAnimationFrame is ours from the start (the
  // browser's own frame clock can't be stepped). Outside the run a timer
  // fires them about 60 times a second; the run steps them.
  window.requestAnimationFrame = (cb) => { D.rafs.push({ id: ++D.rafId, cb }); return D.rafId; };
  window.cancelAnimationFrame = (id) => { D.rafs = D.rafs.filter((r) => r.id !== id); };
  const runFrame = () => {
    const due = D.rafs;
    D.rafs = [];
    const t = performance.now();
    for (const r of due) {
      try { r.cb(t); } catch (e) { setTimeout(() => { throw e; }); }
    }
    return due.length;
  };
  const idle = () => { if (!D.stepping) runFrame(); setTimeout(idle, 16); };
  setTimeout(idle, 16);

  // deliver everything due by demo time t (pongs dropped: the clock is the demo's)
  const bytes = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; };
  const deliver = (t) => {
    const ws = D.sockets[0]; // (the lobby connection: the client's first socket)
    if (!ws) return;
    while (D.cursor < msgs.length && msgs[D.cursor][0] <= t) {
      const [, bin, data] = msgs[D.cursor++];
      if (!bin && data.startsWith('{"type":"pong"')) continue;
      ws.onmessage?.({ data: bin ? bytes(data) : data });
    }
  };

  // The stand-in socket: opens at once, takes whatever is sent, and plays
  // back the demo up to 'joined' (the rest waits for the run)
  class DemoSocket {
    constructor() {
      this.readyState = 0;
      this.binaryType = 'arraybuffer';
      this.bufferedAmount = 0;
      D.sockets.push(this);
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.({});
        // (everything before 'joined' at once; 'joined' once the boot is
        // done and the warm-up running, as a watch link waits for it)
        setTimeout(() => deliver(D.joinedT - 1e-3), 50);
        const join = () => {
          if (document.getElementById('boot')) { setTimeout(join, 100); return; }
          deliver(D.joinedT);
          D.joinedReal = realNow();
        };
        setTimeout(join, 100);
      }, 0);
    }
    send() {}
    close() { this.readyState = 3; }
  }
  DemoSocket.OPEN = 1;
  window.WebSocket = DemoSocket;

  const chan = new MessageChannel();
  const breathe = () => new Promise((r) => { chan.port1.onmessage = () => r(); chan.port2.postMessage(0); });

  // timedemo: step the clock, deliver, run the frame; repeat to the end
  window.__demo = {
    async run(step, follow, split) {
      const g = window.__game;
      // DEMO_SPLIT: where the slowest frames' time went (inclusive ms per
      // method of the game and its main parts, and the JS heap's change: a
      // drop is a GC)
      const spent = new Map();
      if (split) {
        const wrap = (obj, label) => {
          if (!obj) return;
          const proto = Object.getPrototypeOf(obj);
          for (const k of Object.getOwnPropertyNames(proto)) {
            const d = Object.getOwnPropertyDescriptor(proto, k);
            if (k === 'constructor' || typeof d.value !== 'function') continue;
            const f = d.value, name = label + '.' + k;
            obj[k] = function () {
              const a = realNow();
              try { return f.apply(this, arguments); } finally { spent.set(name, (spent.get(name) || 0) + realNow() - a); }
            };
          }
        };
        wrap(g, 'game'); wrap(g.effects, 'fx'); wrap(g.worldView, 'world'); wrap(g.audio, 'audio'); wrap(g.hud, 'hud');
        wrap(g.blobs, 'blobs'); wrap(g.teamFx, 'team'); wrap(g.renderer, 'gl');
        const m = [...g.players.values()].find((p) => p.model)?.model;
        if (m) { const proto = Object.getPrototypeOf(m), seen = new Set(); for (const p of g.players.values()) if (p.model && !seen.has(p.model)) { seen.add(p.model); wrap(p.model, 'model'); } void proto; }
      }
      const splits = [];
      const perfJs = '/perf.js'; // (the client's module: a string, so tools don't resolve it here)
      (await import(perfJs)).FOCUS.bgFps = 0; // (no background-window frame cap)
      seed = SEED;
      // the game's clock was set from 'joined' while the match loaded: carry
      // it over to demo time (Q3: timeDemoBaseTime)
      const switchReal = realNow();
      g.net.offset -= switchReal - D.joinedReal;
      g.net.synced = true;
      D.base = switchReal;
      D.demoMs = 0;
      D.stepping = true;
      const end = msgs[msgs.length - 1][0];
      const times = [], compiles = [], draws = [];
      const info = g.renderer.info;
      info.autoReset = false;
      let followed = false, measuredFrom = 0;
      while (D.joinedT + D.demoMs < end) {
        D.demoMs += step;
        deliver(D.joinedT + D.demoMs);
        // ride a player's view once there are players to follow (timed from then)
        if (!followed && g.followable?.().length > follow) {
          g.followId = g.followable()[follow].id;
          followed = true;
          measuredFrom = realNow();
        }
        const progs = g.renderer.info.programs;
        const known = progs.length;
        const a = realNow();
        info.reset();
        D.ran += runFrame();
        if (followed) { times.push(realNow() - a); draws.push(info.render.calls); }
        if (split && followed) {
          splits.push([performance.memory?.usedJSHeapSize || 0, [...spent].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([k, v]) => k + ' ' + v.toFixed(2)).join(', ')]);
        }
        spent.clear();
        // a shader compiled on first use, mid-demo: a hitch the warm-up missed
        if (progs.length > known) compiles.push([times.length - 1, progs.slice(known).map((p) => p.name || p.cacheKey.slice(0, 60))]);
        // (let the browser breathe: workers, messages, GC; a message, not a
        // timer, which the browser would clamp to 4 ms)
        if (times.length % 8 === 0) await breathe();
      }
      g.renderer.getContext().finish();
      info.autoReset = true;
      // one frame's draw calls, grouped by what they draw: the top-level
      // node under the scene (its name or type) and the material type
      const drawlog = {};
      const owner = new Map();
      for (const p of g.players.values()) if (p.model) owner.set(p.model.root, 'beast');
      if (g.myModel) owner.set(g.myModel.root, 'me');
      const wv = g.worldView, sub = new Map();
      for (const c of wv?.chunks || []) sub.set(c, 'chunk');
      for (const c of wv?.group.children || []) if (!sub.has(c)) sub.set(c, c.children.some((k) => k.children.length && k.children[0].isGroup) ? 'item' : 'fx:' + (c.name || c.type));
      const rbd = g.renderer.renderBufferDirect;
      g.renderer.renderBufferDirect = function (cam, scene, geo, mat, obj, group) {
        let top = obj;
        let second = obj;
        while (top.parent && top.parent !== scene) { second = top; top = top.parent; }
        if (wv && top === wv.group) owner.set(top, 'world:' + (sub.get(second) || '?'));
        const k = `${owner.get(top) || top.name || top.type + '#' + top.children.length + (top.parent ? '' : '!')}/${obj.name || obj.type} ${mat.type}${scene === g.scene ? '' : ' (other)'}`;
        drawlog[k] = (drawlog[k] || 0) + 1;
        return rbd.apply(this, arguments);
      };
      D.demoMs += step;
      runFrame();
      g.renderer.renderBufferDirect = rbd;
      // what the last frame's scene was made of: nodes by type, visible ones
      const census = {};
      g.scene?.traverse((o) => {
        const k = (o.isSkinnedMesh ? 'SkinnedMesh' : o.isInstancedMesh ? 'InstancedMesh' : o.type) + (o.visible ? '' : '(hidden)');
        census[k] = (census[k] || 0) + 1;
      });
      // nodes updateMatrixWorld walks every frame, by top-level owner
      const nodes = {};
      const ownerOf = new Map();
      for (const p of g.players.values()) if (p.model) ownerOf.set(p.model.root, p.model.root.visible ? 'beast' : 'beast(hidden)');
      if (g.worldView) ownerOf.set(g.worldView.group, 'world');
      for (const top of g.scene?.children || []) {
        let n = 0, auto = 0;
        top.traverse((o) => { n++; if (o.matrixAutoUpdate) auto++; });
        const k = ownerOf.get(top) || top.type + (top.visible ? '' : '(hidden)');
        nodes[k] = [(nodes[k]?.[0] || 0) + n, (nodes[k]?.[1] || 0) + auto];
      }
      // one visible beast's nodes, by kind
      const beast = [...g.players.values()].find((p) => p.model?.root.visible)?.model;
      const anatomy = {};
      if (beast) {
        const bones = new Set(beast.skinMeshes?.[0]?.skeleton.bones || []);
        beast.root.traverse((o) => {
          const k = `${o.isSkinnedMesh ? 'skinned' : o.isMesh ? 'mesh' : o.isBone ? 'bone' : o.type}${bones.has(o) ? ':bone' : ''}${o.visible ? '' : ':hidden'}${o.matrixAutoUpdate ? '' : ':static'}`;
          anatomy[k] = (anatomy[k] || 0) + 1;
        });
        anatomy.boneCount = bones.size;
      }
      const wall = (realNow() - measuredFrom) / 1000;
      // one more frame, read straight off the canvas
      D.demoMs += step;
      runFrame();
      const shot = g.renderer.domElement.toDataURL('image/png');
      D.endReal = realNow();
      D.stepping = false;
      const s = [...times].sort((x, y) => x - y);
      const q = (p) => +(s[Math.floor((s.length - 1) * p)] || 0).toFixed(3);
      return {
        frames: times.length, seconds: +wall.toFixed(2), fps: +(times.length / wall).toFixed(1),
        frameMs: { mean: +(times.reduce((x, y) => x + y, 0) / (times.length || 1)).toFixed(3), p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) },
        // the slowest frames: [frame, ms] (a hitch: a shader compiled mid-demo?)
        worst: times.map((ms, i) => [i, +ms.toFixed(1)]).sort((x, y) => y[1] - x[1]).slice(0, 5),
        compiles,
        splits: split ? times.map((ms, i) => [i, ms]).sort((x, y) => y[1] - x[1]).slice(0, 10).map(([i, ms]) => `#${i} ${ms.toFixed(1)} ms heap ${(((splits[i]?.[0] || 0) - (splits[i - 1]?.[0] || 0)) / 1e6).toFixed(2)} MB: ${splits[i]?.[1]}`) : undefined,
        draws: { mean: Math.round(draws.reduce((x, y) => x + y, 0) / (draws.length || 1)), max: Math.max(0, ...draws) },
        census,
        nodes, // [nodes, of which matrixAutoUpdate]
        anatomy,
        drawlog: Object.fromEntries(Object.entries(drawlog).filter(([k]) => k[0] !== '?').sort((x, y) => y[1] - x[1])),
        demoSeconds: +(D.demoMs / 1000).toFixed(1), callbacks: D.ran, players: g.players.size,
        shot,
      };
    },
  };
}
