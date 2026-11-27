// "Test graphics": finds the best-looking settings this machine can draw at
// the display's pace. It stages a match-like scene (a real Q3 arena with
// eight bots fighting under the same render path as a match: shadows,
// portals, the bloom chain, fur, relief, the dynamic-light pool), films it
// with the menu's camera drone, and measures the rAF-to-rAF frame time
// (GPU-inclusive: the browser only starts the next frame once the last one
// is on its way) with the render cap lifted. Randomness during each run is
// seeded, and each run rebuilds the stage, so runs are comparable.
//
// Target: 120 fps on a display that refreshes at 120 Hz or more (if some
// setting reaches it), else 60. It starts from full quality and walks down
// LADDER, the settings ordered by what they cost against how much they
// show (measured costs in the comments), re-measuring after each step,
// then confirms the pick with a longer run. The result is shown with
// Keep / Revert. Physics (com_maxfps) is left alone: 125 is what the
// trick jumps need, and it costs next to nothing to simulate.
import * as THREE from 'three';
import { settings, saveSettings } from './settings.js';
import { PERF, furShells, resRatio, menuRatio } from './perf.js';
import { loadClientMap } from './mapload.js';
import { WorldView } from './render/world.js';
import { furFromSettings } from './render/models.js';
import { updateMaterials, setRelief, setPicmip } from './render/materials.js';
import { MenuBots } from './menubots.js';
import { DroneCam } from './menucam.js';
import { makeComposer, padLights, compileFor, bloomOn } from './warmup.js';

const MAP = 'bsp:cpm4a:all'; // a real, busy arena: fixed so results compare
const WARM_MS = 500, RUN_MS = 1500, CONFIRM_MS = 2500;
// Cheapest looks to lose first. Costs measured on the test stage (frame
// time at full quality minus with the one setting lowered, see the report):
// environment effects and relief are small but invisible in a fight; the
// light pool and fur cost more per pixel; bloom is a whole post chain;
// resolution and the Fast preset cut the most but show the most.
const LADDER = [
  { key: 'envFx', value: false, label: 'Environmental effects' },
  { key: 'relief', value: false, label: 'Surface relief' },
  { key: 'fur', value: 'low', label: 'Fur detail' }, // fewer shells, no tuft cards
  { key: 'lights', value: 'low', label: 'Dynamic lights' },
  { key: 'renderRes', value: 1080, label: 'Resolution' },
  { key: 'fur', value: false, label: 'Fur' },
  { key: 'bloom', value: false, label: 'Glow & light rays' },
  { key: 'renderRes', value: 900, label: 'Resolution' },
  { key: 'quality', value: 'fast', label: 'Graphics preset' },
  { key: 'renderRes', value: 720, label: 'Resolution' },
  { key: 'renderRes', value: 540, label: 'Resolution' },
];
const TOP = { envFx: true, relief: true, lights: 'high', fur: true, bloom: true, renderRes: 'native', quality: 'high' };
const KEYS = [...new Set([...Object.keys(TOP), 'renderCap'])];
const REBUILD = ['lights', 'quality']; // read when the stage (a match) is built

function stats(iv) {
  const s = [...iv].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))] || 0;
  return { n: s.length, median: q(0.5), p95: q(0.95), p99: q(0.99), fps: s.length ? 1000 / q(0.5) : 0 };
}
const holds = (st, fps) => st.n > 20 && st.median <= (1000 / fps) * 1.04 && st.p95 <= (1000 / fps) * 1.2;
const fmt = (v) => v === true ? 'on' : v === false ? 'off' : typeof v === 'number' && v <= 1 ? `${Math.round(v * 100)}%` : String(v);

// seeded Math.random while the stage is built and stepped
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

export class GfxTest {
  constructor({ renderer, audio, onEnd }) {
    this.renderer = renderer;
    this.audio = audio;
    this.onEnd = onEnd;
    this.active = false;
    this.log = [];
    this.repeat = 1;
  }

  // ---------------------------------------------------------------- UI
  overlay() {
    const el = this.el = document.createElement('div');
    el.id = 'gfxtest';
    el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:60;min-width:min(520px,calc(100vw - 32px));max-width:calc(100vw - 32px);box-sizing:border-box;padding:14px 18px;border-radius:10px;background:rgba(14,10,8,.86);border:1px solid rgba(255,160,90,.35);color:#f3e6d8;font:500 14px/1.4 "Chakra Petch",system-ui,sans-serif;backdrop-filter:blur(6px)';
    el.innerHTML = '<div style="display:flex;justify-content:space-between;gap:12px;align-items:center"><b style="letter-spacing:.08em;text-transform:uppercase;font-size:12px;color:#ffb070">Testing graphics</b><button class="btn small" data-act="cancel">Cancel</button></div><div data-el="what" style="margin:6px 0 8px;opacity:.85"></div><div style="height:4px;background:rgba(255,255,255,.12);border-radius:2px;overflow:hidden"><div data-el="bar" style="height:100%;width:0;background:#ff9a3c;transition:width .3s"></div></div><div data-el="body"></div>';
    el.querySelector('[data-act=cancel]').onclick = () => { this.cancelled = true; };
    document.body.appendChild(el);
  }
  say(what, f) {
    if (!this.el) return;
    this.el.querySelector('[data-el=what]').textContent = what;
    if (f != null) this.el.querySelector('[data-el=bar]').style.width = `${Math.round(f * 100)}%`;
  }

  // ---------------------------------------------------------------- stage
  async buildStage() {
    this.disposeStage();
    const r = this.renderer;
    PERF.fast = settings.quality === 'fast';
    PERF.lights = settings.lights;
    PERF.load = 0;
    const map = this.map || (this.map = await loadClientMap(MAP));
    const rnd = seeded(1234);
    const real = Math.random;
    Math.random = rnd;
    try {
      const scene = new THREE.Scene();
      const cam = new THREE.PerspectiveCamera(75, 1, 4, 14000);
      cam.up.set(0, 0, 1);
      const view = new WorldView(scene, map);
      view.renderer = r;
      view.setItems(null);
      const bots = new MenuBots(scene, cam, map, 8, null, () => false);
      view.effects = bots.effects;
      const drone = new DroneCam(bots.world, cam, bots.hotspot);
      padLights(scene);
      this.stage = { scene, cam, view, bots, drone, rnd, composer: makeComposer(r, scene, cam), size: [0, 0, 0] };
    } finally {
      Math.random = real;
    }
    // compile before measuring (a lights / preset change needs new programs)
    const s = this.stage;
    await Promise.all([
      compileFor(r, s.scene, s.cam, bloomOn() ? s.composer.readBuffer : null),
    ]);
  }

  disposeStage() {
    const s = this.stage;
    if (!s) return;
    this.stage = null;
    s.bots.dispose();
    s.view.dispose();
    s.composer.dispose?.();
  }

  // one frame of the stage, drawn like a match frame (game.js renderFrame)
  frame(t) {
    const s = this.stage;
    const dt = Math.min(0.05, (t - (this.lastT ?? t)) / 1000);
    if (this.lastT != null && this.rec) this.rec.push(t - this.lastT);
    this.lastT = t;
    if (!s) return;
    const r = this.renderer;
    const real = Math.random;
    Math.random = s.rnd;
    try {
      s.bots.update(dt);
      s.drone.update(dt, s.bots.action());
      s.view.update(dt, s.cam.position);
    } finally {
      Math.random = real;
    }
    PERF.load = 0; // measure the full cost (a match would thin effects out under load)
    PERF.cam.copy(s.cam.position);
    PERF.frame++;
    updateMaterials(t / 1000);
    setRelief(settings.relief !== false);
    setPicmip(settings.picmip ?? 0);
    furFromSettings(settings, PERF.fast);
    // fur detail by distance, as a match does it (game.js)
    for (const b of s.bots.bots) b.model.setFurShells(furShells(b.model.root.position.distanceTo(s.cam.position)));
    const ratio = resRatio(settings.renderRes);
    if (Math.abs(r.getPixelRatio() - ratio) > 0.001) r.setPixelRatio(ratio);
    const sz = r.getSize(new THREE.Vector2());
    s.cam.aspect = sz.x / Math.max(1, sz.y);
    s.cam.updateProjectionMatrix();
    r.shadowMap.autoUpdate = true;
    const t0 = this.work ? performance.now() : 0;
    if (bloomOn()) {
      if (sz.x !== s.size[0] || sz.y !== s.size[1] || ratio !== s.size[2]) {
        s.size = [sz.x, sz.y, ratio];
        s.composer.setPixelRatio(ratio);
        s.composer.setSize(sz.x, sz.y);
      }
      r.autoClear = true;
      for (let i = 0; i < this.repeat; i++) s.composer.render(dt);
    } else {
      r.autoClear = true;
      for (let i = 0; i < this.repeat; i++) r.render(s.scene, s.cam);
    }
    // diagnostics: the draw's own cost, GPU included (finish waits for it)
    if (this.work) { r.getContext().finish(); this.work.push(performance.now() - t0); }
  }

  // Diagnostics (window.__gfx.costs()): what each ladder step saves, from
  // full quality: the median time to draw a frame and wait for the GPU to
  // finish it (gl.finish), which shows costs the display's refresh hides.
  async costs(repeat = 1) {
    if (this.active) return null;
    this.active = true;
    this.cancelled = false;
    const before = Object.fromEntries(KEYS.map((k) => [k, settings[k]]));
    const out = {};
    try {
      this.repeat = repeat;
      const variants = [['full', {}], ...LADDER.map((s) => [`${s.key}=${fmt(s.value)}`, { [s.key]: s.value }])];
      for (const [name, change] of variants) {
        if (this.apply({ ...TOP, renderCap: 0, ...change })) await this.buildStage();
        await this.sleep(WARM_MS);
        this.work = [];
        await this.sleep(1500);
        const w = stats(this.work);
        this.work = null;
        out[name] = +(w.median / repeat).toFixed(2);
      }
    } finally {
      this.repeat = 1;
      this.disposeStage();
      Object.assign(settings, before);
      this.renderer.setPixelRatio(menuRatio(settings.renderRes));
      this.active = false;
    }
    return out;
  }

  // record rAF intervals for ms (after a warm-up); resolves with stats
  async measure(ms) {
    await this.sleep(WARM_MS);
    this.rec = [];
    await this.sleep(ms);
    const st = stats(this.rec);
    this.rec = null;
    return st;
  }
  sleep(ms) {
    return new Promise((res, rej) => {
      const t0 = performance.now();
      const tick = () => {
        if (this.cancelled) { rej(new Error('cancelled')); return; }
        if (performance.now() - t0 >= ms) res(); else setTimeout(tick, 50);
      };
      tick();
    });
  }

  // the display's refresh rate from the rAF cadence (nothing drawn)
  async refresh() {
    this.rec = [];
    await this.sleep(700);
    const st = stats(this.rec);
    this.rec = null;
    const hz = st.median ? 1000 / st.median : 60;
    return [60, 75, 90, 100, 120, 144, 165, 240, 360].reduce((a, b) => (Math.abs(b - hz) < Math.abs(a - hz) ? b : a));
  }

  apply(cfg) {
    const rebuild = REBUILD.some((k) => settings[k] !== cfg[k]);
    Object.assign(settings, cfg);
    return rebuild || !this.stage;
  }

  // ---------------------------------------------------------------- run
  async run() {
    if (this.active) return;
    this.active = true;
    this.cancelled = false;
    this.before = Object.fromEntries(KEYS.map((k) => [k, settings[k]]));
    this.overlay();
    const menu = document.getElementById('menu');
    const menuWasHidden = menu?.classList.contains('hidden');
    menu?.classList.add('hidden');
    let result = null;
    try {
      this.say('Measuring the display…', 0.02);
      const hz = await this.refresh();
      const want = hz >= 115 ? 120 : 60;
      this.say(`Display: ${hz} Hz. Target: ${want} fps. Loading the test arena…`, 0.05);
      // full quality, then down the ladder until the target holds
      let cfg = { ...TOP, renderCap: 0 };
      const trials = [];
      const steps = [{ cfg: { ...cfg }, label: 'Full quality' }];
      for (const s of LADDER) { cfg = { ...cfg, [s.key]: s.value }; steps.push({ cfg: { ...cfg }, label: `${s.label}: ${fmt(s.value)}` }); }
      let pick = null;
      for (let i = 0; i < steps.length; i++) {
        const st = steps[i];
        if (this.apply(st.cfg)) { this.say(`${st.label}: preparing…`, 0.08 + 0.72 * (i / steps.length)); await this.buildStage(); }
        this.say(`${st.label}: measuring…`, 0.1 + 0.72 * (i / steps.length));
        const m = await this.measure(RUN_MS);
        trials.push({ ...st, m });
        this.log.push(`${st.label}: median ${m.median.toFixed(2)} ms, p95 ${m.p95.toFixed(2)}, p99 ${m.p99.toFixed(2)} (${m.fps.toFixed(0)} fps)`);
        if (holds(m, want)) { pick = { ...st, m, fps: want }; break; }
      }
      // nothing held 120: the best look that holds 60
      if (!pick && want > 60) {
        const ok = trials.find((t) => holds(t.m, 60));
        if (ok) pick = { ...ok, fps: 60 };
      }
      if (!pick) pick = { ...trials[trials.length - 1], fps: 60, short: true };
      // confirm with a longer run
      const final = { ...pick.cfg };
      // a machine that keeps up with the display needs no cap; one that
      // only holds 60 on a faster display is steadier capped at 60
      final.renderCap = pick.fps < hz && hz > 65 ? pick.fps : 0;
      // resolution: 'auto' (starts at 1080p, lowers itself only when frames
      // run late, climbs to native with headroom) when native holds
      if (final.renderRes === 'native') final.renderRes = 'auto';
      if (this.apply({ ...pick.cfg })) await this.buildStage();
      this.say('Confirming…', 0.88);
      const conf = await this.measure(CONFIRM_MS);
      Object.assign(settings, final);
      result = { hz, want, pick, final, conf, trials };
      this.log.push(`confirm: median ${conf.median.toFixed(2)} ms, p95 ${conf.p95.toFixed(2)}, p99 ${conf.p99.toFixed(2)}`);
    } catch (err) {
      if (err?.message !== 'cancelled') console.warn('graphics test', err);
      Object.assign(settings, this.before);
    } finally {
      this.disposeStage();
      this.renderer.setPixelRatio(menuRatio(settings.renderRes));
      PERF.fast = settings.quality === 'fast';
      PERF.lights = settings.lights;
      if (!menuWasHidden) menu?.classList.remove('hidden');
      this.active = false;
    }
    this.result = result;
    if (result) this.summary(result); else { this.el?.remove(); this.onEnd?.(null); }
    return result;
  }

  summary({ hz, want, pick, final, conf }) {
    const changed = KEYS.filter((k) => String(this.before[k] ?? '') !== String(final[k] ?? ''));
    const label = (k) => ({ envFx: 'Environmental effects', relief: 'Surface relief', lights: 'Dynamic lights', fur: 'Fur', bloom: 'Glow & light rays', renderRes: 'Resolution', quality: 'Graphics', renderCap: 'Render cap' })[k] || k;
    const v = (k, x) => (k === 'renderCap' ? (x ? String(x) : 'match display') : k === 'renderRes' ? (x === 'auto' ? 'auto' : x === 'auto125' ? 'auto (125 fps)' : x === 'native' ? 'native' : x + 'p') : fmt(x));
    const rows = changed.length
      ? changed.map((k) => `<tr><td>${label(k)}</td><td style="opacity:.6">${v(k, this.before[k])}</td><td>→</td><td><b>${v(k, final[k])}</b></td></tr>`).join('')
      : '<tr><td colspan="4">Nothing to change: full quality holds the target.</td></tr>';
    const fps = Math.min(hz, conf.fps);
    const reached = holds(conf, pick.fps);
    const b = this.el.querySelector('[data-el=body]');
    this.say(`${Math.round(fps)} fps (median; 1% of frames slower than ${(1000 / conf.p99).toFixed(0)} fps) on a ${hz} Hz display. Target ${pick.fps} fps${reached ? ' held' : pick.short ? ': not reached even at the lowest settings' : ''}.`, 1);
    b.innerHTML = `<table style="margin:10px 0;border-spacing:10px 2px;font-size:13px">${rows}</table>`
      + `<p style="margin:4px 0 10px;font-size:12px;opacity:.7">Graphics preset and dynamic lights apply from the next match. Physics stays at com_maxfps ${settings.maxfps}${settings.maxfps === 125 ? ' (what trick jumps need; it costs very little)' : ''}.${want === 120 && pick.fps === 60 ? ' 120 fps was out of reach, so rendering is capped at a steady 60.' : ''}</p>`
      + '<div style="display:flex;gap:10px;justify-content:flex-end"><button class="btn small" data-act="revert">Revert</button><button class="btn cta small" data-act="keep">Keep</button></div>';
    this.el.querySelector('[data-act=cancel]').remove();
    b.querySelector('[data-act=keep]').onclick = () => { settings.gfxTested = true; saveSettings(); this.el.remove(); this.onEnd?.(true); };
    b.querySelector('[data-act=revert]').onclick = () => { Object.assign(settings, this.before); settings.gfxTested = true; saveSettings(); this.el.remove(); this.onEnd?.(false); };
  }
}

// A one-line offer in the menu, the first time only (never runs by itself)
export function offerTest(run) {
  if (settings.gfxTested || settings.gfxOffered) return;
  settings.gfxOffered = true;
  saveSettings();
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:40;display:flex;gap:10px;align-items:center;padding:8px 10px 8px 16px;border-radius:9px;background:rgba(14,10,8,.82);border:1px solid rgba(255,160,90,.3);color:#f3e6d8;font:500 13px/1.3 "Chakra Petch",system-ui,sans-serif;max-width:calc(100vw - 32px)';
  el.innerHTML = '<span>Tune the graphics for this machine? (about 20 s)</span><button class="btn small cta" data-a="go">Test graphics</button><button class="btn small" data-a="no">No thanks</button>';
  el.querySelector('[data-a=go]').onclick = () => { el.remove(); run(); };
  el.querySelector('[data-a=no]').onclick = () => el.remove();
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 20000);
}
