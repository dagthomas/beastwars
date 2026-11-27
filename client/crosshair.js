// Crosshair styles, like Q3's cg_drawCrosshair / cg_crosshairSize: a type,
// colour, size, thickness, gap, outline and opacity (settings.crosshair).
// 'classic' is the stock 4-line cross (its own DOM in #crosshair, restyled
// through CSS variables); the others are SVG drawn into the same element,
// so the fire spread, hit / frag pulses, the hit marker and the name under
// the crosshair work with every type (style.css).
import { setCrosshairBox, applyHudLayout } from './hudlayout.js';

const CROSSHAIR_TYPES = [
  ['classic', 'Classic'], ['cross', 'Cross'], ['plus', 'Plus'], ['dot', 'Dot'], ['circle', 'Circle'],
  ['circledot', 'Circle & dot'], ['x', 'X'], ['chevron', 'Chevron'], ['brackets', 'Brackets'], ['t', 'T'], ['none', 'None'],
];
// dotColor: the centre dot's own colour (null = the main colour; classic: its orange)
const CROSSHAIR_DEFAULT = { type: 'classic', color: '#ffffff', dotColor: null, size: 24, thick: 2, gap: 5, outline: true, opacity: 1 };
// the types that have a centre dot (the picker offers a dot colour for these)
const DOT_TYPES = new Set(['classic', 'dot', 'circledot', 'brackets']);
const CROSSHAIR_SWATCHES = [['#ffffff', 'White'], ['#5cf08a', 'Green'], ['#ffe14a', 'Yellow'], ['#ff4a4a', 'Red'], ['#4ae8ff', 'Cyan'], ['#ff5ae0', 'Magenta']];

const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : d);
export function sanitizeCrosshair(c) {
  const d = CROSSHAIR_DEFAULT;
  if (!c || typeof c !== 'object') return { ...d };
  return {
    type: CROSSHAIR_TYPES.some(([k]) => k === c.type) ? c.type : d.type,
    color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color.toLowerCase() : d.color,
    dotColor: /^#[0-9a-f]{6}$/i.test(c.dotColor) ? c.dotColor.toLowerCase() : null,
    size: Math.round(num(c.size, 8, 64, d.size)),
    thick: Math.round(num(c.thick, 1, 6, d.thick)),
    gap: Math.round(num(c.gap, 0, 20, d.gap)),
    outline: c.outline !== false,
    opacity: Math.round(num(c.opacity, 0.1, 1, d.opacity) * 100) / 100,
  };
}
export const isDefaultCrosshair = (c) => Object.keys(CROSSHAIR_DEFAULT).every((k) => c[k] === CROSSHAIR_DEFAULT[k]);

// the SVG for a type (also the pickers' previews). Units are px, centred on 0.
function crosshairSVG(cfg, preview = false) {
  const c = sanitizeCrosshair(cfg);
  const r = c.size / 2, t = c.thick, g = Math.min(c.gap, r - 1);
  const W = Math.ceil(c.size + t * 2 + 6);
  const half = t % 2 ? 0.5 : 0; // odd widths sit on pixel centres: crisp
  const shapes = []; // [svg, arm dx, arm dy] (arms spread when firing)
  const line = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  const dc = c.dotColor ? ` style="color:${c.dotColor}"` : '';
  const dot = (rad) => `<circle class="fill" r="${rad}"${dc}/>`;
  const arm = (ux, uy, from, to) => shapes.push([line(ux * from, uy * from, ux * to, uy * to), ux * 4, uy * 4]);
  const k = Math.SQRT1_2;
  switch (c.type) {
    case 'classic': case 'cross':
      arm(0, -1, g, r); arm(0, 1, g, r); arm(-1, 0, g, r); arm(1, 0, g, r);
      if (c.type === 'classic') shapes.push([`<circle r="1" fill="${c.dotColor || '#ffb347'}" stroke="none"/>`]);
      break;
    case 'plus': shapes.push([line(-r, 0, r, 0) + line(0, -r, 0, r)]); break;
    case 'dot': shapes.push([dot(Math.max(1.5, c.size / 12 + t / 2))]); break;
    case 'circle': shapes.push([`<circle r="${Math.max(2, r - t / 2)}"/>`]); break;
    case 'circledot': shapes.push([`<circle r="${Math.max(3, r - t / 2)}"/>` + dot(Math.max(1, t * 0.8))]); break;
    case 'x': arm(-k, -k, g, r); arm(k, -k, g, r); arm(-k, k, g, r); arm(k, k, g, r); break;
    case 'chevron': shapes.push([`<polyline points="${-r * 0.8},${r * 0.6 + g * 0.3} 0,${g * 0.3} ${r * 0.8},${r * 0.6 + g * 0.3}"/>`]); break;
    case 'brackets': {
      const hh = r * 0.7, lip = Math.max(3, r * 0.35), x = Math.max(g + 2, r);
      shapes.push([`<polyline points="${-x + lip},${-hh} ${-x},${-hh} ${-x},${hh} ${-x + lip},${hh}"/>`, -4, 0]);
      shapes.push([`<polyline points="${x - lip},${-hh} ${x},${-hh} ${x},${hh} ${x - lip},${hh}"/>`, 4, 0]);
      shapes.push([dot(Math.max(1, t * 0.7))]);
      break;
    }
    case 't': arm(-1, 0, g, r); arm(1, 0, g, r); arm(0, 1, g, r); break;
    default: break; // none
  }
  const armed = shapes.some((s) => s[1] != null);
  // each shape: its dark outline (a wider stroke) under the colour
  const body = shapes.map(([svg, dx, dy]) => {
    const both = (c.outline ? `<g class="xo" stroke-width="${t + 2}">${svg}</g>` : '') + svg;
    return dx != null ? `<g class="arm" style="--dx:${dx}px;--dy:${dy}px">${both}</g>` : both;
  }).join('');
  const size = preview ? `width="100%" height="100%" style="color:${c.color}"` : `width="${W}" height="${W}" style="left:${-W / 2}px;top:${-W / 2}px;color:${c.color}"`;
  return `<svg class="xh${armed ? '' : ' solid'}" ${size} viewBox="${-W / 2} ${-W / 2} ${W} ${W}" fill="none" stroke="currentColor" stroke-width="${t}" aria-hidden="true"><g transform="translate(${half} ${half})">${body}</g></svg>`;
}

// draw it into the HUD's #crosshair
export function applyCrosshair(cfg) {
  const el = document.getElementById('crosshair');
  if (!el) return;
  const c = sanitizeCrosshair(cfg);
  el.querySelector('svg.xh')?.remove();
  el.classList.remove('xsvg');
  for (const p of ['--xc', '--xt', '--xa', '--xg', '--xo', '--xsh', '--xd']) el.style.removeProperty(p);
  el.style.opacity = c.opacity !== 1 ? String(c.opacity) : '';
  setCrosshairBox(c.size + 8);
  // the name under the crosshair clears a big one
  document.getElementById('hud')?.style.setProperty('--xn', `${Math.max(26, Math.round(c.size / 2 + 14))}px`);
  if (c.type === 'classic') {
    // the stock cross: CSS variables (nothing set = the stock look)
    if (!isDefaultCrosshair({ ...c, opacity: 1 })) {
      const g = Math.min(c.gap, c.size / 2 - 1);
      el.style.setProperty('--xc', c.color);
      el.style.setProperty('--xt', `${c.thick}px`);
      el.style.setProperty('--xo', `${-Math.floor(c.thick / 2)}px`);
      el.style.setProperty('--xg', `${g}px`);
      el.style.setProperty('--xa', `${Math.max(1, Math.round(c.size / 2 - g))}px`);
      if (!c.outline) el.style.setProperty('--xsh', 'none');
      if (c.dotColor) el.style.setProperty('--xd', c.dotColor);
    }
  } else {
    el.classList.add('xsvg');
    el.insertAdjacentHTML('beforeend', crosshairSVG(c));
  }
  applyHudLayout();
}

// The picker: type previews (click one, or step with the arrows), colour
// with swatches, size, thickness, gap, outline and opacity. get() returns
// the current settings, set(cfg) stores and applies them.
let pickerN = 0;
export function crosshairPicker(root, get, set) {
  const n = ++pickerN;
  root.classList.add('xh-picker');
  root.innerHTML = `
    <div class="xh-types" role="radiogroup" aria-label="Crosshair type">
      <button type="button" class="xh-step" data-step="-1" aria-label="Previous crosshair type">‹</button>
      <div class="xh-list"></div>
      <button type="button" class="xh-step" data-step="1" aria-label="Next crosshair type">›</button>
    </div>
    <div class="xh-name hint" aria-live="polite"></div>
    <div class="xh-colors">
      <label class="swatch xh-pick" title="Any colour"><input type="color" id="xh-color-${n}" aria-label="Crosshair colour"></label>
      ${CROSSHAIR_SWATCHES.map(([c, name]) => `<button type="button" class="xh-sw" data-c="${c}" style="--c:${c}" title="${name}" aria-label="${name}"></button>`).join('')}
    </div>
    <div class="xh-colors xh-dot" hidden>
      <span class="xh-dl">Dot</span>
      <button type="button" class="xh-same" title="The dot uses the main colour">Same</button>
      <label class="swatch xh-pick" title="Any dot colour"><input type="color" id="xh-dot-${n}" aria-label="Dot colour"></label>
      ${CROSSHAIR_SWATCHES.map(([c, name]) => `<button type="button" class="xh-sw" data-dc="${c}" style="--c:${c}" title="${name} dot" aria-label="${name} dot"></button>`).join('')}
    </div>
    <div class="xh-sliders">
      <label class="lbl">Size <b data-v="size"></b><input type="range" data-k="size" min="8" max="64" step="1"></label>
      <label class="lbl">Thickness <b data-v="thick"></b><input type="range" data-k="thick" min="1" max="6" step="1"></label>
      <label class="lbl">Gap <b data-v="gap"></b><input type="range" data-k="gap" min="0" max="20" step="1"></label>
      <label class="lbl">Opacity <b data-v="opacity"></b><input type="range" data-k="opacity" min="0.1" max="1" step="0.05"></label>
    </div>
    <div class="toggles"><label class="switch"><input type="checkbox" data-k="outline"><span class="knob"></span>Dark outline</label>
      <button type="button" class="btn ghost small" data-act="reset">Default style</button></div>`;
  const list = root.querySelector('.xh-list');
  const change = (patch) => { set(sanitizeCrosshair({ ...get(), ...patch })); sync(); };
  function sync() {
    const c = sanitizeCrosshair(get());
    list.innerHTML = CROSSHAIR_TYPES.map(([k, name]) => `<button type="button" role="radio" class="xh-type${k === c.type ? ' on' : ''}" data-t="${k}" aria-checked="${k === c.type}" title="${name}" aria-label="${name}">${k === 'none' ? '<span>none</span>' : crosshairSVG({ ...c, type: k, size: Math.min(c.size, 28), opacity: 1 }, true)}</button>`).join('');
    root.querySelector('.xh-name').textContent = CROSSHAIR_TYPES.find(([k]) => k === c.type)[1];
    root.querySelector('input[type=color]').value = c.color;
    for (const b of root.querySelectorAll('.xh-sw[data-c]')) b.classList.toggle('on', b.dataset.c === c.color);
    // the dot's colour: offered for types with a dot
    const dotRow = root.querySelector('.xh-dot');
    dotRow.hidden = !DOT_TYPES.has(c.type);
    dotRow.querySelector('.xh-same').classList.toggle('on', !c.dotColor);
    dotRow.querySelector('input[type=color]').value = c.dotColor || c.color;
    for (const b of dotRow.querySelectorAll('.xh-sw')) b.classList.toggle('on', b.dataset.dc === c.dotColor);
    for (const i of root.querySelectorAll('input[type=range]')) i.value = c[i.dataset.k];
    for (const b of root.querySelectorAll('[data-v]')) b.textContent = b.dataset.v === 'opacity' ? `${Math.round(c.opacity * 100)}%` : `${c[b.dataset.v]}px`;
    root.querySelector('[data-k=outline]').checked = c.outline;
  }
  list.addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) { change({ type: b.dataset.t }); root.querySelector(`[data-t="${b.dataset.t}"]`)?.focus(); } });
  for (const b of root.querySelectorAll('.xh-step')) {
    b.onclick = () => {
      const i = CROSSHAIR_TYPES.findIndex(([k]) => k === sanitizeCrosshair(get()).type);
      change({ type: CROSSHAIR_TYPES[(i + Number(b.dataset.step) + CROSSHAIR_TYPES.length) % CROSSHAIR_TYPES.length][0] });
    };
  }
  root.querySelector('input[type=color]').oninput = (e) => change({ color: e.target.value });
  for (const b of root.querySelectorAll('.xh-sw[data-c]')) b.onclick = () => change({ color: b.dataset.c });
  const dotRow = root.querySelector('.xh-dot');
  dotRow.querySelector('input[type=color]').oninput = (e) => change({ dotColor: e.target.value });
  dotRow.querySelector('.xh-same').onclick = () => change({ dotColor: null });
  for (const b of dotRow.querySelectorAll('.xh-sw')) b.onclick = () => change({ dotColor: b.dataset.dc });
  for (const i of root.querySelectorAll('input[type=range]')) i.oninput = () => change({ [i.dataset.k]: Number(i.value) });
  root.querySelector('[data-k=outline]').onchange = (e) => change({ outline: e.target.checked });
  root.querySelector('[data-act=reset]').onclick = () => { set({ ...CROSSHAIR_DEFAULT }); sync(); };
  sync();
  return { sync };
}
