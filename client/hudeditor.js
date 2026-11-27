// "Customize HUD": the real HUD over the menu's live arena, driven by a fake
// match (HudSim), with a box over every group to drag (mouse, touch, or Tab
// + arrow keys). Snaps to a grid and to the screen's centre and edges;
// per group: size, opacity, visibility and orientation; presets, undo,
// share codes; the crosshair's style. Layouts are stored by hudlayout.js.
import { settings, saveSettings } from './settings.js';
import {
  HUD_ELEMENTS, HUD_BY_ID, PRESETS, ANCHOR_NAMES, sanitizeLayout, setActiveLayout, visualRect,
  hudLayoutCache, placeAt, encodeLayout, decodeLayout,
} from './hudlayout.js';
import { applyCrosshair, crosshairPicker, sanitizeCrosshair, isDefaultCrosshair } from './crosshair.js';
import { enhanceSelects, selectOpen } from './ui/select.js';
import { enhanceRanges } from './ui/controls.js';
import { WEAPONS, DEFAULT_WEAPONS, ITEMS, POWERUPS } from '/shared/game.js';
import { MEDAL_ORDER } from '/shared/medals.js';
import { esc } from './ui/dom.js';

// little diagrams for the choices (picture buttons and the right-click menu)
const svg = (body) => `<svg viewBox="0 0 34 22" aria-hidden="true">${body}</svg>`;
const bar = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5" fill="currentColor"/>`;
function layoutGlyph(name) {
  const n = name.toLowerCase();
  if (n.includes('upright')) return svg(bar(9, 2, 5, 18) + bar(20, 7, 5, 13));
  if (/stack|column|vertical/.test(n)) return svg(bar(7, 2, 20, 5) + bar(7, 9, 20, 5) + bar(7, 16, 20, 4));
  return svg(bar(2, 6, 8, 10) + bar(13, 6, 8, 10) + bar(24, 6, 8, 10)); // side by side, row, one line...
}
const GLYPH = {
  down: svg(bar(6, 2, 22, 4) + bar(6, 8, 22, 4) + '<path d="M17 14v6M14 17l3 3 3-3" stroke="currentColor" stroke-width="1.6" fill="none"/>'),
  up: svg('<path d="M17 8V2M14 5l3-3 3 3" stroke="currentColor" stroke-width="1.6" fill="none"/>' + bar(6, 10, 22, 4) + bar(6, 16, 22, 4)),
  left: svg(bar(3, 3, 24, 4) + bar(3, 9, 16, 4) + bar(3, 15, 20, 4)),
  center: svg(bar(5, 3, 24, 4) + bar(9, 9, 16, 4) + bar(7, 15, 20, 4)),
  right: svg(bar(7, 3, 24, 4) + bar(15, 9, 16, 4) + bar(11, 15, 20, 4)),
};
const GROW_NAMES = { down: 'Newest on top', up: 'Newest at the bottom' };
const ALIGN_NAMES = { left: 'Left', center: 'Centre', right: 'Right' };

const UNDO_MAX = 50;
const SNAP_PX = 8; // centre / edge snapping reach

export class HudEditor {
  constructor({ hud, onClose, transition }) {
    this.hud = hud;
    this.onClose = onClose;
    this.transition = transition; // (swap) => runs swap behind a page transition
    this.active = false;
  }

  // ---------------------------------------------------------------- open / close
  // live: opened in a match (the pause menu's Settings): the real HUD, fed by
  // the game, no simulated match; it runs its own frame loop
  open({ live = false } = {}) {
    if (this.active) return;
    this.active = true;
    this.live = live;
    this.saved = { layout: sanitizeLayout(settings.hudLayout), xh: sanitizeCrosshair(settings.crosshair) };
    this.layout = structuredClone(this.saved.layout);
    this.xh = { ...this.saved.xh };
    this.undoStack = [];
    this.lastCheck = { key: null, t: 0 };
    this.sel = null;
    this.snap = settings.hudEditor?.snap !== false;
    this.grid = [4, 8, 16, 32].includes(settings.hudEditor?.grid) ? settings.hudEditor.grid : 8;
    if (!live) { this.hud.reset(); this.hud.show(true); }
    this.build();
    this.sim = live ? { start() {}, stop() {}, paused: false } : new HudSim(this.hud);
    this.sim.start();
    if (live) this.el.querySelector('[data-act=sim]')?.remove();
    this.commit();
    // (frame() is called by the menu's loop, main.js, at the render cap;
    // in a match by its own)
    this.frame();
    if (live) {
      const loop = () => { if (!this.active) return; this.frame(); this.liveRaf = requestAnimationFrame(loop); };
      this.liveRaf = requestAnimationFrame(loop);
    }
    this.el.querySelector('.hle-box')?.focus({ preventScroll: true });
  }

  close(save) {
    if (!this.active || this.closing) return;
    if (this.transition) {
      this.closing = true;
      this.transition(() => { this.closing = false; this.finishClose(save); });
      return;
    }
    this.finishClose(save);
  }

  finishClose(save) {
    if (!this.active) return;
    this.active = false;
    if (save) {
      settings.hudLayout = Object.keys(this.layout.el).length ? sanitizeLayout(this.layout) : null;
      settings.crosshair = isDefaultCrosshair(this.xh) ? null : { ...this.xh };
      settings.hudEditor = { snap: this.snap, grid: this.grid };
      saveSettings();
      setActiveLayout(settings.hudLayout);
      applyCrosshair(settings.crosshair);
    } else {
      setActiveLayout(this.saved.layout);
      applyCrosshair(this.saved.xh);
    }
    this.sim.stop();
    cancelAnimationFrame(this.liveRaf);
    if (!this.live) { this.hud.reset(); this.hud.show(false); }
    this.closeMenu();
    this.el.remove();
    removeEventListener('keydown', this.onKey, true);
    this.onClose?.(save, this.live);
  }

  // ---------------------------------------------------------------- state
  entry(id) { return this.layout.el[id] || (this.layout.el[id] = {}); }

  // live: store, lay out, refresh the panel
  commit() {
    this.layout = sanitizeLayout(this.layout);
    setActiveLayout(this.layout);
    this.syncPanel();
  }

  // an undo step before a change; a burst of the same change (a slider
  // drag, held arrow keys) is one step
  checkpoint(key = null) {
    const now = performance.now();
    const burst = key && key === this.lastCheck.key && now - this.lastCheck.t < 1000;
    this.lastCheck = { key, t: now };
    if (burst) return;
    this.undoStack.push(JSON.stringify({ l: this.layout, x: this.xh }));
    if (this.undoStack.length > UNDO_MAX) this.undoStack.shift();
    this.syncUndo();
  }
  undo() {
    const snap = this.undoStack.pop();
    if (!snap) return;
    const { l, x } = JSON.parse(snap);
    this.layout = l;
    this.xh = x;
    this.lastCheck = { key: null, t: 0 };
    applyCrosshair(this.xh);
    this.commit();
    this.picker?.sync();
    this.syncUndo();
  }
  syncUndo() {
    const b = this.el?.querySelector('[data-act=undo]');
    if (b) { b.disabled = !this.undoStack.length; b.textContent = this.undoStack.length ? `Undo (${this.undoStack.length})` : 'Undo'; }
  }

  // move a group so its origin lands at Q (clamped on screen by its box)
  moveTo(id, Q) {
    Object.assign(this.entry(id), placeAt(id, Q));
    this.commit();
  }

  // a change that moves the group's pinned point (orientation, growth,
  // alignment): keep its box where it is on screen
  setOption(id, key, value) {
    this.checkpoint();
    const before = visualRect(id);
    const e = this.entry(id);
    if (value == null || value === 0 || value === false) delete e[key]; else e[key] = value;
    this.commit();
    const c = hudLayoutCache(id);
    if (!before || !c || c.hidden) return;
    const code = c.origin;
    const fx = code.includes('l') ? 0 : code.includes('r') ? 1 : 0.5;
    const fy = code.includes('t') ? 0 : code.includes('b') ? 1 : 0.5;
    this.moveTo(id, [before.left + fx * (before.right - before.left), before.top + fy * (before.bottom - before.top)]);
  }

  // a picture-button / menu choice: d (layout), g (grows), al (align)
  pick(id, k, v) {
    const def = HUD_BY_ID[id];
    if (k === 'd') this.setOption(id, 'd', Number(v));
    else this.setOption(id, k, v === def.list[k] ? null : v);
  }
  // which picture buttons show as chosen
  syncSegs(root, def, e) {
    const cur = { d: String(e.d || 0), g: e.g || def.list?.g, al: e.al || def.list?.al };
    for (const b of root.querySelectorAll('[data-seg] button')) b.setAttribute('aria-pressed', String(cur[b.parentElement.dataset.seg] === b.dataset.v));
  }

  // Right-click on a box: its options in a menu at the pointer (layout,
  // mirror, size, opacity, list direction and alignment, hide, reset)
  menu(id, x, y) {
    this.closeMenu();
    const def = HUD_BY_ID[id];
    const m = document.createElement('div');
    m.className = 'hle-menu';
    m.setAttribute('role', 'menu');
    const row = (k, items) => `<div class="hle-mrow" data-seg="${k}">${items.map(([v, t]) => `<button type="button" data-v="${v}">${esc(t)}</button>`).join('')}</div>`;
    m.innerHTML = `<h4>${esc(def.name)}</h4>
      ${def.dir ? `<div class="hle-mlbl">Layout</div>${row('d', def.dir.map((t, i) => [i, t]))}` : ''}
      ${def.mirror ? `<div class="hle-mlbl">Side</div>${row('m', [[0, 'Normal'], [1, 'Mirrored']])}` : ''}
      ${def.list ? `<div class="hle-mlbl">Grows</div>${row('g', [['down', 'Newest on top'], ['up', 'Newest at bottom']])}<div class="hle-mlbl">Align</div>${row('al', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']])}` : ''}
      <div class="hle-mlbl">Size</div>${row('s', [[0.6, '60%'], [0.8, '80%'], [1, '100%'], [1.25, '125%'], [1.5, '150%']])}
      <div class="hle-mlbl">Opacity</div>${row('o', [[0.4, '40%'], [0.7, '70%'], [1, '100%']])}
      ${row('act', [['hide', 'Hide'], ['reset', 'Reset']])}`;
    document.body.appendChild(m);
    const sync = () => {
      const e = this.layout.el[id] || {};
      const cur = { d: String(e.d || 0), m: String(e.m ? 1 : 0), g: e.g || def.list?.g, al: e.al || def.list?.al, s: String(e.s ?? 1), o: String(e.o ?? 1) };
      for (const b of m.querySelectorAll('[data-seg] button')) b.setAttribute('aria-pressed', String(cur[b.parentElement.dataset.seg] === b.dataset.v));
    };
    for (const b of m.querySelectorAll('[data-seg] button')) {
      b.onclick = () => {
        const k = b.parentElement.dataset.seg, v = b.dataset.v;
        if (k === 'd' || k === 'g' || k === 'al') this.pick(id, k, v);
        else if (k === 'm') this.setOption(id, 'm', v === '1' ? 1 : null);
        else if (k === 's' || k === 'o') { this.checkpoint(); const e = this.entry(id); if (Number(v) === 1) delete e[k]; else e[k] = Number(v); this.commit(); }
        else if (v === 'hide') { this.checkpoint(); this.entry(id).h = true; this.commit(); this.closeMenu(); return; }
        else if (v === 'reset') { this.checkpoint(); delete this.layout.el[id]; this.commit(); }
        sync();
        this.syncPanel();
      };
    }
    sync();
    // on screen, next to the pointer
    const r = m.getBoundingClientRect();
    m.style.left = `${Math.max(6, Math.min(innerWidth - r.width - 6, x + 4))}px`;
    m.style.top = `${Math.max(6, Math.min(innerHeight - r.height - 6, y + 4))}px`;
    this.menuEl = m;
    this.menuOff = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !m.contains(e.target)) this.closeMenu(); };
    setTimeout(() => { addEventListener('pointerdown', this.menuOff, true); addEventListener('keydown', this.menuOff, true); }, 0);
  }
  closeMenu() {
    if (!this.menuEl) return;
    this.menuEl.remove();
    this.menuEl = null;
    removeEventListener('pointerdown', this.menuOff, true);
    removeEventListener('keydown', this.menuOff, true);
  }

  select(id) {
    if (this.sel === id) return;
    this.sel = id;
    for (const b of this.el.querySelectorAll('.hle-box')) b.classList.toggle('sel', b.dataset.id === id);
    this.buildSel();
  }

  // ---------------------------------------------------------------- DOM
  build() {
    const el = this.el = document.createElement('div');
    el.id = 'hud-editor';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Customize HUD');
    el.innerHTML = `
      <div class="hle-shade"></div>
      <div class="hle-grid"></div>
      <div class="hle-guide v"></div><div class="hle-guide h"></div>
      <div class="hle-boxes">${HUD_ELEMENTS.map((d) => `<button type="button" class="hle-box" data-id="${d.id}" aria-label="${esc(d.name)}: drag, or use the arrow keys to move it"><span class="hle-tag">${esc(d.name)}</span></button>`).join('')}</div>
      <section class="hle-panel" aria-label="HUD editor">
        <div class="hle-head"><b>Customize HUD</b><button type="button" class="btn ghost small" data-act="collapse" aria-expanded="true">Hide</button></div>
        <div class="hle-body">
          <div class="hle-row">
            <button type="button" class="btn small" data-act="sim">Pause simulation</button>
            <button type="button" class="btn small" data-act="undo" disabled>Undo</button>
          </div>
          <div class="hle-toggle-row">
            <label><input type="checkbox" data-k="snap"> Snap to grid</label>
            <label>Grid <select data-k="grid">${[4, 8, 16, 32].map((g) => `<option value="${g}">${g} px</option>`).join('')}</select></label>
          </div>
          <div class="hle-sec">
            <div class="lbl">Presets</div>
            <div class="hle-presets">${Object.entries(PRESETS).map(([k, p]) => `<button type="button" data-preset="${k}"><b>${esc(p.name)}</b>${p.desc ? `<span>${esc(p.desc)}</span>` : ''}</button>`).join('')}</div>
          </div>
          <div class="hle-sec hle-sel" aria-live="polite"></div>
          <p class="hle-warn" data-el="xwarn" hidden>The crosshair is off-centre: your shots still go to the centre of the screen.</p>
          <details class="hle-sec">
            <summary>Share a layout</summary>
            <textarea class="hle-code" aria-label="Layout code" spellcheck="false" placeholder="Paste a layout code here and press Import"></textarea>
            <div class="hle-row"><button type="button" class="btn ghost small" data-act="export">Copy code</button><button type="button" class="btn ghost small" data-act="import">Import</button></div>
            <p class="hint" data-el="codemsg" role="status"></p>
          </details>
          <div class="hle-keys">Drag a box to move it. <kbd>Tab</kbd> steps through them; arrow keys nudge 1 px (<kbd>Shift</kbd>: 10 px); <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes.</div>
        </div>
        <div class="hle-row hle-foot">
          <button type="button" class="btn ghost small danger" data-act="resetall">Reset all</button>
          <button type="button" class="btn ghost small" data-act="cancel">Cancel</button>
          <button type="button" class="btn cta small" data-act="done">Done</button>
        </div>
      </section>`;
    document.body.appendChild(el);
    this.boxes = Object.fromEntries([...el.querySelectorAll('.hle-box')].map((b) => [b.dataset.id, b]));
    this.guides = { v: el.querySelector('.hle-guide.v'), h: el.querySelector('.hle-guide.h') };
    this.gridEl = el.querySelector('.hle-grid');
    const $ = (s) => el.querySelector(s);

    // boxes: drag, focus = select, arrow keys
    for (const [id, b] of Object.entries(this.boxes)) {
      b.addEventListener('pointerdown', (e) => this.dragStart(e, id));
      b.addEventListener('focus', () => this.select(id));
      b.addEventListener('click', () => this.select(id));
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); this.select(id); this.menu(id, e.clientX, e.clientY); });
    }
    this.onKey = (e) => this.key(e);
    addEventListener('keydown', this.onKey, true);

    // panel
    $('[data-act=sim]').onclick = (e) => { this.sim.paused = !this.sim.paused; e.target.textContent = this.sim.paused ? 'Resume simulation' : 'Pause simulation'; };
    $('[data-act=undo]').onclick = () => this.undo();
    $('[data-act=done]').onclick = () => this.close(true);
    $('[data-act=cancel]').onclick = () => this.close(false);
    $('[data-act=resetall]').onclick = () => { this.checkpoint(); this.layout = { v: 1, el: {} }; this.commit(); };
    $('[data-act=collapse]').onclick = (e) => {
      const c = $('.hle-panel').classList.toggle('collapsed');
      e.target.textContent = c ? 'Show' : 'Hide';
      e.target.setAttribute('aria-expanded', String(!c));
    };
    for (const b of el.querySelectorAll('[data-preset]')) {
      b.onclick = () => { this.checkpoint(); this.layout = structuredClone(PRESETS[b.dataset.preset].layout); this.commit(); };
    }
    const snap = $('[data-k=snap]'), grid = $('[data-k=grid]');
    snap.checked = this.snap;
    grid.value = String(this.grid);
    snap.onchange = () => { this.snap = snap.checked; };
    grid.onchange = () => { this.grid = Number(grid.value); this.gridEl.style.setProperty('--g', `${this.grid}px`); };
    this.gridEl.style.setProperty('--g', `${this.grid}px`);
    const code = $('.hle-code'), msg = $('[data-el=codemsg]');
    $('[data-act=export]').onclick = () => {
      code.value = encodeLayout(this.layout, isDefaultCrosshair(this.xh) ? null : this.xh);
      code.select();
      navigator.clipboard?.writeText(code.value).then(() => { msg.textContent = 'Copied to the clipboard.'; }, () => { msg.textContent = 'Copy the code above.'; });
    };
    $('[data-act=import]').onclick = () => {
      const r = decodeLayout(code.value);
      if (!r) { msg.textContent = "That isn't a Beastwars HUD code (they start with BWHUD1.)."; return; }
      this.checkpoint();
      this.layout = r.layout;
      if (r.crosshair) { this.xh = sanitizeCrosshair(r.crosshair); applyCrosshair(this.xh); }
      this.commit();
      this.picker?.sync();
      msg.textContent = 'Layout imported.';
    };
    this.panelDrag($('.hle-head'), $('.hle-panel'));
    enhanceSelects(el);
  }

  // the selected group's controls
  buildSel() {
    const box = this.el.querySelector('.hle-sel');
    const def = HUD_BY_ID[this.sel];
    this.picker = null;
    if (!def) { box.innerHTML = '<p class="hint">Pick a box to size, fade, hide or turn it.</p>'; return; }
    box.innerHTML = `
      <h3>${esc(def.name)}</h3>
      <p class="hint" data-el="anchor"></p>
      <label class="switch"><input type="checkbox" data-k="vis"><span class="knob"></span>Show</label>
      <label class="lbl">Size <b data-v="s"></b><input type="range" data-k="s" min="50" max="200" step="5" aria-label="Size of ${esc(def.name)}"></label>
      <label class="lbl">Opacity <b data-v="o"></b><input type="range" data-k="o" min="10" max="100" step="5" aria-label="Opacity of ${esc(def.name)}"></label>
      ${def.dir ? `<div class="lbl">Layout</div><div class="hle-seg" data-seg="d">${def.dir.map((t, i) => `<button type="button" data-v="${i}" title="${esc(t)}">${layoutGlyph(t)}${esc(t)}</button>`).join('')}</div>` : ''}
      ${def.mirror ? '<label class="switch" title="Icons and numbers on the other side, bars filling the other way"><input type="checkbox" data-k="m"><span class="knob"></span>Mirror</label>' : ''}
      ${def.list ? `<div class="lbl">Grows</div><div class="hle-seg" data-seg="g">${['down', 'up'].map((v) => `<button type="button" data-v="${v}">${GLYPH[v]}${GROW_NAMES[v]}</button>`).join('')}</div>
        <div class="lbl">Align</div><div class="hle-seg" data-seg="al">${['left', 'center', 'right'].map((v) => `<button type="button" data-v="${v}">${GLYPH[v]}${ALIGN_NAMES[v]}</button>`).join('')}</div>` : ''}
      <div class="hint">Tip: right-click a box for its options.</div>
      ${def.id === 'crosshair' ? '<div class="hle-row"><button type="button" class="btn ghost small" data-act="centre">Back to the centre</button></div><div class="xh-mount"></div>' : ''}
      <div class="hle-row"><button type="button" class="btn ghost small" data-act="reset">${def.id === 'crosshair' ? 'Reset placement' : `Reset ${esc(def.name.toLowerCase())}`}</button></div>`;
    const id = def.id;
    box.querySelector('[data-k=vis]').onchange = (e) => { this.checkpoint(); if (e.target.checked) delete this.entry(id).h; else this.entry(id).h = true; this.commit(); };
    for (const k of ['s', 'o']) {
      box.querySelector(`[data-k=${k}]`).oninput = (e) => { this.checkpoint(`${k}:${id}`); this.entry(id)[k] = Number(e.target.value) / 100; this.commit(); };
    }
    for (const b of box.querySelectorAll('[data-seg] button')) b.onclick = () => this.pick(id, b.parentElement.dataset.seg, b.dataset.v);
    box.querySelector('[data-k=m]')?.addEventListener('change', (e) => this.setOption(id, 'm', e.target.checked ? 1 : null));
    box.querySelector('[data-act=reset]').onclick = () => { this.checkpoint(); delete this.layout.el[id]; this.commit(); };
    box.querySelector('[data-act=centre]')?.addEventListener('click', () => { this.checkpoint(); const e = this.entry(id); delete e.a; delete e.x; delete e.y; this.commit(); });
    const mount = box.querySelector('.xh-mount');
    if (mount) {
      this.picker = crosshairPicker(mount, () => this.xh, (c) => {
        this.checkpoint(`xh:${Object.keys(c).filter((k) => c[k] !== this.xh[k]).join()}`);
        this.xh = c;
        applyCrosshair(c);
      });
    }
    enhanceSelects(box);
    enhanceRanges(box);
    this.syncPanel();
  }

  syncPanel() {
    if (!this.el) return;
    const box = this.el.querySelector('.hle-sel');
    const def = HUD_BY_ID[this.sel];
    if (def) {
      const e = this.layout.el[def.id] || {};
      box.querySelector('[data-el=anchor]').textContent = e.a ? `Anchored to the ${ANCHOR_NAMES[e.a]}${e.a === 'c' ? '' : ''}, ${Math.round(e.x)}, ${Math.round(e.y)} px from it` : 'In its standard place';
      box.querySelector('[data-k=vis]').checked = !e.h;
      box.querySelector('[data-k=s]').value = Math.round((e.s ?? 1) * 100);
      box.querySelector('[data-k=o]').value = Math.round((e.o ?? 1) * 100);
      box.querySelector('[data-v=s]').textContent = `${Math.round((e.s ?? 1) * 100)}%`;
      box.querySelector('[data-v=o]').textContent = `${Math.round((e.o ?? 1) * 100)}%`;
      this.syncSegs(box, def, e);
      const m = box.querySelector('[data-k=m]'); if (m) m.checked = !!e.m;
    }
    this.el.querySelector('[data-el=xwarn]').hidden = !this.crosshairOff();
    this.syncUndo();
  }

  crosshairOff() {
    const e = this.layout.el.crosshair;
    return !!(e?.a && (Math.abs(e.x) > 0.5 || Math.abs(e.y) > 0.5) && !e.h);
  }

  // ---------------------------------------------------------------- per frame
  frame() {
    const W = innerWidth, H = innerHeight;
    for (const def of HUD_ELEMENTS) {
      const b = this.boxes[def.id];
      const v = visualRect(def.id);
      if (!v) { b.hidden = true; continue; }
      b.hidden = false;
      const w = Math.max(14, v.right - v.left), h = Math.max(14, v.bottom - v.top);
      const x = Math.max(0, Math.min(W - w, v.left - (w - (v.right - v.left)) / 2));
      const y = Math.max(0, Math.min(H - h, v.top - (h - (v.bottom - v.top)) / 2));
      b.style.transform = `translate(${x}px, ${y}px)`;
      b.style.width = `${w}px`;
      b.style.height = `${h}px`;
      b.classList.toggle('off', !!this.layout.el[def.id]?.h);
      b.classList.toggle('low', y < 26);
    }
  }

  // ---------------------------------------------------------------- dragging
  dragStart(e, id) {
    if (e.button !== 0) return;
    const c = hudLayoutCache(id), V0 = visualRect(id);
    if (!c || !V0 || c.hidden) return;
    e.preventDefault();
    this.boxes[id].focus({ preventScroll: true });
    this.select(id);
    const b = this.boxes[id];
    b.setPointerCapture(e.pointerId);
    const d = { id, x0: e.clientX, y0: e.clientY, V0, Q0: [...c.Q], moved: false };
    const move = (ev) => {
      const dx = ev.clientX - d.x0, dy = ev.clientY - d.y0;
      if (!d.moved) {
        if (Math.hypot(dx, dy) < 3) return;
        d.moved = true;
        this.checkpoint();
        this.el.classList.add('dragging');
        this.gridEl.classList.toggle('on', this.snap);
        b.classList.add('drag');
      }
      const s = this.snapDelta(d.V0, dx, dy);
      this.showGuides(s.gx, s.gy);
      this.moveTo(id, [d.Q0[0] + s.dx, d.Q0[1] + s.dy]);
    };
    const up = () => {
      b.removeEventListener('pointermove', move);
      b.removeEventListener('pointerup', up);
      b.removeEventListener('pointercancel', up);
      this.el.classList.remove('dragging');
      b.classList.remove('drag');
      this.showGuides(null, null);
    };
    b.addEventListener('pointermove', move);
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
  }

  // where a box moved by (dx, dy) snaps: the screen's centre lines and
  // edges first (with a guide), else the grid; always on screen
  snapDelta(V0, dx, dy) {
    const W = innerWidth, H = innerHeight;
    const axis = (lo, hi, d, size) => {
      const a = lo + d, b = hi + d, mid = (a + b) / 2;
      let best = null;
      for (const [off, g] of [[size / 2 - mid, size / 2], [-a, 0], [size - b, size]]) {
        if (Math.abs(off) <= SNAP_PX && (!best || Math.abs(off) < Math.abs(best[0]))) best = [off, g];
      }
      let adj = 0, guide = null;
      if (best) [adj, guide] = best;
      else if (this.snap) adj = Math.round(a / this.grid) * this.grid - a;
      let out = d + adj;
      if (lo + out < 0) out = -lo; else if (hi + out > size) out = size - hi;
      return [out, guide];
    };
    const [sx, gx] = axis(V0.left, V0.right, dx, W);
    const [sy, gy] = axis(V0.top, V0.bottom, dy, H);
    return { dx: sx, dy: sy, gx, gy };
  }

  showGuides(gx, gy) {
    const { v, h } = this.guides;
    v.classList.toggle('on', gx != null);
    h.classList.toggle('on', gy != null);
    if (gx != null) v.style.left = `${Math.min(innerWidth - 1, gx)}px`;
    if (gy != null) h.style.top = `${Math.min(innerHeight - 1, gy)}px`;
  }

  // ---------------------------------------------------------------- keys
  key(e) {
    if (!this.active || this.closing || selectOpen() || this.menuEl) return; // (an open dropdown or right-click menu has the keys)
    const t = e.target;
    const typing = t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !['checkbox', 'range', 'color'].includes(t.type));
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !typing) { e.preventDefault(); e.stopPropagation(); this.undo(); return; }
    if (e.code === 'Escape') {
      e.stopPropagation();
      if (this.sel) { this.select(null); this.el.querySelector('.hle-panel [data-act=done]')?.focus(); }
      return;
    }
    const box = t.closest?.('.hle-box');
    if (!box) return;
    const step = e.shiftKey ? 10 : 1;
    const dir = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.code];
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    const id = box.dataset.id, c = hudLayoutCache(id), V = visualRect(id);
    if (!c || !V || c.hidden) return;
    this.checkpoint(`nudge:${id}`);
    let [dx, dy] = dir;
    if (V.left + dx < 0) dx = -V.left; else if (V.right + dx > innerWidth) dx = innerWidth - V.right;
    if (V.top + dy < 0) dy = -V.top; else if (V.bottom + dy > innerHeight) dy = innerHeight - V.bottom;
    this.moveTo(id, [c.Q[0] + dx, c.Q[1] + dy]);
  }

  // the panel moves by its title bar (out of the way of what's under it)
  panelDrag(handle, panel) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      const r = panel.getBoundingClientRect();
      const ox = e.clientX - r.left, oy = e.clientY - r.top;
      handle.setPointerCapture(e.pointerId);
      const move = (ev) => {
        panel.style.right = 'auto';
        panel.style.left = `${Math.max(0, Math.min(innerWidth - r.width, ev.clientX - ox))}px`;
        const top = Math.max(0, Math.min(innerHeight - 90, ev.clientY - oy));
        panel.style.top = `${top}px`;
        panel.style.maxHeight = `${innerHeight - top - 12}px`;
      };
      const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }
}

// ---------------------------------------------------------------- simulation
// A fake match through the real Hud methods, so every group shows in a
// realistic state at its real size: damage and regeneration, weapon
// switches and ammo, frags, medals, chat, pickups, a powerup, hits and
// damage numbers, the clock and score, a vote now and then, voice.
const NAMES = ['Wolfie', 'Big Tusk', 'Hopper', 'Snarl', 'Mr. Whiskers', 'Fang', 'Quillbert'];
const CHAT = [
  ['Wolfie', 'gg'], ['Hopper', 'rail spawn is camped again'], [null, 'Snarl joined the arena'], ['Big Tusk', 'who took the mega?'],
  ['Fang', 'nice shot', true], ['Quillbert', 'quad in 20', true], ['Mr. Whiskers', 'one more round?'], [null, 'Vote passed: next map'],
];
const WEAPS = ['rl', 'lg', 'rg', 'mg', 'pg', 'sg', 'gl'];
const RATE = { mg: 1, lg: 1, pg: 1, sg: 10, gl: 8, rl: 8, rg: 15 }; // ticks (100 ms) between shots
const MODS = ['rl', 'rg', 'lg', 'sg', 'pg', 'gl', 'mg', 'gt', 'falling'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

class HudSim {
  constructor(hud) {
    this.hud = hud;
    this.paused = false;
    this.pickups = Object.keys(ITEMS).filter((k) => ['weapon', 'ammo', 'health', 'armor'].includes(ITEMS[k].kind) && !k.includes('bfg'));
  }

  start() {
    const h = this.hud;
    this.n = 0;
    this.hp = 125; this.ar = 100; this.lowUntil = 0; this.healing = false;
    this.wi = 0; this.cur = WEAPS[0];
    this.ammo = { gt: 0, mg: 100, sg: 10, gl: 10, rl: 25, lg: 100, rg: 10, pg: 50, bfg: 0 };
    this.frags = 3;
    h.setEnabledWeapons(DEFAULT_WEAPONS);
    h.roomText('Aerowalk · room BWXZ');
    for (let i = 0; i < 3; i++) h.kill(pick(NAMES), pick(NAMES), pick(MODS), false);
    for (const [who, text, team] of CHAT.slice(0, 3)) h.chat(who, text, !!team);
    this.tick();
    this.timer = setInterval(() => this.tick(), 100);
  }

  stop() { clearInterval(this.timer); }

  tick() {
    if (this.paused) return;
    const h = this.hud, n = ++this.n, t = n / 10;
    const calm = settings.reduceFlash; // (reduce flashing: no damage flashes)

    // health and armor: hits bring them down to the low-health warning,
    // then they come back up
    if (this.healing) {
      this.hp = Math.min(125, this.hp + 4);
      if (n % 4 === 0) this.ar = Math.min(100, this.ar + 10);
      if (this.hp >= 100 && this.ar >= 60) this.healing = false;
    } else if (t > this.lowUntil && this.lowUntil) {
      this.lowUntil = 0; this.healing = true;
    } else if (!this.lowUntil && n % 8 === 0) {
      const d = 8 + Math.random() * 20;
      this.hp = Math.max(9, this.hp - d);
      this.ar = Math.max(0, this.ar - d * 0.66);
      if (!calm) h.damage(d);
      h.hitFrom(Math.random() * 360 - 180, d);
      if (this.hp <= 25) this.lowUntil = t + 3;
    }
    h.stats(Math.round(this.hp), Math.round(this.ar));

    // weapons: a switch every 5 s, shooting most of the time
    if (n % 50 === 0) {
      this.wi = (this.wi + 1) % WEAPS.length;
      this.cur = WEAPS[this.wi];
      if (!this.ammo[this.cur]) this.ammo[this.cur] = WEAPONS[this.cur].startAmmo || 25;
    }
    const firing = n % 50 < 38;
    if (firing && n % RATE[this.cur] === 0 && this.ammo[this.cur] > 0) {
      this.ammo[this.cur]--;
      h.fired();
      if (Math.random() < 0.5) {
        const dmg = { rl: 100, rg: 100, sg: 60, gl: 90 }[this.cur] || 8 + Math.floor(Math.random() * 12);
        h.hitMarker(false, dmg);
        h.damageNumber('t' + (n % 3), 50 + (Math.random() - 0.5) * 16, 44 + (Math.random() - 0.5) * 10, dmg);
      }
    }
    h.weapons(this.cur, ['gt', ...WEAPS], this.ammo);

    // your frags, everyone else's, medals
    if (n % 45 === 0) {
      const v = pick(NAMES);
      this.frags++;
      h.hitMarker(true);
      h.kill('You', v, this.cur, true);
      h.centerMsg(`<div>You fragged <b>${esc(v)}</b> <span class="with">with the ${esc(WEAPONS[this.cur].name)}</span></div><div class="sub">1st place with ${this.frags}</div>`, 2200);
    }
    if (n % 27 === 0) { const a = pick(NAMES); h.kill(a, pick(NAMES.filter((x) => x !== a)), pick(MODS), false); }
    if (n % 80 === 20) { const m = pick(MEDAL_ORDER); h.medalPop(m, Math.random() < 0.3 ? 2 : 1); h.medalFeed('You', m, true); }
    if (n % 60 === 40) h.medalFeed(pick(NAMES), pick(MEDAL_ORDER), false);

    if (n % 35 === 0) { const [who, text, team] = pick(CHAT); h.chat(who, text, !!team); }
    if (n % 22 === 11) { const k = pick(this.pickups); h.pickup(k, ITEMS[k].name); }

    // a Quad for 30 s, a break, again; Regeneration now and then
    const qLeft = 30 - (t % 36);
    const list = [];
    if (qLeft > 0) list.push({ k: 'quad', name: POWERUPS.quad.name, color: POWERUPS.quad.color, left: Math.ceil(qLeft) });
    if (t % 50 > 30) list.push({ k: 'regen', name: POWERUPS.regen.name, color: POWERUPS.regen.color, left: Math.ceil(50 - (t % 50)) });
    h.powerups(list);
    // item timers: the red armor and the Mega you took, a Quad now and then
    const timers = [{ item: 'armor_red', left: 25 - Math.floor(t % 25) }, { item: 'health_mega', left: 35 - Math.floor((t + 12) % 35) }];
    if (t % 120 < 60) timers.push({ item: 'powerup_quad', left: 120 - Math.floor(t % 120) });
    h.itemTimers(settings.itemTimers === false ? [] : timers.sort((a, b) => a.left - b.left));

    // clock, score (FFA, then a CTF team line), a vote, voice, fps & speed
    const secs = 150 - (Math.floor(t) % 150);
    h.timerText(`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, secs <= 30);
    if (t % 40 < 20) h.scoreLine({ me: this.frags, leader: Math.max(this.frags, 12), leaderName: this.frags > 12 ? 'Best' : 'Wolfie', fraglimit: 20 });
    else h.teamLine({ red: 3, blue: 2, mine: 'red', limit: 8, flags: [{ t: 'red', s: 'base' }, { t: 'blue', s: t % 40 < 30 ? 'taken' : 'dropped' }], carrying: t % 40 < 30 });
    const vt = t % 30;
    h.vote(vt >= 8 && vt < 20 ? { text: 'next map: cpm22', yes: 2 + (vt > 12), no: 1, left: Math.ceil(20 - vt), mine: vt > 14 ? true : null } : null, { yes: 'F5', no: 'F6' });
    h.voiceTx(t % 9 < 3 ? 'on' : '', t % 14 < 8 ? ['Hopper'] : []);
    if (n % 5 === 0) h.fpsText(125, 125, 140 + Math.floor(Math.random() * 8), 22 + Math.floor(Math.random() * 12), true);
    h.speedText(Math.round(320 + 300 * Math.abs(Math.sin(t * 0.6))));
  }
}
