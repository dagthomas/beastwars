// The trailer's EXTRAS segment, captured from the real game page: the HUD
// editor (drag a group, size it, pick a crosshair) and the Mouse tab with a
// simulated Logitech mouse (test/fixtures/fakehid.js) whose DPI and cm/360
// change on screen. Playwright's fake clock steps the page exactly one frame
// per screenshot, so cover sweeps and sliders move at the right speed however
// slow the capture is. Captions in the trailer's style are laid over it.
// Frames go into the trailer's frames folder at the extras section's numbers.
//
//   node tools/trailer/extras.js [--dir X:/KODE/beastwars-trailer] [--url http://127.0.0.1:3140] [--frames frames]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, dir, framesDir, readJson, url } from './shared.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const tl = readJson('timeline.json');
const sec = tl.sections.find((s) => s.id === 'extras');
const FPS = tl.fps, M = tl.marks;
const rel = (t) => t - sec.start; // marks relative to the segment
const fake = fs.readFileSync(path.join(here, '../../test/fixtures/fakehid.js'), 'utf8').replace(/^export /gm, '');
fs.mkdirSync(framesDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=d3d11'] });
// a smaller CSS viewport at a higher device scale: the same 1920 x 1080 frames, the game's UI ~40% larger
const VW = 1366, VH = 768;
const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1920 / VW });
const page = await ctx.newPage();
await page.addInitScript(([fakeSrc]) => {
  Element.prototype.requestPointerLock = () => {};
  // the page's clock is ours (fake): audio scheduling can go non-finite, and
  // the segment's sound comes from the mix anyway
  for (const m of ['setValueAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime', 'setTargetAtTime', 'cancelScheduledValues', 'setValueCurveAtTime']) {
    const fn = AudioParam.prototype[m];
    AudioParam.prototype[m] = function (...a) { if (a.some((v) => typeof v === 'number' && !Number.isFinite(v))) return this; try { return fn.apply(this, a); } catch { return this; } };
  }
  for (const m of ['start', 'stop']) {
    const fn = AudioScheduledSourceNode.prototype[m];
    AudioScheduledSourceNode.prototype[m] = function (...a) { if (a.some((v) => typeof v === 'number' && !Number.isFinite(v))) a = []; try { return fn.apply(this, a); } catch { /* already started */ } };
  }
  // a simulated Logitech mouse instead of WebHID
  const hid = new Function(`${fakeSrc}; return makeFakeHid({ granted: [], offer: [makeFakeMouse()] });`)();
  Object.defineProperty(Navigator.prototype, 'hid', { get: () => hid, configurable: true });
  // straight to the menu; per-weapon sensitivity on so the cm/360 table shows
  try {
    const s = JSON.parse(localStorage.getItem('beastwars.settings.v1') || '{}');
    window.__menuFullRes = true; // the menu backdrop at full resolution (perf.js), not the players' quarter
    Object.assign(s, { skipIntro: true, seenIntro: true, gfxOffered: true, renderRes: 'native', sensitivity: 3, weaponSens: { ...(s.weaponSens || {}), enabled: true, rg: 1.8, rl: 2.6, lg: 3.4 } });
    localStorage.setItem('beastwars.settings.v1', JSON.stringify(s));
  } catch { /* storage off */ }
}, [fake]);
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.route(/umami\.dagthom\.as/, (r) => r.abort());
// one clock for the page from the very start: installing it after boot made
// the menu loop's frame times jump backwards (a negative dt shrank the
// pedestal beast to its pop-in minimum and stuttered the menu)
await page.clock.install({ time: new Date() });
await page.goto(url + '/');
await page.waitForFunction(() => !document.getElementById('boot'), null, { timeout: 300000 });
await page.waitForTimeout(2500); // (entrance animations settle, in flowing time)
await page.waitForTimeout(1500);

// the caption layer (same look as the trailer's overlays)
await page.evaluate(() => {
  const st = document.createElement('style');
  st.textContent = `#tr-ov { position: fixed; left: 0; top: 0; width: 1920px; height: 1080px; transform: scale(${innerWidth / 1920}); transform-origin: 0 0; pointer-events: none; z-index: 2147483647; font-family: 'Teko', sans-serif; }
    #tr-ov .lt { position: absolute; left: 80px; top: 840px; transition: none; }
    #tr-ov .lt b { display: block; width: 720px; height: 70px; background: #ff7a1a; color: #1a0c04; font: 700 64px/76px 'Teko'; padding-left: 40px; clip-path: polygon(14px 0,100% 0,calc(100% - 14px) 100%,0 100%); }
    #tr-ov .lt i { display: block; margin-left: 30px; width: 620px; height: 52px; background: rgba(10,6,4,.85); color: #ffd166; font: 600 38px/56px 'Teko'; font-style: normal; padding-left: 24px; clip-path: polygon(12px 0,100% 0,calc(100% - 12px) 100%,0 100%); }
    #tr-ov .cap { position: absolute; left: 50%; top: 925px; transform: translateX(-50%); background: rgba(10,6,4,.82); color: #fff; font: 700 76px/1.1 'Teko'; padding: 4px 44px 0; white-space: nowrap; clip-path: polygon(12px 0,100% 0,calc(100% - 12px) 100%,0 100%); }
    #tr-ov .cap.hot { color: #ffd166; }
    #tr-ov .bug { position: absolute; left: 40px; top: 36px; height: 54px; background: rgba(10,6,4,.72); display: flex; align-items: center; gap: 14px; padding: 0 20px 0 18px; font: 600 34px/1 'Teko'; color: #fff; }
    #tr-ov .bug .dot { width: 20px; height: 20px; border-radius: 50%; background: #ff3b30; }
    #tr-ov .bug .ch { color: #ffd166; }`;
  document.head.appendChild(st);
  const ov = document.createElement('div');
  ov.id = 'tr-ov';
  document.body.appendChild(ov);
});
const overlay = (html) => page.evaluate((h) => { document.getElementById('tr-ov').innerHTML = h; }, html);

// the page's time from here on is ours: one frame per screenshot
await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 500));

const N = Math.round((sec.end - sec.start) * FPS), first = Math.round(sec.start * FPS);
const center = async (sel) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; }, sel);
const setRange = (sel, v, fire = 'input') => page.evaluate(([s, val, ev]) => { const e = document.querySelector(s); if (!e) return false; e.value = String(val); e.dispatchEvent(new Event(ev, { bubbles: true })); return true; }, [sel, v, fire]);
const once = new Set();
const at = (key, cond) => { if (cond && !once.has(key)) { once.add(key); return true; } return false; };
let drag = null, dpi0 = null, sens0 = null, uc = null; // uc: when the mouse connected

for (let i = 0; i < N; i++) {
  const u = i / FPS;
  // ---- the script
  if (at('hudtab', u >= 0.25)) await page.click('.tab[data-tab="hud"]');
  if (at('pick', u >= rel(M.x_drag) - 0.25)) {
    // a HUD group in the middle of the screen, dragged up and right
    const boxes = await page.evaluate(() => [...document.querySelectorAll('.hle-box')].map((b) => { const r = b.getBoundingClientRect(); return { id: b.dataset.id, x: r.x + r.width / 2, y: r.y + r.height / 2, a: r.width * r.height }; }).filter((b) => b.a > 3000));
    const pick = boxes.sort((a, b) => Math.abs(a.y - 900) + Math.abs(a.x - 400) - (Math.abs(b.y - 900) + Math.abs(b.x - 400)))[0];
    if (pick) { drag = { x0: pick.x, y0: pick.y, dx: 520, dy: -260, t0: rel(M.x_drag), dur: 0.7 }; await page.mouse.move(pick.x, pick.y); await page.mouse.down(); }
  }
  if (drag && u >= drag.t0) {
    const k = Math.min(1, (u - drag.t0) / drag.dur), e = 1 - Math.pow(1 - k, 3);
    await page.mouse.move(drag.x0 + drag.dx * e, drag.y0 + drag.dy * e);
    if (k >= 1) { await page.mouse.up(); drag = null; }
  }
  // size it: the selected group's size slider
  if (u >= rel(M.x_size) && u < rel(M.x_size) + 0.8) {
    const k = (u - rel(M.x_size)) / 0.8;
    await page.evaluate((kk) => {
      const r = document.querySelector('.hle-sel input[type=range]');
      if (!r) return;
      if (r.dataset.v0 == null) r.dataset.v0 = r.value;
      const v0 = Number(r.dataset.v0), max = Number(r.max || v0 * 2);
      r.value = String(v0 + (Math.min(max, v0 * 1.6) - v0) * kk);
      r.dispatchEvent(new Event('input', { bubbles: true }));
    }, k);
  }
  if (at('xhair', u >= rel(M.x_size) + 0.9)) await page.evaluate(() => { const b = [...document.querySelectorAll('#hud-editor .xh-type, .hle-panel .xh-type, .xh-type')].find((x) => !x.classList.contains('on')); b?.click(); });
  if (at('done', u >= rel(M.x_mouse) - 0.35)) await page.evaluate(() => document.querySelector('[data-act="done"]')?.click());
  // the Mouse tab once the editor's cover sweep is over (a click during a sweep is ignored): retry until it's open
  if (!once.has('mousetab') && u >= rel(M.x_mouse) + 0.15) {
    const open = await page.evaluate(() => !document.getElementById('mouse')?.classList.contains('hidden'));
    if (open) once.add('mousetab');
    else await page.evaluate(() => { if (!window.__hudEditor?.active) document.querySelector('.tab[data-tab="mouse"]')?.click(); });
  }
  if (once.has('mousetab') && !once.has('connect')) {
    const btn = await page.evaluate(() => { const b = document.querySelector('#mouse [data-act="connect"]'); return !!b && b.getBoundingClientRect().width > 0; });
    if (btn && u >= rel(M.x_mouse) + 0.8) { once.add('connect'); uc = u; await page.evaluate(() => document.querySelector('#mouse [data-act="connect"]').click()); }
  }
  // from the moment it connects: DPI page, slide the DPI up, then Aim & cm/360 and the sensitivity
  const D = uc == null ? 1e9 : uc;
  if (at('perf', u >= D + 0.5)) await page.evaluate(() => document.getElementById('mt-perf')?.click());
  if (u >= D + 0.8 && u < D + 2.0) {
    const k = (u - D - 0.8) / 1.2;
    if (dpi0 == null) dpi0 = Number(await page.evaluate(() => document.getElementById('ms-dpi-range')?.value || 800));
    await setRange('#ms-dpi-range', Math.round((dpi0 + (1600 - dpi0) * (1 - Math.pow(1 - k, 2))) / 50) * 50);
  }
  if (at('dpichange', u >= D + 2.0)) await setRange('#ms-dpi-range', 1600, 'change');
  if (at('aim', u >= D + 2.4)) await page.evaluate(() => document.getElementById('mt-aim')?.click());
  const s0 = Math.max(D + 2.9, rel(M.x_maths) - 0.8), s1 = (sec.end - sec.start) - 0.5;
  if (u >= s0 && u < s1) {
    const k = (u - s0) / (s1 - s0);
    if (sens0 == null) sens0 = Number(await page.evaluate(() => document.getElementById('ms-aim-sens')?.value || 3));
    const v = (sens0 + (1.6 - sens0) * k).toFixed(2);
    await setRange('#ms-aim-sens', v);
    if (Math.round(u * FPS) % 3 === 0) await setRange('#ms-aim-sens', v, 'change');
  }
  // ---- captions
  const t = u + sec.start;
  const cap = t >= M.x_maths ? ['<span class="cap hot">IT EVEN DOES THE MATHS · cm/360 · eDPI</span>']
    : t >= M.x_dpi ? ['<span class="cap">TUNE YOUR DPI · RIGHT IN THE BROWSER</span>']
      : t >= M.x_mouse ? ['<span class="cap">PLUG IN YOUR MOUSE</span>']
        : t >= M.x_size ? ['<span class="cap">SIZE IT · MAKE IT YOURS</span>']
          : t >= M.x_drag ? ['<span class="cap">DRAG IT</span>']
            : t >= M.x_hud ? ['<span class="cap hot">BUILD YOUR OWN HUD</span>'] : [];
  const lt = u < 2.4 ? `<div class="lt" style="transform: translateX(${Math.min(0, -980 + u * 3600)}px)"><b>EXTRAS</b><i>THE BONUS ROUND</i></div>` : '';
  await overlay(`${lt}${cap.join('')}`);
  // ---- one frame
  await page.clock.runFor(1000 / FPS);
  await page.screenshot({ path: path.join(framesDir, `${String(first + i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 92 });
  if (i % 60 === 0) console.log(`  extras ${u.toFixed(2)} s`);
}
fs.writeFileSync(path.join(dir, `events_${sec.start}-${sec.end}.json`), '[]');
console.log(`extras: ${N} frames (${first}..${first + N - 1})`);
await browser.close();
