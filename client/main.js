// Entry point: menus, character customizer, settings, lobby and game lifecycle.
import * as THREE from 'three';
import { Net } from './net.js';
import { Input } from './input.js';
import { Audio } from './audio.js';
import { Hud } from './hud.js';
import { ClientGame } from './game.js';
import { loadClientMap, prefetchMaps } from './mapload.js';
import { AnimalModel, FUR, furFromSettings } from './render/models.js';
import { loadMenuMeshes } from './render/beastmesh.js';
import { fireWeapon } from './render/weapons.js';
import { setPicmip, setFullbright } from './render/materials.js';
import { LocalNet } from './localnet.js';
import { HostNet, JoinNet } from './p2pnet.js';
import { VoiceChat, initVoiceSettings, renderVoicePanel } from './voice.js';
import { BOT_SKILLS } from '/shared/bots.js';
import { MAP_LIST } from '/shared/maps.js';
import { MODES, MODE_IDS } from '/shared/modes.js';
import { settings, saveSettings, ACTIONS, bind, keyLabel, resetBinds } from './settings.js';
import { PARTS, PART_LABELS, PRESETS, PRESET_NAMES, SHAPE, PALETTES, sanitizeAppearance, randomAppearance } from '/shared/appearance.js';
import { wonkiness } from '/shared/sculpt.js';
import { ACCESSORIES } from '/shared/accessories.js';
import { initBeastEditor } from './beastedit.js';
import { recordBadge, wearable } from './unlocks.js';
import { rudeName } from '/shared/names.js';
import { Intro } from './intro.js';
import { WEAPONS, WEAPON_ORDER, LOADOUTS, DEFAULT_WEAPONS } from '/shared/game.js';
import { WEAPON_ICONS, ICONS } from './ui/icons.js';
import { PERF, renderDue, menuRatio, resRatio, FOCUS } from './perf.js';
import { PARTICLES, particleLevel } from './render/gpuparticles.js';
import { MovementLab } from './lab.js';
FOCUS.bgFps = settings.bgFps ?? 10;
import { Treadmill } from './treadmill.js';
import { bake } from './warmup.js';
import { GfxTest, offerTest } from './gfxtest.js';
import { HudEditor } from './hudeditor.js';
import { crosshairPicker, applyCrosshair, sanitizeCrosshair, isDefaultCrosshair } from './crosshair.js';
import { enhanceSelects } from './ui/select.js';
import { enhanceRanges, pairRange } from './ui/controls.js';
import { cover, coverBusy } from './ui/cover.js';
import { SmoothScroll } from './ui/smoothscroll.js';
import { SettingsPage } from './ui/settingspage.js';
import { sanitizeWeaponSens, clampSens, SENS_MIN, SENS_MAX } from './weaponsens.js';
import { sanitizeEnemyColors, ENEMY_SWATCHES } from './enemycolor.js';
import { esc, restart, throttle } from './ui/dom.js';

const $ = (id) => document.getElementById(id);
const hex = (c) => '#' + c.toString(16).padStart(6, '0');
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const canvas = $('view');
PERF.fast = settings.quality === 'fast'; // (models built from here on follow the preset)
furFromSettings(settings, PERF.fast);
const PREVIEW_GUN = ['sg', 'rl', 'lg', 'rg', 'pg'][Math.floor(Math.random() * 5)];
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
// What actually draws the game. A software renderer (hardware acceleration
// switched off in the browser, or a blocklisted GPU driver) runs WebGL on the
// CPU, many times slower: the player is told once, and it's in the analytics.
const GPU_NAME = (() => {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  } catch { return 'unknown'; }
})();
const SOFTWARE_GPU = /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(GPU_NAME);
renderer.setPixelRatio(menuRatio(settings.renderRes)); // (a match sets its own: game.js dynamicResolution)
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.92;
renderer.outputColorSpace = THREE.SRGBColorSpace;
function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  // the resolution is a height: a new window size means a new pixel ratio
  let inMatch = false;
  try { inMatch = !!game; } catch { /* (first call, before the game variable exists) */ }
  // (the Movement Lab and the intro film draw at the match resolution, the
  // menu's backdrop at a fraction of it)
  const full = window.__lab?.active || document.body.classList.contains('intro-on');
  if (inMatch) { if (game.dyn) game.dyn.applied = 0; } else renderer.setPixelRatio(full ? resRatio(settings.renderRes) : menuRatio(settings.renderRes));
}
window.addEventListener('resize', resize);
resize();

const net = new Net();
net.setUdp(settings.udp !== false);
const input = new Input(canvas);
const audio = new Audio();
audio.setVolume(settings.volume);
audio.setMix(settings.mix || {});
// browsers only allow sound after a user gesture: the first click in the
// menu starts the menu theme
document.addEventListener('pointerdown', () => { audio.unlock(); if (!game && !loadingGame && !intro && !document.getElementById('intro-gate') && settings.menuMusic !== false) audio.music('menu'); }, { once: true });
// never any music during a match, however it got started
document.addEventListener('pointerdown', () => { if (game || loadingGame) audio.music(null); });
// menu music on/off (Settings switch and the note button in the top bar)
function setMenuMusic(on) {
  settings.menuMusic = on;
  saveSettings();
  $('set-menu-music').checked = on;
  $('music-btn').classList.toggle('off', !on);
  audio.unlock();
  audio.music(on && !game ? 'menu' : null);
}
$('music-btn').onclick = () => setMenuMusic(settings.menuMusic === false);
$('set-menu-music').onchange = () => setMenuMusic($('set-menu-music').checked);
$('music-btn').classList.toggle('off', settings.menuMusic === false);
// menu sound effects on/off (the beast on the pedestal; the battle behind is always silent)
function setMenuSfx(on) {
  settings.menuSfx = on;
  saveSettings();
  $('set-menu-sfx').checked = on;
  $('sfx-btn').classList.toggle('off', !on);
}
$('sfx-btn').onclick = () => setMenuSfx(settings.menuSfx === false);
$('set-menu-sfx').onchange = () => setMenuSfx($('set-menu-sfx').checked);
$('sfx-btn').classList.toggle('off', settings.menuSfx === false);
const hud = new Hud();
let game = null;
let maps = [];

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden', 'out');
  restart(t, 'show');
  clearTimeout(toast.t);
  // slides out (style.css), then goes
  toast.t = setTimeout(() => { t.classList.add('out'); toast.t = setTimeout(() => t.classList.add('hidden'), 180); }, 3500);
}

// ================================================================ tabs

let activeTab = 'play';
function moveInk() {
  const btn = document.querySelector(`.tab[data-tab="${activeTab}"]`);
  const ink = $('tab-ink');
  if (!btn) return;
  ink.style.left = btn.offsetLeft + 'px';
  ink.style.width = btn.offsetWidth + 'px';
}
function showTab(tab) {
  if (tab === 'settings') { openSettingsFx(); return; }
  if (tab === 'hud') { openHudEditor(false); return; }
  if (tab === 'mouse') { openMouseFx(); return; }
  if (tab === activeTab) return;
  const old = document.querySelector(`.pane[data-pane="${activeTab}"]`);
  const next = document.querySelector(`.pane[data-pane="${tab}"]`);
  old.classList.remove('active');
  old.classList.add('leaving');
  setTimeout(() => old.classList.remove('leaving'), 450);
  next.classList.add('active');
  // re-run the staggered fly-in of the pane's lists
  for (const list of next.querySelectorAll('.stagger')) restart(list, 'stagger');
  activeTab = tab;
  for (const b of document.querySelectorAll('.tab')) b.classList.toggle('active', b.dataset.tab === tab);
  moveInk();
}
for (const b of document.querySelectorAll('.tab')) b.onclick = () => showTab(b.dataset.tab);
window.addEventListener('resize', moveInk);
requestAnimationFrame(() => requestAnimationFrame(moveInk));
document.fonts?.ready.then(moveInk);

// rotating tips in the footer
const TIPS = [
  'Tip: at 125 fps you can jump onto the 64-unit ledges.',
  'Tip: strafe-jump — hold forward + strafe, turn into it, re-jump on landing.',
  'Tip: rocket at your feet + jump = rocket jump.',
  'Tip: Quad damage also triples knockback. Quad rocket jumps go far.',
  'Tip: drop a Quake 3 .pk3 into maps/ to play its arenas.',
];
let tipI = 0;
function nextTip() { const e = $('foot-tip'); e.style.opacity = 0; setTimeout(() => { e.textContent = TIPS[tipI++ % TIPS.length]; e.style.opacity = 1; }, 400); }
nextTip();
setInterval(nextTip, 7000);

// ================================================================ profile

// newcomers get a cheeky generated callsign and a random beast (the old
// auto-picked names count as not chosen)
const OLD_AUTO = ['Fuzzy', 'Snarl', 'Whisker', 'Fang', 'Hopper', 'Tusk', 'Clawdia'];
if (!settings.name || OLD_AUTO.includes(settings.name)) { settings.name = rudeName(); saveSettings(); }
if (!settings.appearance) { settings.appearance = randomAppearance(); saveSettings(); }
let appearance = sanitizeAppearance(settings.appearance);
appearance.acc = wearable(appearance.acc); // (gear unlocked in this browser only)
let beastEditor = null; // the Sculpt / Gear pages (beastedit.js)
let presetId = Object.keys(PRESETS).find((k) => PRESETS[k].head === appearance.head && PRESETS[k].fur === appearance.fur) || null;
$('name').value = settings.name;
$('name-dice').onclick = () => {
  $('name').value = rudeName();
  $('name').dispatchEvent(new Event('input'));
  restart($('name-dice'), 'bump');
};
$('name').addEventListener('input', () => {
  settings.name = $('name').value.trim().slice(0, 16);
  saveSettings();
  updateHeroText(false);
  sendHello();
});

function setAppearance(a, { id = null, big = false } = {}) {
  appearance = sanitizeAppearance(a);
  appearance.acc = wearable(appearance.acc);
  presetId = id;
  settings.appearance = appearance;
  saveSettings();
  syncCustomizer();
  beastEditor?.sync();
  preview.rebuild(big);
  updateHeroText(big);
  sendHello();
}

function updateHeroText(animate) {
  $('me-name').textContent = settings.name || 'Beast';
  const kicker = $('hero-species'), name = $('hero-name');
  kicker.textContent = (presetId ? PRESET_NAMES[presetId] : 'Custom ' + cap(appearance.head)).toUpperCase();
  name.textContent = settings.name || 'Beast';
  // only tags that changed play their pop-in
  const tags = $('hero-tags');
  const before = [...tags.children].map((e) => e.textContent);
  const earTag = { fins: 'fins', crest: 'crest', tufts: 'ear tufts' }[appearance.ears] || appearance.ears + ' ears';
  tags.innerHTML = [appearance.body + ' build', appearance.legs + ' legs', earTag, appearance.tail + ' tail', appearance.pattern]
    .filter((t) => !/^none/.test(t)).map((t, i) => `<span style="--i:${i}"${before.includes(t) ? ' class="still"' : ''}>${esc(t)}</span>`).join('');
  if (animate) { restart(kicker, 'swap'); restart(name, 'swap'); }
}

// species cards
for (const [id, p] of Object.entries(PRESETS)) {
  const b = document.createElement('button');
  b.className = 'preset';
  b.dataset.id = id;
  b.innerHTML = `<span class="sw" style="background:radial-gradient(circle at 35% 30%, ${hex(p.belly)}, ${hex(p.fur)} 55%, ${hex(p.accent)})"></span>${PRESET_NAMES[id]}`;
  // (a species swap keeps your sculpt and gear)
  b.onclick = () => { setAppearance({ ...p, sculpt: appearance.sculpt, acc: appearance.acc }, { id, big: true }); restart(b, 'bump'); };
  $('presets').appendChild(b);
}
$('presets').classList.add('stagger');
[...$('presets').children].forEach((c, i) => c.style.setProperty('--i', i));

// part cyclers (◀ value ▶) with a sliding value animation
const cyclers = {};
for (const [part, options] of Object.entries(PARTS)) {
  const row = document.createElement('div');
  row.className = 'cycler';
  row.innerHTML = `<span class="k">${PART_LABELS[part]}</span><button aria-label="previous">◀</button><span class="v"><span></span></span><button aria-label="next">▶</button>`;
  const [prev, next] = row.querySelectorAll('button');
  const step = (d) => {
    const i = options.indexOf(appearance[part]);
    const v = options[(i + d + options.length) % options.length];
    setAppearance({ ...appearance, [part]: v });
    const span = row.querySelector('.v span');
    span.className = '';
    void span.offsetWidth;
    span.className = d > 0 ? 'next' : 'prev';
  };
  prev.onclick = () => step(-1);
  next.onclick = () => step(1);
  $('parts').appendChild(row);
  cyclers[part] = row;
}
$('parts').classList.add('stagger');
[...$('parts').children].forEach((c, i) => c.style.setProperty('--i', i));
for (const k of ['fur', 'belly', 'accent']) {
  // dragging a colour picker fires input events every frame: rebuild the
  // beast (and save + tell the server) at most every 120 ms, and once more
  // with the final colour when the drag stops
  const apply = throttle((v) => setAppearance({ ...appearance, [k]: parseInt(v.slice(1), 16) }), 120);
  $('col-' + k).addEventListener('input', (e) => apply(e.target.value));
}
$('randomize').onclick = () => { setAppearance(randomAppearance({ acc: appearance.acc }), { big: true }); restart($('randomize'), 'bump'); };

// proportion sliders (purely cosmetic): the beast rebuilds as they move,
// at most every 120 ms; a double-click puts one back
const shapeRows = {};
const shapeText = (k, v) => k === 'legs'
  ? (Math.abs(v) < 0.02 ? 'even' : v > 0 ? `legs+${Math.round(v * 55)}%` : `body+${Math.round(-v * 30)}%`)
  : `${Math.round(v * 100)}%`;
for (const [k, r] of Object.entries(SHAPE)) {
  const row = document.createElement('label');
  row.className = 'slider';
  row.innerHTML = `<span class="k">${r.label}</span><input type="range" min="${r.min}" max="${r.max}" step="0.01" aria-label="${r.label}"><span class="v"></span>`;
  const input = row.querySelector('input');
  const apply = throttle((v) => setAppearance({ ...appearance, shape: { ...appearance.shape, [k]: v } }), 120);
  input.addEventListener('input', () => { row.querySelector('.v').textContent = shapeText(k, Number(input.value)); apply(Number(input.value)); });
  input.addEventListener('dblclick', () => { input.value = r.def; input.dispatchEvent(new Event('input')); });
  $('shape').appendChild(row);
  shapeRows[k] = row;
}
$('shape-reset').onclick = () => { setAppearance({ ...appearance, shape: null }); restart($('shape-reset'), 'bump'); };

// labels and colour schemes that suit the species
const SPECIES_LABELS = { fish: { ears: 'Fins', pattern: 'Scales' }, hawk: { ears: 'Crest', pattern: 'Plumage' }, owl: { pattern: 'Plumage' } };
function paletteFor(head) {
  const list = [...(PALETTES[head] || [])];
  for (const p of Object.values(PRESETS)) if (p.head === head && !list.some((c) => c[0] === p.fur && c[1] === p.belly)) list.unshift([p.fur, p.belly, p.accent]);
  return list.slice(0, 8);
}
let paletteHead = null;
function syncPalettes() {
  if (paletteHead === appearance.head) return;
  paletteHead = appearance.head;
  const host = $('palettes');
  host.innerHTML = '';
  for (const [fur, belly, accent] of paletteFor(appearance.head)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = 'Use these colours';
    b.style.background = `radial-gradient(circle at 35% 30%, ${hex(belly)}, ${hex(fur)} 55%, ${hex(accent)})`;
    b.onclick = () => {
      const id = Object.keys(PRESETS).find((k) => PRESETS[k].head === appearance.head && PRESETS[k].fur === fur) || null;
      setAppearance({ ...appearance, fur, belly, accent }, { id });
      restart(b, 'bump');
    };
    host.appendChild(b);
  }
}

function syncCustomizer() {
  for (const part of Object.keys(PARTS)) {
    cyclers[part].querySelector('.v span').textContent = cap(appearance[part]);
    cyclers[part].querySelector('.k').textContent = SPECIES_LABELS[appearance.head]?.[part] || PART_LABELS[part];
  }
  for (const k of ['fur', 'belly', 'accent']) $('col-' + k).value = hex(appearance[k]);
  for (const b of document.querySelectorAll('.preset')) b.classList.toggle('on', b.dataset.id === presetId);
  for (const [k, row] of Object.entries(shapeRows)) {
    const input = row.querySelector('input');
    if (document.activeElement !== input) input.value = appearance.shape[k];
    row.querySelector('.v').textContent = shapeText(k, appearance.shape[k]);
  }
  syncPalettes();
}

// ================================================================ hero stage

// The beast on a lit pedestal: warm key light, cyan rim light, glowing
// floor ring and floating embers. Swapping plays a pop + flash.
const preview = (() => {
  const host = $('animal-preview');
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' }); // (the fast GPU on dual-GPU laptops, like the main view)
  r.setPixelRatio(Math.min(2, window.devicePixelRatio));
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.ACESFilmicToneMapping;
  host.appendChild(r.domElement);
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(30, 1, 1, 2000);
  cam.up.set(0, 0, 1);
  scene.add(new THREE.HemisphereLight(0xffe0c0, 0x201008, 1.1));
  const key = new THREE.DirectionalLight(0xffc890, 2.6);
  key.position.set(90, -70, 110);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x5fd8ff, 3.2);
  rim.position.set(-120, 60, 60);
  scene.add(rim);
  const back = new THREE.PointLight(0xff7a1a, 30000, 300, 2);
  back.position.set(-60, 0, 30);
  scene.add(back);

  // pedestal
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(34, 38, 6, 10), new THREE.MeshLambertMaterial({ color: 0x2a1d16, flatShading: true }));
  ped.rotation.x = Math.PI / 2; ped.position.z = -27;
  scene.add(ped);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.8, side: THREE.DoubleSide });
  const ring = new THREE.Mesh(new THREE.RingGeometry(34, 37, 48), ringMat);
  ring.position.z = -23.9;
  scene.add(ring);
  const pulseMat = new THREE.MeshBasicMaterial({ color: 0xffb040, transparent: true, opacity: 0.5, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
  const pulse = new THREE.Mesh(new THREE.RingGeometry(36, 38, 48), pulseMat);
  pulse.position.z = -23.8;
  scene.add(pulse);
  // embers
  const EMBERS = 60;
  const emberGeo = new THREE.BufferGeometry();
  const ep = new Float32Array(EMBERS * 3);
  const ev = [];
  for (let i = 0; i < EMBERS; i++) {
    ep.set([(Math.random() - 0.5) * 120, (Math.random() - 0.5) * 120, -20 + Math.random() * 90], i * 3);
    ev.push(4 + Math.random() * 10);
  }
  emberGeo.setAttribute('position', new THREE.BufferAttribute(ep, 3));
  const embers = new THREE.Points(emberGeo, new THREE.PointsMaterial({ color: 0xffa040, size: 1.6, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
  scene.add(embers);
  // swap flash
  const flash = new THREE.Mesh(new THREE.SphereGeometry(40, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  flash.position.z = 6;
  scene.add(flash);

  // the beast runs on a treadmill: obstacles slide under it (treadmill.js)
  const treadmill = window.__treadmill = new Treadmill(scene); // (debugging hook)

  // now and then it fires a few shots: the gun's own flash and smoke
  // (fireWeapon), and a quick glowing tracer out of the muzzle
  const SHOT = { sg: [0.9, 0xffc060, 0.12], rl: [0.9, 0xff8a40, 0.18], lg: [0.06, 0xb8a8ff, 0.07], rg: [1.2, 0x40ff70, 0.45], pg: [0.11, 0x6ad8ff, 0.12] }[PREVIEW_GUN] || [0.5, 0xffd070, 0.12];
  const tracers = [0, 1, 2, 3].map(() => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 1, 5),
      new THREE.MeshBasicMaterial({ color: SHOT[1], transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    m.visible = false;
    m.userData.t = 1;
    scene.add(m);
    return m;
  });
  let shotT = 0, tracerI = 0;
  const _muz = new THREE.Vector3(), _dir = new THREE.Vector3(), _yUp = new THREE.Vector3(0, 1, 0);
  function shoot(heading) {
    const w = model.weapon;
    if (!w) return;
    fireWeapon(w);
    (w.userData.muzzle || w).getWorldPosition(_muz);
    _dir.set(Math.cos(heading), Math.sin(heading), -0.05).normalize();
    const tr = tracers[tracerI++ % tracers.length];
    const len = 140;
    tr.position.copy(_muz).addScaledVector(_dir, len / 2 + 2);
    tr.quaternion.setFromUnitVectors(_yUp, _dir);
    tr.scale.set(1, len, 1);
    tr.userData.t = 0;
    tr.visible = true;
  }
  let model = null, t = 0, dragging = false, yaw = -0.6, vel = 0, lastX = 0, popT = 1, flashT = 1;
  // the camera: the whole beast, or zoomed in on its face (the Sculpt page)
  // or its upper body (Gear), from where it stands (nothing new in between)
  let focusTo = 0, focusK = 0, focusFov = 30;
  const camFar = new THREE.Vector3(205, -30, 30), lookFar = new THREE.Vector3(0, 0, 2);
  const lookNear = new THREE.Vector3(), gazePt = { x: 0, y: 0, z: 0 };
  // idle sway: a 140° arc facing the camera, slowing at each end before
  // turning back. After a drag (or a species-swap twirl) the beast is left
  // alone for 1.5 s, then eases back onto the arc from wherever it is.
  const SWAY_C = Math.atan2(-30, 205), SWAY_A = 70 * Math.PI / 180, SWAY_W = 0.3, SWAY_IDLE = 1.5;
  const wrapAngle = (a) => a - Math.round(a / (Math.PI * 2)) * Math.PI * 2;
  let swayPhase = Math.asin((yaw - SWAY_C) / SWAY_A), swaying = true, swayBlend = 1, idleT = 0;
  // the beast's head follows the mouse pointer
  let mouse = null;
  window.addEventListener('pointermove', (e) => { mouse = [e.clientX, e.clientY]; });
  const ray = new THREE.Raycaster(), plane = new THREE.Plane(), headW = new THREE.Vector3(), hit = new THREE.Vector3(), camDir = new THREE.Vector3();
  function lookAtMouse() {
    if (!mouse || !model) return null;
    const rect = host.getBoundingClientRect();
    if (!rect.width) return null;
    const ndc = new THREE.Vector2(((mouse[0] - rect.left) / rect.width) * 2 - 1, -((mouse[1] - rect.top) / rect.height) * 2 + 1);
    model.head.getWorldPosition(headW);
    cam.getWorldDirection(camDir);
    plane.setFromNormalAndCoplanarPoint(camDir, headW);
    ray.setFromCamera(ndc, cam);
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    // pull the point towards the camera so "at the screen" reads as looking out
    hit.addScaledVector(camDir, -60);
    gazePt.x = hit.x; gazePt.y = hit.y; gazePt.z = hit.z; // (the eyes follow the pointer too)
    const tl = model.root.worldToLocal(hit.clone()), hl = model.root.worldToLocal(headW.clone());
    const d = tl.sub(hl);
    return { yaw: Math.atan2(d.y, d.x), pitch: Math.atan2(d.z, Math.hypot(d.x, d.y)) };
  }
  host.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; host.setPointerCapture(e.pointerId); });
  host.addEventListener('pointermove', (e) => { if (dragging) { vel = (e.clientX - lastX) * 0.012; yaw += vel; lastX = e.clientX; } });
  host.addEventListener('pointerup', () => { dragging = false; });

  function rebuild(big = false) {
    const prev = model;
    model = new AnimalModel(appearance);
    model.adoptMotion(prev); // keep the idle animation going through restyles
    if (prev) { scene.remove(prev.root); prev.dispose(); }
    model.setWeapon(PREVIEW_GUN); // picked once per load: restyling the beast keeps it
    model.setFurShells(FUR.enabled ? 5 : 0);
    scene.add(model.root);
    // only species swaps / randomize get the pop + flash; colour and part
    // tweaks update in place
    if (big) {
      popT = 0; flashT = 0; vel += 0.25; swaying = false; idleT = 0;
      // the new beast says something (its mouth moves with the clip)
      if (settings.menuSfx !== false) audio.animal?.(appearance.head, Math.random() < 0.5 ? 'pain' : 'pain2', null, { id: 8999, gain: 0.5 });
    }
    const c = new THREE.Color(appearance.fur);
    ringMat.color.copy(c).lerp(new THREE.Color(0xff8a2a), 0.5);
  }
  function frame(dt) {
    if ($('menu').classList.contains('hidden')) return;
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    if (r.domElement.width !== Math.floor(w * r.getPixelRatio()) || r.domElement.height !== Math.floor(h * r.getPixelRatio())) r.setSize(w, h, false);
    t += dt;
    if (dragging) { swaying = false; idleT = 0; } else if (!swaying) {
      yaw += vel; vel *= 0.94;
      if ((idleT += dt) >= SWAY_IDLE) {
        // rejoin the arc at the nearest point (its end, if we're looking at the back)
        const off = wrapAngle(yaw - SWAY_C);
        yaw = SWAY_C + off;
        swayPhase = Math.asin(Math.max(-1, Math.min(1, off / SWAY_A)));
        swaying = true; swayBlend = 0; vel = 0;
      }
    }
    if (swaying) {
      swayPhase += dt * SWAY_W;
      swayBlend = Math.min(1, swayBlend + dt);
      const k = swayBlend * swayBlend * (3 - 2 * swayBlend); // ease the pull in
      yaw += (SWAY_C + SWAY_A * Math.sin(swayPhase) - yaw) * Math.min(1, dt * 6 * k);
    }
    // pop-in: overshoot scale
    popT = Math.min(1, popT + dt * 2.2);
    const s = popT < 1 ? 1 + Math.sin(popT * Math.PI) * 0.18 * (1 - popT) - (1 - popT) * 0.35 : 1;
    model.root.scale.setScalar(Math.max(0.2, s));
    const { turn, look, ...run } = treadmill.update(dt, yaw);
    model.root.rotation.z = yaw + turn; // (turns around while idling)
    if (run.firing) { if ((shotT -= dt) <= 0) { shotT = SHOT[0]; shoot(yaw + turn); } } else shotT = 0;
    for (const tr of tracers) {
      if (!tr.visible) continue;
      tr.userData.t += dt / SHOT[2];
      tr.material.opacity = Math.max(0, 1 - tr.userData.t) * 0.9;
      if (tr.userData.t >= 1) tr.visible = false;
    }
    model.root.position.z = treadmill.z;
    const lookM = look ?? lookAtMouse();
    // eye contact: the pointer, else the camera
    if (!mouse) { gazePt.x = cam.position.x; gazePt.y = cam.position.y; gazePt.z = cam.position.z; }
    if (model.gazeAt !== gazePt) model.setGaze(gazePt, 'camera');
    // the beast aims where the pointer is: up and down with the whole upper body
    // (degrees, Q3's sign: down is positive), with a little idle sway
    const aimPitch = lookM ? THREE.MathUtils.clamp(-lookM.pitch * 75, -45, 45) : Math.sin(t * 0.8) * 8 - 4;
    model.update({ dt, ...run, pitch: aimPitch, dead: false, deadTime: 0, look: lookM });
    model.setTalk(audio.voiceMouth?.(8999) || 0, dt);
    flashT = Math.min(1, flashT + dt * 3);
    flash.material.opacity = (1 - flashT) * 0.4;
    flash.scale.setScalar(0.4 + flashT * 1.4);
    // ring + embers
    const pp = (t * 0.7) % 1;
    pulse.scale.setScalar(1 + pp * 0.5);
    pulseMat.opacity = 0.5 * (1 - pp);
    const a = emberGeo.attributes.position;
    for (let i = 0; i < EMBERS; i++) {
      let z = a.getZ(i) + ev[i] * dt;
      if (z > 80) z = -20;
      a.setZ(i, z);
      a.setX(i, a.getX(i) + Math.sin(t + i) * dt * 3);
    }
    a.needsUpdate = true;
    back.intensity = 26000 + Math.sin(t * 2.3) * 5000;
    // zoomed in on the face (sculpting) or the upper body (gear)
    focusK += (focusTo - focusK) * Math.min(1, dt * 4);
    cam.position.copy(camFar);
    if (focusK > 0.001) {
      model.head.getWorldPosition(headW);
      lookNear.set(headW.x, headW.y, headW.z + (focusFov < 16 ? 4 : -6));
      const e = Math.min(1, focusK) ** 2 * (3 - 2 * Math.min(1, focusK));
      camDir.lerpVectors(lookFar, lookNear, e);
      cam.lookAt(camDir);
      cam.fov = 30 + (focusFov - 30) * e;
    } else {
      cam.lookAt(lookFar);
      cam.fov = 30;
    }
    cam.aspect = w / h;
    cam.updateProjectionMatrix();
    r.render(scene, cam);
  }
  // compile the stage's shaders (its own WebGL context) behind the boot loader
  async function warm() {
    for (const tr of tracers) tr.visible = true;
    try { await r.compileAsync(scene, cam); } finally { for (const tr of tracers) tr.visible = false; }
  }
  return { rebuild, frame, warm, focus(kind) { focusTo = kind === 'face' || kind === 'gear' ? 1 : 0; if (focusTo) focusFov = kind === 'face' ? 11 : 19; } };
})();
syncCustomizer();
// the beast parts (render/beastmesh.js): what the pedestal beast wears and
// holds, fetched from the start; the rest the match needs (guns.glb, the
// items, the other maps) comes with the match warm-up, behind the menu
// (warmup.js). The pedestal beast is built procedurally until its parts are
// in (boot waits a moment for them, so the shader warm-up compiles the real ones)
const beastParts = loadMenuMeshes(PREVIEW_GUN);
let partsIn = false;
// (rebuilt with the sculpted parts: their shaders compiled in parallel
// before it's drawn again, or the menu froze compiling them one by one)
beastParts.then(() => {
  if (partsIn) return;
  partsIn = true;
  const was = previewReady;
  previewReady = false;
  preview.rebuild();
  preview.warm().catch(() => {}).finally(() => { previewReady = was || previewReady || true; });
});
preview.rebuild();
updateHeroText(false);
beastEditor = initBeastEditor({ get: () => appearance, set: (a) => setAppearance(a), toast, preview });

// ================================================================ settings screen

// openSettings('voice') opens on that category (ui/settingspage.js); with
// none (or an event), on the last one used
function openSettings(cat) {
  $('settings').classList.remove('hidden');
  restart($('settings').querySelector('.panel'), 'panel');
  settingsPage.animate = inMenu(); // (the pause menu switches instantly)
  const named = typeof cat === 'string';
  settingsPage.show(named ? cat : settingsPage.cat, { instant: true, save: named });
  $('set-maxfps').value = String(settings.maxfps);
  $('set-res').value = String(settings.renderRes ?? 'auto');
  $('set-rendercap').value = String(settings.renderCap || 0);
  $('set-bgfps').value = String(settings.bgFps ?? 10);
  $('set-quality').value = settings.quality || 'high';
  $('set-picmip').value = settings.picmip ?? 0;
  picmipLabel();
  $('set-lights').value = settings.lights || 'high';
  $('set-sens').value = settings.sensitivity;
  $('set-fov').value = settings.fov;
  $('set-vol').value = settings.volume;
  $('set-invert').checked = settings.invert;
  $('set-autohop').checked = settings.autohop;
  $('set-speed').checked = settings.showSpeed;
  $('set-itemtimers').checked = settings.itemTimers !== false;
  $('set-fps').checked = settings.showFps;
  $('set-udp').checked = settings.udp !== false;
  $('set-rawmouse').checked = settings.rawMouse !== false;
  $('set-hitboxes').checked = !!settings.showHitboxes;
  $('set-bloom').checked = settings.bloom;
  $('set-weaponlights').checked = settings.weaponLights !== false;
  $('set-eyes').checked = settings.eyes !== false;
  $('set-mouths').checked = settings.mouths !== false;
  $('set-showgun').checked = settings.showGun !== false;
  $('set-gunpos').value = settings.gunPos === 'center' ? 'center' : 'right';
  xhPicker.sync();
  $('set-reduceflash').checked = !!settings.reduceFlash;
  $('set-relief').checked = settings.relief !== false;
  $('set-envfx').checked = settings.envFx !== false;
  $('set-envaudio').checked = settings.envAudio !== false;
  $('set-smoothlight').checked = settings.smoothLight !== false;
  $('set-fullbright').checked = !!settings.fullbright;
  $('set-fur').value = settings.fur === false ? 'off' : settings.fur === 'low' ? 'low' : 'high';
  $('set-shadows').value = settings.shadows === 'off' ? 'off' : 'blob'; // (a saved 'full' is blobs now)
  $('set-blood').value = settings.blood || 'full';
  $('set-particles').value = settings.particles || 'full';
  $('set-simpleitems').checked = !!settings.simpleItems;
  $('set-dmgnum').value = String(settings.dmgNumSize ?? 1);
  $('set-wicons').value = settings.weaponIcons === 'pictures' ? 'pictures' : 'letters';
  for (const [id, k] of [['set-hitbeep', 'hitBeep'], ['set-hitflash', 'hitFlash'], ['set-hitmarker', 'hitMarker']]) $(id).checked = settings[k] !== false;
  $('set-fullscreen').checked = settings.fullscreen;
  $('set-menu-music').checked = settings.menuMusic !== false;
  $('set-menu-sfx').checked = settings.menuSfx !== false;
  for (const key of ['weapons', 'jump', 'voice', 'self', 'music', 'ambient']) $(`set-vol-${key}`).value = settings.mix?.[key] ?? (key === 'music' || key === 'ambient' ? 0.5 : 1);
  renderBinds();
  sensInfo();
  wsensSync();
  ecolSync();
  fovInfo();
  voiceSettings.opened();
  // inertial scroll, bending rows, fade-in (ui/smoothscroll.js): the main
  // menu's Settings only; from the pause menu it stays plain and fast
  settingsScroll.enable(!game && !loadingGame);
}
function closeSettings() { $('settings').classList.add('hidden'); voiceSettings.closed(); if (game) updatePause(); }
const settingsScroll = window.__settingsScroll = new SmoothScroll($('set-body'));
const settingsPage = new SettingsPage($('settings'), { onShow: () => settingsScroll.refresh() });
// From the main menu, Settings opens and closes behind the cover sweep
// (ui/cover.js); in a match (the pause menu) it stays instant.
const inMenu = () => !game && !loadingGame;
let settingsOpener = null;
function openSettingsFx(cat) {
  if (coverBusy()) return;
  if (!inMenu() || !$('settings').classList.contains('hidden')) { openSettings(cat); return; }
  settingsOpener = document.activeElement;
  cover({ dir: 'up', swap: () => openSettings(cat), reveal: $('settings').querySelector('.panel'), focus: () => document.querySelector('#set-nav [aria-selected=true]') });
}
function closeSettingsFx() {
  if (coverBusy() || $('settings').classList.contains('hidden')) return;
  if (!inMenu()) { closeSettings(); return; }
  const back = settingsOpener?.isConnected && settingsOpener !== document.body ? settingsOpener : document.querySelector('.tab[data-tab="settings"]');
  cover({ dir: 'down', swap: closeSettings, reveal: document.querySelector('#menu .menu-main'), focus: back });
}
// the voice chat section: mic picker, test and level meter (voice.js)
const voiceSettings = initVoiceSettings(audio);

// "Test graphics": benchmark and tune the settings (gfxtest.js), menu only
const gfx = window.__gfx = new GfxTest({ renderer, audio, onEnd: () => {} });
function runGfxTest() {
  if (game || loadingGame || gfx.active || lab.active) { toast('Run the graphics test from the main menu'); return; }
  closeSettings();
  bake.paused = true; // (no warm-up work while it measures)
  gfx.run().finally(() => { bake.paused = false; bake.poke(); });
}
$('gfx-test').onclick = runGfxTest;

// "Customize HUD" (hudeditor.js): the HUD over the menu's live arena, with a
// fake match running through it; in a match (the pause menu's Settings),
// over the game itself with its real HUD
const hudEditor = window.__hudEditor = new HudEditor({
  hud,
  // back where it was opened from: Settings, or the menu's HUD tab
  onClose: (save, live) => {
    if (live) { openSettings('hud'); $('hud-edit').focus(); return; } // (back to the pause menu's Settings)
    $('menu').classList.remove('hidden');
    if (hudFromSettings) { openSettings(); $('hud-edit').focus(); } else document.querySelector('.tab[data-tab="hud"]')?.focus();
  },
  // in and out behind the cover sweep (ui/cover.js)
  transition: (swap) => cover({ dir: 'down', swap }).then((ran) => { if (!ran) swap(); }),
});
let hudFromSettings = false;
// from Settings ("Customize HUD") or the menu's own HUD tab
function openHudEditor(fromSettings) {
  if (loadingGame) return;
  if (coverBusy() || hudEditor.active) return;
  if (game) {
    // in a match: straight over the game (the pause screen out of the way)
    hudFromSettings = true;
    closeSettings();
    $('pause').classList.add('hidden');
    hudEditor.open({ live: true });
    return;
  }
  hudFromSettings = fromSettings;
  cover({ dir: 'up', swap: () => { closeSettings(); $('menu').classList.add('hidden'); hudEditor.open(); } });
}
$('hud-edit').onclick = () => openHudEditor(true);
// the crosshair: type, colour, size... (crosshair.js), applied as it changes
const xhPicker = crosshairPicker($('set-crosshair'), () => sanitizeCrosshair(settings.crosshair), (c) => {
  settings.crosshair = isDefaultCrosshair(c) ? null : c;
  applyCrosshair(settings.crosshair);
  saveSettings();
});
$('pause-settings').onclick = openSettings;
$('close-settings').onclick = closeSettingsFx;

// Mouse: a Logitech mouse's DPI, polling, onboard profile and lighting over
// WebHID, and its cm/360 in the game (mouse/panel.js, loaded the first time
// it opens). Menu only; in and out behind the cover sweep like Settings.
let mousePanel = null, mouseOpener = null;
function openMouseFx() {
  if (coverBusy() || !inMenu() || !$('mouse').classList.contains('hidden')) return;
  mouseOpener = document.activeElement;
  cover({
    dir: 'up',
    swap: async () => {
      try {
        mousePanel ??= await import('./mouse/panel.js');
        mousePanel.openMousePanel($('mouse'));
      } catch (err) {
        console.warn('mouse panel', err);
        toast('The mouse page couldn’t load. Check the connection and try again.');
      }
    },
    reveal: $('mouse').querySelector('.panel'),
    focus: () => ($('mouse').classList.contains('hidden') ? document.querySelector('.tab[data-tab="mouse"]') : document.querySelector('#ms-nav [aria-selected=true]')),
  });
}
function closeMouseFx() {
  if (coverBusy() || $('mouse').classList.contains('hidden')) return;
  const back = mouseOpener?.isConnected && mouseOpener !== document.body ? mouseOpener : document.querySelector('.tab[data-tab="mouse"]');
  const close = () => { mousePanel?.closeMousePanel(); $('mouse').classList.add('hidden'); };
  if (!inMenu()) { close(); return; }
  cover({ dir: 'down', swap: close, reveal: document.querySelector('#menu .menu-main'), focus: back });
}
$('close-mouse').onclick = closeMouseFx;

// Movement Lab (lab.js): strafe jumping on an endless floor with the
// teaching overlays, all on this machine (no server). In and out behind
// the cover sweep like Settings; it draws through the menu's loop.
const lab = new MovementLab({ renderer, input, audio, track: (e, d) => track(e, d), onExit: () => closeLabFx() });
let labOpener = null;
function openLabFx() {
  if (coverBusy() || !inMenu() || lab.active || gfx.active || hudEditor.active) return;
  labOpener = document.activeElement;
  audio.unlock();
  cover({
    dir: 'up',
    swap: () => { closeSettings(); $('menu').classList.add('hidden'); audio.music(null); bake.paused = true; bake.showNote(null); lab.open(appearance); },
  });
}
function closeLabFx() {
  if (coverBusy() || !lab.active) return;
  cover({
    dir: 'down',
    swap: () => {
      lab.close();
      bake.paused = false; bake.poke();
      $('menu').classList.remove('hidden');
      if (settings.menuMusic !== false) audio.music('menu');
      requestAnimationFrame(moveInk);
    },
    reveal: document.querySelector('#menu .menu-main'),
    focus: labOpener?.isConnected ? labOpener : $('lab-btn'),
  });
}
$('lab-btn').onclick = openLabFx;
$('mouse').addEventListener('mousedown', (e) => { if (e.target === $('mouse')) closeMouseFx(); });
$('settings').addEventListener('mousedown', (e) => { if (e.target === $('settings')) closeSettingsFx(); });
$('reset-binds').onclick = () => { resetBinds(); renderBinds(); };

function sensInfo() {
  const cm = 360 / (settings.sensitivity * 0.022) / 800 * 2.54;
  $('sens-info').textContent = `${(settings.sensitivity * 0.022).toFixed(3)}° per count · ≈ ${cm.toFixed(1)} cm / 360° at 800 DPI`;
}
const numSetting = (id, key, min, max) => $(id).addEventListener('change', () => {
  const v = Number($(id).value);
  if (Number.isFinite(v)) { settings[key] = Math.max(min, Math.min(max, v)); saveSettings(); sensInfo(); wsensSync(); }
});
numSetting('set-sens', 'sensitivity', 0.05, 50);
numSetting('set-fov', 'fov', 60, 130);
// sliders beside the number fields (ui/controls.js). Sensitivity runs from
// 0.1 to 20 on a log scale bent so that Q3's usual 1 to 8 gets 70% of the
// travel; the field still takes anything from 0.05 to 50.
const SENS_KNOTS = [[0, 0.1], [0.15, 1], [0.85, 8], [1, 20]];
function sensFromT(t) {
  for (let i = 1; i < SENS_KNOTS.length; i++) {
    const [t1, s1] = SENS_KNOTS[i - 1], [t2, s2] = SENS_KNOTS[i];
    if (t <= t2 || i === SENS_KNOTS.length - 1) return s1 * (s2 / s1) ** Math.max(0, Math.min(1, (t - t1) / (t2 - t1)));
  }
}
function tFromSens(s) {
  s = Math.max(0.1, Math.min(20, s));
  for (let i = 1; i < SENS_KNOTS.length; i++) {
    const [t1, s1] = SENS_KNOTS[i - 1], [t2, s2] = SENS_KNOTS[i];
    if (s <= s2 || i === SENS_KNOTS.length - 1) return t1 + (t2 - t1) * Math.log(s / s1) / Math.log(s2 / s1);
  }
}
const roundSens = (s) => (s < 1 ? Math.round(s * 100) / 100 : Math.round(s * 20) / 20);
pairRange($('set-sens-range'), $('set-sens'), { toNum: (v) => roundSens(sensFromT(v / 1000)), toRange: (s) => Math.round(tFromSens(s) * 1000) });
// Pro: per-weapon sensitivity (weaponsens.js). A row per weapon, the same
// slider and number field as the global one; an empty field (or "Global")
// means the weapon uses the global sensitivity.
const wsensRows = new Map();
function wsensSet(w, v) {
  settings.weaponSens = { ...sanitizeWeaponSens(settings.weaponSens), [w]: clampSens(v) };
  saveSettings();
  wsensSync();
}
for (const w of WEAPON_ORDER) {
  const name = WEAPONS[w].name;
  const row = document.createElement('div');
  row.className = 'lbl wsens-row';
  row.innerHTML = `<span class="wsens-name" id="wsens-lbl-${w}"><i class="wsens-ico" aria-hidden="true">${WEAPON_ICONS[w] || ''}</i>${name} <span class="hint wsens-state"></span></span>
    <div class="range-num">
      <input type="range" min="0" max="1000" step="1" aria-labelledby="wsens-lbl-${w}" data-bubble="#wsens-${w}">
      <input id="wsens-${w}" type="number" step="0.05" min="${SENS_MIN}" max="${SENS_MAX}" aria-label="${name} sensitivity (exact value; empty uses the global sensitivity)">
      <button type="button" class="btn ghost small wsens-global" aria-label="${name}: use the global sensitivity">Global</button>
    </div>`;
  const [range, num] = row.querySelectorAll('input');
  pairRange(range, num, { toNum: (v) => roundSens(sensFromT(v / 1000)), toRange: (v) => Math.round(tFromSens(v) * 1000) });
  num.addEventListener('change', () => wsensSet(w, num.value));
  row.querySelector('.wsens-global').onclick = () => wsensSet(w, null);
  $('wsens-rows').appendChild(row);
  wsensRows.set(w, { row, range, num, state: row.querySelector('.wsens-state'), btn: row.querySelector('.wsens-global') });
}
// the rows from settings: own values in the field, unset ones show the global
// value greyed (placeholder) with the slider where the global one sits
function wsensSync() {
  const ws = settings.weaponSens = sanitizeWeaponSens(settings.weaponSens);
  const g = clampSens(settings.sensitivity) ?? 3;
  $('set-wsens').checked = ws.enabled;
  $('wsens-body').hidden = !ws.enabled;
  $('wsens-info').textContent = `Empty uses the global sensitivity (${g}, under Controls). Applies the moment you switch weapons; spectating always uses the global one.`;
  for (const [w, r] of wsensRows) {
    const own = ws[w];
    r.num.value = own == null ? '' : String(own);
    r.num.placeholder = String(g);
    if (own == null) r.range.value = String(Math.round(tFromSens(g) * 1000));
    r.row.classList.toggle('own', own != null);
    r.state.textContent = own == null ? '· uses global' : `· ${(own / g).toFixed(2)}× global`;
    r.btn.disabled = own == null;
  }
}
$('set-wsens').onchange = () => {
  settings.weaponSens = { ...sanitizeWeaponSens(settings.weaponSens), enabled: $('set-wsens').checked };
  saveSettings();
  wsensSync();
  settingsScroll.refresh();
};
$('wsens-reset').onclick = () => {
  settings.weaponSens = { ...sanitizeWeaponSens(null), enabled: settings.weaponSens?.enabled === true };
  saveSettings();
  wsensSync();
};
wsensSync();

// Pro: forced enemy colours (enemycolor.js); the game picks changes up
// every frame (ClientGame.forcedLooks)
function ecolSet(patch) {
  settings.enemyColors = sanitizeEnemyColors({ ...settings.enemyColors, ...patch });
  saveSettings();
  ecolSync();
}
function ecolRow(root, key, label) {
  root.innerHTML = `<span class="xh-dl">${label}</span>
    <label class="swatch xh-pick" title="Any colour"><input type="color" aria-label="${label} colour (any)"></label>
    ${ENEMY_SWATCHES.map(([c, name]) => `<button type="button" class="xh-sw" data-c="${c}" style="--c:${c}" title="${name}" aria-label="${label}: ${name}"></button>`).join('')}`;
  root.querySelector('input[type=color]').oninput = (e) => ecolSet({ [key]: e.target.value });
  for (const b of root.querySelectorAll('.xh-sw')) b.onclick = () => ecolSet({ [key]: b.dataset.c });
}
ecolRow($('ecol-colors'), 'color', 'Enemies');
ecolRow($('ecol-team-colors'), 'teamColor', 'Team');
function ecolSync() {
  const ec = settings.enemyColors = sanitizeEnemyColors(settings.enemyColors);
  $('set-ecol').checked = ec.enabled;
  $('ecol-body').hidden = !ec.enabled;
  $('set-ecol-bright').checked = ec.bright;
  $('set-ecol-team').checked = ec.team;
  $('ecol-team-colors').hidden = !ec.team;
  for (const [id, key] of [['ecol-colors', 'color'], ['ecol-team-colors', 'teamColor']]) {
    const root = $(id);
    root.querySelector('input[type=color]').value = ec[key];
    for (const b of root.querySelectorAll('.xh-sw')) {
      b.classList.toggle('on', b.dataset.c === ec[key]);
      b.setAttribute('aria-pressed', String(b.dataset.c === ec[key]));
    }
  }
}
$('set-ecol').onchange = () => { ecolSet({ enabled: $('set-ecol').checked }); settingsScroll.refresh(); };
$('set-ecol-bright').onchange = () => ecolSet({ bright: $('set-ecol-bright').checked });
$('set-ecol-team').onchange = () => { ecolSet({ team: $('set-ecol-team').checked }); settingsScroll.refresh(); };
ecolSync();
pairRange($('set-fov-range'), $('set-fov'));
for (const b of $('fov-ticks').querySelectorAll('button')) {
  b.onclick = () => { $('set-fov-range').value = b.dataset.v; $('set-fov-range').dispatchEvent(new Event('input')); };
}
// what the Q3-style 4:3 FOV comes to on this screen
function fovInfo() {
  const rad = Math.PI / 180, h = Number(settings.fov) || 90;
  const v = 2 * Math.atan(Math.tan(h * rad / 2) * 3 / 4);
  const aspect = innerWidth / Math.max(1, innerHeight);
  const wide = 2 * Math.atan(Math.tan(v / 2) * aspect);
  $('fov-info').textContent = `${Math.round(wide / rad)}° wide on this screen · ${Math.round(v / rad)}° vertical`;
}
$('set-fov').addEventListener('change', fovInfo);
$('set-maxfps').onchange = () => { settings.maxfps = Number($('set-maxfps').value); saveSettings(); };
$('set-rendercap').onchange = () => { settings.renderCap = Number($('set-rendercap').value); saveSettings(); };
$('set-bgfps').onchange = () => { settings.bgFps = FOCUS.bgFps = Number($('set-bgfps').value); saveSettings(); };
// r_picmip: surface detail, applied live (the menu arena shows it)
function picmipLabel() {
  const v = Number(settings.picmip ?? 0);
  $('picmip-v').textContent = v === 0 ? '0 · full detail' : v >= 10 ? '10 · flat colours' : String(v);
}
$('set-picmip').oninput = () => { settings.picmip = Number($('set-picmip').value); setPicmip(settings.picmip); picmipLabel(); saveSettings(); };
setPicmip(settings.picmip ?? 0);
// r_fullbright: the world's unlit colours and an even light on models, live
$('set-fullbright').onchange = () => { settings.fullbright = $('set-fullbright').checked; setFullbright(settings.fullbright); saveSettings(); };
for (const [id, k] of [['set-hitbeep', 'hitBeep'], ['set-hitflash', 'hitFlash'], ['set-hitmarker', 'hitMarker']]) $(id).onchange = () => { settings[k] = $(id).checked; saveSettings(); }; // (apply at once)
$('set-wicons').onchange = () => { settings.weaponIcons = $('set-wicons').value; saveSettings(); hud.refreshWeaponIcons(); }; // (at once)
$('set-dmgnum').onchange = () => { settings.dmgNumSize = Number($('set-dmgnum').value); saveSettings(); }; // (applies at once)
$('set-simpleitems').onchange = () => { settings.simpleItems = $('set-simpleitems').checked; saveSettings(); }; // (the next map builds its pickups this way)
$('set-particles').onchange = () => { settings.particles = $('set-particles').value; PARTICLES.k = particleLevel(settings.particles); saveSettings(); };
PARTICLES.k = particleLevel(settings.particles);
setFullbright(!!settings.fullbright);
$('set-quality').onchange = () => { settings.quality = $('set-quality').value; saveSettings(); };
$('set-lights').onchange = () => { settings.lights = $('set-lights').value; saveSettings(); };
$('set-blood').onchange = () => { settings.blood = $('set-blood').value; saveSettings(); }; // (applies at once)
$('set-gunpos').onchange = () => { settings.gunPos = $('set-gunpos').value; saveSettings(); };
$('set-shadows').onchange = () => { settings.shadows = $('set-shadows').value; saveSettings(); };
$('set-fur').onchange = () => { const v = $('set-fur').value; settings.fur = v === 'off' ? false : v === 'low' ? 'low' : true; saveSettings(); };
$('set-res').onchange = () => {
  const v = $('set-res').value;
  settings.renderRes = v === 'auto' || v === 'auto125' || v === 'native' ? v : Number(v);
  saveSettings();
  resize(); // (applies at once, in the menu or a match)
};
$('set-vol').oninput = () => { settings.volume = Number($('set-vol').value); audio.setVolume(settings.volume); saveSettings(); };
// sound mixer: weapons, jumps, animal voices, and everything you make yourself
for (const key of ['weapons', 'jump', 'voice', 'self', 'music', 'ambient']) {
  const el = $(`set-vol-${key}`);
  el.oninput = () => {
    settings.mix = { ...settings.mix, [key]: Number(el.value) };
    audio.setMix(settings.mix);
    saveSettings();
  };
}
for (const [id, key] of [['set-smoothlight', 'smoothLight'], ['set-invert', 'invert'], ['set-autohop', 'autohop'], ['set-speed', 'showSpeed'], ['set-itemtimers', 'itemTimers'], ['set-fps', 'showFps'], ['set-hitboxes', 'showHitboxes'], ['set-rawmouse', 'rawMouse'], ['set-bloom', 'bloom'], ['set-relief', 'relief'], ['set-envfx', 'envFx'], ['set-envaudio', 'envAudio'], ['set-weaponlights', 'weaponLights'], ['set-showgun', 'showGun'], ['set-eyes', 'eyes'], ['set-mouths', 'mouths']]) {
  $(id).onchange = () => { settings[key] = $(id).checked; saveSettings(); if (key === 'eyes' || key === 'mouths') furFromSettings(settings, PERF.fast); };
}
$('set-udp').onchange = () => { settings.udp = $('set-udp').checked; saveSettings(); net.setUdp(settings.udp); };
// reduce flashing: the HUD's blinking animations stop (style.css html.reduce-flash)
const applyReduceFlash = () => document.documentElement.classList.toggle('reduce-flash', !!settings.reduceFlash);
$('set-reduceflash').onchange = () => { settings.reduceFlash = $('set-reduceflash').checked; saveSettings(); applyReduceFlash(); };
applyReduceFlash();
// the menu's beast shows the fur switch straight away
$('set-fur').addEventListener('change', () => { furFromSettings(settings, PERF.fast); preview.rebuild(); });

// ---------------------------------------------------------------- fullscreen
// The setting is remembered: with it on, entering a match (a click, which
// browsers require) goes fullscreen too.
const isFullscreen = () => !!document.fullscreenElement;
function enterFullscreen() {
  if (isFullscreen() || !document.documentElement.requestFullscreen) return;
  document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}
function toggleFullscreen() {
  if (isFullscreen()) document.exitFullscreen().catch(() => {});
  else enterFullscreen();
}
$('fs-btn').onclick = () => {
  toggleFullscreen();
  settings.fullscreen = !isFullscreen(); // the state it's about to have
  saveSettings();
};
$('pause-fs').onclick = () => { toggleFullscreen(); };
$('set-fullscreen').onchange = () => {
  settings.fullscreen = $('set-fullscreen').checked;
  saveSettings();
  if (settings.fullscreen) enterFullscreen(); else if (isFullscreen()) document.exitFullscreen().catch(() => {});
};
document.addEventListener('fullscreenchange', () => {
  document.body.classList.toggle('is-fullscreen', isFullscreen());
  // the pointer lock needs a click again after the switch in some browsers
  if (game && isFullscreen() && !input.locked && !game.paused) input.lock();
});

function renderBinds() {
  const t = $('binds');
  t.innerHTML = '';
  for (const [action, label] of ACTIONS) {
    const tr = t.insertRow();
    tr.insertCell().textContent = label;
    for (const slot of [0, 1]) {
      const td = tr.insertCell();
      const b = document.createElement('button');
      b.textContent = keyLabel(settings.binds[action]?.[slot]);
      b.onclick = (e) => {
        e.stopPropagation();
        b.classList.add('wait');
        b.textContent = 'press…';
        // Backspace clears the slot
        const clear = (ev) => { if (ev.code === 'Backspace') { ev.preventDefault(); ev.stopImmediatePropagation(); input.capture = null; document.removeEventListener('keydown', clear, true); bind(action, slot, null); renderBinds(); } };
        document.addEventListener('keydown', clear, true);
        // ignore the click that opened capture
        setTimeout(() => input.captureNext((code) => {
          document.removeEventListener('keydown', clear, true);
          if (code !== undefined) bind(action, slot, code);
          renderBinds();
        }), 0);
      };
      td.appendChild(b);
    }
  }
}

// ================================================================ weapon options

function buildWeaponPicker(boxId, selectId) {
  const box = $(boxId);
  box.innerHTML = '';
  for (const w of WEAPON_ORDER) {
    const l = document.createElement('label');
    l.className = 'wpick';
    l.innerHTML = `<input type="checkbox" value="${w}"${DEFAULT_WEAPONS.includes(w) ? ' checked' : ''}>${WEAPON_ICONS[w]}<span>${WEAPONS[w].short}</span>`;
    const cb = l.querySelector('input');
    const sync = () => l.classList.toggle('on', cb.checked);
    cb.onchange = () => { sync(); restart(l, 'bump'); };
    sync();
    box.appendChild(l);
  }
  const sel = $(selectId);
  for (const [k, v] of Object.entries(LOADOUTS)) sel.add(new Option(v, k));
  return {
    get: () => [...box.querySelectorAll('input:checked')].map((i) => i.value),
    set: (list) => { for (const l of box.querySelectorAll('.wpick')) { const i = l.querySelector('input'); i.checked = list.includes(i.value); l.classList.toggle('on', i.checked); } },
  };
}
BOT_SKILLS.forEach((n, i) => $('host-skill').add(new Option(n, i)));
// ---- game modes: picker, default limits, a one-line explanation
const MODE_HINTS = {
  ffa: 'Everyone for themselves.',
  tdm: 'Red vs Blue. No friendly fire; your team frags are the score.',
  ctf: 'Grab the enemy flag and bring it to yours while yours is home.',
  tourney: '1v1: two fight, everyone else waits in line. The loser goes to the back.',
  ra: 'Rounds, last one standing, no respawns. All weapons, 100/100, no pickups, no self damage. Winner stays.',
  ca: 'Clan Arena: team rounds, no respawns. All weapons, 100 health + 150 armor, no pickups, no self or team damage.',
  ft: 'Freeze Tag: team rounds on the normal map. The fallen freeze; stand by a frozen teammate for 3 s to thaw them. Freeze the whole enemy team to win the round.',
};
const MODE_LIMIT = { ffa: 20, tdm: 50, ctf: 0, tourney: 10, ra: 5, ca: 7, ft: 7 };
for (const id of ['room-mode', 'host-mode']) for (const m of MODE_IDS) $(id).add(new Option(MODES[m].name, m));
function showModeFields(fromUser = true) {
  const m = $('room-mode').value;
  $('room-mode-hint').textContent = MODE_HINTS[m];
  $('room-caps-lbl').classList.toggle('hidden', m !== 'ctf');
  $('room-frags-lbl').querySelector('span').textContent = MODES[m].rounds ? 'Rounds to win' : m === 'tdm' ? 'Team frag limit' : 'Frag limit';
  if (fromUser) $('room-frags').value = MODE_LIMIT[m];
}
$('room-mode').onchange = () => {
  // every weapon is the arena modes' start, not a mode's leftover
  $('room-loadout').value = ['ra', 'ca'].includes($('room-mode').value) ? 'all' : 'standard';
  showModeFields(true); serverCapacity(lastCapacity);
};
// where the match runs: the server, or this browser (peer-to-peer)
const HOST_HINTS = {
  server: 'Runs on the Beastwars server: fair for everyone, and it goes on when you leave.',
  p2p: 'Runs in your browser and players connect straight to you: best for friends and LAN. It ends when you leave, and as the host you could cheat.',
};
function showHostHint() {
  try { localStorage.setItem('beastwars.hostOn', $('room-host').value); } catch { /* storage off */ }
  $('room-host-hint').textContent = HOST_HINTS[$('room-host').value] || '';
}
try { if (localStorage.getItem('beastwars.hostOn') === 'p2p') $('room-host').value = 'p2p'; } catch { /* storage off */ }
$('room-host').onchange = showHostHint;
showHostHint();
// Our servers run a few arenas at most, capped per pool (server/pools.js):
// 1v1 arenas and FFA / team ones. When the selected mode's pool is full,
// new arenas are hosted peer-to-peer. (Older servers only sent totals.)
let lastCapacity = null;
const POOL_NAMES = { duel: '1v1', arena: 'FFA / team' };
function serverCapacity(m) {
  if (m?.serverMax == null) return;
  lastCapacity = m;
  const pool = $('room-mode').value === 'tourney' ? 'duel' : 'arena';
  const cap = m.serverPools?.[pool] || { rooms: m.serverRooms, max: m.serverMax };
  const name = m.serverPools ? `${POOL_NAMES[pool]} ` : '';
  const full = cap.rooms >= cap.max;
  const opt = $('room-host').querySelector('option[value="server"]');
  opt.disabled = full;
  opt.textContent = full ? `Server (full: ${cap.rooms}/${cap.max} ${name}arenas)` : `Server (recommended, ${cap.max - cap.rooms} of ${cap.max} ${name}arenas free)`;
  if (full && $('room-host').value === 'server') {
    $('room-host').value = 'p2p';
    $('room-host-hint').textContent = `Our ${name}servers are full right now, so this arena runs on your computer: ` + HOST_HINTS.p2p;
  } else if (!full) $('room-host-hint').textContent = HOST_HINTS[$('room-host').value] || '';
}
showModeFields(false);

// Map pickers grouped by pack, the author next to each arena
function fillMapSelects(list) {
  for (const sel of [$('room-map'), $('host-map')]) {
    const keep = sel.value;
    sel.innerHTML = '';
    // grouped by kind of map (1on1, team, CTF, Rocket Arena...), A to Z inside
    const ORDER = ['Tourney', 'Free For All', 'Team Deathmatch', 'CTF', 'Rocket Arena 1v1', 'Rocket Arena Team'];
    const LABEL = { Tourney: '1on1 · Tourney', 'Free For All': 'Free For All', 'Team Deathmatch': 'Team Deathmatch', CTF: 'Capture the Flag', 'Rocket Arena 1v1': 'Rocket Arena · 1on1', 'Rocket Arena Team': 'Rocket Arena · Team' };
    const groups = new Map();
    for (const mp of list) {
      const g = !mp.pack ? 'Beastwars originals' : mp.type || 'Other maps';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(mp);
    }
    const rank = (g) => (g === 'Beastwars originals' ? -1 : ORDER.includes(g) ? ORDER.indexOf(g) : ORDER.length);
    for (const [g, maps] of [...groups].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))) {
      const og = document.createElement('optgroup');
      og.label = LABEL[g] || g;
      maps.sort((a, b) => a.name.localeCompare(b.name));
      for (const mp of maps) {
        const by = mp.credit?.author ? ` by ${mp.credit.author}` : '';
        og.appendChild(new Option(`${mp.name}${by}`, mp.id));
      }
      sel.appendChild(og);
    }
    if (keep && list.some((m) => m.id === keep)) sel.value = keep;
  }
  showMapCredit();
  renderCredits(list);
}

// "Eat The Rocket by QPsiren · M3A Map Pack 2, 2001 · readme"
function creditLine(mp) {
  const c = mp?.credit;
  if (!c) return '';
  const who = c.author ? `by <b>${esc(c.author)}</b>${c.uncertain ? '<sup title="' + esc(c.uncertain) + '">?</sup>' : ''}` : '';
  const pack = `${mp.type ? `<span class="map-type">${esc(mp.type)}</span> ` : ''}${esc(c.pack)}${c.year ? ', ' + c.year : ''}`;
  const readme = c.readme ? ` · <a href="${esc(c.readme)}" target="_blank" rel="noopener">readme</a>` : '';
  return `${esc(mp.name)} ${who} · ${pack}${readme}`;
}
function showMapCredit() {
  const mp = (maps.length ? maps : MAP_LIST).find((m) => m.id === $('room-map').value);
  $('map-credit').innerHTML = creditLine(mp);
}
$('room-map').addEventListener('change', () => {
  showMapCredit();
  // Rocket Arena maps are built for spawning with every weapon (RA3 has
  // no weapon pickups; upper decks are rocket-jump only)
  const mp = (maps.length ? maps : MAP_LIST).find((m) => m.id === $('room-map').value);
  // each map suggests its own mode (and Rocket Arena its all-weapons start)
  const suggest = !mp?.type ? null : mp.type.startsWith('Rocket Arena') ? 'ra' : { Tourney: 'tourney', 'Free For All': 'ffa', 'Team Deathmatch': 'tdm', CTF: 'ctf' }[mp.type];
  if (suggest) { $('room-mode').value = suggest; showModeFields(true); }
  if (suggest) $('room-loadout').value = suggest === 'ra' ? 'all' : 'standard';
  prefetchMaps((maps.length ? maps : MAP_LIST).filter((m) => m.id === $('room-map').value));
  bake.poke(); // warm up for this arena instead (warmup.js)
});

// the full list in Settings, one block per pack
function renderCredits(list) {
  const packs = new Map();
  for (const mp of list) if (mp.credit) {
    if (!packs.has(mp.pack)) packs.set(mp.pack, []);
    packs.get(mp.pack).push(mp);
  }
  $('map-credits').innerHTML = [...packs.values()].map((arenas) => {
    const c = arenas[0].credit;
    const byArena = arenas.map((m) => `<li>${esc(m.name)}${m.credit.author ? ` <span>by ${esc(m.credit.author)}${m.credit.uncertain ? ' (probably)' : ''}</span>` : ''}</li>`).join('');
    const extra = [c.note && esc(c.note), c.textures && `Textures: ${esc(c.textures)}`, c.thanks && `Thanks: ${esc(c.thanks)}`].filter(Boolean).map((t) => `<div class="hint">${t}</div>`).join('');
    const contact = c.contact ? ` · ${/^https?:/.test(c.contact) ? `<a href="${esc(c.contact)}" target="_blank" rel="noopener">${esc(c.contact.replace(/^https?:\/\//, ''))}</a>` : esc(c.contact)}` : '';
    const type = arenas[0].type ? `<span class="map-type">${esc(arenas[0].type)}</span>` : '';
    return `<div class="credit-pack"><div class="credit-title">${esc(c.pack)}${c.year ? ` <small>${c.year}</small>` : ''} ${type}</div>
      <div class="credit-by">${c.packAuthor ? `by ${esc(c.packAuthor)}` : ''}${contact}${c.readme ? ` · <a href="${esc(c.readme)}" target="_blank" rel="noopener">original readme</a>` : ''}</div>
      <ul>${byArena}</ul>${extra}</div>`;
  }).join('');
}
// offline: the arenas the server listed last time (the ones this browser
// has downloaded play from the offline cache)
fillMapSelects((() => { try { return JSON.parse(localStorage.getItem('beastwars.maps')) || MAP_LIST; } catch { return MAP_LIST; } })());

const roomWeapons = buildWeaponPicker('room-weapons', 'room-loadout');
const hostWeapons = buildWeaponPicker('host-weapons', 'host-loadout');
$('create-toggle').onclick = () => $('create-card').classList.toggle('open');

// ================================================================ lobby

const status = $('conn-status');
function setConn(state, text) {
  const dot = $('conn-dot');
  dot.classList.toggle('ok', state === 'ok');
  dot.classList.toggle('bad', state === 'bad');
  if (text) status.textContent = text;
}
function sendHello() { net.send({ type: 'hello', name: settings.name || 'Beast', appearance }); }

function renderRooms(rooms, total = rooms.length) {
  const ul = $('room-list');
  ul.innerHTML = '';
  ul.classList.remove('stagger');
  if (!rooms.length) {
    ul.innerHTML = '<li class="empty">No open arenas yet — host one below.</li>';
    return;
  }
  if (total > rooms.length) {
    const more = document.createElement('li');
    more.className = 'more';
    more.textContent = `${rooms.length} of ${total} open arenas shown`;
    queueMicrotask(() => ul.appendChild(more));
  }
  rooms.forEach((r, i) => {
    const li = document.createElement('li');
    li.className = 'room';
    li.style.setProperty('--i', i);
    const mapName = maps.find((m) => m.id === r.map)?.name ?? r.map;
    const weps = (r.weapons || WEAPON_ORDER).map((w) => WEAPON_ICONS[w]).join('');
    li.innerHTML = `<div class="room-name">${esc(r.name)}</div>
      <div class="room-meta"><span class="code">${esc(r.code)}</span><span>${esc(mapName)}</span>
        <span class="fill-bar" title="${r.players}/${r.maxPlayers} players"><i style="width:${(r.players / r.maxPlayers) * 100}%"></i></span>${r.players}/${r.maxPlayers}${r.watchers ? `<span class="watch-count" title="${r.watchers} watching">${ICONS.eye}${r.watchers}</span>` : ''}
        <span class="map-type">${esc(MODES[r.mode]?.short || 'FFA')}</span>${r.p2p ? `<span class="map-type p2p-tag" title="Player-hosted: runs in ${esc(r.host)}'s browser and ends if they leave">P2P · ${esc(r.host)}</span>` : ''}<span>${r.fraglimit || '∞'} ${MODES[r.mode]?.rounds ? 'rounds' : 'frags'}</span>${r.promode ? '<span title="CPM movement, armor and item rules">ProMode</span>' : ''}${r.hitboxes === 'classic' ? '<span title="Hits are the Q3 box in every room; here the blood goes on the box too">Box blood</span>' : ''}${r.headshots ? '<span title="Hitscan headshots do 1.5x damage">Headshots</span>' : ''}${r.powerups === false ? '' : `<span title="powerups">${ICONS.quad}</span>`}${r.loadout === 'all' ? '<span>all weapons</span>' : ''}
        <span class="room-weps">${weps}</span></div>`;
    const full = r.players >= r.maxPlayers;
    const actions = document.createElement('div');
    actions.className = 'room-actions';
    const b = document.createElement('button');
    b.className = 'btn small' + (full ? '' : ' cta');
    b.textContent = full ? 'Full' : 'Join';
    b.disabled = full;
    b.onclick = () => join(r.code);
    // watch: spectate only, no slot taken (so full arenas can be watched too)
    const w = document.createElement('button');
    w.className = 'btn ghost small watch';
    w.textContent = 'Watch';
    w.title = 'Spectate only: fly around or follow players, without taking a slot';
    w.onclick = () => join(r.code, true);
    actions.append(b, w);
    li.appendChild(actions);
    ul.appendChild(li);
  });
  restart(ul, 'stagger');
}

// watch: join spectate-only (fly around / follow players; doesn't take a slot)
function join(code, watch = false) {
  // (offline the request goes nowhere and the loader would never lift)
  if (!net.connected) { toast('Not connected to the server: joining a room needs it (solo play works offline)'); return; }
  audio.unlock();
  if (settings.fullscreen) enterFullscreen();
  sendHello();
  setConn('ok', watch ? 'Joining as a spectator…' : 'Joining…');
  showMatchLoader(watch ? 'Watching' : 'Joining');
  input.lock(); // (now, while this click still counts: see showMatchLoader)
  net.send({ type: 'join', code: code.toUpperCase(), ...(watch ? { watch: true } : {}) });
  track(watch ? 'watch-room' : 'join-room');
}

// The match loader: Deploy, Join and Watch fade to black and a loading
// screen that mirrors the connection / loading status line. It stays up
// until the arena is loaded and drawing (startGame), then lifts slowly onto
// it with the arena's name (showMapCard); anything that sends us back to
// the menu drops it at once. The mouse is captured at the click that
// starts it (a browser only allows that just after a click; by the end of
// a load it's too late), so you can move the moment the arena shows.
const matchLoader = $('match-loader');
let matchLoading = false;
function showMatchLoader(kicker) {
  $('ml-kicker').textContent = kicker;
  $('ml-title').textContent = 'Loading';
  $('ml-status').textContent = 'Connecting…';
  $('ml-fill').style.transition = '';
  $('ml-fill').style.transform = 'scaleX(0.04)';
  if (matchLoading) return;
  matchLoading = true;
  showMatchLoader.at = performance.now();
  // a fade from whatever is showing
  matchLoader.classList.remove('hidden', 'slow');
  matchLoader.classList.add('out');
  void matchLoader.offsetWidth;
  matchLoader.classList.remove('out');
}
// reveal: the slow lift onto a freshly loaded arena
function hideMatchLoader(reveal = false) {
  if (!matchLoading) return;
  matchLoading = false;
  if (!reveal && !game) input.unlock(); // (back to the menu: give the mouse back)
  matchLoader.classList.toggle('slow', reveal);
  matchLoader.classList.add('out');
  setTimeout(() => { if (!matchLoading) matchLoader.classList.add('hidden'); }, reveal ? 1150 : 460);
}
const MATCH_LOADER_MIN = 2000; // ms: the shortest a loader is shown (startGame)
// the arena's name (and the mode) fading in over it, then away
const mapCard = $('map-card');
function showMapCard(name, sub) {
  $('mc-title').textContent = name;
  $('mc-kicker').textContent = sub;
  clearTimeout(showMapCard.t);
  mapCard.classList.remove('hidden', 'show');
  void mapCard.offsetWidth;
  showMapCard.t = setTimeout(() => {
    mapCard.classList.add('show');
    showMapCard.t = setTimeout(() => {
      mapCard.classList.remove('show');
      showMapCard.t = setTimeout(() => mapCard.classList.add('hidden'), 950);
    }, 2900);
  }, 350);
}
function hideMapCard() {
  clearTimeout(showMapCard.t);
  mapCard.classList.remove('show');
  mapCard.classList.add('hidden');
}
// follow the status line: arena download, then the warm-up's percentage
new MutationObserver(() => {
  if (!matchLoading) return;
  const t = status.textContent;
  $('ml-status').textContent = t;
  const mb = /Downloading arena… ([\d.]+) MB/.exec(t), pct = /(\d+)%/.exec(t);
  const f = pct ? 0.4 + 0.6 * (pct[1] / 100) : mb ? 0.1 + Math.min(0.28, mb[1] / 4 * 0.28) : /Loading arena/.test(t) ? 0.1 : null;
  if (f != null) $('ml-fill').style.transform = `scaleX(${Math.max(0.04, Math.min(1, f))})`;
}).observe(status, { childList: true, characterData: true, subtree: true });

// a player-hosted room: connect to the host's browser (signalled through the server)
net.on('p2p', (m) => {
  const jn = new JoinNet(net, m);
  jn.onStatus = (text) => {
    if (!game) setConn('ok', text);
    else if (game.net === jn && jn.relayed) game.hud.chat(null, 'No direct connection to the host: your game is relayed through the server (more lag).');
  };
  jn.onEnd = (message) => hostGone(jn, message);
  jn.on('joined', (j) => { setConn('ok', 'Joining…'); startGame(j, jn); });
  jn.start();
});
// the host left (or turned us away): back to the menu
function hostGone(gameNet, message) {
  net.send({ type: 'list' });
  if (!game || game.net !== gameNet) { setConn('ok', 'Online — join an arena or host your own'); toast(message); return; }
  game.hud.centerMsg(message, 0);
  setTimeout(() => { if (game?.net === gameNet) { leaveGame(); toast(message); } }, 2500);
}

const joinByCode = (watch) => { const c = $('join-code').value.trim(); if (c.length === 4) join(c, watch); else { toast('Enter a 4-letter room code'); restart($('join-code'), 'bump'); } };
$('join-btn').onclick = () => joinByCode(false);
$('watch-btn').onclick = () => joinByCode(true);
$('join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('join-btn').click(); });
$('join-code').addEventListener('input', () => { $('join-code').value = $('join-code').value.toUpperCase().replace(/[^A-Z]/g, ''); });
let deploying = false;
$('create-btn').onclick = async () => {
  audio.unlock();
  if (settings.fullscreen) enterFullscreen();
  const weapons = roomWeapons.get();
  if (!weapons.length) { toast('Pick at least one weapon'); return; }
  if (deploying) return;
  showMatchLoader('Deploying');
  input.lock(); // (now, while this click still counts: see showMatchLoader)
  track('create-room', { map: $('room-map').value, mode: $('room-mode').value });
  const create = {
    type: 'create',
    name: $('room-name').value.trim() || `${settings.name}'s arena`,
    map: $('room-map').value,
    fraglimit: Number($('room-frags').value),
    timelimit: Number($('room-time').value),
    maxPlayers: Number($('room-max').value),
    private: $('room-private').checked,
    weapons,
    loadout: $('room-loadout').value,
    powerups: $('room-powerups').checked,
    bots: 0, // the host adds bots from the pause menu if they want them
    mode: $('room-mode').value,
    capturelimit: Number($('room-caps').value),
    warmup: $('room-warmup').checked,
    promode: $('room-promode').checked,
    hitboxes: $('room-hitboxes').value,
    headshots: $('room-headshots').checked,
  };
  if ($('room-host').value === 'p2p') {
    // player-hosted: the match runs in a Web Worker here, players connect over WebRTC
    if (!net.connected) { hideMatchLoader(); toast('Hosting on your computer needs the server for the lobby'); return; }
    deploying = true;
    sendHello();
    const host = new HostNet(net, { name: settings.name || 'Beast', appearance });
    host.on('error', (m) => { toast(m.message); if (!game && !loadingGame) { deploying = false; hideMatchLoader(); host.close(); } });
    host.on('joined', (m) => { deploying = false; startGame(m, host); });
    host.onNotice = (text) => game?.net === host && game.hud.chat(null, text);
    status.textContent = 'Starting your match…';
    try { await host.start(create); } catch (e) { deploying = false; hideMatchLoader(); host.close(); toast(`Could not host: ${e.message}`); }
    return;
  }
  if (net.connected) {
    sendHello();
    net.send(create);
    return;
  }
  // no server (offline): the match runs in a Web Worker on this machine
  deploying = true;
  const local = new LocalNet();
  try { await local.connect(); } catch { deploying = false; hideMatchLoader(); toast('Could not start an offline match'); return; }
  local.on('error', (m) => { toast(m.message); if (!game && !loadingGame) { deploying = false; hideMatchLoader(); local.close(); } });
  local.on('joined', (m) => { deploying = false; startGame(m, local); });
  status.textContent = 'Starting offline match…';
  local.send({ type: 'hello', name: settings.name || 'Beast', appearance });
  local.send(create);
};

// the boot loader waits (briefly) for the arena list so it flies in filled
let lobbyReady;
const lobbyWait = new Promise((r) => { lobbyReady = r; });
net.on('welcome', (m) => {
  lobbyReady();
  maps = m.maps;
  try { localStorage.setItem('beastwars.maps', JSON.stringify(maps)); } catch { /* storage off */ }
  fillMapSelects(maps);
  // fetch the selected Q3 map's data now, while the player is still in the menu
  setTimeout(() => prefetchMaps(maps.filter((m) => m.id === $('room-map').value)), 1500);
  setConn('ok', 'Online — join an arena or host your own');
  renderRooms(m.rooms, m.total);
  serverCapacity(m);
  sendHello();
  // ?room=CODE deep link (&watch=1: straight in as a spectator)
  const q = new URLSearchParams(location.search);
  const code = q.get('room');
  if (code) $('join-code').value = code.toUpperCase();
  if (code && /^[a-z]{4}$/i.test(code) && q.get('watch') === '1' && !game && !watchLinkUsed) {
    watchLinkUsed = true;
    document.getElementById('intro-gate')?.remove(); // (a watch link goes straight in: no intro)
    watchLink = code;
    if (booted) followWatchLink();
  }
});
// ?room=CODE&watch=1: joined as a spectator once the boot loader is done
let watchLinkUsed = false, watchLink = null, booted = false;
function followWatchLink() {
  const code = watchLink;
  watchLink = null;
  if (code && !game && !loadingGame) join(code, true);
}
net.on('rooms', (m) => { renderRooms(m.rooms, m.total); serverCapacity(m); });
net.on('error', (m) => {
  toast(m.message);
  if (!game) hideMatchLoader();
  if (m.code === 'servers_full') { deploying = false; serverCapacity(m); }
});
net.on('left', (m) => { renderRooms(m.rooms, m.total); serverCapacity(m); });
net.on('joined', (m) => { setConn('ok', 'Joining…'); startGame(m); });
// (a match on this socket takes 'close' over while it runs: ClientGame.stop hands it back)
const onLobbyClose = () => { lobbyReady(); if (!game) setConn('bad', 'Disconnected from server'); };
net.on('close', onLobbyClose);

net.connect().catch(() => { lobbyReady(); setConn('bad', 'Could not connect to the server. Is `npm start` running?'); });

// ================================================================ game lifecycle

let loadingGame = false;
// Umami analytics (beastwars.dagthom.as only; a no-op when blocked or local).
// The page is cross-origin isolated (COEP require-corp), so index.html loads
// the script with crossorigin="anonymous" (umami answers with CORS headers);
// without it the browser blocks the script and nothing is counted.
function track(event, data) { try { window.umami?.track(event, data); } catch { /* blocked */ } }
let tracked = null; // the match being played: { map, mode, t0 } (for game-end)
const hex6 = (n) => '#' + (Number(n) >>> 0).toString(16).padStart(6, '0');
// who's playing with what: creature, crosshair and options (flat props for umami's breakdowns)
function creatureProps() {
  const a = appearance, s = a.sculpt || {}, g = a.acc || {};
  return {
    creature: a.head, preset: presetId || 'custom', ears: a.ears, body: a.body, legs: a.legs, tail: a.tail, pattern: a.pattern, eyes: a.eyes, face: a.face, furColor: hex6(a.fur),
    // the sculpt in three numbers, the gear in one string
    pupil: s.pupil || 'auto', googly: !!s.googly, wonky: wonkiness(s),
    gear: ['head', 'eyes', 'neck', 'back'].map((k) => g[k] || '-').join(','),
  };
}

// an accessory unlocked by a badge just earned: a gold banner over the HUD
// (the Gear page shows it NEW until it's been looked at)
function unlockPop(ids) {
  const box = $('unlock-pop') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'unlock-pop' }));
  for (const id of ids) {
    const d = document.createElement('div');
    d.className = 'unlock';
    d.innerHTML = `<span class="u-star">★</span><span><div class="u-k">Gear unlocked</div><div class="u-n">${esc(ACCESSORIES[id]?.label || id)}</div></span>`;
    box.appendChild(d);
    setTimeout(() => { d.classList.add('out'); setTimeout(() => d.remove(), 500); }, 3200);
  }
  audio.play?.('frag', null);
  beastEditor?.sync();
}
function crosshairProps() {
  const c = settings.crosshair;
  return { crosshair: c ? c.type : 'stock', crosshairColor: c ? c.color : 'stock', crosshairSize: c ? c.size : 'stock' };
}
function optionProps() {
  const ws = settings.weaponSens || {}, ec = settings.enemyColors || {};
  return {
    quality: settings.quality, renderRes: String(settings.renderRes), maxfps: settings.maxfps, fov: settings.fov,
    sensitivity: Math.round(Number(settings.sensitivity) * 2) / 2, invert: !!settings.invert, rawMouse: !!settings.rawMouse,
    bloom: !!settings.bloom, fur: !!settings.fur, lights: settings.lights, relief: !!settings.relief, picmip: settings.picmip,
    blood: settings.blood, envFx: !!settings.envFx, showGun: !!settings.showGun, autohop: !!settings.autohop, udp: !!settings.udp,
    perWeaponSens: !!ws.enabled, fullbright: !!settings.fullbright, particles: settings.particles || 'full', simpleItems: !!settings.simpleItems, enemyColor: ec.enabled ? ec.color : 'off', brightEnemies: !!(ec.enabled && ec.bright),
    menuMusic: settings.menuMusic !== false, fullscreen: !!settings.fullscreen,
    gpu: GPU_NAME.replace(/^ANGLE \(|\)$/g, '').slice(0, 80), softwareRender: SOFTWARE_GPU,
  };
}
// once per session, as soon as the umami script is in (it loads deferred)
function trackProfile(tries = 0) {
  if (!window.umami) { if (tries < 20) setTimeout(() => trackProfile(tries + 1), 1000); return; }
  track('profile', { ...creatureProps(), ...crosshairProps(), ...optionProps() });
}

async function startGame(joined, gameNet = net) {
  audio.music(null); // music is for the menu only
  const host = gameNet instanceof LocalNet ? 'solo' : gameNet === net ? 'server' : 'p2p';
  tracked = { map: joined.settings.map, mode: joined.settings.mode || 'ffa', host, t0: Date.now() };
  track('game-start', { map: tracked.map, mode: tracked.mode, host, online: host !== 'solo', creature: appearance.head, preset: presetId || 'custom', ...crosshairProps() });
  loadingGame = true;
  gameNet.hold();
  status.textContent = 'Loading arena…';
  let map;
  try {
    map = await loadClientMap(joined.settings.map, (bytes) => {
      status.textContent = `Downloading arena… ${(bytes / 1e6).toFixed(1)} MB`;
    });
  } catch (e) {
    loadingGame = false;
    gameNet.release();
    hideMatchLoader();
    toast(`Could not load map: ${e.message}`);
    gameNet.send({ type: 'leave' });
    if (gameNet !== net) gameNet.close();
    return;
  }
  // the server's item layout is authoritative (generated for Q3 arenas)
  if (joined.mapItems) map = { ...map, items: joined.mapItems };
  const listed = maps.find((m) => m.id === map.id);
  if (listed) map = { ...map, name: listed.name }; // the credited arena name
  // shaders, sounds and lighting data for this arena: normally baked in the
  // menu already (warmup.js); otherwise finished here, behind the loading text
  await bake.ready(map, (f, what) => { status.textContent = `Preparing ${what}… ${Math.round(f * 100)}%`; });
  $('menu').classList.add('hidden');
  input.consumeMouse(); // (whatever the mouse did behind the loader)
  input.enabled = true;
  game = window.__game = new ClientGame({
    net: gameNet, input, audio, renderer, hud, joined, map,
    onPauseChange: () => updatePause(),
    // your frags (by weapon), deaths and badges, tagged with the match
    onStat: (kind, data) => {
      if (kind === 'badge') { const fresh = recordBadge(data.badge); if (fresh.length) unlockPop(fresh); }
      if (tracked) track(kind, { ...data, map: tracked.map, mode: tracked.mode, host: tracked.host });
    },
  });
  game.onPhaseUI = () => { if (!$('pause').classList.contains('hidden')) updatePause(); };
  // proximity voice chat: online matches only (solo has nobody to talk to)
  if (!(gameNet instanceof LocalNet)) game.voiceChat = new VoiceChat({ net: gameNet, audio, hud, game, joined });
  loadingGame = false;
  audio.music(null); // in case anything started it while the map loaded
  gameNet.release();
  if (gameNet instanceof LocalNet) {
    hud.chat(null, 'Solo match, running on your machine.');
  } else {
    if (gameNet instanceof HostNet) hud.chat(null, 'You are hosting this match on your computer. If you leave, it ends for everyone.');
    if (gameNet instanceof JoinNet) hud.chat(null, gameNet.relayed ? `Hosted by ${gameNet.info.host}: no direct connection, relayed through the server (more lag).` : `Hosted by ${gameNet.info.host} on their computer (peer-to-peer).`);
    const url = new URL(location.href);
    url.searchParams.set('room', joined.code);
    if (game.watching) url.searchParams.set('watch', '1'); else url.searchParams.delete('watch');
    history.replaceState(null, '', url);
    hud.chat(null, `Room code ${joined.code}: share it (or this page's URL) with friends.`);
  }
  // the first frames upload textures and shadow maps and compile what the
  // warm-up missed: keep them behind the loader, then lift it onto the arena
  status.textContent = 'Entering the arena…';
  const g = game;
  for (let i = 0; i < 8; i++) await nextFrame();
  if (game !== g) return; // (left while it was drawing)
  // never a flash: the loader stays up 2 s at least, its bar running
  // smoothly up to full before it lifts
  const fill = $('ml-fill');
  const left = Math.max(600, MATCH_LOADER_MIN - (performance.now() - (showMatchLoader.at || 0)));
  fill.style.transition = `transform ${left}ms cubic-bezier(.4, 0, .2, 1)`;
  fill.style.transform = 'scaleX(1)';
  await wait(left + 150);
  if (game !== g) return;
  hideMatchLoader(true);
  showMapCard(map.name || map.id, MODES[joined.settings.mode]?.name || 'Free For All');
  // (normally the mouse was captured at the click that started it all)
  if (!input.locked) {
    $('click-to-play').querySelector('span').textContent = game.watching ? 'Click to watch' : 'Click to play';
    $('click-to-play').classList.remove('hidden');
    input.lock();
  }
}

function leaveGame() {
  hideMapCard();
  if (settings.menuMusic !== false) audio.music('menu');
  if (!game) return;
  if (tracked) {
    const L = game.statLog || { kills: 0, deaths: 0, byWeapon: {}, badges: {} };
    const [topWeapon, topWeaponKills] = Object.entries(L.byWeapon).sort((x, y) => y[1] - x[1])[0] || ['none', 0];
    track('game-end', {
      map: tracked.map, mode: tracked.mode, host: tracked.host, minutes: Math.round((Date.now() - tracked.t0) / 60000),
      kills: L.kills, deaths: L.deaths, topWeapon, topWeaponKills, badges: Object.values(L.badges).reduce((n, v) => n + v, 0),
    });
    tracked = null;
  }
  const gameNet = game.net;
  game.stop();
  game = null;
  // the match ended under the HUD editor (kicked, the host gone): it closes
  // with the edits kept, back on Settings' HUD page in the menu
  if (hudEditor.active && hudEditor.live) hudEditor.finishClose(true);
  input.enabled = false;
  input.unlock();
  gameNet.send({ type: 'leave' });
  if (gameNet !== net) gameNet.close();
  $('pause').classList.add('hidden');
  $('menu').classList.remove('hidden');
  revealMenu();
  bake.poke(3000); // (the settings may have changed during the match)
  if (net.connected) setConn('ok', 'Online — join an arena or host your own');
  else setConn('bad', 'Disconnected from server');
  const url = new URL(location.href);
  url.searchParams.delete('room');
  url.searchParams.delete('watch');
  history.replaceState(null, '', url);
  requestAnimationFrame(moveInk);
}

function updatePause() {
  if (!game) return;
  const paused = !input.locked && !game.chatOpen;
  const was = game.paused;
  game.paused = paused;
  $('pause').classList.toggle('hidden', !paused || hudEditor.active); // (the HUD editor over the game: no pause screen)
  $('click-to-play').classList.add('hidden');
  if (!paused) return;
  if (!was) restart($('pause').querySelector('.panel'), 'panel');
  const via = game.net instanceof HostNet ? ' · hosted by you' : game.net instanceof JoinNet ? ` · hosted by ${esc(game.net.info.host)}${game.net.relayed ? ' (relayed)' : ''}` : '';
  $('pause-room').innerHTML = game.net instanceof LocalNet ? `Solo · ${esc(game.map.name)}` : `Room <b>${esc(game.code)}</b> · ${esc(game.map.name)}${via}`;
  $('pause-credit').innerHTML = creditLine((maps.length ? maps : MAP_LIST).find((m) => m.id === game.map.id));
  // team modes: switch sides from the pause menu too
  const myTeam = game.players.get(game.myId)?.team;
  const watching = game.watching;
  $('pause-teams').classList.toggle('hidden', !game.teamMode || watching);
  $('pause-watch').classList.toggle('hidden', !watching);
  // ready up from the menu too (warmup only)
  const warm = game.phase !== 'match' && !game.intermission && !watching;
  $('pause-ready').classList.toggle('hidden', !warm);
  if (warm) {
    const meReady = game.readyIds?.has(game.myId);
    const humans = [...game.players.values()].filter((p) => p.team !== 'spectator');
    const n = humans.filter((p) => game.readyIds?.has(p.id)).length;
    $('ready-btn').textContent = game.phase === 'countdown' ? 'Starting…' : meReady ? '✓ Ready (click to cancel)' : 'Ready up';
    $('ready-btn').classList.toggle('on', !!meReady);
    $('ready-btn').disabled = game.phase === 'countdown';
    $('ready-status').textContent = `${n} of ${humans.length} ready`;
  }
  renderVoicePanel($('pause-voice'), game);
  $('pause-red').classList.toggle('on', myTeam === 'red');
  $('pause-blue').classList.toggle('on', myTeam === 'blue');
  const isHost = game.ownerId === game.myId;
  $('host-controls').classList.toggle('hidden', !isHost);
  if (isHost) {
    $('host-map').value = game.map.id;
    $('host-frags').value = game.settingsRoom.fraglimit;
    $('host-time').value = game.settingsRoom.timelimit;
    hostWeapons.set(game.settingsRoom.weapons);
    $('host-loadout').value = game.settingsRoom.loadout;
    $('host-powerups').checked = game.settingsRoom.powerups !== false;
    $('host-private').checked = !!game.settingsRoom.private;
    $('host-promode').checked = !!game.settingsRoom.promode;
    $('host-hitboxes').value = game.settingsRoom.hitboxes === 'classic' ? 'classic' : 'precise'; // (blood placement)
    $('host-headshots').checked = !!game.settingsRoom.headshots;
    showBots();
    $('host-mode').value = game.settingsRoom.mode || 'ffa';
    $('host-caps').value = game.settingsRoom.capturelimit ?? 8;
  }
}

input.onLockChange = (locked) => { if (lab.active) lab.onLock(locked); else updatePause(); };
canvas.addEventListener('click', () => { if (game && !input.locked) { audio.unlock(); input.lock(); } });
// at "Click to play" a key press does too (a key is a user gesture as well)
document.addEventListener('keydown', (e) => {
  if (game && !input.locked && !e.repeat && e.key !== 'Escape' && !$('click-to-play').classList.contains('hidden')) { audio.unlock(); input.lock(); }
});
$('resume-btn').onclick = () => { closeSettings(); audio.unlock(); input.lock(); };
$('leave-btn').onclick = leaveGame;
$('watch-play-btn').onclick = () => { game?.net.send({ type: 'play' }); closeSettings(); audio.unlock(); input.lock(); };
$('ready-btn').onclick = () => { game?.net.send({ type: 'ready' }); };
$('pause-red').onclick = () => { game?.pickTeam('red'); setTimeout(updatePause, 300); };
$('pause-blue').onclick = () => { game?.pickTeam('blue'); setTimeout(updatePause, 300); };
// privacy changes right away, no restart
$('host-private').onchange = () => {
  game.settingsRoom.private = $('host-private').checked;
  game.net.send({ type: 'settings', private: $('host-private').checked });
};
$('host-apply').onclick = () => {
  game.net.send({
    type: 'settings', map: $('host-map').value, fraglimit: Number($('host-frags').value), timelimit: Number($('host-time').value),
    weapons: hostWeapons.get(), loadout: $('host-loadout').value, powerups: $('host-powerups').checked, restart: true,
    mode: $('host-mode').value, capturelimit: Number($('host-caps').value), promode: $('host-promode').checked,
    hitboxes: $('host-hitboxes').value, headshots: $('host-headshots').checked,
  });
  audio.unlock();
  input.lock();
};
// bots are added and removed live, without restarting the match
function showBots() {
  $('host-bots-v').textContent = game.settingsRoom.bots ?? 0;
  $('host-skill').value = String(game.settingsRoom.botSkill ?? 1);
}
function setBots(n) {
  n = Math.max(0, Math.min(15, n));
  game.settingsRoom.bots = n;
  showBots();
  game.net.send({ type: 'settings', bots: n });
}
$('host-bots-minus').onclick = () => setBots((game.settingsRoom.bots ?? 0) - 1);
$('host-bots-plus').onclick = () => setBots((game.settingsRoom.bots ?? 0) + 1);
$('host-skill').onchange = () => {
  game.settingsRoom.botSkill = Number($('host-skill').value);
  game.net.send({ type: 'settings', botSkill: game.settingsRoom.botSkill });
};

document.addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && !$('settings').classList.contains('hidden') && !input.capture) closeSettingsFx();
  else if (e.code === 'Escape' && !$('mouse').classList.contains('hidden')) closeMouseFx();
});

// ================================================================ menu background

// Staggered fly-in of the menu, piece by piece (the choreography lives in
// style.css under .menu-enter). [selector, direction, delay ms, step ms]
const MENU_ENTER = [
  ['.menu-shade', 'f', 0, 0],
  ['.logo', 'l', 60, 0],
  ['.brand-sub', 'l', 170, 0],
  ['.tab', 'd', 200, 70],
  ['.tab-ink', 'f', 450, 0],
  ['.top-right > *', 'd', 280, 60],
  ['.hero-stage', 'z', 150, 0],
  ['.hero-plate', 'l', 520, 0],
  ['.hero-hint', 'f', 1100, 0],
  ['.pane.active > *', 'r', 320, 80],
  ['.menu-foot', 'u', 750, 0],
];
function revealMenu() {
  hideMatchLoader();
  const menu = $('menu');
  for (const [sel, dir, delay, step] of MENU_ENTER) {
    menu.querySelectorAll(sel).forEach((el, i) => {
      el.dataset.enter = dir;
      el.style.setProperty('--ed', `${delay + i * step}ms`);
    });
  }
  menu.classList.remove('menu-enter');
  void menu.offsetWidth;
  document.documentElement.classList.remove('menu-pending');
  menu.classList.add('menu-enter');
  requestAnimationFrame(moveInk);
  // drop the class once it has played so later list refreshes stagger normally
  clearTimeout(revealMenu.t);
  revealMenu.t = setTimeout(() => menu.classList.remove('menu-enter'), 2400);
  // the menu music, straight away where the browser allows it (Chrome does
  // for sites you often play sound on); otherwise the first click starts it
  if (settings.menuMusic !== false && !game && !loadingGame) { audio.unlock(); audio.music('menu'); }
}

let last = performance.now();
// ================================================================ intro

// The cinematic takes over the main canvas; the menu waits underneath.
let intro = null;
async function playIntro() {
  if (intro) return;
  audio.unlock();
  if (settings.menuMusic !== false) audio.music('menu'); // the music starts with the film
  await audio.loadNarration(['n1', 'n2', 'n3', 'n4', 'n5', 'n7b', 'n8', 'y1', 'y2', 'm1', 'm2', 'm3', 'm4']);
  document.body.classList.add('intro-on');
  renderer.setPixelRatio(resRatio(settings.renderRes)); // a film, not a backdrop: full resolution
  intro = new Intro({
    renderer, audio,
    onDone: (watched) => {
      intro = null;
      document.body.classList.remove('intro-on');
      renderer.setPixelRatio(menuRatio(settings.renderRes));
      settings.seenIntro = true;
      // seen to the end once: it doesn't open the next visits (the Intro
      // button replays it; the start screen's box turns it back on)
      if (watched) settings.skipIntro = true;
      saveSettings();
      audio.music(settings.menuMusic !== false ? 'menu' : null);
      revealMenu();
    },
  });
  window.__intro = intro; // debugging hook
  intro.overlay.appendChild(skipToggle());
}

// "always skip the intro", at the top of the start screen and the film
function skipToggle() {
  const l = document.createElement('label');
  l.className = 'intro-optout';
  l.innerHTML = '<input type="checkbox"> Always skip the intro';
  const box = l.querySelector('input');
  box.checked = !!settings.skipIntro;
  l.addEventListener('click', (e) => e.stopPropagation());
  box.onchange = () => { settings.skipIntro = box.checked; saveSettings(); };
  return l;
}
$('intro-btn').onclick = () => playIntro();
// every visit starts with the intro (unless opted out): a title card to
// click first, since browsers only allow sound after a click
if (!settings.skipIntro) {
  const gate = document.createElement('div');
  gate.id = 'intro-gate';
  gate.innerHTML = '<div class="logo">BEAST<b>WARS</b></div><div class="go">click to begin</div><button class="skip">skip the story</button>';
  gate.appendChild(skipToggle());
  document.body.appendChild(gate);
  gate.onclick = (e) => {
    gate.remove();
    if (e.target.classList.contains('skip')) { audio.unlock(); revealMenu(); return; }
    playIntro();
  };
}

function menuLoop(t) {
  // the menu's backdrop (index.html #menu-backdrop) only while nothing else
  // draws on the main canvas
  const busy = !!(game || gfx.active || lab.active || intro);
  if (busy !== backdropOff) { backdropOff = busy; $('menu-backdrop')?.classList.toggle('off', busy); }
  // the graphics test draws its own stage, uncapped (gfxtest.js)
  if (gfx.active) { gfx.frame(t); last = t; requestAnimationFrame(menuLoop); return; }
  // a match draws in its own loop: don't take its slots in the render cap's
  // schedule (with a cap set, the default on Macs, it would never draw)
  if (game) { last = t; requestAnimationFrame(menuLoop); return; }
  if (!renderDue(t, settings.renderCap)) { requestAnimationFrame(menuLoop); return; }
  // everything else the menu animates moves on the same schedule, at the
  // render cap: the backdrop's drifting light and the HUD editor's boxes
  if (!busy) driveBackdrop(t);
  if (hudEditor.active) hudEditor.frame();
  // the Movement Lab draws its own stage (lab.js)
  if (lab.active) { lab.frame(t); last = t; requestAnimationFrame(menuLoop); return; }
  const dt = Math.min(0.1, (t - last) / 1000);
  last = t;
  if (intro) {
    intro.update(dt);
    requestAnimationFrame(menuLoop);
    return;
  }
  // the beast on the pedestal, once its shaders are in (drawing one still
  // compiling would stall the page until it's done)
  if (!game && previewReady) preview.frame(dt);
  requestAnimationFrame(menuLoop);
}
let backdropOff = false, previewReady = false;
// The backdrop's drift is CSS (style.css #menu-backdrop), which the browser
// would animate at the display's full refresh rate whatever the render cap:
// its animations are paused and stepped from the menu loop instead.
let backdropAnims = null;
function driveBackdrop(t) {
  if (!backdropAnims) {
    backdropAnims = [...document.querySelectorAll('#menu-backdrop i')].flatMap((el) => el.getAnimations()); // (none with reduced motion)
    for (const a of backdropAnims) a.pause();
  }
  for (const a of backdropAnims) a.currentTime = t;
}
// Boot, step by step behind the loader's checklist (index.html): fonts,
// the pedestal beast's shaders and the arena list. Then the loader fades
// and the menu flies in (or the intro's title card takes over), and the
// match warm-up (warmup.js: every shader a match draws, for the arena in
// the create form) runs on behind the menu, so nobody waits for it at the door.
// (The menu used to have a bot fight in a real arena behind it: its ~40
// programs took a first visit 20 s+ to compile, minutes on a slow PC.)
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SHADER_WAIT_MS = 4000; // the longest the loader waits on the pedestal beast's shaders
const warmTargets = () => (game || loadingGame ? [] : [$('room-map').value]);
async function boot() {
  const step = (id, p, detail) => window.__boot?.step(id, p, detail);
  const say = (text) => window.__boot?.say(text);
  let online = false;
  lobbyWait.then(() => {
    online = true;
    step('lobby', true, `${maps.length} arenas`);
  });

  // interface: the modules are in (this is running); the fonts next
  say('Loading fonts');
  step('ui', 0.96, 'Fonts');
  await Promise.race([document.fonts?.ready, wait(3000)]);
  step('ui', true);
  await nextFrame();

  // the beast on the pedestal: its shaders, for a few seconds at most (a
  // first visit on a slow PC can take far longer; it shows once they're in)
  say('Preparing the graphics');
  step('shaders', 0.05, 'Beasts');
  await Promise.race([beastParts, wait(6000)]); // (in: the pedestal beast was just rebuilt with them)
  step('shaders', 0.1, 'Compiling');
  await nextFrame();
  await Promise.race([preview.warm().catch(() => {}).finally(() => { previewReady = true; }), wait(SHADER_WAIT_MS)]);
  step('shaders', true);
  await nextFrame();

  // the arena list (so the create form's arena is known before the warm-up)
  if (!online) { say('Finding arenas'); step('lobby', 0.4, 'Connecting'); }
  await Promise.race([lobbyWait, wait(3000)]);
  if (!online) step('lobby', true, 'offline: solo still works');

  // the match warm-up runs on in the menu (warmup.js: idle slices and
  // parallel compiles; a match started before it's done finishes it first)
  bake.start({ renderer, audio, targets: warmTargets });

  // the first frames upload textures and shadow maps: keep them behind the loader
  say('Drawing the first frames');
  requestAnimationFrame(menuLoop);
  for (let i = 0; i < 4; i++) await nextFrame();
  await window.__boot?.done();
  booted = true;
  if (!document.getElementById('intro-gate') && !intro && !game && !loadingGame) revealMenu();
  followWatchLink(); // (the menu stays behind it, should the room be gone)
  trackProfile();
  if (SOFTWARE_GPU) setTimeout(() => toast('Your browser is drawing Beastwars without your graphics card, so it will run slowly. Turn on hardware acceleration in the browser settings (Chrome: Settings > System) and restart the browser.'), 2500);
  // first launch: offer the graphics test (one line, never forced)
  setTimeout(() => { if (!game && !loadingGame && !intro && !lab.active) offerTest(runGfxTest); }, 6000);
}
// the menus' dropdowns and sliders (ui/select.js, ui/controls.js); options
// filled in later (map lists, microphones) follow by themselves
enhanceSelects(document);
enhanceRanges(document);
boot();

// Offline support: cache the game so solo play works without a connection
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
