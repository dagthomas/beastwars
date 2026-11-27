// Freezes in a real bot match, from the first frame: every frame gap over
// 100 ms with what was going on, then a host map change, then where the
// players are (inside the new map's bounds or not). Real GPU (CLAUDE.md).
//   node tools/hitch.mjs [--bots 7] [--secs 20] [--map2 <id>] [--fresh 1]
// --fresh 1: a new browser profile (a first visit: nothing cached)
import { gotoRetry, gpuLaunchOptions, loadChromium, libraryReady, options, profileTimes, startProfiler, startServer, stubPointerLock, topLines } from './gpubrowser.js';

const opt = options({ bots: 7, secs: 20, map2: '', fresh: '1' });
const PORT = 3200 + Math.floor(Math.random() * 600);
const chromium = loadChromium();
const server = startServer(PORT);
const PROFILE = opt.profile || '';
const launchOpts = gpuLaunchOptions();
// --profile dir: a kept browser profile (a returning player: the GPU shader cache warm)
const persistent = PROFILE ? await chromium.launchPersistentContext(PROFILE, { ...launchOpts, viewport: { width: 1600, height: 900 } }) : null;
const browser = persistent ? { newContext: async () => persistent, close: () => persistent.close() } : await chromium.launch(launchOpts);
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await stubPointerLock(context);
  await context.addInitScript(() => {
    // every frame gap, from the very start, with a label of the moment
    window.__gaps = [];
    window.__phase = 'boot';
    let last = performance.now();
    const tick = (t) => { const d = t - last; if (d > 100) window.__gaps.push([Math.round(t), Math.round(d), window.__phase + (window.__game ? '/' + window.__game.players.size + 'p/' + (window.__game.renderer?.info.programs.length || 0) + 'pg/' + (window.__game.renderer?.info.memory.textures || 0) + 'tx' : '')]); last = t; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push((e.stack || e.message).split('\n').slice(0, 3).join(' | ')));
  page.on('console', (m) => { if (m.type() === 'error' || /freeze|hitch/i.test(m.text())) errors.push(m.type() + ': ' + m.text().slice(0, 300)); });
  await gotoRetry(page, `http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  log('page loaded');
  await page.waitForTimeout(3000);
  await page.getByText('skip the story').click().catch(() => {});
  await page.waitForTimeout(1500);
  const cdpM = await page.context().newCDPSession(page);
  await startProfiler(cdpM, 1000);
  await page.evaluate(() => { window.__phase = 'create'; });
  await libraryReady(PORT);
  await page.click('#create-btn');
  await page.waitForFunction(() => window.__game?.running, null, { timeout: 180000 });
  log('match running');
  console.log('warm-up times:', JSON.stringify(await page.evaluate(() => window.__warm?.status?.().times || window.__warm?.times || null)));
  // which shader programs are new at each long frame
  await page.evaluate(() => {
    const r = window.__game.renderer;
    let known = new Set(r.info.programs.map((p) => p.id));
    window.__progs = [];
    let last = performance.now();
    const tick = (t) => {
      const d = t - last; last = t;
      const now = r.info.programs;
      const fresh = now.filter((p) => !known.has(p.id));
      if (fresh.length) { known = new Set(now.map((p) => p.id)); window.__progs.push([Math.round(d), window.__phase, fresh.map((p) => { const k = p.cacheKey || ''; const i = k.lastIndexOf('srgb,'); return k.split(',')[0] + (k.includes(',uv1,') ? '+uv1' : '') + ':' + k.slice(i + 5).replace(/function[\s\S]*?\}\|/, 'patch|').replace(/onBeforeCompile\([^)]*\) \{\}/, '').slice(0, 50); })]); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.evaluate(([bots]) => { window.__phase = 'match'; window.__game.net.send({ type: 'settings', bots }); }, [Number(opt.bots)]);
  await page.waitForTimeout(Number(opt.secs) * 1000);
  {
    const { profile } = await cdpM.send('Profiler.stop');
    console.log('match profile, inclusive ms:');
    for (const line of topLines(profileTimes(profile).incl, 70)) console.log(line);
  }
  // every powerup on every beast, one after another (what a pickup does to a model)
  const pwFrames = await page.evaluate(async () => {
    const g = window.__game, out = [];
    window.__phase = 'powerups';
    for (const pw of ['quad', 'battlesuit', 'haste', 'invis', 'regen', 'flight']) {
      for (const p of g.players.values()) {
        if (!p.model) continue;
        const t = performance.now();
        p.model.setPowerups([pw], 0);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        out.push([pw, p.appearance?.head, Math.round(performance.now() - t)]);
      }
    }
    for (const p of g.players.values()) p.model?.setPowerups([], 0);
    return out.filter((x) => x[2] > 60);
  });
  console.log('slow powerup frames:', JSON.stringify(pwFrames));
  // our own pickup of each powerup: the event, then a few frames with it on
  const own = await page.evaluate(async () => {
    const g = window.__game, out = [];
    const frames = (n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
    for (const pw of ['quad', 'battlesuit', 'haste', 'invis', 'regen', 'flight']) {
      const gaps = [];
      let last = performance.now();
      const tick = (t) => { gaps.push(t - last); last = t; };
      const item = Object.keys((await import('/shared/game.js')).ITEMS).find((k) => k === 'powerup_' + pw);
      g.onEvents([{ type: 'pickup', i: -1, d: -999, id: g.myId, item }, { type: 'powerup', id: g.myId, pw, name: 'me' }], g.net.serverTime());
      g.me && (g.me.pw = (g.me.pw || 0));
      g.forcePowerups = [pw];
      for (let k = 0; k < 20; k++) { await new Promise((r) => requestAnimationFrame((t) => { tick(t); r(); })); }
      out.push([pw, Math.round(Math.max(...gaps))]);
    }
    return out;
  });
  console.log('own powerup pickup, worst frame ms:', JSON.stringify(own));
  const map1 = await page.evaluate(() => window.__game.map.id);
  const maps = await page.evaluate(async () => (await import('/shared/maps.js')).MAP_LIST.map((m) => m.id));
  const lobby = await page.evaluate(() => [...document.querySelectorAll('#room-map option')].map((o) => o.value));
  const map2 = opt.map2 || lobby.find((m) => m !== map1) || maps.find((m) => m !== map1);
  log('map change', map1, '->', map2);
  const before = await page.evaluate(() => window.__game.renderer.info.programs.map((p) => p.id));
  const cdp = await page.context().newCDPSession(page);
  await startProfiler(cdp, 1000);
  await page.evaluate(([m]) => { window.__phase = 'mapchange'; window.__game.net.send({ type: 'settings', map: m }); }, [map2]);
  await page.waitForFunction(([m]) => window.__game.map?.id === m && !window.__game.mapLoading, [map2], { timeout: 120000 }).catch(() => log('!! new map never finished loading'));
  log('new map in');
  if (process.env.PROGS) console.log('programs new with the map change:', JSON.stringify(await page.evaluate((b) => window.__game.renderer.info.programs.filter((p) => !b.includes(p.id)).map((p) => p.cacheKey), before)));
  await page.waitForTimeout(2000);
  const { profile } = await cdp.send('Profiler.stop');
  {
    const { self, incl } = profileTimes(profile);
    console.log('\nprofile of the map change, self ms:');
    for (const line of topLines(self, 15)) console.log(line);
    console.log('inclusive ms:');
    for (const line of topLines(incl, 30)) console.log(line);
  }
  await page.evaluate(() => { window.__phase = 'after'; });
  await page.waitForTimeout(Number(opt.secs) * 1000);
  const where = await page.evaluate(() => {
    const g = window.__game, b = g.map.bounds;
    const inside = (o) => o && o[0] >= b.min[0] - 64 && o[0] <= b.max[0] + 64 && o[1] >= b.min[1] - 64 && o[1] <= b.max[1] + 64 && o[2] >= b.min[2] - 64 && o[2] <= b.max[2] + 64;
    return [...g.players.values()].map((p) => ({ id: p.id, name: p.name, o: (p.render?.o || p.o || []).map?.(Math.round), inside: inside(p.render?.o || p.o) }));
  });
  const progs = await page.evaluate(() => window.__progs || []);
  console.log('\nnew shader programs during play (frame ms, phase, programs):');
  for (const [d, ph, names] of progs) console.log(`  ${String(d).padStart(5)} ${ph.padEnd(9)} ${names.length}: ${names.join(' | ')}`);
  const gaps = await page.evaluate(() => window.__gaps);
  console.log('\nlong frames (ms) by phase:');
  const by = {};
  for (const [t, d, ph] of gaps) (by[ph.split('/')[0]] ||= []).push(d);
  for (const [t, d, ph] of gaps) if (d > 200) console.log(`  gap ${d} ms at ${t} (${ph})`);
  for (const [ph, ds] of Object.entries(by)) console.log(`  ${ph.padEnd(10)} n=${ds.length} max=${Math.max(...ds)} total=${ds.reduce((a, b) => a + b, 0)}  ${ds.slice(0, 14).join(' ')}`);
  console.log('\nplayers after the map change:');
  for (const p of where) console.log(`  ${p.inside ? 'ok ' : 'OUT'} ${p.name} ${JSON.stringify(p.o)}`);
  if (errors.length) console.log('\nerrors / freeze reports:\n  ' + errors.slice(0, 20).join('\n  '));
} finally {
  await browser.close();
  server.kill();
}
