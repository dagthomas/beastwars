// HUD layout: players move, scale, fade, hide and re-orient the HUD's groups
// (the editor is hudeditor.js). Each group sits in a wrapper, and all the
// layout does is transform the wrapper, so the elements' own CSS (their
// positions, transforms and animations) is untouched: with no saved layout
// the HUD is exactly the stock one.
//
// A position is stored as an anchor (a screen corner, an edge's middle or
// the centre) plus a px offset from that anchor to the group's "origin",
// the point its own CSS pins (the weapon bar's bottom-centre, the kill
// feed's top-left...), so layouts follow the screen's size and aspect.
//
// settings.hudLayout = { v: 1, el: { [id]: { a, x, y, s, o, h, d, g, al } } }
//   a: anchor ('tl' 't' 'tr' 'l' 'c' 'r' 'bl' 'b' 'br'), x/y: offset in px
//      (none: the stock position)
//   s: scale (0.5..2), o: opacity (0.1..1), h: hidden
//   d: 1 = the other orientation (vertical weapon bar, side-by-side vitals...),
//      2 = a third where there is one (health & armor as upright bars)
//   m: mirrored (icons and numbers on the other side, bars fill the other way)
//   g: lists grow 'up' or 'down', al: lists align 'left' / 'right' / 'center'
import { settings } from './settings.js';

// kind: 'layer' wrappers cover the whole HUD (for groups positioned against
// it); 'inline' ones wrap a flex item in place (the timer and score line in
// the top-centre column). origin: the point the group's CSS pins.
// box: a minimum size around the origin, so an empty feed still has a
// sensible box to grab and to keep on screen. content: measure the text,
// not the (full-width) element.
export const HUD_ELEMENTS = [
  { id: 'vitals', name: 'Health & armor', sel: ['vitals'], origin: 'bl', box: [300, 90], dir: ['Stacked', 'Side by side', 'Upright bars'], mirror: true },
  { id: 'weaponPanel', name: 'Weapon & ammo', sel: ['weapon-panel'], origin: 'br', box: [270, 60], dir: ['Side by side', 'Stacked'], mirror: true },
  { id: 'weaponBar', name: 'Weapon bar', sel: ['weapons-bar'], origin: 'b', box: [200, 44], dir: ['Horizontal', 'Vertical'] },
  { id: 'timer', name: 'Timer', sel: ['timer'], kind: 'inline', origin: 't', box: [80, 36] },
  { id: 'score', name: 'Score & team line', sel: ['score-line'], kind: 'inline', origin: 't', box: [200, 28], dir: ['In a row', 'Stacked'] },
  { id: 'killfeed', name: 'Kill feed', sel: ['top-left'], origin: 'tl', box: [280, 110], list: { g: 'down', al: 'left' } },
  { id: 'pickups', name: 'Pickup feed', sel: ['pickup-feed'], origin: 'b', box: [200, 70], list: { g: 'up', al: 'center' } },
  { id: 'chat', name: 'Chat', sel: ['chat'], origin: 'bl', box: [300, 110], list: { g: 'up', al: 'left' } },
  { id: 'itemTimers', name: 'Item timers', sel: ['item-timers'], origin: 'tr', box: [150, 60], dir: ['Column', 'Row'] },
  { id: 'powerups', name: 'Powerups', sel: ['powerups'], origin: 'br', box: [170, 60], dir: ['Column', 'Row'] },
  { id: 'center', name: 'Centre messages', sel: ['center-msg'], origin: 't', box: [440, 60], content: true },
  { id: 'fps', name: 'FPS, ping & room', sel: ['top-right'], origin: 'tr', box: [220, 32], dir: ['One line', 'Stacked'] },
  { id: 'speed', name: 'Speed meter', sel: ['speed'], origin: 't', box: [90, 26], content: true, dir: ['One line', 'Stacked'] },
  { id: 'medals', name: 'Medal pops', sel: ['medal-pop'], origin: 't', box: [240, 160], dir: ['Row', 'Column'] },
  { id: 'voice', name: 'Voice indicator', sel: ['voice-tx'], origin: 'tl', box: [130, 56], dir: ['Column', 'Row'] },
  { id: 'vote', name: 'Vote banner', sel: ['vote-banner'], origin: 't', box: [340, 56], dir: ['Stacked', 'One line'] },
  { id: 'crosshair', name: 'Crosshair', sel: ['crosshair', 'hitmarker'], origin: 'c', box: [36, 36] },
];
export const HUD_BY_ID = Object.fromEntries(HUD_ELEMENTS.map((d) => [d.id, d]));
const ANCHORS = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];
export const ANCHOR_NAMES = { tl: 'top-left corner', t: 'top edge', tr: 'top-right corner', l: 'left edge', c: 'screen centre', r: 'right edge', bl: 'bottom-left corner', b: 'bottom edge', br: 'bottom-right corner' };

const clampN = (v, lo, hi, d) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);

// a clean copy of a layout from anywhere (settings, an imported code)
export function sanitizeLayout(l) {
  const out = { v: 1, el: {} };
  const src = l && typeof l === 'object' && l.el && typeof l.el === 'object' ? l.el : {};
  for (const def of HUD_ELEMENTS) {
    const e = src[def.id];
    if (!e || typeof e !== 'object') continue;
    const o = {};
    if (ANCHORS.includes(e.a) && Number.isFinite(e.x) && Number.isFinite(e.y)) {
      o.a = e.a; o.x = clampN(e.x, -8000, 8000, 0); o.y = clampN(e.y, -8000, 8000, 0);
    }
    if (e.s != null && e.s !== 1) o.s = clampN(Number(e.s), 0.5, 2, 1);
    if (e.o != null && e.o !== 1) o.o = clampN(Number(e.o), 0.1, 1, 1);
    if (e.h) o.h = true;
    if (def.dir && e.d) { const d = Math.round(Number(e.d)); if (d >= 1 && d < def.dir.length) o.d = d; }
    if (def.mirror && e.m) o.m = 1;
    if (def.list) {
      if ((e.g === 'up' || e.g === 'down') && e.g !== def.list.g) o.g = e.g;
      if (['left', 'right', 'center'].includes(e.al) && e.al !== def.list.al) o.al = e.al;
    }
    if (Object.keys(o).length) out.el[def.id] = o;
  }
  return out;
}

// ---------------------------------------------------------------- presets
// Positions are the groups' origins (see HUD_ELEMENTS), relative to an anchor.
export const PRESETS = {
  default: { name: 'Default', desc: 'The standard HUD', layout: { v: 1, el: {} } },
  competitive: {
    name: 'Competitive',
    desc: 'Health and ammo by the crosshair, weapons down the right',
    layout: { v: 1, el: {
      // vitals and ammo pulled in under the crosshair, the weapon bar a
      // column at the right edge
      vitals: { a: 'c', x: -350, y: 210, s: 0.8 },
      weaponPanel: { a: 'c', x: 350, y: 210, s: 0.8 },
      weaponBar: { a: 'r', x: -40, y: 170, s: 0.8, d: 1 },
      powerups: { a: 'c', x: 350, y: 146, s: 0.85 },
      pickups: { a: 'c', x: 0, y: 200, s: 0.85 },
      medals: { a: 'c', x: 0, y: 40, s: 0.6 },
      chat: { a: 'bl', x: 16, y: -16, s: 0.85 },
      killfeed: { s: 0.85 },
      timer: { s: 0.85 },
      score: { s: 0.9 },
    } },
  },
  minimal: {
    name: 'Minimal',
    desc: 'Only what you need, a little faded',
    layout: { v: 1, el: {
      weaponBar: { h: true },
      pickups: { h: true },
      medals: { h: true },
      speed: { h: true },
      fps: { o: 0.6 },
      killfeed: { s: 0.85, o: 0.8 },
      chat: { s: 0.9, o: 0.75 },
      vitals: { s: 0.85, d: 1 },
      weaponPanel: { s: 0.85 },
      timer: { s: 0.85, o: 0.85 },
      score: { s: 0.9, o: 0.8 },
    } },
  },
};

Object.assign(PRESETS, {
  quake: {
    name: 'Arena classic',
    desc: 'One row along the bottom: ammo, health and armor, weapons above',
    layout: { v: 1, el: {
      vitals: { a: 'b', x: -250, y: -14, d: 1, s: 0.9 },
      weaponPanel: { a: 'bl', x: 300, y: -14, s: 0.9, m: 1 },
      weaponBar: { a: 'b', x: 0, y: -96, s: 0.85 },
      powerups: { a: 'br', x: -20, y: -18 },
      pickups: { a: 'b', x: 0, y: -150, s: 0.85 },
    } },
  },
  sides: {
    name: 'Side columns',
    desc: 'Health and armor as upright bars on the left, weapons in a column on the right: the middle stays clear',
    layout: { v: 1, el: {
      vitals: { a: 'l', x: 24, y: 150, d: 2 },
      weaponPanel: { a: 'r', x: -24, y: 200, d: 1, s: 0.9 },
      weaponBar: { a: 'r', x: -30, y: 60, d: 1, s: 0.8 },
      powerups: { a: 'r', x: -24, y: 260, s: 0.85 },
      pickups: { a: 'l', x: 24, y: 230, s: 0.8, al: 'left' },
      chat: { a: 'tl', x: 16, y: 170, s: 0.85, g: 'down' },
    } },
  },
  centre: {
    name: 'Crosshair cluster',
    desc: 'Everything small and close round the crosshair, for eyes that never leave the middle',
    layout: { v: 1, el: {
      vitals: { a: 'c', x: -230, y: 110, s: 0.6, d: 2 },
      weaponPanel: { a: 'c', x: 230, y: 110, s: 0.6, d: 1 },
      weaponBar: { a: 'c', x: 0, y: 190, s: 0.65 },
      powerups: { a: 'c', x: 230, y: -20, s: 0.7 },
      pickups: { a: 'c', x: 0, y: 140, s: 0.7 },
      medals: { a: 'c', x: 0, y: 60, s: 0.5 },
      killfeed: { s: 0.8 },
      chat: { s: 0.85 },
    } },
  },
  top: {
    name: 'Top bar',
    desc: 'Health, armor, ammo and weapons along the top: the bottom of the screen is free',
    layout: { v: 1, el: {
      vitals: { a: 'tl', x: 20, y: 100, d: 1, s: 0.75 },
      weaponPanel: { a: 'tr', x: -20, y: 150, s: 0.75, m: 1 },
      weaponBar: { a: 't', x: 0, y: 150, s: 0.7 },
      killfeed: { a: 'tl', x: 16, y: 120, s: 0.8 },
      fps: { a: 'br', x: -14, y: -10, s: 0.9 },
      powerups: { a: 'tr', x: -20, y: 215, d: 1, s: 0.85 },
      pickups: { a: 'b', x: 0, y: -40, s: 0.8, g: 'up' },
    } },
  },
  streamer: {
    name: 'Streamer',
    desc: 'The bottom-left corner left free for a webcam; chat and feeds moved out of the way',
    layout: { v: 1, el: {
      vitals: { a: 'b', x: -300, y: -16, d: 1, s: 0.85 },
      chat: { a: 'tr', x: -16, y: 60, s: 0.85, g: 'down', al: 'right' },
      killfeed: { a: 'tl', x: 16, y: 16, s: 0.85 },
      voice: { a: 'tr', x: -16, y: 230 },
    } },
  },
  mirrored: {
    name: 'Mirrored',
    desc: 'The default turned round: health and armor on the right, ammo on the left',
    layout: { v: 1, el: {
      vitals: { a: 'br', x: -320, y: -18, m: 1 },
      weaponPanel: { a: 'bl', x: 300, y: -18, m: 1 },
      powerups: { a: 'bl', x: 20, y: -100 },
      chat: { a: 'br', x: -320, y: -120, al: 'right' },
    } },
  },
});

// ---------------------------------------------------------------- share codes
export function encodeLayout(layout, crosshair) {
  const json = JSON.stringify({ l: sanitizeLayout(layout), x: crosshair || undefined });
  return 'BWHUD1.' + btoa(unescape(encodeURIComponent(json)));
}
export function decodeLayout(code) {
  const m = /^BWHUD1\.([A-Za-z0-9+/=]+)$/.exec(String(code).trim());
  if (!m) return null;
  try {
    const o = JSON.parse(decodeURIComponent(escape(atob(m[1]))));
    return { layout: sanitizeLayout(o.l), crosshair: o.x && typeof o.x === 'object' ? o.x : null };
  } catch { return null; }
}

// ---------------------------------------------------------------- geometry
const vOf = (code) => (code.includes('t') ? 't' : code.includes('b') ? 'b' : 'c');
const hOf = (code) => (code.includes('l') ? 'l' : code.includes('r') ? 'r' : 'c');
const join = (v, h) => (v === 'c' && h === 'c' ? 'c' : v === 'c' ? h : h === 'c' ? v : v + h);
const fx = (h) => (h === 'l' ? 0 : h === 'r' ? 1 : 0.5);
const fy = (v) => (v === 't' ? 0 : v === 'b' ? 1 : 0.5);

// a screen anchor's point
function anchorPoint(a, W = innerWidth, H = innerHeight) {
  return [fx(hOf(a)) * W, fy(vOf(a)) * H];
}
// the anchor nearest a point (screen thirds)
function nearestAnchor(cx, cy, W = innerWidth, H = innerHeight) {
  const h = cx < W / 3 ? 'l' : cx > (2 * W) / 3 ? 'r' : 'c';
  const v = cy < H / 3 ? 't' : cy > (2 * H) / 3 ? 'b' : 'c';
  return join(v, h);
}
// the point a group's CSS pins, given its options (lists: grow and align)
function originOf(def, e = {}) {
  if (!def.list) return def.origin;
  const g = e.g || def.list.g, al = e.al || def.list.al;
  return join(g === 'up' ? 'b' : 't', al === 'left' ? 'l' : al === 'right' ? 'r' : 'c');
}
function pointOf(r, code) {
  return [r.left + fx(hOf(code)) * r.width, r.top + fy(vOf(code)) * r.height];
}
// the minimum box around an origin point
function boxAround(p, code, [w, h]) {
  const left = p[0] - fx(hOf(code)) * w, top = p[1] - fy(vOf(code)) * h;
  return { left, top, right: left + w, bottom: top + h };
}
const union = (a, b) => (!b ? a : { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) });
const rectOf = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });

// ---------------------------------------------------------------- wrapping
const wraps = {}; // id -> { def, w, el }
let hudRoot = null;
let active = sanitizeLayout(settings.hudLayout);
const cache = {}; // id -> { P0, U, Q, s, origin } from the last apply

export function hudWrapper(id) { return wraps[id]?.w || null; }
export function hudLayoutCache(id) { return cache[id] || null; }

// Wrap each group once (Hud's constructor, after it made its own elements).
export function wrapHud(root) {
  hudRoot = root;
  for (const def of HUD_ELEMENTS) {
    if (wraps[def.id]) continue;
    const els = def.sel.map((id) => document.getElementById(id)).filter(Boolean);
    if (!els.length) continue;
    const w = document.createElement('div');
    w.className = def.kind === 'inline' ? 'hlw hlw-inline' : 'hlw hlw-layer';
    w.dataset.hl = def.id;
    els[0].before(w);
    for (const el of els) w.appendChild(el);
    wraps[def.id] = { def, w, el: els[0] };
    // an inline group's stock spot follows the size of what's above it in
    // its column (the timer gets its text after the HUD shows): lay out again
    if (def.kind === 'inline') sizeWatch.observe(els[0]);
  }
}
let sizeT = 0;
const sizeWatch = new ResizeObserver(() => {
  cancelAnimationFrame(sizeT);
  sizeT = requestAnimationFrame(() => { if (Object.keys(active.el).length) applyHudLayout(); });
});

// the group's content box as drawn right now (transforms included)
function contentRect(id) {
  const k = wraps[id];
  if (!k) return null;
  let r;
  if (k.def.content) {
    const range = document.createRange();
    range.selectNodeContents(k.el);
    r = range.getBoundingClientRect();
  } else r = k.el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? rectOf(r) : null;
}

// the box a group covers on screen right now: its minimum box, grown to
// whatever it shows (scaled and moved with it)
export function visualRect(id) {
  const c = cache[id], k = wraps[id];
  if (!c || !k) return null;
  const s = c.s;
  const nb = boxAround([0, 0], c.origin, boxSize(k.def));
  let v = { left: c.Q[0] + nb.left * s, top: c.Q[1] + nb.top * s, right: c.Q[0] + nb.right * s, bottom: c.Q[1] + nb.bottom * s };
  if (k.w.style.display !== 'none') v = union(v, contentRect(id));
  return v;
}

let crosshairBox = null; // the crosshair's size follows its settings (crosshair.js)
export function setCrosshairBox(px) { crosshairBox = px; }
const boxSize = (def) => (def.id === 'crosshair' && crosshairBox ? [Math.max(36, crosshairBox), Math.max(36, crosshairBox)] : def.box);

// ---------------------------------------------------------------- applying
export function setActiveLayout(l) { active = sanitizeLayout(l); applyHudLayout(); }

// Position everything for the current screen. Runs when the HUD shows (every
// match start), on resize, and on every edit in the editor.
export function applyHudLayout(layout = active) {
  if (!hudRoot || hudRoot.classList.contains('hidden')) return;
  const W = innerWidth, H = innerHeight;
  const ids = Object.keys(wraps);
  // classes and fades first, transforms off: then measure the stock spots
  for (const id of ids) {
    const { def, w } = wraps[id];
    const e = layout.el[id] || {};
    w.className = (def.kind === 'inline' ? 'hlw hlw-inline' : 'hlw hlw-layer') +
      (e.d === 1 ? ' o-alt' : e.d === 2 ? ' o-alt2' : '') + (e.m ? ' m-flip' : '') + (e.g ? ` g-${e.g}` : '') + (e.al ? ` a-${e.al}` : '');
    w.style.transform = '';
    w.style.transformOrigin = '';
    w.style.opacity = e.o != null && e.o !== 1 ? String(e.o) : '';
    w.style.display = e.h ? 'none' : '';
  }
  const m = {};
  for (const id of ids) {
    const { def, w, el } = wraps[id];
    if (w.style.display === 'none') { m[id] = null; continue; }
    const e = layout.el[id] || {};
    const origin = originOf(def, e);
    const P0 = pointOf(el.getBoundingClientRect(), origin);
    const wr = w.getBoundingClientRect();
    let content = null;
    if (def.content) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) content = rectOf(r);
    } else {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) content = rectOf(r);
    }
    m[id] = { origin, P0, wr: [wr.left, wr.top], U: union(boxAround(P0, origin, boxSize(def)), content) };
  }
  for (const id of ids) {
    const { def, w } = wraps[id];
    const mm = m[id];
    const e = layout.el[id] || {};
    const s = e.s ?? 1;
    if (!mm) { cache[id] = { ...(cache[id] || {}), s, hidden: true, origin: originOf(def, e), Q: cache[id]?.Q || anchorPoint('c', W, H) }; continue; }
    let Q = e.a ? (() => { const p = anchorPoint(e.a, W, H); return [p[0] + e.x, p[1] + e.y]; })() : [...mm.P0];
    // keep a customised group on screen (the saved spot stays as it is: a
    // bigger window puts it back); the stock ones are left exactly as they are
    const V = { left: Q[0] + s * (mm.U.left - mm.P0[0]), right: Q[0] + s * (mm.U.right - mm.P0[0]), top: Q[1] + s * (mm.U.top - mm.P0[1]), bottom: Q[1] + s * (mm.U.bottom - mm.P0[1]) };
    if (Object.keys(e).length) {
      if (V.right - V.left >= W || V.left < 0) Q[0] -= V.left; else if (V.right > W) Q[0] -= V.right - W;
      if (V.bottom - V.top >= H || V.top < 0) Q[1] -= V.top; else if (V.bottom > H) Q[1] -= V.bottom - H;
    }
    const T = [Q[0] - mm.P0[0], Q[1] - mm.P0[1]];
    if (Math.abs(T[0]) > 0.01 || Math.abs(T[1]) > 0.01 || s !== 1) {
      w.style.transformOrigin = `${mm.P0[0] - mm.wr[0]}px ${mm.P0[1] - mm.wr[1]}px`;
      w.style.transform = `translate(${T[0]}px, ${T[1]}px)${s !== 1 ? ` scale(${s})` : ''}`;
    }
    cache[id] = { origin: mm.origin, P0: mm.P0, U: mm.U, Q, s, hidden: false };
  }
}

// Where a group would sit if its origin were at Q: the entry to store
// (anchor from the box's centre, offset from that anchor).
export function placeAt(id, Q, W = innerWidth, H = innerHeight) {
  const c = cache[id];
  const s = c?.s ?? 1;
  const U = c?.U, P0 = c?.P0;
  const cx = U ? Q[0] + s * ((U.left + U.right) / 2 - P0[0]) : Q[0];
  const cy = U ? Q[1] + s * ((U.top + U.bottom) / 2 - P0[1]) : Q[1];
  const a = id === 'crosshair' ? 'c' : nearestAnchor(cx, cy, W, H);
  const p = anchorPoint(a, W, H);
  return { a, x: Math.round((Q[0] - p[0]) * 2) / 2, y: Math.round((Q[1] - p[1]) * 2) / 2 };
}

let resizeT = 0;
addEventListener('resize', () => {
  cancelAnimationFrame(resizeT);
  resizeT = requestAnimationFrame(() => applyHudLayout());
});
