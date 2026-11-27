// Warm-up ("bake"): everything a match draws or plays for the first time
// used to be prepared on first use, in the middle of the fight. On Windows
// (ANGLE / Direct3D) a lit shader with the match's point-light pool takes
// hundreds of milliseconds to seconds to compile, so the first frame of a
// match froze for 10+ seconds on a first visit, and each new beast, pickup,
// gun or explosion hitched again after that.
//
// So while the player sits in the main menu, a background job builds a
// hidden copy of a match on the map picked in the create form (or the
// menu's default): the arena with all its items, the effects, a beast of
// every species (grid-lit, furred, holding each gun, with a powerup shell),
// flags, an ice block, badges, a dropped gun, the view-model guns, the
// victory stage and the bloom chain. It compiles all of that with the exact
// configuration the match renders with (point-light count, fog, render
// target / tone mapping), in parallel (compileAsync), a slice at a time in
// idle time, draws it once into a small offscreen target (texture and
// buffer uploads, shadow programs, driver-side variants) and throws the
// geometry away. The compiled programs stay in the shared renderer (their
// materials are never disposed), so the match picks them up for free, and
// because the shader text is identical every time, Chrome's GPU disk cache
// makes the next visit's compiles near-free too.
//
// The same pass pre-decodes every sound the match can need (any
// decodeAudioData on the page is tracked: announcer, weapon samples, the
// voices of every species) and synthesizes the map's ambient loops, and it
// derives the map's per-vertex lighting data in a worker (bspderive.js).
//
// If a match starts before the bake is done (or on another map), startGame
// awaits bake.ready(map), which finishes the job without idle gaps behind
// the loading text. Nothing here is a hand-kept list of materials: it
// builds the real objects, so new effects, items or lights are covered as
// long as they are made by the classes built below.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { settings, onSettingsChange } from './settings.js';
import { PERF } from './perf.js';
import { loadClientMap } from './mapload.js';
import { WorldView } from './render/world.js';
import { Effects } from './render/effects.js';
import { TeamFx } from './render/teamfx.js';
import { Badges } from './render/badges.js';
import { BlobShadows } from './render/blobshadows.js';
import { AnimalModel, makeWeapon, flatMat, furFromSettings } from './render/models.js';
import { loadBeastMeshes } from './render/beastmesh.js';
import { GridLight } from './render/gridlight.js';
import { sharedGeometry } from './render/weapons.js';
import { VictoryStage } from './render/victory.js';
import { MAT, makeWorldMaterial } from './render/materials.js';
import { deriveInWorker } from './render/bspderive.js';
import { MapAmbience, speakerKind } from './ambience-audio.js';
import { WEAPONS, POWERUPS, ITEMS } from '/shared/game.js';
import { PARTS } from '/shared/appearance.js';

// ------------------------------------------------------------ light pool
// three.js bakes the number of point lights into every lit shader, so a
// scene whose count differs by one compiles every lit program again. The
// count depends on the map (item lights, lamp lights) and the light
// setting; padding it up to a multiple of LIGHT_STEP with dark lights
// makes nearby maps share programs (and the warm-up's guess at the next
// map right even when the room's item layout differs a little). Call it
// after everything that adds lights; it replaces its own padding.
const LIGHT_STEP = 4;
export function padLights(scene) {
  const pad = scene.userData.lightPad || (scene.userData.lightPad = []);
  for (const l of pad) scene.remove(l);
  pad.length = 0;
  let n = 0;
  scene.traverseVisible((o) => { if (o.isPointLight) n++; });
  const want = Math.ceil(n / LIGHT_STEP) * LIGHT_STEP;
  for (let i = n; i < want; i++) {
    const l = new THREE.PointLight(0x000000, 0, 1, 2);
    l.position.set(0, 0, -1e5);
    l.userData.pad = true;
    scene.add(l);
    pad.push(l);
  }
  return want;
}

// ------------------------------------------------------------ bloom chain
// The match's post-processing, built in one place so the warm-up compiles
// exactly the passes (and shader text) the match uses.
// Twelve full-screen draws instead of fifteen: the HDR clamp, the bloom's
// composite and its additive blend live in the bright pass and the output
// pass (BloomOutputPass) instead of passes of their own.
// The HDR frame is clamped where it is read: a light right next to a
// surface can exceed half-float range -> Inf -> NaN in the blur -> black blocks
const CLAMP_HDR = 'if (any(isnan(c)) || any(isinf(c))) c = vec4(0.0, 0.0, 0.0, 1.0); c = clamp(c, 0.0, 24.0);';

// UnrealBloomPass without its last two draws: the bright pass (clamping
// what it reads) and the blurred mips, which BloomOutputPass adds in
class BloomMipsPass extends UnrealBloomPass {
  constructor(...args) {
    super(...args);
    this.needsSwap = false;
    const m = this.materialHighPassFilter;
    m.fragmentShader = m.fragmentShader.replace('vec4 texel = texture2D( tDiffuse, vUv );', `vec4 c = texture2D( tDiffuse, vUv ); ${CLAMP_HDR} vec4 texel = c;`);
    if (!m.fragmentShader.includes('isnan')) throw new Error('bloom: high pass shader changed');
  }

  render(renderer, writeBuffer, readBuffer) {
    renderer.getClearColor(this._oldClearColor);
    this._oldClearAlpha = renderer.getClearAlpha();
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setClearColor(this.clearColor, 0);
    this.highPassUniforms.tDiffuse.value = readBuffer.texture;
    this.highPassUniforms.luminosityThreshold.value = this.threshold;
    this._fsQuad.material = this.materialHighPassFilter;
    renderer.setRenderTarget(this.renderTargetBright);
    renderer.clear();
    this._fsQuad.render(renderer);
    let input = this.renderTargetBright;
    for (let i = 0; i < this.nMips; i++) {
      const m = this.separableBlurMaterials[i];
      this._fsQuad.material = m;
      m.uniforms.colorTexture.value = input.texture;
      m.uniforms.direction.value = UnrealBloomPass.BlurDirectionX;
      renderer.setRenderTarget(this.renderTargetsHorizontal[i]);
      renderer.clear();
      this._fsQuad.render(renderer);
      m.uniforms.colorTexture.value = this.renderTargetsHorizontal[i].texture;
      m.uniforms.direction.value = UnrealBloomPass.BlurDirectionY;
      renderer.setRenderTarget(this.renderTargetsVertical[i]);
      renderer.clear();
      this._fsQuad.render(renderer);
      input = this.renderTargetsVertical[i];
    }
    renderer.setClearColor(this._oldClearColor, this._oldClearAlpha);
    renderer.autoClear = oldAutoClear;
  }
}

// OutputPass (tone mapping, output colour space) over the clamped frame
// plus the bloom's mips, as UnrealBloomPass composites them (its composite
// shader's sum, added as its premultiplied additive blend did)
class BloomOutputPass extends OutputPass {
  constructor(bloom) {
    super();
    this.bloom = bloom;
    const c = bloom.compositeMaterial.uniforms;
    for (const k of ['blurTexture1', 'blurTexture2', 'blurTexture3', 'blurTexture4', 'blurTexture5', 'bloomStrength', 'bloomRadius', 'bloomFactors', 'bloomTintColors']) this.uniforms[k] = c[k];
    const m = this.material;
    m.fragmentShader = m.fragmentShader
      .replace('varying vec2 vUv;', `varying vec2 vUv;
uniform sampler2D blurTexture1; uniform sampler2D blurTexture2; uniform sampler2D blurTexture3; uniform sampler2D blurTexture4; uniform sampler2D blurTexture5;
uniform float bloomStrength; uniform float bloomRadius; uniform float bloomFactors[5]; uniform vec3 bloomTintColors[5];
float lerpBloomFactor( const in float factor ) { float mirrorFactor = 1.2 - factor; return mix( factor, mirrorFactor, bloomRadius ); }`)
      .replace('gl_FragColor = texture2D( tDiffuse, vUv );', `vec4 c = texture2D( tDiffuse, vUv ); ${CLAMP_HDR}
vec3 bloom = 3.0 * bloomStrength * (
  lerpBloomFactor( bloomFactors[ 0 ] ) * bloomTintColors[ 0 ] * texture2D( blurTexture1, vUv ).rgb +
  lerpBloomFactor( bloomFactors[ 1 ] ) * bloomTintColors[ 1 ] * texture2D( blurTexture2, vUv ).rgb +
  lerpBloomFactor( bloomFactors[ 2 ] ) * bloomTintColors[ 2 ] * texture2D( blurTexture3, vUv ).rgb +
  lerpBloomFactor( bloomFactors[ 3 ] ) * bloomTintColors[ 3 ] * texture2D( blurTexture4, vUv ).rgb +
  lerpBloomFactor( bloomFactors[ 4 ] ) * bloomTintColors[ 4 ] * texture2D( blurTexture5, vUv ).rgb );
gl_FragColor = c + vec4( bloom, max( bloom.r, max( bloom.g, bloom.b ) ) );`);
    if (!m.fragmentShader.includes('blurTexture5, vUv')) throw new Error('bloom: output shader changed');
    // (a raw shader is GLSL ES 1.0 unless told otherwise, which has no
    // isnan / isinf: this one as GLSL ES 3.0, as the clamp pass was)
    m.glslVersion = THREE.GLSL3;
    m.vertexShader = '#define attribute in\n#define varying out\n' + m.vertexShader;
    m.fragmentShader = '#define varying in\n#define texture2D texture\n#define gl_FragColor pc_fragColor\nout highp vec4 pc_fragColor;\n' + m.fragmentShader;
  }

  render(renderer, writeBuffer, readBuffer, dt, maskActive) {
    const b = this.bloom, u = this.uniforms;
    u.bloomStrength.value = b.strength;
    u.bloomRadius.value = b.radius;
    super.render(renderer, writeBuffer, readBuffer, dt, maskActive);
  }
}

export function makeComposer(renderer, scene, camera) {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new BloomMipsPass(new THREE.Vector2(256, 256), 0.2, 0.25, 1.1);
  // the glow is a blur anyway: run its mip chain at half resolution
  const bloomSize = bloom.setSize.bind(bloom);
  bloom.setSize = (w, h) => bloomSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
  composer.addPass(bloom);
  composer.addPass(new BloomOutputPass(bloom));
  composer.bloom = bloom;
  // EffectComposer.dispose frees only its own two targets: the bloom's mip
  // chain too (eleven more). Not the passes' materials: their programs stay
  // for the next composer (compiled once by the warm-up)
  const disposeTargets = composer.dispose.bind(composer);
  composer.dispose = () => {
    disposeTargets();
    for (const t of [...bloom.renderTargetsHorizontal, ...bloom.renderTargetsVertical, bloom.renderTargetBright]) t.dispose();
  };
  return composer;
}

// Does the match draw its world through the bloom composer (into a render
// target: no tone mapping in the shaders, linear output) or straight to the
// screen? The two need different programs.
export const bloomOn = () => !!settings.bloom && settings.quality !== 'fast';
const configKey = () => [bloomOn(), settings.quality, settings.lights, settings.fur !== false, settings.smoothLight !== false].join('|');

// Compile a scene's materials for the target the match draws it into (rt:
// a render target, or null for the screen). Returns compileAsync's promise.
export function compileFor(renderer, obj, camera, rt, scene = null) {
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  try {
    return renderer.compileAsync(obj, camera, scene);
  } finally {
    renderer.setRenderTarget(prev);
  }
}

// Fire one of every effect far below the map, so their pools, meshes and
// materials exist (and get compiled with the scene). Returns a cleanup.
export function primeEffects(e, camPos) {
  const far = [0, 0, -99999], far2 = [0, 0, -99990];
  const kinds = ['rocket', 'grenade', 'plasma', 'bfg'];
  const tries = [
    () => { for (const k of kinds) e.addMissile('warm' + k, k); },
    () => e.explosion(far, 'rocket'), () => e.explosion(far, 'bfg'), () => e.explosion(far, 'plasma'), () => e.explosion(far, 'grenade'),
    () => e.gib(far, [0xffffff]), () => e.blood(far, [0x8a0c0c], 4), () => e.confetti(far, [0xffffff]),
    () => e.impact(far, [0, 0, 1], 0xffffff, 2), () => e.tracer(far, far2), () => e.rail(far, far2, 0x60ff90),
    () => e.beam('warm', far, far2, camPos), () => e.muzzleFlash(far, 0xffc060), () => e.mark(far, [0, 0, 1], 8),
    () => e.bleed.prime(far),
    () => e.lavaBlobs.spawn({ pos: far, vel: [0, 0, 10], life: 0.5, size: 2, endSize: 1, color: 0xff6a18 }),
    () => e.slimeBubbles.spawn({ pos: far, vel: [0, 0, 2], life: 0.5, size: 2, color: 0xffffff }),
    () => e.bits.spawn({ pos: far, life: 0.5, size: 1, color: 0xffffff }),
    () => e.update(0.001),
  ];
  for (const t of tries) { try { t(); } catch { /* an effect that needs more context: compiled on first use */ } }
  return () => {
    for (const k of kinds) { try { e.removeRocket('warm' + k); } catch { /* gone */ } }
    try { e.hideBeam('warm'); } catch { /* gone */ }
  };
}

// ------------------------------------------------------------ sounds
// Every decodeAudioData on the page, so the warm-up can wait for whatever
// the audio code (or any module added later) has asked to decode.
const inflight = new Set();
let decodes = 0;
function trackDecodes() {
  const P = (window.BaseAudioContext || window.AudioContext)?.prototype;
  if (!P || P.decodeAudioData.__warmTracked) return;
  const orig = P.decodeAudioData;
  const wrapped = function (...args) {
    const p = orig.apply(this, args);
    if (p && typeof p.then === 'function') {
      decodes++;
      inflight.add(p);
      const done = () => inflight.delete(p);
      p.then(done, done);
    }
    return p;
  };
  wrapped.__warmTracked = true;
  P.decodeAudioData = wrapped;
}

// ------------------------------------------------------------ scheduling
const CANCEL = Symbol('cancel');
// ?nowarm: no warm-up (to compare against)
const OFF = typeof location !== 'undefined' && /[?&]nowarm(&|$)/.test(location.search);
const FAR_Z = -99999; // where the warm-up's extra things sit (out of every view)
const idle = () => new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 1000 }) : setTimeout(r, 40)));
const soon = () => new Promise((r) => setTimeout(r, 0));

// every beast's species, patterns and parts spread over them: every coat
// (clumped fur and plumage shells, wet skin, croc scales, fish scales, each
// with and without a painted map) and the card material (tufts, feathers,
// fins: one shared program) get built. Every part value turns up at least
// once (fins, crest, ear tufts, fish tail, feather fan, talons...).
// Two of them wear gear (shiny metal, glowing jet flames) and one has
// glowing pupils, so those programs are compiled too.
// (and three wear armour: bots wear their card's, appearance.js CARD_GEAR)
const ARMOUR = [{ armor: 'mech' }, { armor: 'harness' }, { armor: 'servo' }];
function sampleAppearances() {
  const gear = [{ head: 'crown', eyes: 'aviators', neck: 'collar', back: 'jetpack' }, { head: 'viking', eyes: 'shades', neck: 'chain', back: 'cape' }];
  return PARTS.head.map((head, i) => ({
    head, pattern: PARTS.pattern[i % PARTS.pattern.length], ears: PARTS.ears[i % PARTS.ears.length], tail: PARTS.tail[i % PARTS.tail.length], body: PARTS.body[i % PARTS.body.length], legs: PARTS.legs[i % PARTS.legs.length],
    acc: gear[i] || ARMOUR[i - gear.length] || {}, sculpt: i === 2 ? { glow: 1, iris: 0xe0141e } : null,
  }));
}

// Which warm-ups this device has finished before (map id + render config).
// Compiled programs can't be stored (they belong to the GPU context), but
// the browser's GPU shader cache keeps their binaries, so a repeat warm-up
// is quick: those run quietly, without the menu's "Preparing" note.
const WARMED_KEY = 'beastwars.warmed';
const warmedBefore = (() => { try { return new Set(JSON.parse(localStorage.getItem(WARMED_KEY) || '[]')); } catch { return new Set(); } })();
function rememberWarm(key) {
  warmedBefore.delete(key);
  warmedBefore.add(key);
  try { localStorage.setItem(WARMED_KEY, JSON.stringify([...warmedBefore].slice(-24))); } catch { /* storage blocked: fine */ }
}

class Warmup {
  constructor() {
    this.baked = new Set(); // what has been baked: map id + render config
    this.job = null;
    this.times = {}; // step -> ms, for the curious (window.__warm.times)
    this.note = null;
  }

  // Begin baking in the background. targets() lists the maps to bake for,
  // most likely first (none while a match runs).
  start({ renderer, audio, targets }) {
    if (OFF) { loadBeastMeshes(); return; } // (the models still: bake() loads them otherwise)
    this.renderer = renderer;
    this.audio = audio;
    this.targets = targets;
    trackDecodes();
    onSettingsChange(() => this.poke());
    // the first click creates the audio context: decode then
    document.addEventListener('pointerdown', () => setTimeout(() => this.bakeAudio(null, false), 0), { once: true });
    this.poke();
  }

  // the targets (or the settings) may have changed: bake again soon
  poke(ms = 600) {
    clearTimeout(this.pokeT);
    this.pokeT = setTimeout(() => this.kick(), ms);
  }

  kick() {
    if (!this.renderer || this.job?.rush) return;
    const cfg = configKey();
    const id = (this.targets?.() || []).find((m) => m && !this.baked.has(m + '#' + cfg));
    if (!id) return;
    const key = id + '#' + cfg;
    if (this.job?.key === key) return;
    if (this.job) this.job.cancel = true;
    this.run(id, key, { rush: false }).then(() => this.poke(2000), () => {});
  }

  // At match start: make sure this map is baked, finishing (or doing) the
  // job without idle gaps. onProgress(fraction, what) for the loading text.
  async ready(map, onProgress) {
    if (!this.renderer) return;
    const key = map.id + '#' + configKey();
    this.onProgress = onProgress;
    clearTimeout(this.pokeT);
    // a background bake for another arena stops here: not during a match
    if (this.job && this.job.key !== key) this.job.cancel = true;
    try {
      if (!this.baked.has(key)) {
        if (this.job?.key === key) {
          this.job.rush = true;
          await this.job.promise.catch(() => {});
        } else {
          if (this.job) this.job.cancel = true;
          await this.run(map.id, key, { rush: true, map }).catch(() => {});
        }
      }
      // sounds: whatever is still decoding (a capped wait: they're async anyway)
      await Promise.race([this.bakeAudio(map, true), new Promise((r) => setTimeout(r, 800))]);
    } finally {
      this.onProgress = null;
      this.showNote(null);
    }
  }

  status() { return { baked: [...this.baked], running: this.job?.key || null, progress: this.progress || 0, what: this.what || '', times: this.times, decodes, inflight: inflight.size }; }

  report(f, what) {
    this.progress = f;
    this.what = what;
    this.onProgress?.(f, what);
    if (this.job && !this.job.rush && !warmedBefore.has(this.job.key) && performance.now() - this.job.t0 > 1200) this.showNote(`Preparing ${what} · ${Math.round(f * 100)}%`);
  }

  // a quiet line in the menu corner while it works (only if it takes a while)
  showNote(text) {
    const menu = document.getElementById('menu');
    if (text && (!menu || menu.classList.contains('hidden'))) text = null;
    if (!this.note) {
      if (!text) return;
      const el = this.note = document.createElement('div');
      el.id = 'warmup-note';
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'position:fixed;left:16px;bottom:12px;z-index:5;pointer-events:none;font:600 11px/1 "Chakra Petch",system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:rgba(255,236,214,.42);opacity:0;transition:opacity .5s';
      document.body.appendChild(el);
    }
    if (text) this.note.textContent = text;
    this.note.style.opacity = text ? '1' : '0';
  }

  // Pre-decode the match's sounds: every species' voice lines (the
  // announcer and weapon samples start at unlock), plus the map's ambient
  // loops; then wait for every decode in flight.
  async bakeAudio(map, rush) {
    const a = this.audio;
    if (!a?.ctx) return;
    const t0 = performance.now();
    for (const h of PARTS.head) a.loadAnimal(h);
    if (map?.speakers?.length) {
      try {
        const amb = new MapAmbience(a, []);
        for (const k of new Set(map.speakers.map((s) => speakerKind(s.noise)))) {
          amb.buffer(k); // synthesized once, shared across maps
          await (rush ? soon() : idle());
        }
      } catch { /* synthesized on first use instead */ }
    }
    await Promise.allSettled([...inflight]);
    this.times.audio = Math.round(performance.now() - t0);
  }

  run(id, key, { rush, map: given = null }) {
    const job = { key, rush, cancel: false, t0: performance.now() };
    this.job = job;
    job.promise = this.bake(job, id, given).finally(() => {
      if (this.job === job) { this.job = null; this.showNote(null); }
    });
    return job.promise;
  }

  async bake(job, id, given) {
    // the sculpted beasts, guns and items (render/beastmesh.js) and their
    // maps first: baked without them, it compiled the procedural ones'
    // shaders and the match compiled the real ones, frozen, as they appeared
    await loadBeastMeshes();
    const r = this.renderer;
    const T = {};
    const mark = (k, t) => { T[k] = Math.round((T[k] || 0) + performance.now() - t); };
    let sliceT = performance.now(), sliceWhat = 'start';
    const step = async (f, what) => {
      // (the longest stretch of main-thread work between two yields)
      const d = performance.now() - sliceT;
      if (d > (T.maxSlice || 0)) { T.maxSlice = Math.round(d); T.maxSliceAt = sliceWhat; }
      this.report(f, what);
      await (job.rush ? soon() : idle());
      while (this.paused && !job.rush && !job.cancel) await new Promise((res) => setTimeout(res, 250)); // (graphics test running)
      if (job.cancel) throw CANCEL;
      sliceT = performance.now(); sliceWhat = what + '@' + Math.round(f * 100);
    };
    const trash = []; // things to dispose at the end
    try {
      await step(0.01, 'arena');
      let t = performance.now();
      const map = given || await loadClientMap(id);
      mark('mapLoad', t);
      sliceT = performance.now(); // (waited, not worked)
      if (job.cancel) throw CANCEL;
      // the map's lighting data, off the main thread (its sounds meanwhile)
      t = performance.now();
      if (map.mesh) await deriveInWorker(map.mesh, MAT.smooth);
      mark('derive', t);
      sliceT = performance.now(); // (waited, not worked)
      this.bakeAudio(map, job.rush).catch(() => {});

      // the match's graphics settings (the game sets them the same way)
      PERF.fast = settings.quality === 'fast';
      PERF.lights = settings.lights;
      furFromSettings(settings, PERF.fast);
      const scene = new THREE.Scene();
      const cam = new THREE.PerspectiveCamera(75, 1, 4, 14000);
      cam.up.set(0, 0, 1);
      cam.position.set(0, 0, 100);
      scene.add(cam);
      trash.push(() => scene.traverse(disposeOwn));
      await step(0.05, 'effects');
      t = performance.now();
      const effects = new Effects(scene, cam);
      trash.push(() => effects.dispose()); // (its canvas textures: disposeOwn frees geometry only)
      effects.world = map.world || null;
      mark('effects', t);

      await step(0.1, 'arena');
      t = performance.now();
      // the arena with its own items plus one of every other item kind (far
      // below it), so another map's pickups are ready too; the extras' own
      // lights are dropped again, the light count has to be the arena's
      const extras = Object.keys(ITEMS).map((type) => ({ type, origin: [0, 0, FAR_Z] }));
      const view = new WorldView(scene, { ...map, items: [...(map.items || []), ...extras] });
      trash.push(() => view.dispose());
      const strays = [];
      view.group.traverse((o) => { if (o.isLight && o.position.z < FAR_Z / 2) strays.push(o); });
      for (const l of strays) l.parent.remove(l);
      // the world material in both variants (another arena may have the
      // liquids this one lacks): a sliver of geometry each
      for (const liquid of [false, true]) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, FAR_Z, 1, 0, FAR_Z, 0, 1, FAR_Z], 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
        g.setAttribute('aMat', new THREE.Float32BufferAttribute([0, 0, 0], 1));
        g.setAttribute('aFace', new THREE.Float32BufferAttribute(new Array(12).fill(0), 4));
        const m = new THREE.Mesh(g, makeWorldMaterial({ liquid }));
        m.receiveShadow = true;
        scene.add(m);
      }
      view.effects = effects;
      view.renderer = r;
      view.setItems(null);
      // one update builds what the arena makes on its first frame (ground
      // fog, the ambience's steam and smoke puffs, ...)
      try { view.update(1 / 60, cam.position, 0); } catch (err) { console.warn('warm-up arena update', err); }
      try { view.addDrop({ d: 'warm', w: 'rl', k: [[0, 0, 0, -99999]], t0: 0 }); } catch { /* compiled on first drop */ }
      try { for (const v of view.itemViews || []) if (v.ghost) v.ghost.visible = true; } catch { /* (respawn ghosts) */ }
      mark('world', t);

      await step(0.2, 'flags');
      t = performance.now();
      const teamFx = new TeamFx(scene);
      for (const k of ['red', 'blue']) { teamFx.flags[k].visible = teamFx.bases[k].visible = true; }
      // Freeze Tag's ice block (the same material as game.js iceBlock)
      scene.add(new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshPhysicalMaterial({
        color: 0xbfe8ff, emissive: 0x2a6a9a, emissiveIntensity: 0.35, roughness: 0.15, metalness: 0,
        transparent: true, opacity: 0.55, depthWrite: false, flatShading: true,
      })));
      new BlobShadows(scene, null); // (its material: render/blobshadows.js)
      const badges = new Badges(scene);
      badges.set([...Object.keys(POWERUPS).map((k) => ({ icon: k, color: POWERUPS[k].color })), { icon: 'health', color: 0x5cf08a }, { icon: 'armor', color: 0xffd166 }], [0, 0, 0], cam, 0);
      mark('extras', t);

      // one beast of every species, each holding a different gun, grid-lit,
      // furred and glowing with a powerup shell (plus ragdoll and gibs)
      const guns = Object.keys(WEAPONS);
      const pws = Object.keys(POWERUPS);
      const looks = sampleAppearances();
      const models = [];
      for (let i = 0; i < looks.length; i++) {
        await step(0.22 + 0.2 * (i / looks.length), 'beasts');
        t = performance.now();
        const m = new AnimalModel(looks[i]);
        m.setWeapon(guns[i % guns.length]);
        m.setFurShells(5);
        m.setLight(map.lightGrid || null, 0, new THREE.Vector3(0, 0, 0));
        m.setPowerups([pws[i % pws.length]], 0);
        m.root.position.set(i * 40, 0, 0);
        scene.add(m.root);
        models.push(m);
        mark('beasts', t);
      }
      // their far-away versions too (models.js setBodyLod / setGunLod: one
      // mesh each, own materials), and from here on every gun gets its own
      for (const m of models) { m.setBodyLod(true); m.setGunLod(true); }
      // guns the beasts didn't get
      for (let i = looks.length; i < guns.length; i++) models[i % models.length].setWeapon(guns[i]);
      await step(0.42, 'effects');
      t = performance.now();
      try {
        const extra = new AnimalModel(looks[0]);
        scene.add(extra.root);
        effects.limbGibs(extra.detachParts(), [0, 0, 0], [0, 0, -99999]);
      } catch { /* gibs compile on first use */ }
      // ragdolls: their body parts are plain (not skinned) meshes, one
      // variant per coat, cards included
      try {
        const coats = new Set();
        for (const m of models) {
          const k = m.coat.skin || 'fur';
          if (coats.has(k)) continue;
          coats.add(k);
          effects.ragdolls.spawn(m, [0, 0, 0], null);
        }
      } catch { /* ragdoll compiles on first use */ }
      const unprime = primeEffects(effects, cam.position);
      padLights(scene);
      mark('effects', t);

      // compile: one top-level object per slice, in parallel on the GPU
      // process; the match's world goes through the bloom target (or not)
      const rt = new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType });
      trash.push(() => rt.dispose());
      const target = bloomOn() ? rt : null;
      const pending = [];
      const kids = unitsOf(scene);
      t = performance.now();
      for (let i = 0; i < kids.length; i++) {
        // (compile counts the target scene's lights plus the object's own:
        // take the object out meanwhile so its lights count once)
        const kid = kids[i], parent = kid.parent;
        parent.remove(kid);
        try { pending.push(compileFor(r, kid, cam, target, scene)); } finally { parent.add(kid); }
        if (performance.now() - sliceT > 10) { mark('compileCpu', t); await step(0.45 + 0.1 * (i / kids.length), 'shaders'); t = performance.now(); }
      }
      mark('compileCpu', t);

      // first-person guns (their own scene and lights, drawn to the screen)
      await step(0.56, 'guns');
      t = performance.now();
      const vs = new THREE.Scene();
      vs.add(new THREE.HemisphereLight(0xfff0e0, 0x404050, 2.2));
      const vl = new THREE.DirectionalLight(0xffffff, 1.6);
      vl.position.set(1, 2, 1);
      vs.add(vl);
      const vcam = new THREE.PerspectiveCamera(60, 1, 0.5, 200);
      for (const g of guns) {
        for (const ghost of [false, true]) { // (and see-through, for invisibility)
          const w = makeWeapon(g);
          if (w.userData.flash) w.userData.flash.visible = true;
          for (const p of w.userData.puffs || []) p.visible = true;
          if (ghost) w.traverse((o) => { if (o.isMesh) { o.material = o.material.clone(); o.material.transparent = true; } });
          vs.add(w);
          // (and lit by the map's light grid, as game.js draws your gun)
          const lit = makeWeapon(g);
          lit.add(new THREE.Mesh(new THREE.IcosahedronGeometry(2.4, 0), flatMat(0xffffff))); // (the paws holding it: game.js)
          if (ghost) lit.traverse((o) => { if (o.isMesh) { o.material = o.material.clone(); o.material.transparent = true; } });
          new GridLight().apply(lit, new Map()).update({ sample: () => false }, [0, 0, 0]);
          vs.add(lit);
        }
      }
      // the powerup shell over your gun (game.js updatePowerupView)
      vs.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false })));
      pending.push(compileFor(r, vs, vcam, null));
      trash.push(() => vs.traverse(disposeOwn));
      mark('compileCpu', t);

      // the victory stage (its own scene, drawn to the screen)
      await step(0.6, 'victory stage');
      t = performance.now();
      try {
        const stage = new VictoryStage({ winners: [{ appearance: looks[0], frags: 0, name: '' }, { appearance: looks[1], frags: 0, name: '' }], losers: [{ appearance: looks[2], frags: 1, name: '' }, { appearance: looks[0], frags: 0, name: '' }], color: 0xffc83a });
        for (let i = 0; i < 4; i++) stage.update(0.25, 1.6); // (tears flying and a puddle down: their shaders too)
        primeEffects(stage.effects, stage.cam.position);
        pending.push(compileFor(r, stage.scene, stage.cam, null));
        trash.push(() => stage.dispose());
      } catch { /* compiled when a match ends */ }
      mark('victory', t);

      // wait for the GPU process to finish them all
      t = performance.now();
      let done = 0;
      for (const p of pending) p.then(() => { done++; this.report(0.62 + 0.3 * (done / pending.length), 'shaders'); });
      await Promise.all(pending);
      mark('compileWait', t);
      sliceT = performance.now(); // (waited, not worked)
      if (job.cancel) throw CANCEL;

      // one draw of everything, a few objects per slice, into the target the
      // match draws it into (the bloom chain's, or one pixel of the screen):
      // uploads, shadow programs, and the driver's own work on a program's
      // first draw (ANGLE's D3D11 builds shader variants then: a freeze in
      // the match otherwise); then the bloom chain and the first-person guns
      for (const [sc, c, tg] of [[scene, cam, target], [vs, vcam, null]]) {
        const draw = new Drawer(r, sc, c, tg);
        trash.push(() => draw.finish());
        const n = draw.units.length;
        for (let i = 0; i < n; i += 3) {
          await step(0.93 + 0.06 * (i / n), 'shaders');
          t = performance.now();
          try { draw.slice(i, i + 3); } catch (err) { console.warn('warm-up draw', err); }
          mark('draw', t);
        }
        if (sc === scene && target) {
          await step(0.99, 'shaders');
          t = performance.now();
          try { draw.bloom(makeComposer(r, scene, cam), trash); } catch (err) { console.warn('warm-up bloom', err); }
        }
      }
      mark('draw', t);
      unprime();
      this.baked.add(job.key);
      rememberWarm(job.key);
      this.times = { ...T, total: Math.round(performance.now() - job.t0), map: id, rush: job.rush };
      this.report(1, 'arena');
      if (window.__debugWarmup) console.log('warm-up ' + JSON.stringify(this.times));
    } finally {
      // free geometry, targets and textures, but keep every material: a
      // disposed material releases its compiled program, which is the
      // whole point of all this (ground fog, ambience etc. dispose theirs)
      const disposeMaterial = THREE.Material.prototype.dispose;
      THREE.Material.prototype.dispose = function keep() {};
      try {
        for (const f of trash) { try { f(); } catch { /* already gone */ } }
      } finally {
        THREE.Material.prototype.dispose = disposeMaterial;
      }
    }
  }
}

// Draws a scene into a render target in slices: everything shown and
// nothing culled (lights stay as they were: the light count is part of
// every program), a few objects at a time. Its geometry is freed at the
// end (the materials, and so the compiled programs, are kept).
// A scene's top-level objects, with big groups (the arena) opened up one
// level, so the warm-up can work through them a few at a time. Lights are
// left out (they stay put: the light count is part of every program).
function unitsOf(scene) {
  const units = [];
  for (const c of scene.children) {
    if (c.isLight) continue;
    if (c.children.length > 12) { for (const k of c.children) if (!k.isLight) units.push(k); } else units.push(c);
  }
  return units;
}

// a warm-up object's geometry (not a gun's: every copy of it shares that,
// sharedGeometry, and the match draws it next)
function disposeOwn(o) {
  if ((o.isMesh || o.isPoints || o.isLine || o.isSprite) && o.geometry && !sharedGeometry(o.geometry)) o.geometry.dispose();
}

class Drawer {
  constructor(renderer, scene, cam, rt) {
    Object.assign(this, { renderer, scene, cam, rt });
    const lit = new Set();
    scene.traverseVisible((o) => { if (o.isLight) lit.add(o); });
    const undo = this.undo = [];
    scene.traverse((o) => {
      if (o.isLight) {
        if (!lit.has(o) && o.visible) { o.visible = false; undo.push(() => { o.visible = true; }); }
        return;
      }
      if (!o.visible) { o.visible = true; undo.push(() => { o.visible = false; }); }
      if (o.frustumCulled) { o.frustumCulled = false; undo.push(() => { o.frustumCulled = true; }); }
    });
    this.units = unitsOf(scene);
  }

  slice(from, to) {
    const { renderer: r, units } = this;
    units.forEach((u, i) => { u.visible = i >= from && i < to; });
    const prev = r.getRenderTarget(), shadow = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = true;
    r.setRenderTarget(this.rt);
    // the screen (no bloom; first-person guns): one pixel of it, as the
    // match's own programs (tone mapping, output colour space) draw it; the
    // menu's next frame paints over it
    const vp = this.rt ? null : [r.getViewport(new THREE.Vector4()), r.getScissor(new THREE.Vector4()), r.getScissorTest()];
    if (vp) { r.setViewport(0, 0, 1, 1); r.setScissor(0, 0, 1, 1); r.setScissorTest(true); }
    try { r.render(this.scene, this.cam); } finally {
      if (vp) { r.setViewport(vp[0]); r.setScissor(vp[1]); r.setScissorTest(vp[2]); }
      r.setRenderTarget(prev); r.shadowMap.autoUpdate = shadow;
    }
  }

  // the bloom chain over an empty frame (its own programs)
  bloom(composer, trash) {
    for (const u of this.units) u.visible = false;
    trash.push(() => composer.dispose());
    const prev = this.renderer.getRenderTarget();
    composer.renderToScreen = false;
    composer.setPixelRatio(1);
    composer.setSize(64, 64);
    try { composer.render(0); } finally { this.renderer.setRenderTarget(prev); }
  }

  finish() {
    for (const u of this.units) u.visible = true;
    for (const u of this.undo) u();
    this.scene.traverse(disposeOwn);
  }
}

export const bake = new Warmup();
window.__warm = bake; // (debugging hook: window.__warm.status())
