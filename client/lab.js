// Movement Lab: strafe jumping to practise, offline. An endless grid floor
// (the explainer video's, client/strafe.html) that follows you, your own
// beast run by the real Pmove at 125 fps (shared/labmath.js LabSim), first
// or third person, VQ3 or ProMode, and the teaching overlays: the orange
// velocity and blue wish-direction arrows at your feet with the green
// "ideal zone" arc, a top-down compass, PM_Accelerate's numbers for the
// frame, a speedometer and speed graph, hop timing ("PERFECT: same frame" /
// "late by N frames"), the keys you hold, a trail coloured by speed, a
// live coach, a five-step tutorial and practice props (ramp, gaps, jump
// pad, speed gate). No server, no room, no bots: it opens instantly from
// the menu (main.js) and draws through the menu's renderer.
import * as THREE from 'three';
import { CollisionWorld, boxBrush, rampBrush } from '/shared/collision.js';
import { ENTITYNUM_NONE, AngleVectors, DEFAULT_SPEED, pm_friction, cpm_pm_friction } from '/shared/pmove.js';
import { LabSim, HopTracker, RunTracker, Coach, TutorialJudge, TUTORIAL, demoInput, LAB_MSEC, LAB_DT } from '/shared/labmath.js';
import { AnimalModel, FUR } from './render/models.js';
import { makeComposer, padLights, bloomOn } from './warmup.js';
import { updateMaterials } from './render/materials.js';
import { settings } from './settings.js';
import { lookSensitivity } from './weaponsens.js';
import { PERF, resRatio, menuRatio } from './perf.js';
import { esc } from './ui/dom.js';

const D2R = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const C = { vel: '#ff8a3d', wish: '#4fd1ff', add: '#6dff8a', cap: '#ffd166', bad: '#ff6a4d', dim: 'rgba(230,236,255,.72)', ink: 'rgba(8,11,18,.78)' };
const ARROW_K_TP = 0.3; // world units per ups for the arrows at the feet (third person)
const ARROW_K_FP = 0.55; // (first person: longer, so they reach into view)
const RECENTRE = 16384; // keep the numbers small: shift everything back near 0 past this
const STORE = 'bw.lab';
const BEST = 'bw.labBest';
const OVERLAYS = [
  ['arrows', 'Arrows at your feet'], ['compass', 'Compass'], ['maths', 'PM_Accelerate maths'], ['speed', 'Speedometer'],
  ['graph', 'Speed graph'], ['hops', 'Hop timing'], ['keys', 'Keys'], ['trail', 'Trail (by speed)'], ['coach', 'Coach'], ['tutorial', 'Tutorial'],
];
const MOVE_ACTIONS = ['forward', 'back', 'left', 'right', 'jump', 'crouch'];
const load = (k, d) => { try { return { ...d, ...JSON.parse(localStorage.getItem(k) || '{}') }; } catch { return { ...d }; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

// speed -> trail colour: blue at a walk, green at the cap, yellow, orange, red past 1000
function speedColor(v, out) {
  const stops = [[0, [0.3, 0.55, 1]], [320, [0.42, 1, 0.54]], [500, [1, 0.85, 0.35]], [750, [1, 0.54, 0.24]], [1000, [1, 0.25, 0.3]]];
  let i = 1;
  while (i < stops.length - 1 && v > stops[i][0]) i++;
  const [a, ca] = stops[i - 1], [b, cb] = stops[i];
  const k = clamp((v - a) / (b - a), 0, 1);
  for (let j = 0; j < 3; j++) out[j] = ca[j] + (cb[j] - ca[j]) * k;
  return out;
}

// empty a group, freeing its geometry
function clearGroup(g) {
  g.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); });
  g.clear();
}

// a flat arrow lying on the floor (x along the arrow), drawn over it
function makeArrow(color, width, opacity = 0.95) {
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false, fog: false, side: THREE.DoubleSide });
  mat.color.multiplyScalar(1.12); // a touch over: the bloom gives it a glow
  const shaft = new THREE.Mesh(new THREE.PlaneGeometry(1, width).translate(0.5, 0, 0), mat);
  const hw = width * 2, hl = width * 3.4;
  const shape = new THREE.Shape();
  shape.moveTo(0, -hw); shape.lineTo(hl, 0); shape.lineTo(0, hw); shape.closePath();
  const head = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat);
  shaft.renderOrder = head.renderOrder = 6;
  const g = new THREE.Group();
  g.add(shaft, head);
  g.place = (x, y, z, yaw, len) => {
    g.visible = len > 2;
    if (!g.visible) return;
    const h = Math.min(hl, len * 0.45);
    shaft.scale.x = Math.max(0.01, len - h);
    head.position.x = len - h;
    head.scale.setScalar(h / hl);
    g.position.set(x, y, z);
    g.rotation.z = yaw;
  };
  return g;
}

// the green zone: a ring around the feet, coloured by the angle off the velocity
function makeZone() {
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uVel: { value: 0 }, uLo: { value: 0 }, uHi: { value: 0 }, uBest: { value: 0 }, uMin: { value: 0 }, uSide: { value: 1 }, uR0: { value: 80 }, uR1: { value: 112 }, uAlpha: { value: 1 } },
    vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform float uVel, uLo, uHi, uBest, uMin, uSide, uR0, uR1, uAlpha;
      varying vec2 vP;
      void main() {
        float r = length(vP);
        if (r < uR0 || r > uR1) discard;
        float d = atan(vP.y, vP.x) - uVel;
        float a = degrees(atan(sin(d), cos(d))) * uSide; // + on the strafe side
        float edge = smoothstep(uR0, uR0 + 2.0, r) * (1.0 - smoothstep(uR1 - 2.0, uR1, r));
        vec4 c = vec4(0.0);
        // no gain under uMin (the projection is over the cap): a short red lead-in
        if (a >= 0.0 && a < uMin) c = vec4(1.0, 0.3, 0.25, 0.45 * smoothstep(uMin - 20.0, uMin, a));
        if (a > uHi && a < uHi + 25.0) c = vec4(1.0, 1.0, 1.0, 0.16 * (1.0 - (a - uHi) / 25.0)); // less and less
        if (a >= uLo && a <= uHi) c = vec4(0.43, 1.0, 0.54, 0.7);          // the green zone
        if (-a >= uLo && -a <= uHi) c = vec4(0.43, 1.0, 0.54, 0.16);       // (the other side, for the next turn)
        if (abs(a - uBest) * r * 0.01745 < 1.4) c = vec4(1.0, 0.85, 0.4, 1.0); // the best angle
        gl_FragColor = vec4(c.rgb * 1.3, c.a * edge * uAlpha);
      }`,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), mat);
  m.renderOrder = 5;
  return m;
}

export class MovementLab {
  constructor({ renderer, input, audio, track = () => {}, onExit = () => {} }) {
    this.renderer = renderer;
    this.input = input;
    this.audio = audio;
    this.track = track;
    this.onExit = onExit;
    this.active = false;
    this.built = false;
    this.opts = load(STORE, { view: 'first', promode: false, autohop: !!settings.autohop, tutorialStep: 0, overlays: Object.fromEntries(OVERLAYS.map(([k]) => [k, true])) });
    this.opts.overlays = { ...Object.fromEntries(OVERLAYS.map(([k]) => [k, true])), ...this.opts.overlays };
    this.best = load(BEST, { vq3: { speed: 0, gate: 0 }, cpm: { speed: 0, gate: 0 } });
    window.__lab = this; // debugging / test hook
  }

  // ---------------------------------------------------------------- scene
  build() {
    if (this.built) return;
    this.built = true;
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0f16);
    scene.fog = new THREE.Fog(0x0b0f16, 2600, 9000);
    const cam = this.camera = new THREE.PerspectiveCamera(70, 1, 2, 12000);
    cam.up.set(0, 0, 1);
    scene.add(new THREE.HemisphereLight(0xb8c8ff, 0x2a2018, 1.25));
    const sun = this.sun = new THREE.DirectionalLight(0xffe2c0, 2.2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.8;
    Object.assign(sun.shadow.camera, { left: -500, right: 500, top: 500, bottom: -500, near: 10, far: 4000 });
    scene.add(sun, sun.target);
    // the floor: the explainer's grid, one tile = 512 units with 64-unit
    // lines; it follows you in whole tiles, so it never ends
    const c = document.createElement('canvas'); c.width = c.height = 1024;
    const g = c.getContext('2d');
    g.fillStyle = '#1b2230'; g.fillRect(0, 0, 1024, 1024);
    g.strokeStyle = 'rgba(140,170,220,.16)'; g.lineWidth = 2;
    for (let i = 0; i <= 8; i++) { g.beginPath(); g.moveTo(i * 128, 0); g.lineTo(i * 128, 1024); g.stroke(); g.beginPath(); g.moveTo(0, i * 128); g.lineTo(1024, i * 128); g.stroke(); }
    g.strokeStyle = 'rgba(255,170,90,.38)'; g.lineWidth = 5;
    g.strokeRect(0, 0, 1024, 1024);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(40, 40);
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    tex.colorSpace = THREE.SRGBColorSpace;
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(20480, 20480), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, metalness: 0 }));
    this.floor.receiveShadow = true;
    scene.add(this.floor);
    // overlays in the world
    this.arrows = {
      vel: makeArrow(C.vel, 3.2), wish: makeArrow(C.wish, 2.6), proj: makeArrow('#ffffff', 1.4, 0.75), push: makeArrow(C.add, 2.2),
    };
    this.zone = makeZone();
    this.overlay3d = new THREE.Group();
    this.overlay3d.add(this.zone, ...Object.values(this.arrows));
    scene.add(this.overlay3d);
    // the trail
    this.trailMax = 2400;
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.trailMax * 3), 3).setUsage(THREE.DynamicDrawUsage));
    tg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.trailMax * 3), 3).setUsage(THREE.DynamicDrawUsage));
    tg.setDrawRange(0, 0);
    this.trail = new THREE.Line(tg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, toneMapped: false, fog: true }));
    this.trail.frustumCulled = false;
    this.trailN = 0;
    scene.add(this.trail);
    this.propGroup = new THREE.Group();
    scene.add(this.propGroup);
    padLights(scene);
    this.composer = makeComposer(this.renderer, scene, cam);
    this.composer.bloom.strength = 0.22;
    this.composerSize = [0, 0, 0];
    this.floorBrush = boxBrush([-262144, -262144, -64], [262144, 262144, 0]);
    this.props = [];
    this.world = new CollisionWorld([this.floorBrush]);
    this.sim = new LabSim({ world: this.world });
    this.buildDom();
  }

  // ---------------------------------------------------------------- DOM
  buildDom() {
    const root = this.el = document.createElement('div');
    root.id = 'lab';
    root.className = 'lab hidden';
    root.innerHTML = `
      <canvas class="lab-hud"></canvas>
      <div class="lab-xhair"></div>
      <div class="lab-coach hidden" aria-live="polite"></div>
      <div class="lab-tut hidden"></div>
      <div class="lab-summary hidden"></div>
      <div class="lab-legend"></div>
      <div class="lab-pause hidden">
        <div class="panel lab-panel" role="dialog" aria-modal="true" aria-labelledby="lab-title">
          <div class="panel-head"><h2 id="lab-title">Movement Lab</h2><div class="lab-sub">Strafe jumping on an endless floor · the real Quake 3 movement code, offline</div></div>
          <div class="lab-cols">
            <div>
              <div class="lbl">View</div>
              <div class="lab-seg" data-opt="view"><button data-v="first">First person</button><button data-v="third">Third person</button></div>
              <div class="lbl">Physics</div>
              <div class="lab-seg" data-opt="promode"><button data-v="0">VQ3</button><button data-v="1">ProMode (CPM)</button></div>
              <label class="switch lab-autohop"><input type="checkbox" data-opt="autohop"><span class="knob"></span>Auto-hop: hold jump to hop on every landing (a held jump key also lowers your air push)</label>
              <div class="lbl">Practice props <small>spawned in front of you</small></div>
              <div class="lab-props">
                <button class="btn small" data-prop="ramp">Ramp</button>
                <button class="btn small" data-prop="gaps">Gap run</button>
                <button class="btn small" data-prop="pad">Jump pad</button>
                <button class="btn small" data-prop="gate">Speed gate</button>
                <button class="btn small ghost" data-prop="clear">Clear</button>
              </div>
              <div class="lab-props">
                <button class="btn small" data-act="reset">Reset position (R)</button>
                <button class="btn small" data-act="demo">Watch a demo (G)</button>
                <button class="btn small" data-act="tutorial">Restart tutorial</button>
              </div>
            </div>
            <div>
              <div class="lbl">Overlays</div>
              <div class="lab-overlays">${OVERLAYS.map(([k, l]) => `<label class="switch"><input type="checkbox" data-ov="${k}"><span class="knob"></span>${esc(l)}</label>`).join('')}</div>
              <div class="lbl">Your bests</div>
              <div class="lab-bests"></div>
              <div class="lab-lastrun"></div>
            </div>
          </div>
          <p class="hint lab-keys-hint">V view · B physics · R reset · G demo · T tutorial · Esc here, Esc again to leave</p>
          <div class="btn-row">
            <button class="btn ghost danger" data-act="leave">Leave lab</button>
            <button class="btn cta" data-act="resume">Click to play</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(root);
    const $ = (s) => root.querySelector(s);
    this.hud = $('.lab-hud');
    this.ctx = this.hud.getContext('2d');
    this.coachEl = $('.lab-coach');
    this.tutEl = $('.lab-tut');
    this.summaryEl = $('.lab-summary');
    this.pauseEl = $('.lab-pause');
    this.legendEl = $('.lab-legend');
    this.xhair = $('.lab-xhair');
    root.querySelectorAll('.lab-seg').forEach((seg) => seg.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (seg.dataset.opt === 'view') this.setView(b.dataset.v);
      else this.setPhysics(b.dataset.v === '1');
    }));
    $('[data-opt=autohop]').onchange = (e) => { this.opts.autohop = e.target.checked; this.sim.autohop = this.opts.autohop; this.saveOpts(); };
    root.querySelectorAll('[data-ov]').forEach((i) => { i.onchange = () => { this.opts.overlays[i.dataset.ov] = i.checked; this.saveOpts(); this.applyOverlays(); }; });
    root.querySelectorAll('[data-prop]').forEach((b) => { b.onclick = () => { this.spawnProp(b.dataset.prop); this.resume(); }; });
    $('[data-act=reset]').onclick = () => { this.resetPlayer(); this.resume(); };
    $('[data-act=demo]').onclick = () => { this.startDemo(); this.resume(); };
    $('[data-act=tutorial]').onclick = () => { this.restartTutorial(); this.resume(); };
    $('[data-act=leave]').onclick = () => this.leave();
    $('[data-act=resume]').onclick = () => this.resume();
    this.onKey = (e) => this.key(e);
    this.onCanvasClick = () => { if (this.active && !this.input.locked) this.resume(); };
  }

  syncPanel() {
    const r = this.el;
    r.querySelectorAll('.lab-seg[data-opt=view] button').forEach((b) => b.classList.toggle('on', b.dataset.v === this.opts.view));
    r.querySelectorAll('.lab-seg[data-opt=promode] button').forEach((b) => b.classList.toggle('on', (b.dataset.v === '1') === !!this.opts.promode));
    r.querySelector('[data-opt=autohop]').checked = !!this.opts.autohop;
    r.querySelectorAll('[data-ov]').forEach((i) => { i.checked = !!this.opts.overlays[i.dataset.ov]; });
    const b = (k) => this.best[k];
    const gate = (s) => (s ? `${s.toFixed(2)} s` : '—');
    r.querySelector('.lab-bests').innerHTML = `
      <div class="lab-best-row"><span>VQ3</span><b>${Math.round(b('vq3').speed) || '—'}</b><small>ups</small><span>gate</span><b>${gate(b('vq3').gate)}</b></div>
      <div class="lab-best-row"><span>ProMode</span><b>${Math.round(b('cpm').speed) || '—'}</b><small>ups</small><span>gate</span><b>${gate(b('cpm').gate)}</b></div>
      <div class="lab-best-row session"><span>This session</span><b>${Math.round(this.sessionBest) || '—'}</b><small>ups</small></div>`;
    r.querySelector('.lab-lastrun').innerHTML = this.runs.last ? `<div class="lbl">Last run</div>${this.summaryHtml(this.runs.last)}` : '';
  }
  saveOpts() { save(STORE, this.opts); }
  applyOverlays() {
    const o = this.opts.overlays;
    this.tutEl.classList.toggle('hidden', !o.tutorial || this.tutorial.done);
    if (!o.coach) this.coachEl.classList.add('hidden');
    this.trail.visible = !!o.trail;
  }

  // ---------------------------------------------------------------- open / close
  open(appearance) {
    this.build();
    if (this.active) return;
    this.active = true;
    const key = JSON.stringify(appearance);
    if (this.modelKey !== key) {
      if (this.model) { this.scene.remove(this.model.root); this.model.dispose(); }
      this.model = new AnimalModel(appearance);
      this.model.setFurShells(FUR.enabled ? 5 : 0);
      this.model.root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      this.scene.add(this.model.root);
      this.modelKey = key;
    }
    PERF.fast = settings.quality === 'fast';
    this.renderer.setPixelRatio(resRatio(settings.renderRes));
    this.composerSize = [0, 0, 0];
    this.sim.promode = !!this.opts.promode;
    this.sim.autohop = !!this.opts.autohop;
    this.hops = new HopTracker();
    this.runs = new RunTracker();
    this.coach = new Coach({ promode: this.sim.promode });
    this.tutorial = new TutorialJudge();
    this.tutorial.step = clamp(this.opts.tutorialStep | 0, 0, TUTORIAL.length);
    this.sessionBest = 0;
    this.graph = new Float32Array(1250); this.graphI = 0; this.graphN = 0;
    this.feedback = null; this.lastFrame = null; this.lastHopGain = null; this.hopStart = 0;
    this.demo = null; this.gateRun = null;
    this.t0 = performance.now();
    this.acc = 0; this.last = null; this.turn = 0;
    this.viewAngles = [0, 0];
    this.resetPlayer(true);
    this.el.classList.remove('hidden');
    this.input.enabled = true;
    document.addEventListener('keydown', this.onKey, true);
    this.renderer.domElement.addEventListener('click', this.onCanvasClick);
    this.applyOverlays();
    this.renderTutorial();
    this.legend();
    this.showPause(!this.input.locked);
    this.input.lock();
    this.track('lab-open', { physics: this.sim.promode ? 'cpm' : 'vq3', view: this.opts.view });
  }
  close() {
    if (!this.active) return;
    this.active = false;
    this.input.enabled = false;
    this.input.unlock();
    document.removeEventListener('keydown', this.onKey, true);
    this.renderer.domElement.removeEventListener('click', this.onCanvasClick);
    this.el.classList.add('hidden');
    this.renderer.setPixelRatio(menuRatio(settings.renderRes));
    this.track('lab-close', {
      minutes: Math.round((performance.now() - this.t0) / 60000), best: Math.round(this.sessionBest),
      physics: this.sim.promode ? 'cpm' : 'vq3', tutorial: this.tutorial.step,
    });
  }
  leave() { this.onExit(); }
  resume() { this.audio?.unlock?.(); this.input.lock(); }
  showPause(on) {
    this.pauseEl.classList.toggle('hidden', !on);
    this.legendEl.classList.toggle('hidden', on);
    if (on) { this.syncPanel(); this.unlockedAt = performance.now(); }
  }
  // pointer lock gained / lost (main.js forwards Input.onLockChange)
  onLock(locked) { if (this.active) this.showPause(!locked); }

  key(e) {
    if (!this.active || this.input.capture) return;
    if (e.code === 'Escape') {
      // Esc releases the mouse (the browser); Esc again on the panel leaves
      if (!this.input.locked && performance.now() - (this.unlockedAt || 0) > 250) { e.preventDefault(); e.stopPropagation(); this.leave(); }
      return;
    }
    if (!this.input.locked || e.repeat) return;
    if (MOVE_ACTIONS.some((a) => settings.binds[a]?.includes(e.code))) return; // movement keys win
    const k = e.code;
    if (k === 'KeyV' || k === 'F5') { e.preventDefault(); this.setView(this.opts.view === 'first' ? 'third' : 'first'); } else if (k === 'KeyB') this.setPhysics(!this.opts.promode);
    else if (k === 'KeyR') this.resetPlayer();
    else if (k === 'KeyG') this.startDemo();
    else if (k === 'KeyT') { this.opts.overlays.tutorial = !this.opts.overlays.tutorial; this.saveOpts(); this.applyOverlays(); this.renderTutorial(); }
  }
  setView(v) { this.opts.view = v === 'third' ? 'third' : 'first'; this.saveOpts(); this.syncPanel(); this.legend(); }
  setPhysics(promode) {
    this.opts.promode = !!promode; this.saveOpts();
    this.sim.promode = this.opts.promode;
    this.coach.promode = this.opts.promode;
    this.syncPanel(); this.legend();
    this.say(promode ? 'ProMode: air control on W, sharp turns on A/D alone, ramp jumps' : 'VQ3: the classic Quake 3 movement', 'info');
  }
  legend() {
    this.legendEl.innerHTML = `<b>${this.opts.promode ? 'ProMode' : 'VQ3'}</b> · ${this.opts.view === 'first' ? '1st' : '3rd'} person · V view · B physics · R reset · G demo · T tutorial · Esc menu`;
  }

  // back to a standstill where you are (props stay); `fresh`: at the origin, no props
  resetPlayer(fresh = false) {
    const ps = this.sim.ps;
    const yaw = this.viewAngles?.[1] ?? 0;
    const at = fresh ? [0, 0, 24.125] : [ps.origin[0], ps.origin[1], 24.125];
    if (!fresh && this.world.trace(at, at, ps.mins, ps.maxs).startsolid) { at[0] -= 1024; } // (not inside a prop)
    this.sim.reset(at, yaw);
    this.viewAngles = [0, yaw];
    this.prevOrigin = [...at];
    this.hops?.reset();
    this.clearTrail();
    if (fresh) {
      for (const p of this.props) this.dropProp(p);
      this.props = [];
      this.rebuildWorld();
    }
    this.demo = null;
    this.gateRun = null;
  }
  clearTrail() { if (this.trail) { this.trailN = 0; this.trail.geometry.setDrawRange(0, 0); } }
  startDemo() {
    this.demo = { st: { yaw: this.viewAngles[1] }, t: 0 };
    this.say('Demo: the ideal angle, a jump on every landing. Press any movement key to take over', 'info');
  }
  restartTutorial() {
    this.tutorial = new TutorialJudge();
    this.opts.tutorialStep = 0; this.opts.overlays.tutorial = true; this.saveOpts();
    this.applyOverlays(); this.renderTutorial();
  }

  // ---------------------------------------------------------------- props
  // Each prop is axis-aligned along the heading nearest your view, in front of you.
  spawnProp(kind) {
    if (kind === 'clear') { for (const p of this.props) this.dropProp(p); this.props = []; this.rebuildWorld(); return; }
    const o = this.sim.ps.origin;
    const q = Math.round(((this.viewAngles[1] % 360) + 360) % 360 / 90) % 4; // 0 +x, 1 +y, 2 -x, 3 -y
    const p = { kind, q, at: [Math.round(o[0]), Math.round(o[1]), 0], group: new THREE.Group() };
    // not on top of another prop: step sideways until it's clear
    const side = [[0, 1], [-1, 0], [0, -1], [1, 0]][q];
    const base = [...p.at];
    for (let i = 0; i < 9; i++) {
      const k = [0, 1, -1, 2, -2, 3, -3, 4, -4][i] * 640;
      p.at = [base[0] + side[0] * k, base[1] + side[1] * k, 0];
      this.buildProp(p);
      if (i === 8 || !this.props.some((o2) => this.overlaps(p, o2))) break;
      clearGroup(p.group);
    }
    this.props.push(p);
    this.propGroup.add(p.group);
    this.rebuildWorld();
    if (kind === 'gate') this.say('Run through both gates: the time and your speed at the finish are measured', 'info');
    if (kind === 'ramp' && !this.opts.promode) this.say('Ramp jumps launch higher in ProMode (B): the climb is kept and the jump added on top', 'info');
  }
  dropProp(p) { this.propGroup.remove(p.group); clearGroup(p.group); }
  // local (forward, left, up) box -> world box for heading q
  box(p, f0, f1, l0, l1, z0, z1) {
    const [x, y] = p.at;
    const map = [(f, l) => [x + f, y + l], (f, l) => [x - l, y + f], (f, l) => [x - f, y - l], (f, l) => [x + l, y - f]][p.q];
    const a = map(f0, l0), b = map(f1, l1);
    return { min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), z0], max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), z1] };
  }
  buildProp(p) {
    const mat = (c, side = THREE.FrontSide) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, flatShading: true, side, shadowSide: THREE.BackSide });
    const edgeMat = new THREE.LineBasicMaterial({ color: 0xffaa5a, transparent: true, opacity: 0.55, toneMapped: false });
    const edges = (m) => { const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 20), edgeMat); m.add(e); };
    const solid = (b, color = 0x6a7c9e) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]), mat(color));
      m.position.set((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
      m.castShadow = m.receiveShadow = true;
      edges(m);
      p.group.add(m);
    };
    p.brushes = []; p.pads = []; p.gates = [];
    const dirs = ['+x', '+y', '-x', '-y'];
    const fwd = [[1, 0], [0, 1], [-1, 0], [0, -1]][p.q];
    if (p.kind === 'ramp') {
      // the explainer's ramp: 320 long, 120 high, then a deck to jump from
      const b = this.box(p, 400, 720, -200, 200, 0, 120);
      p.brushes.push(rampBrush(b.min, b.max, dirs[p.q]));
      const g = new THREE.BufferGeometry();
      // a wedge: low edge at f=400, high at f=720
      const lo = this.box(p, 400, 400, -200, 200, 0, 0), hi = this.box(p, 720, 720, -200, 200, 0, 0);
      const L = (bx, s) => (s > 0 ? [bx.max[0], bx.max[1]] : [bx.min[0], bx.min[1]]);
      // corners: the low edge pair, the high edge pair (bottom and top)
      const lo1 = L(lo, 1), lo2 = L(lo, -1), hi1 = L(hi, 1), hi2 = L(hi, -1);
      const P = [[...lo1, 0], [...lo2, 0], [...hi1, 0], [...hi2, 0], [...hi1, 120], [...hi2, 120]];
      g.setAttribute('position', new THREE.Float32BufferAttribute(P.flat(), 3));
      g.setIndex([0, 4, 2, 0, 1, 4, 1, 5, 4, 1, 3, 5, 2, 4, 5, 2, 5, 3, 0, 2, 3, 0, 3, 1]);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat(0x6a7c9e, THREE.DoubleSide));
      m.castShadow = m.receiveShadow = true;
      edges(m);
      p.group.add(m);
      const deck = this.box(p, 720, 980, -200, 200, 0, 120);
      p.brushes.push(boxBrush(deck.min, deck.max));
      solid(deck);
    } else if (p.kind === 'gaps') {
      // platforms with growing gaps: 160, 224, 288, 352, 416
      let f = 420;
      for (let i = 0; i < 6; i++) {
        const b = this.box(p, f, f + 192, -128, 128, 0, 48);
        p.brushes.push(boxBrush(b.min, b.max));
        solid(b, i % 2 ? 0x7d8fb2 : 0x6a7c9e);
        f += 192 + 160 + i * 64;
      }
    } else if (p.kind === 'pad') {
      const b = this.box(p, 420, 500, -40, 40, 0, 6);
      p.brushes.push(boxBrush(b.min, b.max));
      const trig = this.box(p, 420, 500, -40, 40, 6, 30);
      p.pads.push({ min: trig.min, max: trig.max, velocity: [fwd[0] * 420, fwd[1] * 420, 720] });
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(40, 44, 6, 24).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x2b3448, emissive: 0x2bd1ff, emissiveIntensity: 0.6 }));
      disc.position.set((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, 3);
      p.group.add(disc);
    } else if (p.kind === 'gate') {
      // two gates 3000 apart; posts, a beam; no collision
      for (const [f, color, name] of [[400, 0x4fd1ff, 'start'], [3400, 0xffd166, 'finish']]) {
        for (const l of [-256, 256]) {
          const post = this.box(p, f - 6, f + 6, l - 6, l + 6, 0, 180);
          const m = new THREE.Mesh(new THREE.BoxGeometry(post.max[0] - post.min[0], post.max[1] - post.min[1], 180), new THREE.MeshBasicMaterial({ color, toneMapped: false }));
          m.position.set((post.min[0] + post.max[0]) / 2, (post.min[1] + post.max[1]) / 2, 90);
          p.group.add(m);
        }
        const beam = this.box(p, f - 4, f + 4, -256, 256, 172, 180);
        const m = new THREE.Mesh(new THREE.BoxGeometry(beam.max[0] - beam.min[0], beam.max[1] - beam.min[1], 8), new THREE.MeshBasicMaterial({ color, toneMapped: false }));
        m.position.set((beam.min[0] + beam.max[0]) / 2, (beam.min[1] + beam.max[1]) / 2, 176);
        p.group.add(m);
        const line = this.box(p, f - 3, f + 3, -256, 256, 0, 0.6);
        const lm = new THREE.Mesh(new THREE.PlaneGeometry(line.max[0] - line.min[0], line.max[1] - line.min[1]), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, toneMapped: false }));
        lm.position.set((line.min[0] + line.max[0]) / 2, (line.min[1] + line.max[1]) / 2, 0.7);
        p.group.add(lm);
        const c = this.box(p, f, f, 0, 0, 0, 0).min;
        p.gates.push({ name, at: c, fwd, half: 256 });
      }
    }
  }
  bounds(p) {
    const bs = [...p.brushes, ...p.gates.map((g) => ({ min: [g.at[0] - 260, g.at[1] - 260], max: [g.at[0] + 260, g.at[1] + 260] }))];
    return { min: [Math.min(...bs.map((b) => b.min[0])) - 32, Math.min(...bs.map((b) => b.min[1])) - 32], max: [Math.max(...bs.map((b) => b.max[0])) + 32, Math.max(...bs.map((b) => b.max[1])) + 32] };
  }
  overlaps(a, b) { const A = this.bounds(a), B = this.bounds(b); return A.min[0] < B.max[0] && A.max[0] > B.min[0] && A.min[1] < B.max[1] && A.max[1] > B.min[1]; }
  rebuildWorld() {
    const brushes = [this.floorBrush];
    const pads = [];
    for (const p of this.props) { brushes.push(...p.brushes); pads.push(...p.pads); }
    this.world = new CollisionWorld(brushes);
    this.sim.world = this.world;
    this.sim.pads = pads;
  }
  // far from the origin: move everything back by whole grid tiles (the
  // floor looks the same, the numbers stay small for float32 rendering)
  recentre() {
    const o = this.sim.ps.origin;
    if (Math.abs(o[0]) < RECENTRE && Math.abs(o[1]) < RECENTRE) return;
    const dx = -Math.round(o[0] / 4096) * 4096, dy = -Math.round(o[1] / 4096) * 4096;
    o[0] += dx; o[1] += dy;
    this.prevOrigin[0] += dx; this.prevOrigin[1] += dy;
    for (const p of this.props) {
      p.at[0] += dx; p.at[1] += dy;
      clearGroup(p.group);
      this.buildProp(p);
    }
    if (this.gateRun) { this.gateRun.prev[0] += dx; this.gateRun.prev[1] += dy; }
    this.rebuildWorld();
    const a = this.trail.geometry.attributes.position.array;
    for (let i = 0; i < this.trailN; i++) { a[i * 3] += dx; a[i * 3 + 1] += dy; }
    this.trail.geometry.attributes.position.needsUpdate = true;
  }

  // ---------------------------------------------------------------- physics
  physStep() {
    const input = this.input, sim = this.sim, ps = sim.ps;
    const live = input.locked;
    const [mx, my] = input.consumeMouse();
    const yaw0 = this.viewAngles[1];
    if (live) {
      const k = lookSensitivity(settings, null) * 0.022;
      this.viewAngles[1] = ((this.viewAngles[1] - mx * k) % 360 + 360) % 360;
      this.viewAngles[0] = clamp(this.viewAngles[0] + my * k * (settings.invert ? -1 : 1), -89, 89);
    }
    input.consumeActions();
    let keys = live ? Object.fromEntries(MOVE_ACTIONS.map((a) => [a, input.down(a)])) : {};
    if (this.demo) {
      if (Object.values(keys).some(Boolean) || this.demo.t > 20) this.demo = null;
      else {
        this.demo.t += LAB_DT;
        const d = demoInput(sim, this.demo.st);
        keys = d.keys;
        this.viewAngles[1] = ((d.yaw % 360) + 360) % 360;
        this.viewAngles[0] = 8;
      }
    }
    this.keys = keys;
    this.turn = this.turn * 0.85 + ((((this.viewAngles[1] - yaw0) % 360) + 540) % 360 - 180) * 0.15; // (+ = turning left)
    this.prevOrigin = [ps.origin[0], ps.origin[1], ps.origin[2]];
    const f = sim.step(keys, this.viewAngles[1], this.viewAngles[0]);
    const events = this.hops.step(f);
    // the best speed: on landing / hopping, a new personal best for this physics
    const pk = sim.promode ? 'cpm' : 'vq3';
    if (f.hAfter > this.sessionBest) this.sessionBest = f.hAfter;
    for (const e of events) {
      if (e.type === 'jump' || e.type === 'start' || e.type === 'hop') { this.audio?.play?.('jump', null); this.hopStart = f.hAfter; }
      if (e.type === 'land') { this.audio?.play?.('land', null, { hard: e.height > 60 }); this.lastHopGain = e.speed - this.hopStart; }
      if ((e.type === 'land' || e.type === 'hop') && !this.demo) {
        const top = this.runTop || 0;
        if (top > this.best[pk].speed && top > 400) { this.best[pk].speed = top; save(BEST, this.best); events.push({ type: 'best', speed: top }); }
      }
    }
    this.runTop = f.groundAfter && f.hAfter < 330 && !events.length ? 0 : Math.max(this.runTop || 0, f.hAfter);
    for (const e of events) {
      if (e.type === 'hop') this.feedback = { t: performance.now(), late: e.late, lost: e.lost, kind: 'hop' };
      if (e.type === 'land') this.feedback = { ...(this.feedback || {}), height: e.height, landT: performance.now() };
    }
    if (!this.demo) this.coach.frame(f, events);
    const summary = this.runs.step(f, events);
    if (summary && !this.demo) this.showSummary(summary);
    if (!this.demo && this.tutorial.frame(f, events)) this.tutorialPassed();
    // speed graph and trail
    this.graph[this.graphI] = f.hAfter; this.graphI = (this.graphI + 1) % this.graph.length; this.graphN = Math.min(this.graph.length, this.graphN + 1);
    this.frameN = (this.frameN || 0) + 1;
    if (this.frameN % 2 === 0 && f.hAfter > 5) this.pushTrail(f.origin, f.hAfter);
    this.gates(f);
    if (f.wish || !this.lastFrame) this.lastFrame = f;
    this.cur = f;
    this.recentre();
  }
  pushTrail(o, v) {
    const g = this.trail.geometry, pa = g.attributes.position.array, ca = g.attributes.color.array;
    if (this.trailN >= this.trailMax) {
      const half = this.trailMax / 2;
      pa.copyWithin(0, half * 3); ca.copyWithin(0, half * 3);
      this.trailN = this.trailMax - half;
    }
    const i = this.trailN++;
    pa[i * 3] = o[0]; pa[i * 3 + 1] = o[1]; pa[i * 3 + 2] = o[2] - 22;
    const c = speedColor(v, [0, 0, 0]);
    ca[i * 3] = c[0]; ca[i * 3 + 1] = c[1]; ca[i * 3 + 2] = c[2];
    g.attributes.position.needsUpdate = true; g.attributes.color.needsUpdate = true;
    g.setDrawRange(0, this.trailN);
  }
  gates(f) {
    const gates = this.props.flatMap((p) => p.gates);
    if (!gates.length) return;
    const o = f.origin, prev = this.prevOrigin;
    for (const g of gates) {
      const side = (q) => (q[0] - g.at[0]) * g.fwd[0] + (q[1] - g.at[1]) * g.fwd[1];
      const lat = Math.abs((o[0] - g.at[0]) * -g.fwd[1] + (o[1] - g.at[1]) * g.fwd[0]);
      if (side(prev) < 0 && side(o) >= 0 && lat < g.half) {
        if (g.name === 'start') { this.gateRun = { t: 0, speed: f.hAfter, prev: [...o] }; this.say(`Gate: go! ${Math.round(f.hAfter)} ups`, 'info', true); } else if (this.gateRun) {
          const t = this.gateRun.t, pk = this.sim.promode ? 'cpm' : 'vq3';
          const pb = this.best[pk].gate;
          const best = !pb || t < pb;
          if (best) { this.best[pk].gate = t; save(BEST, this.best); }
          this.say(`Finish: ${t.toFixed(2)} s · ${Math.round(f.hAfter)} ups at the line${best ? ' · new best time!' : ` · best ${pb.toFixed(2)} s`}`, best ? 'good' : 'info', true);
          this.gateRun = null;
        }
      }
    }
    if (this.gateRun) { this.gateRun.t += LAB_DT; if (this.gateRun.t > 30) this.gateRun = null; }
  }

  // ---------------------------------------------------------------- coach, tutorial, summary
  say(text, tone = 'info', force = false) {
    if (!this.opts.overlays.coach && !force) return;
    const el = this.coachEl;
    el.className = `lab-coach tone-${tone}`;
    el.textContent = text;
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(this.sayT);
    this.sayT = setTimeout(() => el.classList.remove('show'), 3400);
  }
  tutorialPassed() {
    this.opts.tutorialStep = this.tutorial.step; this.saveOpts();
    this.audio?.play?.('hitsound', null);
    if (this.tutorial.done) { this.say('Tutorial complete! Now chain it: turn, strafe, jump on the landing frame, repeat', 'good', true); this.track('lab-tutorial-done', { physics: this.sim.promode ? 'cpm' : 'vq3' }); } else this.say(`Step ${this.tutorial.step} done: ${TUTORIAL[this.tutorial.step - 1].title}`, 'good', true);
    this.renderTutorial(true);
  }
  renderTutorial(flash = false) {
    const el = this.tutEl;
    const on = this.opts.overlays.tutorial && !this.tutorial.done;
    el.classList.toggle('hidden', !on);
    if (!on) return;
    const i = this.tutorial.step, s = TUTORIAL[i];
    el.innerHTML = `<div class="lab-tut-head"><span>Tutorial ${i + 1}/${TUTORIAL.length}</span><span class="lab-dots">${TUTORIAL.map((_, j) => `<i class="${j < i ? 'done' : j === i ? 'cur' : ''}"></i>`).join('')}</span></div>
      <h3>${esc(s.title)}</h3><p>${esc(s.text)}</p><div class="lab-goal">Goal: ${esc(s.goal)}</div><div class="lab-tut-foot">T hides this</div>`;
    if (flash) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
  }
  summaryHtml(s) {
    const late = s.avgLate < 0.05 ? 'every hop on the landing frame' : `${s.avgLate.toFixed(1)} frames late on average`;
    return `<div class="lab-sum-grid">
      <div><b>${Math.round(s.top)}</b><small>top ups</small></div>
      <div><b>${s.hops}</b><small>hops</small></div>
      <div><b>${Math.round(s.perfect * 100)}%</b><small>perfect hops</small></div>
      <div><b>${Math.round(s.zone * 100)}%</b><small>air frames in the green</small></div>
      <div><b>${s.seconds.toFixed(1)} s</b><small>${Math.round(s.distance)} units</small></div>
    </div><div class="lab-sum-note">${esc(late)}</div>`;
  }
  showSummary(s) {
    const el = this.summaryEl;
    el.innerHTML = `<div class="lab-sum-title">Run summary</div>${this.summaryHtml(s)}`;
    el.classList.remove('hidden', 'show'); void el.offsetWidth; el.classList.add('show');
    clearTimeout(this.sumT);
    this.sumT = setTimeout(() => el.classList.remove('show'), 7000);
  }

  // ---------------------------------------------------------------- frame
  frame(t) {
    if (!this.active) return;
    const dt = this.last == null ? 1 / 60 : Math.min(0.1, (t - this.last) / 1000);
    this.last = t;
    this.acc += dt * 1000;
    let n = 0;
    while (this.acc >= LAB_MSEC && n++ < 15) { this.acc -= LAB_MSEC; this.physStep(); }
    if (this.acc > 100) this.acc = 0;
    // coach tips come out at their own pace
    if (this.opts.overlays.coach && !this.demo) { const tip = this.coach.next(); if (tip) this.say(tip.text, tip.tone); }
    this.render(dt);
  }

  render(dt) {
    const ps = this.sim.ps, r = this.renderer, cam = this.camera;
    // between physics frames: interpolate the drawn position
    const k = clamp(this.acc / LAB_MSEC, 0, 1);
    const o = [0, 1, 2].map((i) => this.prevOrigin[i] + (ps.origin[i] - this.prevOrigin[i]) * k);
    const onGround = ps.groundEntityNum !== ENTITYNUM_NONE;
    const fwd = [0, 0, 0];
    AngleVectors([this.viewAngles[0], this.viewAngles[1], 0], fwd, null, null);
    const eye = [o[0], o[1], o[2] + ps.viewheight];
    const third = this.opts.view === 'third';
    if (third) {
      // behind and a little above, orbiting with the mouse; kept out of props
      const want = [eye[0] - fwd[0] * 170, eye[1] - fwd[1] * 170, eye[2] - fwd[2] * 170 + 42];
      const tr = this.world.trace(eye, want, [-6, -6, -6], [6, 6, 6]);
      const p = tr.endpos;
      cam.position.set(p[0], p[1], Math.max(8, p[2]));
      cam.lookAt(eye[0] + fwd[0] * 80, eye[1] + fwd[1] * 80, eye[2] + fwd[2] * 80 + 10);
    } else {
      cam.position.set(eye[0], eye[1], eye[2]);
      cam.lookAt(eye[0] + fwd[0], eye[1] + fwd[1], eye[2] + fwd[2]);
    }
    const W = r.domElement.clientWidth, H = r.domElement.clientHeight;
    cam.aspect = W / Math.max(1, H);
    cam.fov = third ? 68 : 2 * Math.atan(Math.tan((settings.fov * D2R) / 2) * 0.75) / D2R;
    cam.updateProjectionMatrix();
    this.xhair.classList.toggle('hidden', third);
    // the beast
    const m = this.model;
    m.root.visible = third;
    if (third) {
      m.root.position.set(o[0], o[1], o[2]);
      const yaw = this.viewAngles[1] * D2R;
      m.root.rotation.set(0, 0, yaw);
      const v = ps.velocity;
      m.update({
        dt, speed: Math.hypot(v[0], v[1]), forwardSpeed: v[0] * Math.cos(yaw) + v[1] * Math.sin(yaw), sideSpeed: v[0] * Math.sin(yaw) - v[1] * Math.cos(yaw),
        vz: v[2], onGround, ducked: false, pitch: this.viewAngles[0], dead: false, deadTime: 0, firing: false,
        ground: (x, y, top, bottom) => { const tr = this.world.trace([x, y, top], [x, y, bottom]); return tr.startsolid ? NaN : tr.fraction < 1 ? tr.endpos[2] : null; },
      });
    }
    // the floor follows in whole tiles, the sun with you
    this.floor.position.set(Math.round(o[0] / 512) * 512, Math.round(o[1] / 512) * 512, 0);
    this.sun.position.set(o[0] + 600, o[1] - 400, o[2] + 1400);
    this.sun.target.position.set(o[0], o[1], o[2]);
    this.place3d(o);
    updateMaterials(performance.now() / 1000);
    PERF.cam.copy(cam.position);
    r.autoClear = true;
    r.shadowMap.autoUpdate = true;
    if (bloomOn()) {
      const sz = r.getDrawingBufferSize(new THREE.Vector2());
      if (sz.x !== this.composerSize[0] || sz.y !== this.composerSize[1] || r.getPixelRatio() !== this.composerSize[2]) {
        this.composerSize = [sz.x, sz.y, r.getPixelRatio()];
        this.composer.setPixelRatio(r.getPixelRatio());
        this.composer.setSize(W, H);
      }
      this.composer.render(dt);
    } else r.render(this.scene, cam);
    this.drawHud(W, H);
  }

  // arrows and the zone ring at the feet
  place3d(o) {
    const f = this.lastFrame, show = this.opts.overlays.arrows;
    this.overlay3d.visible = show && !!f;
    if (!show || !f) return;
    const v = this.sim.ps.velocity, hv = Math.hypot(v[0], v[1]);
    const z = o[2] - 23.4;
    const velYaw = Math.atan2(v[1], v[0]);
    const A = this.arrows;
    const ARROW_K = this.opts.view === 'first' ? ARROW_K_FP : ARROW_K_TP;
    A.vel.place(o[0], o[1], z + 0.5, velYaw, hv * ARROW_K);
    const wish = f.wish || null;
    const wishLen = f.params ? f.params.wishspeed * ARROW_K : 0;
    if (wish && this.cur?.wish) {
      const wy = Math.atan2(wish[1], wish[0]);
      A.wish.place(o[0], o[1], z + 0.7, wy, wishLen);
      const proj = f.acc ? f.acc.currentspeed * ARROW_K : 0;
      A.proj.place(o[0], o[1], z + 0.9, proj >= 0 ? wy : wy + Math.PI, Math.abs(proj));
      const add = f.acc && !this.cur.groundAfter && !this.cur.groundBefore ? f.acc.added : 0; // (×25: an air push)
      A.push.place(o[0] + v[0] * ARROW_K, o[1] + v[1] * ARROW_K, z + 0.8, wy, add * ARROW_K * 25);
    } else { A.wish.visible = A.proj.visible = A.push.visible = false; }
    // the ring sits where the blue arrow's tip sweeps
    const z0 = this.zone, u = z0.material.uniforms;
    const R = (f.params?.wishspeed || DEFAULT_SPEED) * ARROW_K;
    const half = this.opts.view === 'first' ? 4 : 7; // (thin under your nose in first person)
    u.uR0.value = R - half; u.uR1.value = R + half;
    z0.scale.setScalar(Math.max(1, (R + 12) / 120));
    u.uR0.value /= z0.scale.x; u.uR1.value /= z0.scale.x;
    z0.position.set(o[0], o[1], z + 0.3);
    const zone = f.zone;
    z0.visible = !!zone && hv > 20 && !f.groundAfter;
    if (zone) {
      u.uVel.value = velYaw; u.uLo.value = zone.lo; u.uHi.value = zone.hi; u.uBest.value = zone.best; u.uMin.value = zone.min;
      u.uSide.value = f.angle != null ? (f.angle >= 0 ? 1 : -1) : 1;
    }
  }

  // ---------------------------------------------------------------- the 2D HUD
  drawHud(W, H) {
    const cv = this.hud, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = this.ctx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const S = clamp(Math.min(W / 1600, H / 900), 0.62, 1.25); // HUD scale
    const ov = this.opts.overlays, f = this.cur, lf = this.lastFrame;
    if (!f) return;
    const v = f.hAfter;
    if (ov.speed) this.speedo(g, W / 2, 26 * S, S, v);
    if (ov.maths && lf) this.maths(g, 18 * S, 18 * S, S, lf);
    if (ov.compass && lf) this.compass(g, 120 * S + 18 * S, H - 140 * S - 18 * S, 120 * S, S, lf);
    if (ov.graph) this.speedGraph(g, W - 430 * S - 18 * S, H - 190 * S - 18 * S, 430 * S, 190 * S, S);
    if (ov.keys) this.keyDisplay(g, W / 2, H - 30 * S, S);
    if (ov.hops) this.hopFeedback(g, W / 2, H * (this.opts.view === 'third' ? 0.8 : 0.62), S);
    if (this.gateRun) this.text(g, `gate ${this.gateRun.t.toFixed(2)} s`, W / 2, 128 * S, 30 * S, C.wish);
    if (this.demo) this.text(g, 'DEMO · any movement key takes over', W / 2, H - 128 * S, 26 * S, C.cap);
  }
  text(g, s, x, y, size, fill = '#fff', align = 'center', font = 'Teko', weight = 700) {
    g.font = `${weight} ${size}px '${font}', sans-serif`;
    g.textAlign = align; g.textBaseline = 'middle';
    g.lineJoin = 'round'; g.lineWidth = Math.max(2, size * 0.12); g.strokeStyle = 'rgba(0,0,0,.75)';
    g.strokeText(s, x, y);
    g.fillStyle = fill; g.fillText(s, x, y);
  }
  panel(g, x, y, w, h, stroke = null) {
    g.beginPath(); g.roundRect(x, y, w, h, 8); g.fillStyle = C.ink; g.fill();
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1.5; g.stroke(); }
  }
  speedo(g, cx, y, S, v) {
    const pk = this.sim.promode ? 'cpm' : 'vq3';
    const w = 340 * S, h = 96 * S;
    this.panel(g, cx - w / 2, y, w, h);
    const over = v > DEFAULT_SPEED + 1;
    this.text(g, String(Math.round(v)), cx + 6 * S, y + 40 * S, 78 * S, over ? C.vel : '#fff', 'right');
    this.text(g, 'UPS', cx + 14 * S, y + 48 * S, 30 * S, C.dim, 'left');
    this.text(g, over ? `+${Math.round(v - DEFAULT_SPEED)} over` : 'limit 320', cx, y + 80 * S, 17 * S, over ? C.cap : C.dim, 'center', 'Chakra Petch', 600);
    const best = Math.max(this.best[pk].speed, 0);
    this.text(g, `max ${Math.round(this.sessionBest)}`, cx - w / 2 + 12 * S, y + 80 * S, 17 * S, C.dim, 'left', 'Chakra Petch', 600);
    this.text(g, `best ${Math.round(best) || '—'}`, cx + w / 2 - 12 * S, y + 80 * S, 17 * S, C.cap, 'right', 'Chakra Petch', 600);
  }
  maths(g, x, y, S, f) {
    const rows = [];
    const p = f.params, a = f.acc;
    const kind = !p ? 'no keys: no push' : p.kind === 'ground' ? 'on the ground' : p.kind === 'cpm-strafe' ? 'ProMode strafe (A/D alone)' : p.kind === 'cpm-aircontrol' ? 'ProMode air control (W alone)' : 'in the air';
    const n = (x2, d = 1) => (x2 == null ? '—' : x2.toFixed(d));
    if (a) {
      rows.push(['currentspeed = v · wishdir', n(a.currentspeed), '#fff']);
      rows.push([`addspeed = ${Math.round(p.wishspeed)} − currentspeed`, n(a.addspeed), a.addspeed <= 0 ? C.bad : '#fff']);
      rows.push([`accelspeed = ${p.accel} × ${LAB_DT} × ${Math.round(p.wishspeed)}`, n(a.accelspeed, 2), C.cap]);
      rows.push(['added = min(accelspeed, addspeed)', a.addspeed <= 0 ? '0 (over the cap)' : n(a.added, 2), C.add]);
    } else rows.push(['hold a movement key', '', C.dim]);
    if (f.friction > 0 && !f.jumped) rows.push([`friction: max(speed, 100) × ${this.sim.promode ? cpm_pm_friction : pm_friction} × ${LAB_DT}`, `−${n(f.friction, 2)}`, C.bad]);
    const gain = f.hAfter - f.hBefore;
    rows.push(['gain this frame (after rounding)', `${gain >= 0 ? '+' : ''}${n(gain, 2)}`, gain >= 0 ? C.add : C.bad]);
    const air = this.cur && !this.cur.groundAfter;
    const hop = air ? this.cur.hAfter - this.hopStart : this.lastHopGain;
    rows.push([air ? 'gain this hop' : 'gain last hop (takeoff to landing)', hop == null ? '—' : `${hop >= 0 ? '+' : ''}${n(hop, 0)}`, hop == null || hop >= 0 ? C.add : C.bad]);
    const w = 420 * S, lh = 24 * S, h = 44 * S + rows.length * lh;
    this.panel(g, x, y, w, h, 'rgba(255,209,102,.3)');
    this.text(g, 'PM_Accelerate · this frame', x + 12 * S, y + 18 * S, 24 * S, C.cap, 'left');
    this.text(g, kind, x + w - 12 * S, y + 18 * S, 15 * S, C.dim, 'right', 'Chakra Petch', 600);
    rows.forEach((r2, i) => {
      const yy = y + 44 * S + i * lh;
      this.text(g, r2[0], x + 12 * S, yy, 15 * S, '#dfe6ff', 'left', 'Chakra Petch', 600);
      this.text(g, r2[1], x + w - 12 * S, yy, 17 * S, r2[2], 'right', 'Chakra Petch', 700);
    });
  }
  compass(g, cx, cy, R, S, f) {
    // top-down, your view up the screen
    this.panel(g, cx - R - 12 * S, cy - R - 12 * S, 2 * R + 24 * S, 2 * R + 64 * S);
    const view = this.viewAngles[1] * D2R;
    const toScreen = (ang) => -(ang - view) - Math.PI / 2; // world yaw -> canvas angle
    g.save();
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 1; g.stroke();
    const v = this.sim.ps.velocity, hv = Math.hypot(v[0], v[1]);
    const velA = Math.atan2(v[1], v[0]);
    const z = f.zone;
    const side = f.angle != null ? (f.angle >= 0 ? 1 : -1) : 1;
    if (z && hv > 20) {
      const arc = (a0, a1, color, width, rr = R * 0.86) => {
        const s0 = toScreen(velA + side * a0 * D2R), s1 = toScreen(velA + side * a1 * D2R);
        g.beginPath(); g.arc(cx, cy, rr, s0, s1, s1 < s0); g.strokeStyle = color; g.lineWidth = width; g.stroke();
      };
      if (z.min > 0) arc(0, z.min, 'rgba(255,90,70,.45)', 10 * S);
      arc(z.lo, z.hi, 'rgba(109,255,138,.85)', 10 * S);
      const b = toScreen(velA + side * z.best * D2R);
      g.beginPath(); g.moveTo(cx + Math.cos(b) * R * 0.74, cy + Math.sin(b) * R * 0.74); g.lineTo(cx + Math.cos(b) * R * 0.98, cy + Math.sin(b) * R * 0.98); g.strokeStyle = C.cap; g.lineWidth = 3 * S; g.stroke();
    }
    const arrow = (ang, len, color, w) => {
      const s = toScreen(ang), ex = cx + Math.cos(s) * len, ey = cy + Math.sin(s) * len;
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = w; g.lineCap = 'round';
      g.shadowColor = color; g.shadowBlur = 8;
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(ex - Math.cos(s) * 8 * S, ey - Math.sin(s) * 8 * S); g.stroke();
      g.beginPath(); g.moveTo(ex, ey); g.lineTo(ex - Math.cos(s - 0.45) * 13 * S, ey - Math.sin(s - 0.45) * 13 * S); g.lineTo(ex - Math.cos(s + 0.45) * 13 * S, ey - Math.sin(s + 0.45) * 13 * S); g.closePath(); g.fill();
      g.shadowBlur = 0;
    };
    if (hv > 5) arrow(velA, R * clamp(hv / 1000, 0.25, 1) * 0.95, C.vel, 4 * S);
    if (this.cur?.wish) arrow(Math.atan2(this.cur.wish[1], this.cur.wish[0]), R * 0.8, C.wish, 3 * S);
    // your view: a small tick at the top
    g.beginPath(); g.moveTo(cx, cy - R - 2); g.lineTo(cx - 6 * S, cy - R - 10 * S); g.lineTo(cx + 6 * S, cy - R - 10 * S); g.closePath(); g.fillStyle = 'rgba(255,255,255,.6)'; g.fill();
    g.restore();
    const a = f.angle != null ? Math.abs(f.angle) : null;
    const col = f.inZone ? C.add : a != null && z && a < z.lo ? C.cap : C.bad;
    this.text(g, a != null && hv > 20 ? `angle ${a.toFixed(1)}°` : 'angle —', cx - R, cy + R + 22 * S, 22 * S, a != null ? col : C.dim, 'left');
    this.text(g, z && hv > 20 ? `ideal ${z.best.toFixed(1)}°` : '', cx + R, cy + R + 22 * S, 22 * S, C.cap, 'right');
    this.text(g, f.inZone ? 'in the green' : a != null && z && hv > 20 ? (a < z.lo ? 'turn more' : 'too much turn') : '', cx, cy + R + 44 * S, 16 * S, col, 'center', 'Chakra Petch', 600);
  }
  speedGraph(g, x, y, w, h, S) {
    this.panel(g, x, y, w, h);
    const max = Math.max(600, Math.ceil(Math.max(this.sessionBest, 1) / 200) * 200 + 100);
    const py = (v) => y + h - 14 * S - (v / max) * (h - 38 * S);
    g.setLineDash([8, 6]); g.strokeStyle = C.cap; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x + 8, py(320)); g.lineTo(x + w - 8, py(320)); g.stroke(); g.setLineDash([]);
    this.text(g, '320', x + w - 12 * S, py(320) - 10 * S, 17 * S, C.cap, 'right');
    this.text(g, 'speed · last 10 s', x + 10 * S, y + 14 * S, 17 * S, C.dim, 'left', 'Chakra Petch', 600);
    const n = this.graphN, N = this.graph.length;
    if (n < 2) return;
    g.strokeStyle = C.vel; g.lineWidth = 2.5 * S; g.beginPath();
    const step = Math.max(1, Math.floor(n / (w / 2)));
    for (let i = 0; i < n; i += step) {
      const idx = (this.graphI - n + i + N) % N;
      const X = x + 8 + ((N - n + i) / N) * (w - 16), Y = py(this.graph[idx]);
      if (i === 0) g.moveTo(X, Y); else g.lineTo(X, Y);
    }
    g.stroke();
  }
  keyDisplay(g, cx, by, S) {
    const k = this.keys || {};
    const sz = 40 * S, gap = 6 * S;
    const key = (label, on, x, y, w = sz) => {
      g.beginPath(); g.roundRect(x, y, w, sz, 6 * S); g.fillStyle = on ? C.cap : C.ink; g.fill();
      g.strokeStyle = 'rgba(255,255,255,.22)'; g.lineWidth = 1; g.stroke();
      this.text(g, label, x + w / 2, y + sz / 2 + 2 * S, 24 * S, on ? '#1a1004' : '#fff');
    };
    const x0 = cx - (sz * 3 + gap * 2) / 2, y1 = by - sz, y0 = y1 - sz - gap;
    key('W', k.forward, x0 + sz + gap, y0);
    key('A', k.left, x0, y1); key('S', k.back, x0 + sz + gap, y1); key('D', k.right, x0 + 2 * (sz + gap), y1);
    key('JUMP', k.jump, x0 + 3 * (sz + gap) + gap * 2, y1, sz * 2.2);
    // the mouse: which way you turned this frame
    const dy = this.turn || 0;
    const mx = x0 - gap * 3 - sz * 1.3;
    g.beginPath(); g.roundRect(mx, y1, sz * 1.3, sz, 6 * S); g.fillStyle = C.ink; g.fill();
    this.text(g, dy > 0.05 ? '◀ turn' : dy < -0.05 ? 'turn ▶' : 'mouse', mx + sz * 0.65, y1 + sz / 2 + 2 * S, 17 * S, Math.abs(dy) > 0.05 ? C.wish : C.dim, 'center', 'Chakra Petch', 600);
  }
  hopFeedback(g, cx, cy, S) {
    const fb = this.feedback;
    if (!fb) return;
    const age = (performance.now() - (fb.t || 0)) / 1000;
    if (fb.kind === 'hop' && age < 1.6) {
      const a = clamp(1.6 - age, 0, 1);
      g.globalAlpha = a;
      if (fb.late === 0) this.text(g, 'PERFECT · same frame', cx, cy, 46 * S, C.add);
      else if (fb.late === 1) this.text(g, `1 frame late · −${Math.round(fb.lost)} ups`, cx, cy, 40 * S, C.cap);
      else this.text(g, `late by ${fb.late} frames · −${Math.round(fb.lost)} ups to friction`, cx, cy, 40 * S, fb.late > 6 ? C.bad : C.vel);
      g.globalAlpha = 1;
    }
    const lage = (performance.now() - (fb.landT || 0)) / 1000;
    if (fb.height != null && lage < 2.2) {
      g.globalAlpha = clamp(2.2 - lage, 0, 1);
      this.text(g, `jump height ${fb.height.toFixed(1)} u`, cx, cy + 40 * S, 22 * S, C.dim, 'center', 'Chakra Petch', 600);
      g.globalAlpha = 1;
    }
  }
}
