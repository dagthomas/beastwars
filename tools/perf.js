// Render/CPU profile of a bot match on the real GPU.
//
//   node tools/perf.js [--bots 7] [--seconds 20] [--throttle 4] [--size 1920x1080]
//                      [--profile out.cpuprofile] [--shot out.png]
//                      [--eval expr.js] [--bench 1 [--setup expr.js] [--pw bits]]
//
// --bench 1 is the repeatable one: it freezes the match (no more network
// messages, the clock stopped, no physics), stands every beast in a row in
// front of the camera (--pw: with these powerups), and times renderFrame from fixed viewpoints (the
// map's first spawn points, four directions each). Use it to compare
// before/after a change; the live match numbers vary with what the bots do.
//
// Starts its own server (PORT, default 3127), creates a room, fills it with
// bots, then reports frame times, renderFrame / physics CPU time, draw calls
// and render() calls per frame, scene-graph size and (with --profile) the
// hottest functions of a CPU sampling profile. --throttle N slows the CPU N
// times through CDP, a stand-in for a laptop.
// Needs Playwright (PLAYWRIGHT_DIR: a folder whose node_modules has it) and
// the full Chromium build, so the GPU is hardware ANGLE, not SwiftShader.
import fs from 'node:fs';
import { assertGpu, gotoRetry, launchGpu, libraryReady, options, profileTimes, startProfiler, startServer, stubPointerLock, throttleCpu } from './gpubrowser.js';

const opt = options({ bots: 7, seconds: 20, throttle: 1, size: '1920x1080', profile: '', shot: '' });
const [W, H] = opt.size.split('x').map(Number);
const PORT = Number(process.env.PORT) || 3127;

const server = startServer(PORT);
const browser = await launchGpu(['--disable-gpu-vsync', '--disable-frame-rate-limit']);
try {
  await run();
} finally {
  await browser.close();
  server.kill();
}

async function run() {
  const context = await browser.newContext({ viewport: { width: W, height: H } });
  await stubPointerLock(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + (e.stack || e.message).split('\n').slice(0, 4).join(' | ')));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await gotoRetry(page, `http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  const gpu = await assertGpu(page);
  await page.waitForTimeout(3000);
  await page.getByText('skip the story').click().catch(() => {});
  await page.waitForTimeout(2000);
  await libraryReady(PORT);
  await page.click('#create-btn');
  await page.waitForFunction(() => window.__game?.running, null, { timeout: 180000 });

  // no background-tab or render caps, then fill the room with bots
  // (the client's own modules: paths as strings, so tools don't resolve them here)
  await page.evaluate(async ([bots, perfJs, settingsJs]) => {
    const { FOCUS } = await import(perfJs);
    const { settings } = await import(settingsJs);
    FOCUS.bgFps = 0; settings.renderCap = 0;
    window.__game.net.send({ type: 'settings', bots });
  }, [Number(opt.bots), '/perf.js', '/settings.js']);
  await page.waitForTimeout(12000); // bots spawn, shaders settle
  if (opt.bench) return bench(page, errors, gpu, context);
  // --eval file.js: print what an expression evaluates to in the page, and stop
  if (opt.eval) {
    console.log(JSON.stringify(await page.evaluate(fs.readFileSync(opt.eval, 'utf8')), null, 1));
    if (opt.shot) await page.screenshot({ path: opt.shot });
    return;
  }

  // time the two loops; count draw calls and render() calls per frame
  await page.evaluate(() => {
    const g = window.__game, r = g.renderer;
    const P = (window.__prof = { render: [], phys: [], gaps: [], calls: [], renders: [], last: 0, n: 0, by: new Map() });
    r.info.autoReset = false;
    const rr = r.render.bind(r);
    // draw calls per scene drawn (the main scene, the gun, post passes...)
    const label = (s) => (s === g.scene ? 'scene' : s === g.viewScene ? 'viewScene' : s.name || `${s.type}(${s.children.length}) ${s.children[0]?.material?.name || s.children[0]?.material?.type || ''}`);
    r.render = (s, c) => {
      P.n++;
      const c0 = r.info.render.calls;
      rr(s, c);
      const k = label(s), e = P.by.get(k) || P.by.set(k, { renders: 0, calls: 0 }).get(k);
      e.renders++; e.calls += r.info.render.calls - c0;
    };
    const rf = g.renderFrame.bind(g), pl = g.physLoop.bind(g);
    g.renderFrame = (t) => {
      const a = performance.now();
      if (P.last) P.gaps.push(a - P.last);
      P.last = a;
      r.info.reset(); P.n = 0;
      rf(t);
      P.render.push(performance.now() - a);
      if (P.n) { P.calls.push(r.info.render.calls); P.renders.push(P.n); }
    };
    g.physLoop = () => { const a = performance.now(); pl(); P.phys.push(performance.now() - a); };
  });

  const cdp = await context.newCDPSession(page);
  await throttleCpu(cdp, opt.throttle);
  if (opt.profile) await startProfiler(cdp, 200);
  await page.waitForTimeout(Number(opt.seconds) * 1000);
  let profile = null;
  if (opt.profile) {
    ({ profile } = await cdp.send('Profiler.stop'));
    fs.writeFileSync(opt.profile, JSON.stringify(profile));
  }
  if (Number(opt.throttle) > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  const stats = await page.evaluate(() => {
    const P = window.__prof, g = window.__game;
    const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return +(s[Math.floor((s.length - 1) * p)] || 0).toFixed(2); };
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    const d = (a) => ({ n: a.length, mean: +(sum(a) / a.length).toFixed(2), p50: q(a, 0.5), p95: q(a, 0.95), p99: q(a, 0.99), max: q(a, 1) });
    let objects = 0, autoUpdate = 0, drawables = 0, instanced = 0;
    g.scene.traverse((o) => {
      objects++;
      if (o.matrixAutoUpdate) autoUpdate++;
      if (o.isInstancedMesh) instanced++;
    });
    g.scene.traverseVisible((o) => { if (o.isMesh || o.isPoints || o.isLine || o.isSprite) drawables++; });
    return {
      fps: +(1000 / (sum(P.gaps) / P.gaps.length)).toFixed(1),
      frameGap: d(P.gaps), renderCpu: d(P.render), physCpu: d(P.phys),
      drawCalls: d(P.calls), renderCalls: d(P.renders),
      perScene: Object.fromEntries([...P.by].map(([k, e]) => [k, { rendersPerFrame: +(e.renders / P.calls.length).toFixed(2), callsPerFrame: +(e.calls / P.calls.length).toFixed(1) }])),
      scene: { objects, autoUpdate, drawables, instanced },
      gl: { triangles: g.renderer.info.render.triangles, geometries: g.renderer.info.memory.geometries, textures: g.renderer.info.memory.textures, programs: g.renderer.info.programs?.length },
      pixelRatio: g.renderer.getPixelRatio(),
    };
  });
  if (opt.shot) await page.screenshot({ path: opt.shot });
  console.log(JSON.stringify({ gpu, throttle: Number(opt.throttle), stats, errors }, null, 1));
  if (profile) console.log(summarize(profile));
}

async function bench(page, errors, gpu, context) {
  // --setup file.js: evaluated in the page first (an experiment to compare)
  if (opt.setup) await page.evaluate(fs.readFileSync(opt.setup, 'utf8'));
  const cdp = await context.newCDPSession(page);
  await throttleCpu(cdp, opt.throttle);
  if (opt.profile) await startProfiler(cdp, 100, false);
  await page.exposeFunction('__shot', async () => { if (opt.shot) await page.screenshot({ path: opt.shot }); });
  await page.exposeFunction('__profile', async (on) => {
    if (!opt.profile) return;
    if (on) return cdp.send('Profiler.start');
    const { profile } = await cdp.send('Profiler.stop');
    fs.writeFileSync(opt.profile, JSON.stringify(profile));
    console.log(summarize(profile));
  });
  await page.waitForTimeout(100);
  const res = await page.evaluate(async ([pw, dist]) => {
    const g = window.__game, net = g.net, r = g.renderer;
    net.hold();
    const T0 = net.serverTime();
    net.serverTime = () => T0;
    g.physLoop = () => {};
    g.worldView.setItems('');
    g.me.dead = false; // (no death camera)
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    await sleep(6000); // shots, gibs and particles in flight die out
    // corpses, gibs and rockets left over (they vary from run to run): hidden
    const owned = new Set([g.worldView.group, g.teamFx?.group, ...[...g.players.values()].map((p) => p.model?.root)]);
    for (const c of g.scene.children) if (c.type === 'Group' && !owned.has(c)) c.visible = false;
    const T = [], C = [];
    r.info.autoReset = false;
    const rf = g.renderFrame.bind(g);
    g.renderFrame = (t) => { r.info.reset(); const a = performance.now(); rf(t); T.push(performance.now() - a); C.push(r.info.render.calls); };
    const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
    const spawns = g.map.spawns.slice(0, 3);
    const views = [];
    await window.__profile(true);
    for (const sp of spawns) for (const yaw of [0, 90, 180, 270]) {
      const ps = g.ps, rad = (yaw * Math.PI) / 180;
      ps.origin[0] = sp.origin[0]; ps.origin[1] = sp.origin[1]; ps.origin[2] = sp.origin[2] + 8;
      g.viewAngles = [6, yaw, 0];
      // the beasts in a row ahead: --dist (140) units out, half that apart
      let k = 0;
      for (const p of g.players.values()) {
        if (p.id === g.myId || !p.snaps?.length) continue;
        const side = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * dist * 0.5, fwd = dist + Math.floor(k / 2) * 30;
        const o = [sp.origin[0] + Math.cos(rad) * fwd - Math.sin(rad) * side, sp.origin[1] + Math.sin(rad) * fwd + Math.cos(rad) * side, sp.origin[2]];
        const last = p.snaps[p.snaps.length - 1];
        p.snaps = [{ ...last, t: 0, o, v: [0, 0, 0], a: [0, yaw + 180, 0], d: 0, lg: 0, pw, gr: 1, w: 'mg' }];
        p.dead = false; p.gibbed = false; p.ragdolled = false;
        k++;
      }
      await sleep(700);
      if (!views.length) await window.__shot();
      T.length = 0; C.length = 0;
      await sleep(1500);
      views.push({ spawn: spawns.indexOf(sp), yaw, ms: +med(T).toFixed(3), calls: med(C) });
    }
    await window.__profile(false);
    const mean = (k) => views.reduce((a, v) => a + v[k], 0) / views.length;
    let objects = 0; g.scene.traverse(() => objects++);
    // what is drawn (at the last view), by who owns it
    const owner = new Map([[g.worldView.group, 'world'], ...[...g.players.values()].map((p) => [p.model?.root, 'beasts'])]);
    const drawn = {};
    for (const c of g.scene.children) {
      let n = 0;
      c.traverseVisible((o) => { if (o.isMesh || o.isPoints || o.isLine || o.isSprite) n++; });
      const k = owner.get(c) || c.type;
      if (n) drawn[k] = (drawn[k] || 0) + n;
    }
    return { meanMs: +mean('ms').toFixed(3), meanCalls: +mean('calls').toFixed(1), objects, drawn, views };
  }, [Number(opt.pw || 0), Number(opt.dist || 140)]);
  console.log(JSON.stringify({ gpu, bench: res, errors }, null, 1));
}

// self time and inclusive time (game code only) per function
function summarize(p) {
  const key = (n) => { const f = n.callFrame; return `${f.functionName || '(anon)'} ${f.url.replace(/^.*?:\d+\//, '/')}:${f.lineNumber + 1}`; };
  const { self, incl } = profileTimes(p, key, () => 1); // in samples
  const pct = (c) => ((100 * c) / p.samples.length).toFixed(1).padStart(5) + '%';
  const top = (m, n, keep = () => true) => [...m].filter(([k]) => keep(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, c]) => pct(c) + '  ' + k).join('\n');
  return `samples ${p.samples.length}\n\n== self time\n${top(self, 25)}\n\n== inclusive (game code)\n${top(incl, 30, (k) => /\.js:/.test(k) && !/vendor|three/.test(k))}`;
}
