// The frames a gib costs: a bot match on the real GPU, then every beast in
// it blown to bits (detachParts + limbGibs, as a kill by a rocket does),
// one at a time: the worst frame after each, the shader programs that
// were new, and a CPU profile of the lot. Then our own powerup pickup.
//   node tools/gibcost.mjs [--bots 7] [--profile 1]
import { botMatch, launchGpu, options, profileTimes, startProfiler, startServer, stubPointerLock, topLines } from './gpubrowser.js';

const opt = options({ bots: '7', profile: '1' });
const PORT = 3200 + Math.floor(Math.random() * 600);
const server = startServer(PORT);
const browser = await launchGpu();

const topOf = (profile, n = 30) => topLines(new Map([...profileTimes(profile).incl].filter(([k]) => !/^\((root|idle|program)\)/.test(k))), n).join('\n');

try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await stubPointerLock(context);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await botMatch(page, PORT, opt.bots, 12000);
  const cdp = await context.newCDPSession(page);
  const prof = opt.profile === '1';
  if (prof) await startProfiler(cdp, 200);
  const gibs = await page.evaluate(async () => {
    const g = window.__game, r = g.renderer, out = [];
    const frames = async (n) => { let worst = 0, last = performance.now(); for (let k = 0; k < n; k++) { await new Promise((res) => requestAnimationFrame(res)); const t = performance.now(); worst = Math.max(worst, t - last); last = t; } return worst; };
    await frames(10);
    for (const p of g.players.values()) {
      if (!p.model || !p.render) continue;
      const before = new Set(r.info.programs.map((x) => x.id));
      const t0 = performance.now();
      const parts = p.model.detachParts();
      const tDetach = performance.now() - t0;
      const o = p.render.o;
      g.effects.gib([o[0], o[1], o[2]], [0xffffff]);
      g.effects.limbGibs(parts, [0, 0, 120], [o[0], o[1], o[2] - 12]);
      const tCall = performance.now() - t0;
      const worst = await frames(6);
      const fresh = r.info.programs.filter((x) => !before.has(x.id)).map((x) => x.name + ':' + (x.cacheKey || '').slice(0, 60));
      out.push({ beast: p.appearance?.head, detach: Math.round(tDetach), call: Math.round(tCall), worstFrame: Math.round(worst), parts: parts.length, newPrograms: fresh });
      await frames(30);
    }
    return out;
  });
  console.log('gibs (ms):');
  for (const x of gibs) console.log(`  ${String(x.beast).padEnd(10)} detach ${String(x.detach).padStart(4)}  call ${String(x.call).padStart(4)}  worst frame ${String(x.worstFrame).padStart(4)}  parts ${x.parts}  new programs ${x.newPrograms.length} ${x.newPrograms.slice(0, 4).join(' | ')}`);
  if (prof) { const { profile } = await cdp.send('Profiler.stop'); console.log('gib profile, inclusive ms:\n' + topOf(profile)); await cdp.send('Profiler.start'); }
  // the whole sequence a rocket kill sends: explosion, a gibbing kill by us, a medal
  const kills = await page.evaluate(async () => {
    const g = window.__game, r = g.renderer, out = [];
    const frames = async (n) => { let worst = 0, last = performance.now(); for (let k = 0; k < n; k++) { await new Promise((res) => requestAnimationFrame(res)); const t = performance.now(); worst = Math.max(worst, t - last); last = t; } return worst; };
    const medals = ['excellent', 'impressive', 'humiliation', 'excellent', 'midair', 'excellent', 'excellent', 'excellent'];
    let i = 0;
    for (const p of g.players.values()) {
      if (p.id === g.myId || !p.render) continue;
      // (back alive and drawn for the next one)
      p.dead = false; p.gibbed = false; if (p.model) p.model.root.visible = true;
      await frames(5);
      const before = new Set(r.info.programs.map((x) => x.id));
      const o = p.render.o;
      const t0 = performance.now();
      g.onEvents([
        { type: 'explode', o: [o[0], o[1], o[2]], kind: 'rocket', id: -1, owner: -1 },
        { type: 'kill', victim: p.id, killer: g.myId, mod: 'rocket', gib: 1, o: [o[0], o[1], o[2]] },
        { type: 'medal', id: g.myId, medal: medals[i++ % medals.length] },
      ], g.net.serverTime());
      const call = performance.now() - t0;
      const worst = await frames(8);
      out.push({ beast: p.appearance?.head, call: Math.round(call), worst: Math.round(worst), fresh: r.info.programs.filter((x) => !before.has(x.id)).length });
      await frames(30);
    }
    return out;
  });
  console.log('rocket kills with gib + medal (ms):');
  for (const x of kills) console.log(`  ${String(x.beast).padEnd(10)} events ${String(x.call).padStart(4)}  worst frame ${String(x.worst).padStart(4)}  new programs ${x.fresh}`);
  if (prof) { const { profile } = await cdp.send('Profiler.stop'); console.log('kill profile, inclusive ms:\n' + topOf(profile, 25)); await cdp.send('Profiler.start'); }
  // us, rocketed into bits (our own beast: never drawn in first person)
  const self = await page.evaluate(async () => {
    const g = window.__game, r = g.renderer, out = [];
    const frames = async (n) => { let worst = 0, last = performance.now(); const all = []; for (let k = 0; k < n; k++) { await new Promise((res) => requestAnimationFrame(res)); const t = performance.now(); all.push(Math.round(t - last)); worst = Math.max(worst, t - last); last = t; } return all; };
    const killer = [...g.players.values()].find((p) => p.id !== g.myId);
    const before = new Set(r.info.programs.map((x) => x.id));
    const o = [...g.ps.origin];
    const t0 = performance.now();
    g.onEvents([
      { type: 'explode', o, kind: 'rocket', id: -1, owner: -1 },
      { type: 'kill', victim: g.myId, killer: killer?.id, mod: 'rocket', gib: 1, o },
    ], g.net.serverTime());
    const call = performance.now() - t0;
    const fr = await frames(20);
    out.push({ call: Math.round(call), frames: fr.join(' '), fresh: r.info.programs.filter((x) => !before.has(x.id)).map((x) => x.name + ':' + (x.cacheKey || '').slice(0, 50)) });
    return out;
  });
  console.log('we get gibbed:', JSON.stringify(self, null, 1));
  if (prof) { const { profile } = await cdp.send('Profiler.stop'); console.log('self-gib profile, inclusive ms:\n' + topOf(profile, 25)); await cdp.send('Profiler.start'); }
  const pw = await page.evaluate(async () => {
    const g = window.__game, out = [];
    for (const pw of ['quad', 'regen', 'quad']) {
      const gaps = [];
      let last = performance.now();
      g.onEvents([{ type: 'powerup', id: g.myId, pw, name: 'me' }], g.net.serverTime());
      g.forcePowerups = [pw];
      for (let k = 0; k < 20; k++) await new Promise((res) => requestAnimationFrame((t) => { gaps.push(t - last); last = t; res(); }));
      g.forcePowerups = null;
      for (let k = 0; k < 20; k++) await new Promise((res) => requestAnimationFrame(res));
      out.push([pw, Math.round(Math.max(...gaps))]);
    }
    return out;
  });
  console.log('own powerup, worst frame ms:', JSON.stringify(pw));
  if (prof) { const { profile } = await cdp.send('Profiler.stop'); console.log('powerup profile, inclusive ms:\n' + topOf(profile)); }
} finally {
  await browser.close();
  server.kill();
}
