// Persistent user settings and key bindings (localStorage).

import { sanitizeWeaponSens } from './weaponsens.js';
import { sanitizeEnemyColors } from './enemycolor.js';

const KEY = 'beastwars.settings.v1';
const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');
// bump when default binds change incompatibly (e.g. new weapon slots)
const BINDS_VERSION = 4;

export const ACTIONS = [
  ['forward', 'Move forward'],
  ['back', 'Move back'],
  ['left', 'Strafe left'],
  ['right', 'Strafe right'],
  ['jump', 'Jump'],
  ['crouch', 'Crouch'],
  ['attack', 'Fire'],
  ['weapon_gt', 'Gauntlet'],
  ['weapon_mg', 'Machinegun'],
  ['weapon_sg', 'Shotgun'],
  ['weapon_gl', 'Grenade Launcher'],
  ['weapon_rl', 'Rocket Launcher'],
  ['weapon_lg', 'Lightning Gun'],
  ['weapon_rg', 'Railgun'],
  ['weapon_pg', 'Plasma Gun'],
  ['weapon_bfg', 'BFG10K'],
  ['weapon_next', 'Next weapon'],
  ['weapon_prev', 'Previous weapon'],
  ['weapon_last', 'Last weapon'],
  ['scores', 'Scoreboard'],
  ['chat', 'Chat'],
  ['chat_team', 'Team chat'],
  ['voice', 'Voice chat (hold to talk)'],
  ['vote_yes', 'Vote yes'],
  ['vote_no', 'Vote no'],
  ['ready', 'Ready up (warmup)'],
  ['team_red', 'Join Red team'],
  ['team_blue', 'Join Blue team'],
];

export const DEFAULT_BINDS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  jump: ['Space', 'Mouse2'],
  crouch: ['ControlLeft', null],
  attack: ['Mouse0', null],
  weapon_gt: ['Digit1', null],
  weapon_mg: ['KeyG', 'Digit2'],
  weapon_sg: ['KeyX', 'Digit3'],
  weapon_gl: ['KeyZ', 'Digit4'],
  weapon_rl: ['KeyE', 'Digit5'],
  weapon_lg: ['KeyF', 'Digit6'],
  weapon_rg: ['KeyQ', 'Digit7'],
  weapon_pg: ['KeyC', 'Digit8'],
  weapon_bfg: ['Digit9', null],
  weapon_next: ['WheelUp', null],
  weapon_prev: ['WheelDown', null],
  weapon_last: ['KeyR', null],
  scores: ['Tab', null],
  chat: ['KeyT', 'Enter'],
  chat_team: ['KeyY', null],
  voice: ['KeyV', null],
  vote_yes: ['F5', null],
  vote_no: ['F6', null],
  ready: ['F3', null],
  team_red: ['F1', null],
  team_blue: ['F2', null],
};

const DEFAULTS = {
  name: '',
  appearance: null,
  maxfps: 125,
  renderCap: 0, // drawn frames per second: 0 = every display refresh (Macs start at 120)
  bgFps: 10, // drawn frames per second while the window isn't focused (0 = no limit)
  renderScale: 'auto', // (old saves; replaced by renderRes)
  // render resolution: 'auto' (1080p, then follows the frame rate), 'native' or
  // a fixed height (1440 / 1080 / 900 / 720 / 540), scaled to the screen (perf.js)
  renderRes: 'auto',
  sensitivity: 3,
  // pro mode: per-weapon sensitivity (weaponsens.js); null = the global one
  weaponSens: sanitizeWeaponSens(null),
  // pro mode: every enemy drawn in one colour (enemycolor.js)
  enemyColors: sanitizeEnemyColors(null),
  invert: false,
  fov: 90,
  volume: 0.6,
  autohop: false,
  showSpeed: true,
  itemTimers: true, // HUD countdowns to the return of the armor, Mega and powerups you took
  showFps: true,
  udp: true, // fast connection: snapshots over UDP (a WebRTC data channel) when the server offers it; off = WebSocket only
  showHitboxes: false, // debug: wireframes of what shots can hit (render/hitboxes.js)
  bloom: true,
  // accessibility: no strobing/flickering lights, softer flashes, no blinking HUD
  // (on by default when the system asks for reduced motion)
  reduceFlash: typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
  quality: 'high', // 'high' or 'fast' (fur off, 2 lights, no bloom, half the particles)
  lights: 'high', // dynamic lights: 'high' (6 + missiles + muzzles) or 'low' (2 + 1 + 1)
  relief: true, // parallax depth on bricks, stone, tiles...
  envFx: true, // environmental effects: steam vents, mist over slime, explosion smoke (render/ambience.js)
  picmip: 0, // like Q3's r_picmip: 0 full surface detail .. 10 flat colours
  fullbright: false, // like Q3's r_fullbright: map surfaces at their texture's colour, no baked light or shadows (render/materials.js)
  smoothLight: true, // average the baked light across flat surfaces (no visible triangles)
  fur: true,
  shadows: 'blob', // 'blob': a soft disc under beasts and pickups (render/blobshadows.js); 'off'
  eyes: true, // beasts' eyes look around (render/models.js FACE)
  mouths: true, // and their mouths move as they talk
  blood: 'full', // 'full', 'reduced' (fewer particles, no floor drops) or 'off' (gibs become a puff)
  simpleItems: false, // Pro: pickups as flat icons facing you instead of models (render/simpleitems.js, Q3's cg_simpleItems); from the next map
  hitBeep: true, // the hit sound when the server confirms you hurt someone (Q3's hit beep)
  hitFlash: true, // the crosshair flashes red and grows a little on a confirmed hit
  hitMarker: true, // the red X over the crosshair on a confirmed hit
  weaponIcons: 'letters', // weapons on the HUD and in menus: 'letters' (RL, LG, RG...) or 'pictures' (silhouettes): ui/icons.js
  dmgNumSize: 1, // the damage numbers floating off who you hit: 0 off, else their size (0.7 .. 1.8)
  particles: 'full', // decorative particles (sparks, smoke, trails, debris): 'full', 'reduced' (30%) or 'off' (render/gpuparticles.js PARTICLES)
  weaponLights: true, // dynamic lights from muzzle flashes, flying missiles and explosions (render/effects.js)
  rawMouse: true, // pointer lock with unadjustedMovement (no OS acceleration); off = the OS-adjusted pointer
  showGun: true, // the first-person weapon (Q3's cg_drawGun)
  gunPos: 'right', // where it's held: 'right', or 'center' (smaller, low in the middle)
  // the HUD editor's layout (hudlayout.js: { v, el: { id: { a, x, y, s, o, h, d, g, al } } }); null = stock
  hudLayout: null,
  crosshair: null, // crosshair.js: { type, color, size, thick, gap, outline, opacity }; null = stock
  fullscreen: false,
  menuMusic: true,
  menuSfx: true, // the menu's sound effects (the pedestal beast; the battle behind is always silent)
  envAudio: true, // environmental audio: reverb follows the space, walls muffle sounds (audio.js)
  mix: { weapons: 1, jump: 1, voice: 1, self: 1, music: 0.5, ambient: 0.5, voicechat: 1 }, // per-category volumes
  // proximity voice chat (voice.js): off until the player turns it on
  voice: {
    enabled: false, mode: 'ptt', threshold: 0.04, micId: '', micGain: 1,
    noiseSuppression: true, echoCancellation: true, teamOnly: false, relayOnly: false, loopback: false,
  },
  binds: DEFAULT_BINDS,
  bindsVersion: BINDS_VERSION,
};

// Binds v3 -> v4: weapons got letter keys (Q railgun, E rocket, F lightning,
// C plasma, Z grenade, X shotgun, G machinegun; the number keys stay as the
// second key), crouch lost C, next-weapon lost E and last-weapon moved from
// Q to R. Only actions still on their v3 default change, and a new key is
// left out where the player has bound it to something else on purpose.
const BINDS_V3 = {
  crouch: ['KeyC', 'ControlLeft'], weapon_mg: ['Digit2', null], weapon_sg: ['Digit3', null], weapon_gl: ['Digit4', null],
  weapon_rl: ['Digit5', null], weapon_lg: ['Digit6', null], weapon_rg: ['Digit7', null], weapon_pg: ['Digit8', null],
  weapon_next: ['WheelUp', 'KeyE'], weapon_last: ['KeyQ', null],
};
const sameBind = (x, y) => Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((c, i) => (c ?? null) === (y[i] ?? null));
export function migrateBinds3(binds, saved) {
  const onOld = (a) => !saved[a] || sameBind(saved[a], BINDS_V3[a]);
  const changed = Object.keys(BINDS_V3).filter(onOld);
  // keys deliberately bound elsewhere (actions not being moved)
  const taken = new Set(Object.entries(binds).filter(([a]) => !changed.includes(a)).flatMap(([, cs]) => cs).filter(Boolean));
  for (const a of changed) binds[a] = DEFAULT_BINDS[a].map((c) => (c && taken.has(c) ? null : c));
  return binds;
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...structuredClone(DEFAULTS), renderCap: IS_MAC ? 120 : 0, renderCapSet: true };
    const s = JSON.parse(raw);
    const out = { ...structuredClone(DEFAULTS), ...s };
    // the old relative scale (of native, high-DPI included) becomes a height
    if (s.renderRes == null) out.renderRes = s.renderScale === 1 ? 'native' : s.renderScale === 0.75 ? 1080 : s.renderScale === 0.5 ? 720 : 'auto';
    out.binds = s.bindsVersion === BINDS_VERSION || s.bindsVersion === 3
      ? { ...structuredClone(DEFAULT_BINDS), ...(s.binds || {}) }
      : structuredClone(DEFAULT_BINDS);
    if (s.bindsVersion === 3) migrateBinds3(out.binds, s.binds || {});
    out.bindsVersion = BINDS_VERSION;
    // actions added since the binds were saved get their default key, unless
    // the player already uses that key for something else
    for (const [a, codes] of Object.entries(DEFAULT_BINDS)) {
      if (s.binds?.[a] || (s.bindsVersion !== BINDS_VERSION && s.bindsVersion !== 3)) continue;
      out.binds[a] = codes.map((c) => (c && Object.entries(out.binds).some(([b, cs]) => b !== a && cs.includes(c)) ? null : c));
    }
    out.voice = { ...DEFAULTS.voice, ...(s.voice || {}) };
    out.mix = { ...DEFAULTS.mix, ...(s.mix || {}) };
    out.weaponSens = sanitizeWeaponSens(s.weaponSens);
    out.enemyColors = sanitizeEnemyColors(s.enemyColors);
    // Macs (ProMotion 120 Hz, and fast external screens) start capped at 120
    if (!s.renderCapSet) { if (IS_MAC && !s.renderCap) out.renderCap = 120; out.renderCapSet = true; }
    // the wheel used to go the other way: flip saved binds still on the old default
    if (!s.wheelFlipped) {
      const n = out.binds.weapon_next, p = out.binds.weapon_prev;
      if (n?.[0] === 'WheelDown' && p?.[0] === 'WheelUp') { n[0] = 'WheelUp'; p[0] = 'WheelDown'; }
      out.wheelFlipped = true;
    }
    return out;
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export const settings = load();

const listeners = new Set();
export function onSettingsChange(fn) { listeners.add(fn); }
export function offSettingsChange(fn) { listeners.delete(fn); }

export function saveSettings() {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* storage unavailable */ }
  for (const fn of listeners) fn(settings);
}

export function resetBinds() {
  settings.binds = structuredClone(DEFAULT_BINDS);
  saveSettings();
}

// Assign `code` to action slot, removing it from any other action.
export function bind(action, slot, code) {
  for (const a of Object.keys(settings.binds)) {
    settings.binds[a] = settings.binds[a].map((c) => (c === code ? null : c));
  }
  const b = settings.binds[action] || [null, null];
  b[slot] = code;
  settings.binds[action] = b;
  saveSettings();
}

export function keyLabel(code) {
  if (!code) return '—';
  const special = {
    Mouse0: 'Mouse 1', Mouse1: 'Mouse 3 (middle)', Mouse2: 'Mouse 2', Mouse3: 'Mouse 4', Mouse4: 'Mouse 5',
    WheelUp: 'Wheel up', WheelDown: 'Wheel down', Space: 'Space', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl',
    ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', AltLeft: 'L-Alt', AltRight: 'R-Alt',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  };
  if (special[code]) return special[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code;
}
