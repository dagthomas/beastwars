// Frame budget: one place that says how much eye candy the frame can
// afford, like Quake 3's r_/cg_ detail cvars but adjusting itself.
//   load  0 = frames are on time .. 1 = frames are running well over budget
//         (measured by the game's dynamic-resolution loop, eased)
//   fast  the "Fast" graphics preset: fur off, fewer lights, no bloom,
//         half the particles
//   cam   camera position, for distance-based detail
// Effects ask budget(n, pos) how many of n particles to spawn; far away and
// under load they get fewer (never below one, so nothing vanishes outright).
import * as THREE from 'three';

export const PERF = { load: 0, fast: false, cam: new THREE.Vector3(), frame: 0 };

export function budget(n, pos = null) {
  let k = (1 - 0.6 * PERF.load) * (PERF.fast ? 0.5 : 1);
  if (pos) {
    const dx = pos[0] - PERF.cam.x, dy = pos[1] - PERF.cam.y, dz = pos[2] - PERF.cam.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    k *= d < 600 ? 1 : d < 1500 ? 1 - ((d - 600) / 900) * 0.6 : 0.4;
  }
  return Math.max(1, Math.round(n * k));
}

// fur shells to draw for a beast this far away (0 = none)
export function furShells(dist) {
  if (PERF.fast) return 0;
  const base = dist < 350 ? 5 : dist < 650 ? 3 : dist < 900 ? 2 : 0;
  return Math.max(0, base - Math.round(PERF.load * 3));
}

// Render cap: skip display frames so drawing runs at about `cap` fps
// (0 = every display frame). It keeps a schedule rather than timing from
// the last draw, so 60 on a 120 Hz screen is a steady every other frame.
// (Physics is separate: com_maxfps, in game.js.)
// While the window isn't focused (alt-tabbed, another window in front, the
// browser on a second screen) drawing drops to FOCUS.bgFps so the game
// doesn't take the whole machine; physics, net and sound carry on as normal.
// (Hidden tabs get no animation frames at all from the browser anyway.)
export const FOCUS = { bgFps: 10 };
const pace = { next: 0 };
export function renderDue(t, cap) {
  if (FOCUS.bgFps && typeof document !== 'undefined' && !document.hasFocus()) cap = cap ? Math.min(cap, FOCUS.bgFps) : FOCUS.bgFps;
  if (!cap) return true;
  const iv = 1000 / cap;
  if (t + iv * 0.2 < pace.next) return false; // (rAF timestamps jitter a little)
  pace.next = Math.max(pace.next + iv, t);
  return true;
}

// Render resolution. The 3D view is drawn this many pixels tall and scaled
// up to the window (the HUD is HTML and stays sharp). settings.renderRes:
//   'native'  the screen's full resolution (high-DPI included, up to 2x)
//   a height  1440 / 1080 / 900 / 720 / 540: fixed, whatever the screen
//   'auto'    starts at 1080p (or native if the screen is smaller), then
//             follows the frame rate: down when frames run late, back up
//             to native when there's headroom (game.js dynamicResolution)
export const RES_MIN = 540;
const RES_AUTO_START = 1080;
export const nativeRatio = () => Math.min(2, window.devicePixelRatio || 1);
// the pixel ratio that draws the view `h` pixels tall (never above native)
export const ratioForHeight = (h) => Math.min(nativeRatio(), h / Math.max(1, window.innerHeight));
// the pixel ratio a (non-auto) setting asks for; 'auto' gives its start
export function resRatio(res) {
  if (res === 'native') return nativeRatio();
  return ratioForHeight(res === 'auto' || res == null ? RES_AUTO_START : Number(res) || RES_AUTO_START);
}
// The menu's live arena is only a backdrop behind the panels: it draws at
// a quarter of the chosen resolution each way (1/16 of the pixels), not below 180p
export const menuRatio = (res) => (globalThis.__menuFullRes ? resRatio(res) : Math.max(ratioForHeight(180), resRatio(res) * 0.25)); // (__menuFullRes: trailer capture)
